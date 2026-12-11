// Chat agent: Claude with tool use over the planner's deterministic core.
// The model never computes routes, minimums or weather itself; it calls these tools.
const { messages } = require("./claude");

function localToMs(s) { if (!s) return null; const d = new Date(s); return isNaN(d) ? null : d.getTime(); } // server local time zone
const fmtLocal = ms => new Date(ms).toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });

const TOOLS = [
  { name: "search_airports",
    description: "List airports in the dataset near the home airport with current weather (latest METAR) and the approach kinds flyable with the current equipment. Use for questions like 'lowest ceiling within 50 nm'.",
    input_schema: { type: "object", properties: {
      max_nm: { type: "number", description: "Max distance from home, nm. Default: the user's max distance setting." },
      min_nm: { type: "number" },
      sort: { type: "string", enum: ["ceiling", "distance"], description: "ceiling = lowest ceiling first." },
      approach_kind: { type: "string", enum: ["ILS", "LOC", "RNAV", "VOR", "NDB"], description: "Only airports with this flyable approach kind." },
      limit: { type: "integer", description: "Default 10." } } } },
  { name: "get_weather",
    description: "Raw and decoded METAR/TAF for airports. If an airport has no station, the nearest station within 30 nm is used. Optionally decode the forecast at a local time.",
    input_schema: { type: "object", required: ["airports"], properties: {
      airports: { type: "array", items: { type: "string" } },
      at_local: { type: "string", description: "Local time 'YYYY-MM-DDTHH:MM' to decode the forecast for." } } } },
  { name: "get_approaches",
    description: "Published approaches at an airport, whether each is flyable with the current equipment, and Category A minimums extracted from the FAA plate (when available).",
    input_schema: { type: "object", required: ["airport"], properties: { airport: { type: "string" } } } },
  { name: "plan_routes",
    description: "Search round-trip training routes (home > stops > home), ranked by low ceilings, approach variety and time fit. Includes go/no-go per approach vs published + personal minimums and the 91.169 alternate check. Settings not given keep the user's current values.",
    input_schema: { type: "object", properties: {
      departure_local: { type: "string", description: "'YYYY-MM-DDTHH:MM' local." },
      target_hours: { type: "number" }, tolerance_hours: { type: "number" },
      approaches: { type: "integer", description: "Total approaches, last one at home if home_approach." },
      home: { type: "string" },
      require_kinds: { type: "array", items: { type: "string", enum: ["ILS", "LOC", "RNAV", "VOR", "NDB"] } },
      include: { type: "array", items: { type: "string" }, description: "Airports that must be stops." },
      exclude: { type: "array", items: { type: "string" } },
      latest_return_local: { type: "string", description: "'YYYY-MM-DDTHH:MM' local; engine shutdown by then." },
      equipment: { type: "object", description: "Override working equipment.", properties: {
        gps: { type: "boolean" }, waas: { type: "boolean" }, vor: { type: "boolean" }, loc: { type: "boolean" }, gs: { type: "boolean" }, dme: { type: "boolean" }, adf: { type: "boolean" } } },
      allow_repeat: { type: "boolean", description: "Allow 2 approaches at one airport." },
      max_nm: { type: "number", description: "Max distance of any stop from home, nm." },
      skip_military: { type: "boolean" }, skip_class_bc: { type: "boolean" } } } },
  { name: "go_no_go",
    description: "Evaluate one specific route: legs, times, approach per stop, weather at each ETA, go/no-go vs published + personal minimums, and whether an alternate is required (91.169).",
    input_schema: { type: "object", required: ["stops"], properties: {
      stops: { type: "array", items: { type: "string" }, description: "Intermediate stops only, in order (home is added at both ends)." },
      approaches: { type: "array", items: { type: "string" }, description: "Optional procedure names per stop (and home last), exactly as published." },
      departure_local: { type: "string" },
      equipment: { type: "object" } } } },
];

function system(core, base) {
  const e = Object.entries(base.equipment).filter(([, v]) => v).map(([k]) => k).join(", ");
  return `You are an IFR training flight-planning assistant for a student pilot flying a Cessna 172.
Now (local): ${fmtLocal(Date.now())}. Home airport: ${base.home}. Working equipment: ${e}.
Current settings: ${base.napp} approaches, target ${(base.targetMin / 60).toFixed(1)} h ± ${(base.tolMin / 60).toFixed(1)} h, departure ${fmtLocal(base.depTime)}.
Personal minimums: ceiling ${base.personal.ceilMargin} ft above the approach HAT/HAA, visibility ${base.personal.visMargin} sm above published.

Rules:
- Every fact about airports, approaches, minimums, weather, times and distances must come from a tool result in this conversation. Never invent or estimate them.
- Approach minimums come from plates read by software; say "per extracted plate data" and remind the user to verify on the chart when you quote them.
- If a tool has no data (no TAF, no minimums), say so plainly.
- Times: use local time (eta_local). Earlier assistant turns may have used tools whose results are not shown again; do not apologize for or correct them unless a new tool result contradicts them.
- Times: use local time. Be brief: short sentences, key numbers, no filler.
- You are a planning aid, not a flight briefing. Do not make the final go/no-go decision for the pilot; report what the checks say.`;
}

function makeTools(core, getWx, base, ensureMins = async () => 0) {
  const need = routes => routes.flatMap(r => r.stops.map((s, i) => ({ airport: s.id, procedure: r.ch[i].n }))).filter(x => !core.platesFor(x.airport, x.procedure));
  const last = { apply: null };
  const opts = (x) => {
    const o = JSON.parse(JSON.stringify(base));
    if (x.departure_local) o.depTime = localToMs(x.departure_local) || o.depTime;
    if (x.target_hours != null) o.targetMin = x.target_hours * 60;
    if (x.tolerance_hours != null) o.tolMin = x.tolerance_hours * 60;
    if (x.approaches != null) o.napp = x.approaches;
    if (x.home) o.home = x.home;
    if (x.require_kinds) o.require = x.require_kinds;
    if (x.include) o.include = x.include;
    if (x.exclude) o.exclude = x.exclude;
    if (x.latest_return_local) o.latestReturn = localToMs(x.latest_return_local);
    if (x.equipment) Object.assign(o.equipment, x.equipment);
    if (x.allow_repeat != null) o.allowRepeat = x.allow_repeat;
    if (x.skip_military != null) o.skipMil = x.skip_military;
    if (x.skip_class_bc != null) o.skipBC = x.skip_class_bc;
    if (x.max_nm != null) o.maxNm = x.max_nm;
    return o;
  };
  const impl = {
    async search_airports(x) {
      const { WX } = await getWx(); const home = core.findAirport(base.home);
      let list = core.airports.filter(a => a !== home).map(a => {
        const d = core.nm(home.lat, home.lon, a.lat, a.lon), w = core.wxAt(WX, a, Date.now());
        return { id: a.id, name: a.name, distance_nm: Math.round(d), category: core.cat(w), ceiling_ft: w ? (w.c >= 90000 ? null : w.c) : undefined, vis_sm: w ? w.v : undefined, wx_source: w ? w.src : "none",
          flyable_kinds: [...new Set(core.usable(a, base.equipment).map(u => u.t))] };
      }).filter(a => a.distance_nm <= (x.max_nm ?? base.maxNm ?? 75) && a.distance_nm >= (x.min_nm ?? 0));
      if (x.approach_kind) list = list.filter(a => a.flyable_kinds.some(k => k.replace(" BC", "") === x.approach_kind));
      if (x.sort === "ceiling") list.sort((a, b) => (a.ceiling_ft ?? 1e9) - (b.ceiling_ft ?? 1e9)); else list.sort((a, b) => a.distance_nm - b.distance_nm);
      return { home: home.id, count: list.length, airports: list.slice(0, x.limit || 10), note: "ceiling_ft null = no ceiling; undefined = no report within 30 nm" };
    },
    async get_weather(x) {
      const { WX, text } = await getWx(); const t = localToMs(x.at_local);
      return x.airports.map(id => {
        const a = core.findAirport(id); if (!a) return { airport: id, error: "not in dataset" };
        let raw = core.rawFor(text, a.metar), src = a.metar;
        if (!raw.metar) { let best = null; for (const k in WX) { const p = core.stations[k]; if (!p) continue; const d = core.nm(a.lat, a.lon, p[0], p[1]); if (d <= 30 && (!best || d < best.d)) best = { k, d }; } if (best) { src = best.k; raw = core.rawFor(text, best.k); } }
        const now = core.wxAt(WX, a, Date.now()), at = t ? core.wxAt(WX, a, t) : null;
        return { airport: a.id, station: src, metar: raw.metar, taf: raw.taf, now: now && { category: core.cat(now), ceiling_ft: now.c >= 90000 ? null : now.c, vis_sm: now.v, source: now.src },
          at_time: at && { local: x.at_local, category: core.cat(at), ceiling_ft: at.c >= 90000 ? null : at.c, vis_sm: at.v, source: at.src } };
      });
    },
    async get_approaches(x) {
      const a = core.findAirport(x.airport); if (!a) return { error: "not in dataset" };
      const u = core.usable(a, base.equipment);
      await ensureMins(a.iaps.filter(n => u.some(v => v.n === n) && !core.platesFor(a.id, n)).map(n => ({ airport: a.id, procedure: n })));
      return { airport: a.id, name: a.name, elevation_ft: a.elev, approaches: a.iaps.map(n => {
        const f = u.find(v => v.n === n), p = core.platesFor(a.id, n);   // (filled below if missing)
        return { procedure: n, flyable: !!f, kind: f ? f.t : null, minimums_cat_a: p ? p.lines.map(l => ({ line: l.kind, alt_ft: l.alt, height_ft: l.height, vis_sm: l.vis, na: l.na })) : "not extracted" };
      }) };
    },
    async plan_routes(x) {
      const { WX } = await getWx(); const o = opts(x); let res = core.plan(o, WX);
      if (res.error) return { error: res.error };
      if (await ensureMins(need(res.routes.slice(0, 5)))) res = core.plan(o, WX);   // read missing plates, then re-rank
      last.apply = { opts: o, route: res.routes[0] ? res.routes[0].s.map(a => a.id) : null };
      return { found: res.routes.length, widened_by_min: res.widen, top: res.routes.slice(0, 5).map(r => core.summarize(r, res.home)) };
    },
    async go_no_go(x) {
      const { WX } = await getWx(); const o = opts(x); o.route = x.stops; o.approaches = x.approaches; o.napp = x.stops.length + (o.homeApproach ? 1 : 0);
      let res = core.plan(o, WX);
      if (!res.routes.length) return { error: res.error || "route not flyable" };
      if (await ensureMins(need(res.routes))) res = core.plan(o, WX);
      delete o.route; delete o.approaches;
      last.apply = { opts: o, route: x.stops.map(s => (core.findAirport(s) || {}).id) };
      return core.summarize(res.routes[0], res.home);
    },
  };
  return { impl, last };
}

async function runAgent({ core, getWx, base, history, ensureMins, maxSteps = 8 }) {
  const { impl, last } = makeTools(core, getWx, base, ensureMins);
  const msgs = history.map(m => ({ role: m.role, content: m.content }));
  const trace = [];
  for (let step = 0; step < maxSteps; step++) {
    const res = await messages({ system: system(core, base), tools: TOOLS, messages: msgs, max_tokens: 1500 });
    msgs.push({ role: "assistant", content: res.content });
    const uses = res.content.filter(b => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || !uses.length) {
      const text = res.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
      return { reply: text, apply: last.apply, trace };
    }
    const results = [];
    for (const u of uses) {
      let out; try { out = impl[u.name] ? await impl[u.name](u.input || {}) : { error: "unknown tool" }; } catch (e) { out = { error: e.message }; }
      trace.push({ tool: u.name, input: u.input });
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out) });
    }
    msgs.push({ role: "user", content: results });
  }
  return { reply: "Stopped: too many tool steps.", apply: last.apply, trace };
}

module.exports = { runAgent, TOOLS, makeTools };
