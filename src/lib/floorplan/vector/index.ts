import { extractPage } from "./extract";
import { doorsOf, flatsOf, type Flat } from "./flats";
import { boxOf, type Box } from "./geom";
import { OUTDOOR } from "./names";
import { isCad, scaleOf, sortRoles, type Roles } from "./roles";
import { findRooms, pause, regionAt, stairsFromHead, type CanvasFactory, type Path2DCtor, type RoomMap } from "./rooms";
import { assignStamps, hobsOf, inkOf, placeStamps, readStamps, sanitaryRooms, type Stamp } from "./stamps";
import { drawSvg, type Floor, type RoomLabel } from "./svg";
import type { Pt, VPath, VText } from "./types";

export { legendText, type Flat } from "./flats";

export type CleanPlan = {
  svg: string;
  scale: number;
  widthMm: number;
  heightMm: number;
  /** The building's box on the page: x, y, width, height as fractions 0–1 of the page. */
  crop: [number, number, number, number];
  flats: Flat[];
  /**
   * One entry per stamp. `m2Measured`: the measured m² of the stamp's region (for a region holding several stamps, an
   * open plan, the whole region's m² on each of them); `null` without a region. `flat`: the region's flat or "shared",
   * `null` for outdoor or unassigned stamps.
   */
  rooms: { num: string | null; name: string; m2Printed: number | null; m2Measured: number | null; flat: string | null }[];
  warnings: string[];
};

export type CleanPlanDeps = {
  pdfjs: typeof import("pdfjs-dist");
  canvas: CanvasFactory;
  Path2D: Path2DCtor;
  onStep?: (t: string) => void;
};

const SHARED_COLOR = "#ececec";
/** A flat's measured m² may differ from its printed m² by this share either way. */
const FLAT_TOLERANCE = 0.15;
/** A room with one stamp may measure this share more than printed, or this share less (finishes make rooms measure smaller). */
const ROOM_OVER = 0.15;
const ROOM_UNDER = 0.25;
/** Paths count as the building's when they lie within this of the wall cuts' box (metres). */
const BUILDING_REACH_M = 2.5;
/** White margin around the plan (pt on paper). */
const MARGIN = 20;
/** Small circles outside the building (survey marks) up to this size are left out (metres). */
const SURVEY_MARK_M = 0.18;
/** Plan scales the printed areas may give when the plan has no "1:NN" text. */
const SCALES = [10, 20, 25, 50, 100, 200, 250, 500];
const SCALE_GUESS = 50;

const mPerPtOf = (scale: number) => (scale * 0.0254) / 72;
const fmt = (v: number) => v.toFixed(1);

/** Scale from the printed areas: rooms measured at 1:50 against the areas of the stamps printed in them, snapped to a usual scale. */
async function scaleFromAreas(r: Roles, texts: VText[], W: number, H: number, cv: CanvasFactory, P: Path2DCtor): Promise<number | null> {
  const map = await findRooms(r, W, H, mPerPtOf(SCALE_GUESS), cv, P);
  const printed = new Map<number, number>();
  for (const s of assignStamps(readStamps(texts), map, [])) {
    if (s.inside && s.area !== null) printed.set(s.region!, (printed.get(s.region!) ?? 0) + s.area);
  }
  const ratios = [...printed].map(([id, a]) => a / map.regions[id].m2).sort((a, b) => a - b);
  if (!ratios.length) return null;
  const s = SCALE_GUESS * Math.sqrt(ratios[Math.floor(ratios.length / 2)]);
  return SCALES.reduce((a, b) => (Math.abs(Math.log(b / s)) < Math.abs(Math.log(a / s)) ? b : a));
}

/** A furniture point in region `id` (the dining table of an Essen): the furniture's centre there, or its point nearest that centre. */
function furnitureCentreOf(furniture: VPath[], map: RoomMap): (id: number) => Pt | null {
  const at = (p: Pt) => regionAt(map, p);
  return (id) => {
    const pts = furniture.flatMap((p) => p.pts).filter((p) => at(p) === id);
    if (!pts.length) return null;
    const c: Pt = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
    if (at(c) === id) return c;
    return pts.reduce((a, p) => (Math.hypot(p[0] - c[0], p[1] - c[1]) < Math.hypot(a[0] - c[0], a[1] - c[1]) ? p : a));
  };
}

const pct = (off: number) => `${off > 0 ? "+" : ""}${Math.round(off * 100)} %`;

/**
 * Area check of measured against printed m². Per flat: the measured m² of all its regions against the printed m² of its
 * indoor stamps, warning beyond ±15 %. Per region holding exactly one stamp with an area: warning when it measures more
 * than 15 % above or 25 % below the printed m². Regions holding two or more stamps (open plans) are checked only through
 * their flat. Returns the warnings and each region's measured m² (for a region with several stamps, the whole region's).
 */
export function areaCheck(stamps: Stamp[], map: RoomMap, flats: Flat[]): { measured: Map<number, number>; warnings: string[] } {
  const held = new Map<number, Stamp[]>();
  for (const s of stamps) if (s.region !== null) held.set(s.region, [...(held.get(s.region) ?? []), s]);
  const measured = new Map([...held.keys()].map((id) => [id, map.regions[id].m2]));
  const warnings: string[] = [];
  for (const f of flats) {
    const m = f.regions.reduce((a, id) => a + map.regions[id].m2, 0);
    const printed = f.m2;
    if (!f.regions.length || printed <= 0) continue;
    const off = (m - printed) / printed;
    if (Math.abs(off) > FLAT_TOLERANCE)
      warnings.push(`Wohnung ${f.id}: measured ${fmt(m)} m², printed ${fmt(printed)} m² (${pct(off)})`);
  }
  for (const [id, ss] of held) {
    if (ss.length !== 1 || ss[0].area === null || ss[0].area <= 0) continue;
    const s = ss[0], m = measured.get(id)!, off = (m - s.area!) / s.area!;
    if (off > ROOM_OVER || off < -ROOM_UNDER)
      warnings.push(`${`${s.num ?? ""} ${s.name}`.trim()}: measured ${fmt(m)} m², printed ${fmt(s.area!)} m² (${pct(off)})`);
  }
  return { measured, warnings };
}

/** Label group ids: `Raum-<num>`, or `Raum-<name>-<index>` for a stamp without number; made unique. */
function roomIds(stamps: Stamp[]): string[] {
  const seen = new Set<string>();
  return stamps.map((s, i) => {
    const base = `Raum-${s.num ?? `${s.name}-${i + 1}`}`.replace(/[^\p{L}\p{N}._-]+/gu, "-");
    let id = base;
    for (let k = 2; seen.has(id); k++) id = `${base}-${k}`;
    seen.add(id);
    return id;
  });
}

/**
 * Why a PDF gives no clean plan: "not-cad" – a picture, or fewer than 20 wall cuts; "no-layers" – CAD walls but no
 * named layers (without them legend samples become walls and the plan head lands in the plan); "no-stamps" – no room
 * stamps; "no-scale" – no "1:NN" text and no printed area to measure it from.
 */
export type NoPlan = { reason: "not-cad" | "no-layers" | "no-stamps" | "no-scale" };

/**
 * The clean whole-floor plan of a vector CAD PDF (page 1), in the "Wohnungen" look, or why there is none (`NoPlan`).
 * Runs on the main thread, yielding between its steps.
 */
export async function cleanPlanFromPdf(data: Uint8Array, deps: CleanPlanDeps): Promise<CleanPlan | NoPlan> {
  const { pdfjs, canvas: cv, Path2D: P, onStep } = deps;

  onStep?.("Reading the layers");
  await pause();
  const page = await extractPage(data, pdfjs);
  const r = sortRoles(page);
  const read = readStamps(page.texts);
  if (!isCad(r)) return { reason: "not-cad" };
  if (!page.layers.length) return { reason: "no-layers" };
  if (!read.length) return { reason: "no-stamps" };
  const W = Math.ceil(page.W), H = Math.ceil(page.H);

  onStep?.("Finding the rooms");
  await pause();
  let scale = scaleOf(page.texts);
  if (scale === null) {
    scale = await scaleFromAreas(r, page.texts, W, H, cv, P);
    if (scale === null) return { reason: "no-scale" };
    await pause();
  }
  const mPerPt = mPerPtOf(scale);
  const map = await findRooms(r, W, H, mPerPt, cv, P);
  const hobs = hobsOf(r.fittings, mPerPt);
  const stairs = stairsFromHead(r.head, map);

  onStep?.("Recognising the flats");
  await pause();
  const doors = doorsOf(map, mPerPt);
  const assigned = assignStamps(read, map, hobs, sanitaryRooms(r.fittings, map, hobs, mPerPt), doors.linked);
  const { flats, regionFlat, warnings: flatWarnings } = flatsOf(assigned, map, hobs, mPerPt, doors);
  const ink = inkOf([...r.fittings, ...r.furniture, ...r.openings], W, H, cv, P);
  await pause();
  const stamps = placeStamps(assigned, map, ink, furnitureCentreOf(r.furniture, map), hobs);
  const { measured, warnings: areaWarnings } = areaCheck(stamps, map, flats);
  const warnings = [...flatWarnings, ...areaWarnings];
  for (const s of stamps)
    if (s.region === null && !OUTDOOR.test(s.name)) warnings.push(`${`${s.num ?? ""} ${s.name}`.trim()}: no room found`);
  for (const f of flats) if (!f.regions.length) warnings.push(`Wohnung ${f.id}: no room found`);

  onStep?.("Drawing");
  await pause();
  // the building: the wall cuts' box, grown by every drawn path lying within reach of it (the plan head stays out)
  const core = boxOf(r.cut)!;
  const reach = BUILDING_REACH_M / mPerPt;
  const near = (p: VPath) => {
    const b = boxOf([p]);
    return b !== null && b[0] >= core[0] - reach && b[1] >= core[1] - reach && b[2] <= core[2] + reach && b[3] <= core[3] + reach;
  };
  const keep = (ps: VPath[]) => ps.filter(near);
  const surveyMark = (p: VPath) => {
    const b = boxOf([p]);
    if (!p.curve || b === null || Math.max(b[2] - b[0], b[3] - b[1]) * mPerPt > SURVEY_MARK_M) return false;
    const k = regionAt(map, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
    return k >= 0 && !map.inside(k);
  };
  const parts = {
    slabs: keep(r.slabs), stairs: keep(stairs), furniture: keep(r.furniture), fittings: keep(r.fittings.filter((p) => !surveyMark(p))),
    openings: keep(r.openings), walls: r.cut,
  };
  const b = boxOf(Object.values(parts).flat())!;
  const box: Box = [
    Math.max(0, b[0] - MARGIN), Math.max(0, b[1] - MARGIN), Math.min(page.W, b[2] + MARGIN), Math.min(page.H, b[3] + MARGIN),
  ];
  const crop: CleanPlan["crop"] = [box[0] / page.W, box[1] / page.H, (box[2] - box[0]) / page.W, (box[3] - box[1]) / page.H];

  const flatColor = new Map(flats.map((f) => [f.id, f.color]));
  const floors: Floor[] = map.regions
    .filter((g) => map.inside(g.id))
    .map((g) => {
      const wohnung = regionFlat[g.id] ?? "shared";
      return { region: g, wohnung, color: flatColor.get(wohnung) ?? SHARED_COLOR };
    });
  const ids = roomIds(stamps);
  const wohnungOf = (s: Stamp): string | null => {
    const f = s.region === null ? undefined : regionFlat[s.region];
    return f === undefined ? null : f;
  };
  const labels: RoomLabel[] = stamps.map((s, i) => ({ stamp: s, id: ids[i], wohnung: wohnungOf(s) }));
  const inBox = (s: Stamp) => s.x >= box[0] && s.y >= box[1] && s.x <= box[2] && s.y <= box[3];
  const { svg, widthMm, heightMm } = drawSvg({
    box, scale, floors, ...parts,
    rooms: labels.filter((l) => l.stamp.region !== null),
    outdoor: labels.filter((l) => l.stamp.region === null && OUTDOOR.test(l.stamp.name) && inBox(l.stamp)),
    flats,
  });

  return {
    svg, scale, widthMm, heightMm, crop, flats,
    rooms: stamps.map((s) => ({
      num: s.num, name: s.name, m2Printed: s.area,
      m2Measured: s.region === null ? null : Math.round(measured.get(s.region)! * 10) / 10,
      flat: wohnungOf(s),
    })),
    warnings,
  };
}
