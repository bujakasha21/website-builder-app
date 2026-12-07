import { describe, expect, it } from "vitest";
import { BATH, BEDROOM, HALL, KITCHEN, LIVING, OUTDOOR, flatOf } from "../names";

describe("room names", () => {
  it("tells the flat from the room number", () => {
    expect(flatOf({ num: "21.5" })).toBe("21");
    expect(flatOf({ num: null })).toBeNull();
  });
  it("sorts the names into kinds", () => {
    expect(["Balkon", "loggia", "Terrasse", "Sitzplatz"].every((n) => OUTDOOR.test(n))).toBe(true);
    expect(OUTDOOR.test("Balkonzimmer")).toBe(false);
    expect(["Wc/Du", "Bad", "Dusche", "WC"].every((n) => BATH.test(n))).toBe(true);
    expect(["Küche", "Kochen"].every((n) => KITCHEN.test(n))).toBe(true);
    expect(["Essen", "Wohnen", "Wohnen / Essen", "Wohnzimmer"].every((n) => LIVING.test(n))).toBe(true);
    expect(["Gang", "Korridor", "Entrée", "Diele", "Flur"].every((n) => HALL.test(n))).toBe(true);
    expect(["Zimmer", "Schlafzimmer", "Kinderzimmer"].every((n) => BEDROOM.test(n))).toBe(true);
    expect(BEDROOM.test("Wohnzimmer")).toBe(false);
  });
});
