// Compares extracted minimums (data/minimums.json) with hand-checked labels (evals/minimums.golden.json).
// Usage: node scripts/eval-minimums.js
const path = require("path");
const ROOT = path.join(__dirname, "..");
const golden = require(path.join(ROOT, "evals", "minimums.golden.json"));
let db; try { db = require(path.join(ROOT, "data", "minimums.json")); } catch { console.error("No data/minimums.json. Run: node scripts/plates.js --extract"); process.exit(1); }

let fields = 0, correct = 0, rowsExp = 0, rowsFound = 0, extra = 0, plates = 0, platesPerfect = 0;
for (const [pdf, g] of Object.entries(golden)) {
  if (pdf.startsWith("_")) continue;
  const got = db.plates[pdf]; plates++;
  if (!got) { console.log(`MISSING ${pdf} ${g.airport} ${g.procedure}`); rowsExp += g.lines.length; fields += g.lines.length * 3; continue; }
  const errs = [];
  const used = new Set();
  for (const gl of g.lines) {
    rowsExp++;
    const i = got.lines.findIndex((l, j) => !used.has(j) && l.kind === gl.kind);
    if (i < 0) { errs.push(`no ${gl.kind} row`); fields += 3; continue; }
    used.add(i); rowsFound++; const l = got.lines[i];
    for (const [k, gv] of [["alt", gl.alt], ["height", gl.height], ["vis", gl.vis]]) {
      fields++; if (l[k] != null && Math.abs(l[k] - gv) < 1e-6) correct++; else errs.push(`${gl.kind} ${k}: got ${l[k]}, want ${gv}`);
    }
  }
  extra += got.lines.filter((l, j) => !used.has(j)).length;
  if (g.faf_to_map_nm != null && got.faf_to_map_nm !== g.faf_to_map_nm) errs.push(`faf_to_map: got ${got.faf_to_map_nm}, want ${g.faf_to_map_nm}`);
  if (!errs.length) platesPerfect++;
  console.log(`${errs.length ? "FAIL" : "PASS"} ${g.airport} ${g.procedure}${errs.length ? "  " + errs.join("; ") : ""}`);
}
console.log(`\nPlates fully correct: ${platesPerfect}/${plates}`);
console.log(`Rows found: ${rowsFound}/${rowsExp} (extra rows: ${extra})`);
console.log(`Field accuracy (alt, height, vis): ${correct}/${fields} = ${(100 * correct / Math.max(fields, 1)).toFixed(1)}%`);
const flagged = Object.values(db.plates).filter(p => p.check && p.check.issues.length).length;
console.log(`Self-check flags across all ${Object.keys(db.plates).length} extracted plates: ${flagged}`);
