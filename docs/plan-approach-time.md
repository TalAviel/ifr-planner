# Plan: runway in use → approaches → flight time

**Status (Dec 11, 2026): steps 1–3 built.** `core.approachPath()`, `windOptions()`, CIFP extract in `scripts/cifp.js`, tests in `test/core.test.js`. Calibration: the model gives 141 min for KEDC > KCLL (RNAV 35) > T74 (RNAV 17) > KEDC (RNAV 13) vs 150 min flown; defaults: approach speed 90 kt, join 3 nm outside the FAF, +4 min vectoring. Open: more real flights to calibrate; KCLL and KHYI ILS are not in CIFP (fixed time).

Goal: pick the approaches that will really be flown at each stop, and time each one from its published path. This replaces the fixed 15 min per approach.

## What we have now (verified Dec 11, 2026)

- **Runways (FAA NASR, cycle 2026-11-26).** True heading, runway-end lat/lon, TDZE, length, and closures from runway remarks. KEDC 16/34 is dropped because its remark reads "CLSD INDEFLY." Refresh with `npm run nasr -- --download YYYY-MM-DD`.
- **Wind at ETA** from TAF/METAR. `likelyRunway()` gives head/cross for each runway end and picks the best one.
- **Approaches grouped by runway** in the airport card, with minimums read from the plates.
- **CIFP (FAA coded procedures, ARINC 424 v18) is usable.** Cycle 261126 is `https://aeronav.faa.gov/Upload_313-d/cifp/CIFP_261126.zip` (9.1 MB zip, 53 MB `FAACIFP18`). It is not for navigation (FAA customer agreement), which is fine for planning. Test parse of KEDC:

  | Procedure (transition) | IAF/IF → MAP | Missed (MAP → holding fix) |
  |---|---|---|
  | RNAV (GPS) 13 via TXAAS | 15.9 nm | 11.2 nm to CIRMU |
  | RNAV (GPS) 13 via DARTE | 31.4 nm | 11.2 nm to CIRMU |
  | RNAV (GPS) 31 via ZAMBS | 16.3 nm | 26.2 nm to DARTE |
  | FAF → MAP (RNAV 13) | 4.9 nm (IKOXE → RW13) | |

  Legs come with path terminators (IF, TF, CA, DF, HM, …), altitudes, and fix records with coordinates.

## Step 1: runway in use

1. Wind at ETA, as now. Add the gust factor: use the gust for crosswind and the steady wind for headwind.
2. **Calm or light wind (≤ 5 kt):** use a per-airport "calm-wind runway" setting. Default: the runway with the most approaches. Show "runway undetermined".
3. **Limits (new settings):** max crosswind (default 15 kt for a C172N; Cessna's demonstrated value is 15 kt, so check the POH) and max tailwind (default 5 kt).
4. **Towered fields:** NASR `TWR_TYPE_CODE` tells towered from non-towered. We have no ATIS history, so keep it a guess and label it as one.
5. Output per stop: the runway end, its head and cross components, and whether it's within limits.

## Step 2: which approach

For the chosen runway end, in this order:
1. A straight-in approach to that end that your equipment supports and that matches the route's required approach types.
2. If none: a straight-in to another runway, then circle to land. This needs circling minimums on the plate and the ceiling at or above circling MDA plus personal margins. Note: some plates restrict circling (KEDC: "Circling NA to Rwys 16 and 34").
3. A circling-only procedure (e.g. VOR-A).
4. Otherwise the stop is not flyable with that wind: drop it or flag it.

The planner then scores approach variety on the approaches actually flown, not on everything published.

## Step 3: time per approach from CIFP

Split each approach into segments:

| Segment | Source | Speed |
|---|---|---|
| Enroute → start of approach | leg now ends at the IAF/IF (or a vector point), not the airport center | cruise/descent profile |
| IAF/IF → FAF → MAP | CIFP leg distances | new "approach speed" setting (default 90 kt) |
| Missed approach | CIFP missed legs up to the first fix (option: full missed + one hold) | climb speed |
| Circle to land (if needed) | fixed 3 min | approach speed |
| Ground time | setting (touch-and-go 1 min, full stop 10 min) | |

Options in settings:
- **Transition:** "vectors" (join ~3 nm outside the FAF, typical in training) or "full procedure" (nearest IAF to the inbound course).
- **After the missed:** "on course to next stop" (fly to the first missed fix, then direct) or "full missed + hold".
- **Wind on segments:** zero wind now; use winds aloft later (TODO).

Fallback when CIFP has no record: the current fixed time. The airport card shows which was used.

## Step 4: calibrate

Use the real flight KEDC → KCLL → T74 → KEDC (2.5 h). Compare the computed time per segment and tune approach speed and vector distance. Add it as a regression test with a tolerance.

## Data pipeline

- `scripts/cifp.js`: download the cycle zip, unzip with zlib (same as `scripts/nasr.js`), keep records for our 71 airports only (`SUSAP <ICAO>…` sections F, C, G plus the enroute fixes we use), and write `data/cifp.json`: `{proc: {transitions, final, missed, fixes}}`. About 70 airports × ~4 procedures: small.
- Map procedure names: the d-TPP name "RNAV (GPS) RWY 13" ↔ CIFP id "R13" (R=RNAV, I=ILS, L=LOC, B=LOC BC, V=VOR, Q=VOR/DME, N=NDB, plus a suffix letter for Y/Z). Build the mapping table with a test per airport.
- Both NASR and CIFP are on 28-day cycles; store the cycle date and warn when it's out of date.

## Tests

- Parser: the KEDC RNAV 13 distances above.
- Name mapping: every usable approach in `airports.json` maps to one CIFP procedure, or is listed as unmapped.
- Runway selection: crosswind/tailwind limits, calm wind, circling fallback.
- Time: calibration flight within ±10 min.

## Order of work

1. CIFP extract + name mapping + tests.
2. Runway limits + approach choice in `plan()` (core).
3. Segment timing in `leg()`/`plan()`; show the segment breakdown in the route panel.
4. Calibrate.
