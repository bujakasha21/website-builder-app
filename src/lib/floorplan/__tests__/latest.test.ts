import { describe, expect, it } from "vitest";
import { applyTo, latest, newSessionId } from "../latest";

describe("a newer upload always wins", () => {
  it("only the newest upload ticket is live", () => {
    const up = latest();
    const pdf = up.take(); // a big CAD PDF, still running
    expect(up.isLatest(pdf)).toBe(true);
    const png = up.take(); // a PNG picked right after
    expect(up.isLatest(png)).toBe(true);
    expect(up.isLatest(pdf)).toBe(false); // the PDF finishing later is dropped
  });

  it("a result is written only into the plan it was started for", () => {
    const a = { id: "a", n: 1 }, b = { id: "b", n: 1 };
    const inc = (x: { id?: string; n: number }) => ({ ...x, n: x.n + 1 });
    expect(applyTo(a, "a", inc)).toEqual({ id: "a", n: 2 });
    expect(applyTo(b, "a", inc)).toBeNull(); // a late render of plan a after b was uploaded
    expect(applyTo(null, "a", inc)).toBeNull();
    expect(applyTo({ n: 1 }, undefined, inc)).toEqual({ n: 2 }); // an old session without id, still open
    expect(applyTo(b, undefined, inc)).toBeNull();
  });

  it("session ids differ", () => {
    expect(newSessionId()).not.toBe(newSessionId());
  });
});
