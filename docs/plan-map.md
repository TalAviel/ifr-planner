# Plan: a real-world map with plates and airport sketches

**Status (Dec 11, 2026):** steps 1–3 built (custom Web Mercator map, no dependency; base IFR low / Sectional / plain; approach paths; runway sketches). Findings while building:
- `IFR_AreaLow` level 12 tiles are empty around KEDC, KTPL, KCLL, KIAH, so level 11 is scaled up. `VFR_Sectional` has level 12.
- Tiles load cross-origin as images; JSON metadata also works from the page.
- Plates: the geo-reference (`/VP` → `/Measure`) covers the **whole page** (BBox 9.18 2.628 378.18 591.372 on a 387.36 × 594 page, LPTS 0.1–0.9), so the plan-view box has to be found before overlaying. aeronav.faa.gov sends no CORS header, so the server must proxy the PDF. Step 4 still open.

Goal: a pan/zoom map on real charts, with approach plates and airport sketches you can turn on and off.

## What we have now

- A hand-drawn SVG map: equirectangular projection, fixed zoom to `maxNm`, range rings, airports colored by flight category, route lines.
- No basemap, no zoom, no pan.

## What is available (verified Dec 11, 2026)

| Layer | Source | Notes |
|---|---|---|
| IFR low enroute + area charts | ArcGIS tile service `IFR_AreaLow` (copyright line: FAA Aeronautical Information Services) | Web Mercator, 256 px tiles, levels 7–12. URL: `…/IFR_AreaLow/MapServer/tile/{z}/{y}/{x}`. Tile export is off, so view only; no bulk caching. |
| Sectional, TAC, IFR high | Same directory: `VFR_Sectional`, `VFR_Terminal`, `IFR_High` | Same format. |
| Approach plates | d-TPP PDFs | **Geo-referenced.** KEDC RNAV (GPS) 13 has an ISO 32000 geospatial `/Measure` dictionary: Lambert conformal conic, 4 corner points (`/GPTS`) for the plan view (`/LPTS` 0.1–0.9 of the page). |
| Airport diagrams | d-TPP PDFs | **Not geo-referenced.** KEDC and KCLL diagrams have no `/Measure`/`/VP`. |
| Runways | FAA NASR (already in `airports.json`) | Runway-end lat/lon: enough to draw an accurate runway sketch at any zoom. |
| Approach paths | FAA CIFP | Fix coordinates and legs: draw the approach as vector lines (see `plan-approach-time.md`). |

## Design

### 1. Slippy map core (no new dependency)
- Write a small Web Mercator tile map in the page: `<img>` tiles in a positioned div, SVG overlay on top for our layers. About 200 lines: tile math, drag to pan, wheel/pinch to zoom, "fit to route".
- Alternative: vendor Leaflet (BSD-2, ~40 KB gzipped) inline at build time. It's faster to build but adds a dependency. Start custom and switch if touch handling gets messy.
- All existing overlays (dots, rings, routes) move to the projection `lat/lon → Web Mercator pixels`.

### 2. Layers panel
Toggles, remembered in localStorage:
- Base: IFR Low / Sectional / plain (no tiles)
- Weather dots (current) · range rings · routes
- Approach paths (CIFP vectors, selected route only)
- Approach plates (plan view image, selected airport or route stops)
- Airport sketches (NASR runways at zoom ≥ 11)

### 3. Plates on the map
- Server endpoint `/api/plate-image?pdf=…`: read `/GPTS`+`/LPTS` from the PDF and return the plan-view crop as PNG plus 4 lat/lon corners.
- Rendering the PDF to PNG needs a renderer. Options: pdf.js in the browser (Apache-2.0, a dependency), or `pdftoppm` on the server if installed. Decide once we test which is available.
- Place the image with a CSS `matrix3d` from its 4 corners. Lambert → Mercator over a ~30 nm plate is close to linear, but **measure the error** at the corners and center against CIFP fix coordinates before trusting it.
- Opacity slider. Show only at zoom ≥ 9.

### 4. Airport sketches
- At zoom ≥ 11, draw runways from NASR end coordinates at true width, with runway numbers. Closed runways are already removed. This is accurate, light, and needs no PDF.
- The FAA diagram PDF stays a link (it isn't geo-referenced). Later option: geo-reference diagrams by matching their runway lines to NASR thresholds (the approach used by jlmcgraw/GeoReferencePlates). Not needed for v1.

### 5. Approach paths
- From CIFP: draw transitions (thin), final (bold), missed (dashed), holding (racetrack). Label FAF and MAP.
- Shown for the stops on the selected route, using the approach Step 2 picked.

## Constraints

- The claude.ai artifact copy blocks outside network requests: no tiles there. Keep the plain map as the fallback.
- Tile terms: view only, attribution "FAA AIS" on the map, no prefetching of whole levels.
- Performance: about 20–40 tiles visible; overlay SVG redrawn on pan end, moved with CSS transform during the drag.

## Order of work

1. Slippy map + IFR Low base + existing overlays + layer toggles.
2. Airport sketches from NASR.
3. CIFP approach paths (shared with the timing work).
4. Plate overlay (renderer decision, error check).
5. Optional: diagram geo-referencing.

## Tests

- Projection round-trip (lat/lon → pixel → lat/lon) within 1 m at zoom 12.
- A plate's corner points land within 0.2 nm of CIFP fixes on the plate (KEDC RNAV 13: IKOXE, JIDKI, RW13).
- Visual check by screenshot: KEDC at zoom 12, KCLL at zoom 11.
