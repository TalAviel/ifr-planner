const test = require("node:test");
const assert = require("node:assert");
const core = require("../core.js").init(require("../data/airports.json"), require("../data/stations.json"));

test("approach classification", () => {
  assert.deepStrictEqual(core.variants("ILS OR LOC RWY 35").map(v => v.t), ["ILS", "LOC"]);
  assert.strictEqual(core.variants("RNAV (RNP) Z RWY 22")[0].t, null);
  assert.strictEqual(core.variants("COPTER VOR RWY 33")[0].t, null);
  assert.strictEqual(core.variants("LOC BC RWY 17")[0].t, "LOC BC");
});

test("equipment filters approaches", () => {
  const cll = core.findAirport("KCLL");
  const noVor = core.usable(cll, { gps: true, loc: true, gs: true, vor: false });
  assert.ok(!noVor.some(u => u.t === "VOR"));
  const vor = core.usable(cll, { gps: true, loc: true, gs: true, vor: true });
  assert.ok(vor.some(u => u.t === "VOR"));
  const gsOff = core.usable(cll, { gps: true, loc: true, gs: false });
  assert.strictEqual(gsOff.find(u => u.n === "ILS OR LOC RWY 35").t, "LOC");
});

test("METAR and TAF parsing", () => {
  const ref = Date.UTC(2026, 11, 11, 3, 0);
  const WX = core.parseWx(`METAR KACT 110251Z 22003KT 2SM BR OVC006 06/M01 A3029
TAF KACT 110250Z 1103/1124 27004KT P6SM SKC
  FM111200 21004KT 3SM BR OVC008 TEMPO 1112/1114 1SM OVC003`, ref);
  assert.strictEqual(WX.KACT.metar.c, 600);
  assert.strictEqual(WX.KACT.metar.v, 2);
  assert.strictEqual(core.cat(WX.KACT.metar), "IFR");
  const w = core.wxAt(WX, core.findAirport("KACT"), Date.UTC(2026, 11, 11, 13, 0));
  assert.strictEqual(w.c, 800);           // FM group used, TEMPO ignored
  assert.strictEqual(core.cat(w), "IFR");
});

test("plan: 3 approaches, KEDC, deterministic", () => {
  const o = { depTime: Date.UTC(2026, 11, 11, 13, 0), targetMin: 150, tolMin: 30 };
  const a = core.plan(o, {}), b = core.plan(o, {});
  assert.ok(a.routes.length > 0);
  assert.deepStrictEqual(a.routes.map(r => core.summarize(r, a.home).route), b.routes.map(r => core.summarize(r, b.home).route));
  for (const r of a.routes) {
    assert.strictEqual(r.s.length, 2);                       // KEDC > B > C > KEDC
    assert.ok(core.nm(a.home.lat, a.home.lon, r.s[0].lat, r.s[0].lon) >= 50);
    assert.ok(!r.s.some(x => core.BC.has(x.id)));            // Class C skipped by default
    r.ch.forEach((c, i) => assert.ok(r.stops[i].iaps.includes(c.n)));  // only published procedures
  }
});

test("plan: required kinds and latest return", () => {
  const dep = Date.UTC(2026, 11, 11, 15, 0);
  const res = core.plan({ depTime: dep, targetMin: 180, tolMin: 60, equipment: { vor: true }, require: ["VOR", "LOC"], latestReturn: dep + 4 * 3600e3 }, {});
  assert.ok(res.routes.length > 0);
  for (const r of res.routes) {
    const k = new Set(r.ch.map(c => c.t.replace(" BC", "")));
    assert.ok(k.has("VOR") && k.has("LOC"));
    assert.ok(dep + r.tot * 6e4 <= dep + 4 * 3600e3);
  }
});

test("minimums: line choice and go/no-go", () => {
  const golden = require("../evals/minimums.golden.json"), plates = {};
  for (const [k, g] of Object.entries(golden)) if (!k.startsWith("_")) plates[k] = { airport: g.airport, procedure: g.procedure, lines: g.lines.map(l => ({ ...l, na: false })) };
  core.initMinimums({ plates });
  const lpv = core.pickMinimums("KEDC", "RNAV (GPS) RWY 13", "RNAV", { waas: true });
  assert.strictEqual(lpv.kind, "LPV");
  assert.strictEqual(core.pickMinimums("KEDC", "RNAV (GPS) RWY 13", "RNAV", { waas: false }).kind, "LNAV");
  assert.strictEqual(core.pickMinimums("KLZZ", "VOR-A", "VOR", {}).kind, "CIRCLING");
  const pm = { ceilMargin: 200, visMargin: 0.5 };
  assert.strictEqual(core.approachCheck({ c: 600, v: 2 }, lpv, pm).status, "GO");        // 250+200=450 ft, 1.25 sm
  assert.strictEqual(core.approachCheck({ c: 400, v: 2 }, lpv, pm).status, "MARGINAL");
  assert.strictEqual(core.approachCheck({ c: 200, v: 2 }, lpv, pm).status, "NO-GO");
  assert.strictEqual(core.approachCheck({ c: 99999, v: 0.5 }, lpv, pm).status, "NO-GO");
  core.initMinimums(null);
});

test("alternate rule (91.169)", () => {
  const ref = Date.UTC(2026, 11, 11, 3, 0);
  const WX = core.parseWx(`TAF KEDC 110250Z 1103/1124 18005KT P6SM BKN015 FM111600 20008KT P6SM BKN030`, ref);
  const home = core.findAirport("KEDC");
  assert.strictEqual(core.alternateCheck(WX, home, Date.UTC(2026, 11, 11, 14, 0)).required, true);
  assert.strictEqual(core.alternateCheck(WX, home, Date.UTC(2026, 11, 11, 18, 0)).required, false);
});

test("evaluate a given route", () => {
  const res = core.plan({ depTime: Date.UTC(2026, 11, 11, 13, 0), route: ["KCLL", "KT74"] }, {});
  assert.strictEqual(res.routes.length, 1);
  assert.strictEqual(core.summarize(res.routes[0], res.home).route, "KEDC > KCLL > KT74 > KEDC");
  const bad = core.plan({ route: ["KLZZ"], approaches: ["VOR-A"], napp: 2 }, {});   // VOR off by default
  assert.strictEqual(bad.routes.length, 0);
});

test("wind, likely runway, approaches for runway", () => {
  const ref = Date.UTC(2026, 11, 11, 3, 0);
  const WX = core.parseWx(`METAR KCLL 110253Z 34012G18KT 10SM CLR 09/M01 A3030`, ref);
  assert.deepStrictEqual([WX.KCLL.metar.wd, WX.KCLL.metar.ws, WX.KCLL.metar.wg], [340, 12, 18]);
  const cll = core.findAirport("KCLL"), w = core.wxAt(WX, cll, ref);
  const lr = core.likelyRunway(cll, w);
  assert.strictEqual(lr.status, "likely");
  assert.ok(lr.best.id === "35" || lr.best.id === "29", lr.best.id);
  const ap = core.approachesFor(cll, "35", { gps: true, loc: true, gs: true });
  assert.strictEqual(ap.mode, "straight-in");
  assert.ok(ap.list.some(x => x.n === "ILS OR LOC RWY 35"));
  const calm = core.likelyRunway(cll, { wd: 340, ws: 3 });
  assert.strictEqual(calm.status, "light wind");
  const lzz = core.findAirport("KLZZ");
  assert.strictEqual(core.approachesFor(lzz, "16", { gps: true }).mode, "possibly circling");
});

test("runway layout: ends sit where you touch down", () => {
  const L = id => core.runwayLayout(core.findAirport(id));
  const at = (lay, end) => { for (const r of lay) { const i = r.ends.indexOf(end); if (i >= 0) return i ? r.b : r.a; } };
  const cll = L("KCLL");
  assert.ok(at(cll, "17").y < 0 && at(cll, "35").y > 0, "17 north, 35 south");
  assert.ok(at(cll, "11").x < 0 && at(cll, "29").x > 0, "11 west, 29 east");
  for (const r of cll) for (const p of [r.a, r.b]) assert.ok(Math.hypot(p.x, p.y) <= 0.5 + 1e-9, "fits in radius 0.5");
  const aus = L("KAUS");
  assert.ok(at(aus, "18L").x > at(aus, "18R").x, "18L east of 18R");
  assert.ok(at(aus, "36R").x > at(aus, "36L").x, "36R east of 36L");
});

test("NASR: closed runways dropped, headings from thresholds", () => {
  const edc = core.findAirport("KEDC");
  assert.deepStrictEqual(edc.rwys.map(r => r.ends.join("/")), ["13/31"], "16/34 closed indefinitely");
  assert.ok(Math.abs(edc.rwys[0].hdg[0] - 132) <= 2 && Math.abs(edc.rwys[0].hdg[1] - 312) <= 2);
  const { closedFor } = require("../scripts/nasr.js");
  assert.ok(closedFor([{ REMARK: "CLSD INDEFLY." }]));
  assert.ok(!closedFor([{ REMARK: "WEST 1240 FT CLSD, 1763 FT RMNG." }]));
  for (const a of require("../data/airports.json")) for (const n of a.iaps) { const m = n.match(/RWY (\d{1,2}[LRC]?)/); if (m) assert.ok(a.rwys.some(r => r.ends.some(e => e.replace(/^0/, "") === m[1].replace(/^0/, ""))), a.id + " " + n); }
});

test("CIFP: names map to coded procedures; KEDC RNAV 13 path lengths", () => {
  core.initCifp(require("../data/cifp.json"));
  assert.deepStrictEqual(core.cifpIds("RNAV (GPS) Y RWY 18L"), ["R18LY", "P18LY"]);
  assert.deepStrictEqual(core.cifpIds("LOC BC RWY 17"), ["B17"]);
  assert.ok(core.cifpIds("RNAV (GPS) Y RWY 04").includes("R04-Y"));
  assert.ok(core.cifpFor(core.findAirport("KSAT"), "RNAV (GPS) Y RWY 04", "RNAV"), "KSAT R04-Y found");
  assert.strictEqual(core.cifpIds("VOR-A")[0], "VOR-A");
  const edc = core.findAirport("KEDC"), o = { profile: core.DEFAULTS.profile, apMode: "vectors", missedMode: "published" };
  const ap = core.approachPath(edc, { n: "RNAV (GPS) RWY 13", t: "RNAV" }, o, edc);
  assert.strictEqual(ap.src, "CIFP");
  assert.ok(Math.abs(ap.inNm - 7.9) < 0.2, "3 nm vectors + FAF IKOXE to MAP RW13 4.9 nm: " + ap.inNm);
  assert.ok(Math.abs(ap.missNm - 11.2) < 0.2, "MAP to CIRMU: " + ap.missNm);
  const full = core.approachPath(edc, { n: "RNAV (GPS) RWY 13", t: "RNAV" }, Object.assign({}, o, { apMode: "full" }), core.findAirport("KHYI"));
  assert.ok(Math.abs(full.inNm - 15.9) < 0.2, "via TXAAS (nearest IAF from the south-west): " + full.inNm);
  const cll = core.findAirport("KCLL");
  assert.strictEqual(core.approachPath(cll, { n: "ILS OR LOC RWY 35", t: "ILS" }, o, edc).src, "fixed", "not in CIFP -> fixed time");
});

test("runway in use limits which approaches are offered", () => {
  core.initMinimums(require("../data/minimums.json"));
  const cll = core.findAirport("KCLL"), e = { gps: true, waas: true, loc: true, gs: true, vor: true }, o = Object.assign({}, core.DEFAULTS);
  const list = core.usable(cll, e), w = { wd: 170, ws: 15 };
  const opt = core.windOptions(cll, list, w, o), by = n => opt.find(u => u.n === n);
  assert.strictEqual(by("RNAV (GPS) RWY 17").circ, false, "straight-in to the best runway");
  const r35 = by("RNAV (GPS) RWY 35"); assert.ok(!r35 || r35.circ, "15 kt tailwind: circle or drop");
  const edc = core.findAirport("KEDC");
  assert.deepStrictEqual(core.windOptions(edc, core.usable(edc, e), { wd: 220, ws: 25 }, o), [], "crosswind over 15 kt on the only runway");
});

test("calibration: KEDC > KCLL > T74 > KEDC near the real 2.5 h", () => {
  const r = core.plan({ route: ["KCLL", "T74"], depTime: Date.UTC(2026, 11, 12, 14), equipment: { gps: true, waas: true, loc: true, gs: true, vor: true },
    approaches: ["RNAV (GPS) RWY 35", "RNAV (GPS) RWY 17", "RNAV (GPS) RWY 13"] }, {});
  assert.ok(Math.abs(r.routes[0].tot - 150) <= 20, "block " + r.routes[0].tot.toFixed(0) + " min vs 150 flown");
});

test("CIFP extract: ARINC 424 records -> transitions, final, missed", () => {
  const { extract } = require("../scripts/cifp.js");
  const lines = require("fs").readFileSync(__dirname + "/fixtures/kedc-r13.arinc", "utf8").split("\n");
  const p = extract(lines, ["KEDC"]).KEDC.R13;
  assert.deepStrictEqual(Object.keys(p.t).sort(), ["DARTE", "TXAAS"]);
  assert.deepStrictEqual(p.f.map(l => l[0] + ":" + l[4]), ["FESIS:I", "IKOXE:F", "JIDKI:", "RW13:M"], "LPV continuation record skipped");
  assert.deepStrictEqual(p.m.map(l => l[1]), ["CA", "DF", "HM"]);
  assert.strictEqual(p.m[0][5], 870); assert.strictEqual(p.m[0][6], 126.4); assert.strictEqual(p.m[2][7], 4);
});

test("CIFP compact form round-trips", () => {
  const { encode, decode } = require("../scripts/cifp.js"), d = require("../data/cifp.json");
  const sub = { KEDC: d.procs.KEDC, KAUS: d.procs.KAUS };
  assert.deepStrictEqual(decode(encode(sub)), sub);
});
