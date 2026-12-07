"use client";
/* eslint-disable @next/next/no-img-element -- Blob and data URLs, made in the browser: next/image has nothing to optimise */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CleanPlan as Plan } from "@/lib/floorplan/vector";
import { legendText } from "@/lib/floorplan/vector/flats";
import { sheetPlacement, viewBoxOf } from "./cleanPlanSheet";

/** zoom range and the step of the buttons; the picture can always be dragged a little, but never out of sight */
const K_MAX = 8, K_STEP = 1.25, SLACK = 0.3;
/** guard: no layer is ever drawn bigger than this many times the box, whatever a measurement says */
const LAYER_MAX = 20;
/** the PNG is drawn at twice the SVG's own size (its mm at 96 dpi), capped below the browsers' canvas limit */
const PNG_SCALE = 2, PNG_MAX = 16000;

const save = (blob: Blob, file: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = file; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/**
 * The clean CAD plan: the SVG (shown through an <img> from a Blob URL, it is too big to inline), zoomable with the
 * wheel, pinch and buttons, with a compare handle that shows the architect's page (cut to the same box) on its left.
 * Below: the flats legend, the warnings of the area check, and Download SVG / PNG.
 *
 * Zoom changes the layer's size, not a CSS scale, so the browser draws the SVG again at every zoom and it stays sharp.
 */
export default function CleanPlan({ plan, page, name }: { plan: Plan; page: string; name: string }) {
  // the SVG goes into the <img> from a Blob URL, made per plan and revoked when the plan changes or the view closes
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const el = img.current; if (!el) return;
    const u = URL.createObjectURL(new Blob([plan.svg], { type: "image/svg+xml" }));
    el.src = u;
    return () => URL.revokeObjectURL(u);
  }, [plan.svg]);

  const [pngBusy, setPngBusy] = useState(false);
  const downloadSvg = () => save(new Blob([plan.svg], { type: "image/svg+xml" }), `${name}-clean.svg`);
  const downloadPng = async () => {
    const el = img.current; if (!el?.src || pngBusy) return;
    setPngBusy(true);
    try {
      if (!el.complete) await el.decode();
      const w0 = el.naturalWidth || (plan.widthMm / 25.4) * 96, h0 = el.naturalHeight || (plan.heightMm / 25.4) * 96;
      const k = Math.min(PNG_SCALE, PNG_MAX / Math.max(w0, h0));
      const c = document.createElement("canvas");
      c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
      const g = c.getContext("2d")!;
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(el, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
      if (blob) save(blob, `${name}-clean.png`);
    } catch (e) { console.warn("Clean plan PNG failed", e); }
    setPngBusy(false);
  };

  const ratio = plan.widthMm / plan.heightMm;
  // the architect's page under the plan, placed in the SVG's viewBox units once its own ratio is known
  const [pageRatio, setPageRatio] = useState(0);
  const vb = useMemo(() => viewBoxOf(plan.svg), [plan.svg]);
  const at = vb && pageRatio ? sheetPlacement(vb, plan.crop, pageRatio) : null;
  const scaleText = `1:${plan.scale} · ${Math.round(plan.widthMm)} × ${Math.round(plan.heightMm)} mm`;

  return (
    <div className="cp grid gap-3 min-w-0">
      <Viewer ratio={ratio} at0={0.5}
        clean={<img ref={img} alt={`${name}, clean plan`} draggable={false} className="cp-fill" />}
        planPart={at?.plan ?? 1}
        original={<img src={page} alt="" draggable={false} className="cp-sheet" onLoad={(e) => setPageRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
          style={at ? { width: `${at.width}%`, height: `${at.height}%`, left: `${at.left}%`, top: `${at.top}%` } : { visibility: "hidden" }} />} />
      <div className="cp-foot">
        <ul className="cp-legend" aria-label="Flats">
          {plan.flats.map((f) => (
            <li key={f.id} className="cp-chip"><i style={{ background: f.color }} aria-hidden />{legendText(f)}</li>
          ))}
        </ul>
        <div className="cp-actions">
          <span className="text-[12px] text-muted tabular-nums">{scaleText}</span>
          <button type="button" className="btn btn-sm" onClick={downloadSvg}>Download SVG</button>
          <button type="button" className="btn btn-sm" onClick={downloadPng} disabled={pngBusy}>{pngBusy ? "Drawing PNG …" : "Download PNG"}</button>
        </div>
      </div>
      {plan.warnings.length ? (
        <details className="cp-warn">
          <summary>{plan.warnings.length === 1 ? "1 thing to check" : `${plan.warnings.length} things to check`} <span className="text-muted font-normal">· measured against the printed areas</span></summary>
          <ul>{plan.warnings.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * Two pictures of the same box laid over each other: `original` left of the compare handle, `clean` right of it.
 * Wheel, pinch and the buttons zoom (around the pointer), a drag moves; the handle stays where it is on screen.
 */
function Viewer({ ratio, at0, clean, original, planPart }: { ratio: number; at0: number; clean: React.ReactNode; original: React.ReactNode; planPart: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [t, setTState] = useState({ k: 1, x: 0, y: 0 });
  const tr = useRef(t); // wheel and pinch events can come faster than renders
  const setT = (v: typeof t) => { tr.current = v; setTState(v); };
  const [at, setAt] = useState(at0);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; k: number } | null>(null);

  // the box's client size; it can never be bigger than the window (a guard: the box's size is set by its parent and
  // its CSS, never by the layers inside it, but a wrong measurement must not grow the page)
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const measure = () => setSize({ w: Math.min(el.clientWidth, document.documentElement.clientWidth), h: Math.min(el.clientHeight, window.innerHeight) });
    const ro = new ResizeObserver(measure);
    ro.observe(el); measure();
    return () => ro.disconnect();
  }, []);

  // the plan fitted into the box, centred
  const fw = Math.min(size.w, size.h * ratio), fh = fw / ratio;
  const clampT = (k: number, x: number, y: number) => {
    const kk = Math.min(K_MAX, Math.max(1, k)), mx = Math.max(size.w * SLACK, (fw * kk - size.w) / 2), my = Math.max(size.h * SLACK, (fh * kk - size.h) / 2);
    return { k: kk, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) };
  };
  /** zoom by `f` keeping the point (cx, cy), relative to the box centre, where it is */
  const zoomAt = (f: number, cx: number, cy: number) => {
    const o = tr.current, k = Math.min(K_MAX, Math.max(1, o.k * f)), r = k / o.k;
    setT(clampT(k, cx - (cx - o.x) * r, cy - (cy - o.y) * r));
  };
  useEffect(() => {
    const el = box.current; if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2); };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const lw = Math.min(fw * t.k, LAYER_MAX * size.w), lh = Math.min(fh * t.k, LAYER_MAX * size.h);
  const layer: React.CSSProperties = { left: (size.w - lw) / 2 + t.x, top: (size.h - lh) / 2 + t.y, width: lw, height: lh };
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  const handleTo = (clientX: number) => { const r = box.current!.getBoundingClientRect(); setAt(Math.min(1, Math.max(0, (clientX - r.left) / r.width))); };
  const zoomed = Math.abs(t.k - 1) > 0.01 || Math.abs(t.x) > 1 || Math.abs(t.y) > 1;

  return (
    <div ref={box} className="cp-view" style={{ "--cp-ratio": ratio } as React.CSSProperties}
      onPointerDown={(e) => {
        box.current!.setPointerCapture(e.pointerId); pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.current.size === 2) { const [a, b] = [...pts.current.values()]; pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), k: tr.current.k }; }
      }}
      onPointerMove={(e) => {
        const p = pts.current.get(e.pointerId); if (!p) return;
        if (e.pointerType === "mouse" && e.buttons === 0) { pts.current.delete(e.pointerId); return; } // a release we never saw
        pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.current.size === 2 && pinch.current) {
          const [a, b] = [...pts.current.values()], r = box.current!.getBoundingClientRect();
          zoomAt((pinch.current.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.current.d / tr.current.k, (a.x + b.x) / 2 - r.left - r.width / 2, (a.y + b.y) / 2 - r.top - r.height / 2);
          return;
        }
        const o = tr.current; setT(clampT(o.k, o.x + e.clientX - p.x, o.y + e.clientY - p.y));
      }}
      onPointerUp={(e) => { pts.current.delete(e.pointerId); if (pts.current.size < 2) pinch.current = null; }}
      onPointerCancel={(e) => { pts.current.delete(e.pointerId); pinch.current = null; }}>
      <div className="cp-layer" style={layer}>{clean}</div>
      <div className="cp-clip" style={{ clipPath: `inset(0 ${(1 - at) * 100}% 0 0)` }}>
        {/* the architect's side covers the plan only, the legend band below stays the clean one */}
        <div className="cp-layer cp-original" style={{ ...layer, clipPath: `inset(0 0 ${(1 - planPart) * 100}% 0)` }}>{original}</div>
      </div>
      {at > 0.12 ? <span className="cp-tag l">Architect</span> : null}
      {at < 0.88 ? <span className="cp-tag r">Clean plan</span> : null}
      <div className="cp-handle" style={{ left: `${at * 100}%` }}>
        <button type="button" className="cp-knob" role="slider" aria-label="Compare with the architect’s plan" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at * 100)}
          onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) handleTo(e.clientX); }}
          onKeyDown={(e) => { const d = e.key === "ArrowLeft" ? -0.05 : e.key === "ArrowRight" ? 0.05 : 0; if (d) { e.preventDefault(); setAt((v) => Math.min(1, Math.max(0, v + d))); } }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l-5 6 5 6M15 6l5 6-5 6" /></svg>
        </button>
      </div>
      <div className="cp-zoom" onPointerDown={stop} onPointerUp={stop}>
        <button type="button" className="btn btn-sm" aria-label="Zoom out" onClick={() => zoomAt(1 / K_STEP, 0, 0)} disabled={t.k <= 1}>−</button>
        <span className="btn btn-sm pointer-events-none tabular-nums">{Math.round(t.k * 100)}%</span>
        <button type="button" className="btn btn-sm" aria-label="Zoom in" onClick={() => zoomAt(K_STEP, 0, 0)} disabled={t.k >= K_MAX}>+</button>
        {zoomed ? <button type="button" className="btn btn-sm" onClick={() => setT({ k: 1, x: 0, y: 0 })}>Fit</button> : null}
      </div>
    </div>
  );
}
