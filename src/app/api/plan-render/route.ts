/**
 * Floor plan → marketing renders, the way nestermind.studio does it: an image model redraws the architect's plan.
 * Step 1 turns the CAD drawing into a coloured 2D plan (furnished or empty); step 2 turns that 2D plan into a 3D
 * dollhouse render, so the 3D keeps the geometry the 2D already fixed. A correction sends the current picture back
 * with one instruction. The key stays on the server (GEMINI_API_KEY in .env.local).
 */
import { styleById } from "@/lib/floorplan/styles";

const KEY = () => process.env.GEMINI_API_KEY ?? "";
const MODEL = () => process.env.GEMINI_PLAN_MODEL || "gemini-3-pro-image";

export type PlanRenderMode = "2d-furn" | "2d-empty" | "3d-furn" | "3d-empty" | "photo-furn" | "photo-empty" | "angle-furn" | "angle-empty" | "walk-furn" | "walk-empty" | "fix";
const MODES: PlanRenderMode[] = ["2d-furn", "2d-empty", "3d-furn", "3d-empty", "photo-furn", "photo-empty", "angle-furn", "angle-empty", "walk-furn", "walk-empty", "fix"];

/** one stop of the live walk-through, as the studio sends it */
export type WalkShot = { name: string; area?: string | null; step: number; total: number; sees?: string; outdoor?: boolean; small?: boolean; prev?: string | null };

/**
 * The live walk-through: one photo from INSIDE the apartment, at a person's eye height, made from the finished 3D.
 * Picture 1 is the 3D with a red camera marker (where the visitor stands and looks); picture 2 the architect's plan
 * (the truth for openings); picture 3, when sent, a finished room of the walk that this one must match exactly.
 */
function walkPrompt(empty: boolean, styleText: string, look: string, w: WalkShot, match: boolean) {
  const lens = w.small ? "20 mm" : "24 mm";
  const room = `${w.name}${w.area ? ` (${w.area})` : ""}`;
  const contents = empty
    ? "The apartment is EMPTY: no loose furniture, rugs or decoration; only what is built in and shown in picture 1 (kitchen units with hob and sink, sanitary fixtures, built-in wardrobes)."
    : `Every object of this room in picture 1 is in the photo, in the same place, size, shape, colour and material: nothing is added, removed, moved or swapped with another room. Interior style: ${styleText}.${look} ${TV}`;
  return [
    `You are an architectural photographer making a LIVE WALK-THROUGH of one apartment for a premium Swiss real-estate brochure. This is photo ${w.step} of ${w.total}: ${room}${w.prev ? `, entered from the ${w.prev}` : ""}. Take ONE real photograph from INSIDE the apartment, as a person standing in it sees it.`,
    "PICTURE 1 is the finished 3D model of THIS apartment seen from above. A red camera marker is drawn on it: the red dot is exactly where the person stands, the red cone shows where they look. The marker is only a guide: never draw it, never draw any red dot, cone, arrow or line.",
    "PICTURE 2 is the architect's floor plan: the ONLY truth for walls, windows, glass doors and doors. An opening exists only where it draws one, at the same place and width; every other wall is solid without any window.",
    ...(match ? ["PICTURE 3 is a finished photo of ANOTHER room of this same apartment. Everything both photos share must be IDENTICAL: floor material and its colour, wall colour, ceiling, door leaves, window and glass-door frames, wood tones, fabrics and colours of the furniture, the plants and pots, the light and the colour grading. If picture 3 shows part of this room through an opening, it looks the same here."] : []),
    `WHAT THE PHOTO SHOWS (planned on picture 1, it must hold): ${w.sees || "the room as seen from the marker, looking along the cone, with its furniture and fixtures in view"}.`,
    `CAMERA: a person standing at the red dot holds the camera at eye height, exactly 1.70 m above the floor, level, looking along the red cone. Full-frame camera with a ${lens} rectilinear lens at f/8: everything sharp, all vertical lines perfectly vertical and parallel (two-point perspective, no tilt, no fisheye, no wide-angle bending). The floor is seen in perspective from standing height; table tops and kitchen counters are seen slightly from above, never from above like a plan. Never a top-down, bird's-eye or dollhouse view.`,
    "TRUE HUMAN SCALE: ceiling about 2.50 m high, flat and white; doors 2.0–2.1 m high and 0.8–0.9 m wide; kitchen counter 0.9 m high; dining table 0.75 m; sofa seat 0.45 m with backrest 0.8 m; bed 0.5 m; washbasin 0.85 m; bathtub 0.55 m. The room keeps the size and proportions it has in picture 1 and its area as given; nothing looks bigger, smaller or stretched.",
    contents,
    w.outdoor
      ? "OUTSIDE: this is the terrace or balcony. Real decking boards, the frameless glass railing with a slim top rail, real plants in their pots. Beyond the railing a soft open sky and distant out-of-focus treetops; never invent neighbouring buildings, streets or a view close by. The facade of the apartment with its glass doors exactly as in picture 1 and picture 2, the interior visible through the glass with real reflections."
      : "WALLS AND LIGHT: complete rooms with real walls, ceiling and skirting; no cut walls. Real oak parquet with grain and plank joints, large-format tiles with fine grout in wet rooms, warm off-white matte walls, slim anthracite frames with real glass, open door leaves with handles and visible thickness.",
    w.outdoor
      ? "LIGHT: warm late-afternoon sun, physically correct, soft long shadows of the plants and railing on the decking."
      : "LIGHT: natural daylight from the windows and glass doors that picture 2 shows for this room, physically correct global illumination, soft contact shadows, gentle bounce light; a room without a window (bathroom, toilet, hall) is lit by small flush ceiling downlights and a light over the mirror. No light source that is not there.",
    "Photorealistic interior photography as in an architecture magazine, true colours, natural white balance, slight film-like tonal richness. NO text, NO labels, NO numbers, NO people, NO marker. NOT a render look, NOT an illustration, NOT plastic CGI.",
  ].join("\n\n");
}

/** second 3D pass: the drawn-looking dollhouse becomes a photo of a built model, same camera and geometry */
function photoPrompt(empty: boolean, styleText: string) {
  const furniture = empty
    ? "FURNITURE: the apartment is EMPTY, keep it empty: only the built-in kitchen (matte handleless fronts, stone countertop, built-in hob and sink), the sanitary fixtures (white ceramic, glass shower screen with real reflections, chrome fittings) and built-in wardrobes that the input shows. No loose furniture, rugs, plants or decoration."
    : "FURNITURE: real contemporary designer furniture as photographed in an interior magazine, with true proportions, real fabrics (boucle, linen, wool), visible stitching and cushion creases, solid oak and walnut wood, brushed metal legs. A linen-covered bed with a slightly rumpled duvet and throw pillows, a deep sofa with a wool throw, a round oak dining table with upholstered chairs, a wool rug with real pile, ceramic vases, books, a few real green plants in stone pots. Kitchen with matte handleless fronts, a stone countertop, a built-in hob and sink. Bathroom with white ceramic sanitary ware, a glass shower screen with real reflections, chrome fittings, folded towels.";
  return [
    "Turn this 3D floor plan render into a photorealistic architectural cutaway photograph, indistinguishable from a real photo of a built apartment model shot by a professional interior photographer for a premium Swiss real-estate brochure.",
    "KEEP EXACTLY: the camera angle, the perspective, the framing and the position of the apartment in the picture; every wall, door, window, room size and room position; where each piece of furniture, the kitchen and the sanitary fixtures stand. Do not add, remove, move or resize any wall, door, window or room.",
    "REMOVE everything that looks drawn: no black or dark outlines, no black wall caps, no line-art edges, no hatching, no flat colour fills, no door swing arcs, no text, no labels, no area numbers, no dimension lines. Edges are defined only by light, shadow and material, never by lines.",
    "WALLS: real walls about 2.5 m high, cut horizontally at about 1.2 m. The cut top of each wall shows its real section: smooth white plaster on both faces with a thin light-grey concrete or brick core, slightly matte, with soft bevelled edges catching the light. Interior wall faces in warm off-white matte paint with subtle real-world variation. Outer walls thicker than inner walls, as drawn.",
    "FLOORS: real materials with true texture and scale. Natural oak parquet with visible grain, plank joints and a soft satin sheen. Large-format light grey porcelain tiles with fine grout lines in bathrooms. Terrace in weathered grey composite or wooden decking with visible boards and gaps.",
    furniture,
    ...(empty ? [] : [`INTERIOR STYLE: furniture, fabrics and decoration in this style: ${styleText}.`]),
    "WINDOWS AND DOORS: slim anthracite aluminium frames with real glass that reflects and refracts. Door leaves stand open, as real doors with handles and visible thickness. The terrace railing is real frameless glass with subtle green-edged reflections and a slim metal top rail.",
    "LIGHT AND CAMERA: soft natural late-morning daylight from the upper left, coming through the windows and over the cut walls; physically correct global illumination, soft contact shadows under every object, ambient occlusion in corners, gentle light bounce from the floors onto the walls. Shot with a full-frame camera and a 50 mm lens at f/8: everything sharp, natural colour, true white balance, slight film-like tonal richness, no over-saturation.",
    "BACKGROUND: the model stands on a seamless soft warm-grey studio floor with a soft realistic shadow under it, like a physical architectural model photographed in a studio.",
    "QUALITY: ultra-detailed 8K photorealism, ray-traced, Corona/V-Ray quality, premium real-estate marketing. NOT an illustration, NOT a drawing, NOT a cartoon, NOT a sketch, NOT a plastic CGI look.",
  ].join("\n\n");
}

const KEEP = [
  "Keep the floor plan geometry EXACTLY as in the input picture: the same outer outline, the same wall positions and thicknesses,",
  "the same windows, the same doors with the same swing directions, the same room sizes and proportions, balconies and loggias where they are.",
  "Do not add, remove, move or merge any wall, door, window or room.",
  "Windows, glass doors and doors ONLY where the architect's plan draws them, with the same width and position; every other stretch of wall is solid plain wall without any window, glass or opening. Never add a window to make a room brighter or a wall look nicer.",
  "Keep every room label and area exactly as written in the input (for example “2.A45.01 Wohnen/Essen 32.57 m²”), inside the same room, legible.",
].join(" ");

const MATERIALS = [
  "Floors follow the plan's material notes when it has them: oak parquet (Parkett) in living rooms and bedrooms, light grey 60×60 ceramic tiles (Keramik, Platten) in bathrooms, showers and WC,",
  "warm light grey anhydrite or screed (Anhydrit) in hall, corridor and storage, wooden or stone deck on balconies and loggias. Without notes use parquet in living areas and tiles in wet rooms.",
].join(" ");

const furniture = (look: string) => [
  `Furnish it in this interior style: ${look}.`,
  "living room with sofa, rug, coffee table, armchair and TV sideboard; dining table with chairs near the kitchen; keep the kitchen counter, hob and sink where they are drawn;",
  "bedrooms with a bed sized to the room, nightstands and a wardrobe; sanitary fixtures exactly where drawn (bathtub, shower, toilet, washbasin, washer/dryer);",
  "balcony or loggia with a small outdoor table, chairs and a plant. Furniture never blocks a door or a door swing.",
].join(" ");

const SHEET = "If the input is a whole plan sheet, draw only the floor plan itself: leave out title block, legend, area table, stamps and revision notes.";

/** the 2D is a graphic plan, so it never looks like the 3D: flat fills, symbols, no photo textures or shadows */
const FLAT = "Graphic flat style of a premium architect's marketing plan: flat colour fills only, no photographic textures, no cast shadows, no perspective, no 3D effect at all. Floors as soft flat tints (warm light oak tone with faint thin plank lines in living rooms and bedrooms, pale grey with a thin tile grid in wet rooms, a light warm grey for decks). Furniture and fixtures as clean simplified top-view symbols with thin dark outlines in the muted colours of the style.";

/** image models invent wrong numbers in measurements and small print, so the renders carry none of it */
const NO_SMALL_PRINT = "Do NOT draw dimension chains, measurement lines, grid axes, height marks or small material notes (such as “Parkett”, “Keramik”); the only text in the picture is the room labels with their areas.";

/** image models draw a TV seen from above as a thin black bar: it is spelled out so it reads as a TV */
const TV = "The TV is a large 65-inch flat screen standing UPRIGHT on its low sideboard against the wall, facing the sofa, about 1.45 m wide and 0.85 m tall, its glossy dark screen clearly visible with soft reflections; never lying flat and never reduced to a thin black bar.";

/**
 * The 4 showcase views, all made from the one finished 3D render so the flat is the same in every picture. The input
 * is that 3D turned and foreshortened to one corner (the camera), plus the 3D straight from above (what stands where,
 * true shapes and colours); views 2–4 also get the first finished view, which they must match object for object.
 * No text in the picture: the room names and sizes are laid over it afterwards, crisp.
 */
function anglePrompt(empty: boolean, styleText: string, look: string, match: boolean, layout = "") {
  const what = empty
    ? "The apartment is EMPTY: no loose furniture, only the kitchen, sanitary fixtures, washer/dryer and built-in wardrobes the 3D render shows, so the buyer sees the bare rooms, floors and light."
    : `The rooms are furnished exactly as in the 3D render, in this interior style: ${styleText}. EVERY object of the 3D render appears in its room, nothing is left out and nothing is added: sofa, armchairs, coffee table, rugs, dining table with every chair, beds, nightstands, wardrobes, kitchen units with hob, sink and fridge, bathtub or shower, toilet, washbasin, washer, every plant and the outdoor furniture. ${TV}`;
  return [
    "You are an architectural visualiser for a premium Swiss real-estate brochure. Photograph this finished 3D apartment model from one corner, as a photorealistic cutaway photo of the built apartment, like a physical architectural model shot by a professional interior photographer.",
    "PICTURE 1 is the floor plan ALREADY laid out at the final camera angle: turned to one corner and foreshortened as seen from about 58° above. It shows where every wall, room and object stands from this corner. Keep EXACTLY this camera angle, this framing and where every room sits: a room at the left of picture 1 is at the left of your photo, a room at the back is at the back. Never turn it back to a top-down view or to the front view of picture 2. Raise every wall straight up (vertical in the picture). The whole apartment stays in the picture.",
    ...(layout ? [`WHERE EACH ROOM IS IN YOUR PHOTO (read from picture 1, it must hold): ${layout}.`] : []),
    "PICTURE 2 is the finished 3D render of THIS SAME flat, seen from the front, so from a DIFFERENT side than your photo: never copy its orientation or where its rooms sit in the frame, only the objects themselves. WHERE each piece stands comes ONLY from picture 1: every bed, sofa, TV, table and kitchen unit goes exactly where picture 1 draws it, in that room; never swap furniture between rooms. It is the truth for how everything looks: every piece of furniture, its colour, fabric and material, the floors, plants, rugs, lamps and decoration. Copy it exactly, object for object. Picture 1 is squashed by the camera angle, so round things look oval and plants look flat there: build every object at its TRUE 3D proportions, round pots round, plants full, tall and upright, never flattened.",
    "PICTURE 3 is the architect's original floor plan. It is the ONLY truth for the walls, windows, glass doors and doors: an opening exists only where this plan draws one, at the same place and width. Where the plan shows a solid wall, the photo shows a solid wall without any window. If picture 1 or 2 shows an opening that is not in this plan, leave it out.",
    ...(match ? ["PICTURE 4 is a finished photo of THE SAME apartment from another corner. This is one and the same flat, so everything must be IDENTICAL to picture 4: the same furniture pieces, the same colours and fabrics, the same floor and wall materials, the same plants and pots, the same rugs, cushions, lamps and decoration, the same wall height and the same light and studio floor. Only the camera corner is different (its windows follow picture 3)."] : []),
    "WALLS: real room walls cut at about 1.6 m, so the rooms feel enclosed and real. The walls on the two sides facing the camera are cut low, at about 0.4 m, like a sill, so nothing behind them is hidden. Every room, every piece of furniture, the kitchen, the bathroom fixtures, the windows and the terrace stay clearly visible from this corner; no wall hides a room or an object.",
    KEEP.replace(/ Keep every room label.*$/, ""),
    "Real materials only, edges defined by light and shadow, never by lines: cut wall tops in white plaster with a soft bevel, warm off-white matte walls, the floors of the 3D render with real texture, slim anthracite window frames with real glass, open door leaves with handles, frameless glass balustrades.",
    what + look,
    "Soft natural late-morning daylight from the upper left, physically correct global illumination, soft contact shadows, ambient occlusion. 50 mm full-frame look at f/8, everything sharp, true colours. The model stands on a seamless warm-grey studio floor with a soft shadow.",
    "NO text at all in the picture: no room labels, no areas, no numbers, no dimension lines, no door swing arcs, no outlines. Ultra-detailed photorealism, NOT an illustration or a plastic CGI look.",
  ].join("\n\n");
}

function prompt(mode: PlanRenderMode, fix: string, style: string, styleId: string, refCount = 0, walk?: WalkShot) {
  const match = refCount > 2; // showcase: the 3D (the look), the architect's plan, and a finished view to match
  const plan = mode.startsWith("3d") && refCount > 0
    ? " A SECOND picture is the architect's original plan: it is the ONLY truth for walls, windows, glass doors and doors. An opening exists only where it draws one; every other wall is solid, without any window."
    : "";
  const styleText = styleById(styleId).prompt;
  const look = style ? ` Style wish from the user: ${style}.` : "";
  const FURNITURE = furniture(styleText);
  switch (mode) {
    case "2d-furn":
      return `You are an architectural visualiser for Swiss real-estate marketing. Redraw this floor plan as a clean, beautiful, coloured 2D marketing floor plan seen strictly from above (orthographic, no perspective). ${SHEET} ${KEEP} Load-bearing walls solid near-black, light partition walls dark grey, windows as thin light double lines in the wall, door swings as thin arcs. ${MATERIALS} ${FURNITURE}${look} ${FLAT} ${NO_SMALL_PRINT} White background, crisp lines, high-end brochure quality.`;
    case "2d-empty":
      return `You are an architectural visualiser for Swiss real-estate marketing. Redraw this floor plan as a clean coloured 2D marketing floor plan seen strictly from above (orthographic, no perspective), WITHOUT loose furniture: keep only what is built in and drawn (kitchen counter, sanitary fixtures, washer/dryer, built-in wardrobes). ${SHEET} ${KEEP} ${NO_SMALL_PRINT} Load-bearing walls solid near-black, light partition walls dark grey, door swings as thin arcs. ${MATERIALS}${look} ${FLAT} White background, crisp lines, high-end brochure quality.`;
    case "3d-furn":
    case "3d-empty": {
      const what = mode === "3d-furn"
        ? `Every piece of furniture in the input appears in the render, in the same place and size: sofa, armchairs, coffee table, TV and TV sideboard, rugs, dining table with every chair, beds, nightstands, wardrobes, kitchen, bathroom fixtures, plants and outdoor furniture. Nothing is left out. Rendered as real furniture in this interior style: ${styleText}. Plants are full, upright and leafy.`
        : "The apartment is EMPTY: no loose furniture, only the kitchen, sanitary fixtures, washer/dryer and built-in wardrobes that the input shows.";
      return [
        "You are an architectural visualiser for a premium Swiss real-estate brochure. Turn this floor plan into a photorealistic 3D dollhouse render of the built apartment: a physical architectural model photographed from the front.",
        "The input is the plan ALREADY laid out at the final camera: seen from the front, the bottom edge of the plan nearest to the viewer, from about 52° above. Keep EXACTLY this camera, this framing and where every room sits; never turn it into a top-down view and never rotate it. Raise every wall straight up (vertical in the picture) so the inner faces of the walls are visible and the apartment clearly reads as a 3D model with depth.",
        `WALLS: cut at about 1.6 m with white plaster tops and a soft bevel, outer walls thicker as drawn. The walls along the front (bottom) edge are cut low, at about 0.4 m like a sill, so nothing behind them is hidden; every room, piece of furniture, the kitchen, bathroom fixtures and the terrace stay clearly visible.${plan}`,
        KEEP.replace(/ Keep every room label.*$/, ""),
        what + (mode === "3d-furn" ? ` ${TV}` : "") + look,
        "Real materials, edges defined only by light, shadow and material: oak parquet with grain, light grey porcelain tiles in wet rooms, wooden decking on terraces and balconies with a frameless glass balustrade, slim anthracite window frames with real glass, open door leaves with handles.",
        "Soft natural late-morning daylight from the upper left, physically correct global illumination, soft contact shadows, ambient occlusion. The model stands on a seamless warm-grey studio floor with a soft shadow. 50 mm full-frame look at f/8, true colours.",
        "NO text at all: no room labels, no areas, no numbers, no dimension lines, no door swing arcs, no outlines. Photoreal, NOT an illustration or a plastic CGI look.",
      ].join("\n\n");
    }
    case "photo-furn":
    case "photo-empty":
      return photoPrompt(mode === "photo-empty", styleText);
    case "angle-furn":
    case "angle-empty":
      return anglePrompt(mode === "angle-empty", styleText, look, match, fix);
    case "walk-furn":
    case "walk-empty":
      return walkPrompt(mode === "walk-empty", styleText, look, walk ?? { name: "Room", step: 1, total: 1 }, refCount > 1);
    case "fix":
      return `This is a floor plan render. Apply exactly this correction and nothing else: “${fix}”. Everything not named in the correction stays identical: geometry, walls, doors, windows, labels, areas, materials, furniture, camera and style. ${NO_SMALL_PRINT}`;
  }
}

/** the walk stop as sent by the browser, trimmed to plain short text */
function walkOf(w?: Partial<WalkShot>): WalkShot | undefined {
  if (!w) return undefined;
  const t = (v: unknown, n: number) => String(v ?? "").replace(/[“”"\n\r]/g, " ").slice(0, n).trim();
  const num = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 50 ? (v as number) : d);
  return { name: t(w.name, 60) || "Room", area: w.area ? t(w.area, 20) : null, step: num(w.step, 1), total: num(w.total, 1), sees: t(w.sees, 700), outdoor: !!w.outdoor, small: !!w.small, prev: w.prev ? t(w.prev, 60) : null };
}

/** Gemini only takes a few fixed aspect ratios: pick the one closest to the input picture */
const RATIOS: [string, number][] = [["1:1", 1], ["4:3", 4 / 3], ["3:4", 3 / 4], ["3:2", 1.5], ["2:3", 2 / 3], ["16:9", 16 / 9], ["9:16", 9 / 16], ["5:4", 1.25], ["4:5", 0.8], ["21:9", 21 / 9]];
const ratioFor = (r: number) => RATIOS.reduce((b, c) => (Math.abs(Math.log(c[1] / r)) < Math.abs(Math.log(b[1] / r)) ? c : b))[0];

export async function GET() {
  return Response.json({ available: !!KEY(), model: MODEL() });
}

export async function POST(req: Request) {
  if (!KEY()) return Response.json({ error: "No image model is connected. Add GEMINI_API_KEY to .env.local and restart the server." }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { image?: string; refs?: string[]; mode?: PlanRenderMode; fix?: string; style?: string; styleId?: string; ratio?: number; walk?: Partial<WalkShot> };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(body.image ?? "");
  if (!m) return Response.json({ error: "The picture could not be read." }, { status: 400 });
  if (m[2].length > 14 * 1024 * 1024) return Response.json({ error: "The picture is too large." }, { status: 413 });
  // extra pictures: the architect's plan (3D), or for the showcase the 3D from above, the plan and a finished view to match
  const refs = (Array.isArray(body.refs) ? body.refs : []).slice(0, 3).map((r) => /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(r)));
  if (refs.some((r) => !r)) return Response.json({ error: "A reference picture could not be read." }, { status: 400 });
  if (refs.some((r) => r![2].length > 10 * 1024 * 1024)) return Response.json({ error: "A reference picture is too large." }, { status: 413 });
  const mode = body.mode ?? "2d-furn";
  if (!MODES.includes(mode)) return Response.json({ error: "Unknown render type." }, { status: 400 });
  const fix = String(body.fix ?? "").replace(/[“”"]/g, "'").slice(0, 1200).trim();
  if (mode === "fix" && !fix) return Response.json({ error: "Write what should change." }, { status: 400 });
  const style = String(body.style ?? "").replace(/[“”"]/g, "'").slice(0, 200).trim();
  const ratio = Number(body.ratio) > 0 ? Number(body.ratio) : 4 / 3;

  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": KEY() },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: m[1], data: m[2] } }, ...refs.map((r) => ({ inlineData: { mimeType: r![1], data: r![2] } })), { text: prompt(mode, fix, style, String(body.styleId ?? ""), refs.length, walkOf(body.walk)) }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ratioFor(ratio), imageSize: process.env.GEMINI_IMAGE_SIZE || "2K" } },
      }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch {
    return Response.json({ error: "The image model did not answer in time. Try again." }, { status: 504 });
  }
  const json = (await res.json().catch(() => null)) as { error?: { message?: string }; candidates?: { finishReason?: string; content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[] } | null;
  if (!res.ok) {
    if (res.status === 429) {
      const free = /free.tier/i.test(json?.error?.message ?? "");
      return Response.json({ error: free ? "Google does not offer image models on the free plan. Turn on billing for the key's project in Google AI Studio, then try again." : "Google's limit for this key is used up for now. Wait a minute and try again." }, { status: 429 });
    }
    const why = (json?.error?.message ?? `HTTP ${res.status}`).split("\n")[0].slice(0, 240);
    return Response.json({ error: `The image model refused: ${why}${res.status === 404 ? ` Check GEMINI_PLAN_MODEL (now “${MODEL()}”).` : ""}` }, { status: 502 });
  }
  const part = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
  if (!part?.data) return Response.json({ error: `The image model returned no picture${json?.candidates?.[0]?.finishReason ? ` (${json.candidates[0].finishReason})` : ""}.` }, { status: 502 });
  return Response.json({ image: `data:${part.mimeType ?? "image/png"};base64,${part.data}`, model: MODEL() });
}
