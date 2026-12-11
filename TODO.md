# TODO

- Pull winds aloft (aviationweather.gov) and use them for groundspeed per leg. Wind is currently not modeled (zero wind).
- Tower / Class C flags per airport.
- Auto-update FAA d-TPP approach data each 28-day cycle (current: 2612, valid to 24 Dec 2026).
- Approach time per procedure: load the approach plate, compute time from the IAF/vectors through the missed approach (distances, altitudes, holds). Currently a flat 15 min per approach.
- Pick runway and approach by weather: use wind to choose the likely active runway, then use that runway's approaches and times.
- Consider aviationweather.gov cache files (data/cache/*.cache.*.gz, updated every minute) instead of API queries, especially for SIGMET / G-AIRMET / PIREP layers or a larger airport set.
- Map layers: radar (no radar in aviationweather.gov Data API; Iowa Environmental Mesonet tiles are an option), SIGMET / G-AIRMET / PIREP from aviationweather.gov. Needs a tile map (e.g. Leaflet); local version only.
- Go/no-go: add icing/convection (SIGMET, G-AIRMET, PIREP), wind/crosswind, night.
- Agent evals: scripted questions with expected tool calls and grounded answers (no invented airports, approaches or numbers).
- Pre-process all plates each chart cycle (e.g. Message Batches API, cheaper) and keep the cache for the full 28 days, so normal use never waits on plate reading. Today plates are read on demand and cached for the cycle.
