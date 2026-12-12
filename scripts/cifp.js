#!/usr/bin/env node
// FAA CIFP (ARINC 424 v18, 28-day cycle) -> approach legs with fix coordinates in data/cifp.json.
//
//   node scripts/cifp.js --download 261126     fetch https://aeronav.faa.gov/Upload_313-d/cifp/CIFP_261126.zip
//   node scripts/cifp.js --zip path/CIFP.zip 261126
//
// Not for navigation (FAA CIFP customer agreement). Used for planning: approach path length and map lines.
// extract() is plain JS with no Node APIs so the same code can run in a browser.
"use strict";

// Column positions are 0-based offsets into the 132-character ARINC 424 record.
function extract(lines, airports) {
  const want = new Set(airports), ll = s => {
    if (!/^[NS]\d{8}[EW]\d{9}$/.test(s)) return null;
    const d = (x, n) => (+x.slice(1, 1 + n) + +x.slice(1 + n, 3 + n) / 60 + +x.slice(3 + n) / 360000) * (/[SW]/.test(x[0]) ? -1 : 1);
    return [+d(s.slice(0, 9), 2).toFixed(4), +d(s.slice(9), 3).toFixed(4)];
  };
  const num = (s, k = 1) => { s = s.trim(); return /^-?\d+$/.test(s) ? +s / k : null; };
  // Fix tables. Enroute waypoints and navaids are global; terminal ones are per airport.
  const fx = {};
  const put = (key, c) => { if (c && !fx[key]) fx[key] = c; };
  for (const l of lines) {
    if (l.length < 60 || l[0] !== "S") continue;
    const sec = l[4];
    if (sec === "E" && l[5] === "A") put("EA|" + l.slice(13, 18).trim() + "|" + l.slice(19, 21), ll(l.slice(32, 51)));
    else if (sec === "D" && l[5] === " ") put("D|" + l.slice(13, 17).trim(), ll(l.slice(32, 51)) || ll(l.slice(55, 74)));
    else if (sec === "D" && l[5] === "B") put("DB|" + l.slice(13, 17).trim(), ll(l.slice(32, 51)));
    else if (sec === "P" && l[5] === " ") {
      const apt = l.slice(6, 10), sub = l[12];
      if (!want.has(apt)) continue;
      if (sub === "C" || sub === "G") put("P" + sub + "|" + apt + "|" + l.slice(13, 18).trim(), ll(l.slice(32, 51)));
      else if (sub === "N" || sub === "I") put("P" + sub + "|" + apt + "|" + l.slice(13, 17).trim(), ll(l.slice(32, 51)));
    }
  }
  const where = (apt, fix, s, sub, region) => {
    if (!fix) return null;
    if (s === "E") return fx["EA|" + fix + "|" + region] || null;
    if (s === "D") return fx[(sub === "B" ? "DB|" : "D|") + fix] || null;
    if (s === "P") return fx["P" + sub + "|" + apt + "|" + fix] || fx["PC|" + apt + "|" + fix] || null;
    return null;
  };
  const out = {};
  for (const l of lines) {
    if (l.length < 100 || !l.startsWith("SUSAP ") || l[12] !== "F") continue;
    const apt = l.slice(6, 10); if (!want.has(apt)) continue;
    const cont = l[38]; if (cont !== "0" && cont !== "1") continue;   // skip continuation records
    const id = l.slice(13, 19).trim(), rt = l[19], tr = l.slice(20, 25).trim(), fix = l.slice(29, 34).trim();
    const c = where(apt, fix, l[36], l[37], l.slice(34, 36));
    const dist = l.slice(74, 78).trim();
    const leg = [fix, l.slice(47, 49), c ? c[0] : null, c ? c[1] : null, l[42] === " " ? "" : l[42],
      num(l.slice(84, 89)), num(l.slice(70, 74), 10), /^T/.test(dist) ? null : num(dist, 10), /^T/.test(dist) ? num(dist.slice(1), 10) : null];
    while (leg.length > 2 && leg[leg.length - 1] == null) leg.pop();   // drop trailing empty fields
    const k = apt.trim(), p = ((out[k] = out[k] || {})[id] = out[k][id] || { rt: null, t: {}, f: [], m: [] });
    if (rt === "A") (p.t[tr || "-"] = p.t[tr || "-"] || []).push(leg);
    else {
      if (p.rt && p.rt !== rt) continue;           // one final route type per ident
      p.rt = rt;
      if (p.f.length && p.f[p.f.length - 1][4] === "M" || p.m.length) p.m.push(leg); else p.f.push(leg);
    }
  }
  return out;
}

// Compact text form (about half the JSON size; used to move data between machines by hand):
// "@APT", "=FIX lat lon" (per airport), "#ID RT" or "#ID RT =OTHER" (identical legs), then "t NAME legs" / "f legs" / "m legs".
// Leg = fix,pt,role,alt,crs,nm,min (trailing empties dropped), legs separated by spaces, coordinates from the fix table.
function encode(PR) {
  const out = [];
  for (const a in PR) {
    const P = PR[a], fx = {};
    for (const L of Object.values(P).flatMap(p => [...Object.values(p.t).flat(), ...p.f, ...p.m])) {
      if (!L[0] || L[2] == null) continue; const c = fx[L[0]];
      if (c && (c[0] !== L[2] || c[1] !== L[3])) throw new Error("fix name collision " + a + " " + L[0]);
      fx[L[0]] = [L[2], L[3]];
    }
    out.push("@" + a); for (const k in fx) out.push(`=${k} ${fx[k][0]} ${fx[k][1]}`);
    const seen = {}, lg = L => { const t = [L[0], L[1], L[4] ?? "", L[5] ?? "", L[6] ?? "", L[7] ?? "", L[8] ?? ""]; while (t.length > 3 && t[t.length - 1] === "") t.pop(); return t.join(","); };
    for (const id in P) {
      const p = P[id], body = JSON.stringify({ t: p.t, f: p.f, m: p.m });
      if (seen[body]) { out.push(`#${id} ${p.rt} =${seen[body]}`); continue; }
      seen[body] = id; out.push(`#${id} ${p.rt}`);
      for (const tr in p.t) out.push(`t ${tr} ` + p.t[tr].map(lg).join(" "));
      out.push("f " + p.f.map(lg).join(" ")); out.push("m " + p.m.map(lg).join(" "));
    }
  }
  return out.join("\n") + "\n";
}
function decode(txt) {
  const R = {}; let A, fx, P;
  const leg = s => { const t = s.split(","), c = t[0] ? fx[t[0]] : null, L = [t[0], t[1], c ? c[0] : null, c ? c[1] : null, t[2] || ""];
    L.push(...[3, 4, 5, 6].map(i => t[i] === undefined || t[i] === "" ? null : +t[i])); while (L.length > 2 && L[L.length - 1] == null) L.pop(); return L; };
  for (const line of txt.split("\n")) {
    if (!line) continue; const c = line[0], r = line.slice(1);
    if (c === "@") { A = r; R[A] = {}; fx = {}; }
    else if (c === "=") { const [k, la, lo] = r.split(" "); fx[k] = [+la, +lo]; }
    else if (c === "#") { const [id, rt, ref] = r.split(" "); if (ref) { R[A][id] = JSON.parse(JSON.stringify(Object.assign({}, R[A][ref.slice(1)], { rt }))); P = null; } else P = R[A][id] = { rt, t: {}, f: [], m: [] }; }
    else if (c === "t") { const [, tr, ...ls] = line.split(" "); P.t[tr] = ls.map(leg); }
    else if (c === "f") P.f = line.slice(2).split(" ").filter(Boolean).map(leg);
    else if (c === "m") P.m = line.slice(2).split(" ").filter(Boolean).map(leg);
  }
  return R;
}

// Leg: [fix, pathTerm, lat, lon, role(A IAF, B IF/IAF, I IF, F FAF, M MAP), alt ft, course deg, dist nm, time min]
const LEG = ["fix", "pt", "lat", "lon", "role", "alt", "crs", "nm", "min"];

if (typeof module !== "undefined") module.exports = { extract, encode, decode, LEG };

if (typeof require !== "undefined" && require.main === module) (async () => {
  const fs = require("fs"), path = require("path"), zlib = require("zlib"), { unzip } = require("./nasr.js"), { cifpIds } = require("../core.js");
  const ROOT = path.join(__dirname, ".."), args = process.argv.slice(2), aps = JSON.parse(fs.readFileSync(path.join(ROOT, "data/airports.json"), "utf8"));
  const dl = args.indexOf("--download"), zp = args.indexOf("--zip");
  let buf, cycle;
  if (dl >= 0) {
    cycle = args[dl + 1]; if (!/^\d{6}$/.test(cycle || "")) throw new Error("usage: --download YYMMDD (e.g. 261126)");
    const url = `https://aeronav.faa.gov/Upload_313-d/cifp/CIFP_${cycle}.zip`; console.log("downloading", url);
    const r = await fetch(url, { headers: { "User-Agent": "ifr-planner (training tool)" } }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    buf = Buffer.from(await r.arrayBuffer());
  } else if (zp >= 0) { buf = fs.readFileSync(args[zp + 1]); cycle = args[zp + 2] || "unknown"; }
  else throw new Error("usage: --download YYMMDD | --zip file.zip YYMMDD");
  const files = unzip(buf), name = Object.keys(files).find(n => /^FAACIFP/.test(n));
  // CIFP airport key: ICAO id, or the FAA id padded to 4 characters when there is no ICAO id.
  const procs = extract(files[name]().split(/\r?\n/), aps.flatMap(a => [a.id, a.faa.padEnd(4)]));
  fs.writeFileSync(path.join(ROOT, "data/cifp.json"), JSON.stringify({ cycle, leg: LEG, procs }) + "\n");
  let n = 0, miss = [];
  for (const a of aps) for (const p of a.iaps) { const ids = cifpIds(p), have = procs[a.id] || procs[a.faa] || {}; if (ids.some(i => have[i])) n++; else miss.push(`${a.id} ${p}`); }
  console.log(`CIFP ${cycle}: ${Object.keys(procs).length} airports, ${n} procedures mapped, ${miss.length} not in CIFP or unmapped`);
  miss.forEach(m => console.log("  " + m));
})().catch(e => { console.error(e.message); process.exit(1); });
