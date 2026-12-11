// Rough text extraction from PDF content streams (Flate). Used only to verify that numbers
// the model reports actually appear on the plate. Returns "" if nothing could be read.
const zlib = require("zlib");
function pdfText(buf) {
  const s = buf.toString("latin1"); const out = [];
  const re = /stream\r?\n/g; let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length, end = s.indexOf("endstream", start); if (end < 0) break;
    const raw = Buffer.from(s.slice(start, end), "latin1");
    let data; try { data = zlib.inflateSync(raw).toString("latin1"); } catch { try { data = zlib.inflateRawSync(raw).toString("latin1"); } catch { continue; } }
    const str = /\(((?:\\.|[^\\)])*)\)/g; let t;
    while ((t = str.exec(data))) out.push(t[1].replace(/\\([()\\])/g, "$1"));
    re.lastIndex = end;
  }
  return out.join(" ");
}
module.exports = { pdfText };
