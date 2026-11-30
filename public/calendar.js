// SPY Calendar, second page (Thomas 2026-11-21): strike view.
// Pick a trade -> Mon-Fri calendar of its trading days (entry blue, short expiry purple) -> click a day -> its 7 strike rows
// (base strike = the trade's strike rounded to $5, -15 .. +15) open under that week. Rows that fail a check are red;
// clicking a red row reads the ONE window again for that day. Same reading and checks as the capture page.
// Writes only the price store (quotes) and the SPY close per day (spy_days). The capture page is not touched.
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const OCR = window.ONEOCR;
const MIN_OK_DIGITS = 0.75;
const CHAINS = ['short', 'long', 'c3', 'c4', 'c5'];
const REQUIRED = ['date_time', 'ticker', 'spy', 'strike', 'short_exp', 'short_bid', 'short_ask', 'long_exp', 'long_bid', 'long_ask'];
const chainNo = p => CHAINS.indexOf(p) + 1;
const LEGS = ['sb', 'sa', 'lb', 'la'], LEG = { sb: 'short bid', sa: 'short ask', lb: 'long bid', la: 'long ask' };
// Dates on this page as ONE shows them (Thomas 2026-11-21): DD MMM YY (DTE to the short expiry).
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const dmy = d => `${d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}`;
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

const S = { trades: [], sel: null, view: null, day: null, jump: 'daily', basis: 'ba', q: '', pf: 'all', mode: 'usd', below: true, stream: null, zones: null, frame: null, cap: null, busy: false, holidays: {}, showZones: false, zoom: 1 };
const store = { get(k, d) { try { const v = localStorage.getItem('spycal.sv.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('spycal.sv.' + k, JSON.stringify(v)); } catch {} } };
try { const v = localStorage.getItem('spycal.skin') || ''; if (v) document.documentElement.dataset.skin = v; } catch {}

// ---------- helpers (same rules as the capture page) ----------
function addDays(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const isWkd = d => [0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) || !!S.holidays[d];
const isHol = d => !!S.holidays[d];
function nextTD(d) { let x = addDays(d, 1); while (isWkd(x)) x = addDays(x, 1); return x; }
function prevTD(d) { let x = addDays(d, -1); while (isWkd(x)) x = addDays(x, -1); return x; }
const mondayOf = d => addDays(d, -((new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7));
function easterOf(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451); return `${y}-${String(Math.floor((h + l - 7 * m + 114) / 31)).padStart(2, '0')}-${String(((h + l - 7 * m + 114) % 31) + 1).padStart(2, '0')}`; }
function monthlyOf(y, m) { const dow = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay(); let s = `${y}-${String(m).padStart(2, '0')}-${String(((5 - dow + 7) % 7) + 15).padStart(2, '0')}`; if (s === addDays(easterOf(y), -2) || (y >= 2022 && m === 6 && s.endsWith('-19'))) s = addDays(s, -1); return s; }
const isMonthly = s => !!s && monthlyOf(+s.slice(0, 4), +s.slice(5, 7)) === s;
const dte = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const num = v => (v === '' || v == null ? NaN : +v);
const f2 = v => (v === '' || v == null || isNaN(v) ? '' : (+v).toFixed(2));
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const isWeekly = s => /^[^A-Za-z0-9]*W(?:EEKLY|KLY|K)?(?![A-Za-z])/i.test(String(s || '').trim());
const dteOf = s => { const m = String(s || '').match(/\(\s*(\d{1,4})\s*\)/); return m ? +m[1] : null; };
const cleanTicker = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
const offName = o => (o > 0 ? `ATM+${o}${S.mode === 'pct' ? ' %' : ''}` : o < 0 ? `ATM−${-o}` : 'ATM');
// Strike rows (Thomas 2026-11-22): $ mode = ATM -15 .. +15; % mode = ATM, +1 .. +5 % (rounded up to $1, $5 where only $5 listed).
const OFFS = () => (S.view && S.view.offs) || (S.mode === 'pct' ? [0, 1, 2, 3, 4, 5] : [-15, -10, -5, 0, 5, 10, 15]);
const NROWS = () => OFFS().length;
const svUrl = d => '/api/strike-view?d=' + encodeURIComponent(d) + (S.mode === 'pct' ? '&m=pct' : '');
function sellPx(b, a) { return S.basis === 'ba' ? b : S.basis === 'mm' ? (b + (b + a) / 2) / 2 : (b + a) / 2; }
function buyPx(b, a) { return S.basis === 'ba' ? a : S.basis === 'mm' ? ((b + a) / 2 + a) / 2 : (b + a) / 2; }

async function api(path, opts = {}) {
  const init = opts.body !== undefined ? { method: opts.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : { method: 'GET' };
  const r = await fetch(path, init), data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status} ${r.statusText}`);
  return data;
}
let msgTimer = null;
function say(text, kind = 'info', ms = 6000) {
  const m = $('msg'); m.className = `msgbar wrap ${kind}`; m.textContent = text; m.hidden = false;
  clearTimeout(msgTimer); if (ms) msgTimer = setTimeout(() => { m.hidden = true; }, ms);
}

// ---------- trade window ----------
const V = () => S.view && !S.view.needEntry ? S.view : null;
const se = () => V().row.short_exp, le = () => V().row.long_exp, entry = () => V().row.entry_date;
const inLastWeek = d => mondayOf(d) === mondayOf(se());
// Jump (Thomas 2026-11-21): Daily = next trading day. Weekly = last trading day of the next week; a weekly jump never
// skips into the last week before the short expiry (most movement): it stops on that week's first trading day. Daily only inside it.
function jumpFrom(d) {
  if (S.jump === 'daily' || inLastWeek(d)) return nextTD(d);
  const nextMon = addDays(mondayOf(d), 7), lastMon = mondayOf(se());
  if (nextMon >= lastMon) { let x = lastMon; while (isWkd(x)) x = addDays(x, 1); return x; }
  let x = addDays(nextMon, 4); while (isWkd(x)) x = addDays(x, -1);
  return x;
}

// ---------- prices of one day: 7 rows ----------
function storedRows(d) {
  const v = V(), q = (v.quotes[d] || {}), s = q[se()] || {}, l = q[le()] || {};
  return v.strikes.map(K => { const a = s[K] || ['', ''], b = l[K] || ['', '']; return { K, sb: a[0] ?? '', sa: a[1] ?? '', lb: b[0] ?? '', la: b[1] ?? '', au: { s: a[2] === 'a', l: b[2] === 'a' } }; });  // au: from the automatic run (v0.24.3)
}
const full = r => LEGS.every(k => r[k] !== '' && r[k] != null);
// Opening-tile strikes (Thomas 2026-11-22): the extra $5 rows stored on the ENTRY day must be on every other day too.
// A day is complete (green dot) only with the 7 rows AND these, both legs on every day.
function xPx(d, K) { const q = (V().quotes[d] || {}), a = (q[se()] || {})[K] || ['', ''], b = (q[le()] || {})[K] || ['', '']; return { K, sb: a[0] ?? '', sa: a[1] ?? '', lb: b[0] ?? '', la: b[1] ?? '' }; }
const xEntry = () => (V().xstrikes || []).filter(K => K > V().k5 && full(xPx(entry(), K)));  // above ATM only (below-ATM trades don't help, Thomas 2026-11-22)
const xOk = (d, K) => full(xPx(d, K));  // both legs on every day, exit day too (prices read from ONE only)
const dayCount = d => { const xs = xEntry(); return { n: storedRows(d).filter(full).length + xs.filter(K => xOk(d, K)).length, N: NROWS() + xs.length }; };
const dayFull = d => { const c = dayCount(d); return c.n === c.N; };
// Row checks (flag, never fix). fail/warn = red row; miss = value not stored (not red).
function rowIssues(d, rows, spy) {
  const out = rows.map(() => []), S0 = num(spy);
  rows.forEach((r, i) => {
    const miss = LEGS.filter(k => r[k] === '' || r[k] == null);
    const both = (b, a) => miss.includes(b) && miss.includes(a);
    if (miss.length) out[i].push({ st: 'miss', txt: miss.length === 4 ? 'not stored' : miss.length === 2 && both('sb', 'sa') ? 'short not stored' : miss.length === 2 && both('lb', 'la') ? 'long not stored' : `missing: ${miss.map(k => LEG[k]).join(', ')}` });
    for (const [n, b, a, e] of [['Short', 'sb', 'sa', se()], ['Long', 'lb', 'la', le()]]) {
      const B = num(r[b]), A = num(r[a]); if (isNaN(B) || isNaN(A)) continue;
      if (B > A) { out[i].push({ st: 'fail', txt: `${n}: bid ${f2(B)} above ask ${f2(A)}` }); continue; }
      // Plausibility as on the capture page: at least the inner value; near the money a time value floor.
      if (isNaN(S0)) continue;
      const mid = (A + B) / 2, K = r.K, iv = Math.max(0, S0 - K), dd = Math.max(0, dte(d, e)), m = Math.abs(S0 / K - 1);
      const floor = m <= 0.03 && dd >= 14 ? 0.008 * S0 * Math.sqrt(dd / 365) : m <= 0.02 && dd >= 5 ? 0.006 * S0 * Math.sqrt(dd / 365) : 0;
      if (A < iv - Math.max(1, 0.005 * S0)) out[i].push({ st: 'warn', kind: 'inner', txt: `${n}: ask ${f2(A)} below inner value ${f2(iv)} (SPY ${f2(S0)})` });
      else if (floor > 0 && mid - iv < floor) out[i].push({ st: 'warn', kind: 'time', txt: `${n}: time value ${f2(mid - iv)} too small (${dd} days, at least ${f2(floor)})` });
    }
    const sm = (num(r.sb) + num(r.sa)) / 2, lm = (num(r.lb) + num(r.la)) / 2;
    // Far from the money the quotes get crazy (Thomas 2026-11-22): far OTM (strike 5 %+ above SPY, or both bids 0.00) or
    // far ITM (strike 5 %+ below SPY: no time value, short and long both = intrinsic value). Acceptable warning there, hard error near the money.
    const otm = (!isNaN(S0) && r.K >= S0 * 1.05) || (num(r.sb) === 0 && num(r.lb) === 0), itm = !isNaN(S0) && r.K <= S0 * 0.95, far = otm || itm;
    if (!isNaN(sm) && !isNaN(lm) && !(lm > sm)) out[i].push(far ? { st: 'warn', kind: 'lms', txt: `Long mid ${f2(lm)} not above short mid ${f2(sm)} (${itm ? 'far ITM' : 'far OTM'})` } : { st: 'fail', txt: `Long mid ${f2(lm)} not above short mid ${f2(sm)}` });
  });
  // Bid/ask switched on read: from the read itself, or (stored day) from sv_ack kinds swap_s / swap_l. Info only, not red.
  const swk = (V().acks || {})[d] || {};
  rows.forEach((r, i) => { const sw = r.sw || { s: (swk[r.K] || []).includes('swap_s'), l: (swk[r.K] || []).includes('swap_l') };
    if (sw.s) out[i].push({ st: 'info', txt: 'Short: bid/ask switched' }); if (sw.l) out[i].push({ st: 'info', txt: 'Long: bid/ask switched' }); });
  // Across strikes: a call is worth less at a higher strike. A mid that rises from K to K+5 = misread or wrong row.
  for (const [n, b, a] of [['Short', 'sb', 'sa'], ['Long', 'lb', 'la']]) {
    for (let i = 0; i + 1 < rows.length; i++) {
      const m1 = (num(rows[i][b]) + num(rows[i][a])) / 2, m2 = (num(rows[i + 1][b]) + num(rows[i + 1][a])) / 2;
      if (!isNaN(m1) && !isNaN(m2) && m2 > m1 + 0.02) {
        const t = `${n} mid rises from ${rows[i].K} (${f2(m1)}) to ${rows[i + 1].K} (${f2(m2)})`;
        // A warning, not a hard error (Thomas 2026-11-22): far OTM, ONE quotes get crazy (e.g. 2020-03 crash). Saved; red until "OK, accept".
        out[i].push({ st: 'warn', kind: 'rise', txt: t }); out[i + 1].push({ st: 'warn', kind: 'rise', txt: t });
      }
    }
  }
  return out;
}
// Stored day: also flag rows identical to the day before (ONE may not have refreshed).
function storedIssues(d) {
  const rows = storedRows(d), iss = rowIssues(d, rows, V().spy[d]);
  if (d > entry()) {
    const p = prevTD(d), prev = storedRows(p);
    rows.forEach((r, i) => { if (full(r) && full(prev[i]) && LEGS.every(k => r[k] === prev[i][k])) iss[i].push({ st: 'warn', kind: 'same', txt: `Same 4 prices as ${dmy(p)}: ONE not refreshed? Capture again.` }); });
  }
  // Warnings you accepted (checked by hand, true) are no longer red.
  const ak = (V().acks || {})[d] || {};
  rows.forEach((r, i) => iss[i].forEach(x => { if (x.st === 'warn' && x.kind && (ak[r.K] || []).includes(x.kind)) x.st = 'ack'; }));
  return { rows, iss };
}
const isRed = list => list.some(x => x.st === 'fail' || x.st === 'warn');

// ---------- loading ----------
async function loadState() {
  const st = await api('/api/state');
  Object.assign(S, { holidays: st.holidays || {}, zones: st.zones, frame: st.frame, version: st.version });
  S.trades = st.trades;  // all monthly trades (Thomas 2026-11-21); without a captured entry they are greyed
  if (!S.sel || !S.trades.some(t => t.entry_date === S.sel)) S.sel = store.get('sel', null);
  if (!S.sel || !S.trades.some(t => t.entry_date === S.sel)) S.sel = (S.trades.find(t => t.cap_strike) || S.trades[0] || {}).entry_date;
}
async function loadView(keepDay) {
  if (!S.sel) { S.view = null; return; }
  S.view = await api(svUrl(S.sel));
  if (!V()) return;
  if (!(keepDay && S.day && S.day >= entry() && S.day <= se())) S.day = firstOpenDay();
}
// First trading day (entry .. today/short expiry) that is not complete or has a red row; else the entry day.
function firstOpenDay() {
  for (let d = entry(); d <= se() && d <= todayISO(); d = nextTD(d)) { const { rows, iss } = storedIssues(d); if (!rows.every(full) || iss.some(isRed)) return d; }
  return entry();
}
// Warning triangle in the trade list (Thomas 2026-11-21): days up to today with strikes missing or red rows.
S.warn = {};
function scanTrade(view) {
  if (!view || view.needEntry) return;
  const keep = S.view; S.view = view; let miss = 0, red = 0, first = '';
  for (let d = entry(); d <= se() && d <= todayISO(); d = nextTD(d)) {
    const { rows, iss } = storedIssues(d), m = !rows.every(full), r = iss.some(isRed);
    if (m) miss++; if (r) red++; if ((m || r) && !first) first = d;
  }
  // Quarter circle (Thomas 2026-11-22): entry day + the last two calendar weeks (to short expiry) have all 7 strikes.
  const w2 = addDays(mondayOf(se()), -7); let q = se() <= todayISO() && dayFull(entry());  // incl. opening-tile strikes
  for (let d = w2 < entry() ? entry() : w2; q && d <= se(); d = nextTD(d)) if (!isHol(d) && !dayFull(d)) q = false;
  // % chip (Thomas 2026-11-22): highest of +5..+1 % whose strike (ATM x (1 + p), rounded UP to $1) is priced in both
  // expiries on the entry day and on the exit day (short expiry: long leg only).
  const cov = view.cover || {}, has = (d, K) => (cov[d] || []).includes(K);
  // Not listed by ONE (Thomas 2026-11-22: then look higher): the $1 strike lies where the chain has only $5 steps, i.e. no
  // strike stored between the two $5 strikes around it on the entry day -> take the next $5 strike above.
  // Same rule as the server (Thomas 2026-11-22): first strike >= ATM x (1 + p) priced in both expiries on the entry day, up to the next $5; else that $5.
  const ent = cov[entry()] || [], need = p => { const K = Math.ceil(view.k5 * (1 + p / 100) - 1e-9), hi = Math.ceil(K / 5) * 5; for (let k = K; k <= hi; k++) if (ent.includes(k)) return k; return hi; };
  let pc = 0;
  if (se() <= todayISO()) for (const p of [5, 4, 3, 2, 1]) {
    const K = need(p);  // Thomas 2026-11-22: entry + exit day only (the last 14 days are filled later if holding pays off)
    if (has(entry(), K) && has(se(), K)) { pc = p; break; }
  }
  const open = se() > todayISO();  // before S.view is restored (else it reads the selected trade)
  // Full green dot (Thomas 2026-11-22): only when EVERY trading day entry .. short expiry has a green day dot (incl. entry-day strikes).
  let all = se() <= todayISO();
  for (let d = entry(); all && d <= se(); d = nextTD(d)) if (!isHol(d) && !dayFull(d)) all = false;
  const e5 = has(entry(), need(5)), exitD = se();
  S.view = keep; S.warn[view.row.entry_date] = { miss, red, first, k5: view.k5, q, pc, top5: need(5), open, e5, exitD, all };
}
async function scanAll() {
  await Promise.all(S.trades.map(t => api(svUrl(t.entry_date)).then(scanTrade).catch(() => {})));
  renderList();
}
async function loadTraining() { OCR.setTraining(await api('/api/training')); }

// ---------- frame source ----------
async function shareWindow() {
  if (window.ONE_LINK && ONE_LINK.embedded) return ONE_LINK.share();  // inside the frame page: one shared connection
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; renderAll(); return; }
  try {
    S.stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'window' }, audio: false });
    const v = $('vid'); v.srcObject = S.stream; await v.play();
    S.stream.getVideoTracks()[0].addEventListener('ended', () => { S.stream = null; renderAll(); });
  } catch (e) { S.stream = null; say('Sharing was cancelled.', 'info'); }
  renderAll();
}
async function grabFrame() {
  const c = document.createElement('canvas');
  if (S.stream && window.ImageCapture) {
    try { const bmp = await new ImageCapture(S.stream.getVideoTracks()[0]).grabFrame(); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0); bmp.close && bmp.close(); return c; } catch (e) { /* video element below */ }
  }
  if (S.stream) {
    const v = $('vid'); for (let i = 0; i < 40 && !v.videoWidth; i++) await new Promise(r => setTimeout(r, 50));
    if (!v.videoWidth) return null; c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c;
  }
  return null;
}
const zonesReady = () => S.zones && REQUIRED.every(k => S.zones[k]);
const sizeOff = fr => S.frame && (Math.abs(fr.width - S.frame.w) > 2 || Math.abs(fr.height - S.frame.h) > 2);
async function readText(frame, z, issues, profile = 'header') {
  try { return await OCR.readText(frame, z, profile); } catch (e) { if (!issues.includes(e.message)) issues.push(e.message); return { text: '', score: 0 }; }
}

// ---------- reading: 7 strike rows, both expiries ----------
function readStrikes(frame, strikes, sides) {
  const Z = S.zones, col = OCR.readColumn(frame, Z.strike), cols = {};
  for (const p of sides) if (p && Z[p + '_bid'] && Z[p + '_ask']) cols[p] = { bid: OCR.readColumn(frame, Z[p + '_bid']), ask: OCR.readColumn(frame, Z[p + '_ask']) };
  return strikes.map(K => {
    const o = { K, f: {}, conf: {}, raw: {}, crop: {}, box: {}, found: false, strikeCrop: null };
    LEGS.forEach(k => { o.f[k] = ''; o.conf[k] = 0; o.raw[k] = ''; o.crop[k] = null; });
    const hit = col.find(r => OCR.cleanStrike(r.text) === String(K));
    if (!hit) return o;
    o.found = true; o.strikeCrop = OCR.cropURL(frame, { x: Z.strike.x, y: hit.y0 - 3, w: Z.strike.w, h: hit.y1 - hit.y0 + 6 });
    const mid = (hit.y0 + hit.y1) / 2, h = Math.max(4, hit.y1 - hit.y0);
    for (const [p, b, a] of [[sides[0], 'sb', 'sa'], [sides[1], 'lb', 'la']]) {
      if (!p || !cols[p]) continue;
      for (const [k, rows, z] of [[b, cols[p].bid, Z[p + '_bid']], [a, cols[p].ask, Z[p + '_ask']]]) {
        const r = rows.find(x => Math.abs((x.y0 + x.y1) / 2 - mid) <= h * 0.6), v = r ? OCR.cleanPrice(r.text) : '';
        o.f[k] = v && r.score >= MIN_OK_DIGITS ? v : ''; o.conf[k] = r ? r.score : 0; o.raw[k] = r ? r.text : ''; o.side = o.side || {}; o.side[k] = true;
        if (r) o.box[k] = { x: z.x, y: Math.floor(r.y0) - 2, w: z.w, h: Math.ceil(r.y1 - r.y0) + 4 };  // for learning a corrected value
        o.crop[k] = OCR.cropURL(frame, { x: z.x, y: hit.y0 - 3, w: z.w, h: hit.y1 - hit.y0 + 6 });
      }
    }
    return o;
  });
}
// Every strike row on screen, all visible monthly chains (for the price store), as on the capture page.
function readGrid(frame, chains) {
  const Z = S.zones, cols = {}, use = chains.filter(c => c.date && !isWeekly(c.text) && isMonthly(c.date));
  for (const c of use) cols[c.p] = { bid: OCR.readColumn(frame, Z[c.p + '_bid']), ask: OCR.readColumn(frame, Z[c.p + '_ask']) };
  const out = [];
  for (const s of OCR.readColumn(frame, Z.strike)) {
    const k = OCR.cleanStrike(s.text); if (!k || s.score < MIN_OK_DIGITS) continue;
    const mid = (s.y0 + s.y1) / 2, h = Math.max(4, s.y1 - s.y0), at = rows => { const r = rows.find(x => Math.abs((x.y0 + x.y1) / 2 - mid) <= h * 0.6); const v = r && r.score >= MIN_OK_DIGITS ? OCR.cleanPrice(r.text) : ''; return v !== '' && Number(v) >= 0 ? v : ''; };  /* keep 0.00 (e.g. bid 0.00 / ask 0.01; Thomas 2026-11-22) */
    for (const c of use) { let bid = at(cols[c.p].bid), ask = at(cols[c.p].ask); if (bid !== '' && ask !== '' && +bid > +ask) [bid, ask] = [ask, bid]; out.push({ strike: k, expiry: c.date, bid, ask }); }
  }
  return out;
}
const HEADER_COLS = [['strike', 'Strike', 'CALLS'], ['short_bid', 'Short bid', 'BID'], ['short_ask', 'Short ask', 'ASK'], ['long_bid', 'Long bid', 'BID'], ['long_ask', 'Long ask', 'ASK']];
const HEADER_WORDS = { CALLS: /CA[L1I]{2}S?/, PUTS: /PUTS?/, BID: /B[I1L]D|GELD/, ASK: /ASK|BRIEF/ };
async function readHeaders(frame, issues) {
  const Z = S.zones, rows = OCR.readColumn(frame, Z.strike).filter(r => OCR.cleanStrike(r.text) && r.score >= MIN_OK_DIGITS);
  const first = rows[0], gaps = rows.slice(1).map((r, i) => r.y0 - rows[i].y0).sort((a, b) => a - b), pitch = gaps.length ? gaps[gaps.length >> 1] : 20;
  const hh = Math.max(8, Math.round(first && first.y0 - Z.strike.y > 6 ? first.y0 - Z.strike.y - 1 : pitch)), out = [];
  for (const [k, label, want] of HEADER_COLS) {
    const z = Z[k]; if (!z) continue;
    const r = await readText(frame, { x: z.x, y: Z.strike.y, w: z.w, h: hh }, issues), up = String(r.text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const hitWord = Object.keys(HEADER_WORDS).find(w => HEADER_WORDS[w].test(up));
    out.push({ k, box: { x: z.x, y: Z.strike.y, w: z.w, h: hh }, score: r.score, src: r.src, label, want, text: r.text, st: hitWord === want ? 'pass' : hitWord ? 'fail' : 'warn', got: hitWord || '' });
  }
  return out;
}

// A trade without base strike yet can be read on its entry day: the SPY close of that read sets the strike (Thomas 2026-11-21).
const seedable = () => !!(S.view && S.view.needEntry && S.view.row && S.view.row.short_exp);
async function capture() {
  if (S.busy || !(V() || seedable())) return;
  if (seedable()) S.day = S.view.row.entry_date;
  if (!zonesReady()) return say('Calibrate the OCR zones first, on the capture page (Calibration).', 'bad', 9000);
  if (!S.stream) { $('share').classList.add('attn'); return say('Share the ONE window first.', 'bad'); }
  const frame = await grabFrame();
  if (!frame) return say('No picture from the shared window. Share it again.', 'bad');
  if (sizeOff(frame)) return say(`The ONE window is ${frame.width}×${frame.height} px, but calibration was done at ${S.frame.w}×${S.frame.h}. Resize ONE back or recalibrate.`, 'bad', 12000);
  S.busy = true; renderCapBar();
  try {
    const Z = S.zones, f = {}, issues = [], day = S.day;
    const dt = await readText(frame, Z.date_time, issues, 'time');
    f.one_date = OCR.parseDate(OCR.beforeEST(dt.text), day) || OCR.parseDate(dt.text, day); f.one_time = OCR.parseTime(dt.text); f.raw_dt = dt.text;
    const tk = await readText(frame, Z.ticker, issues, 'ticker'); f.ticker = cleanTicker(tk.text);
    const sp = OCR.readOHLC(frame, Z.spy), closeCell = sp.cells.length === 4 ? sp.cells[3] : null, spv = closeCell ? OCR.cleanPrice(closeCell.text) : '';
    const ov = sp.values.map(Number), plaus = ov.length === 4 && ov.every(x => x > 0) && ov[1] >= Math.max(ov[0], ov[2], ov[3]) && ov[2] <= Math.min(ov[0], ov[1], ov[3]);
    f.spy = spv && closeCell && (closeCell.score >= MIN_OK_DIGITS || (closeCell.score >= 0.6 && plaus)) ? spv : '';
    const ohlc = sp.values;
    // Short and long are found by their expiry label (date or DTE), never by position; same rules as the capture page.
    const base = f.one_date || day, chains = [];
    for (const p of CHAINS) {
      if (!Z[p + '_exp'] || !Z[p + '_bid'] || !Z[p + '_ask']) continue;
      const r = await readText(frame, Z[p + '_exp'], issues, 'expiry'), d = dteOf(r.text);
      chains.push({ p, text: r.text, score: r.score, dte: d, date: OCR.parseDate(r.text) || (d != null ? addDays(base, d) : '') });
    }
    if (!V()) {  // first read of this trade: ATM = SPY close to $1 if both expiries list $1 strikes on screen, else the $5 strike
      if (!f.spy || f.one_date !== day) { S.busy = false; renderAll(); return say(f.one_date !== day ? `ONE shows ${f.one_date ? dmy(f.one_date) : 'no readable date'}, not the entry day ${dmy(day)}. Set ONE to ${dmy(day)} 09:45 and Read ONE.` : 'SPY close not read, so no ATM strike. Read ONE again.', 'bad', 10000); }
      const k1 = Math.round(Number(f.spy)), g0 = readGrid(frame, chains), listedAt = (ks, K) => { if (ks.has(K)) return true; if (K % 5 === 0) return null; const lo = Math.floor(K / 5) * 5, hi = lo + 5; let gap = true; for (let k = lo + 1; k < hi; k++) if (ks.has(k)) gap = false; return ks.has(lo) && ks.has(hi) && gap ? false : null; },
        has1 = e => { const ks = new Set(g0.filter(x => x.expiry === e).map(x => +x.strike)); return (ks.has(k1 + 1) || ks.has(k1 - 1)) && [-15, -10, -5, 0, 5, 10, 15].every(o => listedAt(ks, k1 + o) !== false); };  // $1 only if all 7 strikes are listed (long chains thin out to $5)
      const sR = S.view.row, k5 = has1(sR.short_exp) && has1(sR.long_exp) ? k1 : Math.round(k1 / 5) * 5;
      Object.assign(S.view, { needEntry: false, k5, strikes: S.mode === 'pct' ? [0, 1, 2, 3, 4, 5].map(p => p ? Math.ceil(k5 * (1 + p / 100) - 1e-9) : k5) : [-15, -10, -5, 0, 5, 10, 15].map(o => k5 + o), offs: S.mode === 'pct' ? [0, 1, 2, 3, 4, 5] : [-15, -10, -5, 0, 5, 10, 15], quotes: {}, spy: {}, acks: {} });
      sR.strike = String(k1); sR.spy_entry = f.spy;
    }
    const want = { short_exp: S.view.row.short_exp, long_exp: S.view.row.long_exp }, pick = {};
    for (const k of ['short_exp', 'long_exp']) {
      const w = want[k], dw = dte(base, w);
      let hits = chains.filter(c => !isWeekly(c.text) && (OCR.parseDate(c.text, w) === w || (c.dte != null && c.dte === dw)));
      if (!hits.length) {
        const dd = String(+w.slice(8, 10)), yy = w.slice(2, 4);
        const fz = chains.filter(c => !isWeekly(c.text) && new RegExp(`(?<!\\d)0?${dd}(?!\\d)`).test(String(c.text || '').split('(')[0]) && new RegExp(`(?<!\\d)(20)?${yy}(?!\\d)`).test(String(c.text || '').split('(')[0]) && (c.dte == null || Math.abs(c.dte - dw) <= 7));
        if (fz.length === 1) { hits = [fz[0]]; issues.push(`${k === 'short_exp' ? 'Short' : 'Long'} expiry label read as "${fz[0].text}"; taken as ${w} (day and year match). Check ONE.`); }
      }
      if (k === 'short_exp' && hits.length > 1) { pick[k] = hits[1]; issues.push(`Two chains show the short expiry: the second one (chain ${chainNo(hits[1].p)}) is taken as the short.`); }
      else pick[k] = hits[0] || null;
      if (k === 'long_exp') pick.longHits = hits;
      if (pick[k] && pick[k].p !== (k === 'short_exp' ? 'short' : 'long')) issues.push(`${k === 'short_exp' ? 'Short' : 'Long'} expiry found in chain ${chainNo(pick[k].p)}.`);
    }
    const sides = [pick.short_exp && pick.short_exp.p, pick.long_exp && pick.long_exp.p];
    let longChoice = null;
    if (pick.longHits.length > 1 && sides[0]) {  // two chains with the long date: the one priced above the short at the base strike
      const k5 = V().k5, fits = pick.longHits.filter(c => { const r = readStrikes(frame, [k5], [sides[0], c.p])[0]; return Number(r.f.lb) > Number(r.f.sb) && Number(r.f.la) > Number(r.f.sa); });
      if (fits.length === 1) { sides[1] = fits[0].p; issues.push(`Two chains show ${le()}; chain ${chainNo(fits[0].p)} is the one priced above the short.`); }
      else if (fits.length > 1) { sides[1] = fits[0].p; longChoice = fits.map(c => c.p); }
      else issues.push(`Two chains show ${le()}, but neither is priced above the short. Check ONE.`);
    }
    const rows = readStrikes(frame, V().strikes, sides);
    // Bid above ask (rare ONE glitch, Thomas 2026-11-22): switch them, lower = bid, higher = ask; noted in Checks.
    rows.forEach(o => { o.sw = {}; for (const [s, b, a] of [['s', 'sb', 'sa'], ['l', 'lb', 'la']]) if (o.f[b] !== '' && o.f[a] !== '' && +o.f[b] > +o.f[a]) { for (const m of ['f', 'conf', 'raw', 'crop', 'box']) if (o[m]) [o[m][b], o[m][a]] = [o[m][a], o[m][b]]; o.sw[s] = true; } });
    const off = rows.filter(r => !r.found).map(r => r.K);
    if (off.length) issues.push(`Strike ${off.join(', ')} not on screen. Scroll ONE so all 7 rows show, then capture again.`);
    const headers = await readHeaders(frame, issues), grid = readGrid(frame, chains);
    S.cap = { day, frame, f, ohlc, chains, pick, sides, longChoice, longChosen: null, rows, issues, headers, grid, shortLbl: pick.short_exp && pick.short_exp.text, longLbl: pick.long_exp && pick.long_exp.text };
  } catch (e) { say(`Capture failed: ${e.message}`, 'bad', 12000); }
  finally { S.busy = false; }
  if (!S.cap) return renderAll();
  // Checked at once (Thomas 2026-11-21): ONE on the wrong day / time / ticker -> modal; something to look at -> the
  // correction screen; all clean -> saved without a stop. A chain or strike that is simply not on screen saves the rest.
  const c = S.cap, f = c.f, wrong = [];
  if (f.ticker !== 'SPY') wrong.push(['Ticker', f.ticker || 'not read', 'SPY']);
  if (f.one_date !== c.day) wrong.push(['Date', f.one_date ? `${dmy(f.one_date)}` : 'not read', dmy(c.day)]);
  if (f.one_time !== '09:45') wrong.push(['Time', f.one_time || 'not read', '09:45']);
  // Date AND DTE together prove the right screen (Thomas 2026-11-21): the DTE in brackets of each expiry label
  // must equal the days from the wanted day to that expiry.
  for (const [n, lbl, e] of [['Short', c.shortLbl, se()], ['Long', c.longLbl, le()]]) {
    const shown = lbl ? dteOf(lbl) : null, want = dte(c.day, e);
    if (shown != null && shown !== want) wrong.push([`${n} ${dmy(e)} DTE`, `(${shown})`, `(${want})`]);
  }
  if (wrong.length) { S.cap = null; renderAll(); return askWrongScreen(wrong); }
  const why = needsLook();
  if (why) { renderAll(); scrollToDet(); return say(`${dmy(c.day)}: ${why}. Check the values below, correct them, then Save.`, 'info', 10000); }
  return accept();
}
// What makes the correction screen open: a failed or warned day check (except a chain or strike that is only off screen),
// a red row, or a price on screen that could not be read cleanly.
function needsLook() {
  const c = S.cap;
  if (c.longChoice && !c.longChosen) return 'two long chains fit, pick one';
  const offscreen = /not on screen/;
  const ck = dayChecks().filter(x => x.st !== 'pass' && !offscreen.test(x.txt));
  if (ck.length) return ck[0].txt;
  const iss = rowIssues(c.day, capRows(), capSpy());
  if (iss.some(isRed)) return 'a row failed a check';
  if (c.rows.some(r => r.found && LEGS.some(k => r.side && r.side[k] && r.f[k] === ''))) return 'a price could not be read cleanly';
  return '';
}
// ONE shows another day, time or ticker: no point correcting values; say what to set and read again.
function askWrongScreen(wrong) {
  let dlg = $('wrongDlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'wrongDlg'; dlg.className = 'ask danger'; document.body.appendChild(dlg); }
  dlg.innerHTML = `<div class="hd">ONE is not on the right screen</div><div class="bd"><p>Nothing was saved. Set ONE to:</p>
    <table class="log left"><tr><th></th><th>ONE shows</th><th>Needed</th></tr>${wrong.map(([n, got, want]) => `<tr><td>${n}</td><td class="vloss">${esc(got)}</td><td><b>${esc(want)}</b></td></tr>`).join('')}</table></div>
    <div class="ft"><button id="wrongClose">Close</button><button class="pri" id="wrongRetry">Read ONE again</button></div>`;
  dlg.showModal();
  $('wrongClose').onclick = () => dlg.close();
  $('wrongRetry').onclick = () => { dlg.close(); capture(); };
}

// Day checks of a capture (as on the capture page): ticker, date, 09:45, SPY panel, headers, expiries.
function dayChecks() {
  const c = S.cap, f = c.f, out = [], add = (st, txt, sub) => out.push({ st, txt, sub: sub || '' });
  add(f.ticker === 'SPY' ? 'pass' : 'fail', f.ticker === 'SPY' ? 'Ticker is SPY' : f.ticker ? `ONE shows ${f.ticker}, not SPY` : 'Ticker not read', f.ticker === 'SPY' ? '' : 'Switch ONE to SPY and capture again.');
  if (!f.one_date) add('fail', 'ONE date not read', `Read "${f.raw_dt || '-'}". Capture again.`);
  else if (f.one_date !== c.day) add('fail', `ONE shows ${f.one_date}, not ${c.day}`, `Set ONE to ${c.day} 09:45 and capture again, or click the ${f.one_date} tile.`);
  else add('pass', `ONE date ${f.one_date}`, '');
  add(f.one_time === '09:45' ? 'pass' : 'fail', `Slot ${f.one_time || '?'}`, f.one_time === '09:45' ? '' : 'This page stores 09:45 only. Set ONE to 09:45.');
  const v = c.ohlc.map(Number);
  if (c.ohlc.length !== 4 || v.some(isNaN)) add('warn', 'SPY panel: not 4 prices read', 'SPY close not used for the checks.');
  else if (v[1] < Math.max(v[0], v[2], v[3]) || v[2] > Math.min(v[0], v[1], v[3])) add('fail', 'SPY Open/High/Low/Close do not fit', `O ${c.ohlc[0]} · H ${c.ohlc[1]} · L ${c.ohlc[2]} · C ${c.ohlc[3]}`);
  else add('pass', `SPY close ${c.ohlc[3]}`, `O ${c.ohlc[0]} · H ${c.ohlc[1]} · L ${c.ohlc[2]}`);
  if (c.headers.length && c.headers.every(h => h.st === 'pass')) add('pass', 'Column headers match', 'CALLS · Bid · Ask · Bid · Ask');
  for (const h of c.headers.filter(h => h.st === 'fail')) add('fail', `${h.label} column shows "${h.got}", not "${h.want}"`, 'A box sits on the wrong column. Fix it in Calibration.');
  for (const h of c.headers.filter(h => h.st === 'warn')) add('warn', `${h.label} header not read`, `Read "${h.text || '-'}".`);
  for (const [k, n, lbl, e] of [['short_exp', 'Short', c.shortLbl, se()], ['long_exp', 'Long', c.longLbl, le()]]) {
    if (!c.pick[k]) { add(k === 'short_exp' && !c.pick.long_exp ? 'fail' : 'warn', `${n} expiry ${e} not on screen`, `Accept saves the other expiry. Then move the chains in ONE so ${e} shows and capture again: it adds the ${n.toLowerCase()} prices.`); continue; }
    const shown = dteOf(lbl), calc = f.one_date ? dte(f.one_date, e) : null, offd = shown == null || calc == null ? null : Math.abs(calc - shown);
    // Date + DTE together prove the right capture: a DTE that cannot be read is a check to look at, not a pass.
    add(offd === 0 ? 'pass' : offd == null ? 'warn' : 'fail', `${n} expiry ${dmy(e)} (${calc ?? '?'})`, offd == null ? `DTE in brackets not read: label "${lbl || '-'}". Check the crop.` : offd === 0 ? `ONE shows (${shown})` : `ONE shows (${shown}), expected (${calc})`);
  }
  const INFO = /found in chain|the second one \(chain|is the one priced above|\(your choice\)/;
  for (const m of c.issues) add(INFO.test(m) ? 'pass' : 'warn', m);
  return out;
}
const capRows = () => S.cap.rows.map(r => ({ K: r.K, ...r.f, sw: r.sw }));
const capSpy = () => S.cap.f.spy || V().spy[S.cap.day] || '';

// Learning (as on the capture page): a price you typed, or one read below the confidence limit and then saved,
// teaches the digit reader its shapes. Only clean "12.34" values with a box on screen.
function learnRows(c) {
  const samples = [];
  for (const r of c.rows) for (const k of LEGS) {
    const v = r.f[k], b = r.box && r.box[k];
    if (!b || !/^\d+\.\d+$/.test(v || '')) continue;
    if (!((r.typed && r.typed[k] && v !== OCR.cleanPrice(r.raw[k])) || (r.conf[k] || 0) < MIN_OK_DIGITS)) continue;
    try { samples.push(...OCR.learnSamples(c.frame, b, 'digits', v).samples.map(x => ({ ...x, profile: 'digits' }))); } catch {}
  }
  if (samples.length) api('/api/training', { body: { samples } }).then(loadTraining).catch(() => {});
  return samples.length;
}
async function accept() {
  const c = S.cap; if (!c) return;
  const ck = dayChecks();
  if (ck.some(x => x.st === 'fail') || (c.longChoice && !c.longChosen)) return say('Fix the red day check first, or capture again.', 'bad');
  const rows = capRows(), iss = rowIssues(c.day, rows, capSpy()), mine = new Set(V().strikes.map(String)), out = [];
  let skipped = 0;
  rows.forEach((r, i) => {
    if (iss[i].some(x => x.st === 'fail')) { if (LEGS.some(k => r[k] !== '')) skipped++; return; }  // a failed row is not saved
    if (c.sides[0] && r.sb !== '' && r.sa !== '') out.push({ expiry: se(), strike: String(r.K), bid: r.sb, ask: r.sa });
    if (c.sides[1] && r.lb !== '' && r.la !== '') out.push({ expiry: le(), strike: String(r.K), bid: r.lb, ask: r.la });
  });
  const grid = c.grid.filter(g => !(mine.has(g.strike) && (g.expiry === se() || g.expiry === le())));
  learnRows(c);
  try {
    const res = await api('/api/sv-quotes', { body: { one_date: c.day, slot: '09:45', entry_date: entry(), rows: [...grid, ...out] } });
    if (c.f.spy) await api('/api/spy-day', { body: { one_date: c.day, slot: '09:45', spy: c.f.spy } });
    // Remember switched bid/ask per saved row and side (shown in Checks later); a clean re-read clears an old note.
    const oldAk = (V().acks || {})[c.day] || {}, sent = new Set(out.map(o => `${o.strike}|${o.expiry === se() ? 's' : 'l'}`));
    for (const o of c.rows) for (const s of ['s', 'l']) { if (!sent.has(`${o.K}|${s}`)) continue; const on = !!(o.sw && o.sw[s]), had = (oldAk[o.K] || []).includes('swap_' + s);
      if (on !== had) await api('/api/sv-ack', { body: { one_date: c.day, strike: String(o.K), kind: 'swap_' + s, on } }); }
    S.cap = null; await loadView(true); scanTrade(S.view);
    // Only one expiry on screen (short and long not visible together): stay on this day for the second read.
    // Decided on what the day now holds in the store (both reads together), not on this one read.
    const stored = storedRows(c.day), hasS = stored.some(r => r.sb !== '' && r.sa !== ''), hasL = stored.some(r => r.lb !== '' && r.la !== '');
    const other = !hasL ? `long ${dmy(le())}` : !hasS ? `short ${dmy(se())}` : '';
    // Jump only when the day has its green dot = all 7 strikes stored in both expiries (Thomas 2026-11-21).
    const gaps = stored.filter(r => !full(r)).map(r => r.K), green = !gaps.length;
    const n = jumpFrom(c.day), go = green && n <= se() && n <= todayISO();
    if (go) { S.day = n; glowDay(n); } else if (!skipped && out.length) glowDay(c.day, 'part');  // saved, but chains/strikes still missing
    renderAll(); scrollToDet();
    const todo = other ? ` Now move the chains in ONE so the ${other} expiry shows (same day, 09:45), then Read ONE again.`
      : !green ? ` Still missing: strike ${gaps.join(', ')}. Scroll ONE so they show (same day, 09:45), then Read ONE again.` : go ? ` Next: ${dmy(n)} 09:45.` : '';
    say(`${dmy(c.day)}: ${out.length} of ${2 * NROWS()} prices saved.${skipped ? ` ${skipped} red row(s) not saved.` : ''}${todo}`, skipped || !green ? 'bad' : 'ok', 12000);
  } catch (e) { say(`Not saved: ${e.message}`, 'bad', 12000); }
}

// ---------- render ----------
function renderHeader() {
  $('ver').textContent = S.version ? 'v' + S.version : '';
  $('chips').innerHTML = `<span class="chip ${S.stream ? 'ok' : 'bad'}">${S.stream ? 'ONE window shared' : 'ONE window not shared'}</span>
    <span class="chip ${zonesReady() ? 'ok' : 'bad'}" title="${zonesReady() ? 'Same calibration as the capture page.' : 'Calibrate on the capture page.'}">${zonesReady() ? 'Calibration OK' : 'Calibration needed'}</span>`;
}
function renderList() {
  const lvl = t => { const w = S.warn[t.entry_date]; return !w || w.open ? null : w.pc; };
  const PF = [['all', 'All'], ['5', '+5%'], ['4', '+4%'], ['3', '+3%'], ['2', '+2%'], ['1', '+1%'], ['0', '0%']];
  const nOf = v => v === 'all' ? S.trades.length : S.trades.filter(t => lvl(t) === +v).length;
  $('pf').innerHTML = PF.map(([v, l]) => `<button data-pf="${v}" class="${S.pf === v ? 'on' : ''} ${v === 'all' ? '' : 'pc l' + v}" title="${v === 'all' ? 'Show all trades' : v === '0' ? 'Not even +1 % stored&#10;on entry + exit day' : 'Highest chip = ' + l}">${l}${v === 'all' ? '' : ` <span class="n">${nOf(v)}</span>`}</button>`).join('');
  const list = S.trades.filter(t => t.entry_date.includes(S.q) && (S.pf === 'all' || lvl(t) === +S.pf));
  $('cnt').textContent = `${list.length} trades · ${list.filter(t => t.cap_strike || S.warn[t.entry_date]).length} with data`;
  $('rows').innerHTML = list.map(t => `<div class="tr ${t.entry_date === S.sel ? 'sel' : ''} ${t.cap_strike || S.warn[t.entry_date] ? '' : 'noent'}" data-d="${t.entry_date}" tabindex="0">
    ${(w => `<span class="dot ${w && w.all ? 'full' : w && w.q ? 'quarter' : t.cap_strike || w ? 'half' : ''}" title="${w && w.all ? 'All days complete' : w && w.q ? 'Entry + last two weeks complete' : t.cap_strike || w ? 'Some days incomplete' : 'No data'}"></span>`)(S.warn[t.entry_date])}${(w => !w ? '' : w.open ? `<span class="pc lo" title="Still open: exit ${w.exitD}.&#10;Chip after the exit day.${w.e5 ? `&#10;&#10;+5 % (${w.top5}) already&#10;stored on the entry day.` : ''}">open</span>` : w.pc ? `<span class="pc l${w.pc}" title="+${w.pc} % strike stored&#10;on entry + exit day.${w.pc < 5 ? `&#10;&#10;+5 % needs strike ${w.top5}.` : ''}">+${w.pc} %</span>` : `<span class="pc l0" title="Not even +1 % stored.&#10;&#10;+5 % needs strike ${w.top5}.">0 %</span>`)(S.warn[t.entry_date])}${(w => w && w.open ? `<span class="top5" title="+5 % strike (ATM ${w.k5} × 1.05, rounded up).&#10;Trade open until ${w.exitD}.&#10;&#10;${w.e5 ? 'Entry day: stored.' : 'Entry day: not stored yet.'}">↑${w.top5}</span>` : w && !w.open && w.pc < 5 ? `<span class="top5" title="Top strike needed for +5 %&#10;(first strike ≥ ATM ${w.k5} × 1.05&#10;priced in both expiries on the entry day;&#10;else the next $5 strike)">↑${w.top5}</span>` : '')(S.warn[t.entry_date])}<span class="d">${t.entry_date}</span>
    ${!t.cap_strike && !S.warn[t.entry_date] ? '<span class="k">no data</span>' : ''}${S.warn[t.entry_date] ? (w => `<span class="k" title="${t.cap_strike && +t.cap_strike !== w.k5 ? `Captured strike ${t.cap_strike}, ATM moved to ${w.k5}` : 'ATM strike of this trade'}">K ${t.cap_strike && +t.cap_strike !== w.k5 ? `${esc(t.cap_strike)} → ` : ''}${w.k5}</span>`)(S.warn[t.entry_date]) : ''}<span class="k" ${t.cap_strike && !S.warn[t.entry_date] ? '' : 'hidden'}>K ${esc(t.cap_strike)}</span>${(w => w && (w.miss || w.red) ? `<span class="warnt" title="${[w.miss ? `${w.miss} day(s) with strikes missing` : '', w.red ? `${w.red} day(s) with red rows` : ''].filter(Boolean).join('&#10;')}&#10;&#10;First: ${w.first}">⚠</span>` : '')(S.warn[t.entry_date])}<span class="sp"></span></div>`).join('') || '<div class="hint" style="padding:12px">No trade with a captured entry.</div>';
}
function renderCapBar() {
  const v = V();
  $('share').textContent = S.stream ? 'Stop sharing' : 'Share ONE window';
  $('share').classList.toggle('attn', !S.stream);
  $('capBtn').disabled = S.busy || !(v || seedable()) || !S.stream || (!S.day && !seedable());
  $('capBtn').textContent = S.busy ? 'Reading…' : 'Capture day';
  document.querySelectorAll('#jumpT [data-jump]').forEach(b => b.classList.toggle('on', b.dataset.jump === (v && S.day && inLastWeek(S.day) ? 'daily' : S.jump)));
  $('jW').disabled = !!(v && S.day && inLastWeek(S.day));
  document.querySelectorAll('#belowT [data-below]').forEach(b => b.classList.toggle('on', (b.dataset.below === '1') === S.below));
  document.querySelectorAll('#basisT [data-basis]').forEach(b => b.classList.toggle('on', b.dataset.basis === S.basis));
  if (!v) { $('facts').innerHTML = ''; $('capSub').textContent = ''; $('capHint').innerHTML = seedable() ? `No data for this trade yet. Set ONE to <b>${dmy(S.view.row.entry_date)} 09:45</b> with both expiries, then <b>Read ONE</b>: the SPY close sets the base strike.` : ''; return; }
  const r = v.row, n = S.day ? jumpFrom(S.day) : null;
  $('capSub').textContent = '';  // the selected day is the highlighted calendar tile
  // One compact line (sticky tile): entry, strikes, short and long expiry in ONE style.
  $('facts').innerHTML = `<div class="fline"><span><span class="lb">Entry</span> <b>${dmy(r.entry_date)}</b> 09:45</span>
    <span title="${+r.strike === v.k5 ? 'Captured strike' : `Captured ${esc(r.strike)}, rounded to $5`}"><span class="lb">Strike</span> <b>${v.k5}</b> <span class="lb">rows</span> ${v.strikes[0]}–${v.strikes[v.strikes.length - 1]}</span>
    <span class="xs"><span class="lb">short</span> <b>${dmy(r.short_exp)} (${dte(r.entry_date, r.short_exp)})</b></span><span class="xl"><span class="lb">long</span> <b>${dmy(r.long_exp)} (${dte(r.entry_date, r.long_exp)})</b></span></div>`;
  $('capHint').innerHTML = S.busy ? '<span class="busy">Reading the window…</span>'
    : !S.day ? 'Click a day in the calendar.'
    : `Set ONE to <b>${S.day} 09:45</b> with both expiries and strikes ${(() => { const ks = v.strikes.concat(xEntry()), lo = Math.min(...ks), hi = Math.max(...ks), t5 = (S.day === entry() || S.day === se()) && v.top5 > hi ? v.top5 : 0; return `${lo}–${t5 ? `<b>${t5}</b> (up to +5 %)` : hi}`; })()} visible, then <b>Capture day</b> (Space).${n && n <= se() ? ` After saving: <b>${n}</b> (${inLastWeek(S.day) ? 'daily, last week' : S.jump}).` : ''}`;
}
function renderCal() {
  const v = V();
  if (!v) { const t = S.view && S.view.trade; $('legend').innerHTML = ''; $('calSub').textContent = t ? 'no data yet' : '';
    $('cal').innerHTML = t ? `<div class="msg warn">No data for ${dmy(t.entry_date)} yet. Set ONE to <b>${dmy(t.entry_date)} 09:45</b> with both expiries (short ${dmy(t.short_exp)}, long ${dmy(t.long_exp)}) on screen and press <b>Read ONE</b>: the SPY close of that read sets the base strike (rounded to $5), then all days of this trade show here. A Read ONE on the Bull Call page on that day does the same.</div><div class="row" style="margin-top:8px"><button class="pri small" id="capDay" ${S.busy ? 'disabled' : ''}>Read ONE</button></div>` : ''; return; }
  const today = todayISO();
  let html = `<div class="cal"><div class="hd">${DOW.map(d => `<div>${d}</div>`).join('')}</div>`, done = 0, red = 0, total = 0;
  for (let mon = mondayOf(entry()); mon <= se(); mon = addDays(mon, 7)) {
    let tiles = '', hasSel = false;
    for (let i = 0; i < 5; i++) {
      const d = addDays(mon, i);
      // A holiday is shown as closed even just before the entry (e.g. Monday holiday, entry on Tuesday).
      if (!isHol(d) && (d < entry() || d > se())) { tiles += '<div class="dt blank"></div>'; continue; }
      if (isHol(d)) { tiles += `<button class="dt" disabled><b class="dot7"></b><span class="dd">${dmy(d)}</span><span class="dm">closed</span></button>`; continue; }
      if (d > today) { tiles += `<button class="dt ${d === se() ? 'exit' : ''}" disabled title="${d === se() ? 'Exit (short expiry), not yet' : 'Not yet'}"><b class="dot7"></b><span class="dd">${dmy(d)} (${dte(d, se())})</span></button>`; continue; }
      const { iss } = storedIssues(d), { n, N } = dayCount(d), e = iss.filter(isRed).length;
      total++; if (n === N && !e) done++; if (e) red++;
      const g = glowCls(d);  // the day just jumped to (yellow) or just read incomplete (cyan) glows 2 s
      const cls = [g.c, d === entry() ? 'entry' : '', d === se() ? 'exit' : '', e ? 'err' : '', d === S.day ? 'sel' : '', d === today ? 'today' : ''].join(' ');
      if (d === S.day) hasSel = true;
      tiles += `<button class="dt ${cls}" data-day="${d}" ${g.st} title="${d}${d === entry() ? ' · entry' : d === se() ? ' · exit (short expiry)' : ''}&#10;${n} of ${N} strikes complete${e ? `&#10;${e} row(s) with errors` : ''}">
        <b class="dot7 ${n === N ? 'full' : n ? 'part' : 'none'}"></b><span class="dd">${dmy(d)} (${dte(d, se())})</span>
        </button>`;
    }
    html += `<div class="wk ${mon === mondayOf(se()) ? 'last' : ''}">${tiles}${hasSel ? detail() : ''}</div>`;
  }
  $('cal').innerHTML = html + '</div>';
  $('calSub').textContent = `${done} of ${total} days complete · ${red} with red rows`;
  $('legend').innerHTML = `<span><i style="background:#e7f0fb;border-color:#93b8ee"></i>Entry</span><span><i style="background:#efe4fb;border-color:#c4a6ea"></i>Exit (short expiry)</span>
    <span><i style="box-shadow:inset 0 0 0 2px var(--bad)"></i>Day with red rows</span><span><i class="r" style="background:var(--ok)"></i>all strikes of the entry day stored</span><span><i class="r" style="background:#f59e0b"></i>part stored</span><span><i class="r" style="background:var(--bad)"></i>nothing stored</span><span><b class="autok">12.34</b> price from the automatic run (not hand-checked)</span>
    <span>Click a day: its ${NROWS()} strikes open below the week.</span>`;
}
// The 7 rows of the selected day. Stored mode: values from the store, red rows clickable (new look at ONE).
// Capture mode: what was just read, with crops, editable; day checks on the right; Accept saves to the store.
function detail() {
  const v = V(), d = S.day, c = S.cap && S.cap.day === d ? S.cap : null;
  const rows = c ? capRows() : storedRows(d), spy = c ? capSpy() : v.spy[d];
  const iss = c ? rowIssues(d, rows, spy) : storedIssues(d).iss;
  const er = storedRows(entry());
  const debit = r => (full(r) ? buyPx(+r.lb, +r.la) - sellPx(+r.sb, +r.sa) : NaN), value = r => (full(r) ? sellPx(+r.lb, +r.la) - buyPx(+r.sb, +r.sa) : NaN);
  const head = c ? `<div class="dh"><span class="hint"><b style="color:var(--accent)">Read from ONE · not saved yet</b></span></div>` : '';  // the day itself is the highlighted tile (Thomas 2026-11-21)
  const cell = (r, k, i) => {
    if (!c) return `<td class="${r[k] === '' ? 'na' : r.au && r.au[k[0]] ? 'auto' : ''}"${r[k] !== '' && r.au && r.au[k[0]] ? ' title="From the automatic capture run (not hand-checked)"' : ''}>${r[k] === '' ? '—' : esc(r[k])}</td>`;
    const o = c.rows[i], low = o.f[k] === '' || o.conf[k] < MIN_OK_DIGITS;
    return `<td><div class="cell">${o.crop[k] ? `<img src="${o.crop[k]}" alt="">` : ''}<input data-r="${i}" data-k="${k}" value="${esc(o.f[k])}" class="${low ? 'low' : ''}" ${low ? 'placeholder="—"' : ''} autocomplete="off" spellcheck="false" aria-label="${o.K} ${LEG[k]}"></div></td>`;
  };
  const std = rows.map((r, i) => {
    const off = OFFS()[i], atmK = +(rows[OFFS().indexOf(0)] || {}).K;
    if (off < 0 && !S.below) return '';  // 'Below ATM: hide' (Thomas 2026-11-22), display only
    const ex = v.exc && v.exc[r.K], red = isRed(iss[i]), deb = debit(er[i]), val = value(r), ok = !isNaN(deb) && !isNaN(val) && d !== entry();  // no P&L on the entry day (only the spread; Thomas 2026-11-22)
    if (ex) iss[i].unshift({ st: 'exc', txt: `no prices for ${ex}` });
    if (d === se() && v.assumed && v.assumed[r.K] && !c) iss[i].unshift({ st: 'exc', txt: 'assumed value' });
    const msgs = iss[i].length ? iss[i].map(x => x.st === 'ack' ? `<span class="ackd">✓ accepted: ${esc(x.txt.replace(/:? ?(ONE not refreshed?|Wrong chain).*$/, ''))}</span> <button class="ackb" data-ack="${x.kind}" data-k="${r.K}" data-on="0" title="Undo: count it as a warning again">undo</button>`
      : `<span class="${x.st === 'info' ? 'swp' : x.st === 'miss' || x.st === 'exc' ? 'miss' : 'bad'}">${esc(x.txt)}</span>${x.st === 'warn' && x.kind && !c ? ` <button class="ackb" data-ack="${x.kind}" data-k="${r.K}" data-on="1" title="Checked in ONE and it is true:&#10;accept it. The row is no longer red.">OK, accept</button>` : ''}`).join('<br>') : '<span class="ok">✓</span>';
    return `<tr class="${off === 0 ? 'atm' : ''} ${red ? 'err' : ex ? 'exc' : ''}" ${!c ? 'data-recap="1"' : ''}>
      <td class="l">${r.K}</td><td class="l" style="font-family:var(--sans);font-size:12px">${offName(off)}</td><td class="dist">${off && atmK ? `${r.K >= atmK ? '+' : '−'}${(Math.abs(r.K / atmK - 1) * 100).toFixed(1)} %` : ''}</td>
      ${LEGS.map(k => cell(r, k, i)).join('')}
      <td>${isNaN(val) ? '' : f2(val)}</td>
      ${ok ? `<td class="${val < deb ? 'vloss' : 'vgain'}">${Math.round((val - deb) * 100)}</td><td class="${val < deb ? 'vloss' : 'vgain'}">${(val / deb * 100 - 100).toFixed(1)}%</td>` : `<td class="na" title="${isNaN(deb) ? 'Entry prices of this strike not stored' : ''}">${isNaN(deb) ? 'no entry' : ''}</td><td></td>`}
      <td class="cks"><div>${msgs}</div></td></tr>`;
  });  // checks run low to high; rows are sorted high to low below
  // Extra $5 rows up to the +5 % strike (Thomas 2026-11-22): stored prices only, display only (no checks, no capture target).
  const atm0 = +(rows[OFFS().indexOf(0)] || {}).K, xs = c || S.mode === 'pct' ? [] : (v.xstrikes || []);
  const xE = c ? [] : xEntry();
  const xRow = K => {
    const pick = dd => { const q = v.quotes[dd] || {}, a = (q[se()] || {})[K] || ['', ''], b = (q[le()] || {})[K] || ['', '']; return { K, sb: a[0] ?? '', sa: a[1] ?? '', lb: b[0] ?? '', la: b[1] ?? '', au: { s: a[2] === 'a', l: b[2] === 'a' } }; };
    const r = pick(d), e = pick(entry()), deb = debit(e);
    // Exit day: short leg not listed that far out -> valued at expiry, max(0, SPY - K) (Thomas 2026-11-22)
    // no estimates: only prices read from ONE (Thomas 2026-11-22)
    const val = value(r), ok = !isNaN(deb) && !isNaN(val) && d !== entry();
    const off = K - atm0, has = r.lb !== '' || r.sb !== '';
    if (!has && K !== v.top5 && !xE.includes(K)) return '';  // stored that day, or stored on the entry day (must be on every day), or the +5 % row
    return `<tr class="xtra ${K === v.top5 ? 'top5r' : ''}"><td class="l">${K}</td><td class="l" style="font-family:var(--sans);font-size:12px">${off > 0 ? 'ATM+' + off : 'ATM−' + -off}</td><td class="dist">${(off >= 0 ? '+' : '−') + (Math.abs(K / atm0 - 1) * 100).toFixed(1)} %</td>
      ${LEGS.map(k => `<td class="${r[k] === '' ? 'na' : r.au[k[0]] ? 'auto' : ''}"${r[k] !== '' && r.au[k[0]] ? ' title="From the automatic capture run (not hand-checked)"' : ''}>${r[k] === '' ? '—' : esc(r[k])}</td>`).join('')}<td>${isNaN(val) ? '' : f2(val)}</td>
      ${ok ? `<td class="${val < deb ? 'vloss' : 'vgain'}">${Math.round((val - deb) * 100)}</td><td class="${val < deb ? 'vloss' : 'vgain'}">${(val / deb * 100 - 100).toFixed(1)}%</td>` : `<td class="na">${isNaN(deb) && has ? 'no entry' : ''}</td><td></td>`}
      <td class="cks"><div>${full(r) ? '<span class="ok">✓</span>' : has ? '<span class="miss">part stored</span>' : '<span class="miss">not stored</span>'}</div></td></tr>`;
  };
  // one list, higher strike on top (Thomas 2026-11-21); the +5 % row can sit between two standard rows
  const body = rows.map((r, i) => [r.K, std[i]]).concat(xs.filter(K => K > atm0 || S.below).map(K => [K, xRow(K)])).sort((a, b) => b[0] - a[0]).map(x => x[1]).join('');
  const table = `<div class="scroll"><table class="sv"><colgroup><col class="k"><col class="o"><col class="dc"><col class="q"><col class="q"><col class="q lb"><col class="q"><col class="v"><col class="pl"><col class="pc"><col></colgroup><tr class="exprow"><th colspan="3"></th><th colspan="2" class="xs"><span class="xlab">short ${dmy(se())} (${dte(d, se())})</span></th><th colspan="2" class="xl"><span class="xlab">long ${dmy(le())} (${dte(d, le())})</span></th><th colspan="4"></th></tr><tr><th class="l">Strike</th><th class="l"></th><th title="Distance from ATM in % of the ATM strike">Dist</th><th class="sh">Short bid</th><th class="sh">Short ask</th><th class="lg">Long bid</th><th class="lg">Long ask</th><th title="Sell the long, buy back the short (price basis)">Value</th><th title="(value − entry debit) × 100, one calendar">P&amp;L $</th><th>%</th><th class="l ckh">Checks</th></tr>${body}</table></div>`;
  if (!c) return `<div class="det ${glowCls(d).c}" id="det" ${glowCls(d).st}>${head}${table}<div class="row"><button class="pri small" id="capDay" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Reading…' : 'Read ONE'}</button></div></div>`;
  const ck = dayChecks(), bl = ck.some(x => x.st === 'fail') || (c.longChoice && !c.longChosen);
  const failRows = iss.filter(l => l.some(x => x.st === 'fail')).length;
  const choice = c.longChoice && !c.longChosen ? `<span class="hint" style="color:var(--bad)">Two chains show the long expiry, both priced above the short. Which one is the long leg?</span>${c.longChoice.map(p => `<button class="pri small" data-chain="${p}">Use chain ${chainNo(p)}</button>`).join('')}` : '';
  return `<div class="det ${glowCls(d).c}" id="det" ${glowCls(d).st}>${head}<div class="cgrid2">${table}<div class="dayck"><div class="hint" style="font-weight:600;color:var(--ink)">Day checks (flag, never fix)</div>
    ${ck.map(x => `<div class="ck ${x.st}"><span class="i">${x.st === 'pass' ? '✓' : x.st === 'warn' ? '!' : '✕'}</span><span class="t">${esc(x.txt)}<small>${esc(x.sub)}</small></span></div>`).join('')}</div></div>
    <div class="actions">${choice}<button class="go" id="accept" ${bl ? 'disabled' : ''}>Save day, ${inLastWeek(d) ? 'next day' : S.jump === 'weekly' ? 'next week' : 'next day'} <span class="kbd">Enter</span></button><button id="discard">Discard</button>
    ${bl ? '<span class="hint" style="color:var(--bad)">Fix the red day check or capture again.</span>' : failRows ? `<span class="hint" style="color:var(--bad)">${failRows} red row(s) with a failed check are not saved. Correct the value or capture again.</span>` : ''}</div></div>`;
}
// Frames on the ONE window, same names as Calibration on the capture page.
const ZONE_NAMES = { date_time: 'Date / time', ticker: 'Ticker', spy: 'SPY O/H/L/C', strike: 'Strike', short_exp: 'Chain 1 label', short_bid: 'Chain 1 bid', short_ask: 'Chain 1 ask',
  long_exp: 'Chain 2 label', long_bid: 'Chain 2 bid', long_ask: 'Chain 2 ask', c3_exp: 'Chain 3 label', c3_bid: 'Chain 3 bid', c3_ask: 'Chain 3 ask',
  c4_exp: 'Chain 4 label', c4_bid: 'Chain 4 bid', c4_ask: 'Chain 4 ask', c5_exp: 'Chain 5 label', c5_bid: 'Chain 5 bid', c5_ask: 'Chain 5 ask' };
function renderScreen() {
  $('vid').hidden = !S.stream; $('ph').hidden = !!S.stream; $('scrSub').textContent = S.stream ? 'shared, live' : 'not shared';
  $('zonesBtn').textContent = S.showZones ? 'Hide frames' : 'Show frames';
  document.querySelectorAll('#zoomT [data-zoom]').forEach(b => b.classList.toggle('on', +b.dataset.zoom === S.zoom));
  $('zoomer').style.width = S.zoom * 100 + '%';
  const v = $('vid'), off = S.stream && S.frame && v.videoWidth && (Math.abs(v.videoWidth - S.frame.w) > 2 || Math.abs(v.videoHeight - S.frame.h) > 2);
  $('zoneInfo').textContent = !zonesReady() ? 'No calibration yet: use Adjust frames.' : off ? `Window is ${v.videoWidth}×${v.videoHeight}, calibrated at ${S.frame.w}×${S.frame.h}: resize ONE or adjust the frames.` : S.frame ? `Calibrated at ${S.frame.w}×${S.frame.h} px.` : '';
  $('overlay').innerHTML = S.showZones && S.zones && S.frame ? Object.keys(ZONE_NAMES).filter(k => S.zones[k]).map(k => {
    const z = S.zones[k], W = S.frame.w, H = S.frame.h;
    return `<div class="z" style="left:${z.x / W * 100}%;top:${z.y / H * 100}%;width:${z.w / W * 100}%;height:${z.h / H * 100}%"><span>${esc(ZONE_NAMES[k])}</span></div>`;
  }).join('') : '';
}
// Test read (as Calibration > Test read on the capture page, read only): every frame once, raw text, meaning, score.
// Corrections and learning stay on the capture page (Adjust frames).
const TEXT_PROFILE = { date_time: 'time', ticker: 'ticker' };
function meaning(it, v) {
  v = String(v || '').trim(); if (!v) return '—';
  if (it.kind === 'header') { const up = v.toUpperCase().replace(/[^A-Z0-9]/g, ''), w = Object.keys(HEADER_WORDS).find(x => HEADER_WORDS[x].test(up)); return w === it.want ? `✓ ${it.want}` : `✕ want ${it.want}`; }
  if (it.zone === 'ticker') return cleanTicker(v) === 'SPY' ? '✓ SPY' : `✕ ${cleanTicker(v) || '?'}`;
  if (it.zone === 'date_time') return `${OCR.parseDate(OCR.beforeEST(v)) || OCR.parseDate(v) || '? date'} ${OCR.parseTime(v) || '? time'}`;
  if (/_exp$/.test(it.zone)) { if (isWeekly(v)) return '✕ WEEKLY'; const d = dteOf(v); return `${OCR.parseDate(v) || '? date'} · ${d == null ? '? DTE' : d + ' DTE'}`; }
  if (it.zone === 'strike') return OCR.cleanStrike(v) || '✕ not a strike';
  if (it.kind === 'ohlc') { const p = v.split(/\s+/), n = p.map(Number); if (p.length !== 4 || n.some(isNaN)) return `✕ need 4 prices, got ${p.length}`; if (n[1] < Math.max(n[0], n[2], n[3]) || n[2] > Math.min(n[0], n[1], n[3])) return '✕ High/Low do not fit'; return `✓ close ${p[3]}`; }
  return OCR.cleanPrice(v) || '✕ not a price';
}
async function testRead() {
  if (!zonesReady()) return say('No calibration yet: use Adjust frames.', 'bad');
  if (!S.stream) { $('share').classList.add('attn'); return say('Share the ONE window first.', 'bad'); }
  const fr = await grabFrame(); if (!fr) return say('No picture from the shared window.', 'bad');
  $('testBtn').disabled = true; $('testOut').innerHTML = '<span class="busy">Reading every frame…</span>';
  const Z = S.zones, items = [], issues = [];
  if (sizeOff(fr)) issues.push(`Window is ${fr.width}×${fr.height}, calibrated at ${S.frame.w}×${S.frame.h}: the frames sit wrong. Resize ONE or adjust the frames.`);
  try {
    for (const k of Object.keys(ZONE_NAMES)) {
      const z = Z[k]; if (!z) continue;
      if (k === 'spy') { const r = OCR.readOHLC(fr, z); items.push({ zone: k, kind: 'ohlc', label: ZONE_NAMES[k], box: r.rowBox || z, read: r.text || '', score: r.score, src: 'digits' }); }
      else if (k === 'date_time' || k === 'ticker' || /_exp$/.test(k)) { const r = await readText(fr, z, issues, TEXT_PROFILE[k] || 'expiry'); items.push({ zone: k, kind: 'text', label: ZONE_NAMES[k], box: z, read: r.text || '', score: r.score, src: r.src }); }
    }
    const hd = await readHeaders(fr, issues);
    for (const h of hd) items.push({ zone: h.k, kind: 'header', want: h.want, label: `${h.label} header`, box: h.box, read: h.text || '', score: h.score, src: h.src });
    const top = hd.length ? hd[0].box.y + hd[0].box.h - 1 : 0;
    for (const k of Object.keys(ZONE_NAMES)) {
      const z = Z[k]; if (!z || !(k === 'strike' || /_(bid|ask)$/.test(k))) continue;
      OCR.readColumn(fr, z).filter(r => r.y0 >= top).slice(0, 3).forEach((r, i) => items.push({ zone: k, kind: 'line', label: `${ZONE_NAMES[k]} · line ${i + 1}`, box: { x: z.x, y: Math.floor(r.y0) - 2, w: z.w, h: Math.ceil(r.y1 - r.y0) + 4 }, read: r.text, score: r.score, src: 'digits' }));
    }
    for (const it of items) it.crop = OCR.cropURL(fr, it.box, 1);
  } catch (e) { issues.push('Test read stopped: ' + e.message); }
  $('testBtn').disabled = false;
  const bad = it => /^✕|^\?|\? (date|time|DTE)/.test(meaning(it, it.read)) || !it.read;
  $('testOut').innerHTML = `<div class="row" style="margin:6px 0"><span class="hint">${items.filter(bad).length} of ${items.length} frames need a look (red). Fix wrong frames with Adjust frames; teach misread digits there with Test read · Apply &amp; Learn.</span><button class="small" id="testClose">Close</button></div>
    <div class="scroll"><table class="log left testtab"><tr><th>Frame</th><th>Crop</th><th>Read</th><th>Means</th><th>Score</th><th>By</th></tr>
    ${items.map(it => `<tr class="${bad(it) ? 'tbad' : ''}"><td>${esc(it.label)}</td><td class="cr"><img src="${it.crop}" alt=""></td><td class="mono">${esc(it.read) || '<span class="na">nothing</span>'}</td><td class="mono">${esc(meaning(it, it.read))}</td><td>${it.score == null ? '' : Math.round(it.score * 100) + '%'}</td><td class="na">${esc(it.src || '')}</td></tr>`).join('')}</table></div>
    ${issues.map(m => `<div class="msg warn" style="margin-top:6px">${esc(m)}</div>`).join('')}`;
}
function renderAll() {
  renderHeader(); renderList(); renderCapBar(); renderCal();
  renderScreen();
}
function scrollToDet() { requestAnimationFrame(() => { const el = $('det'); if (el) el.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }); }

// A day reached by a jump glows yellow for 2 s (Thomas 2026-11-21). Re-renders keep the animation where it is.
function glowDay(d, kind = 'jump') { S.glow = { d, t: Date.now(), kind }; }
// Glow class for the day tile and the big detail tile: yellow after a jump, cyan after a saved but incomplete read (Thomas 2026-11-22).
function glowCls(d) { const gl = S.glow && S.glow.d === d ? Date.now() - S.glow.t : -1; return gl >= 0 && gl < 2000 ? { c: S.glow.kind === 'part' ? 'glowc' : 'glow', st: `style="animation-delay:-${gl}ms"` } : { c: '', st: '' }; }
// ---------- events ----------
// Re-check the clicked trade's list dot from fresh data (Thomas 2026-11-27: list showed old dots after an automatic run).
async function selectTrade(d) { S.sel = d; store.set('sel', d); S.cap = null; S.day = null; await loadView(false); scanTrade(S.view); renderAll(); }
function selectDay(d) { if (S.cap && S.cap.day !== d) S.cap = null; S.day = d; renderAll(); scrollToDet(); }
document.addEventListener('click', e => {
  const tr = e.target.closest('.tr[data-d]'); if (tr) { selectTrade(tr.dataset.d); return; }
  const dt = e.target.closest('.dt[data-day]'); if (dt) { selectDay(dt.dataset.day); return; }
  const ab = e.target.closest('[data-ack]');
  if (ab) { api('/api/sv-ack', { body: { one_date: S.day, strike: ab.dataset.k, kind: ab.dataset.ack, on: ab.dataset.on === '1' } }).then(() => loadView(true)).then(() => { scanTrade(S.view); renderAll(); }).catch(err => say(`Not saved: ${err.message}`, 'bad', 9000)); return; }
  const rc = e.target.closest('tr[data-recap]'); if (rc) { capture(); return; }
  const ch = e.target.closest('[data-chain]');
  if (ch && S.cap) { const c = S.cap; c.sides[1] = ch.dataset.chain; c.longChosen = ch.dataset.chain; c.rows = readStrikes(c.frame, V().strikes, c.sides); c.issues.push(`Long leg: chain ${chainNo(c.sides[1])} (your choice).`); renderAll(); return; }
  const zb = e.target.closest('[data-zoom]'); if (zb) { S.zoom = +zb.dataset.zoom; renderScreen(); return; }
  const jb = e.target.closest('[data-jump]'); if (jb && !jb.disabled) { S.jump = jb.dataset.jump; store.set('jump', S.jump); renderAll(); return; }
  const bl = e.target.closest('[data-below]'); if (bl) { S.below = bl.dataset.below === '1'; store.set('below', S.below); renderAll(); return; }
  const mb = e.target.closest('[data-mode]'); if (mb) { if (mb.dataset.mode === S.mode) return; S.mode = mb.dataset.mode; store.set('mode', S.mode); S.warn = {}; S.cap = null; loadView(true).then(renderAll).then(scanAll); return; }
  const bb = e.target.closest('[data-basis]'); if (bb) { S.basis = bb.dataset.basis; store.set('basis', S.basis); renderAll(); return; }
  const a = e.target.closest('nav a[data-j]'); if (a) { const el = $(a.dataset.j); el.open = true; el.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
  const btn = e.target.closest('button'); if (!btn || !btn.id) return;
  const map = {
    testBtn: testRead, testClose: () => { $('testOut').innerHTML = ''; }, zonesBtn: () => { S.showZones = !S.showZones; if (S.showZones) $('t-screen').open = true; renderScreen(); }, share: shareWindow, capBtn: capture, capDay: capture, accept, discard: () => { S.cap = null; renderAll(); },
    dPrev: () => { if (V() && S.day > entry()) { const p = prevTD(S.day); glowDay(p); selectDay(p); } },
    dNext: () => { if (!V() || !S.day) return; const n = jumpFrom(S.day); if (n <= se() && n <= todayISO()) { glowDay(n); selectDay(n); } },
  };
  if (map[btn.id]) map[btn.id]();
});
document.addEventListener('input', e => {
  if (e.target.id === 'q') { S.q = e.target.value.trim(); renderList(); return; }
  const i = e.target.dataset && e.target.dataset.r, k = e.target.dataset && e.target.dataset.k;
  if (i != null && k && S.cap) {  // a typed value re-runs the checks; focus stays in the field
    S.cap.rows[+i].f[k] = e.target.value.trim(); (S.cap.rows[+i].typed ||= {})[k] = true;
    const pos = e.target.selectionStart; renderCal();
    const el = document.querySelector(`input[data-r="${i}"][data-k="${k}"]`); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch {} }
  }
});
// Double-click on a day tile = select it and Read ONE (Thomas 2026-11-21).
document.addEventListener('dblclick', e => { const dt = e.target.closest('.dt[data-day]'); if (!dt) return; if (S.day !== dt.dataset.day) selectDay(dt.dataset.day); capture(); });
document.addEventListener('keydown', e => {
  const inField = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
  if (e.key === 'Enter' && S.cap && e.target.tagName !== 'BUTTON') { const b = $('accept'); if (b && !b.disabled) { e.preventDefault(); b.click(); } return; }
  if (e.key === ' ' && !inField && !/BUTTON|SUMMARY|A/.test(e.target.tagName)) { e.preventDefault(); if (!$('capBtn').disabled) capture(); }
});

S.jump = store.get('jump', 'daily') === 'weekly' ? 'weekly' : 'daily';
S.mode = new URLSearchParams(location.search).get('mode') === 'pct' ? 'pct' : 'usd';  // % rows hidden (Thomas 2026-11-22: too complicated); ?mode=pct still opens them
S.below = store.get('below', true) !== false;
S.basis = ['ba', 'mm', 'mid'].includes(store.get('basis', 'ba')) ? store.get('basis', 'ba') : 'ba';
// Optional link target: calendar.html?trade=2026-06-22&day=2026-06-23
const URLP = new URLSearchParams(location.search);
loadTraining().catch(() => {}).then(loadState)
  .then(() => { if (S.trades.some(t => t.entry_date === URLP.get('trade'))) S.sel = URLP.get('trade'); })
  .then(() => loadView(false)).then(() => { const d = URLP.get('day'); if (V() && d && d >= entry() && d <= se()) S.day = d; }).then(renderAll).then(scanAll).catch(e => say(`Could not load: ${e.message}. Is the server running?`, 'bad', 0));
setTimeout(() => { OCR.textWorker().catch(() => {}); }, 1500);
// Fresh list dots (Thomas 2026-11-27): the automatic run (Auto test tab) saves prices in another page. It signals each
// saved day; the whole list is re-checked 3 s after the last signal and on run end. Fallback: re-check when this page
// is shown again and the last check is older than 60 s.
S.lastScan = Date.now();
async function rescanAll() {
  S.lastScan = Date.now();
  if (!S.cap) await loadView(true);  // keep an open correction screen untouched
  await scanAll(); renderAll();
}
try {
  let tm = null; const ch = new BroadcastChannel('spycal-quotes');
  ch.onmessage = e => { clearTimeout(tm); tm = setTimeout(() => rescanAll().catch(() => {}), e.data && e.data.type === 'run-finished' ? 0 : 3000); };
} catch (e) { /* no BroadcastChannel */ }
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.trades && Date.now() - S.lastScan > 60000) rescanAll().catch(() => {}); });
$('vid').addEventListener('loadedmetadata', renderScreen);

// Colour theme (same switch and stored choice as the capture page, so it applies to every page).
(() => { const el = document.getElementById('skin'); if (!el) return; let v = ''; try { v = localStorage.getItem('spycal.skin') || ''; } catch {} el.value = v;
  el.addEventListener('change', () => { const x = el.value; if (x) document.documentElement.dataset.skin = x; else delete document.documentElement.dataset.skin; try { localStorage.setItem('spycal.skin', x); } catch {} }); })();

// Inside the frame page: follow its shared ONE window (one connection for all pages).
if (window.ONE_LINK && ONE_LINK.embedded) ONE_LINK.onChange(st => { S.stream = st || null; const v = $('vid'); if (v) { v.srcObject = st || null; if (st) v.play().catch(() => {}); } try { renderAll(); } catch (e) { /* first call before the page has loaded its data */ } });

// Coming back from the Frames tab: take the call frames saved there (no F5 needed).
window.reloadZones = async () => { try { const st = await api('/api/state'); S.zones = st.zones; S.frame = st.frame; } catch (e) { /* keep the old frames */ } };
// % chip filter (Thomas 2026-11-22)
document.addEventListener('click', e => { const b = e.target.closest('#pf [data-pf]'); if (!b) return; S.pf = b.dataset.pf; store.set('pf', S.pf); renderList(); });
S.pf = store.get('pf', 'all');
