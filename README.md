# IFR training route planner

Plans round-trip IFR training flights in a C172. It ranks routes by block time, number of approach kinds, and how low the ceilings are (live weather).

![Main view](docs/main.png)

## Run

Needs Node.js 18+. No dependencies.

```
node server.js
```

Open http://localhost:8787. METARs and TAFs load live from aviationweather.gov.

## What it does

- Round trip from a home airport (default KEDC), with N approaches (default 3): home → B → C → home.
- First stop at least 50 nm from home (cross-country).
- Equipment toggles (GPS, WAAS, VOR, LOC, GS, DME, ADF). Approaches you can't fly are dropped.
- Block time = enroute + approaches (15 min each) + ground (start → takeoff, landing → shutdown). All adjustable.
- Map colored by flight category (VFR / MVFR / IFR / LIFR) from current METARs.
- Options: skip Class B/C, skip military/joint-use, allow 2 approaches at one airport.

![Selected route](docs/route.png)

Rarely changed settings live in a drawer:

![Settings](docs/settings.png)

## Data

- Approaches: FAA d-TPP metafile, cycle 2612 (26 Nov – 24 Dec 2026). Civil airports within ~125 nm of KEDC.
- Airport positions: OurAirports.
- Weather: aviationweather.gov Data API (`/api/data/metar`, `/api/data/taf`, raw). The server caches results for 5 minutes.

## Limits

- No wind (zero wind assumed).
- IMC estimate is rough: cloud bases vs cruise altitude; tops unknown.
- LPV availability not shown.
- Not for navigation. Check current charts, NOTAMs and weather.

See [TODO.md](TODO.md).
