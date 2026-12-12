// IFR planner core: deterministic logic shared by the browser UI, the server and the agent tools.
// No DOM access. Works as a browser global (IFRCore) and as a Node module.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.IFRCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const R = Math.PI / 180;
  const nm = (a, b, c, d) => { const p1 = a * R, p2 = c * R, dl = (d - b) * R; return 3440.065 * 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2)); };
  const crs = (a, b, c, d) => { const p1 = a * R, p2 = c * R, dl = (d - b) * R; return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / R + 360) % 360; };

  const EQUIPMENT = [["gps", "IFR GPS", 1], ["waas", "WAAS", 1], ["vor", "VOR", 0], ["loc", "LOC", 1], ["gs", "GS (ILS)", 1], ["dme", "DME", 0], ["adf", "ADF", 0]];
  const MIL = new Set(["KGRK"]);           // joint civil / Army (Robert Gray AAF); military-only fields are not in the dataset
  const BC = new Set(["KAUS", "KSAT"]);    // Class C (Wikipedia list of US Class C airports); no Class B airports in dataset

  const DEFAULTS = {
    home: "KEDC", depTime: null, targetMin: 120, tolMin: 30, napp: 3, homeApproach: true,
    allowRepeat: false, skipBC: true, skipMil: false, minFirstNm: 50, maxNm: 75,
    equipment: { gps: true, waas: true, vor: false, loc: true, gs: true, dme: false, adf: false },
    profile: { tas: 105, alt: 5000, cr: 600, ctas: 75, dr: 500, gph: 8.5, apm: 15, taxi: 10, tin: 5 },
    weights: { I: 6, V: 6, T: 4, P: 2 },
    whatIf: { c: null, v: null },
    require: [],      // approach kinds that must appear, e.g. ["VOR","LOC"]
    include: [],      // airport ids that must be stops
    exclude: [],      // airport ids that must not be stops
    latestReturn: null, // ms epoch; routes must end (engine shutdown) by then
    personal: { ceilMargin: 200, visMargin: 0.5, floorC: 0, floorV: 0 }, // personal minimums, relative to the approach's published minimums
  };

  let AP = [], ST = {};
  function init(airports, stations) { AP = airports; ST = stations || {}; return api; }
  const findAirport = (v) => { v = String(v || "").trim().toUpperCase(); return AP.find(a => a.id === v || a.faa === v || a.id === "K" + v) || null; };

  // ---- approach classification
  function variants(n) {
    if (/^COPTER/.test(n)) return [{ t: null, why: "helicopter only" }];
    if (/RNAV \(RNP\)/.test(n)) return [{ t: null, why: "RNP AR — not for C172" }];
    if (/CAT II/.test(n)) return [{ t: null, why: "CAT II needs authorization" }];
    if (/^ILS OR LOC/.test(n)) return [{ t: "ILS", req: ["loc", "gs"] }, { t: "LOC", req: ["loc"] }];
    if (/^ILS/.test(n)) return [{ t: "ILS", req: ["loc", "gs"] }];
    if (/^LOC BC/.test(n)) return [{ t: "LOC BC", req: ["loc"] }];
    if (/^LOC/.test(n)) return [{ t: "LOC", req: ["loc"] }];
    if (/^VOR\/DME OR GPS/.test(n)) return [{ t: "VOR", req: ["vor", "dmeg"] }, { t: "RNAV", req: ["gps"], ov: 1 }];
    if (/^VOR\/DME/.test(n)) return [{ t: "VOR", req: ["vor", "dmeg"] }];
    if (/^VOR/.test(n)) return [{ t: "VOR", req: ["vor"] }];
    if (/^RNAV \(GPS\)/.test(n)) return [{ t: "RNAV", req: ["gps"] }];
    if (/^NDB/.test(n)) return [{ t: "NDB", req: ["adf"] }];
    return [{ t: null, why: "unrecognized" }];
  }
  const has = (e, r) => r === "dmeg" ? (e.dme || e.gps) : !!e[r];
  function usable(a, e) { const out = []; for (const n of a.iaps) { const vs = variants(n).filter(v => v.t && v.req.every(r => has(e, r))); if (vs.length) out.push({ n, t: vs[0].t, ov: vs[0].ov }); } return out; }
  const kindKey = t => t.replace(" BC", "");

  // ---- weather parsing (raw METAR/TAF text)
  function vis(tok, prev) { let m; if (tok === "P6SM") return 7; if ((m = tok.match(/^M?(\d+)\/(\d+)SM$/))) { let v = m[1] / m[2]; if (/^\d$/.test(prev || "")) v += +prev; return v; } if ((m = tok.match(/^(\d+)SM$/))) return +m[1]; if (/^\d{4}$/.test(tok) && !/^\d{4}\/\d{4}$/.test(tok)) return tok === "9999" ? 7 : +tok / 1609; return null; }
  function wxOf(toks) { let v = null, c = null, wd, ws, wg; toks.forEach((t, i) => { const wm = t.match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT$/); if (wm && ws === undefined) { wd = wm[1] === "VRB" ? null : +wm[1]; ws = +wm[2]; wg = wm[3] ? +wm[3] : null; } const x = vis(t, toks[i - 1]); if (x != null && v == null) v = x; const m = t.match(/^(BKN|OVC|VV)(\d{3})/); if (m) { const h = +m[2] * 100; if (c == null || h < c) c = h; } if (/^(SKC|CLR|NSC|CAVOK)$/.test(t) && c == null) c = 99999; }); return { v, c, wd, ws, wg }; }
  function parseWx(txt, refMs) {
    const ref = new Date(refMs || Date.now());
    const T = String(txt || "").toUpperCase().replace(/=/g, " ").split(/\s+/).filter(Boolean), reps = []; let cur = null;
    const yr = ref.getUTCFullYear(), mo = ref.getUTCMonth(), rd = ref.getUTCDate();
    const day = (d, h, mi) => { let m = mo; if (d < rd - 15) m++; if (d > rd + 15) m--; return Date.UTC(yr, m, d, h, mi || 0); };
    for (let i = 0; i < T.length; i++) {
      const t = T[i];
      if (/^[A-Z][A-Z0-9]{3}$/.test(t) && /^\d{6}Z$/.test(T[i + 1] || "")) {
        const isT = (T[i - 1] === "TAF" || T[i - 2] === "TAF" || /^\d{4}\/\d{4}$/.test(T[i + 2] || ""));
        cur = { id: t, taf: isT, t: day(+T[i + 1].slice(0, 2), +T[i + 1].slice(2, 4), +T[i + 1].slice(4, 6)), seg: [] }; reps.push(cur); i++;
        if (isT) { const m = (T[i + 1] || "").match(/^(\d\d)(\d\d)\/(\d\d)(\d\d)$/); if (m) { cur.from = day(+m[1], +m[2]); cur.to = day(+m[3], +m[4]); i++; } cur.seg.push({ at: cur.from, toks: [] }); } else cur.toks = [];
        continue;
      }
      if (!cur) continue;
      if (cur.taf) {
        let m = t.match(/^FM(\d\d)(\d\d)(\d\d)$/); if (m) { cur.seg.push({ at: day(+m[1], +m[2], +m[3]), toks: [] }); cur.skip = 0; continue; }
        if (t === "BECMG" && (m = (T[i + 1] || "").match(/^(\d\d)(\d\d)\/\d{4}$/))) { cur.seg.push({ at: day(+m[1], +m[2]), toks: [], bec: 1 }); cur.skip = 0; i++; continue; }
        if (/^(TEMPO|PROB\d\d)$/.test(t)) { cur.skip = 1; continue; } if (t === "TAF" || /^(AMD|COR)$/.test(t)) continue;
        if (!cur.skip) cur.seg[cur.seg.length - 1].toks.push(t);
      } else if (t === "RMK") cur.done = 1; else if (!cur.done) cur.toks.push(t);
    }
    const S = {};
    for (const r of reps) {
      const s = S[r.id] || (S[r.id] = {});
      if (r.taf) { let last = { v: null, c: null }; r.segs = r.seg.map(g => { const w = wxOf(g.toks); const o = { at: g.at, v: w.v ?? (g.bec ? last.v : null), c: w.c ?? (g.bec ? last.c : null), ws: w.ws ?? (g.bec ? last.ws : undefined), wd: w.ws !== undefined ? w.wd : (g.bec ? last.wd : undefined), wg: w.ws !== undefined ? w.wg : (g.bec ? last.wg : undefined) }; last = o; return o; }); if (!s.taf || r.t > s.taf.t) s.taf = r; }
      else { const w = wxOf(r.toks); r.v = w.v; r.c = w.c; r.wd = w.wd; r.ws = w.ws; r.wg = w.wg; if (!s.metar || r.t > s.metar.t) s.metar = r; }
    }
    return S;
  }
  function rawFor(txt, id) {
    const L = String(txt || "").split(/\n/); let m = null, t = [], inT = false;
    for (const l of L) {
      const u = l.trim(); if (!u) { inT = false; continue; }
      if (new RegExp("^(METAR |SPECI )?" + id + " \\d{6}Z").test(u)) { m = u; inT = false; continue; }
      if (new RegExp("^TAF( AMD| COR)? " + id + " ").test(u)) { t = [u]; inT = true; continue; }
      if (/^(TAF|METAR|SPECI) /.test(u) || /^[A-Z][A-Z0-9]{3} \d{6}Z/.test(u)) { inT = false; continue; }
      if (inT) t.push(u);
    }
    return { metar: m, taf: t.join("\n") || null };
  }
  const stationPos = id => { const p = ST[id]; if (p) return { lat: p[0], lon: p[1], elev: p[2] }; const a = AP.find(x => x.metar === id); return a ? { lat: a.lat, lon: a.lon, elev: a.elev } : null; };
  function wxAt(WX, a, t, whatIf) {
    const near = [];
    for (const id in WX) { const p = stationPos(id); if (!p) continue; near.push({ id, d: nm(a.lat, a.lon, p.lat, p.lon), el: p.elev }); }
    near.sort((x, y) => x.d - y.d);
    for (const s of near) {
      if (s.d > 30) break; const W = WX[s.id];
      if (W.taf && t >= W.taf.from && t < W.taf.to) { let g = null; for (const x of W.taf.segs) if (x.at <= t) g = x; if (g && (g.c != null || g.v != null)) return { c: g.c, v: g.v, wd: g.wd, ws: g.ws, wg: g.wg, src: `TAF ${s.id}` + (s.d > 3 ? ` (${Math.round(s.d)} nm)` : ""), el: s.el }; }
      if (W.metar && Math.abs(t - W.metar.t) < 2.5 * 3600e3) return { c: W.metar.c, v: W.metar.v, wd: W.metar.wd, ws: W.metar.ws, wg: W.metar.wg, src: `METAR ${s.id}` + (s.d > 3 ? ` (${Math.round(s.d)} nm)` : ""), el: s.el };
    }
    if (whatIf && (whatIf.c != null || whatIf.v != null)) return { c: whatIf.c ?? 99999, v: whatIf.v ?? 10, src: "what-if", el: a.elev };
    return null;
  }
  const cat = w => !w ? "?" : (w.c != null && w.c < 500) || (w.v != null && w.v < 1) ? "LIFR" : (w.c != null && w.c < 1000) || (w.v != null && w.v < 3) ? "IFR" : (w.c != null && w.c <= 3000) || (w.v != null && w.v <= 5) ? "MVFR" : "VFR";

  // ---- approach minimums (from data/minimums.json, extracted from FAA plates)
  let MINS = {};
  function initMinimums(db) { MINS = {}; if (db && db.plates) for (const k in db.plates) { const p = db.plates[k]; MINS[p.airport + "|" + p.procedure] = Object.assign({ pdf: k }, p); } return api; }
  const platesFor = (airport, proc) => MINS[airport + "|" + proc] || null;
  // Best usable minimums line for this approach and equipment. kind = planner kind (ILS, LOC, LOC BC, RNAV, VOR, NDB).
  function pickMinimums(airport, proc, kind, e) {
    const p = platesFor(airport, proc); if (!p) return null;
    const ok = l => !l.na && l.height != null && l.vis != null, find = k => p.lines.find(l => l.kind === k && ok(l));
    let line = null;
    if (kind === "ILS") line = find("ILS");
    else if (kind === "LOC" || kind === "LOC BC") line = find("LOC");
    else if (kind === "RNAV") line = (e.waas && (find("LPV") || find("LNAV/VNAV"))) || find("LNAV");
    else if (kind === "VOR" || kind === "NDB") line = find(kind);
    line = line || find("CIRCLING");
    return line ? Object.assign({ pdf: p.pdf }, line) : null;
  }
  // Compare forecast at ETA with published minimums plus personal margins.
  function approachCheck(w, line, pm) {
    if (!line) return { status: "NO DATA", why: "no minimums data for this approach" };
    const needC = Math.max(line.height + pm.ceilMargin, pm.floorC || 0), needV = Math.max(line.vis + pm.visMargin, pm.floorV || 0);
    const base = { line: line.kind, published: `${line.height} ft / ${line.vis} sm`, personal: `${needC} ft / ${needV} sm` };
    if (!w) return Object.assign(base, { status: "NO WX", why: "no forecast or report at ETA" });
    const c = w.c == null ? 99999 : w.c, v = w.v == null ? 10 : w.v;
    if (c < line.height || v < line.vis) return Object.assign(base, { status: "NO-GO", why: `forecast ${c >= 90000 ? "no ceiling" : c + " ft"} / ${v} sm is below published minimums` });
    if (c < needC || v < needV) return Object.assign(base, { status: "MARGINAL", why: `forecast ${c >= 90000 ? "no ceiling" : c + " ft"} / ${v} sm is below your personal minimums` });
    return Object.assign(base, { status: "GO", why: `forecast ${c >= 90000 ? "no ceiling" : c + " ft"} / ${v} sm` });
  }
  // 14 CFR 91.169(b): alternate needed unless, from 1 h before to 1 h after ETA, ceiling >= 2000 ft and vis >= 3 sm.
  function alternateCheck(WX, dest, eta, whatIf) {
    const ws = [-1, -0.5, 0, 0.5, 1].map(h => wxAt(WX, dest, eta + h * 3600e3, whatIf));
    if (ws.some(w => !w)) return { required: null, why: `no forecast for ${dest.id} around ETA` };
    const bad = ws.find(w => (w.c != null && w.c < 2000) || (w.v != null && w.v < 3));
    return bad ? { required: true, why: `${dest.id} forecast ${bad.c >= 90000 ? "no ceiling" : bad.c + " ft"} / ${bad.v} sm within 1 h of ETA (${bad.src})` }
      : { required: false, why: `${dest.id} forecast at least 2000 ft / 3 sm from 1 h before to 1 h after ETA` };
  }
  const RANK = { "GO": 0, "NO WX": 1, "NO DATA": 1, "MARGINAL": 2, "NO-GO": 3 };

  // ---- runways and approaches by wind
  // Runway ends with true headings (OurAirports). Wind from METAR/TAF is true.
  function runwayEnds(a) { const out = []; for (const r of a.rwys || []) r.ends.forEach((id, i) => { const h = r.hdg[i] ?? (parseInt(id) * 10 || null); if (h != null) out.push({ id, hdg: h, len: r.len, surf: r.surf, estHdg: r.hdg[i] == null }); }); return out; }
  // Likely runway in use from wind. Light/variable wind: undetermined.
  function likelyRunway(a, w, calmKt = 5) {
    const ends = runwayEnds(a);
    if (!ends.length) return { status: "no runway data", ends };
    if (!w || w.ws == null) return { status: "no wind data", ends };
    if (w.ws <= calmKt || w.wd == null) return { status: w.wd == null ? "variable wind" : "light wind", wind: w, ends };
    const comp = ends.map(e => { const d = (w.wd - e.hdg) * R; const xs = w.ws * Math.sin(d); return Object.assign({}, e, { head: Math.round(w.ws * Math.cos(d)), cross: Math.round(Math.abs(xs)), from: xs > 0.5 ? "R" : xs < -0.5 ? "L" : "" }); })
      .sort((x, y) => y.head - x.head || (y.len || 0) - (x.len || 0));
    return { status: "likely", best: comp[0], ends: comp, wind: w };
  }
  // Runway layout for a mini diagram. Unit coords, north up, y down, fits in radius 0.5.
  // Uses FAA NASR runway-end coordinates when present; else runways cross at the center and L/R parallels are offset.
  function runwayLayout(a) {
    const rs = (a.rwys || []).filter(r => r.ends && r.ends.length === 2);
    if (rs.length && rs.every(r => r.thr)) {
      const pts = rs.flatMap(r => r.thr), la = pts.reduce((s, p) => s + p[0], 0) / pts.length, lo = pts.reduce((s, p) => s + p[1], 0) / pts.length, kx = Math.cos(la * R);
      const xy = p => ({ x: (p[1] - lo) * kx, y: -(p[0] - la) }), all = pts.map(xy), cx = (Math.min(...all.map(p => p.x)) + Math.max(...all.map(p => p.x))) / 2, cy = (Math.min(...all.map(p => p.y)) + Math.max(...all.map(p => p.y))) / 2;
      const m = Math.max(1e-9, ...all.map(p => Math.hypot(p.x - cx, p.y - cy))) * 2;
      const f = p => { const q = xy(p); return { x: (q.x - cx) / m, y: (q.y - cy) / m }; };
      return rs.map(r => ({ ends: r.ends, len: r.len, a: f(r.thr[0]), b: f(r.thr[1]) }));
    }
    const max = Math.max(1, ...rs.map(r => r.len || 0));
    return rs.map(r => {
      const h = (r.hdg[0] ?? parseInt(r.ends[0]) * 10) * R, k = (r.len || max) / max / 2, dx = Math.sin(h), dy = -Math.cos(h);
      const sfx = (r.ends[0].match(/[LRC]$/) || [""])[0], off = sfx === "L" ? -0.12 : sfx === "R" ? 0.12 : 0;
      const ox = Math.cos(h) * off, oy = Math.sin(h) * off;   // right of travel = (cos h, sin h)
      // End i's threshold is where you touch down heading hdg[i]: end 0 sits at -d, end 1 at +d.
      return { ends: r.ends, len: r.len, a: { x: ox - dx * k, y: oy - dy * k }, b: { x: ox + dx * k, y: oy + dy * k } };
    });
  }
  const rwyOf = n => { const m = n.match(/RWY (\d{1,2}[LRC]?)/); return m ? m[1] : null; };
  const sameRwy = (a, b) => a && b && a.replace(/^0/, "") === b.replace(/^0/, "");
  // Approaches that fit the runway in use. Circling-only procedures (e.g. VOR-A) fit any runway.
  function approachesFor(a, end, e) {
    const u = usable(a, e), straight = u.filter(x => sameRwy(rwyOf(x.n), end)), circ = u.filter(x => !rwyOf(x.n));
    if (straight.length) return { mode: "straight-in", list: straight.concat(circ) };
    return { mode: "possibly circling", list: u };
  }

  // ---- performance
  function leg(A, B, p) {
    const d = nm(A.lat, A.lon, B.lat, B.lon), c = crs(A.lat, A.lon, B.lat, B.lon);
    const g1 = p.ctas, g2 = p.tas; let alt = p.alt;   // zero wind
    let cm = Math.max(0, alt - A.elev - 1500) / p.cr, dm = Math.max(0, alt - B.elev - 1500) / p.dr, cd = g1 * cm / 60, dd = g2 * dm / 60;
    if (cd + dd > d) { const k = d / (cd + dd || 1); cm *= k; dm *= k; cd *= k; dd *= k; alt = A.elev + 1500 + cm * p.cr; }
    const crm = (d - cd - dd) / g2 * 60;
    return { A, B, d, c, gs: g2, min: cm + dm + crm, cruiseMin: crm, climbMin: cm, descMin: dm, alt };
  }

  function normalize(o) {
    const d = DEFAULTS, x = Object.assign({}, d, o || {});
    x.equipment = Object.assign({}, d.equipment, (o || {}).equipment);
    x.profile = Object.assign({}, d.profile, (o || {}).profile);
    x.weights = Object.assign({}, d.weights, (o || {}).weights);
    x.whatIf = Object.assign({}, d.whatIf, (o || {}).whatIf);
    x.personal = Object.assign({}, d.personal, (o || {}).personal);
    x.napp = Math.max(1, Math.min(4, Math.round(+x.napp || 3)));
    x.require = (x.require || []).map(s => String(s).toUpperCase());
    x.include = (x.include || []).map(s => (findAirport(s) || {}).id).filter(Boolean);
    x.exclude = (x.exclude || []).map(s => (findAirport(s) || {}).id).filter(Boolean);
    if (!x.depTime) x.depTime = Date.now();
    return x;
  }

  // ---- route planning
  function plan(opts, WX) {
    const o = normalize(opts); WX = WX || {};
    const HOME = findAirport(o.home); if (!HOME) return { error: `Home airport ${o.home} not in dataset`, routes: [] };
    const p = o.profile, e = o.equipment, tgt = o.targetMin, tol = o.tolMin, t0 = +o.depTime;
    const nS = o.napp - (o.homeApproach ? 1 : 0);
    const U = {}; AP.forEach(a => U[a.id] = usable(a, e));
    const dist0 = a => nm(HOME.lat, HOME.lon, a.lat, a.lon);
    const ok = AP.filter(a => a !== HOME && dist0(a) <= (+o.maxNm || 1e9) && U[a.id].length && !(o.skipBC && BC.has(a.id)) && !(o.skipMil && MIL.has(a.id)) && !o.exclude.includes(a.id));
    const routes = []; let widen = 0;
    if (nS < 1) return { home: HOME, routes, U, opts: o, widen };
    const leg0 = (A, B) => leg(A, B, p).min, fixed = p.taxi + p.tin + o.napp * p.apm;
    let widenNow = 0;
    const scoreSeq = (s, filter) => {
        if (filter && o.include.some(id => !s.some(a => a.id === id))) return null;
        const pts = [HOME, ...s, HOME], legs = []; let tot = p.taxi;
        for (let i = 0; i < pts.length - 1; i++) { const L = leg(pts[i], pts[i + 1], p); legs.push(L); tot += L.min; }
        const fly = tot - p.taxi; tot += o.napp * p.apm + p.tin; if (filter && Math.abs(tot - tgt) > tol + widenNow) return null;
        if (filter && o.latestReturn && t0 + tot * 6e4 > +o.latestReturn) return null;
        const stops = o.homeApproach ? [...s, HOME] : [...s]; let best = null;
        const rec = (i, ch) => {
          if (i === stops.length) {
            const k = new Set(ch.map(x => kindKey(x.t)));
            if (o.require.some(r => !k.has(kindKey(r)))) return;
            const sc = k.size * 10 + ch.filter(x => x.t === "ILS").length; if (!best || sc > best.sc) best = { sc, ch: [...ch], k }; return;
          }
          const seen = new Set(), usedN = new Set(ch.filter((c, j) => stops[j] === stops[i]).map(c => c.n));
          for (const u of U[stops[i].id]) { if (usedN.has(u.n) || seen.has(u.t)) return null; seen.add(u.t); ch.push(u); rec(i + 1, ch); ch.pop(); }
        };
        rec(0, []); if (!best) return null;
        let t = t0 + p.taxi * 6e4, imc = 0, wxN = 0; const stopWx = [];
        legs.forEach((L, i) => {
          const wa = wxAt(WX, L.A, t, o.whatIf), tb = t + L.min * 6e4, wb = wxAt(WX, L.B, tb, o.whatIf);
          const inC = w => w && w.c != null && w.c < 90000 && (w.c + (w.el ?? 0)) < L.alt; const f = (inC(wa) ? .5 : 0) + (inC(wb) ? .5 : 0); if (wa || wb) wxN++;
          imc += f * L.cruiseMin + (inC(wb) ? L.descMin : 0) + (inC(wa) ? L.climbMin : 0); t = tb;
          if (i < stops.length) { const ap = wxAt(WX, L.B, t, o.whatIf); stopWx.push({ w: ap, t }); if (ap && ap.c != null && ap.c < 90000 && ap.c + (ap.el ?? 0) < p.alt) imc += p.apm * (ap.c < 1500 ? 1 : .6); t += p.apm * 6e4; }
        });
        const checks = stops.map((a, i) => approachCheck(stopWx[i] && stopWx[i].w, pickMinimums(a.id, best.ch[i].n, best.ch[i].t, e), o.personal));
        const worst = checks.reduce((m, c) => RANK[c.status] > RANK[m] ? c.status : m, "GO");
        const alt = alternateCheck(WX, HOME, t0 + (fly + p.taxi + o.napp * p.apm) * 6e4, o.whatIf);
        const cs = stopWx.filter(x => x.w).map(x => x.w.c == null || x.w.c >= 90000 ? 0 : Math.max(0, Math.min(1, 1 - x.w.c / 5000)));
        const ceil = cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : 0;
        const lowC = Math.min(...stopWx.filter(x => x.w && x.w.c != null).map(x => x.w.c), 99999);
        const kinds = best.k.size, ils = best.ch.some(x => x.t === "ILS"), W = o.weights;
        const sc = (worst === "NO-GO" ? -100 : worst === "MARGINAL" ? -20 : 0) + W.I * ceil * 10 + W.V * kinds * 2.5 + W.T * (1 - Math.abs(tot - tgt) / Math.max(tol, 1)) * 3 + W.P * (ils ? 3 : 0);
        const dist = legs.reduce((x, L) => x + L.d, 0);
        return ({ s, legs, tot, fly, nAp: o.napp, dist, fuel: tot / 60 * p.gph, ch: best.ch, stops, kinds, imc, ceil, lowC, wx: wxN > 0, stopWx, sc, lr: dist >= 250 && kinds >= 3, checks, worst, alt });
    };
    if (o.route) {   // evaluate one given route instead of searching
      const s = o.route.map(findAirport);
      if (s.some(x => !x)) return { error: "unknown airport in route", home: HOME, routes: [], U, opts: o, widen: 0 };
      if (o.approaches) { const st = o.homeApproach ? [...s, HOME] : s; st.forEach((a, i) => { const n = o.approaches[i]; if (n) U[a.id] = U[a.id].filter(u => u.n === n); }); }
      const r = scoreSeq(s, false);
      return { home: HOME, routes: r ? [r] : [], U, opts: o, widen: 0, error: r ? null : "no flyable approach combination for this route with current equipment/requirements" };
    }
    for (widen of [0, 20, 45, 90]) {
      routes.length = 0; const lim = tgt + tol + widen; const seqs = [];
      const grow = (s, t) => {
        const last = s[s.length - 1];
        if (s.length === nS) { const T = t + leg0(last, HOME); if (Math.abs(T - tgt) <= tol + widen) seqs.push(s); return; }
        for (const b of ok) {
          if (b === last) { if (!o.allowRepeat || s.filter(x => x === b).length > 1) continue; } else if (s.includes(b)) continue;
          const t2 = t + leg0(last, b); if (t2 + dist0(b) / p.tas * 60 > lim) continue; grow([...s, b], t2);
        }
      };
      ok.forEach(a => { if (dist0(a) < o.minFirstNm) return; const t = fixed + leg0(HOME, a); if (t > lim) return; grow([a], t); });
      widenNow = widen;
      for (const s of seqs) { const r = scoreSeq(s, true); if (r) routes.push(r); }
      if (routes.length) break;
    }
    routes.sort((a, b) => b.sc - a.sc);
    return { home: HOME, routes, U, opts: o, widen };
  }

  // Compact, JSON-safe description of a route (for the agent and tests).
  function summarize(r, home) {
    const hm = m => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, "0")}`;
    return {
      route: [home.id, ...r.s.map(a => a.id), home.id].join(" > "),
      block: hm(r.tot), block_min: Math.round(r.tot), enroute_min: Math.round(r.fly), distance_nm: Math.round(r.dist),
      approach_kinds: r.kinds,
      approaches: r.stops.map((a, i) => ({ airport: a.id, name: a.name, procedure: r.ch[i].n, kind: r.ch[i].t,
        eta_utc: r.stopWx[i] ? new Date(r.stopWx[i].t).toISOString().slice(11, 16) + "Z" : null,
        eta_local: r.stopWx[i] ? new Date(r.stopWx[i].t).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false }) : null,
        check: r.checks ? r.checks[i] : null,
        wx_at_eta: r.stopWx[i] && r.stopWx[i].w ? { category: cat(r.stopWx[i].w), ceiling_ft: r.stopWx[i].w.c >= 90000 ? null : r.stopWx[i].w.c, vis_sm: r.stopWx[i].w.v, source: r.stopWx[i].w.src } : null })),
      lowest_ceiling_ft: r.lowC >= 90000 ? null : r.lowC, est_imc_min: r.wx ? Math.round(r.imc) : null,
      meets_250nm_3kinds_direct: r.lr,
      go_no_go: r.worst, alternate: r.alt,
    };
  }

  const api = { init, initMinimums, runwayEnds, runwayLayout, likelyRunway, approachesFor, rwyOf, pickMinimums, approachCheck, alternateCheck, platesFor, DEFAULTS, EQUIPMENT, MIL, BC, nm, crs, variants, usable, parseWx, rawFor, wxAt, cat, leg, plan, summarize, findAirport,
    get airports() { return AP; }, get stations() { return ST; } };
  return api;
});
