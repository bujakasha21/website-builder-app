import { bboxOf } from "./geom";
import { BATH, HALL, KITCHEN, LIVING, OUTDOOR, flatOf, is, known } from "./names";
import { regionAt, type CanvasFactory, type Path2DCtor, type RoomMap } from "./rooms";
import type { Pt, VPath, VText } from "./types";

/**
 * A room stamp of the plan: name, number (`"21.5"`, flat 21) and printed area (m²).
 * `x`, `y`: as read, the name's baseline start; after `placeStamps`, the top-left corner of the label box.
 * `region`: the room it belongs to (`null` = none found); `inside`: it was printed inside that room.
 * `at`: points over the printed name and number (from `readStamps`); without them, one point under the name's start.
 */
export type Stamp = {
  name: string; num: string | null; area: number | null; x: number; y: number; region: number | null; inside: boolean; at?: Pt[];
};

const NUM = /^\d{1,2}\.\d{1,2}$/;
const AREA = /^\d+([.,]\d+)?\s*m(²|2)?$/i;
/** Room numbers are printed at least this large (pt); smaller numbers are heights and dimensions. */
const NUM_MIN_SIZE = 10;
/** Number and area lie below the name, up to this far right of its start and below it (pt); a little left as well. */
const NEAR_RIGHT = 80;
const NEAR_BELOW = 40;
const NEAR_LEFT = 10;

/** Bath stamps only go to rooms smaller than this (m²). */
const BATH_MAX_M2 = 9;

/**
 * Sanitary fittings (WC bowl, round basin): a connected outline of fitting segments, rounded – at least
 * `ROUND_CHORDS` chords off the axes (Archicad explodes the bowl into short chords) or a curve path – and
 * `SANITARY_MIN_M`–`SANITARY_MAX_M` on both sides. Segment ends closer than `JOIN_M` are joined.
 */
const SANITARY_MIN_M = 0.3;
const SANITARY_MAX_M = 0.8;
const ROUND_CHORDS = 6;
/** A chord is off the axes when its shorter side is more than this share of its longer side. */
const OFF_AXIS = 0.1;
const JOIN_M = 0.005;

/** A hob ring is a closed curve this wide (m); a hob is at least `HOB_RINGS` rings this close to each other (m). */
const HOB_RING_MIN_M = 0.12;
const HOB_RING_MAX_M = 0.22;
const HOB_CLUSTER_M = 0.45;
const HOB_RINGS = 3;
/** A curve whose ends are this close is closed (m). */
const CLOSED_GAP_M = 0.01;

/** Without sample points: the point under a stamp's name that tells which room it was printed in (pt). */
const ANCHOR: Pt = [10, 4];
/** Sample points over a text: this many across it, at this share of its size above the baseline; a glyph is about
 * GLYPH_W of the size wide. */
const SAMPLES = 4;
const SAMPLE_UP = 0.3;
const GLYPH_W = 0.5;

/** Points spread over a printed text (on its glyphs, not its baseline). */
function samplesOf(t: VText): Pt[] {
  const w = GLYPH_W * t.size * t.str.trim().length;
  return Array.from({ length: SAMPLES }, (_, k): Pt => [t.x + (w * (k + 0.5)) / SAMPLES, t.y - SAMPLE_UP * t.size]);
}

/** Label box: 6.6 pt per character of the name, at least 40, plus 6; 28 high (two lines). */
const LABEL_CHAR_W = 6.6;
const LABEL_MIN_W = 40;
const LABEL_PAD = 6;
const LABEL_H = 28;
/** The box keeps this far from the region's edge (px). */
const EDGE_GAP = 6;
/** Search grid: start this far inside the region's box, step (px). */
const SEARCH_INSET = 4;
const SEARCH_STEP = 3;
/** Ink is counted this far around the box, each ink pixel weighs as much as this many px of distance to the target. */
const INK_MARGIN = 4;
const INK_WEIGHT = 40;
/** Labels of one plan keep this far apart (px). */
const LABEL_GAP_X = 8;
const LABEL_GAP_Y = 6;
/** From the point a label should sit around to its box's top-left (pt). */
const AROUND: Pt = [20, 14];
/** The name's baseline lies this far below the label box's top (pt): a printed stamp's box starts this far above it. */
const NAME_BASELINE = 8;
/** A kitchen label sits below and a little left of the hob (pt). */
const BELOW_HOB: Pt = [-10, 30];
/** Step when looking for the hall stamp's point nearest the entrance (px). */
const HALL_STEP = 4;
/** Strokes of the ink raster (px). */
const INK_STROKE = 3;

/**
 * Room stamps from the plan's text: a known room name (`NAME`) with its number and printed area below it. A stamp
 * with a name the plan does not know is read by its layout: a room number (printed at least NUM_MIN_SIZE) with the
 * area below it and a name above it; it keeps the printed name.
 */
export function readStamps(texts: VText[]): Stamp[] {
  const out: Stamp[] = [];
  const used = new Set<VText>();
  const isNum = (u: VText) => NUM.test(u.str.trim()) && u.size >= NUM_MIN_SIZE;
  const isArea = (u: VText) => AREA.test(u.str.trim());
  /** Is `u` where a stamp's number or area lies, seen from its name `t`? */
  const below = (t: VText, u: VText) => u !== t && u.x > t.x - NEAR_LEFT && u.x < t.x + NEAR_RIGHT && u.y > t.y && u.y < t.y + NEAR_BELOW;
  const nearest = (t: VText, ok: (u: VText) => boolean): VText | null => {
    let best: VText | null = null, bestD = Infinity;
    for (const u of texts) {
      if (!below(t, u) || !ok(u)) continue;
      const d = Math.hypot(u.x - t.x, u.y - t.y);
      if (d < bestD) [best, bestD] = [u, d];
    }
    return best;
  };
  const stamp = (t: VText, num: VText | null, area: VText | null): Stamp => {
    if (num) used.add(num);
    return {
      name: t.str.trim(), num: num ? num.str.trim() : null, area: area ? parseFloat(area.str.trim().replace(",", ".")) : null,
      x: t.x, y: t.y, region: null, inside: false, at: [...samplesOf(t), ...(num ? samplesOf(num) : [])],
    };
  };
  for (const t of texts) if (known(t.str)) out.push(stamp(t, nearest(t, isNum), nearest(t, isArea)));
  // unknown names: from each room number left, the name above it and the area below it
  for (const u of texts) {
    if (used.has(u) || !isNum(u)) continue;
    let name: VText | null = null, nameD = Infinity;
    for (const t of texts) {
      if (!below(t, u) || !/\p{L}/u.test(t.str) || known(t.str) || isArea(t)) continue;
      const d = Math.hypot(u.x - t.x, u.y - t.y);
      if (d < nameD) [name, nameD] = [t, d];
    }
    const area = name && nearest(name, (a) => isArea(a) && a.y > u.y);
    if (name && area) out.push(stamp(name, u, area));
  }
  return out;
}

/** Hobs: centres of at least three small closed curves (rings) lying close together. */
export function hobsOf(fittings: VPath[], mPerPt: number): Pt[] {
  const clusters: { x: number; y: number; n: number }[] = [];
  for (const p of fittings) {
    if (!p.curve || p.pts.length < 4) continue;
    const a = p.pts[0], b = p.pts[p.pts.length - 1];
    if (!/z\s*$/i.test(p.d) && Math.hypot(a[0] - b[0], a[1] - b[1]) * mPerPt > CLOSED_GAP_M) continue;
    const [x0, y0, x1, y1] = bboxOf(p.pts);
    const w = (x1 - x0) * mPerPt;
    if (w < HOB_RING_MIN_M || w > HOB_RING_MAX_M) continue;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const c = clusters.find((c) => Math.hypot(c.x - cx, c.y - cy) * mPerPt < HOB_CLUSTER_M);
    if (!c) {
      clusters.push({ x: cx, y: cy, n: 1 });
      continue;
    }
    c.n++;
    c.x += (cx - c.x) / c.n;
    c.y += (cy - c.y) / c.n;
  }
  return clusters.filter((c) => c.n >= HOB_RINGS).map((c): Pt => [c.x, c.y]);
}

/** Rooms (region ids, no hob in them) holding a sanitary fitting: a WC bowl or round basin among the fittings. */
export function sanitaryRooms(fittings: VPath[], map: RoomMap, hobs: Pt[], mPerPt: number): Set<number> {
  const hobRooms = new Set(hobs.map((h) => regionAt(map, h)));
  // join the fittings' segments into connected outlines (union–find over snapped segment ends)
  type Seg = { a: Pt; b: Pt; curve: boolean };
  const segs: Seg[] = [];
  for (const p of fittings) for (let i = 1; i < p.pts.length; i++) segs.push({ a: p.pts[i - 1], b: p.pts[i], curve: p.curve });
  const up = segs.map((_, i) => i);
  const root = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const cell = JOIN_M / mPerPt;
  const firstAt = new Map<string, number>();
  segs.forEach((g, i) => {
    for (const [x, y] of [g.a, g.b]) {
      const k = `${Math.round(x / cell)},${Math.round(y / cell)}`;
      const j = firstAt.get(k);
      if (j === undefined) firstAt.set(k, i);
      else up[root(i)] = root(j);
    }
  });
  const shapes = new Map<number, { box: [number, number, number, number]; chords: number; curve: boolean }>();
  segs.forEach((g, i) => {
    const k = root(i);
    const sh = shapes.get(k) ?? { box: [Infinity, Infinity, -Infinity, -Infinity], chords: 0, curve: false };
    shapes.set(k, sh);
    for (const [x, y] of [g.a, g.b]) {
      sh.box = [Math.min(sh.box[0], x), Math.min(sh.box[1], y), Math.max(sh.box[2], x), Math.max(sh.box[3], y)];
    }
    const dx = Math.abs(g.b[0] - g.a[0]), dy = Math.abs(g.b[1] - g.a[1]);
    if (Math.min(dx, dy) > OFF_AXIS * Math.max(dx, dy)) sh.chords++;
    sh.curve ||= g.curve;
  });
  const out = new Set<number>();
  for (const { box: [x0, y0, x1, y1], chords, curve } of shapes.values()) {
    const w = (x1 - x0) * mPerPt, h = (y1 - y0) * mPerPt;
    if (w < SANITARY_MIN_M || h < SANITARY_MIN_M || w > SANITARY_MAX_M || h > SANITARY_MAX_M) continue;
    if (!curve && chords < ROUND_CHORDS) continue;
    const id = regionAt(map, [(x0 + x1) / 2, (y0 + y1) / 2]);
    if (map.inside(id) && !hobRooms.has(id)) out.add(id);
  }
  return out;
}

/**
 * The room of each stamp. A stamp printed in a room is that room's. Stamps printed outside the plan
 * (the architect's row for open-plan zones) go – baths first, then kitchens, then the rest, each in reading
 * order – to the nearest room (by its centre) without a stamp printed in it that is: for a bath, smaller than
 * 9 m² with no bath stamp yet and no hob (and, when `sanitary` is given, in it); for a kitchen, one with a hob;
 * for any other, one already holding a non-bath stamp of the same flat. Outdoor stamps (Balkon, Loggia,
 * Terrasse, Sitzplatz) printed outside a room are never assigned. No such room → `region: null`. With `linked` (door
 * links between rooms, `doorsOf` in flats), a bath or kitchen room with a door into a room holding a stamp of the same
 * flat printed in it is preferred to a nearer one without.
 */
export function assignStamps(
  stamps: Stamp[], map: RoomMap, hobs: Pt[], sanitary?: Set<number>, linked?: (u: number, v: number) => boolean,
): Stamp[] {
  const out = stamps.map((s): Stamp => ({ ...s, region: null, inside: false }));
  // the room most of the stamp's points lie in (a wall or door line under one point does not decide it)
  for (const s of out) {
    const votes = new Map<number, number>();
    for (const p of s.at ?? [[s.x + ANCHOR[0], s.y + ANCHOR[1]]]) {
      const id = regionAt(map, p);
      if (id >= 0) votes.set(id, (votes.get(id) ?? 0) + 1);
    }
    let id = -1, best = 0;
    for (const [k, v] of votes) if (v > best) [id, best] = [k, v];
    if (map.inside(id)) {
      s.region = id;
      s.inside = true;
    }
  }
  const printedIn = new Set(out.filter((s) => s.inside).map((s) => s.region));
  const hobRooms = new Set(hobs.map((h) => regionAt(map, h)).filter((id) => map.inside(id)));
  const rooms = map.regions.filter((g) => map.inside(g.id) && !printedIn.has(g.id));
  const held = (id: number) => out.filter((t) => t.region === id);
  const order = (s: Stamp) => (is(BATH, s.name) ? 0 : is(KITCHEN, s.name) ? 1 : 2);

  for (const s of out.filter((s) => !s.inside && !OUTDOOR.test(s.name)).sort((a, b) => order(a) - order(b))) {
    const fits = is(BATH, s.name)
      ? (id: number, m2: number) =>
          m2 < BATH_MAX_M2 && !hobRooms.has(id) && (!sanitary || sanitary.has(id)) && !held(id).some((t) => is(BATH, t.name))
      : is(KITCHEN, s.name)
        ? (id: number) => hobRooms.has(id)
        : (id: number) => held(id).some((t) => !is(BATH, t.name) && flatOf(t) === flatOf(s));
    const homes = linked && (is(BATH, s.name) || is(KITCHEN, s.name))
      ? [...new Set(out.filter((t) => t.inside && flatOf(t) !== null && flatOf(t) === flatOf(s)).map((t) => t.region!))]
      : [];
    const home = (id: number) => homes.some((h) => linked!(id, h));
    let best: number | null = null, bestD = Infinity, bestHome = false;
    for (const g of rooms) {
      if (!fits(g.id, g.m2)) continue;
      const d = Math.hypot(s.x - g.c[0], s.y - g.c[1]), h = homes.length > 0 && home(g.id);
      if ((h && !bestHome) || (h === bestHome && d < bestD)) [best, bestD, bestHome] = [g.id, d, h];
    }
    s.region = best;
  }
  return out;
}

type Sum = (x0: number, y0: number, x1: number, y1: number) => number;

/** Summed-area table of a w × h raster of 0/1 (`v[y * w + x]`); the sum covers [x0, x1) × [y0, y1), clamped to the raster. */
function summed(w: number, h: number, v: Uint8Array): Sum {
  const I = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += v[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const cx = (v: number) => Math.min(w, Math.max(0, v)), cy = (v: number) => Math.min(h, Math.max(0, v));
  return (x0, y0, x1, y1) => {
    [x0, x1, y0, y1] = [cx(x0), cx(x1), cy(y0), cy(y1)];
    if (x1 <= x0 || y1 <= y0) return 0;
    return I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
  };
}

/** Width of a stamp's label box (pt), an integer. */
const labelWidth = (s: Stamp): number => Math.round(Math.max(s.name.length * LABEL_CHAR_W, LABEL_MIN_W) + LABEL_PAD);

/**
 * Moves each assigned stamp's label onto a free spot of its room: a box clear of the room's edge by 6 px and of
 * other labels, with as little ink (`inkOf`) under it as possible, near its target. Stamps printed in their room
 * aim at where they were (and are placed first); outside ones aim at the hob (kitchen), the furniture's centre
 * (Essen / Wohnen), the room's point nearest the largest room without a stamp – the entrance from the stair hall
 * (Gang, Korridor, Entrée, Diele) – or the room's centre. Outdoor stamps outside the rooms (Balkon, Loggia, Terrasse,
 * Sitzplatz) keep their printed spot as a label box (top-left); other unassigned stamps are returned unchanged.
 */
export function placeStamps(
  stamps: Stamp[],
  map: RoomMap,
  ink: Uint8Array,
  furnitureCentre: (region: number) => Pt | null,
  hobs: Pt[],
): Stamp[] {
  const { W, lab, regions } = map;
  const inkSum = summed(W, map.H, ink);
  const out = stamps.map((s): Stamp => ({ ...s }));
  const stamped = new Set(out.map((s) => s.region));
  const hall = regions
    .filter((g) => map.inside(g.id) && !stamped.has(g.id))
    .sort((a, b) => b.m2 - a.m2)[0];

  const around = (p: Pt): Pt => [p[0] - AROUND[0], p[1] - AROUND[1]];
  const targetOf = (s: Stamp, id: number): Pt => {
    const g = regions[id];
    if (s.inside) return [s.x, s.y - NAME_BASELINE];
    if (is(KITCHEN, s.name)) {
      const h = hobs.find((h) => regionAt(map, h) === id);
      if (h) return [h[0] + BELOW_HOB[0], h[1] + BELOW_HOB[1]];
    } else if (is(LIVING, s.name)) return around(furnitureCentre(id) ?? g.c);
    else if (is(HALL, s.name) && hall) {
      let best: Pt = g.c, bestD = Infinity;
      for (let y = g.box[1]; y <= g.box[3]; y += HALL_STEP)
        for (let x = g.box[0]; x <= g.box[2]; x += HALL_STEP) {
          if (lab[y * W + x] !== id) continue;
          const d = Math.hypot(x - hall.c[0], y - hall.c[1]);
          if (d < bestD) [best, bestD] = [[x, y], d];
        }
      return around(best);
    }
    return around(g.c);
  };

  const placed: [number, number, number, number][] = [];
  const free = (x: number, y: number, tw: number) =>
    !placed.some((p) => x < p[2] + LABEL_GAP_X && x + tw > p[0] - LABEL_GAP_X && y < p[3] + LABEL_GAP_Y && y + LABEL_H > p[1] - LABEL_GAP_Y);
  for (const s of out) {
    if (s.region !== null || s.inside || !OUTDOOR.test(s.name)) continue;
    s.x = Math.round(s.x);
    s.y = Math.round(s.y - NAME_BASELINE);
    placed.push([s.x, s.y, s.x + labelWidth(s), s.y + LABEL_H]);
  }
  const todo = out.filter((s) => s.region !== null).sort((a, b) => Number(b.inside) - Number(a.inside));
  for (const s of todo) {
    const id = s.region!, box = regions[id].box;
    const tw = labelWidth(s), th = LABEL_H;
    const [tx, ty] = targetOf(s, id);
    // pixels of the region's box (and EDGE_GAP around it) that are not this region
    const ox = box[0] - EDGE_GAP, oy = box[1] - EDGE_GAP;
    const bw = box[2] - box[0] + 1 + 2 * EDGE_GAP, bh = box[3] - box[1] + 1 + 2 * EDGE_GAP;
    const other = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      const Y = oy + y;
      for (let x = 0; x < bw; x++) {
        const X = ox + x;
        other[y * bw + x] = X < 0 || Y < 0 || X >= W || Y >= map.H || lab[Y * W + X] !== id ? 1 : 0;
      }
    }
    const notRoom = summed(bw, bh, other);
    let best: { x: number; y: number; score: number } | null = null;
    for (let y = box[1] + SEARCH_INSET; y + th < box[3] - SEARCH_INSET; y += SEARCH_STEP)
      for (let x = box[0] + SEARCH_INSET; x + tw < box[2] - SEARCH_INSET; x += SEARCH_STEP) {
        if (notRoom(x - EDGE_GAP - ox, y - EDGE_GAP - oy, x + tw + EDGE_GAP - ox, y + th + EDGE_GAP - oy) > 0) continue;
        if (!free(x, y, tw)) continue;
        const score =
          inkSum(x - INK_MARGIN, y - INK_MARGIN, x + tw + INK_MARGIN, y + th + INK_MARGIN) * INK_WEIGHT + Math.hypot(x - tx, y - ty);
        if (!best || score < best.score) best = { x, y, score };
      }
    // no free spot: stay where printed (inside) or at the target
    const [x, y] = best ? [best.x, best.y] : s.inside ? [Math.round(s.x), Math.round(s.y)] : [Math.round(tx), Math.round(ty)];
    s.x = x;
    s.y = y;
    placed.push([x, y, x + tw, y + th]);
  }
  return out;
}

/** 1 where the given paths (fittings, furniture, openings) are drawn with 3 px strokes, 0 elsewhere; W × H rounded up. */
export function inkOf(paths: VPath[], W: number, H: number, cv: CanvasFactory, P: Path2DCtor): Uint8Array {
  W = Math.ceil(W);
  H = Math.ceil(H);
  const ctx = cv(W, H).getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = INK_STROKE;
  for (const p of paths) ctx.stroke(new P(p.d));
  const px = ctx.getImageData(0, 0, W, H).data;
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = px[i * 4] < 128 ? 1 : 0;
  return ink;
}
