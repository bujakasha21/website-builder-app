import { describe, expect, it } from "vitest";
import { sheetPlacement, viewBoxOf } from "../cleanPlanSheet";

describe("compare sheet placement", () => {
  it("reads the viewBox of the clean SVG", () => {
    expect(viewBoxOf(`<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="645mm" height="312mm" viewBox="643.17 222.77 1829.8 883.86">`))
      .toEqual([643.17, 222.77, 1829.8, 883.86]);
    expect(viewBoxOf("<svg width='1'>")).toBeNull();
  });

  it("lays the page under the viewBox including the legend band (sample plan numbers)", () => {
    const p = sheetPlacement([643.17, 222.77, 1829.8, 883.86], [0.2414, 0.1871, 0.6867, 0.6836], 2400 / 1072);
    expect(p.width).toBeCloseTo(145.6, 1);
    expect(p.height).toBeCloseTo(134.7, 1);
    expect(p.left).toBeCloseTo(-35.15, 1);
    expect(p.top).toBeCloseTo(-25.2, 1);
    // the plan box (814 pt) is the top part of the 883.86 pt layer, the legend band below it
    expect(p.plan).toBeGreaterThan(0.9);
    expect(p.plan).toBeLessThan(0.93);
  });
});
