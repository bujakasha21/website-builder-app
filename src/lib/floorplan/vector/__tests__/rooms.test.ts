import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";
import { scaleOf, sortRoles, type Roles } from "../roles";
import { findRooms, regionAt, stairsFromHead, type CanvasFactory, type Path2DCtor, type RoomMap } from "../rooms";
import type { Pt, VPath } from "../types";

let napi: typeof import("@napi-rs/canvas") | null = null;
try {
  napi = await import("@napi-rs/canvas");
} catch {
  napi = null;
}
const cv: CanvasFactory = (w, h) => napi!.createCanvas(w, h) as unknown as ReturnType<CanvasFactory>;
const P = (): Path2DCtor => napi!.Path2D as unknown as Path2DCtor;

const M_PER_PT_50 = (50 * 0.0254) / 72;

const path = (d: string, pts: Pt[], o: Partial<VPath> = {}): VPath => ({
  layer: "010 Aussenwände", d, pts, stroke: null, fill: null, eo: false, lw: 0.25, alpha: 1, curve: false, ...o,
});
const rect = (x0: number, y0: number, x1: number, y1: number): VPath => {
  const pts: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return path("M" + pts.map((p) => p.join(" ")).join("L") + "Z", pts, { fill: "#000000" });
};
const noRoles = (): Roles => ({
  cut: [], openings: [], fittings: [], slabs: [], furniture: [], floorLines: [], head: [], hatch: 0,
});

/** Two 200×150 rooms (190×140 inside) sharing a 10 wide wall with a 45 gap, drawn at k × the 1:50 size, 50 × k margin. */
function twoRooms(k: number, leaf = false): Roles {
  const o = 50;
  const R = (x0: number, y0: number, x1: number, y1: number) => rect((o + x0) * k, (o + y0) * k, (o + x1) * k, (o + y1) * k);
  const r = noRoles();
  r.cut = [
    R(0, 0, 410, 10), R(0, 150, 410, 160), R(0, 0, 10, 160), R(400, 0, 410, 160),
    R(200, 0, 210, 50), R(200, 95, 210, 160),
  ];
  if (leaf) {
    const s = (x: number, y: number): Pt => [(o + x) * k, (o + y) * k];
    const c = 45 * 0.5523;
    const pts = [s(200, 50), s(155, 50), s(155, 50 + c), s(200 - c, 95), s(200, 95)];
    const f = (p: Pt) => `${p[0]} ${p[1]}`;
    r.openings = [
      path(`M${f(pts[0])}L${f(pts[1])}`, pts.slice(0, 2), { stroke: "#000000" }),
      path(`M${f(pts[1])}C${f(pts[2])} ${f(pts[3])} ${f(pts[4])}`, pts.slice(1), { stroke: "#000000", curve: true }),
    ];
  }
  return r;
}

const rooms = (m: RoomMap) => m.regions.filter((g) => m.inside(g.id));
const polyArea = (p: Pt[]) => {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return Math.abs(a) / 2;
};

describe.skipIf(!napi)("findRooms", () => {
  const want = 190 * 140 * M_PER_PT_50 ** 2;

  it("yields to the event loop between its phases, so the page does not freeze", async () => {
    let turns = 0, on = true;
    const loop = () => {
      turns++;
      if (on) setTimeout(loop);
    };
    setTimeout(loop);
    const m = await findRooms(twoRooms(1, true), 510, 260, M_PER_PT_50, cv, P());
    on = false;
    expect(rooms(m)).toHaveLength(2);
    // raster | first dilation | second dilation | label | grow | pockets | trace
    expect(turns).toBeGreaterThanOrEqual(6);
  });

  it("tells two rooms apart through a door opening and grows them back into it", async () => {
    const m = await findRooms(twoRooms(1), 510, 260, M_PER_PT_50, cv, P());
    expect(m.W).toBe(510);
    expect(m.H).toBe(260);
    expect(m.lab).toHaveLength(510 * 260);
    const rs = rooms(m);
    expect(rs).toHaveLength(2);
    for (const g of rs) expect(Math.abs(g.m2 - want) / want).toBeLessThan(0.05);
    for (const g of m.regions) expect(g.id).toBe(m.regions.indexOf(g));
  });

  it("marks the wall cut, but not the door leaf and arc strokes", async () => {
    const m = await findRooms(twoRooms(1, true), 510, 260, M_PER_PT_50, cv, P());
    const o = 50;
    expect(m.cut).toHaveLength(510 * 260);
    expect(m.cut![(o + 100) * 510 + o + 405]).toBe(1); // inside the outer wall (x 400-410)
    expect(m.cut![(o + 20) * 510 + o + 205]).toBe(1); // inside the party wall piece (x 200-210)
    expect(m.cut![(o + 50) * 510 + o + 175]).toBe(0); // on the door leaf stroke (y = 50, x 155-200)
    expect(m.cut![(o + 75) * 510 + o + 205]).toBe(0); // in the door opening
  });

  it("joins the pocket cut off by a door leaf to a room", async () => {
    const m = await findRooms(twoRooms(1, true), 510, 260, M_PER_PT_50, cv, P());
    const rs = rooms(m);
    expect(rs).toHaveLength(2);
    for (const g of m.regions) expect(g.m2).toBeGreaterThan(1.5);
    // the swing area only moves between the two rooms (it goes to the room that grows into the opening)
    const sum = rs[0].m2 + rs[1].m2;
    expect(Math.abs(sum - 2 * want) / (2 * want)).toBeLessThan(0.05);
  });

  it("joins a small enclosed pocket to the room around it", async () => {
    const r = twoRooms(1);
    const sq: Pt[] = [[100, 100], [162, 100], [162, 162], [100, 162], [100, 100]];
    r.openings = [path("M" + sq.map((p) => p.join(" ")).join("L"), sq, { stroke: "#000000" })];
    const m = await findRooms(r, 510, 260, M_PER_PT_50, cv, P());
    const rs = rooms(m);
    expect(rs).toHaveLength(2);
    for (const g of m.regions) expect(g.m2).toBeGreaterThan(1.5);
    const room1 = m.lab[130 * m.W + 130];
    expect(room1).toBe(m.lab[70 * m.W + 70]);
    expect(Math.abs(m.regions[room1].m2 - want) / want).toBeLessThan(0.05);
  });

  it("traces each room's outline with the room's area", async () => {
    const m = await findRooms(twoRooms(1, true), 510, 260, M_PER_PT_50, cv, P());
    for (const g of rooms(m)) {
      expect(g.poly.length).toBeGreaterThanOrEqual(4);
      const a = polyArea(g.poly) * M_PER_PT_50 ** 2;
      expect(Math.abs(a - g.m2) / g.m2).toBeLessThan(0.02);
      // the box and centre describe the grown room
      for (const [x, y] of g.poly) {
        expect(x).toBeGreaterThanOrEqual(g.box[0]);
        expect(x).toBeLessThanOrEqual(g.box[2] + 1);
        expect(y).toBeGreaterThanOrEqual(g.box[1]);
        expect(y).toBeLessThanOrEqual(g.box[3] + 1);
      }
      expect(m.lab[Math.floor(g.c[1]) * m.W + Math.floor(g.c[0])]).toBe(g.id);
    }
  });

  it("works in metres: the same rooms on a 1:100 plan", async () => {
    const m = await findRooms(twoRooms(0.5), 255, 130, 2 * M_PER_PT_50, cv, P());
    const rs = rooms(m);
    expect(rs).toHaveLength(2);
    for (const g of rs) expect(Math.abs(g.m2 - want) / want).toBeLessThan(0.05);
    const leaf = await findRooms(twoRooms(0.5, true), 255, 130, 2 * M_PER_PT_50, cv, P());
    expect(rooms(leaf)).toHaveLength(2);
    for (const g of leaf.regions) expect(g.m2).toBeGreaterThan(1.5);
  });
});

describe("regionAt", () => {
  const m: RoomMap = { W: 3, H: 2, lab: Int32Array.from([0, -1, 1, 0, 1, 1]), regions: [], inside: (id) => id === 1 };
  it("reads the region at a rounded point, and `off` (default -1) off the raster", () => {
    expect(regionAt(m, [2.2, 0.4])).toBe(1);
    expect(regionAt(m, [1, 0])).toBe(-1);
    expect(regionAt(m, [3, 0])).toBe(-1);
    expect(regionAt(m, [-1, 1], -2)).toBe(-2);
    expect(regionAt(m, [1, 1.6], -2)).toBe(-2);
  });
});

describe.skipIf(!napi)("stairsFromHead", () => {
  it("keeps head paths inside the building that touch a room", async () => {
    const m = await findRooms(twoRooms(1), 510, 260, M_PER_PT_50, cv, P());
    const line = (a: Pt, b: Pt) => path(`M${a.join(" ")}L${b.join(" ")}`, [a, b], { layer: "800 Plankopf", stroke: "#000" });
    const inRoom = line([100, 100], [150, 150]);
    const onWall = line([255, 55], [300, 120]); // starts on the shared wall, ends in room 2
    const outside = line([10, 10], [100, 100]);
    const wallOnly = line([60, 55], [200, 55]);
    expect(stairsFromHead([inRoom, onWall, outside, wallOnly], m)).toEqual([inRoom, onWall]);
  });
});

const FIX = "test-fixtures/archicad-1og.pdf";
describe.skipIf(!napi || !existsSync(FIX))("findRooms on the Archicad plan", () => {
  it("finds the 15 rooms, the two open-plan areas largest", async () => {
    const p = await extractPage(new Uint8Array(readFileSync(FIX)), pdfjs);
    const mPerPt = (scaleOf(p.texts)! * 0.0254) / 72;
    const m = await findRooms(sortRoles(p), Math.ceil(p.W), Math.ceil(p.H), mPerPt, cv, P());
    const rs = rooms(m).sort((a, b) => b.m2 - a.m2);
    expect(rs.length).toBeGreaterThanOrEqual(14);
    expect(rs.length).toBeLessThanOrEqual(16);
    expect(rs[0].m2).toBeGreaterThan(35.5);
    expect(rs[0].m2).toBeLessThan(37.5);
    expect(rs[1].m2).toBeGreaterThan(35.5);
    expect(rs[1].m2).toBeLessThan(37.5);
    expect(rs[2].m2).toBeLessThan(30);
    for (const g of rs) expect(g.poly.length).toBeGreaterThanOrEqual(4);
  }, 60_000);
});
