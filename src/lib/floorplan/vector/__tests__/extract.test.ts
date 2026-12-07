import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPage } from "../extract";
import { pdfOf, stream } from "./pdfOf";

const FIX = "test-fixtures/archicad-1og.pdf";

describe("extractPage on small PDFs", () => {
  it("draws form XObjects with their /Matrix, and restores the state after them", async () => {
    // the form: a red 2 pt line from (10,10) to (20,10), placed by /Matrix at +50,+60; after it a black line at 300,300
    const form = stream("/Type /XObject /Subtype /Form /BBox [0 0 200 200] /Matrix [1 0 0 1 50 60]", "1 0 0 RG 2 w 10 10 m 20 10 l S");
    const data = pdfOf("/F1 Do 300 300 m 310 300 l S", { resources: "/XObject << /F1 5 0 R >>", objects: [form] });
    const page = await extractPage(data, pdfjs);
    expect(page.paths).toHaveLength(2);
    const [inForm, after] = page.paths;
    expect(inForm.pts).toEqual([[60, 842 - 70], [70, 842 - 70]]);
    expect(inForm.stroke).toBe("#ff0000");
    expect(inForm.lw).toBeCloseTo(2);
    expect(after.pts).toEqual([[300, 842 - 300], [310, 842 - 300]]);
    expect(after.stroke).toBe("#000000");
    expect(after.lw).toBeCloseTo(1);
  });

  it("destroys the pdf.js document when done", async () => {
    let task: { destroyed: boolean } | null = null;
    const spy = {
      ...pdfjs,
      getDocument: (src: Parameters<typeof pdfjs.getDocument>[0]) => {
        const t = pdfjs.getDocument(src);
        task = t;
        return t;
      },
    } as typeof pdfjs;
    await extractPage(pdfOf("0 0 m 10 10 l S"), spy);
    expect(task).not.toBeNull();
    expect(task!.destroyed).toBe(true);
  });
});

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
