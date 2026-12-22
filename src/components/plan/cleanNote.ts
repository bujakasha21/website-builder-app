import type { NoPlan } from "@/lib/floorplan/vector";

/**
 * How making the clean plan went, kept in the studio session: "made" (the plan is there), a `NoPlan` reason (a PDF
 * without one), "failed" (the pipeline threw), "image" (not a PDF). Sessions saved before the clean plan have none.
 */
export type Clean = "made" | NoPlan["reason"] | "failed" | "image";

const NOTES: Record<NoPlan["reason"] | "failed", string> = {
  "not-cad": "This PDF is a picture or has no CAD walls; the clean plan works with CAD exports (Archicad …)",
  "no-layers": "This PDF has no CAD layers; the clean plan needs a layered CAD export (Archicad, Vectorworks …)",
  "no-stamps": "No room stamps were found on this plan, so rooms and flats can't be read.",
  "no-scale": "No scale (1:50 …) and no printed room areas were found, so the plan's size can't be read.",
  failed: "The clean plan could not be made from this PDF.",
};

/** Why a session has no clean plan, said where the Plan would be; null when it has one or came from a picture. */
export function cleanNote(x: { vector?: unknown; clean?: Clean }): string | null {
  if (x.vector || x.clean === "image" || x.clean === "made") return null;
  return x.clean ? NOTES[x.clean] : "Upload the PDF again to get the clean plan.";
}
