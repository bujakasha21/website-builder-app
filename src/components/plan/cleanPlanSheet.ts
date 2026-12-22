/**
 * Where the architect's page goes under the clean plan in the compare view. The clean SVG is in page points 1:1, so
 * its viewBox is a window onto the page: the page (origin 0,0) is laid into the viewBox's box in the same units.
 * `crop` (fractions of the page) gives the page width in points (the viewBox spans crop.w of it), the page picture's
 * own ratio gives its height. The viewBox may be taller than crop (the legend band sits below the plan), so the
 * vertical placement comes from the viewBox, never from crop.h.
 */
export type ViewBox = [number, number, number, number];

/** the viewBox of an SVG string, or null */
export function viewBoxOf(svg: string): ViewBox | null {
  const m = /<svg\b[^>]*\bviewBox="([^"]+)"/.exec(svg);
  const v = m?.[1].trim().split(/[\s,]+/).map(Number);
  return v && v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0 ? (v as ViewBox) : null;
}

/**
 * The page picture's box in % of the clean plan's layer (left, top, width, height), and `plan`: how much of the
 * layer's height, from the top, is the plan itself (the rest is the legend band), 0–1.
 */
export function sheetPlacement(vb: ViewBox, crop: [number, number, number, number], pageRatio: number) {
  const [vx, vy, vw, vh] = vb;
  const W = vw / crop[2], H = W / pageRatio;
  return {
    left: (-vx / vw) * 100,
    top: (-vy / vh) * 100,
    width: (W / vw) * 100,
    height: (H / vh) * 100,
    plan: Math.min(1, Math.max(0, (crop[3] * H) / vh)),
  };
}
