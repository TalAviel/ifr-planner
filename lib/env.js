// Loads KEY=VALUE lines from .env (if present) into process.env. Never logs values.
const fs = require("fs"), path = require("path");
function loadEnv(dir) {
  const f = path.join(dir || path.join(__dirname, ".."), ".env");
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
// Key can also live in its own file: ANTHROPIC_API_KEY_FILE=/path/to/file (first line = key).
function loadKey() {
  if (process.env.ANTHROPIC_API_KEY) return true;
  let f = process.env.ANTHROPIC_API_KEY_FILE; if (!f) return false;
  f = f.replace(/^~(?=\/)/, require("os").homedir());
  try { const k = fs.readFileSync(f, "utf8").split(/\r?\n/)[0].trim(); if (k) { process.env.ANTHROPIC_API_KEY = k; return true; } } catch (e) { console.error("Cannot read key file:", f); }
  return false;
}
module.exports = { loadEnv, loadKey };
