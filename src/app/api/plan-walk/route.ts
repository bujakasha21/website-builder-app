/**
 * Plans the live walk-through on the finished 3D render: for every room of the route (numbered dots on the picture,
 * in walking order) a Gemini text+vision model says where a person stands, where they look, and what the eye-level
 * photo from there shows (only objects really in the 3D). The photos themselves are made by /api/plan-render
 * (mode walk-*). The key stays on the server (GEMINI_API_KEY in .env.local). One call costs well under a cent.
 */
const KEY = () => process.env.GEMINI_API_KEY ?? "";
const MODEL = () => process.env.GEMINI_ROOMS_MODEL || "gemini-3.8-flash";

export type WalkPlanStop = { n: number; stand: [number, number]; look: [number, number]; sees: string };

const SCHEMA = {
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
          sees: { type: "STRING" },
        },
        required: ["n", "stand_xy", "look_xy", "sees"],
      },
    },
  },
  required: ["stops"],
};

const prompt = (list: string) => `The picture is a 3D dollhouse render of ONE apartment, seen from the front and from above. Numbered dots mark the rooms a visitor walks through, in this order:
${list}

For each numbered room, plan ONE real-estate photo taken by a person standing in the room with the camera at eye height (1.70 m):
- Stand where a visitor naturally arrives: just inside the door or opening they come through from the previous room. For an outdoor terrace, balcony or loggia that comes first, stand at its far outer edge and look towards the apartment and its glass doors.
- Look across the room so that most of its furniture, kitchen or fixtures are in view; never look straight at a blank wall from up close.
- stand_xy and look_xy: [x, y] as integers 0–1000 in THIS picture (x from the left edge, y from the top edge). stand_xy is inside the room; look_xy is inside the same room or on its far wall.
- sees: two or three sentences saying exactly what the photo shows from there, on the left, straight ahead and on the right, and what is close to the camera: name only things really visible in this picture (furniture, kitchen units, sanitary fixtures, doors, glass doors, plants, rugs, materials and colours). Never invent windows, rooms or objects.
Answer for every number, in the same order.`;

export async function POST(req: Request) {
  if (!KEY()) return Response.json({ error: "No Gemini key: add GEMINI_API_KEY to .env.local and restart the server." }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { image?: string; stops?: { n: number; name: string; area?: string | null }[] };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.image ?? "");
  if (!m) return Response.json({ error: "The picture could not be read." }, { status: 400 });
  if (m[2].length > 14 * 1024 * 1024) return Response.json({ error: "The picture is too large." }, { status: 413 });
  const stops = (Array.isArray(body.stops) ? body.stops : []).slice(0, 16).map((s, i) => ({ n: i + 1, name: String(s.name ?? "Room").replace(/[\n\r]/g, " ").slice(0, 60), area: s.area ? String(s.area).slice(0, 20) : null }));
  if (!stops.length) return Response.json({ error: "No rooms to walk through." }, { status: 400 });
  const list = stops.map((s) => `${s.n}. ${s.name}${s.area ? ` (${s.area})` : ""}`).join("\n");

  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": KEY() },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: m[1], data: m[2] } }, { text: prompt(list) }] }],
        generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0.2, thinkingConfig: { thinkingLevel: "low" } },
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    const timedOut = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
    return Response.json({ error: timedOut ? "The walk planner did not answer in time." : `The walk planner could not be reached: ${(e as Error)?.message ?? "network error"}` }, { status: 504 });
  }
  const json = (await res.json().catch(() => null)) as { error?: { message?: string }; candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] } | null;
  if (!res.ok) {
    const why = (json?.error?.message ?? `HTTP ${res.status}`).split("\n")[0].slice(0, 240);
    return Response.json({ error: `The walk planner refused: ${why}` }, { status: res.status === 429 ? 429 : 502 });
  }
  const text = json?.candidates?.[0]?.content?.parts?.filter((p) => p.text && !p.thought).map((p) => p.text).join("") ?? "";
  let raw: { stops?: { n?: number; stand_xy?: number[]; look_xy?: number[]; sees?: string }[] };
  try { raw = JSON.parse(text); } catch { return Response.json({ error: "The walk planner's answer could not be read." }, { status: 502 }); }
  const ok = (p?: number[]) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v));
  const c01 = (v: number) => Math.min(1, Math.max(0, v / 1000));
  const out: WalkPlanStop[] = (raw.stops ?? [])
    .filter((s) => Number.isInteger(s.n) && ok(s.stand_xy) && ok(s.look_xy))
    .map((s) => ({ n: s.n!, stand: [c01(s.stand_xy![0]), c01(s.stand_xy![1])], look: [c01(s.look_xy![0]), c01(s.look_xy![1])], sees: String(s.sees ?? "").slice(0, 600) }));
  return Response.json({ stops: out, model: MODEL() });
}
