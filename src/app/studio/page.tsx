"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import HomeShell, { PageHead } from "@/components/HomeShell";
import { rasterImage, rasterPdf } from "@/lib/floorplan/pdf";
import { req } from "@/lib/store";
import type { PlanRoom } from "@/app/api/plan-rooms/route";
import { DEFAULT_STYLE, PLAN_STYLES, styleById } from "@/lib/floorplan/styles";
import { fallbackCamera, rankOf, walkOrder, type Pt, type WalkStop } from "@/lib/floorplan/walk";
import type { WalkPlanStop } from "@/app/api/plan-walk/route";
import WalkView from "@/components/plan/WalkView";
import CleanPlan from "@/components/plan/CleanPlan";
import type { CleanPlan as Vector } from "@/lib/floorplan/vector";
import { applyTo, latest, newSessionId } from "@/lib/floorplan/latest";

/**
 * Floor plan → 2D / 3D renders in three steps: upload, cut out the plan (optional), result. Gemini redraws the plan as
 * a coloured 2D plan, furnished and empty, both at once. The 3D dollhouse of each is made from its 2D the first time
 * it is opened, so it is only paid for when wanted. Rooms on a 2D are found by a cheap text+vision call; clicking a room
 * edits only that room. Everything is kept in the browser (IndexedDB kv).
 */
type Key = "2d-furn" | "2d-empty" | "3d-furn" | "3d-empty";
/** labels: where the room names and sizes go on a 3D (laid over the picture, never drawn by the model) */
type Slot = { img?: string; busy?: boolean; since?: number; error?: string; stale?: boolean; history?: string[]; rooms?: PlanRoom[]; roomsBusy?: boolean; roomsError?: string; labels?: Label[] };
type Crop = { x: number; y: number; w: number; h: number };
type Label = { name: string; area: string | null; x: number; y: number };
/** one of the 4 corner views; labeled is the picture with the room names and sizes drawn on, crisp */
type Shot = { deg: number; img?: string; labeled?: string; labels?: Label[]; busy?: boolean; since?: number; error?: string; prev?: string };
type Kind = "furn" | "empty";
type View3d = "above" | "angles";
/**
 * vector: the clean plan of a CAD PDF, made in the browser on upload. clean: how that went, so a session without a
 * vector can tell why: "made" (vector is there), "not-cad" (a PDF that is a picture or has no CAD walls), "failed" (the
 * pipeline threw), "image" (not a PDF). Sessions saved before the clean plan existed have neither field.
 */
type Clean = "made" | "not-cad" | "failed" | "image";
type Session = { name: string; page: string; crop: Crop | null; cropDone?: boolean; ratio: number; slots: Partial<Record<Key, Slot>>; style?: string; styleId?: string; view3d?: View3d; angles?: Partial<Record<Kind, Shot[]>>; walk?: Partial<Record<Kind, WalkStop[]>>; spent?: number; vector?: Vector; clean?: Clean; id?: string };

const STORE = "ai-plan-render-v1";
const KEYS: Key[] = ["2d-furn", "2d-empty", "3d-furn", "3d-empty"];
const SOURCE: Record<"3d-furn" | "3d-empty", "2d-furn" | "2d-empty"> = { "3d-furn": "2d-furn", "3d-empty": "2d-empty" };
const LABEL: Record<Key, string> = { "2d-furn": "2D furnished", "2d-empty": "2D empty", "3d-furn": "3D furnished", "3d-empty": "3D empty" };
/** what one call costs, roughly (Gemini image at 2K, rooms with a flash model) */
const COST_IMG = 0.05, COST_ROOMS = 0.005;
const usd = (v: number) => `~$${v.toFixed(2)}`;
/** the 4 corner views: the plan turned so each corner in turn points at the viewer */
const ANGLES = [30, 120, 210, 300];
const SHOWCASE = "360° Showcase";
/** camera height of the showcase views: 0.85 ≈ 58° above the horizon (sin of the elevation) */
const SQUASH = 0.85;
/** the 3D: seen straight from the front (the plan's bottom edge nearest), about 52° above the horizon */
const FRONT = 0.79;
const freshShots = (): Shot[] => ANGLES.map((deg) => ({ deg }));

/** why a session has no clean plan, said where the Plan would be; null when it has one or came from a picture */
function cleanNote(x: Session): string | null {
  if (x.vector || x.clean === "image" || x.clean === "made") return null;
  if (x.clean === "not-cad") return "This PDF is a picture or has no CAD walls; the clean plan works with CAD exports (Archicad …)";
  if (x.clean === "failed") return "The clean plan could not be made from this PDF.";
  return "Upload the PDF again to get the clean plan.";
}

/**
 * The clean plan of a CAD PDF, made in the browser (pdf.js reads the vectors, a canvas finds the rooms). null when the
 * PDF is not a CAD plan; throws when the pipeline fails. `onStep` gets the progress text.
 */
async function vectorPlan(f: File, onStep: (t: string) => void): Promise<Vector | null> {
  const [pdfjs, { cleanPlanFromPdf }] = await Promise.all([import("pdfjs-dist"), import("@/lib/floorplan/vector")]);
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  // a fresh copy: pdf.js hands the buffer it gets to its worker, so the raster page's copy cannot be reused
  const data = new Uint8Array(await f.arrayBuffer());
  const canvas = (w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    // the pipeline draws masks and reads them back, so the canvas stays on the CPU
    return { getContext: () => c.getContext("2d", { willReadFrequently: true })! };
  };
  return cleanPlanFromPdf(data, { pdfjs, canvas, Path2D: window.Path2D, onStep });
}

const saveSession = (s: Session | null) => req<unknown>("kv", "readwrite", (st) => (s ? st.put(s, STORE) : st.delete(STORE)) as IDBRequest<unknown>).catch(() => {});
const loadSession = () => req<Session | undefined>("kv", "readonly", (st) => st.get(STORE) as IDBRequest<Session | undefined>).catch(() => undefined);

async function post<T>(url: string, body: object): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || j.error) throw new Error(j.error ?? "The request failed.");
  return j;
}
const render = (body: object) => post<{ image: string }>("/api/plan-render", body).then((j) => j.image);

const loadImg = (src: string) => new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error("Picture could not be read.")); i.src = src; });

/** the selected part of the sheet as PNG (line art stays crisp), long side at most 2048 px */
async function cropped(page: string, crop: Crop | null) {
  const img = await loadImg(page);
  const c0 = crop ?? { x: 0, y: 0, w: img.width, h: img.height };
  const k = Math.min(1, 2048 / Math.max(c0.w, c0.h));
  const c = document.createElement("canvas");
  c.width = Math.round(c0.w * k); c.height = Math.round(c0.h * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, c0.x, c0.y, c0.w, c0.h, 0, 0, c.width, c.height);
  return { data: c.toDataURL("image/png"), ratio: c0.w / c0.h };
}

/** the architect's plan as cut out in step 2, small: the truth for walls, windows and doors in the 3D and showcase */
const planRef = async (x: Session) => small((await cropped(x.page, x.crop)).data);

/** a smaller JPEG for the room finder: it only needs to read labels and walls */
async function small(src: string) {
  const img = await loadImg(src);
  const k = Math.min(1, 1536 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.9);
}

/**
 * The image model redraws the whole picture and now and then changes numbers outside the room it was asked to edit.
 * So only the room itself is taken from the new picture: everything outside its outline stays the old pixels.
 */
async function pasteRoom(oldSrc: string, newSrc: string, room: PlanRoom) {
  const [a, b] = await Promise.all([loadImg(oldSrc), loadImg(newSrc)]);
  const c = document.createElement("canvas");
  c.width = a.width; c.height = a.height;
  const g = c.getContext("2d")!;
  g.drawImage(a, 0, 0);
  const pts = room.poly ?? [[room.box[0], room.box[1]], [room.box[2], room.box[1]], [room.box[2], room.box[3]], [room.box[0], room.box[3]]];
  g.save();
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x * c.width, y * c.height) : g.moveTo(x * c.width, y * c.height)));
  g.closePath();
  g.clip();
  g.drawImage(b, 0, 0, c.width, c.height);
  g.restore();
  return c.toDataURL("image/png");
}

/** the fixed aspect ratios Gemini answers in (same list as /api/plan-render) */
const RATIOS = [1, 4 / 3, 3 / 4, 3 / 2, 2 / 3, 16 / 9, 9 / 16, 5 / 4, 4 / 5, 21 / 9];
const nearestRatio = (r: number) => RATIOS.reduce((b, c) => (Math.abs(Math.log(c / r)) < Math.abs(Math.log(b / r)) ? c : b));

/**
 * One corner view, built like oblique() but turned by any angle and padded to exactly the ratio Gemini will answer in.
 * Because the model keeps the layout it gets, every room centre lands at the same relative spot in its answer, so the
 * room names and sizes from the 2D can be laid over the photo afterwards (the model itself garbles numbers).
 */
function angleFrame(w: number, h: number, deg: number, squash = SQUASH) {
  const t = (deg * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t);
  const W = w * Math.abs(cos) + h * Math.abs(sin), H = (w * Math.abs(sin) + h * Math.abs(cos)) * squash;
  const pad = 0.06 * Math.max(W, H);
  let cw = W + 2 * pad, ch = H + 2 * pad;
  const R = nearestRatio(cw / ch);
  if (cw / ch < R) cw = ch * R; else ch = cw / R;
  const k = Math.min(1, 2048 / Math.max(cw, ch));
  return { t, cos, sin, squash, k, cw: Math.round(cw * k), ch: Math.round(ch * k) };
}

/** where each room centre of the 2D lands in a corner view (0–1 of the picture) */
function angleLabels(w: number, h: number, deg: number, rooms: PlanRoom[], height = SQUASH): Label[] {
  const { cos, sin, squash, k, cw, ch } = angleFrame(w, h, deg, height);
  return rooms.map((r) => {
    const px = ((r.box[0] + r.box[2]) / 2 - 0.5) * w, py = ((r.box[1] + r.box[3]) / 2 - 0.5) * h;
    return { name: r.name, area: r.area, x: (cw / 2 + k * (px * cos - py * sin)) / cw, y: (ch / 2 + k * squash * (px * sin + py * cos)) / ch };
  });
}

async function angleShot(src: string, deg: number, rooms: PlanRoom[], height = SQUASH) {
  const img = await loadImg(src);
  const { t, squash, k, cw, ch } = angleFrame(img.width, img.height, deg, height);
  const c = document.createElement("canvas");
  c.width = cw; c.height = ch;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = "high";
  g.translate(c.width / 2, c.height / 2);
  g.scale(k, k * squash);
  g.rotate(t);
  g.drawImage(img, -img.width / 2, -img.height / 2);
  const labels = angleLabels(img.width, img.height, deg, rooms, height);
  return { data: c.toDataURL("image/jpeg", 0.92), ratio: c.width / c.height, labels };
}

/* ------------------------------------------------------------------ live walk-through ------------------------------------------------------------------ */

const WALK = "Live walk-through";
/** where a point of the 2D (0–1) lands in the 3D picture (0–1): the 3D is the 2D seen from the front at FRONT height */
function on3d(w: number, h: number, p: Pt): Pt {
  const l = angleLabels(w, h, 0, [{ name: "", label: "", area: null, box: [p[0], p[1], p[0], p[1]], poly: null }], FRONT)[0];
  return [l.x, l.y];
}

type Box01 = [number, number, number, number];
/** a box (0–1) grown by `pad` of its size on every side, at least `min` wide and high, kept inside the picture */
function grow(b: Box01, pad: number, min = 0.3): Box01 {
  let w = Math.max(b[2] - b[0], 0.001) * (1 + 2 * pad), h = Math.max(b[3] - b[1], 0.001) * (1 + 2 * pad);
  w = Math.min(1, Math.max(min, w)); h = Math.min(1, Math.max(min, h));
  const cx = Math.min(1 - w / 2, Math.max(w / 2, (b[0] + b[2]) / 2)), cy = Math.min(1 - h / 2, Math.max(h / 2, (b[1] + b[3]) / 2));
  return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
}

/**
 * A part of a picture, enlarged (the room the photo is taken in), optionally with the camera drawn on: a red dot
 * where the visitor stands and a red cone where they look (points 0–1 of the whole picture).
 */
async function roomCrop(src: string, box: Box01, cam?: { from: Pt; to: Pt }) {
  const img = await loadImg(src);
  const sx = box[0] * img.width, sy = box[1] * img.height, sw = (box[2] - box[0]) * img.width, sh = (box[3] - box[1]) * img.height;
  const k = 1600 / Math.max(sw, sh);
  const c = document.createElement("canvas");
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  if (cam) {
    const P = (p: Pt): Pt => [((p[0] * img.width) - sx) * k, ((p[1] * img.height) - sy) * k];
    const [x0, y0] = P(cam.from), [x1, y1] = P(cam.to);
    const a = Math.atan2(y1 - y0, x1 - x0), len = Math.max(c.width * 0.12, Math.min(Math.hypot(x1 - x0, y1 - y0), c.width * 0.3)), r = c.width * 0.018;
    g.fillStyle = "rgba(230,30,30,0.35)"; g.strokeStyle = "rgba(220,20,20,0.95)"; g.lineWidth = Math.max(2, c.width * 0.004);
    g.beginPath(); g.moveTo(x0, y0); g.arc(x0, y0, len, a - 0.5, a + 0.5); g.closePath(); g.fill(); g.stroke();
    g.beginPath(); g.arc(x0, y0, r, 0, Math.PI * 2); g.fillStyle = "#e01414"; g.fill(); g.lineWidth = r * 0.45; g.strokeStyle = "#fff"; g.stroke();
  }
  return c.toDataURL("image/jpeg", 0.9);
}

/** a plan picture with numbered red dots on the rooms of the route, for the walk planner */
async function numberedShot(src: string, pts: Pt[]) {
  const img = await loadImg(src);
  const k = Math.min(1, 1536 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0, c.width, c.height);
  const r = Math.max(12, c.width * 0.016);
  pts.forEach(([x, y], i) => {
    g.beginPath(); g.arc(x * c.width, y * c.height, r, 0, Math.PI * 2); g.fillStyle = "#e01414"; g.fill(); g.lineWidth = r * 0.25; g.strokeStyle = "#fff"; g.stroke();
    g.fillStyle = "#fff"; g.font = `700 ${Math.round(r * 1.2)}px Inter, system-ui, sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(i + 1), x * c.width, y * c.height + 1);
  });
  return c.toDataURL("image/jpeg", 0.9);
}

/** the room names and sizes drawn onto the photo as small white tags, so they survive download and print */
/** where each room sits in a picture, in words: the image model holds a turned layout far better with this said out loud */
function layoutText(labels: Label[]) {
  const col = (x: number) => (x < 0.38 ? "left" : x > 0.62 ? "right" : "centre");
  const row = (y: number) => (y < 0.4 ? "back (top of the picture)" : y > 0.6 ? "front (bottom of the picture)" : "middle");
  return labels.map((l) => `${l.name}: ${row(l.y)}, ${col(l.x)}`).join("; ");
}

async function bakeLabels(src: string, labels: Label[]) {
  const img = await loadImg(src);
  const c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0);
  const f = Math.max(11, Math.round(img.width * 0.0125));
  const font = (i: number) => `${i ? 700 : 500} ${f}px Inter, system-ui, sans-serif`;
  for (const l of labels) {
    const lines = [l.name, l.area].filter(Boolean) as string[];
    const w = Math.max(...lines.map((t, i) => { g.font = font(i); return g.measureText(t).width; })) + f * 1.2;
    const h = lines.length * f * 1.25 + f * 0.6;
    const x = l.x * c.width - w / 2, y = l.y * c.height - h / 2;
    g.shadowColor = "rgba(0,0,0,0.18)"; g.shadowBlur = f * 0.6; g.shadowOffsetY = f * 0.15;
    g.fillStyle = "rgba(255,255,255,0.92)";
    g.beginPath(); g.roundRect(x, y, w, h, f * 0.5); g.fill();
    g.shadowColor = "transparent";
    g.textAlign = "center"; g.textBaseline = "top";
    lines.forEach((t, i) => { g.font = font(i); g.fillStyle = i ? "#1d1d1b" : "#55554f"; g.fillText(t, l.x * c.width, y + f * 0.3 + i * f * 1.25); });
  }
  return c.toDataURL("image/jpeg", 0.92);
}

/* ------------------------------------------------------------------ room edits ------------------------------------------------------------------ */

const FLOORS = ["Oak parquet", "Dark oak", "Tiles", "Concrete", "Carpet"] as const;
const FLOOR_TEXT: Record<(typeof FLOORS)[number], string> = {
  "Oak parquet": "light natural oak parquet",
  "Dark oak": "dark smoked oak parquet",
  Tiles: "large light grey ceramic tiles (60×60)",
  Concrete: "smooth light grey polished concrete",
  Carpet: "soft warm beige wall-to-wall carpet",
};
const STYLES = ["Modern", "Scandinavian", "Japandi", "Classic"] as const;
type Furniture = "keep" | "remove" | (typeof STYLES)[number];
type RoomEdit = { floor: (typeof FLOORS)[number] | null; furniture: Furniture; text: string };

const where = (b: PlanRoom["box"]) => {
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const h = cx < 0.36 ? "left" : cx > 0.64 ? "right" : "centre", v = cy < 0.36 ? "top" : cy > 0.64 ? "bottom" : "middle";
  const pc = (x: number) => Math.round(x * 100);
  return `${v === "middle" && h === "centre" ? "centre" : `${v} ${h}`} of the plan (about ${pc(b[0])}–${pc(b[2])}% from the left edge and ${pc(b[1])}–${pc(b[3])}% from the top edge of the picture)`;
};

function instruction(room: PlanRoom, e: RoomEdit, empty: boolean) {
  const changes: string[] = [];
  if (e.floor) changes.push(`Change the floor of this room to ${FLOOR_TEXT[e.floor]}.`);
  if (e.furniture === "remove") changes.push("Remove all loose furniture, rugs and plants from this room; keep the built-in kitchen, sanitary fixtures and built-in wardrobes.");
  else if (e.furniture !== "keep") changes.push(`${empty ? "Furnish" : "Refurnish"} this room in a ${e.furniture} interior style, with furniture sized to the room that never blocks a door.`);
  if (e.text.trim()) changes.push(e.text.trim().replace(/[.!]?$/, "."));
  const name = room.label ? `the room labelled '${room.label}'${room.area ? ` (${room.area})` : ""}` : `the ${room.name.toLowerCase()}${room.area ? ` (${room.area})` : ""}`;
  return `Edit ONLY ${name}, a ${room.name.toLowerCase()} in the ${where(room.box)}. In this room: ${changes.join(" ")} Change ONLY this room; everything else stays identical: every other room, all walls, doors, windows, room labels and areas, colours, camera and drawing style.`;
}

/* ------------------------------------------------------------------ page ------------------------------------------------------------------ */

export default function AiPlanStudio() {
  const [s, setS] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [view0, setView] = useState<"plan" | "2d" | "3d" | "ang" | "walk">("2d");
  // the Plan view only exists with a clean plan; a session without one shows the 2D there
  const view = view0 === "plan" && !s?.vector ? "2d" : view0;
  // the walk-through while it gets ready (3D, rooms, route); per-room progress lives on the stops
  const [walkPrep, setWalkPrep] = useState<{ kind: Kind; text: string; since: number } | null>(null);
  const [walkErr, setWalkErr] = useState<{ kind: Kind; text: string } | null>(null);
  const [sel, setSel] = useState(0);
  const [sizes, setSizes] = useState(true);
  const [furn, setFurn] = useState(true);
  const [loading, setLoading] = useState("");
  const [line, setLine] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const live = useRef<Session | null>(null);
  const uploads = useRef(latest());

  useEffect(() => {
    loadSession().then((x) => {
      if (x) for (const k of KEYS) { const sl = x.slots[k]; if (sl?.busy || sl?.roomsBusy) x.slots[k] = { ...sl, busy: false, roomsBusy: false, error: sl.busy && !sl.img ? "Stopped when the page was closed. Generate again." : sl.error }; }
      // photos still being made when the page was closed: they stop, each can be made again
      if (x?.walk) for (const kd of ["furn", "empty"] as Kind[]) x.walk[kd] = x.walk[kd]?.map((st) => (st.busy ? { ...st, busy: false, error: st.img ? undefined : "Stopped when the page was closed. Make it again." } : st));
      if (x?.angles) for (const kd of ["furn", "empty"] as Kind[]) x.angles[kd] = x.angles[kd]?.map((sh) => (sh.busy ? { ...sh, busy: false, error: sh.img ? undefined : "Stopped when the page was closed. Make it again." } : sh));
      if (x && !x.id) x.id = newSessionId(); // sessions saved before ids: tagged now, kept on the next save
      live.current = x ?? null; setS(x ?? null); setReady(true);
    });
    fetch("/api/plan-render").then((r) => r.json()).then((j: { available?: boolean }) => setAvailable(!!j.available)).catch(() => setAvailable(false));
  }, []);

  /**
   * every change goes through here so parallel renders never overwrite each other. Each render binds it to the plan
   * shown then (`s.id`), so a render started for one plan never writes into a plan uploaded after it.
   */
  const sid = s?.id;
  const patch = (fn: (x: Session) => Session) => {
    const nx = applyTo(live.current, sid, fn); if (!nx) return;
    live.current = nx; setS(nx); saveSession(nx);
  };
  const upd = (k: Key, fn: (sl: Slot) => Slot) => patch((x) => ({ ...x, slots: { ...x.slots, [k]: fn(x.slots[k] ?? {}) } }));
  const spend = (v: number) => patch((x) => ({ ...x, spent: (x.spent ?? 0) + v }));
  const pushHistory = (sl: Slot) => [...(sl.history ?? []), ...(sl.img ? [sl.img] : [])].slice(-5);
  const markStale3d = (k2: "2d-furn" | "2d-empty") => { const k3 = k2 === "2d-furn" ? "3d-furn" : "3d-empty"; if (live.current?.slots[k3]?.img) upd(k3, (sl) => ({ ...sl, stale: true })); };
  const flash = (t: string) => { setLine(t); setTimeout(() => setLine(""), 6000); };

  const anyBusy = !!s && (KEYS.some((k) => s.slots[k]?.busy) || !!walkPrep || (["furn", "empty"] as Kind[]).some((k) => s.angles?.[k]?.some((sh) => sh.busy) || s.walk?.[k]?.some((st) => st.busy)));
  useEffect(() => { if (!anyBusy) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [anyBusy]);

  async function onFile(f: File | undefined) {
    if (!f) return;
    // a newer upload always wins: an older one still running drops its result and its progress text
    const ticket = uploads.current.take(), mine = () => uploads.current.isLatest(ticket);
    setLoading("Reading the plan …");
    try {
      const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
      const canvas = isPdf ? (await rasterPdf(await f.arrayBuffer())).canvas : await rasterImage(f);
      if (!mine()) return;
      const next: Session = { id: newSessionId(), name: f.name.replace(/\.(pdf|png|jpe?g|webp|svg)$/i, ""), page: canvas.toDataURL("image/jpeg", 0.92), crop: null, cropDone: false, ratio: canvas.width / canvas.height, slots: {}, spent: live.current?.spent ?? 0, clean: "image" };
      if (isPdf) {
        // the clean plan never blocks the upload: without it the page is used as before
        try {
          const vector = await vectorPlan(f, (t) => { if (mine()) setLoading(`${t} …`); });
          if (!mine()) return;
          if (vector) {
            const [x, y, w, h] = vector.crop, W = canvas.width, H = canvas.height;
            next.vector = vector; next.clean = "made";
            next.crop = { x: Math.round(x * W), y: Math.round(y * H), w: Math.round(w * W), h: Math.round(h * H) };
          } else next.clean = "not-cad";
        } catch (e) { if (!mine()) return; console.warn("Clean plan failed", e); next.clean = "failed"; }
      }
      live.current = next; setS(next); saveSession(next);
    } catch (e) { if (mine()) flash((e as Error).message); }
    finally { if (mine()) setLoading(""); }
  }

  async function findRooms(k: "2d-furn" | "2d-empty"): Promise<PlanRoom[] | undefined> {
    const img = live.current?.slots[k]?.img; if (!img) return;
    upd(k, (sl) => ({ ...sl, roomsBusy: true, roomsError: undefined }));
    try {
      const { rooms } = await post<{ rooms: PlanRoom[] }>("/api/plan-rooms", { image: await small(img) });
      spend(COST_ROOMS);
      upd(k, (sl) => ({ ...sl, roomsBusy: false, rooms }));
      return rooms;
    } catch (e) { upd(k, (sl) => ({ ...sl, roomsBusy: false, roomsError: (e as Error).message })); return undefined; }
  }

  async function render2d(k: "2d-furn" | "2d-empty") {
    const x = live.current; if (!x || x.slots[k]?.busy) return;
    upd(k, (sl) => ({ ...sl, busy: true, since: Date.now(), error: undefined }));
    try {
      const { data, ratio } = await cropped(x.page, x.crop);
      patch((y) => ({ ...y, ratio }));
      const img = await render({ image: data, mode: k, ratio, style: x.style, styleId: x.styleId });
      spend(COST_IMG);
      // a new 2D from the sheet: its rooms are found again, the old ones may not fit
      upd(k, (sl) => ({ img, history: pushHistory(sl) }));
      markStale3d(k);
      findRooms(k);
    } catch (e) { upd(k, (sl) => ({ ...sl, busy: false, error: (e as Error).message })); }
  }

  async function render3d(k: "3d-furn" | "3d-empty") {
    const x = live.current, src = x?.slots[SOURCE[k]]?.img; if (!x || !src || x.slots[k]?.busy) return;
    upd(k, (sl) => ({ ...sl, busy: true, since: Date.now(), error: undefined }));
    try {
      const o = await angleShot(src, 0, x.slots["2d-furn"]?.rooms ?? [], FRONT);
      const img = await render({ image: o.data, refs: [await planRef(x)], mode: k, ratio: o.ratio, style: x.style, styleId: x.styleId });
      spend(COST_IMG);
      upd(k, (sl) => ({ img, labels: o.labels, history: pushHistory(sl) }));
    } catch (e) { upd(k, (sl) => ({ ...sl, busy: false, error: (e as Error).message })); }
  }

  /** second pass on a 3D: the dollhouse render becomes a photo of a built model (Undo brings the old one back) */
  async function photoreal(k: "3d-furn" | "3d-empty") {
    const x = live.current, sl0 = x?.slots[k]; if (!x || !sl0?.img || sl0.busy) return;
    upd(k, (sl) => ({ ...sl, busy: true, since: Date.now(), error: undefined }));
    try {
      const ratio = await loadImg(sl0.img).then((i) => i.width / i.height);
      const img = await render({ image: sl0.img, mode: k === "3d-furn" ? "photo-furn" : "photo-empty", ratio, styleId: x.styleId });
      spend(COST_IMG);
      upd(k, (sl) => ({ ...sl, busy: false, img, history: pushHistory(sl) }));
    } catch (e) { upd(k, (sl) => ({ ...sl, busy: false, error: (e as Error).message })); }
  }

  const updShot = (kind: Kind, i: number, fn: (sh: Shot) => Shot) =>
    patch((x) => { const list = [...(x.angles?.[kind] ?? freshShots())]; list[i] = fn(list[i]); return { ...x, angles: { ...x.angles, [kind]: list } }; });

  /** a correction of one showcase view: the photo is changed, then the room sizes are laid over it again */
  async function fixShot(kind: Kind, i: number, text: string) {
    const x = live.current, sh = x?.angles?.[kind]?.[i]; if (!x || !sh?.img || sh.busy) return false;
    updShot(kind, i, (o) => ({ ...o, busy: true, since: Date.now(), error: undefined }));
    try {
      const ratio = await loadImg(sh.img).then((im) => im.width / im.height);
      const img = await render({ image: sh.img, mode: "fix", fix: text, ratio });
      spend(COST_IMG);
      const labeled = sh.labels?.length ? await bakeLabels(img, sh.labels) : img;
      updShot(kind, i, (p) => ({ deg: p.deg, img, labeled, labels: sh.labels, prev: sh.img }));
      return true;
    } catch (e) { updShot(kind, i, (p) => ({ ...p, busy: false, error: (e as Error).message })); return false; }
  }
  /** back to the photo before the last correction */
  const undoShot = (kind: Kind, i: number) => {
    const sh = live.current?.angles?.[kind]?.[i]; if (!sh?.prev) return;
    const prev = sh.prev;
    (sh.labels?.length ? bakeLabels(prev, sh.labels) : Promise.resolve(prev)).then((labeled) => updShot(kind, i, (p) => ({ deg: p.deg, img: prev, labeled, labels: p.labels })));
  };

  /**
   * The 4 corner views (or one of them again): the 2D turned to each corner says where everything stands, the finished
   * 3D says how it looks, so the flat is the same in every picture. View 1 is shot first and sets the look; the others
   * get it as a reference to match object for object.
   */
  async function renderAngles(kind: Kind, only?: number) {
    let x = live.current; if (!x || !x.slots[`2d-${kind}`]?.img) return;
    const list = x.angles?.[kind] ?? freshShots();
    if (!x.angles?.[kind]) patch((y) => ({ ...y, angles: { ...y.angles, [kind]: list } }));
    const todo = list.map((_, i) => i).filter((i) => (only === undefined || i === only) && !list[i].busy);
    todo.forEach((i) => updShot(kind, i, (o) => ({ ...o, busy: true, since: Date.now(), error: undefined })));
    const k3 = `3d-${kind}` as "3d-furn" | "3d-empty";
    if (!x.slots[k3]?.img) { await render3d(k3); x = live.current!; }
    const look = x.slots[k3]?.img, src = x.slots[`2d-${kind}`]!.img!;
    if (!look) { todo.forEach((i) => updShot(kind, i, (p) => ({ ...p, busy: false, error: x!.slots[k3]?.error ?? "The 3D could not be made, so the views have nothing to start from." }))); return; }
    const rooms = x.slots["2d-furn"]?.rooms ?? x.slots[`2d-${kind}`]?.rooms ?? [];
    const top = await small(look), plan = await planRef(x);
    const shoot = async (i: number, match?: string) => {
      try {
        const o = await angleShot(src, list[i].deg, rooms);
        const img = await render({ image: o.data, refs: match ? [top, plan, await small(match)] : [top, plan], mode: `angle-${kind}`, fix: layoutText(o.labels), ratio: o.ratio, styleId: x!.styleId, style: x!.style });
        spend(COST_IMG);
        const labeled = o.labels.length ? await bakeLabels(img, o.labels) : img;
        updShot(kind, i, (p) => ({ deg: p.deg, img, labeled, labels: o.labels }));
        return img;
      } catch (e) { updShot(kind, i, (p) => ({ ...p, busy: false, error: (e as Error).message })); return undefined; }
    };
    // one view again: it matches a finished view of the set
    if (only !== undefined) { await shoot(only, list.find((sh, j) => j !== only && sh.img)?.img); return; }
    const first = await shoot(todo[0]);
    await Promise.all(todo.slice(1).map((i) => shoot(i, first)));
  }

  const updStop = (kind: Kind, i: number, fn: (st: WalkStop) => WalkStop) =>
    patch((x) => { const list = [...(x.walk?.[kind] ?? [])]; if (!list[i]) return x; list[i] = fn(list[i]); return { ...x, walk: { ...x.walk, [kind]: list } }; });

  /**
   * The live walk-through. The ROUTE and the LAYOUT come from the floor plan: the rooms of the 2D are put in walking
   * order (terrace, living and kitchen, bathroom, toilet, rooms), and Gemini plans on the 2D seen from above (plus
   * the architect's plan) where the visitor stands and looks and what is left, ahead and right. The LOOK comes from
   * the Gemini 3D: every photo gets the 3D zoomed in on its room. The first room inside sets the look for the rest.
   * After each photo, the door to the next room is found in it, so the viewer's camera can walk through it.
   * `only` makes one room again (matched to a finished room of the walk).
   */
  async function renderWalk(kind: Kind, only?: number) {
    let x = live.current; if (!x || walkPrep) return;
    setWalkErr(null);
    const k3 = `3d-${kind}` as "3d-furn" | "3d-empty", k2 = `2d-${kind}` as "2d-furn" | "2d-empty";
    const fail = (text: string) => { setWalkPrep(null); setWalkErr({ kind, text }); };
    const since = Date.now();
    if (only === undefined) {
      if (!x.slots[k2]?.img) return fail("The walk-through is made from the 2D plan and the 3D. Waiting for the 2D …");
      patch((y) => ({ ...y, walk: { ...y.walk, [kind]: [] } }));
      if (!x.slots[k3]?.img) { setWalkPrep({ kind, text: "Making the 3D model first …", since }); await render3d(k3); x = live.current!; }
      if (!x.slots[k3]?.img) return fail(x.slots[k3]?.error ?? "The 3D could not be made, so the walk-through has nothing to start from.");
      let rooms = x.slots["2d-furn"]?.rooms;
      if (!rooms?.length) { setWalkPrep({ kind, text: "Finding the rooms on the plan …", since }); rooms = (await findRooms("2d-furn")) ?? []; x = live.current!; }
      if (!rooms.length) return fail("No rooms were found on the 2D plan, so there is no route. Open 2D and use “Find rooms”, then try again.");
      const order = walkOrder(rooms);
      if (!order.length) return fail("None of the rooms on the plan can be walked through (only hall or storage was found).");
      // camera points live on the 2D plan (0–1); the fallback stands on the side of the room before
      const centres = order.map((ri): Pt => [(rooms![ri].box[0] + rooms![ri].box[2]) / 2, (rooms![ri].box[1] + rooms![ri].box[3]) / 2]);
      const boxes = order.map((ri): [Pt, Pt] => [[rooms![ri].box[0] + 0.01, rooms![ri].box[1] + 0.01], [rooms![ri].box[2] - 0.01, rooms![ri].box[3] - 0.01]]);
      const stops: WalkStop[] = order.map((ri, k) => ({ id: `${ri}-${k}-${since}`, name: rooms![ri].name, area: rooms![ri].area, room: ri, ...fallbackCamera(centres, k, boxes[k]), busy: true, since }));
      patch((y) => ({ ...y, walk: { ...y.walk, [kind]: stops } }));
      setSel(0);
      setWalkPrep({ kind, text: "Planning the walk on the floor plan …", since });
      try {
        const plan = await post<{ stops: WalkPlanStop[] }>("/api/plan-walk", { mode: "plan", image: await numberedShot(x.slots["2d-furn"]?.img ?? x.slots[k2]!.img!, centres), plan: await planRef(x), stops: stops.map((st) => ({ name: st.name, area: st.area })) });
        spend(COST_ROOMS);
        plan.stops.forEach((ps) => { if (ps.n >= 1 && ps.n <= stops.length) updStop(kind, ps.n - 1, (st) => ({ ...st, from: ps.stand, to: ps.look, left: ps.left, ahead: ps.ahead, right: ps.right, near: ps.near, door: ps.door })); });
      } catch { /* the fallback camera stays; the photo then relies on the plan picture alone */ }
      setWalkPrep(null);
    }
    x = live.current!;
    const list = x.walk?.[kind] ?? [];
    const look = x.slots[k3]?.img, flat = x.slots["2d-furn"]?.img ?? x.slots[k2]?.img, rooms = x.slots["2d-furn"]?.rooms ?? [];
    if (!look || !flat || !list.length) return;
    const p2 = await loadImg(flat);
    // where the room lies in the 3D picture: its 2D corners seen at the 3D's camera
    const box3d = (b: Box01): Box01 => { const pts = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map((q) => on3d(p2.width, p2.height, q as Pt)); return [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))]; };
    const shoot = async (i: number, match?: string) => {
      const st = live.current?.walk?.[kind]?.[i]; if (!st) return undefined;
      const room = rooms[st.room];
      updStop(kind, i, (o) => ({ ...o, busy: true, since: Date.now(), error: undefined }));
      try {
        const all = live.current!.walk![kind]!, total = all.length;
        const area = parseFloat(String(st.area ?? "").replace(",", "."));
        const b2: Box01 = room ? room.box : [0, 0, 1, 1];
        const [main, cam] = await Promise.all([roomCrop(look, grow(box3d(b2), 0.28, 0.32)), roomCrop(flat, grow(b2, 0.35, 0.3), { from: st.from, to: st.to })]);
        const img = await render({
          image: main, refs: match ? [cam, await small(match)] : [cam], mode: `walk-${kind}`, ratio: 3 / 2, styleId: x!.styleId, style: x!.style,
          walk: { name: st.name, area: st.area, step: i + 1, total, left: st.left, ahead: st.ahead, right: st.right, near: st.near, outdoor: rankOf(st) === 0, small: area > 0 && area < 4, prev: i > 0 ? all[i - 1]?.name : null },
        });
        spend(COST_IMG);
        updStop(kind, i, (o) => ({ ...o, busy: false, img, prev: undefined, error: undefined, exit: undefined }));
        findExit(kind, i);
        return img;
      } catch (e) { updStop(kind, i, (o) => ({ ...o, busy: false, error: (e as Error).message })); return undefined; }
    };
    const anchor = Math.max(0, list.findIndex((st) => (rankOf(st) ?? 5) >= 1));
    if (only !== undefined) { await shoot(only, list.find((st, j) => j !== only && st.img && !st.busy)?.img); return; }
    const first = await shoot(anchor);
    const rest = list.map((_, i) => i).filter((i) => i !== anchor);
    for (let j = 0; j < rest.length; j += 2) await Promise.all(rest.slice(j, j + 2).map((i) => shoot(i, first)));
  }
  /** where, in a finished room photo, the door to the next room is: the viewer's camera walks into it */
  async function findExit(kind: Kind, i: number) {
    const list = live.current?.walk?.[kind], st = list?.[i], next = list?.[i + 1];
    if (!st?.img || !next) return;
    try {
      const r = await post<{ exit: Pt | null }>("/api/plan-walk", { mode: "exit", image: await small(st.img), next: next.name, door: st.door });
      spend(COST_ROOMS);
      if (r.exit) updStop(kind, i, (o) => (o.img === st.img ? { ...o, exit: r.exit! } : o));
    } catch { /* the camera then walks to the middle of the photo */ }
  }
  /** a correction of one room of the walk; Undo brings the photo before it back */
  async function fixStop(kind: Kind, i: number, text: string) {
    const st = live.current?.walk?.[kind]?.[i]; if (!st?.img || st.busy) return false;
    updStop(kind, i, (o) => ({ ...o, busy: true, since: Date.now(), error: undefined }));
    try {
      const img = await render({ image: st.img, mode: "fix", fix: `${text} Keep the eye-level camera (1.70 m), the same view, room, furniture and light.`, ratio: 3 / 2 });
      spend(COST_IMG);
      updStop(kind, i, (o) => ({ ...o, busy: false, img, prev: st.img, exit: undefined }));
      findExit(kind, i);
      return true;
    } catch (e) { updStop(kind, i, (o) => ({ ...o, busy: false, error: (e as Error).message })); return false; }
  }
  const undoStop = (kind: Kind, i: number) => { updStop(kind, i, (o) => (o.prev ? { ...o, img: o.prev, prev: undefined, error: undefined, exit: undefined } : o)); findExit(kind, i); };

  /** shots made before the rooms were known get the sizes now, no new render needed (the geometry is ours) */
  async function labelShots() {
    const x = live.current, src = x?.slots["2d-furn"]?.img, rooms = x?.slots["2d-furn"]?.rooms; if (!x || !src || !rooms?.length) return;
    const img = await loadImg(src);
    for (const k3 of ["3d-furn", "3d-empty"] as const) {
      const sl = x.slots[k3];
      if (sl?.img && !sl.busy && !sl.labels?.length) upd(k3, (p) => ({ ...p, labels: angleLabels(img.width, img.height, 0, rooms, FRONT) }));
    }
    for (const kd of ["furn", "empty"] as Kind[]) {
      (x.angles?.[kd] ?? []).forEach(async (sh, i) => {
        if (!sh.img || sh.busy || sh.labels?.length) return;
        const labels = angleLabels(img.width, img.height, sh.deg, rooms);
        const labeled = await bakeLabels(sh.img, labels);
        updShot(kd, i, (p) => (p.img === sh.img ? { ...p, labels, labeled } : p));
      });
    }
  }
  const roomsCount = s?.slots["2d-furn"]?.rooms?.length ?? 0;
  const unlabeled = !!s && ((["furn", "empty"] as Kind[]).some((k) => s.angles?.[k]?.some((sh) => sh.img && !sh.busy && !sh.labels?.length))
    || (["3d-furn", "3d-empty"] as const).some((k) => s.slots[k]?.img && !s.slots[k]?.busy && !s.slots[k]?.labels?.length));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (roomsCount && unlabeled) labelShots(); }, [roomsCount, unlabeled]);

  /** a correction of one picture; on a 2D the rooms stay (same geometry) and the matching 3D needs an update */
  async function fix(k: Key, text: string, room?: PlanRoom) {
    const x = live.current, sl0 = x?.slots[k]; if (!x || !sl0?.img || sl0.busy) return false;
    upd(k, (sl) => ({ ...sl, busy: true, since: Date.now(), error: undefined }));
    try {
      const raw = await render({ image: sl0.img, mode: "fix", fix: text, ratio: x.ratio });
      const img = room ? await pasteRoom(sl0.img, raw, room) : raw;
      spend(COST_IMG);
      upd(k, (sl) => ({ ...sl, busy: false, img, history: pushHistory(sl) }));
      if (k === "2d-furn" || k === "2d-empty") markStale3d(k);
      return true;
    } catch (e) { upd(k, (sl) => ({ ...sl, busy: false, error: (e as Error).message })); return false; }
  }
  const undo = (k: Key) => {
    upd(k, (sl) => { const h = [...(sl.history ?? [])]; const img = h.pop(); return img ? { ...sl, img, history: h, error: undefined } : sl; });
    if (k === "2d-furn" || k === "2d-empty") markStale3d(k);
  };

  function startRenders() {
    patch((x) => ({ ...x, cropDone: true, slots: {}, angles: {} }));
    // after a CAD upload the result opens on the clean plan, which is already there
    setView(live.current?.vector ? "plan" : live.current?.view3d === "angles" ? "ang" : "2d"); setFurn(true); setSel(0);
    render2d("2d-furn"); render2d("2d-empty");
  }

  const cur: Key = `${view}-${furn ? "furn" : "empty"}` as Key;
  const slot = s?.slots[cur];
  const shown = useBaked(slot?.img, view === "3d" && sizes ? slot?.labels : undefined);
  // the viewer takes the proportions of the picture it shows (the angled 3D is wider than the 2D)
  const [shape, setShape] = useState<{ src: string; ratio: number } | null>(null);
  useEffect(() => { if (slot?.img && slot.img !== shape?.src) { const src = slot.img; loadImg(src).then((i) => setShape({ src, ratio: i.width / i.height })).catch(() => {}); } }, [slot?.img, shape?.src]);
  const boxRatio = (shape && shape.src === slot?.img ? shape.ratio : 0) || (view === "3d" ? 1.5 : s?.ratio || 4 / 3);

  // the 4 angles are made the first time they are opened, once the 2D and its rooms (for the sizes) are there
  const kind: Kind = furn ? "furn" : "empty";
  useEffect(() => {
    if (view !== "ang" || loading || !s?.cropDone || s.angles?.[kind]) return;
    const base = s.slots[`2d-${kind}`], furnSlot = s.slots["2d-furn"];
    if (!base?.img || base.busy || furnSlot?.busy || furnSlot?.roomsBusy) return;
    if (furnSlot?.img && !furnSlot.rooms && !furnSlot.roomsError) return;
    renderAngles(kind);
  });

  // 3D is made the first time it is opened, from the matching 2D
  useEffect(() => {
    if (view !== "3d" || loading || !s?.cropDone) return;
    const k = cur as "3d-furn" | "3d-empty", sl = s.slots[k];
    if (s.slots[SOURCE[k]]?.img && !sl?.img && !sl?.busy && !sl?.error) render3d(k);
  });

  const step = !s ? 1 : s.cropDone === false ? 2 : 3;
  const walkRooms = s?.slots["2d-furn"]?.rooms ?? [];
  const walkMap: Pt[] = (s?.walk?.[kind] ?? []).map((st) => { const b = walkRooms[st.room]?.box; return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0.5, 0.5]; });

  return (
    <HomeShell>
      <PageHead
        eyebrow="Floor plans · AI render"
        title="Plan in, brochure renders out"
        text="Upload the architect’s plan, cut it out if needed, and get a coloured 2D plan, furnished and empty. Open 3D for a dollhouse view of the same apartment; from there, the 360° Showcase turns around it and the live walk-through takes you room by room at eye height. Click a room on the 2D to change only that room."
      />
      {available === false ? <div className="panel p-4 mb-6 text-[14px]">No image model is connected. Add <code>GEMINI_API_KEY</code> to <code>.env.local</code> and restart the server.</div> : null}

      {ready ? <Steps step={step} spent={s?.spent ?? 0} /> : null}

      {!ready ? <div className="p-10 text-muted">Loading …</div> : !s ? (
        <Drop onFile={onFile} busy={loading} />
      ) : step === 2 ? (
        <section className="panel p-4 grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="eyebrow">Crop (optional) · style · view</div>
              <p className="text-[14px] text-muted mt-1 max-w-[52em]">Cut out the floor plan if the sheet has a title block, legend or area table. Drag a frame on the sheet; drag inside it to move it, drag a corner to resize it. Then pick the interior style and how the apartment is shown.</p>
            </div>
            <div className="flex gap-2 flex-wrap items-center">
              {loading ? <span className="text-[13px] text-muted">{loading}</span> : null}
              <UploadNew onFile={onFile} small disabled={!!loading} />
              <button className="btn" disabled={available === false || !!loading} onClick={() => { patch((x) => ({ ...x, crop: null })); startRenders(); }}>Skip – use whole sheet</button>
              <button className="btn btn-primary" disabled={!s.crop || available === false || !!loading} onClick={startRenders}>Use this part</button>
              <span className="text-[12px] text-muted">2D furnished + empty{s.view3d === "angles" ? ` + ${SHOWCASE}` : ""} · {usd((s.view3d === "angles" ? 6 : 2) * COST_IMG)}</span>
            </div>
          </div>
          {s.vector ? (
            <div className="grid gap-2 min-w-0">
              <div className="eyebrow">Clean plan <span className="normal-case tracking-normal">· from the CAD vectors, free</span></div>
              <CleanPlan plan={s.vector} page={s.page} name={s.name} />
            </div>
          ) : cleanNote(s) ? <p className="cp-note"><span className="eyebrow mr-2">Clean plan</span>{cleanNote(s)}</p> : null}
          <LookPicker styleId={s.styleId ?? DEFAULT_STYLE} view3d={s.view3d ?? "above"}
            onStyle={(id) => patch((x) => ({ ...x, styleId: id }))} onView={(v) => patch((x) => ({ ...x, view3d: v }))} />
          <div className="mx-auto w-full" style={{ maxWidth: `min(100%, calc(70vh * ${s.ratio || 4 / 3}))` }}>
            <Cropper page={s.page} crop={s.crop} onCrop={(c) => patch((x) => ({ ...x, crop: c }))} big />
          </div>
        </section>
      ) : (
        // while another plan is read in, this plan's actions wait: nothing new starts for a plan about to be replaced
        <fieldset disabled={!!loading} className="grid gap-4 min-w-0 m-0 p-0 border-0">
          <div className="panel p-3 flex flex-wrap gap-x-6 gap-y-3 items-start">
            <div className="w-[132px] shrink-0"><BeforeThumb page={s.page} crop={s.crop} name={s.name} /></div>
            <div className="grid gap-2 content-start min-w-[200px]">
              <div>
                <div className="eyebrow">Plan</div>
                <div className="text-[14px] font-medium mt-0.5 truncate max-w-[260px]">{s.name}</div>
              </div>
              <div className="flex items-center gap-2 text-[13px]"><Swatch id={s.styleId} /><span><b>{styleById(s.styleId).name}</b> <span className="text-muted">· {s.view3d === "angles" ? SHOWCASE : "3D"}</span></span></div>
              <div className="flex gap-2 flex-wrap">
                <button className="btn btn-sm" disabled={anyBusy} onClick={() => patch((x) => ({ ...x, cropDone: false }))}>Change cut-out or style</button>
              </div>
              {cleanNote(s) ? <p className="cp-note max-w-[260px]">{cleanNote(s)}</p> : null}
            </div>
            <div className="flex-1 min-w-[300px] grid gap-1 content-start">
              <div className="eyebrow">Pictures</div>
              <div className="grid gap-x-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))" }}>
                {KEYS.map((k) => (
                  <Progress key={k} k={k} slot={s.slots[k]} now={now} active={k === cur} name={s.name}
                    canMake={k.startsWith("3d") && !!s.slots[SOURCE[k as "3d-furn"]]?.img}
                    onOpen={() => { setView(k.slice(0, 2) as "2d" | "3d"); setFurn(k.endsWith("furn")); }} />
                ))}
                {(["furn", "empty"] as Kind[]).map((k) => {
                  const list = s.walk?.[k], done = list?.filter((x) => x.img && !x.busy).length ?? 0, busy = list?.find((x) => x.busy), prep = walkPrep?.kind === k;
                  if (!list?.length && !prep && k === "empty") return null;
                  return (
                    <div key={`walk-${k}`} className="flex items-center justify-between gap-2 text-[13px] px-2 py-1.5 rounded-lg" style={{ background: view === "walk" && kind === k ? "var(--sunken)" : undefined }}>
                      <button className="text-left flex-1 min-w-0 truncate hover:underline" onClick={() => { setView("walk"); setFurn(k === "furn"); setSel(0); }}>{WALK} {k === "furn" ? "furnished" : "empty"}</button>
                      {prep ? <Bar since={walkPrep!.since} now={now} /> : busy ? <Bar since={busy.since} now={now} /> : <span className="text-muted text-[12px]">{list?.length ? `${done}/${list.length} rooms` : "from the 3D"}</span>}
                    </div>
                  );
                })}
                {(["furn", "empty"] as Kind[]).map((k) => {
                  const list = s.angles?.[k], done = list?.filter((x) => x.img && !x.busy).length ?? 0, busy = list?.find((x) => x.busy);
                  const active = view === "ang" && kind === k;
                  return (
                    <div key={k} className="flex items-center justify-between gap-2 text-[13px] px-2 py-1.5 rounded-lg" style={{ background: active ? "var(--sunken)" : undefined }}>
                      <button className="text-left flex-1 min-w-0 truncate hover:underline" onClick={() => { setView("ang"); setFurn(k === "furn"); setSel(0); }}>{SHOWCASE} {k === "furn" ? "furnished" : "empty"}</button>
                      {busy ? <Bar since={busy.since} now={now} /> : <span className="text-muted text-[12px]">{list ? `${done}/4 ready` : s.slots[`2d-${k}`]?.img ? `on open · ${usd(4 * COST_IMG)}` : "after 2D"}</span>}
                    </div>
                  );
                })}
              </div>
              {line ? <p className="text-[13px] text-err">{line}</p> : null}
              {loading ? <p className="text-[13px] text-muted">{loading}</p> : null}
            </div>
            <UploadNew onFile={onFile} disabled={anyBusy || !!loading} />
          </div>

          <section className="panel p-0 overflow-hidden min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3 p-3 border-b border-line">
              <div className="flex gap-2 flex-wrap items-center">
                <Seg value={view === "plan" || view === "2d" ? view : "3d"} set={(v) => { setView(v); setSel(0); }}
                  opts={s.vector ? [["plan", "Plan"], ["2d", "2D"], ["3d", "3D"]] : [["2d", "2D"], ["3d", "3D"]]} />
                {view === "ang" || view === "walk" ? (
                  <button className="btn btn-sm" onClick={() => setView("3d")} aria-label="Back to the 3D model">← 3D <span className="text-muted font-normal">· {view === "ang" ? SHOWCASE : WALK}</span></button>
                ) : null}
                {view === "plan" ? null : <Seg value={furn ? "f" : "e"} set={(v) => setFurn(v === "f")} opts={[["f", "Furnished"], ["e", "Empty"]]} />}
                {(view === "ang" && s.angles?.[kind]?.some((x) => x.labeled)) || (view === "3d" && slot?.labels?.length) ? <label className="flex items-center gap-1.5 text-[12px] text-muted cursor-pointer"><input type="checkbox" checked={sizes} onChange={(e) => setSizes(e.target.checked)} />Room sizes</label> : null}
                {view === "2d" && !s.slots[`3d-${furn ? "furn" : "empty"}`]?.img ? <span className="text-[12px] text-muted">3D is made when you open it · {usd(COST_IMG)}</span> : null}
              </div>
              <div className="flex gap-2">
                {slot?.history?.length ? <button className="btn btn-sm" onClick={() => undo(cur)} disabled={slot.busy}>Undo</button> : null}
                {slot?.img && shown ? <a className="btn btn-sm" href={shown} download={`${s.name} – ${LABEL[cur]}.png`}>Download</a> : null}
              </div>
            </div>

            {view === "plan" && s.vector ? (
              <div className="p-3"><CleanPlan plan={s.vector} page={s.page} name={s.name} /></div>
            ) : view === "walk" ? (
              <WalkView stops={s.walk?.[kind]} sel={sel} setSel={setSel} plan={s.slots[`2d-${kind}`]?.img ?? s.slots["2d-furn"]?.img} mapPts={walkMap} now={now} name={`${s.name} – ${furn ? "furnished" : "empty"}`}
                prep={walkPrep?.kind === kind ? { text: walkPrep.text, since: walkPrep.since } : null} error={walkErr?.kind === kind ? walkErr.text : null}
                onStart={() => renderWalk(kind)} onAgain={(i) => renderWalk(kind, i)} onFix={(i, text) => fixStop(kind, i, text)} onUndo={(i) => undoStop(kind, i)}
                costOne={usd(COST_IMG)} costAll={usd((s.walk?.[kind]?.length || 5) * COST_IMG + COST_ROOMS)} />
            ) : view === "ang" ? (
              <AngleView shots={s.angles?.[kind]} sel={sel} setSel={setSel} sizes={sizes} now={now} name={`${s.name} – ${furn ? "furnished" : "empty"}`}
                waiting={s.slots[`2d-${kind}`]?.img ? "Finding the rooms on the 2D, then the 4 angles start …" : "The angles are made from the 2D plan. Waiting for the 2D …"}
                onAgain={(i) => renderAngles(kind, i)}
                onFix={(i, text) => fixShot(kind, i, text)} onUndo={(i) => undoShot(kind, i)}
                sizesNote={unlabeled && !roomsCount ? (s.slots["2d-furn"]?.roomsBusy ? <span className="text-muted">Finding the rooms for the sizes …</span>
                  : <span className="text-muted">{s.slots["2d-furn"]?.roomsError ? `Room sizes missing: ${s.slots["2d-furn"]?.roomsError}` : "Room sizes missing."} <button className="btn btn-sm ml-2" onClick={() => findRooms("2d-furn")}>Add room sizes · {usd(COST_ROOMS)}</button></span>) : null} />
            ) : (<>
            <div className="relative">
            <div className="relative bg-[var(--sunken)]" style={{ aspectRatio: String(boxRatio), maxHeight: "72vh", width: "100%" }}>
              {slot?.img ? (
                <RoomViewer key={cur} src={shown ?? slot.img} alt={LABEL[cur]} rooms={view === "2d" && !slot.busy ? slot.rooms ?? [] : []}
                  panel={(room, close) => (
                    <RoomPanel room={room} empty={!furn} busy={!!slot.busy} onCancel={close}
                      onApply={async (e) => { if (await fix(cur, instruction(room, e, !furn), room)) close(); }} />
                  )} />
              ) : (
                <div className="absolute inset-0 grid place-items-center text-center p-8 text-muted text-[14px]">
                  {slot?.busy ? null : slot?.error ? <ErrorRetry text={slot.error} onRetry={() => (view === "2d" ? render2d(cur as "2d-furn") : render3d(cur as "3d-furn"))} /> : view === "3d" ? "The 3D is made from the 2D plan. Waiting for the 2D …" : "No picture yet."}
                </div>
              )}
              {slot?.busy ? (
                <div className="absolute inset-0 grid place-items-center bg-[color-mix(in_srgb,var(--surface)_70%,transparent)]">
                  <div className="grid gap-2 justify-items-center">
                    <div className="text-[14px] font-medium">Gemini is drawing the {LABEL[cur]} …</div>
                    <Bar since={slot.since} now={now} wide />
                  </div>
                </div>
              ) : null}
            </div>
            {view === "3d" && slot?.img && !slot.busy ? (
              <div className="go3d">
                <button type="button" onClick={() => { setView("ang"); setSel(0); }}>{SHOWCASE} <small>{s.angles?.[kind]?.some((x) => x.img) ? "4 views" : usd(4 * COST_IMG)}</small></button>
                <button type="button" className="live" onClick={() => { setView("walk"); setSel(0); if (!s.walk?.[kind]?.length && !walkPrep) renderWalk(kind); }}>{WALK} <small>{s.walk?.[kind]?.some((x) => x.img) ? `${s.walk[kind]!.filter((x) => x.img).length} rooms` : "eye level · 1.70 m"}</small></button>
              </div>
            ) : null}
            </div>

            <div className="px-4 py-3 grid gap-2 text-[13px]">
              {slot?.error && slot.img ? <p className="text-err">{slot.error}</p> : null}
              {view === "2d" && slot?.img && !slot.busy ? (
                slot.roomsBusy ? <span className="text-muted">Finding the rooms …</span>
                  : slot.roomsError ? <span className="text-err">Rooms not found: {slot.roomsError} <button className="btn btn-sm ml-2" onClick={() => findRooms(cur as "2d-furn")}>Try again · {usd(COST_ROOMS)}</button></span>
                    : slot.rooms ? <span className="text-muted">{slot.rooms.length ? `${slot.rooms.length} rooms found. Hover a room and click it to change only that room.` : "No rooms were found on this picture."} <button className="underline ml-1" onClick={() => findRooms(cur as "2d-furn")}>Find again ({usd(COST_ROOMS)})</button></span>
                      : <button className="btn btn-sm justify-self-start" onClick={() => findRooms(cur as "2d-furn")}>Find rooms · {usd(COST_ROOMS)}</button>
              ) : null}
              {view === "3d" && slot?.img && !slot.stale && !slot.busy ? (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-muted">Not happy with this 3D?</span>
                  <button className="btn btn-sm" onClick={() => render3d(cur as "3d-furn")}>Make 3D again · {usd(COST_IMG)}</button>
                  <button className="btn btn-sm btn-primary" onClick={() => photoreal(cur as "3d-furn")}>Make it a photo · {usd(COST_IMG)}</button>
                </div>
              ) : null}
              {view === "3d" && slot?.stale && !slot.busy ? (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-muted">Needs update: the 2D plan was changed after this 3D was made.</span>
                  <button className="btn btn-sm btn-primary" onClick={() => render3d(cur as "3d-furn")}>Rebuild 3D · {usd(COST_IMG)}</button>
                </div>
              ) : null}
            </div>
            </>)}
          </section>
        </fieldset>
      )}
    </HomeShell>
  );
}

/* ------------------------------------------------------------------ small parts ------------------------------------------------------------------ */

function Steps({ step, spent }: { step: number; spent: number }) {
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap mb-4 text-[13px]">
      <ol className="flex gap-2 flex-wrap">
        {["Upload", "Crop & style", "Result"].map((t, i) => (
          <li key={t} className="px-3 py-1 rounded-full border border-line" style={{ background: step === i + 1 ? "var(--ink)" : "var(--surface)", color: step === i + 1 ? "#fff" : step > i + 1 ? "var(--ink)" : "var(--muted)" }}>{i + 1} · {t}</li>
        ))}
      </ol>
      <span className="text-muted">Spent on this plan: <b className="tabular-nums">{usd(spent)}</b></span>
    </div>
  );
}

/** a progress bar from elapsed time: renders take ~30–60 s, so it eases toward 95 % and never claims to be done */
function Bar({ since, now, wide }: { since?: number; now: number; wide?: boolean }) {
  const t = since ? Math.max(0, now - since) / 1000 : 0;
  const p = 95 * (1 - Math.exp(-t / 22));
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 rounded-full bg-[var(--line)] overflow-hidden" style={{ width: wide ? 220 : 90 }}>
        <div className="h-full bg-[var(--accent)] transition-[width] duration-500" style={{ width: `${p}%` }} />
      </div>
      <span className="text-[12px] text-muted tabular-nums">{Math.round(t)} s</span>
    </div>
  );
}

function Progress({ k, slot, now, active, name, canMake, onOpen }: { k: Key; slot?: Slot; now: number; active: boolean; name: string; canMake: boolean; onOpen: () => void }) {
  const state = slot?.busy ? null : slot?.error && !slot.img ? <span className="text-err">failed</span> : slot?.stale ? "needs update" : slot?.img ? "ready" : k.startsWith("3d") ? (canMake ? `on open · ${usd(COST_IMG)}` : "after 2D") : "—";
  return (
    <div className="flex items-center justify-between gap-2 text-[13px] px-2 py-1.5 rounded-lg" style={{ background: active ? "var(--sunken)" : undefined }}>
      <button className="text-left flex-1 min-w-0 truncate hover:underline" onClick={onOpen}>{LABEL[k]}</button>
      {slot?.busy ? <Bar since={slot.since} now={now} /> : <span className="text-muted text-[12px]">{state}</span>}
      {slot?.img && !slot.busy ? <a className="text-[12px] underline" href={slot.img} download={`${name} – ${LABEL[k]}.png`} aria-label={`Download ${LABEL[k]}`}>↓</a> : null}
    </div>
  );
}

function Swatch({ id }: { id?: string }) {
  const sw = styleById(id).swatch;
  return <span className="inline-flex shrink-0 rounded-full overflow-hidden border border-line" style={{ width: 30, height: 14 }}>{sw.map((c) => <span key={c} style={{ background: c, flex: 1 }} />)}</span>;
}

/** step 2: the interior style the flat is furnished in, and how the 3D is shown */
function LookPicker({ styleId, view3d, onStyle, onView }: { styleId: string; view3d: View3d; onStyle: (id: string) => void; onView: (v: View3d) => void }) {
  const card = (on: boolean) => `text-left rounded-xl border p-2.5 grid gap-1.5 transition ${on ? "border-[var(--ink)] bg-[var(--sunken)] shadow-sm" : "border-line bg-surface hover:bg-[var(--sunken)]"}`;
  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <div className="eyebrow">Interior style</div>
        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}>
          {PLAN_STYLES.map((st) => (
            <button key={st.id} type="button" aria-pressed={st.id === styleId} className={card(st.id === styleId)} onClick={() => onStyle(st.id)}>
              <span className="flex h-6 rounded-md overflow-hidden">{st.swatch.map((c) => <span key={c} style={{ background: c, flex: 1 }} />)}</span>
              <span className="text-[13px] font-semibold">{st.name}</span>
              <span className="text-[12px] text-muted leading-snug">{st.line}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-2">
        <div className="eyebrow">View</div>
        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
          <button type="button" aria-pressed={view3d === "above"} className={card(view3d === "above")} onClick={() => onView("above")}>
            <span className="text-[13px] font-semibold">3D <span className="text-muted font-normal">· default</span></span>
            <span className="text-[12px] text-muted leading-snug">A flat 2D plan and a photoreal 3D dollhouse seen from the front, with room names and sizes, ready for the brochure.</span>
          </button>
          <button type="button" aria-pressed={view3d === "angles"} className={card(view3d === "angles")} onClick={() => onView("angles")}>
            <span className="text-[13px] font-semibold">{SHOWCASE} <span className="text-muted font-normal">· +{usd(4 * COST_IMG)}</span></span>
            <span className="text-[12px] text-muted leading-snug">Walk around the lived-in flat: photoreal views from all 4 corners, turn with the arrows, every room’s name and size on it.</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The studio floor colour where the picture meets the empty part of the box: its left and right edges when the box is
 * wider than the picture, its top and bottom edges otherwise. The box takes that colour, so no bars show.
 */
async function edgeColour(src: string, boxRatio: number) {
  const img = await loadImg(src), n = 64, sides = img.width / img.height < boxRatio;
  const c = document.createElement("canvas"); c.width = n; c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  let r = 0, gg = 0, b = 0, k = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (sides ? x > 0 && x < n - 1 : y > 0 && y < n - 1) continue;
    const i = (y * n + x) * 4; r += d[i]; gg += d[i + 1]; b += d[i + 2]; k++;
  }
  return `rgb(${Math.round(r / k)}, ${Math.round(gg / k)}, ${Math.round(b / k)})`;
}

/** the showcase arrows and the turn between two corner views (only this view uses them, so they live here) */
const SHOWCASE_CSS = `
.sc-arrow { width: 44px; height: 44px; border-radius: 999px; display: grid; place-items: center; background: color-mix(in srgb, var(--surface) 88%, transparent); color: var(--ink); box-shadow: 0 6px 20px -6px rgb(0 0 0 / 0.35); backdrop-filter: blur(6px); transition: background 150ms; cursor: pointer; }
.sc-arrow:hover { background: var(--surface); }
@keyframes sc-in-right { from { opacity: 0; transform: translateX(9%) rotateY(-14deg) scale(0.94); } to { opacity: 1; transform: none; } }
@keyframes sc-in-left { from { opacity: 0; transform: translateX(-9%) rotateY(14deg) scale(0.94); } to { opacity: 1; transform: none; } }
@keyframes sc-out-left { to { opacity: 0; transform: translateX(-9%) rotateY(14deg) scale(0.94); } }
@keyframes sc-out-right { to { opacity: 0; transform: translateX(9%) rotateY(-14deg) scale(0.94); } }
.sc-in-right { animation: sc-in-right 600ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
.sc-in-left { animation: sc-in-left 600ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
.sc-out-left { animation: sc-out-left 600ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
.sc-out-right { animation: sc-out-right 600ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
@media (prefers-reduced-motion: reduce) { .sc-in-right, .sc-in-left, .sc-out-left, .sc-out-right { animation-duration: 1ms; } }
`;

/**
 * The 360° showcase: one view big (click to zoom, drag to move), arrows and ← → keys turn around the flat with a
 * short turn animation, Orbit plays all 4 like a turntable, and the four sit as thumbnails below.
 */
function AngleView({ shots, sel, setSel, sizes, now, name, waiting, onAgain, onFix, onUndo, sizesNote }: { shots?: Shot[]; sel: number; setSel: (i: number) => void; sizes: boolean; now: number; name: string; waiting: string; onAgain: (i?: number) => void; onFix: (i: number, text: string) => Promise<boolean>; onUndo: (i: number) => void; sizesNote?: React.ReactNode }) {
  const [change, setChange] = useState("");
  const list = shots ?? freshShots();
  const sh = list[sel] ?? list[0];
  const pic = (x: Shot) => (sizes ? x.labeled ?? x.img : x.img);
  const src = pic(sh);
  const [floor, setFloor] = useState<string>();
  useEffect(() => { if (src) edgeColour(src, 16 / 10).then(setFloor).catch(() => {}); }, [src]);

  // the turn: the old view slides out the way the camera moves, the new one comes in from the other side
  const [turn, setTurn] = useState<{ from?: string; dir: 1 | -1; n: number }>({ dir: 1, n: 0 });
  const go = (d: 1 | -1) => { setTurn((o) => ({ from: src, dir: d, n: o.n + 1 })); setSel((sel + d + list.length) % list.length); };
  useEffect(() => { if (!turn.from) return; const id = setTimeout(() => setTurn((o) => ({ ...o, from: undefined })), 650); return () => clearTimeout(id); }, [turn.n, turn.from]);

  const [orbit, setOrbit] = useState(false);
  const goRef = useRef(go);
  useEffect(() => { goRef.current = go; });
  useEffect(() => { if (!orbit) return; const id = setInterval(() => goRef.current(1), 2600); return () => clearInterval(id); }, [orbit]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowRight") { setOrbit(false); goRef.current(1); } else if (e.key === "ArrowLeft") { setOrbit(false); goRef.current(-1); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const ready = list.filter((x) => pic(x) && !x.busy);
  const downloadAll = () => list.forEach((x, i) => { const u = pic(x); if (!u) return; setTimeout(() => { const a = document.createElement("a"); a.href = u; a.download = `${name} – view ${i + 1}.jpg`; a.click(); }, i * 300); });
  const arrow = (d: 1 | -1) => (
    <button type="button" aria-label={d > 0 ? "Next view" : "Previous view"} onClick={() => { setOrbit(false); go(d); }}
      className="sc-arrow absolute top-1/2 -translate-y-1/2 z-10" style={{ [d > 0 ? "right" : "left"]: 14 }}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d={d > 0 ? "M9 5l7 7-7 7" : "M15 5l-7 7 7 7"} /></svg>
    </button>
  );

  return (
    <>
      <style>{SHOWCASE_CSS}</style>
      <div className="relative bg-[var(--sunken)] overflow-hidden" style={{ aspectRatio: "16 / 10", maxHeight: "78vh", width: "100%", perspective: 1400, background: floor, transition: "background 600ms" }}>
        {turn.from ? <img src={turn.from} alt="" aria-hidden className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${turn.dir > 0 ? "sc-out-left" : "sc-out-right"}`} /> : null}
        <div key={`${sel}-${turn.n}`} className={`absolute inset-0 ${turn.from ? (turn.dir > 0 ? "sc-in-right" : "sc-in-left") : ""}`}>
          {src ? <RoomViewer key={src.slice(-40)} src={src} alt={`View ${sel + 1}`} rooms={[]} panel={() => null} /> : (
            <div className="absolute inset-0 grid place-items-center text-center p-8 text-muted text-[14px]">
              {sh.busy ? null : sh.error ? <ErrorRetry text={sh.error} onRetry={() => onAgain(sel)} /> : shots ? "Waiting …" : waiting}
            </div>
          )}
        </div>
        {sh.busy ? (
          <div className="absolute inset-0 grid place-items-center bg-[color-mix(in_srgb,var(--surface)_70%,transparent)]">
            <div className="grid gap-2 justify-items-center">
              <div className="text-[14px] font-medium">Gemini is photographing view {sel + 1} of 4 …</div>
              <Bar since={sh.since} now={now} wide />
            </div>
          </div>
        ) : null}
        {arrow(-1)}{arrow(1)}
        <div className="absolute left-1/2 -translate-x-1/2 top-3 z-10 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/60 text-white text-[12px] pointer-events-none">
          {list.map((x, i) => <span key={x.deg} className="block rounded-full transition-all duration-300" style={{ width: i === sel ? 16 : 6, height: 6, background: i === sel ? "#fff" : "rgba(255,255,255,0.45)" }} />)}
          <span className="ml-1 tabular-nums">{sel + 1} / {list.length}</span>
        </div>
      </div>
      <div className="px-4 py-3 grid gap-3 text-[13px]">
        {sizesNote}
        {sh.img && !sh.busy ? (
          <form className="flex gap-2 items-center" onSubmit={async (e) => { e.preventDefault(); if (change.trim() && (await onFix(sel, change.trim()))) setChange(""); }}>
            <input className="input flex-1 min-w-0 h-8 px-3 rounded-lg border border-line bg-surface text-[13px]" value={change} onChange={(e) => setChange(e.target.value)}
              placeholder={`Change view ${sel + 1} only, e.g. “make the TV on the sideboard clearly visible, upright”`} />
            <button className="btn btn-sm btn-primary" disabled={!change.trim()}>Apply · {usd(COST_IMG)}</button>
            {sh.prev ? <button type="button" className="btn btn-sm" onClick={() => onUndo(sel)}>Undo</button> : null}
          </form>
        ) : null}
        <div className="grid grid-cols-4 gap-2">
          {list.map((x, i) => (
            <button key={x.deg} type="button" onClick={() => { setOrbit(false); if (i !== sel) { setTurn((o) => ({ from: src, dir: i > sel ? 1 : -1, n: o.n + 1 })); setSel(i); } }}
              className="relative rounded-lg overflow-hidden border bg-[var(--sunken)] aspect-[16/10] transition-transform hover:-translate-y-0.5"
              style={{ borderColor: i === sel ? "var(--ink)" : "var(--line)", outline: i === sel ? "2px solid var(--ink)" : undefined }}>
              {pic(x) ? <img src={pic(x)} alt={`View ${i + 1}`} className="absolute inset-0 w-full h-full object-cover" /> : null}
              <span className="absolute left-1.5 bottom-1.5 text-[11px] px-1.5 rounded bg-white/90">{x.busy ? "…" : x.error ? "failed" : `View ${i + 1}`}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button className={`btn btn-sm ${orbit ? "btn-primary" : ""}`} disabled={ready.length < 2} onClick={() => setOrbit(!orbit)}>{orbit ? "■ Stop orbit" : "▶ Orbit"}</button>
          <span className="text-muted">← → keys turn the flat</span>
          <span className="flex-1" />
          {sh.img && !sh.busy ? <>
            <button className="btn btn-sm" onClick={() => onAgain(sel)}>Make view {sel + 1} again · {usd(COST_IMG)}</button>
            <a className="btn btn-sm" href={pic(sh)} download={`${name} – view ${sel + 1}.jpg`}>Download</a>
          </> : null}
          {ready.length > 1 ? <button className="btn btn-sm" onClick={downloadAll}>Download all {ready.length}</button> : null}
          {ready.length === list.length ? <button className="btn btn-sm" onClick={() => onAgain()}>Make all 4 again · {usd(4 * COST_IMG)}</button> : null}
        </div>
      </div>
    </>
  );
}

function ErrorRetry({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <div className="grid gap-3 justify-items-center"><span className="text-err max-w-[36em]">{text}</span><button className="btn btn-sm" onClick={onRetry}>Try again · {usd(COST_IMG)}</button></div>;
}

function Seg<T extends string>({ value, set, opts }: { value: T; set: (v: T) => void; opts: [T, string][] }) {
  return <div className="st-seg" style={{ width: "auto", minWidth: opts.length > 2 ? `min(100%, ${opts.length * 122}px)` : undefined }}>{opts.map(([v, l]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => set(v)}>{l}</button>)}</div>;
}

function Drop({ onFile, busy }: { onFile: (f: File | undefined) => void; busy: string }) {
  const [over, setOver] = useState(false);
  return (
    <label aria-busy={!!busy} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) onFile(e.dataTransfer.files[0]); }}
      className={`panel grid place-items-center text-center p-16 ${busy ? "cursor-progress" : "cursor-pointer"}`} style={{ borderStyle: "dashed", background: over ? "var(--sunken)" : undefined }}>
      <input type="file" accept="application/pdf,image/*,.svg" hidden disabled={!!busy} onChange={(e) => onFile(e.target.files?.[0])} />
      <div className="text-[18px] font-semibold">{busy || "Drop the floor plan here"}</div>
      <div className="text-muted text-[14px] mt-2">or click to choose · PDF, PNG, JPG or SVG</div>
    </label>
  );
}

function RoomPanel({ room, empty, busy, onApply, onCancel }: { room: PlanRoom; empty: boolean; busy: boolean; onApply: (e: RoomEdit) => void; onCancel: () => void }) {
  const [e, setE] = useState<RoomEdit>({ floor: null, furniture: "keep", text: "" });
  const changed = !!e.floor || e.furniture !== "keep" || !!e.text.trim();
  const chip = (on: boolean) => `px-2.5 h-7 rounded-full border text-[12px] ${on ? "bg-[var(--ink)] text-white border-[var(--ink)]" : "bg-surface border-line hover:bg-[var(--sunken)]"}`;
  return (
    <form className="panel p-3 grid gap-3 w-[300px] text-[13px] shadow-lg" onSubmit={(ev) => { ev.preventDefault(); if (changed && !busy) onApply(e); }}>
      <div>
        <div className="font-semibold">{room.name}</div>
        <div className="text-muted text-[12px]">{[room.label, room.area].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="grid gap-1.5">
        <span className="text-muted">Floor</span>
        <div className="flex flex-wrap gap-1">{FLOORS.map((f) => <button type="button" key={f} className={chip(e.floor === f)} onClick={() => setE({ ...e, floor: e.floor === f ? null : f })}>{f}</button>)}</div>
      </div>
      <div className="grid gap-1.5">
        <span className="text-muted">Furniture</span>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={chip(e.furniture === "keep")} onClick={() => setE({ ...e, furniture: "keep" })}>Keep</button>
          {empty ? null : <button type="button" className={chip(e.furniture === "remove")} onClick={() => setE({ ...e, furniture: "remove" })}>Remove all</button>}
          {STYLES.map((st) => <button type="button" key={st} className={chip(e.furniture === st)} onClick={() => setE({ ...e, furniture: st })}>{st}</button>)}
        </div>
      </div>
      <label className="grid gap-1.5">
        <span className="text-muted">What should change in this room?</span>
        <textarea value={e.text} onChange={(ev) => setE({ ...e, text: ev.target.value })} rows={2} maxLength={300} placeholder="e.g. a desk under the window" className="border border-line rounded-lg px-2 py-1.5 bg-surface resize-none" />
      </label>
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn btn-sm" onClick={onCancel}>Cancel</button>
        <span className="flex items-center gap-2"><span className="text-[12px] text-muted">{usd(COST_IMG)}</span><button className="btn btn-sm btn-primary" disabled={!changed || busy}>{busy ? "Applying …" : "Apply"}</button></span>
      </div>
    </form>
  );
}

/**
 * The sheet with a crop frame, kept in the page picture's own pixels. Drag on the sheet for a new frame, drag inside
 * the frame to move it, drag a corner to resize it; the outside is dimmed.
 */
type Box = { x: number; y: number; w: number; h: number };
type DragMode = { kind: "new" | "move" | "nw" | "ne" | "sw" | "se"; px: number; py: number; b0: Box };
function Cropper({ page, crop, onCrop, big }: { page: string; crop: Crop | null; onCrop: (c: Crop | null) => void; big?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [box, setBoxState] = useState<Box | null>(null);
  const boxRef = useRef<Box | null>(null); // pointer events can come faster than renders, so the latest frame lives here
  const setBox = (b: Box | null) => { boxRef.current = b; setBoxState(b); };
  const drag = useRef<DragMode | null>(null);
  useEffect(() => { loadImg(page).then((i) => setDims({ w: i.width, h: i.height })); }, [page]);
  useEffect(() => { if (!drag.current) setBox(crop && dims ? { x: crop.x / dims.w, y: crop.y / dims.h, w: crop.w / dims.w, h: crop.h / dims.h } : null); }, [crop, dims]);
  const pos = (e: React.PointerEvent) => { const r = wrap.current!.getBoundingClientRect(); return [Math.min(Math.max(e.clientX - r.left, 0), r.width) / r.width, Math.min(Math.max(e.clientY - r.top, 0), r.height) / r.height]; };
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const start = (e: React.PointerEvent, kind: DragMode["kind"]) => {
    e.stopPropagation(); e.preventDefault();
    const [x, y] = pos(e);
    wrap.current!.setPointerCapture(e.pointerId);
    drag.current = { kind, px: x, py: y, b0: kind === "new" || !boxRef.current ? { x, y, w: 0, h: 0 } : boxRef.current };
    if (kind === "new") setBox({ x, y, w: 0, h: 0 });
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const [x, y] = pos(e), b = d.b0;
    if (d.kind === "new") return setBox({ x: Math.min(d.px, x), y: Math.min(d.py, y), w: Math.abs(x - d.px), h: Math.abs(y - d.py) });
    if (d.kind === "move") return setBox({ ...b, x: clamp(b.x + x - d.px, 0, 1 - b.w), y: clamp(b.y + y - d.py, 0, 1 - b.h) });
    let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
    if (d.kind.includes("w")) x0 = Math.min(x, x1 - 0.03); else x1 = Math.max(x, x0 + 0.03);
    if (d.kind.includes("n")) y0 = Math.min(y, y1 - 0.03); else y1 = Math.max(y, y0 + 0.03);
    setBox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  };
  const end = (e: React.PointerEvent) => {
    if (drag.current) move(e); // the release point counts too, even when no move event came before it
    const d = drag.current, box = boxRef.current; drag.current = null;
    if (!d || !dims || !box) return;
    if (box.w < 0.04 || box.h < 0.04) { setBox(null); return onCrop(null); }
    onCrop({ x: Math.round(box.x * dims.w), y: Math.round(box.y * dims.h), w: Math.round(box.w * dims.w), h: Math.round(box.h * dims.h) });
  };
  const H = big ? 14 : 10;
  return (
    <div ref={wrap} className={`relative border border-line rounded-lg overflow-hidden bg-white touch-none select-none ${box ? "" : "cursor-crosshair"}`}
      onPointerDown={(e) => start(e, "new")} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <img src={page} alt="Uploaded plan" className="block w-full h-auto pointer-events-none" draggable={false} />
      {box ? (
        <div className="absolute border-2 border-[var(--accent)] cursor-move" onPointerDown={(e) => start(e, "move")}
          style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%`, boxShadow: "0 0 0 9999px rgba(20,20,24,.45)" }}>
          {(["nw", "ne", "sw", "se"] as const).map((k) => (
            <span key={k} onPointerDown={(e) => start(e, k)} className="absolute bg-white border-2 border-[var(--accent)] rounded-sm"
              style={{ width: H, height: H, left: k.includes("w") ? -H / 2 - 1 : undefined, right: k.includes("e") ? -H / 2 - 1 : undefined, top: k.includes("n") ? -H / 2 - 1 : undefined, bottom: k.includes("s") ? -H / 2 - 1 : undefined, cursor: k === "nw" || k === "se" ? "nwse-resize" : "nesw-resize" }} />
          ))}
        </div>
      ) : big ? <div className="absolute inset-0 grid place-items-center pointer-events-none"><span className="text-[14px] px-3 py-1.5 rounded-full bg-black/70 text-white">Drag a frame around the floor plan</span></div> : null}
    </div>
  );
}

/** small preview of what goes to the AI */
/** the big, always visible way to start over with another plan (also takes a file dropped on it) */
function UploadNew({ onFile, disabled, small: sm }: { onFile: (f: File | undefined) => void; disabled?: boolean; small?: boolean }) {
  const [over, setOver] = useState(false);
  return (
    <label title="Upload another floor plan (PDF, PNG, JPG or SVG)" aria-disabled={disabled}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) onFile(e.dataTransfer.files[0]); }}
      className={`${sm ? "btn btn-sm" : "btn"} btn-primary cursor-pointer gap-2 self-start ${disabled ? "opacity-50 pointer-events-none" : ""}`} style={over ? { outline: "2px dashed var(--ink)", outlineOffset: 3 } : undefined}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 16V4M6 10l6-6 6 6M4 20h16" /></svg>
      Upload new plan
      <input type="file" accept="application/pdf,image/*,.svg" hidden onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
    </label>
  );
}

/** the cut-out that goes to the AI; a click opens it big, with the whole sheet one click away */
function BeforeThumb({ page, crop, name }: { page: string; crop: Crop | null; name?: string }) {
  const [src, setSrc] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => { cropped(page, crop).then((r) => setSrc(r.data)); }, [page, crop]);
  if (!src) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Show the plan big" className="group relative block w-full rounded-lg overflow-hidden border border-line bg-white cursor-zoom-in">
        <img src={src} alt="Cut-out that goes to the AI" className="block w-full h-auto transition-transform duration-200 group-hover:scale-[1.04]" />
        <span className="absolute right-1.5 bottom-1.5 grid place-items-center w-6 h-6 rounded-full bg-black/65 text-white">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5M11 8.5v5M8.5 11h5" /></svg>
        </span>
      </button>
      {open ? <PlanPopup cutout={src} page={page} name={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** the architect's plan in a popup: the cut-out or the whole sheet, zoom and drag like the renders, Esc or a click outside closes it */
function PlanPopup({ cutout, page, name, onClose }: { cutout: string; page: string; name?: string; onClose: () => void }) {
  const [whole, setWhole] = useState(false);
  const [ratio, setRatio] = useState(1.4);
  const src = whole ? page : cutout;
  useEffect(() => { loadImg(src).then((i) => setRatio(i.width / i.height)).catch(() => {}); }, [src]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    const o = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = o; };
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label="Floor plan" className="fixed inset-0 z-50 grid place-items-center p-6 bg-black/60 backdrop-blur-[2px]" onClick={onClose}>
      <div className="panel p-0 overflow-hidden w-full grid" style={{ maxWidth: `min(1200px, calc((100vh - 140px) * ${ratio}))` }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-line">
          <div className="min-w-0">
            <div className="eyebrow">Architect’s plan</div>
            <div className="text-[14px] font-medium truncate">{name}</div>
          </div>
          <div className="flex items-center gap-2">
            <Seg value={whole ? "w" : "c"} set={(v) => setWhole(v === "w")} opts={[["c", "Cut-out"], ["w", "Whole sheet"]]} />
            <a className="btn btn-sm" href={src} download={`${name ?? "plan"} – ${whole ? "sheet" : "cut-out"}.png`}>Download</a>
            <button type="button" className="btn btn-sm" aria-label="Close" onClick={onClose}>✕</button>
          </div>
        </div>
        <div className="relative bg-white" style={{ aspectRatio: String(ratio), maxHeight: "calc(100vh - 140px)" }}>
          <RoomViewer key={src.length} src={src} alt="Architect’s floor plan" rooms={[]} panel={() => null} />
        </div>
      </div>
    </div>
  );
}

/** a picture with the room names and sizes drawn on, made once per picture (the stored picture stays clean) */
function useBaked(img?: string, labels?: Label[]) {
  const key = img && labels?.length ? `${img.length}:${img.slice(-48)}:${labels.length}` : "";
  const [out, setOut] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (!key) return;
    let on = true;
    bakeLabels(img!, labels!).then((url) => { if (on) setOut({ key, url }); }).catch(() => {});
    return () => { on = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key && out?.key === key ? out.url : img;
}

/**
 * A render you can zoom (wheel, pinch, buttons) and move (drag, also a little at 100%); each click zooms in one step, the last one goes back to the whole picture.
 * The picture sits in a layer fitted to its own aspect ratio; the room outlines are drawn in the same layer, so they stay
 * on their rooms whatever the zoom. A click without a drag on a room opens `panel` next to it.
 */
/** each click zooms in one step until CLICK_MAX, the next click goes back to the start */
const CLICK_STEP = 1.3, CLICK_MAX = 3;

function RoomViewer({ src, alt, rooms, panel }: { src: string; alt: string; rooms: PlanRoom[]; panel: (room: PlanRoom, close: () => void) => React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 }); // the viewer box
  const [ratio, setRatio] = useState(0); // the picture's own width / height
  const [t, setTState] = useState({ k: 1, x: 0, y: 0 });
  const tr = useRef(t); // wheel and pinch events can come faster than renders
  const [glide, setGlide] = useState(false); // a click zoom glides, wheel and drag follow the hand at once
  const setT = (v: typeof t, smooth = false) => { tr.current = v; setGlide(smooth); setTState(v); };
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; k: number } | null>(null);
  const press = useRef<{ x: number; y: number; room: number; moved: boolean } | null>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const [sel, setSel] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  useEffect(() => { loadImg(src).then((i) => setRatio(i.width / i.height)).catch(() => {}); }, [src]);

  // the fitted picture layer, centred in the box
  const fw = ratio ? Math.min(size.w, size.h * ratio) : size.w, fh = ratio ? fw / ratio : size.h;
  /** the picture can always be dragged a little, even at 100%, but never out of sight */
  const SLACK = 0.3;
  const clampT = (k: number, x: number, y: number) => {
    const kk = Math.min(8, Math.max(1, k)), mx = Math.max(size.w * SLACK, (fw * kk - size.w) / 2), my = Math.max(size.h * SLACK, (fh * kk - size.h) / 2);
    return { k: kk, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) };
  };
  // zoom keeping the point under (cx, cy) – relative to the box centre – where it is
  const zoomAt = (f: number, cx: number, cy: number, smooth = false) => {
    const o = tr.current, k = Math.min(8, Math.max(1, o.k * f)), r = k / o.k;
    setT(clampT(k, cx - (cx - o.x) * r, cy - (cy - o.y) * r), smooth);
  };
  useEffect(() => {
    const el = box.current; if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2); };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  /** a point of the picture (0–1) in box pixels, with the current zoom and pan */
  const toBox = (px: number, py: number) => [size.w / 2 + t.x + t.k * (px - 0.5) * fw, size.h / 2 + t.y + t.k * (py - 0.5) * fh];
  const roomAt = (e: React.PointerEvent) => { const v = (e.target as Element).getAttribute?.("data-room"); return v == null ? -1 : Number(v); };
  const local = (e: React.PointerEvent | React.MouseEvent) => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  const selRoom = sel != null ? rooms[sel] : null;
  let panelPos: { left: number; top: number } | null = null;
  if (selRoom) {
    const [x0, y0] = toBox(selRoom.box[0], selRoom.box[1]), [x1] = toBox(selRoom.box[2], selRoom.box[3]);
    const W = 300, gap = 12;
    const left = x1 + gap + W <= size.w ? x1 + gap : x0 - gap - W >= 0 ? x0 - gap - W : Math.max(8, size.w - W - 8);
    panelPos = { left, top: Math.min(Math.max(8, y0), Math.max(8, size.h - 360)) };
  }

  return (
    <div ref={box} className="absolute inset-0 overflow-hidden touch-none select-none" style={{ cursor: hover ? "pointer" : t.k >= CLICK_MAX - 0.01 ? "zoom-out" : "zoom-in" }}
      onPointerDown={(e) => {
        box.current!.setPointerCapture(e.pointerId); pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        press.current = pts.current.size === 1 ? { x: e.clientX, y: e.clientY, room: roomAt(e), moved: false } : null;
        if (pts.current.size === 2) { const [a, b] = [...pts.current.values()]; pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), k: tr.current.k }; }
      }}
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" && e.buttons === 0) { pts.current.delete(e.pointerId); press.current = null; } // a release we never saw
        const p = pts.current.get(e.pointerId);
        if (!p) { const i = roomAt(e); setHover(i >= 0 ? { i, ...local(e) } : null); return; }
        const dx = e.clientX - p.x, dy = e.clientY - p.y; pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 4) press.current.moved = true;
        if (pts.current.size === 2 && pinch.current) { const [a, b] = [...pts.current.values()], r = box.current!.getBoundingClientRect(); zoomAt((pinch.current.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.current.d / tr.current.k, (a.x + b.x) / 2 - r.left - r.width / 2, (a.y + b.y) / 2 - r.top - r.height / 2); return; }
        if (press.current?.moved) { const o = tr.current; setT(clampT(o.k, o.x + dx, o.y + dy)); }
      }}
      onPointerUp={(e) => {
        pts.current.delete(e.pointerId); if (pts.current.size < 2) pinch.current = null;
        const pr = press.current; press.current = null;
        if (pr && !pr.moved && pr.room >= 0) { setSel(pr.room); setHover(null); return; }
        // a plain click zooms in where it lands; a click on a zoomed picture goes back to the whole picture
        if (pr && !pr.moved && sel == null) { // a click on a zoomed picture zooms on, the last one goes back to the whole picture
          if (tr.current.k >= CLICK_MAX - 0.01) setT({ k: 1, x: 0, y: 0 }, true);
          else { const r = box.current!.getBoundingClientRect(); zoomAt(Math.min(CLICK_STEP, CLICK_MAX / tr.current.k), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2, true); }
        }
      }}
      onPointerCancel={(e) => { pts.current.delete(e.pointerId); pinch.current = null; press.current = null; }}
      onPointerLeave={() => setHover(null)}>
      <div className="absolute" style={{ left: (size.w - fw) / 2, top: (size.h - fh) / 2, width: fw, height: fh, transform: `translate(${t.x}px, ${t.y}px) scale(${t.k})`, transformOrigin: "center", transition: glide ? "transform 420ms cubic-bezier(0.2, 0.8, 0.2, 1)" : undefined }}>
        <img src={src} alt={alt} draggable={false} className="absolute inset-0 w-full h-full pointer-events-none" />
        {rooms.length ? (
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
            {rooms.map((r, i) => {
              const on = sel != null ? sel === i : hover?.i === i;
              const common = { "data-room": i, fill: "var(--accent)", fillOpacity: on ? 0.3 : 0, stroke: "var(--accent-strong)", strokeOpacity: on ? 1 : 0, strokeWidth: 2.5, vectorEffect: "non-scaling-stroke" as const, style: { cursor: "pointer", transition: "fill-opacity 120ms" } };
              return r.poly ? <polygon key={i} points={r.poly.map((p) => p.join(",")).join(" ")} {...common} />
                : <rect key={i} x={r.box[0]} y={r.box[1]} width={r.box[2] - r.box[0]} height={r.box[3] - r.box[1]} {...common} />;
            })}
          </svg>
        ) : null}
      </div>
      {hover && sel == null && rooms[hover.i] ? (
        <span className="absolute text-[12px] px-2 py-1 rounded-md bg-black/80 text-white pointer-events-none whitespace-nowrap" style={{ left: hover.x + 14, top: hover.y + 14 }}>Click to edit · {rooms[hover.i].label || rooms[hover.i].name}</span>
      ) : null}
      {selRoom && panelPos ? (
        <div className="absolute z-10" style={panelPos} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
          {panel(selRoom, () => setSel(null))}
        </div>
      ) : null}
      <div className="absolute right-3 bottom-3 flex gap-1" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
        <button type="button" className="btn btn-sm" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.25, 0, 0, true)} disabled={t.k <= 1}>−</button>
        <span className="btn btn-sm pointer-events-none tabular-nums">{Math.round(t.k * 100)}%</span>
        <button type="button" className="btn btn-sm" aria-label="Zoom in" onClick={() => zoomAt(1.25, 0, 0, true)} disabled={t.k >= 8}>+</button>
        {Math.abs(t.k - 1) > 0.01 || Math.abs(t.x) > 1 || Math.abs(t.y) > 1 ? <button type="button" className="btn btn-sm" onClick={() => setT({ k: 1, x: 0, y: 0 }, true)}>Fit</button> : null}
      </div>
      {Math.abs(t.k - 1) < 0.01 && !hover && sel == null ? <span className="rv-hint absolute left-3 bottom-3 text-[12px] px-2 py-1 rounded-full bg-black/65 text-white pointer-events-none">{rooms.length ? "Click a room to edit it · click elsewhere to zoom in" : "Click to zoom in step by step"} · drag to move</span> : null}
    </div>
  );
}
