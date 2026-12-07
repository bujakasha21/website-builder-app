/**
 * The live walk-through, planned from the floor plan (not guessed from the slanted 3D):
 * - mode "plan": the 2D plan seen from above with the rooms numbered in walking order, plus the architect's plan.
 *   For every room a Gemini text+vision model says where the visitor stands, where they look, and what the photo
 *   shows on the left, straight ahead, on the right and close to the camera, plus the door they leave through.
 * - mode "exit": a finished room photo and the next room: where in the photo is the door or opening the visitor walks
 *   through to get there, so the camera can walk into it.
 * The photos themselves are made by /api/plan-render (mode walk-*). Key on the server (GEMINI_API_KEY).
 */
const KEY = () => process.env.GEMINI_API_KEY ?? "";
const MODEL = () => process.env.GEMINI_ROOMS_MODEL || "gemini-3.8-flash";

export type WalkPlanStop = { n: number; stand: [number, number]; look: [number, number]; left: string; ahead: string; right: string; near: string; door: string };

const PLAN_SCHEMA = {
  type: "OBJECT",
  properties: {
    stops: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          n: { type: "INTEGER" },
          stand_xy: { type: "ARRAY", items: { type: "INTEGER" } },
          look_xy: { type: "ARRAY", items: { type: "INTEGER" } },
          left: { type: "STRING" },
          ahead: { type: "STRING" },
          right: { type: "STRING" },
          near: { type: "STRING" },
          door_to_next: { type: "STRING" },
        },
        required: ["n", "stand_xy", "look_xy", "left", "ahead", "right", "near", "door_to_next"],
      },
    },
  },
  required: ["stops"],
};

const planPrompt = (list: string) => `PICTURE 1 is the furnished floor plan of ONE apartment seen straight from above (north is up). Red numbered dots mark the rooms a visitor walks through, in this order:
${list}
PICTURE 2 is the architect's original plan of the same apartment: the truth for walls, doors, windows and glass doors.

For every numbered room plan ONE real-estate photo, taken by a person standing in the room with the camera at eye height:
- Where to stand: where the visitor arrives from the previous room – just inside the door or opening they come through. For a terrace, balcony or loggia that comes first, stand on it at the outer corner farthest from the apartment and look at the facade with its glass doors. For a living room entered from the terrace, stand just inside the glass door and look along the room.
- Look across the room so that most of what is in it is in view; never at a blank wall from up close.
- stand_xy and look_xy: [x, y] as integers 0–1000 in PICTURE 1 (x from the left edge, y from the top edge), both inside that room (look_xy may be on its far wall).
- Then, as the person sees it from there, facing look_xy, name what is really drawn in picture 1 for that room, with its position along the walls:
  left: what is on the left side of the photo (along the left wall), from near to far;
  ahead: what is straight ahead, on the far wall or in the middle of the room;
  right: what is on the right side of the photo, from near to far;
  near: what is very close to the camera at the edges (a door leaf, a wardrobe, a door frame, the sofa back …), or "nothing";
  door_to_next: the door or opening this person walks through to reach the NEXT room of the list, as seen in the photo (e.g. "the open wooden door on the right of the far wall"), or "none" for the last room.
  Use plain words for the objects (glass sliding door to the terrace, TV on a low sideboard, kitchen run with sink and hob, tall cabinets, round dining table with four chairs, L-shaped sofa, coffee table, rug, double bed with bedside tables, wardrobe, washbasin on a vanity with mirror, wall-hung WC, bathtub with glass screen, shower, plants in pots, glass railing, decking …). Remember that left and right turn with the direction the person looks.
Never invent windows, doors, rooms or furniture that the plans do not show. Answer for every number, in the same order.`;

const EXIT_SCHEMA = { type: "OBJECT", properties: { visible: { type: "BOOLEAN" }, box_2d: { type: "ARRAY", items: { type: "INTEGER" } } }, required: ["visible"] };
const exitPrompt = (next: string, door: string) => `This is a photo taken inside an apartment at eye height. The visitor will now walk to the ${next}${door && door !== "none" ? ` through ${door}` : ""}. Find in THIS photo the door, opening or glass door they walk through to get there (the place the camera would walk into). Answer box_2d as [ymin, xmin, ymax, xmax] integers 0–1000 of the whole photo. If it is not visible, answer visible: false and the box of the edge of the photo in the direction they would walk.`;

async function gemini(parts: object[], schema: object, prompt: string) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL())}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY() },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [...parts, { text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2, thinkingConfig: { thinkingLevel: "low" } },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const json = (await res.json().catch(() => null)) as { error?: { message?: string }; candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] } | null;
  if (!res.ok) throw Object.assign(new Error(`The walk planner refused: ${(json?.error?.message ?? `HTTP ${res.status}`).split("\n")[0].slice(0, 240)}`), { status: res.status === 429 ? 429 : 502 });
  const text = json?.candidates?.[0]?.content?.parts?.filter((p) => p.text && !p.thought).map((p) => p.text).join("") ?? "";
  try { return JSON.parse(text); } catch { throw Object.assign(new Error("The walk planner's answer could not be read."), { status: 502 }); }
}

const pic = (s?: string) => { const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(s ?? ""); return m && m[2].length < 14 * 1024 * 1024 ? { inlineData: { mimeType: m[1], data: m[2] } } : null; };
const t = (v: unknown, n: number) => String(v ?? "").replace(/[\n\r]/g, " ").slice(0, n).trim();
const c01 = (v: number) => Math.min(1, Math.max(0, v / 1000));
const ok2 = (p?: number[]) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v));

export async function POST(req: Request) {
  if (!KEY()) return Response.json({ error: "No Gemini key: add GEMINI_API_KEY to .env.local and restart the server." }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { mode?: "plan" | "exit"; image?: string; plan?: string; stops?: { name: string; area?: string | null }[]; next?: string; door?: string };
  const img = pic(body.image);
  if (!img) return Response.json({ error: "The picture could not be read." }, { status: 400 });
  try {
    if (body.mode === "exit") {
      const raw = (await gemini([img], EXIT_SCHEMA, exitPrompt(t(body.next, 60) || "next room", t(body.door, 160)))) as { visible?: boolean; box_2d?: number[] };
      const b = raw.box_2d;
      if (!b || b.length !== 4 || b.some((v) => !Number.isFinite(v))) return Response.json({ exit: null });
      return Response.json({ exit: [c01((b[1] + b[3]) / 2), c01((b[0] + b[2]) / 2)], visible: !!raw.visible });
    }
    const stops = (Array.isArray(body.stops) ? body.stops : []).slice(0, 16).map((s, i) => ({ n: i + 1, name: t(s.name, 60) || "Room", area: s.area ? t(s.area, 20) : null }));
    if (!stops.length) return Response.json({ error: "No rooms to walk through." }, { status: 400 });
    const list = stops.map((s) => `${s.n}. ${s.name}${s.area ? ` (${s.area})` : ""}`).join("\n");
    const plan = pic(body.plan);
    const raw = (await gemini(plan ? [img, plan] : [img], PLAN_SCHEMA, planPrompt(list))) as { stops?: { n?: number; stand_xy?: number[]; look_xy?: number[]; left?: string; ahead?: string; right?: string; near?: string; door_to_next?: string }[] };
    const out: WalkPlanStop[] = (raw.stops ?? [])
      .filter((s) => Number.isInteger(s.n) && ok2(s.stand_xy) && ok2(s.look_xy))
      .map((s) => ({ n: s.n!, stand: [c01(s.stand_xy![0]), c01(s.stand_xy![1])], look: [c01(s.look_xy![0]), c01(s.look_xy![1])], left: t(s.left, 300), ahead: t(s.ahead, 300), right: t(s.right, 300), near: t(s.near, 200), door: t(s.door_to_next, 200) }));
    return Response.json({ stops: out, model: MODEL() });
  } catch (e) {
    const err = e as Error & { status?: number };
    const timedOut = err.name === "TimeoutError" || err.name === "AbortError";
    return Response.json({ error: timedOut ? "The walk planner did not answer in time." : err.message }, { status: timedOut ? 504 : err.status ?? 502 });
  }
}
