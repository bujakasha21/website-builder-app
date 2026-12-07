# Clean plan from CAD PDFs – design

Date: 2026-12-07 · Status: draft for Davor's approval (builder check done; answers on place and legend from Davor) · Spike: `~/plan-spike` (scripts in `~/plan-spike/scripts`)

## Why

Architects send execution plans ("Ausführung", 1:50) full of hatching, dimensions, red/yellow renovation colours, notes and the plan head. Davor wants the app to turn such a plan into a clear, exact floor plan: walls, doors, windows and every room exactly as drawn, everything not needed removed. Two readers:

- **the designer**, who opens it in Illustrator or Affinity and finishes it, so it must be a clean, layered vector file;
- **the client**, who must read the whole floor at a glance: which flat is which, rooms, m².

Most of these PDFs are exported from CAD (Archicad here) and are vectors, not pictures. Reading the vectors gives the geometry exactly, with no AI guessing. Today the app throws that away: `planFromFile` rasterises the PDF and detects walls from pixels.

## Goals

- Upload a vector CAD PDF in **Floor plans (`/studio`, main menu)** → within a few seconds a clean plan of the **whole floor** in the look Davor picked ("Wohnungen": each flat in its own pastel colour, shared spaces grey, legend per flat in the Swiss way, e.g. "Wohnung 23 · 4.5 Zi · 96.8 m²").
- Geometry is copied 1:1 from the PDF (walls, windows, doors with swings, kitchens, bathrooms, stairs, balconies, furniture). Nothing is redrawn or approximated except the floor fills.
- Room names and m² are the architect's printed values, moved into their room when the architect drew the stamp outside the building.
- Every flat recognised: rooms grouped by room number prefix (21.x, 22.x, 23.x); spaces without a stamp that border one flat join it; the stair hall stays shared.
- **Download SVG**: layered, at 1:50 paper size in mm, text kept as text, so Illustrator saves it as .ai and Affinity as .afdesign.
- Runs fully in the browser (pdf.js is already in the app); the plan never leaves the computer; no API cost.

## Non-goals (this round)

- Scanned / raster plans: they keep the current path (detector, Studio, Gemini renders).
- Writing .ai or .afdesign directly (.afdesign is a closed format; both programs open the SVG).
- Dimensions (Kote) on the clean plan, a north arrow, logo or plan head.
- Balconies assigned to flats, other floors of the same building, flats cut out as separate sheets.
- Editing the clean plan inside the app (the designer edits the SVG).
- Replacing the existing 2D/3D/360°/walk-through views in `/studio`; they keep working from the raster page as today (feeding the clean plan to the Gemini 2D is a later step).
- The project Floor plans page (`/p/<id>/plans`), the brochure and the published site: not touched this round.

## Anti-goals (a failure even if it "works")

- A wall, window or door that is not where the architect drew it, or one that is missing.
- A room labelled with the wrong name or m², or a room put into the wrong flat, shown without warning.
- A slow upload: the page must not freeze; long steps show progress.

## Approaches considered

1. **In the browser, in Floor plans (`/studio`) – chosen by Davor.** Vector reading with pdf.js (already used by `rasterPdf`), room finding on an offscreen canvas, result stored in the studio session in IndexedDB. Fast, free, private, works offline. (The project Floor plans page was the other place considered; Davor picked `/studio`, where he already uploads plans.)
2. On a server route (Node). Same code, but the plan travels to the server; no gain, more to run on Vercel.
3. A separate tool for designers outside the app. Quick, but the client never sees it in the product.

## How it works (proven in the spike on `250904 403 Ausführung Grundrisse 1.OG_50.pdf`)

1. **Is it a vector CAD plan?** First page, read as vectors: at least ~20 wall cuts are found (rule in step 3, which works with or without layers) and the text layer has room stamps. If not → no clean plan, today's path unchanged, and the Plan view says "This PDF is a picture or has no CAD walls; the clean plan works with CAD exports (Archicad …)". *(builder's call)*
2. **Read everything with its layer.** Walk pdf.js's operator list keeping the transform, colours, line width, alpha and the optional-content layer (OCG) of each path; read the text with its position and size. Coordinates in page points (y down). The scale is read from the plan's "1:50" / "1:100" text, else taken from printed m²; at 1:50, 1 pt = 17.64 mm in reality. All thresholds are defined in metres and converted with the scale. *(builder's call)*
3. **Sort into roles.** Layer names map to roles by keywords (Archicad numbering and German/English words): walls (Aussenwände, Innenwände, Trennwände, Dämmung, wall), fittings (Plangrafiken, Sanitär, Küche), furniture (Möbel), stairs, drop (Bemassung, Beschriftung, Plankopf, Legende, Kataster, Abbildungen, Bodenbeläge hatch). PDFs without layers fall back to style rules (below), which also run on layered ones.
   - Wall cut = filled polygon in a wall layer that has hatch lines inside it; hatch = thin straight line whose midpoint lies inside such a polygon. Wall cuts are drawn solid; hatch is dropped; all other wall-layer lines (windows, sills, door leaves and arcs) are kept thin.
   - Things a layer holds by mistake are rescued by position: e.g. Archicad put the stairs on "800 Plankopf"; plan-head paths that lie inside the building are kept as stairs.
   - Renovation colours (red new, yellow demolition) become neutral; demolition (yellow) is dropped.
4. **Rooms.** Rasterise wall cuts + window/door lines at 1 px = 1 pt, close door openings (box closing, radius ≈ 0.46 m), label the enclosed regions, drop the outside, grow each room back into its door openings, merge small pockets behind door leaves into the room they open into, trace each region into a polygon (floor fill, Douglas–Peucker).
5. **Stamps.** Find names (Zimmer, Küche, Essen, Gang, Wc/Du, Wohnen / Essen, Bad, Reduit …) with their number and "m²" text nearby. A stamp inside a room belongs to it. A stamp drawn outside the building: bathroom names → nearest small room with sanitary fittings; Küche → the room with a hob (four small circles); others → the room already holding a stamp of the same flat. Labels are placed on a free spot (no furniture, clear of walls), Küche near the hob, Essen near the table, Gang near the entrance.
6. **Flats.** Flat = room number prefix. A space without a stamp bordering exactly one flat joins it; bordering several (stair hall) → shared.
   - Legend, Swiss way (Davor's choice): rooms = every Zimmer + 1 for the living area (Wohnen, Essen, Wohnen / Essen together count 1) + 0.5 for the kitchen → e.g. 23: 3 Zimmer + Essen + Küche = 4.5 Zi; 22: 1 Zimmer + Wohnen / Essen + kitchen in it = 2.5 Zi. m² = sum of the printed room areas of the flat, without balconies, terraces and loggias.
7. **Draw** the SVG in the "Wohnungen" look, at the plan's own scale (a 1:100 plan gives a 1:100 SVG; the title says the scale) *(builder's call)*, with named top-level groups (layers): Hintergrund, Boeden (one path per room with `data-wohnung`), Balkone, Treppe, Moebel, Einbauten-Sanitaer-Kueche, Fenster-Tueren, Waende, Raeume-Text (one group per room), Legende. Width/height in mm = paper size at 1:50.
8. **Check.** Compare measured room areas with printed ones; a room off by more than 15 %, a stamp that found no room, or a flat without any room is listed as a warning next to the plan (the spike measured 5–8 % less than printed, normal for finished vs. raw dimensions). The clean plan is still shown and stored with its warnings. *(builder's call)*

## In the app (`/studio`)

- On upload (`onFile` in `src/app/studio/page.tsx`): the raster page is made as today; for a PDF the clean plan runs too, with progress steps ("Reading the layers", "Finding the rooms", "Recognising the flats", "Drawing"), async on the main thread in small chunks (no Web Worker this round). The result goes into the session: `Session.vector = { svg, scale, flats: [{ id, color, rooms: number /* 4.5 */, m2 }], rooms: [{ num, name, m2Printed, m2Measured, flat }], warnings, crop }`. Nothing is sent to a server and nothing costs money; Gemini renders still run only when asked, as today.
- The crop (step 2, cutting the plan out of the sheet) is pre-filled with the building's box from the vectors, so the plan head is already left out.
- View switch: **Plan · 2D · 3D** – "Plan" is new and first when `vector` exists, and is shown first after a CAD upload. It shows the clean SVG (zoomable like the other pictures), a compare handle against the architect's page, the flats legend, warnings if any, and **Download SVG** and **Download PNG** (file name from the plan name).
- Sessions saved before this change have no `vector`: the Plan view offers "Upload the PDF again to get the clean plan" (the session keeps only the rendered page, not the PDF).

## Code layout

`src/lib/floorplan/vector/` – `extract.ts` (operator list → paths/texts), `roles.ts` (layer keywords, hatch/wall rules, rescue by position), `rooms.ts` (closing, labelling, growing, pockets, tracing), `stamps.ts` (finding, assigning, placing), `flats.ts`, `svg.ts` (the look), `index.ts` (`cleanPlanFromPdf(data, onStep)`). Canvas access goes through one small function so tests in Node can pass `@napi-rs/canvas`.

## Testing

- Unit tests (vitest) for the pure parts: hatch detection, stamp parsing, flat assignment, door-pocket merge, polygon tracing, layer keyword mapping.
- One end-to-end test on the Archicad sample: 16 stamps, 3 flats (21: 4.5 Zi, 22: 2.5 Zi, 23: 4.5 Zi) + 1 shared, each stamp in the expected room, SVG has the named layers, no warnings. The sample is a real client's plan (owner name and address on it) and the repo is public, so it is **not committed**: the test reads it from a git-ignored folder (`test-fixtures/`) and is skipped when the file is missing. *(builder's call)*
- In the browser: upload the sample in `/studio`, check the Plan view at 1440, 768 and 390 px, download the SVG and open it (layers, text). Davor's own studio session is not overwritten without asking (the studio holds one session; test with his OK or restore his session afterwards).
- Davor watches the build live in the preview (Floor plans page on the dev server).

## Left to the builder

Exact keyword lists, thresholds (closing radius, pocket size, label search), pastel palette for more than three flats, progress wording, where the warnings sit in the Plan tab, and whether the work runs in idle chunks to keep the page responsive.

## Open for later

Balconies per flat, dimensions on demand, flats as separate sheets, other floors/buildings, other CAD programs' layer names (Vectorworks, Allplan) once we have their PDFs, PDF/PNG export next to SVG, PDFs without layers (CAD walls but no named layers: legend hatch samples read as walls and the plan head lands in the plan, so today the Plan view says the PDF needs a layered CAD export instead of drawing it).
