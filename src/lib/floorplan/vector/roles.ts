import type { Pt, VPath, VText, VectorPage } from "./types";

export type Role = "wall" | "fitting" | "furniture" | "floor" | "head" | "drop";

const RULES: [Role, RegExp][] = [
  ["head", /plankopf|title/i],
  ["drop", /bemass|beschrift|legende|kataster|abbildung|dimension|annotation|text/i],
  ["floor", /bodenbel|floor/i],
  ["furniture", /möbel|moebel|furniture|einrichtung/i],
  ["wall", /wand|wände|waende|mauer|dämmung|daemmung|wall/i],
  ["fitting", /plangrafiken?$|sanit|küche|kueche|einbau(?!.*möbel)/i],
];

export function roleOfLayer(name: string): Role {
  for (const [role, re] of RULES) if (re.test(name)) return role;
  return "fitting";
}

export type Roles = {
  cut: VPath[];
  openings: VPath[];
  fittings: VPath[];
  slabs: VPath[];
  furniture: VPath[];
  floorLines: VPath[];
  head: VPath[];
  hatch: number;
};

type Box = [number, number, number, number];
const bboxOf = (pts: Pt[]): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
};
const inPoly = (pt: Pt, poly: Pt[]): boolean => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const mid = (p: VPath): Pt => {
  const a = p.pts[0], b = p.pts[p.pts.length - 1];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
};

const YELLOW = "#e6b708";
const RENOVATION = ["#fed4d8", "#ff8484"];
const WHITE = "#ffffff";

export function sortRoles(page: VectorPage): Roles {
  const named = page.layers.length > 0;
  const roleOf = (p: VPath): Role =>
    named && (!p.layer || p.layer === "(none)") ? "drop" : roleOfLayer(p.layer);
  // Without any layers every path is a wall candidate (and the rest become fittings).
  const isWallLayer = (p: VPath) => (named ? roleOf(p) === "wall" : true);

  const wallPaths = page.paths.filter(isWallLayer);
  const polys = wallPaths
    .filter((p) => p.fill && p.fill !== "pattern" && p.pts.length >= 3)
    .map((p) => ({ p, bb: bboxOf(p.pts), hatch: 0 }));
  const thin = wallPaths.filter((p) => p.stroke && !p.fill && p.lw < 0.33 && p.pts.length === 2);
  const hatch = new Set<VPath>();
  for (const l of thin) {
    const m = mid(l);
    for (const q of polys) {
      const b = q.bb;
      if (m[0] < b[0] || m[0] > b[2] || m[1] < b[1] || m[1] > b[3]) continue;
      if (inPoly(m, q.p.pts)) {
        hatch.add(l);
        q.hatch++;
        break;
      }
    }
  }
  const cut = polys.filter((q) => q.hatch >= 1).map((q) => q.p);
  const cutSet = new Set(cut);

  const out: Roles = {
    cut, openings: [], fittings: [], slabs: [], furniture: [], floorLines: [], head: [], hatch: hatch.size,
  };
  for (const p of page.paths) {
    if (hatch.has(p) || cutSet.has(p)) continue;
    const wall = named && roleOf(p) === "wall";
    const role: Role = named ? roleOf(p) : "fitting";
    if (wall) {
      if (p.stroke && p.stroke !== WHITE) out.openings.push(p);
    } else if (role === "fitting") {
      if (p.stroke === YELLOW || p.fill === YELLOW) continue;
      if (p.fill && p.fill !== "pattern" && p.alpha < 1) out.slabs.push(p);
      else if (p.stroke || (p.fill && p.fill !== "pattern" && p.fill !== WHITE)) out.fittings.push(p);
    } else if (role === "furniture") out.furniture.push(p);
    else if (role === "floor") {
      if (p.stroke && !RENOVATION.includes(p.stroke)) out.floorLines.push(p);
    } else if (role === "head") out.head.push(p);
  }
  return out;
}

export function scaleOf(texts: VText[]): number | null {
  for (const t of texts) {
    const m = /^1\s*:\s*(\d{2,4})$/.exec(t.str.trim());
    if (m) return Number(m[1]);
  }
  return null;
}

export const isCad = (r: Roles): boolean => r.cut.length >= 20;
