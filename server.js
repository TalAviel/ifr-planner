// IFR planner local server. Node 18+, no dependencies.
// Run: node server.js   then open http://localhost:8787
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 8787;
const UA = "ifr-training-planner/0.1 (personal use)";
const BASE = "https://aviationweather.gov/api/data";
const CACHE_MS = 5 * 60 * 1000; // keep well under the 100 req/min limit
let cache = { key: "", at: 0, body: "" };

async function get(product, ids) {
  const url = `${BASE}/${product}?ids=${encodeURIComponent(ids)}&format=raw`;
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`${product} HTTP ${r.status}`);
  return r.text();
}

async function wx(ids) {
  if (cache.key === ids && Date.now() - cache.at < CACHE_MS) return cache.body;
  const [m, t] = await Promise.allSettled([get("metar", ids), get("taf", ids)]);
  if (m.status === "rejected" && t.status === "rejected") throw m.reason;
  const body = [m, t].map(x => x.status === "fulfilled" ? x.value.trim() : "").join("\n\n") + "\n";
  cache = { key: ids, at: Date.now(), body };
  return body;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  try {
    if (u.pathname === "/wx") {
      const ids = (u.searchParams.get("ids") || "").toUpperCase().replace(/[^A-Z0-9,]/g, "");
      if (!ids) { res.writeHead(400); return res.end("ids required"); }
      const body = await wx(ids);
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(body);
    }
    if (u.pathname === "/" || u.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(__dirname, "index.html")));
    }
    res.writeHead(404); res.end("not found");
  } catch (e) {
    console.error(e.message);
    res.writeHead(502, { "Content-Type": "text/plain" }); res.end(e.message);
  }
}).listen(PORT, () => console.log(`IFR planner: http://localhost:${PORT}`));
