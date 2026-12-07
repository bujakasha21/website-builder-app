import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";
import { isCad, isYellow, roleOfLayer, scaleOf, sortRoles, type Roles } from "../roles";
import type { Pt, VPath, VectorPage } from "../types";

const mk = (layer: string, pts: Pt[], o: Partial<VPath> = {}): VPath => ({
  layer, d: "M" + pts.map((p) => p.join(" ")).join("L"), pts,
  stroke: null, fill: null, eo: false, lw: 0.1, alpha: 1, curve: false, ...o,
});
const page = (paths: VPath[], layers = ["010 Aussenwände"]): VectorPage => ({ W: 200, H: 100, paths, texts: [], layers });
const rect = (layer: string): VPath =>
  mk(layer, [[0, 0], [100, 0], [100, 20], [0, 20]], { fill: "#ffffff" });

describe("roleOfLayer", () => {
  it("maps layer names to roles", () => {
    expect(roleOfLayer("255 Plangrafik Bodenbeläge")).toBe("floor");
    expect(roleOfLayer("800 Plankopf")).toBe("head");
    expect(roleOfLayer("805 Plankopf - Legenden")).toBe("head");
    expect(roleOfLayer("110 Bemassungen Ausführung")).toBe("drop");
    expect(roleOfLayer("060 Möbel Einbau")).toBe("furniture");
    expect(roleOfLayer("065 Möbel Einrichtung")).toBe("furniture");
    expect(roleOfLayer("010 Aussenwände")).toBe("wall");
    expect(roleOfLayer("010 Aussenwände Dämmung")).toBe("wall");
    expect(roleOfLayer("255 Plangrafiken")).toBe("fitting");
    expect(roleOfLayer("Whatever")).toBe("fitting");
  });
});

describe("sortRoles", () => {
  it("finds cut polygons by their hatching and drops the hatch", () => {
    const hatch = [0, 1, 2].map((i) => mk("010 Aussenwände", [[10 + i * 10, 2], [20 + i * 10, 12]], { stroke: "#000" }));
    const outside = mk("010 Aussenwände", [[300, 5], [310, 15]], { stroke: "#000" });
    const r = sortRoles(page([rect("010 Aussenwände"), ...hatch, outside]));
    expect(r.cut).toHaveLength(1);
    expect(r.hatch).toBe(3);
    for (const h of hatch) expect(r.openings).not.toContain(h);
    expect(r.openings).toContain(outside);
  });
  it("ignores unhatched polygons, white strokes and pattern fills", () => {
    const r = sortRoles(page([
      rect("010 Aussenwände"),
      mk("010 Aussenwände", [[0, 0], [5, 5]], { stroke: "#ffffff", lw: 1 }),
    ]));
    expect(r.cut).toHaveLength(0);
    expect(r.openings).toHaveLength(0);
    const pat = { ...rect("010 Aussenwände"), fill: "pattern" };
    const h = mk("010 Aussenwände", [[10, 2], [20, 12]], { stroke: "#000" });
    expect(sortRoles(page([pat, h])).cut).toHaveLength(0);
  });
  it("sorts fittings, slabs, furniture, floor lines and head", () => {
    const fit = mk("255 Plangrafiken", [[0, 0], [5, 5]], { stroke: "#000" });
    const yellow = mk("255 Plangrafiken", [[0, 0], [5, 5]], { stroke: "#e6b708" });
    const slab = mk("255 Plangrafiken", [[0, 0], [5, 0], [5, 5]], { fill: "#eee", alpha: 0.5 });
    const furn = mk("060 Möbel Einbau", [[0, 0], [5, 5]], { stroke: "#000" });
    const fl = mk("255 Plangrafik Bodenbeläge", [[0, 0], [5, 5]], { stroke: "#000" });
    const pink = mk("255 Plangrafik Bodenbeläge", [[0, 0], [5, 5]], { stroke: "#fed4d8" });
    const head = mk("800 Plankopf", [[0, 0], [5, 5]], { stroke: "#000" });
    const gone = mk("110 Bemassungen", [[0, 0], [5, 5]], { stroke: "#000" });
    const r = sortRoles(page([fit, yellow, slab, furn, fl, pink, head, gone], ["a"]));
    expect(r.fittings).toEqual([fit]);
    expect(r.slabs).toEqual([slab]);
    expect(r.furniture).toEqual([furn]);
    expect(r.floorLines).toEqual([fl]);
    expect(r.head).toEqual([head]);
  });
  it("drops demolition (yellow) in wall layers: a yellow cut, its hatch, yellow hatch and yellow lines", () => {
    const L = "010 Aussenwände";
    const hatchIn = (y0: number, stroke = "#000000") => [0, 1, 2].map((i) => mk(L, [[10 + i * 10, y0 + 2], [20 + i * 10, y0 + 12]], { stroke }));
    const box = (y0: number, fill: string) => mk(L, [[0, y0], [100, y0], [100, y0 + 20], [0, y0 + 20]], { fill });
    // a demolished wall: yellow fill (Archicad's #e6b708) with black hatch
    const demolished = box(0, "#e6b708"), dHatch = hatchIn(0);
    // a white polygon hatched only in yellow (another yellow: #f2cf1d)
    const white = box(30, "#ffffff"), yHatch = hatchIn(30, "#f2cf1d");
    // a yellow line of the wall layer outside any polygon, and a real cut next to it
    const yLine = mk(L, [[300, 5], [340, 5]], { stroke: "#ffd500", lw: 0.5 });
    const real = box(60, "#ffffff"), rHatch = hatchIn(60);
    const r = sortRoles(page([demolished, ...dHatch, white, ...yHatch, yLine, real, ...rHatch]));
    expect(r.cut).toEqual([real]);
    expect(r.hatch).toBe(9);
    const kept = [...r.openings, ...r.fittings, ...r.slabs];
    for (const p of [demolished, ...dHatch, ...yHatch, yLine]) expect(kept).not.toContain(p);
  });
  it("tells demolition yellow by its hue band, not one exact colour", () => {
    expect(["#e6b708", "#f2cf1d", "#ffd500", "#FFE033"].map(isYellow)).toEqual([true, true, true, true]);
    expect(["#ff9900", "#ff8484", "#7a6a00", "#fff8dc", "#ffffff", "#000000", "pattern", null].map(isYellow)).toEqual(Array(8).fill(false));
  });
  it("keeps orange, red and dark yellow-green lines in wall layers (not demolition yellow)", () => {
    const L = "010 Aussenwände";
    const lines = ["#ff8484", "#ff9900", "#7a6a00", "#fed4d8"].map((c) => mk(L, [[300, 5], [340, 5]], { stroke: c, lw: 0.5 }));
    expect(sortRoles(page(lines)).openings).toEqual(lines);
  });
  it("treats unlayered paths as drop when the page has layers, else as candidates", () => {
    const h = mk("(none)", [[10, 2], [20, 12]], { stroke: "#000" });
    expect(sortRoles(page([rect("(none)"), h], ["010 Aussenwände"])).cut).toHaveLength(0);
    const r = sortRoles(page([rect("(none)"), h], []));
    expect(r.cut).toHaveLength(1);
    expect(r.hatch).toBe(1);
  });
});

describe("scaleOf / isCad", () => {
  it("reads the scale denominator", () => {
    expect(scaleOf([{ str: "Zimmer", x: 0, y: 0, size: 9 }, { str: "1:50", x: 0, y: 0, size: 9 }])).toBe(50);
    expect(scaleOf([{ str: "1 : 100", x: 0, y: 0, size: 9 }])).toBe(100);
    expect(scaleOf([])).toBeNull();
  });
  it("takes the most frequent scale, not the first one printed", () => {
    const t = (str: string, size = 9) => ({ str, x: 0, y: 0, size });
    expect(scaleOf([t("1:10"), t("1:50"), t("Zimmer"), t("1:50")])).toBe(50);
    // a tie goes to the larger print
    expect(scaleOf([t("1:10", 8), t("1:100", 14)])).toBe(100);
    expect(scaleOf([t("1:100", 14), t("1:10", 8)])).toBe(100);
  });
  it("needs 20 cut polygons for a CAD plan", () => {
    const r = (n: number) => ({ cut: new Array(n).fill(null) }) as unknown as Roles;
    expect(isCad(r(19))).toBe(false);
    expect(isCad(r(20))).toBe(true);
  });
});

const FIX = "test-fixtures/archicad-1og.pdf";
describe.skipIf(!existsSync(FIX))("sortRoles on the Archicad plan", () => {
  it("finds the walls", async () => {
    const p = await extractPage(new Uint8Array(readFileSync(FIX)), pdfjs);
    const r = sortRoles(p);
    expect(r.cut.length).toBeGreaterThanOrEqual(370);
    expect(r.cut.length).toBeLessThanOrEqual(390);
    expect(isCad(r)).toBe(true);
    expect(scaleOf(p.texts)).toBe(50);
  });
});
