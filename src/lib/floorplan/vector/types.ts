export type Pt = [number, number];

/** A drawn path in page points (y down). Clip-only paths are never returned. */
export type VPath = {
  layer: string;
  d: string;
  pts: Pt[];
  stroke: string | null;
  fill: string | null;
  eo: boolean;
  /** Line width in page points (after the CTM scale). */
  lw: number;
  /** Fill alpha. */
  alpha: number;
  curve: boolean;
};

export type VText = { str: string; x: number; y: number; size: number };

export type VectorPage = {
  W: number;
  H: number;
  paths: VPath[];
  texts: VText[];
  layers: string[];
};
