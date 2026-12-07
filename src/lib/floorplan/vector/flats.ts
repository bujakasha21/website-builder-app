import type { RoomMap } from "./rooms";
import type { Stamp } from "./stamps";
import type { Pt } from "./types";

/** A flat: `rooms` is the Swiss room count, `m2` the printed living area, `regions` its room-map region ids. */
export type Flat = { id: string; color: string; rooms: number; m2: number; regions: number[] };

/** Flat pastels, in order of the sorted flat ids, cycled. */
const PALETTE = ["#d9e6f6", "#d7eedb", "#f8e6c8", "#f3dbe6", "#e6e0f5", "#fbefc4"];
/** An unstamped room joins a flat it touches within this distance, across the wall (metres). */
const PROBE_M = 0.64;
/**
 * Shared wall up to this long is a corner graze and ignored (metres). Chosen from the Archicad fixture: the laundry's
 * graze on flat 21 measures 0.92 m, the shortest real contact of the stair hall 2.68 m.
 */
const GRAZE_M = 1.5;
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

/** Flat ids of the stamped regions a region touches within `probe` px across walls, with the length of shared wall (metres) – one ray from each edge pixel (every SCAN_STEP-th) in each of 4 directions. */
function neighbours(map: RoomMap, id: number, probe: number, mPerPt: number, flatOfRegion: Map<number, string>): Map<string, number> {
  const out = new Map<string, number>();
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
        for (let k = 1; k <= probe; k++) {
          const nx = x + dx * k, ny = y + dy * k;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) break;
          const v = lab[ny * W + nx];
          if (v === id || v === -1) continue;
          const f = flatOfRegion.get(v);
          if (f !== undefined) out.set(f, (out.get(f) ?? 0) + SCAN_STEP * mPerPt);
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Groups stamps into flats by number prefix. Stamps without a number or outdoor ones never define a flat, nor count
 * for its rooms or m². An unstamped room that touches exactly one flat (within 0.64 m) joins it, else it is shared.
 */
export function flatsOf(
  stamps: Stamp[], map: RoomMap, hobs: Pt[], mPerPt: number,
): { flats: Flat[]; regionFlat: Record<number, string | "shared"> } {
  const indoor = stamps.filter((s) => s.num !== null && !OUTDOOR.test(s.name.trim()));
  const ids = [...new Set(indoor.map((s) => flatOf(s)!))].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));

  const regionFlat: Record<number, string | "shared"> = {};
  const stamped = new Map<number, string>();
  for (const s of indoor) if (s.region !== null && !stamped.has(s.region)) stamped.set(s.region, flatOf(s)!);
  const outdoorRegions = new Set(stamps.filter((s) => OUTDOOR.test(s.name.trim()) && s.region !== null).map((s) => s.region!));
  for (const [r, f] of stamped) regionFlat[r] = f;

  const probe = Math.round(PROBE_M / mPerPt);
  for (const r of map.regions) {
    if (!map.inside(r.id) || stamped.has(r.id) || outdoorRegions.has(r.id)) continue;
    const contact = [...neighbours(map, r.id, probe, mPerPt, stamped)].sort((a, b) => b[1] - a[1]);
    // joins a flat only when it has a real stretch of wall in common and every other contact is a corner graze
    const real = contact.filter(([, m]) => m > GRAZE_M);
    regionFlat[r.id] = real.length === 1 ? real[0][0] : "shared";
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
