import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";
import { scaleOf, sortRoles } from "../roles";
import { findRooms, type CanvasFactory, type Path2DCtor, type Region, type RoomMap } from "../rooms";
import { assignStamps, hobsOf, inkOf, placeStamps, readStamps, sanitaryRooms, type Stamp } from "../stamps";
import type { Pt, VPath, VText } from "../types";

let napi: typeof import("@napi-rs/canvas") | null = null;
try {
  napi = await import("@napi-rs/canvas");
} catch {
  napi = null;
}
const cv: CanvasFactory = (w, h) => napi!.createCanvas(w, h) as unknown as ReturnType<CanvasFactory>;
const P = (): Path2DCtor => napi!.Path2D as unknown as Path2DCtor;

const M_PER_PT_50 = (50 * 0.0254) / 72;

const txt = (str: string, x: number, y: number, size = 12): VText => ({ str, x, y, size });
const stamp = (name: string, x: number, y: number, o: Partial<Stamp> = {}): Stamp => ({
  name, num: null, area: null, x, y, region: null, inside: false, ...o,
});

type Box = [number, number, number, number];
/** A W×H map: region 0 is the outside, each room (inclusive pixel box) is region 1, 2, … with a 1 px wall ring (-1). */
function mapOf(W: number, H: number, rooms: { box: Box; m2: number }[]): RoomMap {
  const lab = new Int32Array(W * H).fill(0);
  const regions: Region[] = [{ id: 0, m2: 0, box: [0, 0, W - 1, H - 1], c: [W / 2, H / 2], poly: [] }];
  rooms.forEach(({ box: [x0, y0, x1, y1], m2 }, k) => {
    for (let y = y0 - 1; y <= y1 + 1; y++) for (let x = x0 - 1; x <= x1 + 1; x++) lab[y * W + x] = -1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) lab[y * W + x] = k + 1;
    regions.push({ id: k + 1, m2, box: [x0, y0, x1, y1], c: [(x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2], poly: [] });
  });
  return { W, H, lab, regions, inside: (id) => id >= 1 && id < regions.length };
}

/** A closed circle of diameter `dm` metres at the 1:50 scale, as Archicad draws it (four Béziers, first point = last). */
function circle(cx: number, cy: number, dm: number): VPath {
  const r = dm / M_PER_PT_50 / 2;
  const pts: Pt[] = [];
  for (let i = 0; i <= 12; i++) pts.push([cx + r * Math.cos((i * Math.PI) / 6), cy + r * Math.sin((i * Math.PI) / 6)]);
  pts[12] = pts[0];
  return {
    layer: "255 Plangrafiken", d: "M" + pts.map((p) => p.join(" ")).join("C"), pts,
    stroke: "#000000", fill: null, eo: false, lw: 0.25, alpha: 1, curve: true,
  };
}

/** A fitting outline exploded into 2-point segments, as Archicad draws it. */
const segs = (pts: Pt[]): VPath[] =>
  pts.slice(1).map((b, i): VPath => {
    const a = pts[i];
    return {
      layer: "255 Plangrafiken", d: `M${a.join(" ")}L${b.join(" ")}`, pts: [a, b],
      stroke: "#a90504", fill: null, eo: false, lw: 0.1, alpha: 1, curve: false,
    };
  });
/** An oval of w × h metres at the 1:50 scale in 16 chords (a WC bowl at 0.40 × 0.56). */
const oval = (cx: number, cy: number, w: number, h: number): VPath[] =>
  segs(Array.from({ length: 17 }, (_, i): Pt => [
    cx + (w / M_PER_PT_50 / 2) * Math.cos((i * Math.PI) / 8),
    cy + (h / M_PER_PT_50 / 2) * Math.sin((i * Math.PI) / 8),
  ]));
/** A w × h metre rectangle (a washing machine at 0.6 × 0.6). */
const oblong = (cx: number, cy: number, w: number, h: number): VPath[] => {
  const x0 = cx - w / M_PER_PT_50 / 2, x1 = cx + w / M_PER_PT_50 / 2, y0 = cy - h / M_PER_PT_50 / 2, y1 = cy + h / M_PER_PT_50 / 2;
  return segs([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
};

describe("readStamps", () => {
  it("reads name, number and area of a stamp laid out like the plan", () => {
    const texts = [
      txt("Zimmer", 2258.7, 468.8),
      txt("21.5", 2264.8, 486.8),
      txt("2.68", 2297.9, 490.7, 8), // ceiling height, small
      txt("16.6 m", 2294.6, 500.7, 8),
      txt("2.20", 2445.6, 407.6, 8), // a dimension elsewhere
    ];
    const out = readStamps(texts);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: "Zimmer", num: "21.5", area: 16.6, x: 2258.7, y: 468.8, region: null, inside: false });
  });

  it("takes any case, a decimal comma, and leaves number or area out when none is near", () => {
    const texts = [
      txt(" wc ", 100, 100),
      txt("7,25 m", 140, 125, 8),
      txt("3.1", 105, 118, 8), // too small for a room number
      txt("Balkon", 400, 100),
      txt("12.4", 400, 300), // too far below
      txt("Ankleide", 600, 100), // not a known name, and no room number below it
    ];
    const out = readStamps(texts);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ name: "wc", num: null, area: 7.25, x: 100, y: 100, region: null, inside: false });
    expect(out[1]).toMatchObject({ name: "Balkon", num: null, area: null, x: 400, y: 100, region: null, inside: false });
  });
});

describe("readStamps by structure", () => {
  it("reads a stamp with an unknown name: the name above a room number, the area below it", () => {
    const texts = [
      txt("Ankleide", 500, 100), txt("21.7", 506, 118), txt("4.2 m²", 536, 132, 8),
      txt("Zimmer", 100, 100), txt("21.5", 106, 118), txt("16.6 m", 136, 132, 8),
    ];
    const out = readStamps(texts);
    expect(out.map((s) => [s.name, s.num, s.area])).toEqual([["Zimmer", "21.5", 16.6], ["Ankleide", "21.7", 4.2]]);
    expect(out[1]).toMatchObject({ x: 500, y: 100, region: null, inside: false });
  });
  it("needs the area below the number, and a number printed as large as a room number", () => {
    const texts = [
      txt("Ankleide", 500, 100), txt("21.7", 506, 118), // no area
      txt("Technik", 800, 100), txt("21.8", 806, 118, 8), txt("3.0 m²", 836, 132, 8), // number too small
      txt("Lager", 1100, 100), txt("4.0 m²", 1136, 108, 8), txt("21.9", 1106, 118), // area above the number
    ];
    expect(readStamps(texts)).toEqual([]);
  });
});

describe("readStamps units", () => {
  it("reads areas with the unit in one item: m², m2, M", () => {
    const texts = [
      txt("Zimmer", 0, 0), txt("16.6 m²", 30, 25, 8),
      txt("Küche", 200, 0), txt("16,60 m2", 230, 25, 8),
      txt("Bad", 400, 0), txt("16.6 M", 430, 25, 8),
    ];
    expect(readStamps(texts).map((s) => s.area)).toEqual([16.6, 16.6, 16.6]);
  });
});

describe("hobsOf", () => {
  it("finds four small circles in a cluster as one hob at their centre", () => {
    const d = 0.25 / M_PER_PT_50; // 25 cm apart
    const hob = [circle(100, 100, 0.18), circle(100 + d, 100, 0.15), circle(100, 100 + d, 0.15), circle(100 + d, 100 + d, 0.18)];
    const hobs = hobsOf(hob, M_PER_PT_50);
    expect(hobs).toHaveLength(1);
    expect(hobs[0][0]).toBeCloseTo(100 + d / 2, 1);
    expect(hobs[0][1]).toBeCloseTo(100 + d / 2, 1);
  });

  it("ignores too few, too small and scattered circles, and open curves", () => {
    const d = 0.25 / M_PER_PT_50;
    const two = [circle(100, 100, 0.18), circle(100 + d, 100, 0.18)];
    const small = [0, 1, 2, 3].map((i) => circle(300 + (i % 2) * d, 300 + (i >> 1) * d, 0.1));
    const far = [0, 1, 2].map((i) => circle(600 + i * 2 * d, 600, 0.18));
    const open = [0, 1, 2, 3].map((i) => {
      const c = circle(900 + (i % 2) * d, 900 + (i >> 1) * d, 0.18);
      return { ...c, pts: c.pts.slice(0, 7) };
    });
    expect(hobsOf([...two, ...small, ...far, ...open], M_PER_PT_50)).toEqual([]);
  });
});

describe("sanitaryRooms", () => {
  // three small rooms: a washing machine and a large oval table in 1, a WC bowl in 2, a bowl in the hob room 3
  const three = () => mapOf(480, 220, [
    { box: [20, 80, 139, 179], m2: 5 }, { box: [170, 80, 289, 179], m2: 5 }, { box: [320, 80, 439, 179], m2: 5 },
  ]);
  const fittings = [
    ...oblong(60, 130, 0.6, 0.6), ...oval(110, 130, 1, 1.2),
    ...oval(230, 130, 0.4, 0.56),
    ...oval(380, 140, 0.4, 0.56),
  ];
  const hobs: Pt[] = [[400, 95]];

  it("finds the rooms with a WC bowl or basin and no hob", () => {
    expect(sanitaryRooms(fittings, three(), hobs, M_PER_PT_50)).toEqual(new Set([2]));
  });

  it("lets a farther room with fittings win a bath stamp over a nearer one without", () => {
    const m = three();
    const wc = [stamp("Wc/Du", 40, 30)];
    expect(assignStamps(wc, m, hobs, sanitaryRooms(fittings, m, hobs, M_PER_PT_50))[0].region).toBe(2);
    expect(assignStamps(wc, m, hobs)[0].region).toBe(1); // without the set: as before
  });
});

describe("assignStamps", () => {
  // two small rooms side by side, the plan's stamps in a row above it
  const two = () => mapOf(320, 220, [{ box: [20, 80, 139, 179], m2: 5 }, { box: [170, 80, 289, 179], m2: 5 }]);

  it("gives each outside bath stamp the room below it, not the same one", () => {
    const out = assignStamps([stamp("Wc/Du", 190, 30, { num: "21.1" }), stamp("Wc/Du", 40, 30, { num: "23.1" })], two(), []);
    expect(out.map((s) => s.region)).toEqual([2, 1]);
    expect(out.every((s) => !s.inside)).toBe(true);
  });

  it("never puts two bath stamps into one room, even when both are nearer the same one", () => {
    const out = assignStamps([stamp("Wc/Du", 40, 30), stamp("Bad", 90, 30)], two(), []);
    expect(new Set(out.map((s) => s.region))).toEqual(new Set([1, 2]));
  });

  it("tells the room a stamp is printed in from its whole name and number, not one point under a door line", () => {
    const m = two();
    const [s] = readStamps([txt("Zimmer", 50, 120), txt("21.5", 56, 138), txt("16.6 m", 86, 152, 8)]);
    // a door leaf line runs through room 1 right under the name's start
    for (let x = 20; x <= 139; x++) m.lab[124 * m.W + x] = -1;
    const [out] = assignStamps([s], m, []);
    expect(out).toMatchObject({ region: 1, inside: true });
  });

  it("takes stamps lying in a room as that room's", () => {
    const m = two();
    const s = stamp("Zimmer", 200, 120, { num: "21.5" });
    const out = assignStamps([s], m, []);
    expect(out[0]).toEqual({ ...s, region: 2, inside: true });
    expect(s.region).toBeNull(); // the input is not changed
  });

  it("sends a kitchen stamp to the room with the hob and keeps bath stamps out of it", () => {
    const m = two();
    const out = assignStamps([stamp("Küche", 40, 30, { num: "23.2" }), stamp("Wc/Du", 200, 30)], m, [[230, 130]]);
    expect(out.map((s) => s.region)).toEqual([2, 1]);
  });

  it("keeps bath stamps out of rooms of 9 m² or more", () => {
    const m = mapOf(320, 220, [{ box: [20, 80, 139, 179], m2: 12 }, { box: [170, 80, 289, 179], m2: 5 }]);
    expect(assignStamps([stamp("Dusche", 40, 30)], m, [])[0].region).toBe(2);
  });

  it("joins other stamps to the nearest room already holding a non-bath stamp of the same flat", () => {
    const m = mapOf(480, 220, [
      { box: [20, 80, 139, 179], m2: 5 },
      { box: [170, 80, 289, 179], m2: 20 },
      { box: [320, 80, 439, 179], m2: 20 },
    ]);
    const out = assignStamps(
      [
        stamp("Essen", 40, 30, { num: "23.3" }), // above room 1, but flat 23's kitchen is in room 2
        stamp("Küche", 190, 30, { num: "23.2" }),
        stamp("Wc/Du", 60, 30, { num: "23.1" }), // takes room 1 – a bath stamp does not draw the flat's others
        stamp("Gang", 330, 30, { num: "23.4" }),
        stamp("Essen", 340, 30, { num: "21.3" }), // flat 21 holds no room
      ],
      m,
      [[230, 130]],
    );
    expect(out.map((s) => s.region)).toEqual([2, 2, 1, 2, null]);
  });

  it("never adds an outside stamp to a room whose own stamp is printed in it", () => {
    const m = mapOf(480, 220, [
      { box: [20, 80, 139, 179], m2: 15 },
      { box: [170, 80, 289, 179], m2: 30 },
      { box: [320, 80, 439, 179], m2: 4 },
    ]);
    const out = assignStamps(
      [
        stamp("Zimmer", 40, 120, { num: "23.5" }), // printed in room 1
        stamp("Küche", 250, 30, { num: "23.2" }),
        stamp("Gang", 40, 30, { num: "23.4" }), // above room 1, joins the kitchen's room
        stamp("Wc/Du", 330, 130, { num: "23.1" }), // printed in room 3
        stamp("Bad", 360, 30), // no other small room left
      ],
      m,
      [[230, 130]],
    );
    expect(out.map((s) => s.region)).toEqual([1, 2, 2, 3, null]);
  });

  it("leaves an outdoor stamp printed outside the building out, next to the flat's Essen room too", () => {
    const m = two();
    const hobs: Pt[] = [[230, 130]];
    const out = assignStamps(
      [stamp("Küche", 190, 30, { num: "23.2" }), stamp("Essen", 200, 30, { num: "23.3" }), stamp("Balkon", 300.4, 130.3, { num: "23.8" })],
      m,
      hobs,
    );
    expect(out.map((s) => s.region)).toEqual([2, 2, null]);
    // placed: it keeps its printed spot, as a label box whose name baseline is the printed one
    const placed = placeStamps(out, m, new Uint8Array(m.W * m.H), () => null, hobs);
    expect(placed[2]).toEqual({ ...out[2], x: 300, y: 122 });
  });

  it("treats an outside stamp with an unknown name as any other room, not as a bath", () => {
    const m = mapOf(320, 220, [{ box: [20, 80, 139, 179], m2: 5 }, { box: [170, 80, 289, 179], m2: 20 }]);
    const out = assignStamps([stamp("Zimmer", 200, 120, { num: "21.1" }), stamp("Ankleide/Durchgang", 40, 30, { num: "21.7" })], m, []);
    // as a bath it would take the small room 1; as any other room it finds no room of flat 21 that is free to join
    expect(out.map((s) => s.region)).toEqual([2, null]);
  });

  it("prefers a bath or kitchen room with a door into a room printed with the same flat's stamp", () => {
    // room 1 (nearer) and room 2 are small bath rooms, room 3 holds 21.5 printed in it; only room 2 has a door to room 3
    const m = mapOf(480, 220, [
      { box: [20, 80, 139, 179], m2: 5 }, { box: [170, 80, 289, 179], m2: 5 }, { box: [320, 80, 439, 179], m2: 20 },
    ]);
    const stamps = [stamp("Zimmer", 330, 120, { num: "21.5" }), stamp("Wc/Du", 40, 30, { num: "21.1" })];
    const linked = (u: number, v: number) => (u === 2 && v === 3) || (u === 3 && v === 2);
    expect(assignStamps(stamps, m, [], undefined, linked).map((s) => s.region)).toEqual([3, 2]);
    // another flat's bath is not drawn to flat 21's door; without links: the nearest
    const other = [stamps[0], stamp("Wc/Du", 40, 30, { num: "22.1" })];
    expect(assignStamps(other, m, [], undefined, linked).map((s) => s.region)).toEqual([3, 1]);
    expect(assignStamps(stamps, m, []).map((s) => s.region)).toEqual([3, 1]);
  });

  it("leaves a stamp with nowhere to go unassigned", () => {
    const m = mapOf(320, 220, [{ box: [20, 80, 139, 179], m2: 12 }]);
    expect(assignStamps([stamp("Wc/Du", 40, 30), stamp("Küche", 40, 30)], m, []).map((s) => s.region)).toEqual([null, null]);
  });
});

describe("placeStamps", () => {
  const room = () => mapOf(300, 220, [{ box: [20, 20, 259, 179], m2: 15 }, { box: [270, 20, 289, 179], m2: 2 }]);
  const noInk = (m: RoomMap) => new Uint8Array(m.W * m.H);
  const none = () => null;
  /** The smallest label box (40 + 6 wide, 28 high) at (x, y) and 6 px around it lie in the region. */
  const clear = (m: RoomMap, s: Stamp) => {
    for (let y = s.y - 6; y < s.y + 28 + 6; y++)
      for (let x = s.x - 6; x < s.x + 46 + 6; x++) if (m.lab[y * m.W + x] !== s.region) return false;
    return true;
  };

  it("keeps a stamp lying in its room close to where it was, clear of the room's edge", () => {
    const m = room();
    const [s] = placeStamps([stamp("Zimmer", 100.37, 90.81, { region: 1, inside: true })], m, noInk(m), none, []);
    expect(Number.isInteger(s.x) && Number.isInteger(s.y)).toBe(true);
    expect(Math.hypot(s.x - 100.37, s.y - (90.81 - 8))).toBeLessThan(3); // the box's top is 8 pt above the baseline
    expect(clear(m, s)).toBe(true);
  });

  it("keeps the label clear of the edge of a room that is not a rectangle", () => {
    // an L: the top-right quarter of the box belongs to the next room
    const m = room();
    for (let y = 20; y < 100; y++) for (let x = 140; x < 260; x++) m.lab[y * m.W + x] = 2;
    const [s] = placeStamps([stamp("Zimmer", 190, 40, { region: 1, inside: true })], m, noInk(m), none, []);
    expect(clear(m, s)).toBe(true);
  });

  it("moves off drawn fittings and furniture", () => {
    const m = room();
    const ink = noInk(m);
    for (let y = 60; y < 140; y++) for (let x = 70; x < 170; x++) ink[y * m.W + x] = 1;
    const [s] = placeStamps([stamp("Zimmer", 100, 90, { region: 1, inside: true })], m, ink, none, []);
    for (let y = s.y; y < s.y + 28; y++) for (let x = s.x; x < s.x + 46; x++) expect(ink[y * m.W + x]).toBe(0);
    expect(clear(m, s)).toBe(true);
  });

  it("puts two labels of one room apart", () => {
    const m = room();
    const [a, b] = placeStamps(
      [stamp("Zimmer", 0, 0, { region: 1 }), stamp("Zimmer", 0, 0, { region: 1 })], m, noInk(m), none, [],
    );
    const apart = a.x + 46 + 8 <= b.x || b.x + 46 + 8 <= a.x || a.y + 28 + 6 <= b.y || b.y + 28 + 6 <= a.y;
    expect(apart).toBe(true);
  });

  it("aims an outside stamp at its hob, its furniture, the entrance or the room centre", () => {
    const m = mapOf(400, 220, [{ box: [20, 20, 259, 179], m2: 15 }, { box: [270, 20, 379, 179], m2: 8 }]);
    const ink = noInk(m);
    const at = (s: Stamp, fc: (r: number) => Pt | null = none, hobs: Pt[] = []) => placeStamps([s], m, ink, fc, hobs)[0];
    const near = (s: Stamp, p: Pt) => Math.hypot(s.x - p[0], s.y - p[1]);
    // Küche: below and a little left of the hob
    expect(near(at(stamp("Küche", 0, 0, { region: 1 }), none, [[300, 40], [200, 60]]), [190, 90])).toBeLessThan(3);
    // Essen / Wohnen: at the furniture
    expect(near(at(stamp("Wohnen", 0, 0, { region: 1 }), (r) => (r === 1 ? [80, 140] : null)), [60, 126])).toBeLessThan(3);
    // Gang: the side nearest the largest room without a stamp (region 2, to the right)
    expect(at(stamp("Gang", 0, 0, { region: 1 })).x).toBeGreaterThan(190);
    // anything else, or no furniture: the room centre
    expect(near(at(stamp("Essen", 0, 0, { region: 1 })), [120, 86])).toBeLessThan(3);
    expect(near(at(stamp("Reduit", 0, 0, { region: 1 })), [120, 86])).toBeLessThan(3);
  });

  it("returns the stamps in their order and leaves unassigned ones and the input alone", () => {
    const m = room();
    const lost = stamp("Bad", 500, 500);
    const a = stamp("Zimmer", 0, 0, { region: 1 });
    const b = stamp("Zimmer", 100, 90, { region: 1, inside: true });
    const out = placeStamps([lost, a, b], m, noInk(m), none, []);
    expect(out[0]).toEqual(lost);
    expect(out.map((s) => s.inside)).toEqual([false, false, true]);
    expect(a).toEqual(stamp("Zimmer", 0, 0, { region: 1 }));
    // the stamp found in its room is placed first and keeps its spot
    expect(Math.hypot(out[2].x - 100, out[2].y - 82)).toBeLessThan(3);
  });
});

describe.skipIf(!napi)("inkOf", () => {
  it("rasters the paths with 3 px wide strokes", () => {
    const line: VPath = {
      layer: "255 Plangrafiken", d: "M10 10L90 10", pts: [[10, 10], [90, 10]],
      stroke: "#000000", fill: null, eo: false, lw: 0.25, alpha: 1, curve: false,
    };
    const ink = inkOf([line], 100.4, 30, cv, P());
    expect(ink).toHaveLength(101 * 30);
    const at = (x: number, y: number) => ink[y * 101 + x];
    expect([at(50, 9), at(50, 10), at(50, 11)]).toEqual([1, 1, 1]);
    expect([at(50, 7), at(50, 13), at(5, 10), at(95, 10)]).toEqual([0, 0, 0, 0]);
  });
});

const FIX = "test-fixtures/archicad-1og.pdf";
describe.skipIf(!napi || !existsSync(FIX))("stamps on the Archicad plan", () => {
  it("finds the 16 stamps, assigns each to its room and places it there", async () => {
    const p = await extractPage(new Uint8Array(readFileSync(FIX)), pdfjs);
    const mPerPt = (scaleOf(p.texts)! * 0.0254) / 72;
    const r = sortRoles(p);
    const m = await findRooms(r, Math.ceil(p.W), Math.ceil(p.H), mPerPt, cv, P());
    const hobs = hobsOf(r.fittings, mPerPt);
    expect(hobs).toHaveLength(3);

    const read = readStamps(p.texts);
    expect(read).toHaveLength(16);
    expect(read.every((s) => s.num !== null && s.area !== null)).toBe(true);

    const sanitary = sanitaryRooms(r.fittings, m, hobs, mPerPt);
    const laundry = m.lab[667 * m.W + 1652]; // the WM/TM room of flat 22
    expect(m.regions[laundry].m2).toBeGreaterThan(5.4);
    expect(m.regions[laundry].m2).toBeLessThan(5.8);
    expect(sanitary.has(laundry)).toBe(false);

    const assigned = assignStamps(read, m, hobs, sanitary);
    const by = (num: string) => assigned.find((s) => s.num === num)!;
    for (const s of assigned) expect(s.region, `${s.num} ${s.name}`).not.toBeNull();
    const [w21, w23, w22] = [by("21.1"), by("23.1"), by("22.2")];
    expect(w21.name).toBe("Wc/Du");
    expect(w21.region).not.toBe(w23.region);
    for (const w of [w21, w23]) {
      expect(m.regions[w.region!].m2).toBeGreaterThan(5.2);
      expect(m.regions[w.region!].m2).toBeLessThan(5.5);
    }
    expect(m.regions[w22.region!].m2).toBeGreaterThan(4.5);
    expect(m.regions[w22.region!].m2).toBeLessThan(4.75);
    for (const w of [w21, w23, w22]) expect(sanitary.has(w.region!), w.num!).toBe(true);

    const furnitureCentre = (id: number): Pt | null => {
      const f = r.furniture.flatMap((q) => q.pts).filter(([x, y]) => m.lab[Math.round(y) * m.W + Math.round(x)] === id);
      return f.length ? [f.reduce((a, q) => a + q[0], 0) / f.length, f.reduce((a, q) => a + q[1], 0) / f.length] : null;
    };
    const ink = inkOf([...r.fittings, ...r.furniture, ...r.openings], p.W, p.H, cv, P());
    const placed = placeStamps(assigned, m, ink, furnitureCentre, hobs);
    for (const s of placed) {
      expect(Number.isInteger(s.x) && Number.isInteger(s.y), `${s.num}`).toBe(true);
      for (const [dx, dy] of [[0, 0], [46, 0], [0, 28], [46, 28]])
        expect(m.lab[(s.y + dy) * m.W + s.x + dx], `${s.num} ${s.name}`).toBe(s.region);
    }
  }, 60_000);
});
