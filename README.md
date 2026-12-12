# IFR training route planner

Plans round-trip IFR training flights in a C172. It ranks routes by block time, number of approach kinds, and how low the ceilings are (live weather).

![Main view](docs/main.png)

## Run

Needs Node.js 18+. No dependencies.

```
npm start
```

Open http://localhost:8787. METARs and TAFs load live from aviationweather.gov.

With an Anthropic API key (enables the chat agent and plate reading), keep the key in its own file:

```
ANTHROPIC_API_KEY_FILE=~/path/to/keyfile npm start
```

## Architecture

- `core.js` — deterministic engine (approach rules, METAR/TAF parsing, route search, minimums, go/no-go). Shared by the page, the server and the agent. Tests: `npm test`.
- `server.js` — serves the page, proxies weather, hosts the agent at `/api/agent`.
- `lib/agent.js` — Claude with tool use. Tools: `search_airports`, `get_weather`, `get_approaches`, `plan_routes`, `go_no_go`. The model never computes routes, weather or minimums; it calls the tools and explains the results.
- `scripts/nasr.js`, `scripts/cifp.js` — pull FAA NASR (airports, runways) and FAA CIFP (coded approach procedures, ARINC 424) for our airports into `data/`.
- `scripts/plates.js` — downloads FAA approach plates and has Claude read Category A minimums. Each value is checked: DA/MDA − HAT must match field elevation, and the numbers must appear in the plate text.
- `scripts/eval-minimums.js` — scores extraction against hand-checked labels (`evals/minimums.golden.json`): `npm run eval`.

## Agent examples

- "Lowest ceiling within 50 nm right now?"
- "Go/no-go for KCLL then T74 at 7am?"
- "Plan 3 approaches tomorrow 9am, need a LOC, home by 1pm."

## Go/no-go

For each approach: forecast at ETA vs the best minimums line your equipment allows (WAAS → LPV, else LNAV; ILS; LOC; circling), plus your personal margins (default +200 ft above HAT, +0.5 sm). Result: GO / MARGINAL / NO-GO. Also checks whether an alternate is required (14 CFR 91.169: 2000 ft / 3 sm from 1 h before to 1 h after ETA).

## What it does

- Round trip from a home airport (default KEDC), with N approaches (default 3): home → B → C → home.
- First stop at least 50 nm from home (cross-country).
- Stops within 75 nm of home by default (configurable); the map zooms to that radius.
- Equipment toggles (GPS, WAAS, VOR, LOC, GS, DME, ADF). Approaches you can't fly are dropped.
- Block time = enroute + approaches + ground (start → takeoff, landing → shutdown). Each approach is timed from its FAA coded path (CIFP): vectors to ~3 nm outside the FAF (or the full procedure from the nearest IAF), FAF → MAP, then the published missed to its first fix; the last approach at home ends with a landing. Approaches without CIFP data use a fixed time (15 min). All adjustable in Settings → Approach timing.
- Runway in use from the forecast wind at each ETA, with crosswind / tailwind limits (15 / 5 kt). Approaches to that runway are straight-in; otherwise circle to land (circling minimums used for go/no-go).
- Map: pan / zoom over FAA IFR low or sectional charts (or plain). Airports colored by flight category. The selected route is drawn as flown: enroute legs, approach paths from CIFP (green), missed approaches (dashed), with fix names. Zoom in for runway sketches from NASR runway ends.
- Selected route shown beside the map: block, departure/return, fuel, alternate, and per stop the ETA, weather at ETA, approach, minimums and GO / MARGINAL / NO-GO.
- Options: skip Class B/C, skip military/joint-use, allow 2 approaches at one airport.

![Selected route](docs/route.png)

Rarely changed settings live in a drawer:

![Settings](docs/settings.png)

## Data

- Approaches: FAA d-TPP metafile, cycle 2612 (26 Nov – 24 Dec 2026). Civil airports within ~125 nm of KEDC.
- Airports and runways: FAA NASR 28-day subscription, cycle 2026-11-26 (position, elevation, tower type, runway ends with coordinates, true headings, TDZE; closed runways removed, e.g. KEDC 16/34 "CLSD INDEFLY."). Subset kept in `data/nasr.txt`. Refresh: `npm run nasr -- --download YYYY-MM-DD`. Airport names: OurAirports.
- Approach paths: FAA CIFP cycle 261126. All 29 airports within 75 nm of KEDC are in `data/cifp.json` (RNAV (RNP) left out). Get every airport with `npm run cifp -- --download 261126`.
- Charts: FAA Aeronautical Information Services tile services (`IFR_AreaLow`, `VFR_Sectional`). View only.
- Weather: aviationweather.gov Data API (`/api/data/metar`, `/api/data/taf`, raw). The server caches results for 5 minutes.
- Minimums: extracted by Claude from FAA d-TPP plate PDFs on demand (only plates a route needs), cached in `data/minimums.json` for the 28-day chart cycle. Bulk run: `npm run extract`. Validated and evaluated as above. Verify on the chart before flight.

## Limits

- No wind aloft (zero wind enroute). Surface wind at ETA picks the likely runway in the airport card.
- IMC estimate is rough: cloud bases vs cruise altitude; tops unknown.
- Icing / convection (SIGMET, G-AIRMET, PIREP) not yet in go/no-go.
- Not for navigation. Check current charts, NOTAMs and weather.

See [TODO.md](TODO.md), [plan: runway → approach → time](docs/plan-approach-time.md), [plan: real-world map](docs/plan-map.md).
