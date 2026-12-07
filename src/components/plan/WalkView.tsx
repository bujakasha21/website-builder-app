"use client";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from "react";
import { stopTitle, type Pt, type WalkStop } from "@/lib/floorplan/walk";

/** how long one step through a door takes, and how long a room stays when ▶ Walk plays */
const STEP_MS = 1700, QUICK_MS = 850, HOLD_MS = 3600;
/** how far the camera walks into the door before the next room takes over */
const INTO = 2.6;

/** a progress bar from elapsed time: a photo takes ~30–60 s, so it eases toward 95 % and never claims to be done */
function Bar({ since, now }: { since?: number; now: number }) {
  const t = since ? (now - since) / 1000 : 0, pct = Math.min(95, 100 * (1 - Math.exp(-t / 28)));
  return <span className="wk-bar" aria-hidden><i style={{ width: `${pct}%` }} /></span>;
}

const calm = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const decode = (src?: string) => (src ? new Promise<void>((ok) => { const i = new Image(); i.onload = () => i.decode().then(ok, ok); i.onerror = () => ok(); i.src = src; }) : Promise.resolve());
const origin = (p?: Pt) => `${((p?.[0] ?? 0.5) * 100).toFixed(1)}% ${((p?.[1] ?? 0.5) * 100).toFixed(1)}%`;

/**
 * The walk-through as a video, recorded in the browser with the same camera as the viewer: each room slowly pushes
 * toward its door, then the camera walks into the door and the next room settles in around it. MP4 where the browser
 * can, otherwise WebM; 1280×720, 30 fps.
 */
async function recordVideo(shots: { src: string; title: string; exit?: Pt }[], onProgress: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
  const imgs = await Promise.all(shots.map((s) => new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error("A photo could not be read.")); i.src = s.src; })));
  const W = 1280, H = 720, c = document.createElement("canvas");
  c.width = W; c.height = H;
  // a canvas that is not on the page gives the recorder no frames (0-byte video): it sits on the page, invisible
  c.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1";
  document.body.appendChild(c);
  const g = c.getContext("2d")!;
  const type = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
  if (!type) { c.remove(); throw new Error("This browser cannot record video. Try Chrome, Edge or Safari."); }
  const stream = c.captureStream(0), track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 5_000_000 });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const done = new Promise<void>((ok) => { rec.onstop = () => ok(); });
  const hold = 3000, walk = 1500, per = hold + walk, total = per * (imgs.length - 1) + hold + 600;
  const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));
  // draw a photo covering the frame, scaled by s around its door point (like CSS transform-origin), with alpha a
  const draw = (img: HTMLImageElement, p: Pt | undefined, s: number, a: number) => {
    const b = Math.max(W / img.width, H / img.height), iw = img.width * b, ih = img.height * b, ox = (W - iw) / 2, oy = (H - ih) / 2;
    const px = ox + (p?.[0] ?? 0.5) * iw, py = oy + (p?.[1] ?? 0.5) * ih;
    g.globalAlpha = a;
    g.drawImage(img, px - (px - ox) * s, py - (py - oy) * s, iw * s, ih * s);
    g.globalAlpha = 1;
  };
  const label = (t: string) => {
    g.font = "600 26px Inter, system-ui, sans-serif";
    const w = g.measureText(t).width + 40;
    g.fillStyle = "rgba(20,20,18,0.62)"; g.beginPath(); g.roundRect(36, H - 84, w, 50, 25); g.fill();
    g.fillStyle = "#fff"; g.textBaseline = "middle"; g.fillText(t, 56, H - 59);
  };
  rec.start(200);
  const t0 = performance.now();
  await new Promise<void>((ok) => {
    const frame = () => {
      const t = performance.now() - t0;
      if (t >= total) { ok(); return; }
      const i = Math.min(imgs.length - 1, Math.floor(t / per)), u = t - i * per;
      g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
      const ex = shots[i].exit;
      if (u < hold || i === imgs.length - 1) {
        draw(imgs[i], ex, 1 + 0.05 * Math.min(1, u / hold), 1); // a slow look toward the door
        label(shots[i].title);
      } else {
        const w = (u - hold) / walk;
        draw(imgs[i], ex, 1.05 + (INTO - 1.05) * ease(w / 0.85), 1 - ease((w - 0.55) / 0.4));
        const k = ease((w - 0.45) / 0.55);
        if (k > 0) draw(imgs[i + 1], undefined, 1.28 - 0.28 * k, k);
        label(shots[w > 0.6 ? i + 1 : i].title);
      }
      track.requestFrame?.();
      onProgress(t / total);
      requestAnimationFrame(frame);
    };
    frame();
  });
  rec.stop();
  await done;
  c.remove();
  const blob = new Blob(parts, { type: type.split(";")[0] });
  if (!blob.size) throw new Error("The browser recorded an empty video. Keep this tab in front while it records and try again.");
  return { blob, ext: type.includes("mp4") ? "mp4" : "webm" };
}

/**
 * The live walk-through: you stand in one room at a time. Next walks the camera into the door of the next room and
 * the room settles in around you; Back walks out backwards through the door you came in by. The route line and the
 * mini plan show where you are; clicking a room further away walks there room by room. ▶ Walk plays the whole walk.
 */
export default function WalkView({ stops, sel, setSel, plan, mapPts, now, name, prep, error, onStart, onAgain, onFix, onUndo, costOne, costAll }: {
  stops?: WalkStop[]; sel: number; setSel: (i: number) => void; plan?: string; mapPts: Pt[]; now: number; name: string;
  prep?: { text: string; since: number } | null; error?: string | null; onStart: () => void; onAgain: (i?: number) => void; onFix: (i: number, text: string) => Promise<boolean>; onUndo: (i: number) => void; costOne: string; costAll: string;
}) {
  const list = stops ?? [];
  const i = Math.min(sel, Math.max(0, list.length - 1));
  const st = list[i];
  const [change, setChange] = useState("");
  const [edit, setEdit] = useState(false);
  const [play, setPlay] = useState(false);
  const [rec, setRec] = useState<number | null>(null);
  const [recErr, setRecErr] = useState("");
  // the room coming into view during a step, and where the walker is on the plan (moves with the step)
  const [over, setOver] = useState<string | null>(null);
  const [dot, setDot] = useState<{ k: number; ms: number }>({ k: i, ms: 0 });
  const [moving, setMoving] = useState(false);
  const base = useRef<HTMLDivElement>(null), top = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const idx = useRef(i);
  const listRef = useRef(list);
  useEffect(() => { listRef.current = list; });
  useEffect(() => { idx.current = i; if (!busy.current) setDot({ k: i, ms: 0 }); }, [i]);

  /** one step through a door (dir 1) or back out of it (dir -1); resolves when the new room stands still */
  const step = async (dir: 1 | -1, ms: number) => {
    const all = listRef.current, from = idx.current, to = from + dir, a = all[from], b = all[to];
    if (!b?.img || !a?.img) return false;
    await decode(b.img);
    setOver(b.img);
    setDot({ k: to, ms });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const cur = base.current, nxt = top.current;
    if (!cur || !nxt) return false;
    const anims: Animation[] = [];
    if (calm()) {
      anims.push(nxt.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, fill: "forwards" }));
    } else if (dir > 0) {
      // walk into the door of this room; the next room opens up around the walker
      // the timeline is linear; each stretch has its own easing: first the walk into the door, then the new room
      cur.style.transformOrigin = origin(a.exit);
      anims.push(cur.animate([
        { transform: "scale(1)", filter: "blur(0px)", opacity: 1, offset: 0, easing: "cubic-bezier(0.4, 0, 0.8, 0.5)" },
        { transform: `scale(${INTO * 0.82})`, filter: "blur(1px)", opacity: 1, offset: 0.72, easing: "linear" },
        { transform: `scale(${INTO})`, filter: "blur(3px)", opacity: 0, offset: 1 },
      ], { duration: ms, fill: "forwards" }));
      nxt.style.transformOrigin = "50% 50%";
      anims.push(nxt.animate([
        { transform: "scale(1.3)", filter: "blur(3px)", opacity: 0, offset: 0, easing: "linear" },
        { transform: "scale(1.3)", filter: "blur(3px)", opacity: 0, offset: 0.58, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
        { transform: "scale(1)", filter: "blur(0px)", opacity: 1, offset: 1 },
      ], { duration: ms, fill: "forwards" }));
    } else {
      // walk backwards: this room falls away, the room before closes in around the door it was left by
      cur.style.transformOrigin = "50% 50%";
      anims.push(cur.animate([
        { transform: "scale(1)", filter: "blur(0px)", opacity: 1, offset: 0, easing: "cubic-bezier(0.4, 0, 0.8, 0.5)" },
        { transform: "scale(0.8)", filter: "blur(2px)", opacity: 0, offset: 0.45 },
        { transform: "scale(0.8)", filter: "blur(2px)", opacity: 0, offset: 1 },
      ], { duration: ms, fill: "forwards" }));
      nxt.style.transformOrigin = origin(b.exit);
      anims.push(nxt.animate([
        { transform: `scale(${INTO})`, filter: "blur(3px)", opacity: 0, offset: 0, easing: "linear" },
        { transform: `scale(${INTO * 0.85})`, filter: "blur(2px)", opacity: 1, offset: 0.3, easing: "cubic-bezier(0.2, 0.6, 0.3, 1)" },
        { transform: "scale(1)", filter: "blur(0px)", opacity: 1, offset: 1 },
      ], { duration: ms, fill: "forwards" }));
    }
    await Promise.all(anims.map((x) => x.finished.catch(() => {})));
    // the new room becomes the room you stand in; it is swapped in under the top layer, so nothing flickers
    idx.current = to;
    setSel(to);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    anims.forEach((x) => x.cancel());
    cur.style.transformOrigin = "";
    setOver(null);
    return true;
  };
  /** walk to any room, door by door */
  const walkTo = async (target: number) => {
    const all = listRef.current;
    if (busy.current || !all.length) return;
    const t = Math.max(0, Math.min(all.length - 1, target));
    if (t === idx.current) return;
    busy.current = true; setMoving(true);
    try {
      const n = Math.abs(t - idx.current);
      while (idx.current !== t) if (!(await step(t > idx.current ? 1 : -1, n > 1 ? QUICK_MS : STEP_MS))) break;
    } finally { busy.current = false; setMoving(false); }
  };
  const walkRef = useRef(walkTo);
  useEffect(() => { walkRef.current = walkTo; });

  const ready = list.filter((x) => x.img && !x.busy);
  // ▶ Walk: stay in a room, walk on, stop at the last one
  useEffect(() => {
    if (!play || moving) return;
    if (i >= list.length - 1) { const id = setTimeout(() => setPlay(false), 0); return () => clearTimeout(id); }
    const id = setTimeout(() => walkRef.current(i + 1), HOLD_MS);
    return () => clearTimeout(id);
  }, [play, moving, i, list.length]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowRight") { setPlay(false); walkRef.current(idx.current + 1); } else if (e.key === "ArrowLeft") { setPlay(false); walkRef.current(idx.current - 1); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const makeVideo = async () => {
    setRecErr(""); setRec(0); setPlay(false);
    try {
      const { blob, ext } = await recordVideo(ready.map((x) => ({ src: x.img!, title: stopTitle(x), exit: x.exit })), setRec);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `${name} – walk-through.${ext}`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { setRecErr((e as Error).message); }
    setRec(null);
  };

  const prev = list[i - 1], next = list[i + 1];
  const canBack = !!prev?.img && !!st?.img && !moving, canNext = !!next?.img && !!st?.img && !moving;
  const dotAt = mapPts[dot.k] ?? mapPts[i];

  return (
    <div className="wk">
      <div className="wk-stage"
        onPointerDown={(e) => { if (e.pointerType !== "mouse") touch.current = { x: e.clientX, y: e.clientY }; }}
        onPointerUp={(e) => { const t = touch.current; touch.current = null; if (!t) return; const dx = e.clientX - t.x; if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - t.y)) { setPlay(false); walkTo(idx.current + (dx < 0 ? 1 : -1)); } }}>
        <div ref={base} className="wk-layer">{st?.img ? <img src={st.img} alt={stopTitle(st)} className={`wk-img ${moving || over ? "" : "wk-breathe"}`} style={{ transformOrigin: origin(st.exit) }} draggable={false} /> : null}</div>
        {over ? <div ref={top} className="wk-layer" style={{ opacity: 0 }}><img src={over} alt="" aria-hidden className="wk-img" draggable={false} /></div> : null}

        {!st?.img ? (
          <div className="wk-empty">
            {prep ? <div className="grid gap-2 justify-items-center"><b>{prep.text}</b><Bar since={prep.since} now={now} /></div>
              : st?.busy ? null
              : error ? <div className="grid gap-3 justify-items-center"><span className="text-err max-w-[36em]">{error}</span><button className="btn btn-sm" onClick={onStart}>Try again · {costAll}</button></div>
              : st?.error ? <div className="grid gap-3 justify-items-center"><span className="text-err max-w-[36em]">{st.error}</span><button className="btn btn-sm" onClick={() => onAgain(i)}>Try again · {costOne}</button></div>
              : !list.length ? (
                <div className="grid gap-3 justify-items-center max-w-[34em]">
                  <b className="text-[16px]">Walk through the apartment</b>
                  <span className="text-muted">Photos at eye height from the terrace through living room and kitchen, bathroom, toilet and the rooms. The layout comes from the floor plan, the furniture from this 3D. Next walks you through the door into the next room; Back takes you back.</span>
                  <button className="btn btn-primary" onClick={onStart}>Start the live walk-through · {costAll}</button>
                </div>
              ) : "Waiting …"}
          </div>
        ) : null}
        {st?.busy ? (
          <div className="wk-busy"><div className="grid gap-2 justify-items-center"><b>{st.img ? `Gemini is working on the ${st.name.toLowerCase()} …` : `Gemini is photographing the ${st.name.toLowerCase()} …`}</b><Bar since={st.since} now={now} /></div></div>
        ) : null}

        {st ? <div className="wk-chip"><span className="tabular-nums">{i + 1} / {list.length}</span><b>{stopTitle(st)}</b></div> : null}
        {plan && list.length ? (
          <div className="wk-map" aria-label="Where you are on the plan">
            <img src={plan} alt="" />
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden><polyline points={mapPts.map((p) => `${p[0] * 100},${p[1] * 100}`).join(" ")} /></svg>
            {mapPts.map((p, k) => <span key={k} className={`wk-pin ${k < dot.k ? "seen" : ""}`} style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }}>{k + 1}</span>)}
            {dotAt ? <span className="wk-me" style={{ left: `${dotAt[0] * 100}%`, top: `${dotAt[1] * 100}%`, transitionDuration: `${dot.ms}ms` }} aria-hidden /> : null}
          </div>
        ) : null}

        {list.length > 1 && st?.img ? (
          <div className="wk-nav">
            <button type="button" className="wk-go back" disabled={!canBack} onClick={() => { setPlay(false); walkTo(i - 1); }} aria-label={prev ? `Walk back to the ${prev.name}` : "Back"}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>
              {prev ? <span><small>Back</small>{prev.name}</span> : <span><small>Start</small>First room</span>}
            </button>
            <button type="button" className="wk-go next" disabled={!canNext} onClick={() => { setPlay(false); walkTo(i + 1); }} aria-label={next ? `Walk on to the ${next.name}` : "Last room"}>
              {next ? <span><small>Next</small>{next.name}</span> : <span><small>End</small>Last room</span>}
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 5l7 7-7 7" /></svg>
            </button>
          </div>
        ) : null}
      </div>

      {list.length ? (
        <div className="wk-route" aria-label="The rooms of the walk">
          <span className="wk-line" aria-hidden><i style={{ width: `${list.length > 1 ? (dot.k / (list.length - 1)) * 100 : 0}%`, transitionDuration: `${dot.ms}ms` }} /></span>
          {list.map((x, k) => (
            <button key={x.id} type="button" onClick={() => { setPlay(false); walkTo(k); }} disabled={!x.img || moving}
              className={`wk-node ${k === i ? "on" : k < i ? "seen" : ""}`} aria-current={k === i ? "step" : undefined} style={{ left: `${list.length > 1 ? (k / (list.length - 1)) * 100 : 0}%` }}>
              <i>{x.busy ? <span className="wk-dot" /> : x.error ? "!" : k + 1}</i>
              <span>{x.name}</span>
            </button>
          ))}
        </div>
      ) : null}

      {list.length ? (
        <div className="px-4 pb-4 grid gap-3 text-[13px]">
          <div className="flex items-center gap-2 flex-wrap">
            <button className={`btn btn-sm ${play ? "btn-primary" : ""}`} disabled={ready.length < 2 || rec !== null} onClick={() => { if (!play && i >= list.length - 1) walkTo(0); setPlay(!play); }}>{play ? "■ Stop" : "▶ Walk"}</button>
            <button className="btn btn-sm" disabled={ready.length < 2 || rec !== null || moving} onClick={makeVideo}>{rec !== null ? `Recording video … ${Math.round(rec * 100)} %` : "Download video"}</button>
            <span className="text-muted wk-hint">← → keys or swipe to walk</span>
            <span className="flex-1" />
            {st?.img && !st.busy ? <button className={`btn btn-sm ${edit ? "btn-primary" : ""}`} aria-expanded={edit} onClick={() => setEdit(!edit)}>Edit this room</button> : null}
            {ready.length === list.length && list.length ? <button className="btn btn-sm" onClick={() => onAgain()}>Walk again · {costAll}</button> : null}
          </div>
          {edit && st?.img && !st.busy ? (
            <div className="grid gap-2 p-3 rounded-xl border border-line bg-[var(--sunken)]">
              <form className="flex gap-2 items-center flex-wrap" onSubmit={async (e) => { e.preventDefault(); if (change.trim() && (await onFix(i, change.trim()))) setChange(""); }}>
                <input className="input flex-1 min-w-[200px] h-8 px-3 rounded-lg border border-line bg-surface text-[13px]" value={change} onChange={(e) => setChange(e.target.value)}
                  placeholder="Change this room only, e.g. “the bed stands against the left wall”" aria-label={`Change the ${st.name} photo`} />
                <button className="btn btn-sm btn-primary" disabled={!change.trim()}>Apply · {costOne}</button>
                {st.prev ? <button type="button" className="btn btn-sm" onClick={() => onUndo(i)}>Undo</button> : null}
              </form>
              <div className="flex gap-2 flex-wrap">
                <button className="btn btn-sm" onClick={() => onAgain(i)}>Make this room again · {costOne}</button>
                <a className="btn btn-sm" href={st.img} download={`${name} – ${i + 1} ${st.name}.jpg`}>Download photo</a>
              </div>
            </div>
          ) : null}
          {recErr ? <p className="text-err">{recErr}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
