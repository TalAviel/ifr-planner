#!/usr/bin/env node
// FAA NASR (28-day subscription) -> runways and airport data in data/airports.json.
//
//   node scripts/nasr.js --download 2026-11-26   fetch APT CSV zip from nfdc.faa.gov, write data/nasr.txt
//   node scripts/nasr.js --zip path/to/APT_CSV.zip  same, from a zip you downloaded
//   node scripts/nasr.js                          apply data/nasr.txt to data/airports.json
//
// data/nasr.txt keeps only the rows and columns we use, for our airports (small, reviewable in git).
// Zero dependencies: the zip is read with Node's zlib.
"use strict";
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const ROOT = path.join(__dirname, ".."), AP = path.join(ROOT, "data/airports.json"), OUT = path.join(ROOT, "data/nasr.txt");

const COLS = {
  base: ["ARPT_ID", "LAT_DECIMAL", "LONG_DECIMAL", "ELEV", "TWR_TYPE_CODE"],
  rwy: ["ARPT_ID", "RWY_ID", "RWY_LEN", "RWY_WIDTH", "SURFACE_TYPE_CODE", "COND", "RWY_LGT_CODE"],
  end: ["ARPT_ID", "RWY_END_ID", "TRUE_ALIGNMENT", "LAT_DECIMAL", "LONG_DECIMAL", "TDZ_ELEV"],
  rmk: ["ARPT_ID", "ELEMENT", "REMARK"],
};

function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip file");
  const n = buf.readUInt16LE(e + 10), files = {}; let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < n; i++) {
    const m = buf.readUInt16LE(p + 10), cs = buf.readUInt32LE(p + 20), fl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + fl);
    files[name] = () => { const s = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), d = buf.subarray(s, s + cs); return (m === 0 ? d : zlib.inflateRawSync(d)).toString("utf8"); };
    p += 46 + fl + xl + cl;
  }
  return files;
}

function csv(t) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { row.push(f); f = ""; }
    else if (ch === "\n") { row.push(f.replace(/\r$/, "")); rows.push(row); row = []; f = ""; } else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const h = rows.shift(); return rows.filter(r => r.length > 1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

// Same text format as data/nasr.txt: cycle, then "#"-separated tables "name|cols" + comma rows.
function subset(files, cycle, ids) {
  const get = n => csv(files[n]()).filter(r => ids.has(r.ARPT_ID));
  const heli = r => /^H\d/.test(r.RWY_ID);
  const t = {
    base: get("APT_BASE.csv"),
    rwy: get("APT_RWY.csv").filter(r => !heli(r)),
    end: get("APT_RWY_END.csv").filter(r => !heli(r)),
    rmk: get("APT_RMK.csv").filter(r => /^RUNWAY/.test(r.TAB_NAME) && /CLSD|CLOSED/.test(r.REMARK)),
  };
  return [cycle, ...Object.keys(COLS).map(k => k + "|" + COLS[k].join(",") + "\n" + t[k].map(r => COLS[k].map(c => r[c]).join(",")).join("\n"))].join("\n#\n") + "\n";
}

function parse(txt) {
  const [cycle, ...parts] = txt.trim().split("\n#\n"), out = { cycle };
  for (const p of parts) {
    const [head, ...lines] = p.split("\n"), [name, cols] = head.split("|"), cs = cols.split(",");
    // last column may contain commas (remarks)
    out[name] = lines.filter(Boolean).map(l => { const v = l.split(","), r = v.slice(0, cs.length - 1); r.push(v.slice(cs.length - 1).join(",")); return Object.fromEntries(cs.map((c, i) => [c, r[i]])); });
  }
  return out;
}

const R = Math.PI / 180;
function bearing(a, b) { const y = Math.sin((b[1] - a[1]) * R) * Math.cos(b[0] * R), x = Math.cos(a[0] * R) * Math.sin(b[0] * R) - Math.sin(a[0] * R) * Math.cos(b[0] * R) * Math.cos((b[1] - a[1]) * R); return (Math.atan2(y, x) / R + 360) % 360; }
const num = s => (s === "" || s == null ? null : +s);
// "CLSD INDEFLY." or "CLOSED INDEFINITELY" closes the runway. Partial closures stay, with a note.
const closedFor = rmk => rmk.some(r => /^(CLSD|CLOSED)( INDEF\w*)?\.?$/.test(r.REMARK.trim()));

function apply(n, airports) {
  const changes = [];
  for (const a of airports) {
    const b = n.base.find(r => r.ARPT_ID === a.faa);
    if (!b) { changes.push(`${a.id}: not in NASR, kept as is`); continue; }
    a.lat = +b.LAT_DECIMAL; a.lon = +b.LONG_DECIMAL; a.elev = Math.round(+b.ELEV); a.twr = b.TWR_TYPE_CODE;
    const before = (a.rwys || []).map(r => r.ends.join("/")).join(" ");
    a.rwys = [];
    for (const r of n.rwy.filter(r => r.ARPT_ID === a.faa)) {
      const ids = r.RWY_ID.split("/"), rmk = n.rmk.filter(x => x.ARPT_ID === a.faa && x.ELEMENT === r.RWY_ID);
      if (r.SURFACE_TYPE_CODE === "WATER") continue;
      if (closedFor(rmk)) { changes.push(`${a.id}: ${r.RWY_ID} closed (${rmk.map(x => x.REMARK).join(" ")})`); continue; }
      const ends = ids.map(id => n.end.find(e => e.ARPT_ID === a.faa && e.RWY_END_ID === id));
      if (ids.length !== 2 || ends.some(e => !e)) { changes.push(`${a.id}: ${r.RWY_ID} skipped (ends missing)`); continue; }
      const thr = ends.map(e => [num(e.LAT_DECIMAL), num(e.LONG_DECIMAL)]), hasThr = thr.every(t => t[0] != null && t[1] != null);
      // Heading: NASR true alignment, else from the threshold coordinates.
      const hdg = ends.map((e, i) => { const t = num(e.TRUE_ALIGNMENT); if (t != null) return t % 360; return hasThr ? Math.round(bearing(thr[i], thr[1 - i])) : null; });
      const rw = { ends: ids, hdg, len: num(r.RWY_LEN), wid: num(r.RWY_WIDTH), surf: r.SURFACE_TYPE_CODE, lit: !!r.RWY_LGT_CODE, cond: r.COND || null, tdze: ends.map(e => num(e.TDZ_ELEV)) };
      if (hasThr) rw.thr = thr;
      if (rmk.length) rw.note = rmk.map(x => x.REMARK).join(" ");
      a.rwys.push(rw);
    }
    const after = a.rwys.map(r => r.ends.join("/")).join(" ");
    if (before !== after) changes.push(`${a.id}: runways ${before || "-"} -> ${after || "-"}`);
  }
  return changes;
}

async function main() {
  const args = process.argv.slice(2), airports = JSON.parse(fs.readFileSync(AP, "utf8")), ids = new Set(airports.map(a => a.faa));
  const dl = args.indexOf("--download"), zp = args.indexOf("--zip");
  if (dl >= 0 || zp >= 0) {
    let buf, cycle;
    if (dl >= 0) {
      cycle = args[dl + 1]; if (!/^\d{4}-\d{2}-\d{2}$/.test(cycle || "")) throw new Error("usage: --download YYYY-MM-DD (cycle effective date)");
      const d = new Date(cycle + "T00:00:00Z"), tag = `${String(d.getUTCDate()).padStart(2, "0")}_${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })}_${d.getUTCFullYear()}`;
      const url = `https://nfdc.faa.gov/webContent/28DaySub/extra/${tag}_APT_CSV.zip`;
      console.log("downloading", url);
      const r = await fetch(url, { headers: { "User-Agent": "ifr-planner (training tool)" } }); if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      buf = Buffer.from(await r.arrayBuffer());
    } else { buf = fs.readFileSync(args[zp + 1]); cycle = args[zp + 2] || "unknown"; }
    fs.writeFileSync(OUT, subset(unzip(buf), cycle, ids)); console.log("wrote", path.relative(ROOT, OUT));
  }
  const n = parse(fs.readFileSync(OUT, "utf8"));
  const changes = apply(n, airports);
  fs.writeFileSync(AP, JSON.stringify(airports) + "\n");
  console.log(`NASR ${n.cycle}: ${airports.length} airports updated`); changes.forEach(c => console.log("  " + c));
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { parse, apply, unzip, subset, closedFor };
