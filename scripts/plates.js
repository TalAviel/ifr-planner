// Bulk / manual plate extraction. Normally the server extracts plates on demand and caches them.
// Usage:
//   node scripts/plates.js                 download plates for the cycle (default 2612)
//   node scripts/plates.js --extract       extract minimums for all plates (needs API key)
//   node scripts/plates.js --extract --only 05891R13.PDF,00928IL35.PDF   just these
//   options: --cycle 2613  --force (re-extract)  --limit 20
const path = require("path");
const { loadEnv, loadKey } = require("../lib/env");
const ROOT = path.join(__dirname, "..");
loadEnv(ROOT); loadKey();
const P = require("../lib/plates");
const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i < 0 ? d : (process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : true); };
if (arg("cycle", null)) P.setCycle(arg("cycle"));
const EXTRACT = !!arg("extract", false), FORCE = !!arg("force", false);
const ONLY = arg("only", null) ? String(arg("only")).split(",") : null, LIMIT = +arg("limit", 0) || Infinity;

(async () => {
  const idx = await P.getIndex();
  let todo = ONLY ? idx.filter(p => ONLY.includes(p.pdf)) : idx;
  console.log(`${todo.length} plates for ${new Set(todo.map(p => p.airport)).size} airports (cycle ${P.cycle})`);
  for (const p of todo) await P.download(p);
  if (!EXTRACT) return;
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("No API key. Set ANTHROPIC_API_KEY_FILE.");
  const db = P.loadDb();
  todo = todo.filter(p => FORCE || !db.plates[p.pdf]).slice(0, LIMIT);
  let n = 0, flagged = 0, inTok = 0, outTok = 0;
  for (const p of todo) {
    try {
      const { rec, usage } = await P.extractOne(p, db);
      inTok += usage?.input_tokens || 0; outTok += usage?.output_tokens || 0; n++; if (rec.check.issues.length) flagged++;
      console.log(`${p.airport} ${p.procedure}: ${rec.lines.map(l => `${l.kind} ${l.alt ?? "?"}/${l.height ?? "?"}-${l.vis ?? "?"}`).join(", ")}${rec.check.issues.length ? "  ⚠ " + rec.check.issues.join("; ") : ""}`);
      P.saveDb(db);
    } catch (e) { console.error(`${p.pdf}: ${e.message}`); }
  }
  console.log(`Extracted ${n}, flagged ${flagged}. Tokens in ${inTok}, out ${outTok}. Saved ${path.relative(ROOT, P.OUT)}`);
})().catch(e => { console.error(e.message); process.exit(1); });
