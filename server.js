// IFR planner local server. Node 18+, no dependencies.
// Run: ANTHROPIC_API_KEY_FILE=~/path/to/keyfile npm start   then open http://localhost:8787
const http = require("http");
const fs = require("fs");
const path = require("path");
const { loadEnv, loadKey } = require("./lib/env");
loadEnv(__dirname); const HAS_KEY = loadKey();
require("./build.js");                       // rebuild index.html (picks up data/minimums.json)

const core = require("./core.js").init(require("./data/airports.json"), require("./data/stations.json"));
const MINS = path.join(__dirname, "data", "minimums.json");
if (fs.existsSync(MINS)) core.initMinimums(JSON.parse(fs.readFileSync(MINS, "utf8")));
const CIFP = path.join(__dirname, "data", "cifp.json");
if (fs.existsSync(CIFP)) core.initCifp(JSON.parse(fs.readFileSync(CIFP, "utf8")));
const { runAgent } = require("./lib/agent");
const plates = require("./lib/plates");
// Extract missing minimums on demand (Claude reads the FAA plate once; cached for the chart cycle).
async function ensureMins(items) {
  if (!HAS_KEY || !items.length) return 0;
  const { db, added } = await plates.ensure(items, m => console.log(m));
  if (added) core.initMinimums(db);
  return added;
}

const PORT = process.env.PORT || 8787;
const UA = "ifr-training-planner/0.1 (personal use)";
const BASE = "https://aviationweather.gov/api/data";
const CACHE_MS = 5 * 60 * 1000; // keep well under the 100 req/min limit
const IDS = [...new Set(core.airports.map(a => a.metar).concat(["KAUS", "KSAT", "KACT", "KCLL", "KGRK", "KHYI", "KBAZ", "KSKF", "KRND", "KVCT"]))].join(",");
let cache = { key: "", at: 0, body: "" };

async function get(product, ids) {
  const url = `${BASE}/${product}?ids=${encodeURIComponent(ids)}&format=raw`;
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`${product} HTTP ${r.status}`);
  return r.text();
}
// Weather cache on disk (data/cache/), so restarts don't refetch.
// WX_FREEZE=1 never fetches: always uses the saved copy (for development).
const WX_DISK = path.join(__dirname, "data", "cache", "wx.json");
const FREEZE = !!process.env.WX_FREEZE;
function readDisk() { try { return JSON.parse(fs.readFileSync(WX_DISK, "utf8")); } catch { return null; } }
async function wx(ids) {
  if (process.env.WX_FILE) return fs.readFileSync(process.env.WX_FILE, "utf8");   // offline / tests
  if (cache.key === ids && (FREEZE || Date.now() - cache.at < CACHE_MS)) return cache.body;
  const d = readDisk();
  if (d && d.key === ids && (FREEZE || Date.now() - d.at < CACHE_MS)) { cache = d; return d.body; }
  if (FREEZE && d) { cache = d; return d.body; }   // frozen: use whatever was saved
  const [m, t] = await Promise.allSettled([get("metar", ids), get("taf", ids)]);
  if (m.status === "rejected" && t.status === "rejected") throw m.reason;
  const body = [m, t].map(x => x.status === "fulfilled" ? x.value.trim() : "").join("\n\n") + "\n";
  cache = { key: ids, at: Date.now(), body };
  fs.mkdirSync(path.dirname(WX_DISK), { recursive: true }); fs.writeFileSync(WX_DISK, JSON.stringify(cache));
  console.log("weather fetched from aviationweather.gov");
  return body;
}
const getWx = async () => { const text = await wx(IDS); return { text, WX: core.parseWx(text, Date.now()) }; };

const readBody = req => new Promise((res, rej) => { let b = ""; req.on("data", d => { b += d; if (b.length > 1e6) req.destroy(); }); req.on("end", () => res(b)); req.on("error", rej); });
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  try {
    if (u.pathname === "/wx") {
      const ids = (u.searchParams.get("ids") || "").toUpperCase().replace(/[^A-Z0-9,]/g, "");
      if (!ids) { res.writeHead(400); return res.end("ids required"); }
      const body = await wx(ids);
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "X-Wx-Fetched": String(cache.at || ""), "X-Wx-Frozen": FREEZE ? "1" : "0" });
      return res.end(body);
    }
    if (u.pathname === "/api/agent" && req.method === "GET") return json(res, 200, { enabled: HAS_KEY });
    if (u.pathname === "/api/agent" && req.method === "POST") {
      if (!HAS_KEY) return json(res, 503, { error: "No API key. Start with ANTHROPIC_API_KEY_FILE=..." });
      const { history, settings } = JSON.parse(await readBody(req) || "{}");
      if (!Array.isArray(history) || !history.length) return json(res, 400, { error: "history required" });
      const base = Object.assign({}, core.DEFAULTS, settings || {});
      base.equipment = Object.assign({}, core.DEFAULTS.equipment, (settings || {}).equipment);
      base.personal = Object.assign({}, core.DEFAULTS.personal, (settings || {}).personal);
      const out = await runAgent({ core, getWx, base, history: history.slice(-20), ensureMins });
      console.log("agent:", out.trace.map(t => t.tool).join(", ") || "(no tools)");
      return json(res, 200, out);
    }
    if (u.pathname === "/api/minimums" && req.method === "POST") {
      if (!HAS_KEY) return json(res, 503, { error: "No API key" });
      const { items } = JSON.parse(await readBody(req) || "{}");
      const list = (Array.isArray(items) ? items : []).slice(0, 30).filter(i => i && i.airport && i.procedure);
      const added = await ensureMins(list);
      return json(res, 200, { added, db: plates.loadDb() });
    }
    if (u.pathname === "/" || u.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(__dirname, "index.html")));
    }
    res.writeHead(404); res.end("not found");
  } catch (e) {
    console.error(e.message);
    json(res, 502, { error: e.message });
  }
}).listen(PORT, () => console.log(`IFR planner: http://localhost:${PORT}  (weather ${FREEZE ? "FROZEN (cached copy)" : "live, cached 5 min"}, agent ${HAS_KEY ? "on" : "off: no API key"}, minimums ${fs.existsSync(MINS) ? "loaded" : "not extracted"})`));
