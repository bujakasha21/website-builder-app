import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Pt, VectorPage, VPath, VText } from "./types";

type Pdfjs = typeof import("pdfjs-dist");
type Matrix = number[];

type GState = { ctm: Matrix; sc: string | null; fc: string | null; lw: number; ca: number };

const mul = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];
const apply = (m: Matrix, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const colour = (c: unknown): string | null => (typeof c === "string" ? c : null);
const f2 = (p: Pt) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`;

/**
 * Reads page 1 of a vector PDF: every drawn path and text, with its optional-content layer, in page points (y down).
 * Form XObjects are drawn with their /Matrix (their /BBox clip is ignored, as clips are everywhere). The pdf.js
 * document is destroyed when done.
 */
export async function extractPage(data: Uint8Array, pdfjs: Pdfjs): Promise<VectorPage> {
  const task = pdfjs.getDocument({ data });
  try {
    return await read(await task.promise, pdfjs.OPS);
  } finally {
    await task.destroy();
  }
}

async function read(doc: PDFDocumentProxy, O: Pdfjs["OPS"]): Promise<VectorPage> {
  const config = await doc.getOptionalContentConfig();
  const names: Record<string, string> = {};
  for (const [id, group] of config as Iterable<[string, { name: string }]>) names[id] = group.name;

  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();

  let st: GState = { ctm: [...vp.transform], sc: "#000000", fc: "#000000", lw: 1, ca: 1 };
  const stack: GState[] = [];
  const layerStack: (string | null)[] = [];
  const paths: VPath[] = [];
  const strokeOps = [O.stroke, O.closeStroke, O.fillStroke, O.eoFillStroke, O.closeFillStroke, O.closeEOFillStroke];
  const fillOps = [O.fill, O.eoFill, O.fillStroke, O.eoFillStroke, O.closeFillStroke, O.closeEOFillStroke];

  ops.fnArray.forEach((fn, i) => {
    // pdfjs types operator arguments loosely; they are decoded per operator below.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a = ops.argsArray[i] as any;
    switch (fn) {
      case O.save: stack.push({ ...st }); break;
      case O.restore: st = stack.pop() ?? st; break;
      // a form XObject: its own state, its matrix on top of the CTM (pdf.js passes [matrix | null, bbox])
      case O.paintFormXObjectBegin:
        stack.push({ ...st });
        if (Array.isArray(a?.[0]) || ArrayBuffer.isView(a?.[0])) st.ctm = mul(st.ctm, Array.from(a[0] as ArrayLike<number>));
        break;
      case O.paintFormXObjectEnd: st = stack.pop() ?? st; break;
      case O.transform: st.ctm = mul(st.ctm, a); break;
      case O.setLineWidth: st.lw = a[0]; break;
      case O.setStrokeRGBColor: st.sc = colour(a[0]); break;
      case O.setFillRGBColor: st.fc = colour(a[0]); break;
      case O.setFillColorN: st.fc = "pattern"; break;
      case O.setGState:
        for (const [k, v] of a[0] as [string, number][]) {
          if (k === "LW") st.lw = v;
          if (k === "ca") st.ca = v;
        }
        break;
      case O.beginMarkedContentProps:
        layerStack.push(a[0] === "OC" && a[1]?.id ? names[a[1].id] ?? a[1].id : layerStack.at(-1) ?? null);
        break;
      case O.beginMarkedContent: layerStack.push(layerStack.at(-1) ?? null); break;
      case O.endMarkedContent: layerStack.pop(); break;
      case O.constructPath: {
        const op = a[0] as number;
        if (op === O.endPath) break; // clip-only
        const [coords] = a[1] as [ArrayLike<number>];
        const d: string[] = [];
        const pts: Pt[] = [];
        let curve = false;
        for (let k = 0; k < coords.length; ) {
          const c = coords[k++];
          if (c === 0 || c === 1) {
            const p = apply(st.ctm, coords[k], coords[k + 1]);
            k += 2;
            d.push((c ? "L" : "M") + f2(p));
            pts.push(p);
          } else if (c === 2) {
            const p1 = apply(st.ctm, coords[k], coords[k + 1]);
            const p2 = apply(st.ctm, coords[k + 2], coords[k + 3]);
            const p3 = apply(st.ctm, coords[k + 4], coords[k + 5]);
            k += 6;
            d.push(`C${f2(p1)} ${f2(p2)} ${f2(p3)}`);
            pts.push(p3);
            curve = true;
          } else if (c === 3) {
            const p1 = apply(st.ctm, coords[k], coords[k + 1]);
            const p2 = apply(st.ctm, coords[k + 2], coords[k + 3]);
            k += 4;
            d.push(`Q${f2(p1)} ${f2(p2)}`);
            pts.push(p2);
          } else if (c === 4) d.push("Z");
          else break;
        }
        paths.push({
          layer: layerStack.at(-1) ?? "(none)",
          d: d.join(""),
          pts,
          stroke: strokeOps.includes(op) ? st.sc : null,
          fill: fillOps.includes(op) ? st.fc : null,
          eo: op === O.eoFill || op === O.eoFillStroke || op === O.closeEOFillStroke,
          lw: st.lw * Math.hypot(st.ctm[0], st.ctm[1]),
          alpha: st.ca,
          curve,
        });
        break;
      }
    }
  });

  const tc = await page.getTextContent();
  const texts: VText[] = [];
  for (const it of tc.items) {
    if (!("str" in it) || !it.str.trim()) continue;
    const m = mul(vp.transform, it.transform);
    texts.push({ str: it.str, x: m[4], y: m[5], size: Math.hypot(m[2], m[3]) });
  }

  const layers = [...new Set(paths.map((p) => p.layer))].filter((l) => l !== "(none)");
  return { W: vp.width, H: vp.height, paths, texts, layers };
}
