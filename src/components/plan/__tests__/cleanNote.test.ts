import { describe, expect, it } from "vitest";
import { cleanNote } from "../cleanNote";

describe("cleanNote", () => {
  it("says nothing with a clean plan or for a picture upload", () => {
    expect(cleanNote({ vector: {} })).toBeNull();
    expect(cleanNote({ clean: "made" })).toBeNull();
    expect(cleanNote({ clean: "image" })).toBeNull();
  });
  it("says why a PDF has no clean plan, one note per reason", () => {
    expect(cleanNote({ clean: "not-cad" })).toBe("This PDF is a picture or has no CAD walls; the clean plan works with CAD exports (Archicad …)");
    expect(cleanNote({ clean: "no-layers" })).toBe("This PDF has no CAD layers; the clean plan needs a layered CAD export (Archicad, Vectorworks …)");
    expect(cleanNote({ clean: "no-stamps" })).toBe("No room stamps were found on this plan, so rooms and flats can't be read.");
    expect(cleanNote({ clean: "no-scale" })).toBe("No scale (1:50 …) and no printed room areas were found, so the plan's size can't be read.");
    expect(cleanNote({ clean: "failed" })).toBe("The clean plan could not be made from this PDF.");
    expect(cleanNote({})).toBe("Upload the PDF again to get the clean plan.");
  });
});
