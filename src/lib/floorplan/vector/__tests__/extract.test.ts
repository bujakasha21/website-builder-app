import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";

const FIX = "test-fixtures/archicad-1og.pdf";

describe.skipIf(!existsSync(FIX))("extractPage", () => {
  it("reads paths, text and layers of the Archicad plan", async () => {
    const page = await extractPage(new Uint8Array(readFileSync(FIX)), pdfjs);
    expect(page.layers).toEqual(
      expect.arrayContaining(["010 Aussenwände", "015 Innenwände", "800 Plankopf"]),
    );
    expect(page.layers).toHaveLength(15);
    expect(page.paths.length).toBeGreaterThan(16000);
    expect(page.paths.length).toBeLessThan(18500);
    expect(page.paths.every((p) => p.pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)))).toBe(true);
    expect(page.W).toBeCloseTo(2664.6, 0);
    expect(page.H).toBeCloseTo(1190.6, 0);
    expect(page.texts.some((t) => t.str === "Zimmer")).toBe(true);
    expect(page.texts.some((t) => /^1:50$/.test(t.str))).toBe(true);
  });
});
