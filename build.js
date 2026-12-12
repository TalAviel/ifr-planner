// Builds the single-file index.html from src/page.html + core.js + data/*.json.
const fs = require("fs"), path = require("path");
const r = f => fs.readFileSync(path.join(__dirname, f), "utf8");
const out = r("src/page.html")
  .replace("__CORE__", () => r("core.js"))
  .replace("__AIRPORTS__", () => r("data/airports.json").trim())
  .replace("__STATIONS__", () => r("data/stations.json").trim())
  .replace("__CIFP__", () => fs.existsSync(path.join(__dirname, "data/cifp.json")) ? r("data/cifp.json").trim() : "null")
  .replace("__MINIMUMS__", () => fs.existsSync(path.join(__dirname, "data/minimums.json")) ? r("data/minimums.json").trim() : "null");
fs.writeFileSync(path.join(__dirname, "index.html"), out);
console.log("index.html built:", out.length, "bytes");
