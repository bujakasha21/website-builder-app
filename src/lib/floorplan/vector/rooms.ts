import type { Roles } from "./roles";
import type { Pt, VPath } from "./types";

/** Makes a canvas of w × h px; the browser passes `document.createElement`, Node tests `@napi-rs/canvas`. */
export type CanvasFactory = (w: number, h: number) => { getContext(t: "2d"): CanvasRenderingContext2D };
export type Path2DCtor = new (d: string) => Path2D;

/**
 * A connected free area of the plan. Pixels are page points (1 px = 1 pt).
 * `box` holds inclusive pixel indices, `c` the centre of its pixels, `poly` the outer outline
 * (pixel corners, simplified) – only traced for rooms, `[]` for the outside and leftover pockets.
 */
export type Region = { id: number; m2: number; box: [number, number, number, number]; c: Pt; poly: Pt[] };

/** `lab[y * W + x]` = region id (= index in `regions`), or -1 on walls, lines and closed openings no room grew into. */
export type RoomMap = {
  W: number; H: number; lab: Int32Array; regions: Region[]; inside(id: number): boolean;
  /** `cut[y * W + x]` = 1 where a wall-cut polygon is filled (solid wall), 0 elsewhere, door strokes included. Set by `findRooms`. */
  cut?: Uint8Array;
};

/** Door openings narrower than about this are closed to tell rooms apart (metres). */
const CLOSE_RADIUS_M = 0.46;
/** Free areas up to this size are pockets, not rooms (m²). */
const ROOM_MIN_M2 = 1.5;
/** How far across a door leaf or arc a pocket looks for the room it opens into (px). */
const POCKET_PROBE = 5;
/** Douglas–Peucker tolerance for the outlines (px). */
const OUTLINE_TOL = 1.2;

/** Walls (filled cuts) and their lines (windows, sills, door leaves, arcs; 2 px) as a 1/0 raster, plus the filled cuts alone. */
function rasterWalls(r: Roles, W: number, H: number, cv: CanvasFactory, P: Path2DCtor): { wall: Uint8Array; cut: Uint8Array } {
  const ctx = cv(W, H).getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#000000";
  ctx.strokeStyle = "#000000";
  for (const p of r.cut) ctx.fill(new P(p.d), p.eo ? "evenodd" : "nonzero");
  const cutPx = ctx.getImageData(0, 0, W, H).data;
  const cut = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) cut[i] = cutPx[i * 4] < 128 ? 1 : 0;
  ctx.lineWidth = 2;
  for (const p of r.openings) ctx.stroke(new P(p.d));
  const px = ctx.getImageData(0, 0, W, H).data;
  const wall = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) wall[i] = px[i * 4] < 128 ? 1 : 0;
  return { wall, cut };
}

/**
 * Dilation (any 1 in the box) or, with `erode`, erosion (only 1s in the box, pixels off the raster ignored) with a
 * (2r+1)² box, rows then columns, via prefix sums.
 */
function boxFilter(src: Uint8Array, W: number, H: number, r: number, erode = false): Uint8Array {
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  const pre = new Int32Array(Math.max(W, H) + 1);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) pre[x + 1] = pre[x] + src[row + x];
    for (let x = 0; x < W; x++) {
      const hi = Math.min(W, x + r + 1), lo = Math.max(0, x - r), n = pre[hi] - pre[lo];
      tmp[row + x] = (erode ? n === hi - lo : n > 0) ? 1 : 0;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) pre[y + 1] = pre[y] + tmp[y * W + x];
    for (let y = 0; y < H; y++) {
      const hi = Math.min(H, y + r + 1), lo = Math.max(0, y - r), n = pre[hi] - pre[lo];
      out[y * W + x] = (erode ? n === hi - lo : n > 0) ? 1 : 0;
    }
  }
  return out;
}

/** Yields to the event loop (a macrotask), so the page can paint and take input between long steps. */
export const pause = () => new Promise<void>((r) => setTimeout(r));

/** A long loop yields when it has run this long without a break (ms). */
const SLICE_MS = 50;

/** For long loops: call `due()` often (it is cheap) and `await pause()` when it says so; it then starts a new slice. */
export function slicer(ms = SLICE_MS): () => boolean {
  let t = performance.now();
  return () => {
    const now = performance.now();
    if (now - t < ms) return false;
    t = now;
    return true;
  };
}

/** Calls `f` for each 4-neighbour of pixel i that lies on the raster. */
function forNeighbours(i: number, W: number, H: number, f: (j: number) => void): void {
  const x = i % W;
  if (x > 0) f(i - 1);
  if (x < W - 1) f(i + 1);
  if (i >= W) f(i - W);
  if (i < W * (H - 1)) f(i + W);
}

/**
 * 4-connected labelling of the free (not closed) pixels; returns how many regions and which touch the raster border.
 * The flood fill yields in slices (the outside alone is most of the sheet).
 */
async function label(closed: Uint8Array, W: number, H: number, lab: Int32Array): Promise<{ count: number; border: boolean[] }> {
  const queue = new Int32Array(W * H);
  const border: boolean[] = [];
  const due = slicer();
  let steps = 0;
  for (let s = 0; s < W * H; s++) {
    if (closed[s] || lab[s] !== -1) continue;
    const id = border.length;
    let head = 0, tail = 0, touches = false;
    queue[tail++] = s;
    lab[s] = id;
    while (head < tail) {
      if ((++steps & 0xffff) === 0 && due()) await pause();
      const i = queue[head++];
      const x = i % W, y = (i - x) / W;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touches = true;
      forNeighbours(i, W, H, (j) => {
        if (!closed[j] && lab[j] === -1) {
          lab[j] = id;
          queue[tail++] = j;
        }
      });
    }
    border.push(touches);
  }
  return { count: border.length, border };
}

/** Rooms grow back into the closed openings (not into walls or lines), all at once from their edges. */
function growRooms(lab: Int32Array, closed: Uint8Array, wall: Uint8Array, W: number, H: number, isRoom: (id: number) => boolean): void {
  const queue = new Int32Array(W * H);
  let head = 0, tail = 0;
  for (let i = 0; i < W * H; i++) if (lab[i] >= 0 && isRoom(lab[i])) queue[tail++] = i;
  while (head < tail) {
    const i = queue[head++];
    forNeighbours(i, W, H, (j) => {
      if (lab[j] === -1 && closed[j] && !wall[j]) {
        lab[j] = lab[i];
        queue[tail++] = j;
      }
    });
  }
}

type Stats = { n: number[]; box: [number, number, number, number][]; sx: number[]; sy: number[] };

function statsOf(lab: Int32Array, W: number, count: number): Stats {
  const s: Stats = { n: [], box: [], sx: [], sy: [] };
  for (let k = 0; k < count; k++) {
    s.n.push(0);
    s.box.push([Infinity, Infinity, -Infinity, -Infinity]);
    s.sx.push(0);
    s.sy.push(0);
  }
  for (let i = 0; i < lab.length; i++) {
    const k = lab[i];
    if (k < 0) continue;
    const x = i % W, y = (i - x) / W, b = s.box[k];
    s.n[k]++;
    s.sx[k] += x + 0.5;
    s.sy[k] += y + 0.5;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return s;
}

/**
 * Pockets cut off by door leaves and arcs join the room they open into: the room seen most often
 * `POCKET_PROBE` px across from the pocket's pixels.
 */
function mergePockets(lab: Int32Array, W: number, H: number, st: Stats, isPocket: (id: number) => boolean, isRoom: (id: number) => boolean): void {
  const probes: [number, number][] = [[POCKET_PROBE, 0], [-POCKET_PROBE, 0], [0, POCKET_PROBE], [0, -POCKET_PROBE]];
  for (let g = 0; g < st.n.length; g++) {
    if (!isPocket(g) || st.n[g] === 0) continue;
    const [x0, y0, x1, y1] = st.box[g];
    const votes = new Map<number, number>();
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (lab[y * W + x] !== g) continue;
        for (const [dx, dy] of probes) {
          const px = x + dx, py = y + dy;
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          const k = lab[py * W + px];
          if (k >= 0 && k !== g && isRoom(k)) votes.set(k, (votes.get(k) ?? 0) + 1);
        }
      }
    let to = -1, best = 0;
    for (const [k, v] of votes) if (v > best) [to, best] = [k, v];
    if (to < 0) continue;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (lab[y * W + x] === g) lab[y * W + x] = to;
    const a = st.box[to], b = st.box[g];
    st.box[to] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
    st.n[to] += st.n[g];
    st.sx[to] += st.sx[g];
    st.sy[to] += st.sy[g];
    st.n[g] = 0;
  }
}

/**
 * Outer outline of region `id`: walk the pixel edges with the region on the right (clockwise on screen),
 * turning right first so diagonal pixels count as apart (4-connected), then Douglas–Peucker.
 */
function traceRegion(lab: Int32Array, W: number, H: number, id: number, box: Region["box"], tol = OUTLINE_TOL): Pt[] {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && lab[y * W + x] === id;
  let sx = -1, sy = -1;
  find: for (let y = box[1]; y <= box[3]; y++)
    for (let x = box[0]; x <= box[2]; x++)
      if (on(x, y)) {
        sx = x;
        sy = y;
        break find;
      }
  if (sx < 0) return [];
  // directions 0 right, 1 down, 2 left, 3 up; a corner (x, y) is the top-left of pixel (x, y)
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const edge = (d: number, x: number, y: number): boolean => {
    if (d === 0) return on(x, y) && !on(x, y - 1);
    if (d === 1) return on(x - 1, y) && !on(x, y);
    if (d === 2) return on(x - 1, y - 1) && !on(x - 1, y);
    return on(x, y - 1) && !on(x - 1, y - 1);
  };
  // the walk starts along the top edge of the top-left pixel and ends when it is about to take that edge again
  const corners: Pt[] = [[sx, sy]];
  let x = sx + 1, y = sy, dir = 0;
  for (let steps = 0; steps < 4 * W * H; steps++) {
    const next = [(dir + 1) % 4, dir, (dir + 3) % 4].find((d) => edge(d, x, y));
    if (next === undefined) break; // cannot happen on a valid boundary
    if (x === sx && y === sy && next === 0) break;
    if (next !== dir) corners.push([x, y]);
    dir = next;
    x += DX[dir];
    y += DY[dir];
  }
  return simplify(corners, tol);
}

/** Douglas–Peucker on a closed ring (the first point is kept). */
function simplify(ring: Pt[], tol: number): Pt[] {
  if (ring.length < 4) return ring;
  const pts = [...ring, ring[0]];
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const len = Math.hypot(bx - ax, by - ay);
    let best = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = len > 0 ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len : Math.hypot(px - ax, py - ay);
      if (d > best) [best, at] = [d, i];
    }
    if (at >= 0 && best > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.slice(0, -1).filter((_, i) => keep[i]);
}

/**
 * Rooms of a CAD plan: raster the walls and their lines, close door openings to tell rooms apart (a box closing:
 * dilate, then erode, plus the walls themselves – openings up to 2r wide are shut), label the free areas (touching the
 * raster border = outside), let rooms grow back into the openings, join little pockets to their room and trace each
 * room's outline. `mPerPt` = metres per page point. Yields to the event loop between these steps (each is one
 * synchronous block of at most about 150 ms on an A1 sheet).
 */
export async function findRooms(r: Roles, W: number, H: number, mPerPt: number, cv: CanvasFactory, P: Path2DCtor): Promise<RoomMap> {
  W = Math.ceil(W);
  H = Math.ceil(H);
  const m2PerPx = mPerPt * mPerPt;
  const rad = Math.round(CLOSE_RADIUS_M / mPerPt);
  const { wall, cut } = rasterWalls(r, W, H, cv, P);
  await pause();
  const grown = boxFilter(wall, W, H, rad);
  await pause();
  const closed = boxFilter(grown, W, H, rad, true);
  for (let i = 0; i < W * H; i++) closed[i] |= wall[i];
  await pause();

  const lab = new Int32Array(W * H).fill(-1);
  const { count, border } = await label(closed, W, H, lab);
  await pause();
  const before = statsOf(lab, W, count);
  const rooms = border.map((b, k) => !b && before.n[k] * m2PerPx > ROOM_MIN_M2);
  growRooms(lab, closed, wall, W, H, (k) => rooms[k]);
  await pause();
  const st = statsOf(lab, W, count); // after growing, so boxes cover the grown pixels
  mergePockets(lab, W, H, st, (k) => !border[k] && !rooms[k], (k) => rooms[k]);

  // drop merged pockets: ids become 0..n-1 again
  const newId = new Int32Array(count).fill(-1);
  const kept: number[] = [];
  for (let k = 0; k < count; k++) if (st.n[k] > 0) newId[k] = kept.push(k) - 1;
  for (let i = 0; i < lab.length; i++) if (lab[i] >= 0) lab[i] = newId[lab[i]];

  const regions: Region[] = kept.map((k, id) => ({
    id,
    m2: st.n[k] * m2PerPx,
    box: st.box[k],
    c: [st.sx[k] / st.n[k], st.sy[k] / st.n[k]],
    poly: [],
  }));
  const outside = kept.map((k) => border[k]);
  const inside = (id: number) => id >= 0 && id < regions.length && !outside[id] && regions[id].m2 > ROOM_MIN_M2;
  await pause();
  for (const g of regions) if (inside(g.id)) g.poly = traceRegion(lab, W, H, g.id, g.box);
  return { W, H, lab, regions, inside, cut };
}

/** The region at a point (rounded to its pixel): its id, -1 on walls and lines, `off` (default -1) off the raster. */
export function regionAt(map: RoomMap, [x, y]: Pt, off = -1): number {
  const X = Math.round(x), Y = Math.round(y);
  return X < 0 || Y < 0 || X >= map.W || Y >= map.H ? off : map.lab[Y * map.W + X];
}

/** Off the raster, for `regionAt`: neither a wall nor a region. */
const OFF = -2;

/** Head-layer paths (where the architect drew the stairs) with every point on a wall or in the building and one in a room. */
export function stairsFromHead(head: VPath[], map: RoomMap): VPath[] {
  return head.filter((p) => {
    if (p.pts.length === 0) return false;
    const ks = p.pts.map((q) => regionAt(map, q, OFF));
    return ks.every((k) => k === -1 || map.inside(k)) && ks.some((k) => map.inside(k));
  });
}
