import { legendText, type Flat } from "./flats";
import type { Region } from "./rooms";
import type { Stamp } from "./stamps";
import type { Pt, VPath } from "./types";

/** The "Wohnungen" look. */
const INK = "#2b2b2b";
const LINE = "#555";
const SOFT = "#b5b5b5";
const SLAB = "#ebebeb";
const SHARED = "#ececec";
const WHITE = "#ffffff";
const FONT = "Avenir Next, Avenir, Helvetica Neue, sans-serif";

/** Floors are stroked in their own colour this wide (pt) so they run under the walls. */
const FLOOR_BLEED = 6;
/** Room label: name baseline and area baseline below the label box's top (pt), sizes (pt). */
const NAME_DY = 8;
const AREA_DY = 21;
const NAME_SIZE = 10;
const AREA_SIZE = 9;
/** Legend strip below the plan: its height per row, swatch size, column width, gap to the plan (pt). */
const LEGEND_ROW = 40;
const LEGEND_TOP = 22;
const LEGEND_BOTTOM = 26;
const SWATCH = 22;
const LEGEND_COL = 230;
const LEGEND_SIZE = 11;
/** Wall-layer lines thicker than this are drawn heavier (pt). */
const THICK_LINE = 0.33;

const PT_TO_MM = 25.4 / 72;

export type Floor = { region: Region; wohnung: string | "shared"; color: string };
export type RoomLabel = { stamp: Stamp; id: string; wohnung: string | null };

export type Drawing = {
  /** Plan box in page points: x0, y0, x1, y1 (already with its margin). */
  box: [number, number, number, number];
  scale: number;
  floors: Floor[];
  slabs: VPath[];
  stairs: VPath[];
  furniture: VPath[];
  fittings: VPath[];
  openings: VPath[];
  walls: VPath[];
  /** Labels inside rooms (Raeume-Text) and outdoor labels at their printed spot (Balkone). */
  rooms: RoomLabel[];
  outdoor: RoomLabel[];
  flats: Flat[];
};

/** Escapes text and attribute values for XML. */
export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const n = (v: number): string => String(Math.round(v * 100) / 100);
const g = (id: string, body: string[]): string => `<g id="${id}">\n${body.join("\n")}${body.length ? "\n" : ""}</g>`;
const path = (p: VPath, attrs: string): string => `<path d="${p.d}" ${p.eo ? 'fill-rule="evenodd" ' : ""}${attrs}/>`;
const polyD = (poly: Pt[]): string => "M" + poly.map(([x, y]) => `${n(x)} ${n(y)}`).join("L") + "Z";

function label({ stamp: s, id, wohnung }: RoomLabel): string {
  const data = wohnung === null ? "" : ` data-wohnung="${esc(wohnung)}"`;
  const name = `<text x="${n(s.x)}" y="${n(s.y + NAME_DY)}" font-family="${FONT}" font-size="${NAME_SIZE}" font-weight="600" fill="${INK}">${esc(s.name)}</text>`;
  const area = s.area === null ? "" : `<text x="${n(s.x)}" y="${n(s.y + AREA_DY)}" font-family="${FONT}" font-size="${AREA_SIZE}" fill="${LINE}">${s.area.toFixed(1)} m²</text>`;
  return `<g id="${esc(id)}"${data}>${name}${area}</g>`;
}

/** Legend columns that fit a plan `w` wide, inside its side margins (LEGEND_TOP each side); at least one. */
const legendCols = (w: number): number => Math.max(1, Math.floor((w - 2 * LEGEND_TOP) / LEGEND_COL));

/** Legend rows below the plan, `cols` entries per row. */
function legend(flats: Flat[], x0: number, top: number, cols: number): string[] {
  return flats.map((f, i) => {
    const x = x0 + (i % cols) * LEGEND_COL, y = top + Math.floor(i / cols) * LEGEND_ROW;
    return `<g id="Legende-Wohnung-${esc(f.id)}" data-wohnung="${esc(f.id)}"><rect x="${n(x)}" y="${n(y)}" width="${SWATCH}" height="${SWATCH}" rx="3" fill="${f.color}" stroke="${INK}" stroke-width="0.4"/><text x="${n(x + SWATCH + 10)}" y="${n(y + SWATCH / 2 + 4)}" font-family="${FONT}" font-size="${LEGEND_SIZE}" font-weight="600" fill="${INK}">${esc(legendText(f))}</text></g>`;
  });
}

/**
 * The clean plan as SVG, in page points 1:1 (viewBox) at paper size in mm, so it prints at the plan's own scale.
 * Named top-level groups (Illustrator / Affinity layers) from the background up; the legend sits below the plan.
 */
export function drawSvg(d: Drawing): { svg: string; widthMm: number; heightMm: number } {
  const [x0, y0, x1, y1] = d.box;
  const w = x1 - x0;
  const cols = legendCols(w);
  const rows = Math.ceil(d.flats.length / cols);
  const h = y1 - y0 + (rows ? LEGEND_TOP + (rows - 1) * LEGEND_ROW + SWATCH + LEGEND_BOTTOM : 0);
  const widthMm = Math.round(w * PT_TO_MM * 10) / 10, heightMm = Math.round(h * PT_TO_MM * 10) / 10;

  const groups = [
    g("Hintergrund", [`<rect x="${n(x0)}" y="${n(y0)}" width="${n(w)}" height="${n(h)}" fill="${WHITE}"/>`]),
    g("Boeden", d.floors.filter((f) => f.region.poly.length > 2).map((f) =>
      `<path id="Boden-${f.region.id}" data-wohnung="${esc(f.wohnung)}" d="${polyD(f.region.poly)}" fill="${f.color}" stroke="${f.color}" stroke-width="${FLOOR_BLEED}" stroke-linejoin="round"/>`)),
    g("Balkone", [...d.slabs.map((p) => path(p, `fill="${SLAB}" stroke="none"`)), ...d.outdoor.map(label)]),
    g("Treppe", d.stairs.map((p) => path(p, p.fill && !p.stroke ? `fill="${LINE}" stroke="none"` : `fill="none" stroke="${LINE}" stroke-width="0.45"`))),
    g("Moebel", d.furniture.filter((p) => p.stroke).map((p) => path(p, `fill="none" stroke="${SOFT}" stroke-width="0.35"`))),
    g("Einbauten-Sanitaer-Kueche", d.fittings.map((p) => path(p, p.stroke ? `fill="none" stroke="${LINE}" stroke-width="0.4"` : `fill="${LINE}" stroke="none"`))),
    g("Fenster-Tueren", d.openings.map((p) => path(p, `fill="none" stroke="${LINE}" stroke-width="${p.lw > THICK_LINE ? 0.6 : 0.4}"`))),
    g("Waende", d.walls.map((p) => path(p, `fill="${INK}" stroke="${INK}" stroke-width="0.3"`))),
    g("Raeume-Text", d.rooms.map(label)),
    g("Legende", legend(d.flats, x0 + LEGEND_TOP, y1 + LEGEND_TOP, cols)),
  ];
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${n(w * PT_TO_MM)}mm" height="${n(h * PT_TO_MM)}mm" viewBox="${n(x0)} ${n(y0)} ${n(w)} ${n(h)}">
<title>Grundriss 1:${d.scale}</title>
${groups.join("\n")}
</svg>
`;
  return { svg, widthMm, heightMm };
}
