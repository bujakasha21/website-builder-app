import { describe, expect, it } from "vitest";
import { fallbackCamera, rankOf, walkOrder, type WalkRoom } from "../walk";

const r = (name: string, box: WalkRoom["box"], area: string | null = null, label = ""): WalkRoom => ({ name, label, area, box });

describe("walk-through route", () => {
  it("walks the plan from the picture: terrace, living/kitchen, bathroom, toilet, bedroom", () => {
    const rooms = [
      r("Bedroom", [0.35, 0.55, 0.62, 0.95], "14 m²"),
      r("Bathroom", [0.78, 0.55, 0.95, 0.95], "5 m²"),
      r("Hall", [0.62, 0.5, 0.78, 0.6]),
      r("Toilet", [0.66, 0.6, 0.77, 0.95], "2 m²"),
      r("Living room / Kitchen", [0.35, 0.1, 0.95, 0.5], "31 m²"),
      r("Terrace", [0.05, 0.1, 0.33, 0.95]),
    ];
    expect(walkOrder(rooms).map((i) => rooms[i].name)).toEqual(["Terrace", "Living room / Kitchen", "Bathroom", "Toilet", "Bedroom"]);
  });
  it("reads German labels and skips storage and corridors", () => {
    expect(rankOf({ name: "Room", label: "2.A45.03 Bad/WC" })).toBe(3);
    expect(rankOf({ name: "Room", label: "Wohnen/Essen" })).toBe(1);
    expect(rankOf({ name: "Reduit", label: "" })).toBeNull();
    expect(rankOf({ name: "Loggia", label: "" })).toBe(0);
    expect(rankOf({ name: "Zimmer", label: "" })).toBe(4);
  });
  it("starts in the living room when there is no outdoor space, then the nearest room of each group", () => {
    const rooms = [r("Bedroom", [0.8, 0, 1, 0.2]), r("Bedroom", [0.0, 0, 0.2, 0.2]), r("Living", [0.0, 0.3, 0.4, 0.7]), r("Bathroom", [0.3, 0.8, 0.4, 1])];
    expect(walkOrder(rooms)).toEqual([2, 3, 1, 0]);
  });
  it("puts the camera on the entry side of a room, looking across it", () => {
    const c: [number, number][] = [[0.2, 0.5], [0.6, 0.3]];
    const cam = fallbackCamera(c, 1);
    expect(cam.from[0]).toBeLessThan(0.6); // nearer the terrace it came from
    expect(cam.to[0]).toBeGreaterThan(0.6); // looks further into the room
    const first = fallbackCamera(c, 0);
    expect(first.to).toEqual([0.6, 0.3]); // on the terrace it looks at the flat
  });
});
