/**
 * Finds the rooms on a rendered 2D floor plan so the user can click one and edit it. A Gemini text+vision model
 * reads the picture and answers JSON: name, printed label and area, a box and (when it can) a rectangular-ish outline.
 * Gemini's native box convention is [ymin, xmin, ymax, xmax] in 0–1000; the answer here is converted to 0–1 (x, y).
 * The key stays on the server (GEMINI_API_KEY in .env.local). One call costs well under a cent.
 */
const KEY = () => process.env.GEMINI_API_KEY ?? "";
const MODEL = () => process.env.GEMINI_ROOMS_MODEL || "gemini-3.8-flash";

export type PlanRoom = { name: string; label: string; area: string | null; box: [number, number, number, number]; poly: [number, number][] | null };

const PROMPT = `This is a 2D floor plan of an apartment (Swiss real-estate marketing plan, labels usually in German).
List every room, including hall/corridor, bathrooms, WC, storage (Reduit), balconies, loggias and terraces.
For each room give:
- name: the room type in short English (e.g. "Living / dining", "Bedroom", "Bathroom", "Hall", "Loggia").
- label: the label exactly as printed inside the room, without the area (e.g. "2.A45.02 Zimmer"). Empty string if none.
- area: the printed area exactly as written (e.g. "12.40 m²"), or null.
- box_2d: [ymin, xmin, ymax, xmax] of the room's inner floor area, integers 0–1000 relative to the whole picture.
- polygon: the room's outline along the inner face of its walls as [y, x] points, 0–1000, clockwise, right angles kept. Rooms open to each other without a wall are split where the label areas meet.
Only rooms inside the apartment's outer walls. Never invent rooms or areas.`;

const SCHEMA = {
  type: "OBJECT",
  properties: {
    rooms: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          label: { type: "STRING" },
          area: { type: "STRING", nullable: true },
          box_2d: { type: "ARRAY", items: { type: "INTEGER" } },
          polygon: { type: "ARRAY", items: { type: "ARRAY", items: { type: "INTEGER" } } },
        },
        required: ["name", "label", "box_2d"],
      },
    },
  },
  required: ["rooms"],
};

type Raw = { name?: string; label?: string; area?: string | null; box_2d?: number[]; polygon?: number[][] };

const c01 = (v: number) => Math.min(1, Math.max(0, v / 1000));

/** keep the outline only when it agrees with the box; a wild outline looks worse than a plain rectangle */
function toRoom(r: Raw): PlanRoom | null {
  const b = r.box_2d;
  if (!b || b.length !== 4 || b.some((v) => !Number.isFinite(v))) return null;
  const box: PlanRoom["box"] = [c01(Math.min(b[1], b[3])), c01(Math.min(b[0], b[2])), c01(Math.max(b[1], b[3])), c01(Math.max(b[0], b[2]))];
  if (box[2] - box[0] < 0.01 || box[3] - box[1] < 0.01) return null;
  let poly: PlanRoom["poly"] = null;
  const pts = (r.polygon ?? []).filter((p) => p.length === 2 && p.every(Number.isFinite)).map(([y, x]) => [c01(x), c01(y)] as [number, number]);
  if (pts.length >= 4) {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const pb = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const ix = Math.max(0, Math.min(pb[2], box[2]) - Math.max(pb[0], box[0])), iy = Math.max(0, Math.min(pb[3], box[3]) - Math.max(pb[1], box[1]));
    const inter = ix * iy, union = (pb[2] - pb[0]) * (pb[3] - pb[1]) + (box[2] - box[0]) * (box[3] - box[1]) - inter;
    if (union > 0 && inter / union > 0.7) poly = pts;
  }
  return { name: String(r.name ?? "Room").slice(0, 60), label: String(r.label ?? "").slice(0, 80), area: r.area ? String(r.area).slice(0, 20) : null, box, poly };
}

export async function POST(req: Request) {
  if (!KEY()) return Response.json({ error: "No Gemini key: add GEMINI_API_KEY to .env.local and restart the server." }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { image?: string };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.image ?? "");
  if (!m) return Response.json({ error: "The picture could not be read." }, { status: 400 });
  if (m[2].length > 14 * 1024 * 1024) return Response.json({ error: "The picture is too large." }, { status: 413 });

  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": KEY() },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: m[1], data: m[2] } }, { text: PROMPT }] }],
        // reading labels and boxes needs little reasoning; full thinking on a 2K plan ran past 90 s
        generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0, thinkingConfig: { thinkingLevel: "low" } },
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    const timedOut = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
    return Response.json({ error: timedOut ? "The room finder did not answer in time." : `The room finder could not be reached: ${(e as Error)?.message ?? "network error"}` }, { status: 504 });
  }
  const json = (await res.json().catch(() => null)) as { error?: { message?: string }; candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] } | null;
  if (!res.ok) {
    const why = (json?.error?.message ?? `HTTP ${res.status}`).split("\n")[0].slice(0, 240);
    return Response.json({ error: `The room finder refused: ${why}` }, { status: res.status === 429 ? 429 : 502 });
  }
  const text = json?.candidates?.[0]?.content?.parts?.filter((p) => p.text && !p.thought).map((p) => p.text).join("") ?? "";
  let raw: { rooms?: Raw[] };
  try { raw = JSON.parse(text); } catch { return Response.json({ error: "The room finder's answer could not be read." }, { status: 502 }); }
  const rooms = (raw.rooms ?? []).map(toRoom).filter((r): r is PlanRoom => !!r);
  return Response.json({ rooms, model: MODEL() });
}
