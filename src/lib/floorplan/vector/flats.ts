import { BEDROOM, KITCHEN, LIVING, OUTDOOR, flatOf, is, known } from "./names";
import { regionAt, type RoomMap } from "./rooms";
import type { Stamp } from "./stamps";
import type { Pt } from "./types";

/** A flat: `rooms` is the Swiss room count, `m2` the printed living area, `regions` its room-map region ids. */
export type Flat = { id: string; color: string; rooms: number; m2: number; regions: number[] };

/** Flat pastels, in order of the sorted flat ids, cycled. */
const PALETTE = ["#d9e6f6", "#d7eedb", "#f8e6c8", "#f3dbe6", "#e6e0f5", "#fbefc4"];
/** Wall probe: rays cross at most this much solid wall to find the room behind it (metres). */
const PROBE_M = 0.64;
/** Opening length up to this is a graze, not a door (metres). */
const GRAZE_M_OPEN = 0.3;
/** Wall contact up to this is a corner graze, ignored in the no-door fallback (metres). */
const GRAZE_M = 0.3;
/** Pixel step of the contact scan along a room's edge (px). */
const SCAN_STEP = 2;

/**
 * Swiss room count: every Zimmer, one for a living area (Wohnen / Essen / Wohnzimmer together), half for the kitchen.
 * Names the plan does not know (`known`) count for nothing.
 */
export function swissRooms(names: string[], hasKitchen: boolean): number {
  const ok = names.filter(known);
  const zi = ok.filter((n) => BEDROOM.test(n.trim())).length;
  const living = ok.some((n) => LIVING.test(n)) ? 1 : 0;
  return zi + living + (hasKitchen ? 0.5 : 0);
}

/** `Wohnung 23 · 4.5 Zi · 96.8 m²` (rooms with a decimal only for .5, area one decimal). */
export function legendText(f: Flat): string {
  const zi = Number.isInteger(f.rooms) ? String(f.rooms) : f.rooms.toFixed(1);
  return `Wohnung ${f.id} · ${zi} Zi · ${f.m2.toFixed(1)} m²`;
}

type Contact = { open: number; wall: number };

/**
 * What a room touches: for every other region its rays reach, `wall` = metres of edge from which a ray crosses at most
 * `probe` px of non-region pixels to it, `open` = the same for rays that cross no wall-cut pixel (`map.cut`: a door
 * opening, its leaf or arc strokes; solid walls are cut). Without `map.cut` every crossed pixel counts as cut. One ray per
 * edge pixel (every SCAN_STEP-th line) in each of 4 directions, so a door's side tongues also count as wall; the metres
 * are a measure, not exact lengths.
 */
function contactsOf(map: RoomMap, id: number, probe: number, mPerPt: number): Map<number, Contact> {
  const out = new Map<number, Contact>();
  const [x0, y0, x1, y1] = map.regions[id].box;
  const { W, H, lab, cut } = map;
  const dirs: Pt[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (lab[y * W + x] !== id) continue;
      for (const [dx, dy] of dirs) {
        if ((dx !== 0 ? y : x) % SCAN_STEP !== 0) continue; // sample every SCAN_STEP-th line along the edge
        const ex = x + dx, ey = y + dy;
        if (ex >= 0 && ey >= 0 && ex < W && ey < H && lab[ey * W + ex] === id) continue; // not an edge pixel this way
        let gap = 0, cuts = 0;
        for (let k = 1; k <= probe + gap; k++) {
          const nx = x + dx * k, ny = y + dy * k;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) break;
          const v = lab[ny * W + nx];
          if (v === id) continue;
          if (v === -1) {
            if (++gap > probe) break;
            if (!cut || cut[ny * W + nx]) cuts++;
            continue;
          }
          const c = out.get(v) ?? { open: 0, wall: 0 };
          c.wall += SCAN_STEP * mPerPt;
          if (cuts === 0) c.open += SCAN_STEP * mPerPt;
          out.set(v, c);
          break;
        }
      }
    }
  }
  return out;
}

type ContactsOf = (id: number) => Map<number, Contact> | undefined;

/** Door link: opening contact above GRAZE_M_OPEN between rooms `u` and `v`, measured from either side. */
const doorLink = (contacts: ContactsOf, u: number, v: number): boolean =>
  (contacts(u)?.get(v)?.open ?? 0) > GRAZE_M_OPEN || (contacts(v)?.get(u)?.open ?? 0) > GRAZE_M_OPEN;

/** The rooms' contacts, each measured once when first asked for, and the door links they give. */
export type Doors = { contacts: (id: number) => Map<number, Contact>; linked: (u: number, v: number) => boolean };

export function doorsOf(map: RoomMap, mPerPt: number): Doors {
  const probe = Math.round(PROBE_M / mPerPt);
  const seen = new Map<number, Map<number, Contact>>();
  const contacts = (id: number) => {
    let c = seen.get(id);
    if (!c) seen.set(id, (c = contactsOf(map, id, probe, mPerPt)));
    return c;
  };
  return { contacts, linked: (u, v) => doorLink(contacts, u, v) };
}

/**
 * Decides unstamped rooms `ids` from their contacts (`pick` = metres of opening or wall contact, above `min` counts),
 * independent of their order. A room reaching two or more flats is shared at once (reach only grows), and so is a room
 * that reaches no flat but has a door into a room already shared (a lift or Waschküche off the stair hall). One that
 * reaches a single flat joins it only when no room it touches is still undecided. When a round makes no progress, each
 * group of linked undecided rooms joins the flat they all reach if that is a single one, and is shared if it reaches several.
 * Returns the rooms that reach no flat at all (and touch only such rooms).
 */
function decide(
  ids: number[], contacts: Map<number, Map<number, Contact>>, assigned: Map<number, string>,
  regionFlat: Record<number, string | "shared">, pick: (c: Contact) => number, min: number,
): number[] {
  const undecided = new Set(ids);
  const link = (u: number, v: number) => (contacts.get(u)!.get(v) ? pick(contacts.get(u)!.get(v)!) > min : false) || (contacts.get(v)?.get(u) ? pick(contacts.get(v)!.get(u)!) > min : false);
  const reach = (u: number): Set<string> => {
    const sum = new Map<string, number>();
    for (const [v, k] of contacts.get(u)!) {
      const f = assigned.get(v);
      if (f !== undefined) sum.set(f, (sum.get(f) ?? 0) + pick(k));
    }
    return new Set([...sum].filter(([, m]) => m > min).map(([f]) => f));
  };
  const join = (u: number, f: string | "shared") => {
    regionFlat[u] = f;
    if (f !== "shared") assigned.set(u, f);
    undecided.delete(u);
  };
  for (;;) {
    const round: [number, string | "shared"][] = [];
    for (const u of undecided) {
      const f = reach(u);
      const offShared = f.size === 0 && [...contacts.keys()].some((v) => regionFlat[v] === "shared" && doorLink((id) => contacts.get(id), u, v));
      if (f.size >= 2 || offShared) round.push([u, "shared"]);
      else if (f.size === 1 && ![...undecided].some((v) => v !== u && link(u, v))) round.push([u, [...f][0]]);
    }
    if (round.length) {
      for (const [u, f] of round) join(u, f);
      continue;
    }
    // no progress: groups of linked undecided rooms
    const seen = new Set<number>();
    const groups: number[][] = [];
    for (const u of undecided) {
      if (seen.has(u)) continue;
      const g = [u];
      seen.add(u);
      for (let i = 0; i < g.length; i++) for (const v of undecided)
          if (!seen.has(v) && link(g[i], v)) {
            seen.add(v);
            g.push(v);
          }
      groups.push(g);
    }
    let any = false;
    for (const g of groups) {
      const fs = new Set(g.flatMap((u) => [...reach(u)]));
      if (fs.size === 0) continue;
      any = true;
      for (const u of g) regionFlat[u] = fs.size === 1 ? [...fs][0] : "shared";
      const flat = fs.size === 1 ? [...fs][0] : null;
      for (const u of g) {
        if (flat) assigned.set(u, flat);
        undecided.delete(u);
      }
    }
    if (!any) return [...undecided];
  }
}

/**
 * Groups stamps into flats by number prefix. Stamps without a number or outdoor ones never define a flat, nor count
 * for its rooms or m². An unstamped room (the stair hall, or e.g. the Entrée of flat 22) is decided by access: if its
 * openings (doors, rays that cross no wall cut) lead into exactly one flat it joins it, if into two or more it is
 * shared – see `decide` for the order-free details; a room whose only doors lead to the shared hall is shared too.
 * Only a room with no door to any inside room falls back to wall contact (rays through at most 0.64 m of wall): one
 * flat above GRAZE_M joins, anything else is shared. Doors to the outside (region 0, windows) do not count.
 * Warnings: no room numbers at all; a room holding stamps of two or more flats (it joins the first); a stamp placed
 * from outside the plan into a room with no door to another room of its flat; a room name the plan does not know.
 */
export function flatsOf(
  stamps: Stamp[], map: RoomMap, hobs: Pt[], mPerPt: number, doors: Doors = doorsOf(map, mPerPt),
): { flats: Flat[]; regionFlat: Record<number, string | "shared">; warnings: string[] } {
  const warnings: string[] = [];
  const indoor = stamps.filter((s) => s.num !== null && !OUTDOOR.test(s.name.trim()));
  const ids = [...new Set(indoor.map((s) => flatOf(s)!))].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));

  const regionFlat: Record<number, string | "shared"> = {};
  const assigned = new Map<number, string>(); // region -> flat (stamped or joined)
  if (stamps.length && !indoor.length) warnings.push("No room numbers found: flats not recognised");
  for (const s of indoor) if (s.region !== null && !assigned.has(s.region)) assigned.set(s.region, flatOf(s)!);
  for (const id of new Set(indoor.map((s) => s.region))) {
    if (id === null) continue;
    const here = indoor.filter((s) => s.region === id);
    const fs = [...new Set(here.map((s) => flatOf(s)!))];
    if (fs.length > 1) warnings.push(`Room ${here.map((s) => s.num).join(", ")} holds stamps of flats ${fs.join(", ")}`);
  }
  const outdoorRegions = new Set(stamps.filter((s) => OUTDOOR.test(s.name.trim()) && s.region !== null).map((s) => s.region!));
  for (const [r, f] of assigned) regionFlat[r] = f;

  const pending = map.regions.filter((r) => map.inside(r.id) && !assigned.has(r.id) && !outdoorRegions.has(r.id)).map((r) => r.id);
  const contacts = new Map(pending.map((id) => [id, doors.contacts(id)]));

  const undecided = decide(pending, contacts, assigned, regionFlat, (k) => k.open, GRAZE_M_OPEN);
  // a room left with a door to another inside room is not decided by its walls
  const hasDoor = (u: number) =>
    [...contacts.get(u)!.keys(), ...contacts.keys()].some((v) => v !== u && map.inside(v) && doorLink((id) => contacts.get(id), u, v));
  const noDoor = undecided.filter((u) => !hasDoor(u));
  for (const id of undecided) if (hasDoor(id)) regionFlat[id] = "shared";
  for (const id of decide(noDoor, contacts, assigned, regionFlat, (k) => k.wall, GRAZE_M)) regionFlat[id] = "shared";

  const hobRegions = new Set<number>();
  for (const h of hobs) {
    const id = regionAt(map, h);
    if (id >= 0) hobRegions.add(id);
  }

  const flats = ids.map((id, i): Flat => {
    const mine = indoor.filter((s) => flatOf(s) === id);
    const regions = Object.keys(regionFlat).map(Number).filter((r) => regionFlat[r] === id).sort((a, b) => a - b);
    const hasKitchen = mine.some((s) => is(KITCHEN, s.name)) || regions.some((r) => hobRegions.has(r));
    const m2 = mine.reduce((a, s) => a + (s.area ?? 0), 0);
    return {
      id, color: PALETTE[i % PALETTE.length], rooms: swissRooms(mine.map((s) => s.name), hasKitchen),
      m2: Math.round(m2 * 10) / 10, regions,
    };
  });
  // a stamp the architect printed outside the plan, placed by its kind into a room its flat cannot be reached from
  for (const s of indoor) {
    if (s.inside || s.region === null) continue;
    const f = flatOf(s)!, id = s.region;
    const others = Object.keys(regionFlat).map(Number).filter((r) => r !== id && regionFlat[r] === f);
    if (others.length && !others.some((r) => doors.linked(id, r)))
      warnings.push(`${`${s.num} ${s.name}`.trim()}: its room is not reached from flat ${f}`);
  }
  for (const s of stamps) if (!known(s.name)) warnings.push(`${s.num ?? ""}: room name '${s.name}' not recognised`);
  return { flats, regionFlat, warnings };
}
