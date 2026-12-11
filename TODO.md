# TODO

- Pull winds aloft (aviationweather.gov) and use them for groundspeed per leg. Wind is currently not modeled (zero wind).
- LPV: flag RNAV approaches with LPV minima (chart says WAAS / LPV line in minimums).
- Tower / Class C flags per airport.
- Auto-update FAA d-TPP approach data each 28-day cycle (current: 2612, valid to 24 Dec 2026).
- Approach time per procedure: load the approach plate, compute time from the IAF/vectors through the missed approach (distances, altitudes, holds). Currently a flat 15 min per approach.
- Pick runway and approach by weather: use wind to choose the likely active runway, then use that runway's approaches and times.
- Consider aviationweather.gov cache files (data/cache/*.cache.*.gz, updated every minute) instead of API queries, especially for SIGMET / G-AIRMET / PIREP layers or a larger airport set.
- Map layers: radar (no radar in aviationweather.gov Data API; Iowa Environmental Mesonet tiles are an option), SIGMET / G-AIRMET / PIREP from aviationweather.gov. Needs a tile map (e.g. Leaflet); local version only.
