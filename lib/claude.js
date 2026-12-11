// Minimal Claude Messages API client (no dependencies). Key from ANTHROPIC_API_KEY.
const API = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com") + "/v1/messages";
const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";

async function messages(body, { retries = 3 } = {}) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY not set (put it in .env)");
  for (let i = 0; ; i++) {
    const r = await fetch(API, {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(Object.assign({ model: MODEL(), max_tokens: 2048 }, body)),
    });
    if (r.ok) return r.json();
    const txt = await r.text();
    if ((r.status === 429 || r.status >= 500) && i < retries) { await new Promise(s => setTimeout(s, 2000 * (i + 1))); continue; }
    throw new Error(`Claude API ${r.status}: ${txt.slice(0, 300)}`);
  }
}
module.exports = { messages, MODEL };
