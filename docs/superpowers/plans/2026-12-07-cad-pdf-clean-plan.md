# Clean plan from CAD PDFs – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Uploading a vector CAD PDF in Floor plans (`/studio`) gives, in the browser and for free, an exact clean whole-floor plan in the "Wohnungen" look with flats, a Swiss legend and SVG/PNG download.

**Architecture:** A pure pipeline in `src/lib/floorplan/vector/` (extract → roles → rooms → stamps → flats → svg) ported from the spike in `~/plan-spike/scripts`, with the only canvas access behind a `CanvasFactory` parameter so Node tests can pass `@napi-rs/canvas`. The studio page runs it on upload, stores the result in the session and shows it in a `CleanPlan` component.

**Tech Stack:** TypeScript, pdfjs-dist 6.5 (operator list + text content with marked content), Canvas 2D / Path2D, Next 16 client component, Vitest (node env).

**Spec:** `docs/superpowers/specs/2026-12-07-cad-pdf-clean-plan-design.md`

## Global Constraints

- Runs only in the browser; nothing is sent to a server, no API calls, no cost.
- Thresholds are in metres, converted with the plan's scale (`1:50` → 1 pt = 0.01764 m; read "1:NN" from the text, else from printed m²).
- SVG at the plan's own scale, width/height in mm, named top-level groups: `Hintergrund, Boeden, Balkone, Treppe, Moebel, Einbauten-Sanitaer-Kueche, Fenster-Tueren, Waende, Raeume-Text, Legende`; text stays `<text>`.
- Look "Wohnungen": walls `#2b2b2b`, lines `#555`, furniture `#b5b5b5`, balcony slab `#ebebeb`, shared floor `#ececec`, flat pastels in order `#d9e6f6, #d7eedb, #f8e6c8, #f3dbe6, #e6e0f5, #fbefc4` (cycled), font `Avenir Next, Avenir, Helvetica Neue, sans-serif`.
- Legend text: `Wohnung {id} · {rooms} Zi · {m2} m²` (rooms with one decimal only when .5, m² one decimal).
- Swiss rooms = count(Zimmer) + 1 if the flat has a living area (Wohnen / Essen / Wohnzimmer, together 1) + 0.5 if it has a kitchen (Küche stamp or a hob in its rooms). m² = sum of printed areas of the flat, without Balkon/Terrasse/Loggia/Sitzplatz.
- Warning when a room's measured area differs from the printed one by more than 15 %, a stamp finds no room, or a flat has no room. The plan is still shown.
- The real sample PDF is never committed: tests read `test-fixtures/archicad-1og.pdf` (git-ignored) and skip when it is missing.
- Commit on `upgrade/foundation`, staging only the files of the task (`git add <paths>`); never `src/components/plan/AiDollhouse.tsx`. No push without Davor's OK.

## Review Focus

1. A PDF that is a scanned picture or a vector PDF without hatched walls → `isCad` false, no clean plan, the old studio flow unchanged, a one-line note.
2. A stamp drawn outside the building next to two candidate rooms (the two Wc/Du of flats 21 and 23 are mirror images) → each lands in its own flat's bathroom, never both in one.
3. A plan at 1:100 → same rooms found (thresholds scale), SVG at 1:100 paper size.
4. Reopening the studio with a session saved before this change (no `vector`) → no crash, Plan view absent, note "Upload the PDF again to get the clean plan".
5. The page stays responsive during the ~2–4 s pipeline (progress text updates between steps).

---

### Task 1: Extract vectors and text with their layers

**Files:**
- Create: `src/lib/floorplan/vector/types.ts`, `src/lib/floorplan/vector/extract.ts`
- Create: `src/lib/floorplan/vector/__tests__/extract.test.ts`
- Modify: `.gitignore` (add `/test-fixtures/`)

**Interfaces:**
- Produces:
  - `type Pt = [number, number]`
  - `type VPath = { layer: string; d: string; pts: Pt[]; stroke: string | null; fill: string | null; eo: boolean; lw: number; alpha: number; curve: boolean }` (clip-only paths are not returned)
  - `type VText = { str: string; x: number; y: number; size: number }`
  - `type VectorPage = { W: number; H: number; paths: VPath[]; texts: VText[]; layers: string[] }`
  - `extractPage(data: Uint8Array, pdfjs: typeof import("pdfjs-dist")): Promise<VectorPage>` – page 1, page points, y down.

- [ ] **Step 1:** Put the sample at `test-fixtures/archicad-1og.pdf` (copy of `~/Downloads/250904 403 Ausführung Grundrisse 1.OG_50.pdf`), add `/test-fixtures/` to `.gitignore`.
- [ ] **Step 2: Failing test** `extract.test.ts` (use `describe.skipIf(!existsSync(FIX))`, pdfjs from `pdfjs-dist/legacy/build/pdf.mjs`):
  - `layers` contains `"010 Aussenwände"`, `"015 Innenwände"`, `"800 Plankopf"` (15 layers in all);
  - `paths.length` between 17000 and 18500; every `pts` finite; `W ≈ 2664.6`, `H ≈ 1190.6` (±1);
  - `texts` has an item `"Zimmer"` and an item matching `/^1:50$/`.
- [ ] **Step 3:** Run `npx vitest run src/lib/floorplan/vector` → FAIL (module missing).
- [ ] **Step 4:** Implement `extractPage` as in `~/plan-spike/scripts/extract.mjs`: walk `getOperatorList()` with a save/restore stack (ctm, stroke/fill colour, line width, fill alpha from `setGState` `ca`), layer stack from `beginMarkedContentProps` (`OC` → OCG name via `getOptionalContentConfig()`), `constructPath` decoded with DrawOPS (0 move, 1 line, 2 cubic, 3 quad, 4 close), skip `endPath`. Texts from `getTextContent()` transformed by the viewport.
- [ ] **Step 5:** Run → PASS. **Commit** `Vector plans: read paths and text with their CAD layers`.

### Task 2: Roles – walls, openings, fittings, scale, CAD check

**Files:**
- Create: `src/lib/floorplan/vector/roles.ts`, `__tests__/roles.test.ts`

**Interfaces:**
- Consumes: `VectorPage`, `VPath` (Task 1)
- Produces:
  - `type Role = "wall" | "fitting" | "furniture" | "floor" | "head" | "drop"`
  - `roleOfLayer(name: string): Role` – keywords: wall `/wand|wände|waende|mauer|dämmung|daemmung|wall/i`; fitting `/plangrafiken?$|sanit|küche|kueche|einbau(?!.*möbel)/i`; furniture `/möbel|moebel|furniture|einrichtung/i`; floor `/bodenbel|floor/i`; head `/plankopf|title/i`; drop `/bemass|beschrift|legende|kataster|abbildung|dimension|annotation|text/i`; else `"fitting"`.
  - `type Roles = { cut: VPath[]; openings: VPath[]; fittings: VPath[]; slabs: VPath[]; furniture: VPath[]; floorLines: VPath[]; head: VPath[]; hatch: number }`
  - `sortRoles(page: VectorPage): Roles` – cut = filled polygon in a wall-role layer (or any layer when the page has no layers) with ≥ 1 hatch line inside; hatch = stroked 2-point line with lw < 0.33 pt whose midpoint is inside such a polygon (dropped); openings = remaining stroked wall-layer paths except white; fittings drop yellow `#e6b708`; slabs = filled fitting paths with alpha < 1; floorLines = floor-layer strokes except `#fed4d8`, `#ff8484` (renovation pinks).
  - `scaleOf(texts: VText[]): number | null` – denominator of the first `/^1\s*:\s*(\d{2,4})$/`.
  - `isCad(r: Roles): boolean` – `r.cut.length >= 20`.

- [ ] **Step 1: Failing tests** (synthetic `VectorPage`s, no fixture): a 100×20 white-filled rectangle on `"010 Aussenwände"` with three thin diagonal lines inside → `cut.length === 1`, `hatch === 3`, those lines not in `openings`; a thin line outside the rectangle stays in `openings`; `roleOfLayer("255 Plangrafik Bodenbeläge") === "floor"`, `("800 Plankopf") === "head"`, `("110 Bemassungen Ausführung") === "drop"`; `scaleOf([{str:"1:50",…}]) === 50`; `isCad` false for 19 cuts. Fixture test (skipIf): `cut.length` 370–390, `isCad` true, `scaleOf` 50.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (point-in-polygon with bbox prefilter). **Step 4:** Run → PASS. **Commit** `Vector plans: sort paths into walls, openings and fittings`.

### Task 3: Rooms – regions, door openings, pockets, outlines

**Files:**
- Create: `src/lib/floorplan/vector/rooms.ts`, `__tests__/rooms.test.ts`

**Interfaces:**
- Consumes: `Roles`; a canvas factory
- Produces:
  - `type CanvasFactory = (w: number, h: number) => { getContext(t: "2d"): CanvasRenderingContext2D }` and `type Path2DCtor = new (d: string) => Path2D`
  - `type Region = { id: number; m2: number; box: [number, number, number, number]; c: Pt; poly: Pt[] }`
  - `type RoomMap = { W: number; H: number; lab: Int32Array; regions: Region[]; inside(id: number): boolean }`
  - `findRooms(r: Roles, W: number, H: number, mPerPt: number, cv: CanvasFactory, P: Path2DCtor): RoomMap`
  - `stairsFromHead(head: VPath[], map: RoomMap): VPath[]` – head paths whose points all lie on walls or inside the building and at least one inside a room.

Steps follow the spike (`rooms.mjs`, `clean.mjs`): raster 1 px = 1 pt (cuts filled, openings stroked 2 px); box closing radius `round(0.46 / mPerPt)`; 4-connected labelling; border-touching = outside; rooms = inside and > 1.5 m²; grow rooms back into closed-but-not-wall pixels (multi-source BFS); pockets ≤ 1.5 m² join the neighbour seen most often 5 px across; outline by boundary walk + Douglas–Peucker (tol 1.2 px).

- [ ] **Step 1: Failing tests** with `@napi-rs/canvas` (`createCanvas`, `Path2D`; skip if import fails): two 200×150 pt rooms side by side sharing a 10 pt wall with a 45 pt gap (door) at 1:50 → exactly 2 inside regions, each `m2` within 5 % of `190*140*mPerPt²`; same rooms with a quarter-circle door leaf drawn in the gap → still 2 regions and no region ≤ 1.5 m²; a region's `poly` area equals its `m2` within 2 %; the same two rooms drawn at half size with `mPerPt` doubled (a 1:100 plan) → still exactly 2 rooms with the same m² ±5 %. Fixture test: 15 rooms > 1.5 m² (±1), the two largest ≈ 36.5 m².
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Commit** `Vector plans: find rooms, close door openings, trace outlines`.

### Task 4: Stamps – read, assign, place

**Files:**
- Create: `src/lib/floorplan/vector/stamps.ts`, `__tests__/stamps.test.ts`

**Interfaces:**
- Consumes: `VText`, `RoomMap`, `Roles`
- Produces:
  - `type Stamp = { name: string; num: string | null; area: number | null; x: number; y: number; region: number | null; inside: boolean }`
  - `readStamps(texts: VText[]): Stamp[]` – names `/^(Zimmer|Schlafzimmer|Kinderzimmer|Küche|Kochen|Essen|Wohnen|Wohnen \/ Essen|Wohnzimmer|Gang|Korridor|Entrée|Diele|Flur|Wc\/Du|WC|Du\/WC|Bad|Dusche|Reduit|Abstellraum|Balkon|Loggia|Terrasse|Sitzplatz|Büro|Arbeiten)$/i`; number `/^\d{1,2}\.\d{1,2}$/` (size ≥ 10) and area `/^\d+([.,]\d+)?\s*m$/` within 80 pt right / 40 pt below.
  - `hobsOf(fittings: VPath[], mPerPt): Pt[]` – ≥ 3 closed curves 0.12–0.22 m wide within 0.45 m of each other.
  - `assignStamps(stamps: Stamp[], map: RoomMap, hobs: Pt[]): Stamp[]` – inside → its room; outside, in order bath (`/wc|du|bad|dusche/i`, nearest room < 9 m² with no bath stamp and no hob) → kitchen (nearest room with a hob) → others (nearest room already holding a non-bath stamp of the same flat); unresolved → `region: null`.
  - `placeStamps(stamps: Stamp[], map: RoomMap, ink: Uint8Array, furnitureCentre: (region: number) => Pt | null, hobs: Pt[]): Stamp[]` – free spot search as in the spike (box clear of the region edge by 6 px, ink weight 40, distance to target; Küche → hob, Essen/Wohnen → furniture centre, Gang/Korridor/Entrée/Diele → point nearest the largest unstamped room, else room centre); integer box sizes (the spike's NaN bug came from a fractional width).

- [ ] **Step 1: Failing tests:** `readStamps` on the texts `Zimmer`/`21.5`/`16.6 m` laid out like the plan → `{name:"Zimmer", num:"21.5", area:16.6}`; a synthetic map with two small rooms (left, right) and two outside "Wc/Du" stamps above each → each stamp gets the room below it, not the same one; a Küche stamp goes to the room containing the hob. Fixture test: all 16 stamps assigned; 23.1 and 21.1 (Wc/Du) in different rooms of about 5.3 m²; 22.2 Wc/Du in the room of about 4.6 m².
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Commit** `Vector plans: room stamps found, assigned and placed`.

### Task 5: Flats and the Swiss legend

**Files:**
- Create: `src/lib/floorplan/vector/flats.ts`, `__tests__/flats.test.ts`

**Interfaces:**
- Consumes: `Stamp[]`, `RoomMap`, hobs
- Produces:
  - `type Flat = { id: string; color: string; rooms: number; m2: number; regions: number[] }`
  - `flatsOf(stamps: Stamp[], map: RoomMap, hobs: Pt[]): { flats: Flat[]; regionFlat: Record<number, string | "shared"> }` – flat = number prefix; unstamped room bordering exactly one flat (probe 36 px ≈ 0.64 m at 1:50, in metres: 0.64 m) joins it, else shared; colours from the Global Constraints palette in sorted id order.
  - `swissRooms(names: string[], hasKitchen: boolean): number`
  - `legendText(f: Flat): string`

- [ ] **Step 1: Failing tests:** `swissRooms(["Zimmer","Zimmer","Zimmer","Essen","Küche","Gang","Wc/Du"], true) === 4.5`; `swissRooms(["Zimmer","Wohnen / Essen","Wc/Du"], true) === 2.5`; `swissRooms(["Zimmer"], false) === 1`; `legendText({id:"23",rooms:4.5,m2:96.8,…}) === "Wohnung 23 · 4.5 Zi · 96.8 m²"`, `rooms: 3` → `"3 Zi"`; balcony areas left out of m². Fixture: flats 21/22/23 with rooms 4.5/2.5/4.5, m² 88.6/50.7/96.8, exactly one shared region (~17.7 m²).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Commit** `Vector plans: flats and the Swiss room count`.

### Task 6: SVG and the whole pipeline

**Files:**
- Create: `src/lib/floorplan/vector/svg.ts`, `src/lib/floorplan/vector/index.ts`, `__tests__/pipeline.test.ts`

**Interfaces:**
- Consumes: everything above
- Produces:
  - `type CleanPlan = { svg: string; scale: number; widthMm: number; heightMm: number; crop: [number, number, number, number] /* 0–1 of the page */; flats: Flat[]; rooms: { num: string | null; name: string; m2Printed: number | null; m2Measured: number | null; flat: string | null }[]; warnings: string[] }`
  - `drawSvg(...)` internal to `svg.ts` (look from Global Constraints, layer order as listed there, `data-wohnung` on floors and room groups, legend below the plan).
  - `cleanPlanFromPdf(data: Uint8Array, deps: { pdfjs: typeof import("pdfjs-dist"); canvas: CanvasFactory; Path2D: Path2DCtor; onStep?: (t: string) => void }): Promise<CleanPlan | null>` – `null` when `!isCad`; `onStep` with "Reading the layers", "Finding the rooms", "Recognising the flats", "Drawing", awaiting `new Promise(r => setTimeout(r))` between steps.

- [ ] **Step 1: Failing test** (fixture, skipIf): result not null; `svg` contains each group id from Global Constraints and 16 `id="Raum-`; `scale === 50`; `warnings` empty; `flats.map(legendText)` equals the three strings from Task 5; `crop` inside 0–1 and excludes the plan head (`crop[0] > 0.2`). A synthetic non-CAD page (one rectangle) → `null`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; warnings per Global Constraints. **Step 4:** Run `npx vitest run` (whole suite) and `npx tsc --noEmit` → PASS / clean. **Commit** `Vector plans: clean whole-floor SVG in the Wohnungen look`.

### Task 7: In the studio

**Files:**
- Create: `src/components/plan/CleanPlan.tsx`
- Modify: `src/app/studio/page.tsx` (Session type line 27, `onFile` ~line 318, step 2 section ~line 620, view switch ~line 691, view state line 280), `src/app/globals.css` (append `.cp-*` styles)

**Interfaces:**
- Consumes: `cleanPlanFromPdf`, `CleanPlan`, `legendText`
- Produces: `Session.vector?: CleanPlan`; `<CleanPlan plan={CleanPlan} page={string} name={string} />` with zoom (wheel / buttons, like the other viewers), compare handle against the page crop, legend chips, warnings list, buttons **Download SVG** (`{name}-clean.svg`) and **Download PNG** (2× rasterised via an `<img>` of the SVG on a canvas).

- [ ] **Step 1:** `onFile`: for a PDF, after the raster page, run `cleanPlanFromPdf` with `pdfjs-dist` (worker `/pdf.worker.min.mjs`), `document.createElement("canvas")` and `window.Path2D`, showing `onStep` text in the existing loading line; store `vector` and set `crop` from `vector.crop` (page pixels). Errors in the pipeline never block the upload (log, no `vector`).
- [ ] **Step 2:** Step 2 screen: when `s.vector` exists, a "Clean plan" panel above the look picker with `<CleanPlan>`; Step 3: view switch `Plan · 2D · 3D` (`"plan"` added to the view union, first option, shown only with `vector`); after a CAD upload the result opens on Plan once renders start. Old sessions: Plan option absent; for a PDF session without `vector` show the note "Upload the PDF again to get the clean plan."
- [ ] **Step 3:** Back up Davor's studio session first (in the browser: read kv `ai-plan-render-v1` and keep it in `localStorage["ai-plan-render-v1-backup"]`), then upload `test-fixtures/archicad-1og.pdf` in the preview on `/studio`; check the Plan panel at 1440, 768, 390 px (no horizontal overflow, legend readable, buttons reachable), zoom and compare handle work, Download SVG gives a file whose groups match, no console errors. Also put a session without `vector` in the store and reload: no crash, no Plan option, the re-upload note shows. Restore his session afterwards.
- [ ] **Step 4:** `npx tsc --noEmit`, `npx vitest run`, `npx eslint src/lib/floorplan/vector src/components/plan/CleanPlan.tsx src/app/studio/page.tsx` → clean. **Commit** `Floor plans: clean CAD plan in the studio with flats and SVG download`.
