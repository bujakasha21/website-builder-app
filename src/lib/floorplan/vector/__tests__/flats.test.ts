import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";
import { flatsOf, legendText, swissRooms, type Flat } from "../flats";
import { scaleOf, sortRoles } from "../roles";
import { findRooms, type CanvasFactory, type Path2DCtor, type Region, type RoomMap } from "../rooms";
import { assignStamps, hobsOf, readStamps, sanitaryRooms, type Stamp } from "../stamps";

let napi: typeof import("@napi-rs/canvas") | null = null;
try {
  napi = await import("@napi-rs/canvas");
} catch {
  napi = null;
}
const cv: CanvasFactory = (w, h) => napi!.createCanvas(w, h) as unknown as ReturnType<CanvasFactory>;
const P = (): Path2DCtor => napi!.Path2D as unknown as Path2DCtor;

const M_PER_PT_50 = (50 * 0.0254) / 72;

describe("swissRooms", () => {
  it("counts Zimmer, one living area and half for the kitchen", () => {
    expect(swissRooms(["Zimmer", "Zimmer", "Zimmer", "Essen", "Küche", "Gang", "Wc/Du"], true)).toBe(4.5);
    expect(swissRooms(["Zimmer", "Wohnen / Essen", "Wc/Du"], true)).toBe(2.5);
    expect(swissRooms(["Zimmer"], false)).toBe(1);
    expect(swissRooms(["Wohnen", "Essen", "Wohnzimmer"], false)).toBe(1);
  });
});

describe("legendText", () => {
  const f: Flat = { id: "23", color: "#d9e6f6", rooms: 4.5, m2: 96.8, regions: [] };
  it("prints the Swiss legend", () => {
    expect(legendText(f)).toBe("Wohnung 23 · 4.5 Zi · 96.8 m²");
    expect(legendText({ ...f, rooms: 3, m2: 50 })).toBe("Wohnung 23 · 3 Zi · 50.0 m²");
  });
});

type Box = [number, number, number, number];
const stamp = (name: string, num: string | null, area: number | null, region: number | null): Stamp => ({
  name, num, area, x: 0, y: 0, region, inside: region !== null,
});
function mapOf(W: number, H: number, rooms: { box: Box; m2: number }[]): RoomMap {
  const lab = new Int32Array(W * H).fill(0);
  const regions: Region[] = [{ id: 0, m2: 0, box: [0, 0, W - 1, H - 1], c: [W / 2, H / 2], poly: [] }];
  rooms.forEach(({ box: [x0, y0, x1, y1], m2 }, k) => {
    for (let y = y0 - 2; y <= y1 + 2; y++) for (let x = x0 - 2; x <= x1 + 2; x++) lab[y * W + x] = -1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) lab[y * W + x] = k + 1;
    regions.push({ id: k + 1, m2, box: [x0, y0, x1, y1], c: [(x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2], poly: [] });
  });
  return { W, H, lab, regions, inside: (id) => id >= 1 && id < regions.length };
}

describe("flatsOf", () => {
  // rooms in a row: 1 (flat 21) | 2 (unstamped) | 3 (flat 22) ; 4 (unstamped, borders flats 21 and 22 via 5px gaps)
  const map = mapOf(400, 200, [
    { box: [10, 10, 90, 90], m2: 10 },
    { box: [95, 10, 140, 90], m2: 4 },
    { box: [145, 10, 230, 90], m2: 12 },
    { box: [10, 100, 230, 150], m2: 9 },
  ]);
  const stamps = [
    stamp("Zimmer", "21.1", 10, 1),
    stamp("Wohnen / Essen", "22.1", 12, 3),
    stamp("Balkon", "22.2", 5, null),
    stamp("Gang", null, 3, 4),
  ];
  const mPerPt = M_PER_PT_50;
  const probe = Math.round(0.64 / mPerPt);
  it("joins an unstamped room to its single flat, shares the rest, skips outdoor and null stamps", () => {
    const r = flatsOf(stamps, map, [], mPerPt);
    expect(probe).toBeGreaterThan(30);
    expect(r.flats.map((f) => f.id)).toEqual(["21", "22"]);
    // room 2 touches both flats -> shared; room 4 touches both flats -> shared
    expect(r.regionFlat[2]).toBe("shared");
    expect(r.regionFlat[4]).toBe("shared");
    expect(r.regionFlat[1]).toBe("21");
    expect(r.flats[1].m2).toBe(12);
    expect(r.flats[1].rooms).toBe(1); // living only, no kitchen
  });
  it("a hob in a region gives the half room and an unstamped neighbour of one flat joins it", () => {
    const m2 = mapOf(400, 300, [
      { box: [10, 10, 90, 190], m2: 10 },
      { box: [95, 10, 140, 190], m2: 4 },
    ]);
    const r = flatsOf([stamp("Zimmer", "21.1", 10, 1), stamp("Wohnen", "21.2", 20, null)], m2, [[50, 50]], mPerPt);
    expect(r.regionFlat[2]).toBe("21");
    expect(r.flats[0].regions).toEqual([1, 2]);
    expect(r.flats[0].rooms).toBe(2.5); // Zimmer + Wohnen(stamp w/o region still counts) + hob
    expect(r.flats[0].color).toBe("#d9e6f6");
  });
});

describe("flatsOf with unrecognised room names", () => {
  it("counts their m² but not as rooms, and warns", () => {
    const m = mapOf(400, 200, [{ box: [10, 10, 90, 90], m2: 10 }, { box: [95, 10, 140, 90], m2: 4 }]);
    const r = flatsOf([stamp("Zimmer", "21.1", 10, 1), stamp("Wohnzimmer Nord", "21.2", 4, 2)], m, [], M_PER_PT_50);
    expect(r.flats[0].m2).toBe(14);
    expect(r.flats[0].rooms).toBe(1); // "Wohnzimmer Nord" is no living area of the Swiss count
    expect(r.warnings).toEqual(["21.2: room name 'Wohnzimmer Nord' not recognised"]);
  });
  it("counts a Wohnküche as kitchen and living area, Schlafen as a Zimmer", () => {
    const m = mapOf(400, 200, [{ box: [10, 10, 90, 90], m2: 10 }, { box: [95, 10, 140, 90], m2: 4 }]);
    const r = flatsOf([stamp("Schlafen", "21.1", 10, 1), stamp("Wohnküche", "21.2", 4, 2)], m, [], M_PER_PT_50);
    expect(r.flats[0].rooms).toBe(2.5);
    expect(r.warnings).toEqual([]);
  });
});

describe("flatsOf access rule", () => {
  const mPerPt = M_PER_PT_50;
  type R = { box: Box; m2: number };
  /** Rooms in a solid wall field (-1); a door `[x0,y0,x1,y1,room]` grows `room` into the wall between two rooms. */
  function walled(
    rooms: R[], doors: [number, number, number, number, number][] = [], strokes: Box[] = [],
  ): RoomMap {
    const W = 700, H = 500;
    const lab = new Int32Array(W * H).fill(-1);
    const cut = new Uint8Array(W * H).fill(1); // solid wall everywhere ...
    for (const [x0, y0, x1, y1] of strokes) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cut[y * W + x] = 0; // ... but door strokes
    const regions: Region[] = [{ id: 0, m2: 0, box: [0, 0, W - 1, H - 1], c: [0, 0], poly: [] }];
    rooms.forEach(({ box: [x0, y0, x1, y1], m2 }, k) => {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) lab[y * W + x] = k + 1;
      regions.push({ id: k + 1, m2, box: [x0, y0, x1, y1], c: [(x0 + x1) / 2, (y0 + y1) / 2], poly: [] });
    });
    for (const [x0, y0, x1, y1, room] of doors) {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) lab[y * W + x] = room;
      const r = regions[room];
      r.box = [Math.min(r.box[0], x0), Math.min(r.box[1], y0), Math.max(r.box[2], x1), Math.max(r.box[3], y1)];
    }
    return { W, H, lab, regions, inside: (id) => id >= 1 && id < regions.length, cut };
  }
  const A: R = { box: [10, 10, 100, 210], m2: 15 };
  const B: R = { box: [211, 10, 300, 210], m2: 15 }; // 10 px (0.18 m) walls
  const U: R = { box: [111, 10, 200, 210], m2: 10 };
  const st = [stamp("Zimmer", "21.1", 15, 1), stamp("Zimmer", "22.1", 15, 3)];
  const sx = (rooms: R[]) => rooms; // rooms: 1 = A, 2 = U, 3 = B

  it("a room with a full party wall to A and a door only into B joins B", () => {
    const r = flatsOf(st, walled(sx([A, U, B]), [[201, 100, 210, 140, 2]]), [], mPerPt);
    expect(r.regionFlat[2]).toBe("22");
  });
  it("a hall with doors into A and into B is shared", () => {
    const r = flatsOf(st, walled(sx([A, U, B]), [[101, 100, 110, 140, 2], [201, 100, 210, 140, 2]]), [], mPerPt);
    expect(r.regionFlat[2]).toBe("shared");
  });
  it("a room that joined a flat counts as that flat for its neighbours", () => {
    // U1 has a door to A; U2 (right of U1) has a door only to U1 -> both flat 21
    const U2: R = { box: [211, 10, 300, 210], m2: 8 };
    const r = flatsOf([stamp("Zimmer", "21.1", 15, 1)], walled([A, U, U2], [[201, 100, 210, 140, 2], [101, 100, 110, 140, 1]]), [], mPerPt);
    expect([r.regionFlat[2], r.regionFlat[3]]).toEqual(["21", "21"]);
  });
  it("finds a door drawn as strokes at 1:100 (3 px strokes across the wall, no gap-length cut)", () => {
    const m = 2 * M_PER_PT_50; // 0.0353 m per pt
    const a: R = { box: [5, 5, 50, 105], m2: 4 }, u: R = { box: [56, 5, 100, 105], m2: 3 }, b: R = { box: [106, 5, 150, 105], m2: 4 };
    // door only into B: a 5 px wall, 20 px (0.7 m) of strokes without cut pixels
    const r = flatsOf(st, walled([a, u, b], [], [[101, 50, 105, 70]]), [], m);
    expect(r.regionFlat[2]).toBe("22");
    expect(Math.round(0.64 / m)).toBe(18);
  });
  it("is independent of the order of the rooms: A | hall X | Entrée Y | B with doors between them", () => {
    const col = (x: number): R => ({ box: [x, 10, x + 90, 210], m2: 10 });
    const rooms = [col(10), col(111), col(212), col(313)];
    const doors = (ids: [number, number, number]): [number, number, number, number, number][] => [
      [101, 100, 110, 140, ids[0]], [202, 100, 211, 140, ids[1]], [303, 100, 312, 140, ids[2]],
    ];
    // hall = lower id (2), Entrée = 3
    const r1 = flatsOf([stamp("Zimmer", "21.1", 10, 1), stamp("Zimmer", "22.1", 10, 4)], walled(rooms, doors([2, 2, 3])), [], mPerPt);
    expect([r1.regionFlat[2], r1.regionFlat[3]]).toEqual(["shared", "shared"]);
    // mirror: B on the left, so the Entrée has the lower id (2) and the hall 3
    const r2 = flatsOf([stamp("Zimmer", "22.1", 10, 1), stamp("Zimmer", "21.1", 10, 4)], walled(rooms, doors([2, 3, 3])), [], mPerPt);
    expect([r2.regionFlat[2], r2.regionFlat[3]]).toEqual(["shared", "shared"]);
  });
  it("joins a chain of two undecided rooms that both only reach flat A", () => {
    const col = (x: number): R => ({ box: [x, 10, x + 90, 210], m2: 10 });
    const r = flatsOf([stamp("Zimmer", "21.1", 10, 1)], walled([col(10), col(111), col(212)], [[101, 100, 110, 140, 2], [202, 100, 211, 140, 3]]), [], mPerPt);
    expect([r.regionFlat[2], r.regionFlat[3]]).toEqual(["21", "21"]);
    const mirror = flatsOf([stamp("Zimmer", "21.1", 10, 3)], walled([col(10), col(111), col(212)], [[101, 100, 110, 140, 1], [202, 100, 211, 140, 2]]), [], mPerPt);
    expect([mirror.regionFlat[1], mirror.regionFlat[2]]).toEqual(["21", "21"]);
  });
  it("a lift whose only door opens into the shared hall stays shared, though its walls touch only A", () => {
    // A | hall X | B on top; below: A2 (flat 21) | lift L (door up into X); L's walls touch only A2
    const a2: R = { box: [10, 221, 100, 290], m2: 6 }, lift: R = { box: [111, 221, 200, 280], m2: 3.2 };
    const r1 = flatsOf(
      [stamp("Zimmer", "21.1", 15, 1), stamp("Zimmer", "22.1", 15, 3), stamp("Zimmer", "21.2", 6, 5)],
      walled([A, U, B, lift, a2], [[101, 100, 110, 140, 2], [201, 100, 210, 140, 2], [140, 211, 170, 220, 4]]), [], mPerPt,
    );
    expect([r1.regionFlat[2], r1.regionFlat[4]]).toEqual(["shared", "shared"]);
    // mirrored ids: A2 = 1, lift = 2, B = 3, hall = 4, A = 5
    const r2 = flatsOf(
      [stamp("Zimmer", "21.1", 15, 5), stamp("Zimmer", "22.1", 15, 3), stamp("Zimmer", "21.2", 6, 1)],
      walled([a2, lift, B, U, A], [[101, 100, 110, 140, 4], [201, 100, 210, 140, 4], [140, 211, 170, 220, 2]]), [], mPerPt,
    );
    expect([r2.regionFlat[4], r2.regionFlat[2]]).toEqual(["shared", "shared"]);
  });
  it("warns when a stamp placed from outside the plan sits in a room with no door into its own flat", () => {
    // A (21.1, printed in it) | U | B (22.1); the bath 21.2 was placed from the architect's row into U
    const bath = { ...stamp("Wc/Du", "21.2", 4, 2), inside: false };
    const noDoor = flatsOf([...st, bath], walled(sx([A, U, B]), [[201, 100, 210, 140, 2]]), [], mPerPt);
    expect(noDoor.warnings).toEqual(["21.2 Wc/Du: its room is not reached from flat 21"]);
    const door = flatsOf([...st, bath], walled(sx([A, U, B]), [[101, 100, 110, 140, 2]]), [], mPerPt);
    expect(door.warnings).toEqual([]);
  });
  it("warns when one room holds stamps of two flats", () => {
    const r = flatsOf([...st, stamp("Reduit", "22.2", 3, 1)], walled(sx([A, U, B])), [], mPerPt);
    expect(r.warnings).toContain("Room 21.1, 22.2 holds stamps of flats 21, 22");
  });
  it("warns when the plan has stamps but no room numbers", () => {
    const r = flatsOf([stamp("Zimmer", null, 15, 1), stamp("Küche", null, 8, 3)], walled(sx([A, U, B])), [], mPerPt);
    expect(r.flats).toEqual([]);
    expect(r.warnings).toEqual(["No room numbers found: flats not recognised"]);
  });
  it("without doors, a dominant wall to A and a 1.2 m wall to B is shared", () => {
    const B2: R = { box: [211, 150, 300, 350], m2: 15 }; // overlaps U along 61 px = 1.1 m
    const r = flatsOf(st, walled(sx([A, U, B2])), [], mPerPt);
    expect(r.regionFlat[2]).toBe("shared");
  });
  it("without doors, a full wall to A and only a corner graze of B joins A", () => {
    const B3: R = { box: [211, 205, 300, 400], m2: 15 }; // overlap 6 px = 0.1 m
    const r = flatsOf(st, walled(sx([A, U, B3])), [], mPerPt);
    expect(r.regionFlat[2]).toBe("21");
  });
});

const FIX = "test-fixtures/archicad-1og.pdf";
describe.skipIf(!napi || !existsSync(FIX))("flats on the Archicad plan", () => {
  it("finds flats 21, 22, 23 and one shared hall", async () => {
    const p = await extractPage(new Uint8Array(readFileSync(FIX)), pdfjs);
    const mPerPt = (scaleOf(p.texts)! * 0.0254) / 72;
    const r = sortRoles(p);
    const m = await findRooms(r, Math.ceil(p.W), Math.ceil(p.H), mPerPt, cv, P());
    const hobs = hobsOf(r.fittings, mPerPt);
    const sanitary = sanitaryRooms(r.fittings, m, hobs, mPerPt);
    const stamps = assignStamps(readStamps(p.texts), m, hobs, sanitary);
    const { flats, regionFlat } = flatsOf(stamps, m, hobs, mPerPt);
    const by = (id: string) => flats.find((f) => f.id === id)!;
    expect(flats.map((f) => f.id)).toEqual(["21", "22", "23"]);
    expect([by("21").rooms, by("22").rooms, by("23").rooms]).toEqual([4.5, 2.5, 4.5]);
    expect(by("21").m2).toBeCloseTo(88.6, 1);
    expect(by("22").m2).toBeCloseTo(50.7, 1);
    expect(by("23").m2).toBeCloseTo(96.8, 1);
    const shared = Object.entries(regionFlat).filter(([, v]) => v === "shared").map(([k]) => m.regions[+k]);
    expect(shared).toHaveLength(1);
    expect(shared[0].m2).toBeGreaterThan(19.0);
    expect(shared[0].m2).toBeLessThan(20.5);
    // every region: flat, or shared (region 0 = outside is not a room)
    expect(regionFlat).toEqual({
      1: "23", 2: "23", 3: "23", 4: "21", 5: "21", 6: "21", 7: "shared", 8: "23", 9: "23",
      10: "22", 11: "22", 12: "21", 13: "21", 14: "22", 15: "22",
    });
    const laundry = m.lab[667 * m.W + 1652];
    expect(regionFlat[laundry]).toBe("22");
  }, 30000);
});
