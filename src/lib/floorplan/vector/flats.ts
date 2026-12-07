import type { RoomMap } from "./rooms";
import type { Stamp } from "./stamps";
import type { Pt } from "./types";

/** A flat: `rooms` is the Swiss room count, `m2` the printed living area, `regions` its room-map region ids. */
export type Flat = { id: string; color: string; rooms: number; m2: number; regions: number[] };

/** Flat pastels, in order of the sorted flat ids, cycled. */
const PALETTE = ["#d9e6f6", "#d7eedb", "#f8e6c8", "#f3dbe6", "#e6e0f5", "#fbefc4"];
/** Wall probe: rays cross at most this much solid wall to find the room behind it (metres). */
const PROBE_M = 0.64;
/** Rays crossing at most this much non-region pixels count as an opening (door); real partitions are thicker (>= ~0.12 m). */
const OPEN_GAP_M = 0.08;
/** Opening length up to this is a graze, not a door (metres). */
const GRAZE_M_OPEN = 0.3;
/** Wall contact up to this is a corner graze, ignored in the no-door fallback (metres). */
const GRAZE_M = 0.3;
/** Pixel step of the contact scan along a room's edge (px). */
const SCAN_STEP = 2;

const OUTDOOR = /^(balkon|loggia|terrasse|sitzplatz)$/i;
const KITCHEN = /küche|kochen/i;
const BEDROOM = /^(schlaf|kinder)?zimmer$/i;
const LIVING = /essen|wohnen|wohnzimmer/i;

/** Swiss room count: every Zimmer, one for a living area (Wohnen / Essen / Wohnzimmer together), half for the kitchen. */
export function swissRooms(names: string[], hasKitchen: boolean): number {
  const zi = names.filter((n) => BEDROOM.test(n.trim())).length;
  const living = names.some((n) => LIVING.test(n)) ? 1 : 0;
  return zi + living + (hasKitchen ? 0.5 : 0);
}

/** `Wohnung 23 · 4.5 Zi · 96.8 m²` (rooms with a decimal only for .5, area one decimal). */
export function legendText(f: Flat): string {
  const zi = Number.isInteger(f.rooms) ? String(f.rooms) : f.rooms.toFixed(1);
  return `Wohnung ${f.id} · ${zi} Zi · ${f.m2.toFixed(1)} m²`;
}

const flatOf = (s: Stamp): string | null => (s.num === null ? null : s.num.split(".")[0]);

type Contact = { open: number; wall: number };

/**
 * What a room touches: for every other region its rays reach, `wall` = metres of edge from which a ray crosses at most
 * `probe` px of solid wall to it, `open` = metres from which it crosses at most `gapPx` px of non-region pixels
 * (a door opening, its leaf or arc strokes; party walls are thicker). One ray per edge pixel (every SCAN_STEP-th line)
 * in each of 4 directions, so a door's side tongues also count as wall; the metres are a measure, not exact lengths.
 */
function contactsOf(map: RoomMap, id: number, probe: number, gapPx: number, mPerPt: number): Map<number, Contact> {
  const out = new Map<number, Contact>();
  const [x0, y0, x1, y1] = map.regions[id].box;
  const { W, H, lab } = map;
  const dirs: Pt[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (lab[y * W + x] !== id) continue;
      for (const [dx, dy] of dirs) {
        if ((dx !== 0 ? y : x) % SCAN_STEP !== 0) continue; // sample every SCAN_STEP-th line along the edge
        const ex = x + dx, ey = y + dy;
        if (ex >= 0 && ey >= 0 && ex < W && ey < H && lab[ey * W + ex] === id) continue; // not an edge pixel this way
        let gap = 0;
        for (let k = 1; k <= probe + gap; k++) {
          const nx = x + dx * k, ny = y + dy * k;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) break;
          const v = lab[ny * W + nx];
          if (v === id) continue;
          if (v === -1) {
            if (++gap > probe) break;
            continue;
          }
          const c = out.get(v) ?? { open: 0, wall: 0 };
          c.wall += SCAN_STEP * mPerPt;
          if (gap <= gapPx) c.open += SCAN_STEP * mPerPt;
          out.set(v, c);
          break;
        }
      }
    }
  }
  return out;
}

/** The flats a room reaches, by metres of contact above `min` (`pick` chooses opening or wall metres). */
function flatsReached(c: Map<number, Contact>, assigned: Map<number, string>, pick: (c: Contact) => number, min: number): Set<string> {
  const out = new Set<string>();
  const sum = new Map<string, number>();
  for (const [v, k] of c) {
    const f = assigned.get(v);
    if (f !== undefined) sum.set(f, (sum.get(f) ?? 0) + pick(k));
  }
  for (const [f, m] of sum) if (m > min) out.add(f);
  return out;
}

/**
 * Groups stamps into flats by number prefix. Stamps without a number or outdoor ones never define a flat, nor count
 * for its rooms or m². An unstamped room (the stair hall, or e.g. the Entrée of flat 22) is decided by access: if its
 * openings (doors) lead into exactly one flat it joins it – repeatedly, so a joined room counts as its flat for its
 * neighbours – and if they lead into two or more it is shared. A room with no door to any flat falls back to wall
 * contact: exactly one flat touched along more than GRAZE_M joins, anything else is shared.
 */
export function flatsOf(
  stamps: Stamp[], map: RoomMap, hobs: Pt[], mPerPt: number,
): { flats: Flat[]; regionFlat: Record<number, string | "shared"> } {
  const indoor = stamps.filter((s) => s.num !== null && !OUTDOOR.test(s.name.trim()));
  const ids = [...new Set(indoor.map((s) => flatOf(s)!))].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));

  const regionFlat: Record<number, string | "shared"> = {};
  const assigned = new Map<number, string>(); // region -> flat (stamped or joined)
  for (const s of indoor) if (s.region !== null && !assigned.has(s.region)) assigned.set(s.region, flatOf(s)!);
  const outdoorRegions = new Set(stamps.filter((s) => OUTDOOR.test(s.name.trim()) && s.region !== null).map((s) => s.region!));
  for (const [r, f] of assigned) regionFlat[r] = f;

  const probe = Math.round(PROBE_M / mPerPt);
  const gapPx = Math.round(OPEN_GAP_M / mPerPt);
  const pending = map.regions.filter((r) => map.inside(r.id) && !assigned.has(r.id) && !outdoorRegions.has(r.id)).map((r) => r.id);
  const contacts = new Map(pending.map((id) => [id, contactsOf(map, id, probe, gapPx, mPerPt)]));

  const open = (c: Map<number, Contact>) => flatsReached(c, assigned, (k) => k.open, GRAZE_M_OPEN);
  const todo = new Set(pending);
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...todo]) {
      const f = open(contacts.get(id)!);
      if (f.size === 0) continue;
      todo.delete(id);
      changed = true;
      if (f.size === 1) {
        assigned.set(id, [...f][0]);
        regionFlat[id] = [...f][0];
      } else regionFlat[id] = "shared";
    }
  }
  for (const id of [...todo].sort((a, b) => a - b)) {
    const f = flatsReached(contacts.get(id)!, assigned, (k) => k.wall, GRAZE_M);
    if (f.size === 1) {
      assigned.set(id, [...f][0]);
      regionFlat[id] = [...f][0];
    } else regionFlat[id] = "shared";
  }

  const hobRegions = new Set<number>();
  for (const [x, y] of hobs) {
    const id = map.lab[Math.round(y) * map.W + Math.round(x)];
    if (id >= 0) hobRegions.add(id);
  }

  const flats = ids.map((id, i): Flat => {
    const mine = indoor.filter((s) => flatOf(s) === id);
    const regions = Object.keys(regionFlat).map(Number).filter((r) => regionFlat[r] === id).sort((a, b) => a - b);
    const hasKitchen = mine.some((s) => KITCHEN.test(s.name)) || regions.some((r) => hobRegions.has(r));
    const m2 = mine.reduce((a, s) => a + (s.area ?? 0), 0);
    return {
      id, color: PALETTE[i % PALETTE.length], rooms: swissRooms(mine.map((s) => s.name), hasKitchen),
      m2: Math.round(m2 * 10) / 10, regions,
    };
  });
  return { flats, regionFlat };
}
