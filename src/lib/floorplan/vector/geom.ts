import type { Pt, VPath } from "./types";

/** x0, y0, x1, y1. */
export type Box = [number, number, number, number];

/** Bounding box of points; `[Infinity, Infinity, -Infinity, -Infinity]` for none. */
export function bboxOf(pts: Iterable<Pt>): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/** Bounding box of every point of the paths, `null` when they have none. */
export function boxOf(paths: VPath[]): Box | null {
  const b = bboxOf((function* () {
    for (const p of paths) yield* p.pts;
  })());
  return b[0] <= b[2] ? b : null;
}
