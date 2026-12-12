# TODO

## High priority

- Approach paths cover the 29 airports within 75 nm of KEDC. For more, run `npm run cifp -- --download 261126` (writes all 71). Not in CIFP: KCLL ILS 35, KHYI ILS 13, KBAZ VOR/DME-A (fixed time).
- Approach plates on the map: plates are GeoPDFs but the geo-reference covers the whole page, so the plan view must be found and cropped; needs a PDF renderer (pdf.js) and a server proxy (aeronav has no CORS). See docs/plan-map.md.
- Calibrate approach timing against more real flights (model: 141 min vs 150 flown for KEDC > KCLL > T74 > KEDC).

## Done

- Approach time from FAA CIFP paths; runway in use from forecast wind picks straight-in vs circling (docs/plan-approach-time.md).
- Pan/zoom map on FAA IFR low / sectional tiles, approach paths and runway sketches (docs/plan-map.md).
- FAA NASR runways/airports replace OurAirports (cycle 2026-11-26, `npm run nasr`). KEDC 16/34 removed (closed). Also fixed stale runways at KCFD, KT92, KHDO, KTX2, KBBD, KDWH.

## Later

- Pull winds aloft (aviationweather.gov) and use them for groundspeed per leg. Wind is currently not modeled (zero wind).
- Tower flag is now in data (`twr` from NASR); Class B/C list is still hard-coded.
- Auto-update FAA d-TPP approach data each 28-day cycle (current: 2612, valid to 24 Dec 2026).
- Consider aviationweather.gov cache files (data/cache/*.cache.*.gz, updated every minute) instead of API queries, especially for SIGMET / G-AIRMET / PIREP layers or a larger airport set.
- Map layers: radar (no radar in aviationweather.gov Data API; Iowa Environmental Mesonet tiles are an option), SIGMET / G-AIRMET / PIREP from aviationweather.gov. Comes with the tile map in docs/plan-map.md; local version only.
- Go/no-go: add icing/convection (SIGMET, G-AIRMET, PIREP), wind/crosswind, night.
- Agent evals: scripted questions with expected tool calls and grounded answers (no invented airports, approaches or numbers).
- Pre-process all plates each chart cycle (e.g. Message Batches API, cheaper) and keep the cache for the full 28 days, so normal use never waits on plate reading. Today plates are read on demand and cached for the cycle.
