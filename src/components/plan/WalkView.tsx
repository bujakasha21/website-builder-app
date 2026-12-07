"use client";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from "react";
import { stopTitle, type Pt, type WalkStop } from "@/lib/floorplan/walk";

const STEP_MS = 4200;

/** a progress bar from elapsed time: a photo takes ~30–60 s, so it eases toward 95 % and never claims to be done */
function Bar({ since, now }: { since?: number; now: number }) {
  const t = since ? (now - since) / 1000 : 0, pct = Math.min(95, 100 * (1 - Math.exp(-t / 28)));
  return <span className="wk-bar" aria-hidden><i style={{ width: `${pct}%` }} /></span>;
}

/**
 * The walk-through as a video, recorded in the browser from the photos: each room slowly pushes in (walking
 * forward) and dissolves into the next, with its name in the corner. WebM (or MP4 in Safari), 1280×720, 30 fps.
 */
async function recordVideo(shots: { src: string; title: string }[], onProgress: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
  const imgs = await Promise.all(shots.map((s) => new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error("A photo could not be read.")); i.src = s.src; })));
  const W = 1280, H = 720, c = document.createElement("canvas");
  c.width = W; c.height = H;
  // a canvas that is not on the page gives the recorder no frames (0-byte video): it sits on the page, invisible
  c.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1";
  document.body.appendChild(c);
  const g = c.getContext("2d")!;
  // MP4 first: it plays everywhere (iPhone, WhatsApp, PowerPoint); WebM where MP4 cannot be recorded
  const type = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
  if (!type) { c.remove(); throw new Error("This browser cannot record video. Try Chrome, Edge or Safari."); }
  // frames are pushed one by one after each drawing, so a busy computer gives a slower recording, never a broken one
  const stream = c.captureStream(0), track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const done = new Promise<void>((ok) => { rec.onstop = () => ok(); });
  const hold = 3600, fade = 900, per = hold + fade, total = per * imgs.length;
  const draw = (img: HTMLImageElement, k: number, alpha: number) => {
    // cover the frame, then push in from 1.0 to 1.09: a calm step forward into the room
    const s = Math.max(W / img.width, H / img.height) * (1 + 0.09 * k);
    g.globalAlpha = alpha;
    g.drawImage(img, (W - img.width * s) / 2, (H - img.height * s) / 2, img.width * s, img.height * s);
    g.globalAlpha = 1;
  };
  const label = (t: string, a: number) => {
    g.globalAlpha = a;
    g.font = "600 26px Inter, system-ui, sans-serif";
    const w = g.measureText(t).width + 40;
    g.fillStyle = "rgba(20,20,18,0.62)"; g.beginPath(); g.roundRect(36, H - 84, w, 50, 25); g.fill();
    g.fillStyle = "#fff"; g.textBaseline = "middle"; g.fillText(t, 56, H - 59);
    g.globalAlpha = 1;
  };
  rec.start(200);
  const t0 = performance.now();
  await new Promise<void>((ok) => {
    const frame = () => {
      const t = performance.now() - t0;
      if (t >= total) { ok(); return; }
      const i = Math.min(imgs.length - 1, Math.floor(t / per)), u = (t - i * per) / per;
      g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
      draw(imgs[i], u, 1);
      const into = t - i * per - hold;
      if (into > 0 && i + 1 < imgs.length) draw(imgs[i + 1], 0, into / fade);
      label(shots[into > fade / 2 && i + 1 < imgs.length ? i + 1 : i].title, 1);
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
 * The live walk-through: one room at a time at eye height. Arrows, the slider, ← → keys or a swipe walk forward and
 * back; a new room steps in (forward) or steps back; ▶ Walk plays it like a video; the mini plan shows where you are.
 */
export default function WalkView({ stops, sel, setSel, plan, mapPts, now, name, prep, error, onStart, onAgain, onFix, onUndo, costOne, costAll }: {
  stops?: WalkStop[]; sel: number; setSel: (i: number) => void; plan?: string; mapPts: Pt[]; now: number; name: string;
  prep?: { text: string; since: number } | null; error?: string | null; onStart: () => void; onAgain: (i?: number) => void; onFix: (i: number, text: string) => Promise<boolean>; onUndo: (i: number) => void; costOne: string; costAll: string;
}) {
  const list = stops ?? [];
  const i = Math.min(sel, Math.max(0, list.length - 1));
  const st = list[i];
  const [change, setChange] = useState("");
  const [step, setStep] = useState<{ from?: string; dir: 1 | -1; n: number }>({ dir: 1, n: 0 });
  const [play, setPlay] = useState(false);
  const [rec, setRec] = useState<number | null>(null);
  const [recErr, setRecErr] = useState("");

  const go = (to: number) => {
    if (!list.length) return;
    const t = (to + list.length) % list.length;
    if (t === i) return;
    setStep((o) => ({ from: st?.img, dir: t > i ? 1 : -1, n: o.n + 1 }));
    setSel(t);
  };
  useEffect(() => { if (!step.from) return; const id = setTimeout(() => setStep((o) => ({ ...o, from: undefined })), 800); return () => clearTimeout(id); }, [step.n, step.from]);
  const goRef = useRef(go);
  useEffect(() => { goRef.current = go; });
  const ready = list.filter((x) => x.img && !x.busy);
  // ▶ Walk: forward through the rooms and stop at the last one
  useEffect(() => {
    if (!play) return;
    const id = setInterval(() => { if (i >= list.length - 1) setPlay(false); else goRef.current(i + 1); }, STEP_MS);
    return () => clearInterval(id);
  }, [play, i, list.length]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowRight") { setPlay(false); goRef.current(i + 1); } else if (e.key === "ArrowLeft") { setPlay(false); goRef.current(i - 1); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [i]);
  // swipe on phones and tablets
  const touch = useRef<{ x: number; y: number } | null>(null);

  const makeVideo = async () => {
    setRecErr(""); setRec(0); setPlay(false);
    try {
      const { blob, ext } = await recordVideo(ready.map((x) => ({ src: x.img!, title: stopTitle(x) })), setRec);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `${name} – walk-through.${ext}`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { setRecErr((e as Error).message); }
    setRec(null);
  };

  const arrow = (d: 1 | -1) => (
    <button type="button" aria-label={d > 0 ? "Walk to the next room" : "Walk back to the previous room"} disabled={!list.length}
      onClick={() => { setPlay(false); go(i + d); }} className="wk-arrow" style={{ [d > 0 ? "right" : "left"]: 12 }}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d > 0 ? "M9 5l7 7-7 7" : "M15 5l-7 7 7 7"} /></svg>
    </button>
  );

  return (
    <div className="wk">
      <div className="wk-stage"
        onPointerDown={(e) => { if (e.pointerType !== "mouse") touch.current = { x: e.clientX, y: e.clientY }; }}
        onPointerUp={(e) => { const t = touch.current; touch.current = null; if (!t) return; const dx = e.clientX - t.x; if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - t.y)) { setPlay(false); go(i + (dx < 0 ? 1 : -1)); } }}>
        {step.from ? <img src={step.from} alt="" aria-hidden className={`wk-img ${step.dir > 0 ? "wk-out-fwd" : "wk-out-back"}`} /> : null}
        {st?.img ? <img key={`${i}-${step.n}-${st.img.slice(-24)}`} src={st.img} alt={stopTitle(st)} className={`wk-img ${step.from ? (step.dir > 0 ? "wk-in-fwd" : "wk-in-back") : ""} ${play ? "wk-drift" : ""}`} draggable={false} /> : null}
        {!st?.img ? (
          <div className="wk-empty">
            {prep ? <div className="grid gap-2 justify-items-center"><b>{prep.text}</b><Bar since={prep.since} now={now} /></div>
              : st?.busy ? null
              : error ? <div className="grid gap-3 justify-items-center"><span className="text-err max-w-[36em]">{error}</span><button className="btn btn-sm" onClick={onStart}>Try again · {costAll}</button></div>
              : st?.error ? <div className="grid gap-3 justify-items-center"><span className="text-err max-w-[36em]">{st.error}</span><button className="btn btn-sm" onClick={() => onAgain(i)}>Try again · {costOne}</button></div>
              : !list.length ? (
                <div className="grid gap-3 justify-items-center max-w-[34em]">
                  <b className="text-[16px]">Walk through the apartment</b>
                  <span className="text-muted">Photos at eye height (1.70 m) from the terrace through living room and kitchen, bathroom, toilet and the rooms, made from this 3D. Arrows or the slider take you room to room; ▶ Walk plays it like a video.</span>
                  <button className="btn btn-primary" onClick={onStart}>Start the live walk-through · {costAll}</button>
                </div>
              ) : "Waiting …"}
          </div>
        ) : null}
        {st?.busy ? (
          <div className="wk-busy"><div className="grid gap-2 justify-items-center"><b>{st.img ? `Gemini is working on the ${st.name.toLowerCase()} …` : `Gemini is photographing the ${st.name.toLowerCase()} …`}</b><Bar since={st.since} now={now} /></div></div>
        ) : null}
        {list.length > 1 ? <>{arrow(-1)}{arrow(1)}</> : null}
        {st ? <div className="wk-chip"><span className="tabular-nums">{i + 1} / {list.length}</span><b>{stopTitle(st)}</b></div> : null}
        {plan && list.length ? (
          <div className="wk-map" aria-label="Where you are on the plan">
            <img src={plan} alt="" />
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
              <polyline points={mapPts.map((p) => `${p[0] * 100},${p[1] * 100}`).join(" ")} />
            </svg>
            {mapPts.map((p, k) => (
              <button key={k} type="button" className={k === i ? "on" : k < i ? "seen" : ""} style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }}
                onClick={() => { setPlay(false); go(k); }} aria-label={`Go to ${list[k] ? stopTitle(list[k]) : `room ${k + 1}`}`}>{k + 1}</button>
            ))}
          </div>
        ) : null}
      </div>

      {list.length ? (
        <div className="wk-rail">
          <input type="range" min={0} max={Math.max(0, list.length - 1)} step={1} value={i} onChange={(e) => { setPlay(false); go(+e.target.value); }} aria-label="Room of the walk-through" className="wk-slider" style={{ ["--p" as string]: `${list.length > 1 ? (i / (list.length - 1)) * 100 : 0}%` }} />
          <div className="wk-stops">
            {list.map((x, k) => (
              <button key={x.id} type="button" onClick={() => { setPlay(false); go(k); }} className={`wk-stop ${k === i ? "on" : ""}`} aria-current={k === i ? "step" : undefined}>
                <span className="wk-thumb">{x.img ? <img src={x.img} alt="" /> : null}{x.busy ? <i className="wk-dot" /> : x.error ? <i className="wk-x">!</i> : null}</span>
                <span className="wk-name">{k + 1}. {x.name}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {list.length ? (
        <div className="px-4 pb-4 grid gap-3 text-[13px]">
          {st?.img && !st.busy ? (
            <form className="flex gap-2 items-center flex-wrap" onSubmit={async (e) => { e.preventDefault(); if (change.trim() && (await onFix(i, change.trim()))) setChange(""); }}>
              <input className="input flex-1 min-w-[200px] h-8 px-3 rounded-lg border border-line bg-surface text-[13px]" value={change} onChange={(e) => setChange(e.target.value)}
                placeholder={`Change this room only, e.g. “show more of the kitchen”`} aria-label={`Change the ${st.name} photo`} />
              <button className="btn btn-sm btn-primary" disabled={!change.trim()}>Apply · {costOne}</button>
              {st.prev ? <button type="button" className="btn btn-sm" onClick={() => onUndo(i)}>Undo</button> : null}
            </form>
          ) : null}
          <div className="flex items-center gap-2 flex-wrap">
            <button className={`btn btn-sm ${play ? "btn-primary" : ""}`} disabled={ready.length < 2 || rec !== null} onClick={() => { if (!play && i >= list.length - 1) go(0); setPlay(!play); }}>{play ? "■ Stop" : "▶ Walk"}</button>
            <button className="btn btn-sm" disabled={ready.length < 2 || rec !== null} onClick={makeVideo}>{rec !== null ? `Recording video … ${Math.round(rec * 100)} %` : "Download video"}</button>
            <span className="text-muted wk-hint">← → keys or swipe to walk</span>
            <span className="flex-1" />
            {st?.img && !st.busy ? <>
              <button className="btn btn-sm" onClick={() => onAgain(i)}>Make this room again · {costOne}</button>
              <a className="btn btn-sm" href={st.img} download={`${name} – ${i + 1} ${st.name}.jpg`}>Download photo</a>
            </> : null}
            {ready.length === list.length && list.length ? <button className="btn btn-sm" onClick={() => onAgain()}>Walk again · {costAll}</button> : null}
          </div>
          {recErr ? <p className="text-err">{recErr}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
