/**
 * The live walk-through: which rooms a visitor walks through and in which order, and where they stand in each.
 * The order is fixed by rules so every flat reads the same way: outside first (terrace, balcony, loggia), then the
 * living room, dining and kitchen, then bathroom and toilet, then the bedrooms and other rooms. Hall, corridor,
 * storage and technical rooms are walked through but not photographed. Within a group the nearest room comes next.
 */

export type WalkRoom = { name: string; label?: string; area: string | null; box: [number, number, number, number] };
export type Pt = [number, number];
/**
 * One photo of the walk: the room, where the camera stands and where it looks (both 0–1 on the 2D plan), what the
 * photo shows (left, ahead, right, near the camera, planned on the plan), the door to the next room as named on the
 * plan, and `exit`: where that door is in the finished photo (0–1), which the camera walks into on the way on.
 */
export type WalkStop = {
  id: string; name: string; area: string | null; room: number; from: Pt; to: Pt;
  left?: string; ahead?: string; right?: string; near?: string; door?: string; exit?: Pt;
  img?: string; busy?: boolean; since?: number; error?: string; prev?: string;
};

const test = (s: string, re: RegExp) => re.test(s.toLowerCase());
const SKIP = /\b(hall|corridor|korridor|flur|entr(y|ance|ée|ee)|diele|vorplatz|reduit|réduit|storage|abstell|technik|technical|keller|cellar|garderobe|cloak|closet|lift|stair|treppe|schacht|shaft|laundry|waschk)/;
const OUTDOOR = /(terrace|terrasse|balcon|balkon|balcony|loggia|sitzplatz|garden|garten|patio|deck|veranda|attika ?terr)/;
const BATH = /(bath|\bbad\b|badezimmer|dusche|shower|bagno|salle de bain|douche)/;
const TOILET = /(toilet|\bwc\b|w\.c|gäste|gaeste|powder|toilette|dusch.?wc)/;
const LIVING = /(living|wohn|lounge|salon|soggiorno|séjour|sejour|family)/;
const DINING = /(dining|essen|pranzo|repas)/;
const KITCHEN = /(kitchen|küche|kueche|cucina|cuisine)/;
const ROOM = /(bed|zimmer|schlaf|room|camera|chambre|master|guest|kid|child|office|study|büro|buero|arbeit|studio)/;

/** the walk group of a room (lower comes first), or null when the room is not photographed */
export function rankOf(r: Pick<WalkRoom, "name" | "label">): number | null {
  const s = `${r.name} ${r.label ?? ""}`;
  if (test(r.name, OUTDOOR)) return 0;
  if (test(s, BATH)) return 3;
  if (test(s, TOILET)) return 3.5;
  if (test(s, LIVING)) return 1;
  if (test(s, DINING)) return 1.3;
  if (test(s, KITCHEN)) return 1.6;
  if (test(s, SKIP)) return null;
  if (test(s, ROOM)) return 4;
  return 5;
}

const centre = (b: WalkRoom["box"]): Pt => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** the rooms to photograph, in walking order (indexes into `rooms`) */
export function walkOrder(rooms: WalkRoom[]): number[] {
  const left = rooms.map((r, i) => ({ i, rank: rankOf(r), c: centre(r.box) })).filter((x): x is { i: number; rank: number; c: Pt } => x.rank !== null);
  const out: number[] = [];
  let at: Pt | null = null;
  while (left.length) {
    const best = Math.min(...left.map((x) => x.rank));
    const group = left.filter((x) => x.rank === best);
    // the nearest room of the group; the first room of all is the largest of its group (the main terrace)
    const pick: { i: number; rank: number; c: Pt } = at ? group.reduce((a, b) => (dist(b.c, at!) < dist(a.c, at!) ? b : a)) : group.reduce((a, b) => (area(rooms[b.i]) > area(rooms[a.i]) ? b : a));
    out.push(pick.i);
    at = pick.c;
    left.splice(left.indexOf(pick), 1);
  }
  return out;
}
const area = (r: WalkRoom) => parseFloat(String(r.area ?? "").replace(",", ".")) || (r.box[2] - r.box[0]) * (r.box[3] - r.box[1]) * 100;

/**
 * Where to stand and look when nothing better is known (the planner can replace it): enter a room from the side of
 * the room before and look across it; on the first stop (the terrace) stand at its far side and look at the flat.
 * Points are in the same 0–1 space as the centres given.
 */
export function fallbackCamera(c: Pt[], k: number, box?: [Pt, Pt]): { from: Pt; to: Pt } {
  const me = c[k], other = k > 0 ? c[k - 1] : c[k + 1] ?? [me[0] + 0.1, me[1]];
  const dx = other[0] - me[0], dy = other[1] - me[1];
  const clamp = (p: Pt): Pt => (box ? [Math.min(box[1][0], Math.max(box[0][0], p[0])), Math.min(box[1][1], Math.max(box[0][1], p[1]))] : p);
  if (k === 0) return { from: clamp([me[0] - dx * 0.35, me[1] - dy * 0.35]), to: other };
  const from = clamp([me[0] + dx * 0.35, me[1] + dy * 0.35]);
  return { from, to: [me[0] - dx * 0.5, me[1] - dy * 0.5] };
}

/** a short spoken name for a stop, e.g. "Living / kitchen · 31 m²" */
export const stopTitle = (s: Pick<WalkStop, "name" | "area">) => [s.name, s.area].filter(Boolean).join(" · ");
