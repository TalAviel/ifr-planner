// FAA plate download + Claude extraction of Category A minimums, with a long-lived cache
// (data/minimums.json, valid for the whole 28-day chart cycle). Used by the server (on demand) and scripts/plates.js (bulk).
const fs = require("fs"), path = require("path");
const { messages, MODEL } = require("./claude");
const { pdfText } = require("./pdftext");
const ROOT = path.join(__dirname, "..");
let CYCLE = process.env.DTPP_CYCLE || "2612";
const BASE = () => `https://aeronav.faa.gov/d-tpp/${CYCLE}`;
const PLATES = () => path.join(ROOT, "data", "plates", CYCLE);
const OUT = path.join(ROOT, "data", "minimums.json");
const UA = { "User-Agent": "ifr-training-planner/0.1 (personal use)" };
const airports = require("../data/airports.json");
const byFaa = new Map(airports.map(a => [a.faa, a]));
const unxml = s => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");

async function getIndex() {
  const f = path.join(PLATES(), "index.json");
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  console.log("Downloading d-TPP metafile", CYCLE, "...");
  const r = await fetch(`${BASE()}/xml_data/d-tpp_Metafile.xml`, { headers: UA });
  if (!r.ok) throw new Error("metafile HTTP " + r.status);
  const xml = await r.text(), list = [];
  for (const blk of xml.split("<airport_name").slice(1)) {
    const id = (blk.match(/apt_ident="([^"]+)"/) || [])[1]; const a = byFaa.get(id); if (!a) continue;
    for (const rec of blk.split("<record>").slice(1)) {
      const g = t => unxml(((rec.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || "").trim());
      if (g("chart_code") !== "IAP") continue;
      const name = g("chart_name"), pdf = g("pdf_name");
      if (a.iaps.includes(name) && pdf) list.push({ airport: a.id, faa: id, procedure: name, pdf });
    }
  }
  fs.mkdirSync(PLATES(), { recursive: true }); fs.writeFileSync(f, JSON.stringify(list, null, 1));
  return list;
}

async function download(p) {
  const f = path.join(PLATES(), p.pdf); if (fs.existsSync(f)) return f;
  const r = await fetch(`${BASE()}/${p.pdf}`, { headers: UA }); if (!r.ok) throw new Error(`${p.pdf} HTTP ${r.status}`);
  fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); return f;
}

const TOOL = {
  name: "record_minimums",
  description: "Record the Category A landing minimums printed in this approach chart's minimums table.",
  input_schema: {
    type: "object", required: ["lines"],
    properties: {
      lines: { type: "array", description: "One entry per row of the minimums table, top to bottom.", items: {
        type: "object", required: ["label", "kind", "cat_a"],
        properties: {
          label: { type: "string", description: "Row label exactly as printed, e.g. 'LPV DA', 'S-ILS 35', 'LNAV MDA', 'S-14', 'CIRCLING'." },
          kind: { type: "string", enum: ["LPV", "LNAV/VNAV", "LNAV", "ILS", "LOC", "VOR", "NDB", "CIRCLING", "OTHER"],
            description: "Row type. S-ILS = ILS, S-LOC = LOC, straight-in row on a VOR chart = VOR, on an NDB chart = NDB." },
          cat_a: { type: "object", required: ["na"], properties: {
            na: { type: "boolean", description: "True if Category A is marked NA or not authorized." },
            alt_ft: { type: ["integer", "null"], description: "DA or MDA in feet MSL, the large number before the dash." },
            height_ft: { type: ["integer", "null"], description: "HAT or HAA in feet, the smaller number after it." },
            vis_text: { type: ["string", "null"], description: "Visibility as printed, e.g. '3/4', '1', '1 3/8', 'RVR 24'." },
            vis_sm: { type: ["number", "null"], description: "Visibility in statute miles as a decimal (RVR 24 = 0.5, RVR 40 = 0.75, RVR 50 = 1)." } } } } } },
      faf_to_map_nm: { type: ["number", "null"], description: "Distance in the 'FAF to MAP' timing table, if the chart has one." },
      notes: { type: "string", description: "Anything important about minimums (e.g. 'when local altimeter not received', 'NA at night'). Empty if none." },
    },
  },
};
const PROMPT = (p) => `This is the FAA instrument approach chart "${p.procedure}" at ${p.airport}.
Read ONLY the landing minimums table at the bottom. Report Category A for every row.
Copy numbers exactly as printed. If a value is not legible, use null. Do not infer or compute values.
Respond only by calling the record_minimums tool once.`;

function validate(rec, p, text) {
  const a = airports.find(x => x.id === p.airport), issues = [];
  const tx = text.replace(/\s+/g, " ");
  for (const l of rec.lines) {
    const c = l.cat_a || {}; if (c.na) continue;
    if (c.alt_ft == null || c.height_ft == null) { issues.push(`${l.label}: missing value`); continue; }
    // DA/MDA minus HAT/HAA should equal touchdown or airport elevation (allow 60 ft for TDZE vs field elevation).
    if (Math.abs(c.alt_ft - c.height_ft - a.elev) > 60) issues.push(`${l.label}: ${c.alt_ft}-${c.height_ft} vs elev ${a.elev}`);
    if (tx && (!tx.includes(String(c.alt_ft)) || !tx.includes(String(c.height_ft)))) issues.push(`${l.label}: number not found in plate text`);
  }
  if (!rec.lines.length) issues.push("no lines");
  return { text_checked: !!tx, issues };
}

async function extract(p, file) {
  const data = fs.readFileSync(file).toString("base64");
  const res = await messages({
    max_tokens: 1500,
    tools: [TOOL],   // some models reject forced tool_choice, so ask for the call in the prompt
    messages: [{ role: "user", content: [
      { type: "document", source: { type: "base64", media_type: "application/pdf", data } },
      { type: "text", text: PROMPT(p) } ] }],
  });
  const tu = (res.content || []).find(b => b.type === "tool_use" && b.name === TOOL.name);
  let rec = tu && tu.input;
  if (!rec) { const t = (res.content || []).filter(b => b.type === "text").map(b => b.text).join("\n"); const m = t.match(/\{[\s\S]*\}/); try { rec = m && JSON.parse(m[0]); } catch {} }
  if (!rec || !Array.isArray(rec.lines)) throw new Error("model did not return minimums");
  const lines = (rec.lines || []).map(l => ({ label: l.label, kind: l.kind, na: !!(l.cat_a && l.cat_a.na),
    alt: l.cat_a?.alt_ft ?? null, height: l.cat_a?.height_ft ?? null, vis_text: l.cat_a?.vis_text ?? null, vis: l.cat_a?.vis_sm ?? null }));
  return { airport: p.airport, procedure: p.procedure, lines, faf_to_map_nm: rec.faf_to_map_nm ?? null, notes: rec.notes || "",
    usage: res.usage, raw: rec };
}


function loadDb() { const db = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { plates: {} }; if (db.cycle && db.cycle !== CYCLE) db.plates = {}; db.cycle = CYCLE; return db; }
function saveDb(db) { db.model = MODEL(); db.note = "Category A minimums extracted by Claude from FAA d-TPP plates. Verify against the chart before flight."; fs.writeFileSync(OUT, JSON.stringify(db, null, 1)); }

// Extract one plate (download if needed) and store it in db. Returns the record.
async function extractOne(p, db) {
  const file = await download(p);
  const rec = await extract(p, file);
  rec.check = validate({ lines: rec.raw.lines || [] }, p, pdfText(fs.readFileSync(file)));
  const usage = rec.usage; delete rec.raw; delete rec.usage;
  db.plates[p.pdf] = rec; return { rec, usage };
}

// Make sure these approaches have minimums. items: [{airport, procedure}]. Extracts missing ones (cached for the cycle).
let busy = Promise.resolve();
function ensure(items, log = () => {}) {
  const run = async () => {
    const idx = await getIndex(), db = loadDb(); let added = 0;
    const want = items.map(it => idx.find(p => p.airport === it.airport && p.procedure === it.procedure)).filter(Boolean);
    const todo = [...new Map(want.filter(p => !db.plates[p.pdf]).map(p => [p.pdf, p])).values()];
    for (let i = 0; i < todo.length; i += 3) {
      await Promise.all(todo.slice(i, i + 3).map(async p => {
        try { await extractOne(p, db); added++; log(`minimums: ${p.airport} ${p.procedure}`); } catch (e) { log(`minimums failed ${p.pdf}: ${e.message}`); }
      }));
      saveDb(db);
    }
    return { db, added };
  };
  const pr = busy.then(run, run); busy = pr.catch(() => {}); return pr;   // one extraction batch at a time
}

module.exports = { getIndex, download, extract, validate, extractOne, ensure, loadDb, saveDb, OUT, setCycle: c => { CYCLE = String(c); }, get cycle() { return CYCLE; } };
