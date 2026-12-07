import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";
import { legendText, type Flat } from "../flats";
import { areaCheck, cleanPlanFromPdf } from "../index";
import { sortRoles } from "../roles";
import type { CanvasFactory, Path2DCtor, Region, RoomMap } from "../rooms";
import type { Stamp } from "../stamps";
import { drawSvg } from "../svg";
import { pdfOf } from "./pdfOf";

let napi: typeof import("@napi-rs/canvas") | null = null;
try {
  napi = await import("@napi-rs/canvas");
} catch {
  napi = null;
}
const cv: CanvasFactory = (w, h) => napi!.createCanvas(w, h) as unknown as ReturnType<CanvasFactory>;
const P = (): Path2DCtor => napi!.Path2D as unknown as Path2DCtor;
const deps = (onStep?: (t: string) => void) => ({ pdfjs: pdfjs as unknown as typeof import("pdfjs-dist"), canvas: cv, Path2D: P(), onStep });

const GROUPS = ["Hintergrund", "Boeden", "Balkone", "Treppe", "Moebel", "Einbauten-Sanitaer-Kueche", "Fenster-Tueren", "Waende", "Raeume-Text", "Legende"];

describe("drawSvg", () => {
  const region: Region = { id: 3, m2: 10, box: [10, 10, 60, 60], c: [35, 35], poly: [[10, 10], [60, 10], [60, 60], [10, 60]] };
  const flat: Flat = { id: "21", color: "#d9e6f6", rooms: 2.5, m2: 50.7, regions: [3] };
  const { svg, widthMm, heightMm } = drawSvg({
    box: [0, 0, 720, 360], scale: 50,
    floors: [{ region, wohnung: "21", color: flat.color }],
    slabs: [], stairs: [], furniture: [], fittings: [], openings: [], walls: [],
    rooms: [{ stamp: { name: "Wc & <Du>", num: "21.1", area: 6.2, x: 20, y: 20, region: 3, inside: true }, id: "Raum-21.1", wohnung: "21" }],
    outdoor: [],
    flats: [flat],
  });
  it("has the named groups in order, at paper size in mm with a point viewBox", () => {
    const at = GROUPS.map((id) => svg.indexOf(`<g id="${id}">`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(widthMm).toBeCloseTo(254, 1);
    expect(heightMm).toBeGreaterThan(127); // plan 127 mm + the legend strip
    expect(svg).toMatch(/width="254mm"/);
    expect(svg).toMatch(/viewBox="0 0 720 /);
  });
  it("marks floors and rooms with their flat, escapes text and prints the legend", () => {
    expect(svg).toContain('<path id="Boden-3" data-wohnung="21"');
    expect(svg).toContain('<g id="Raum-21.1" data-wohnung="21">');
    expect(svg).toContain("Wc &amp; &lt;Du&gt;");
    expect(svg).toContain(">6.2 m²</text>");
    expect(svg).toContain(`>${legendText(flat)}</text>`);
  });
});

describe("drawSvg legend on narrow plans", () => {
  const fl = (id: string): Flat => ({ id, color: "#d9e6f6", rooms: 2.5, m2: 50, regions: [] });
  it.each([500, 700, 1000])("keeps every legend swatch inside the viewBox at %i pt wide", (w) => {
    const { svg } = drawSvg({
      box: [0, 0, w, 300], scale: 50, floors: [], slabs: [], stairs: [], furniture: [], fittings: [], openings: [], walls: [],
      rooms: [], outdoor: [], flats: [fl("1"), fl("2"), fl("3")],
    });
    const [vx, vy, vw, vh] = /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);
    const swatches = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="(\d+)" height="(\d+)" rx="3"/g)].map((m) => m.slice(1).map(Number));
    expect(swatches).toHaveLength(3);
    for (const [x, y, sw, sh] of swatches) {
      expect(y + sh).toBeLessThanOrEqual(vy + vh);
      expect(x + sw).toBeLessThanOrEqual(vx + vw);
    }
  });
});

describe("areaCheck", () => {
  /** Regions 1, 2, … with the given measured m² (geometry is not used by the check). */
  const mapOf = (m2: number[]): RoomMap => {
    const regions: Region[] = [0, ...m2].map((a, id) => ({ id, m2: a, box: [0, 0, 1, 1], c: [0, 0], poly: [] }));
    return { W: 1, H: 1, lab: new Int32Array(1), regions, inside: (id) => id >= 1 && id < regions.length };
  };
  const st = (name: string, num: string, area: number, region: number | null): Stamp => ({ name, num, area, x: 0, y: 0, region, inside: true });
  /** `m2`: the flat's printed m² (its indoor stamps), as `flatsOf` sums it. */
  const flat = (id: string, regions: number[], m2: number): Flat => ({ id, color: "#d9e6f6", rooms: 1, m2, regions });

  it("warns when a single-stamp room measures 20 % over printed", () => {
    // room 1: 12 measured vs 10 printed (+20 %); flat total 12 + 40 = 52 vs 50 (+4 %)
    const { warnings, measured } = areaCheck(
      [st("Zimmer", "21.1", 10, 1), st("Zimmer", "21.2", 40, 2)], mapOf([12, 40]), [flat("21", [1, 2], 50)],
    );
    expect(warnings).toEqual(["21.1 Zimmer: measured 12.0 m², printed 10.0 m² (+20 %)"]);
    expect(measured.get(1)).toBe(12);
  });
  it("does not warn when a single-stamp room measures 20 % under printed", () => {
    // room 1: 8 vs 10 (-20 %); flat total 8 + 40 = 48 vs 50 (-4 %)
    const { warnings } = areaCheck([st("Wc/Du", "21.1", 10, 1), st("Zimmer", "21.2", 40, 2)], mapOf([8, 40]), [flat("21", [1, 2], 50)]);
    expect(warnings).toEqual([]);
  });
  it("warns when a single-stamp room measures more than 25 % under printed", () => {
    const { warnings } = areaCheck([st("Wc/Du", "21.1", 10, 1), st("Zimmer", "21.2", 40, 2)], mapOf([7, 43]), [flat("21", [1, 2], 50)]);
    expect(warnings).toEqual(["21.1 Wc/Du: measured 7.0 m², printed 10.0 m² (-30 %)"]);
  });
  it("takes the flat's printed m² from the flat, not from its own sum of the stamps", () => {
    // stamps 10 + 40 = 50, the flat says 40: measured 12 + 40 = 52 is +30 % of 40
    const { warnings } = areaCheck([st("Zimmer", "21.1", 10, 1), st("Zimmer", "21.2", 40, 2)], mapOf([11, 41]), [flat("21", [1, 2], 40)]);
    expect(warnings).toEqual(["Wohnung 21: measured 52.0 m², printed 40.0 m² (+30 %)"]);
  });
  it("warns when a flat measures 20 % under printed, and checks open plans only through their flat", () => {
    // region 1 holds two stamps (open plan, 16 vs 20 printed = -20 %, no room warning); flat: 16 + 40 = 56 vs 70 (-20 %)
    const stamps = [st("Küche", "22.1", 8, 1), st("Essen", "22.2", 12, 1), st("Zimmer", "22.3", 50, 2), st("Balkon", "22.4", 9, null)];
    const { warnings, measured } = areaCheck(stamps, mapOf([16, 40]), [flat("22", [1, 2], 70)]);
    // room 2 at -20 % is within the room bound; the outdoor Balkon does not count in the flat's printed m²
    expect(warnings).toEqual(["Wohnung 22: measured 56.0 m², printed 70.0 m² (-20 %)"]);
    expect(measured.get(1)).toBe(16);
  });
});

/** 20 hatched wall cuts in a row (CAD walls for `isCad`), optionally on an optional-content layer, plus `extra` content. */
function wallsPdf(o: { layer?: string; extra?: string } = {}): Uint8Array {
  const cuts = Array.from({ length: 20 }, (_, i) => `${40 + i * 25} 400 20 20 re f ${45 + i * 25} 405 m ${55 + i * 25} 415 l S`).join("\n");
  const walls = `0 0 0 rg 0 0 0 RG 0.2 w\n${cuts}`;
  const content = (o.layer ? `/OC /oc1 BDC\n${walls}\nEMC` : walls) + (o.extra ? `\n${o.extra}` : "");
  return pdfOf(content, {
    resources: `${o.layer ? "/Properties << /oc1 5 0 R >>" : ""} /Font << /F1 6 0 R >>`,
    objects: [`<< /Type /OCG /Name (${o.layer ?? "unused"}) >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
    catalog: o.layer ? "/OCProperties << /OCGs [5 0 R] /D << /Order [5 0 R] >> >>" : "",
  });
}
/** A room stamp as text: name, number below it, area below and right (PDF y up). */
const stampText = "BT /F1 12 Tf 60 300 Td (Zimmer) Tj ET BT /F1 12 Tf 66 282 Td (21.1) Tj ET BT /F1 8 Tf 96 268 Td (12.0 m) Tj ET";

describe.skipIf(!napi)("cleanPlanFromPdf without a clean plan says why", () => {
  it("a picture or a page without CAD walls: not-cad", async () => {
    expect(await cleanPlanFromPdf(pdfOf("0 0 0 rg 100 100 200 150 re f"), deps())).toEqual({ reason: "not-cad" });
  });
  it("CAD walls but no layers: no-layers", async () => {
    expect(await cleanPlanFromPdf(wallsPdf({ extra: stampText }), deps())).toEqual({ reason: "no-layers" });
  });
  it("CAD walls on layers but no room stamps: no-stamps", async () => {
    expect(await cleanPlanFromPdf(wallsPdf({ layer: "010 Aussenwaende" }), deps())).toEqual({ reason: "no-stamps" });
  });
  it("stamps but no scale, neither printed nor from the stamps' areas: no-scale", async () => {
    expect(await cleanPlanFromPdf(wallsPdf({ layer: "010 Aussenwaende", extra: stampText }), deps())).toEqual({ reason: "no-scale" });
  });
});

const FIX = "test-fixtures/archicad-1og.pdf";
describe.skipIf(!napi || !existsSync(FIX))("cleanPlanFromPdf on the Archicad plan", () => {
  it("draws the whole floor in the Wohnungen look, without warnings", async () => {
    const steps: string[] = [];
    const plan = await cleanPlanFromPdf(new Uint8Array(readFileSync(FIX)), deps((t) => steps.push(t)));
    if (!("svg" in plan)) throw new Error(`no clean plan: ${plan.reason}`);
    const p = plan;
    expect(steps).toEqual(["Reading the layers", "Finding the rooms", "Recognising the flats", "Drawing"]);
    for (const id of GROUPS) expect(p.svg, id).toContain(`<g id="${id}">`);
    expect(p.svg.match(/id="Raum-/g)).toHaveLength(16);
    expect(p.scale).toBe(50);
    expect(p.flats.map(legendText)).toEqual([
      "Wohnung 21 · 4.5 Zi · 88.6 m²",
      "Wohnung 22 · 2.5 Zi · 50.7 m²",
      "Wohnung 23 · 4.5 Zi · 96.8 m²",
    ]);
    expect(p.rooms).toHaveLength(16);
    expect(p.rooms.every((r) => r.flat !== null && r.m2Measured !== null)).toBe(true);
    const [x, y, w, h] = p.crop;
    expect(x).toBeGreaterThan(0.2); // the plan head on the left is left out
    expect(y).toBeGreaterThan(0);
    expect(x + w).toBeLessThan(1);
    expect(y + h).toBeLessThan(1);
    expect(p.widthMm).toBeCloseTo(((w * 2664.57) * 25.4) / 72, 0);
    expect(p.svg).toContain('data-wohnung="shared"');
    expect(p.warnings).toEqual([]);
    // every wall cut and every window/door line of the plan is drawn, once
    const r = sortRoles(await extractPage(new Uint8Array(readFileSync(FIX)), pdfjs));
    const paths = (id: string) => {
      const at = p.svg.indexOf(`<g id="${id}">`);
      return (p.svg.slice(at, p.svg.indexOf("</g>", at)).match(/<path /g) ?? []).length;
    };
    expect(paths("Waende")).toBe(r.cut.length);
    expect(paths("Fenster-Tueren")).toBe(r.openings.length);
  }, 60_000);
});
