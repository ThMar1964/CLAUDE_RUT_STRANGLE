// SPY Calendar page: pick trade -> share ONE window -> capture -> read zones -> check & confirm -> master CSV.
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const OCR = window.ONEOCR;

const MIN_OK_DIGITS = 0.75;   // digit match score below this -> field left empty and flagged
const MIN_OK_TEXT = 0.60;     // Tesseract confidence below this -> flagged
const ZONES = [
  ['date_time', 'Date / time', 'text'],
  ['ticker', 'Ticker', 'text'],
  ['spy', 'SPY Open/High/Low/Last', 'ohlc'],  // ONE labels the 4th cell Last; its value = the SPY price (ATM)
  ['strike', 'Strike', 'column'],
  ['short_exp', 'Chain 1 expiry label', 'text'],
  ['short_bid', 'Chain 1: bid column', 'column'],
  ['short_ask', 'Chain 1: ask column', 'column'],
  ['long_exp', 'Chain 2 expiry label', 'text'],
  ['long_bid', 'Chain 2: bid column', 'column'],
  ['long_ask', 'Chain 2: ask column', 'column'],
  ['c3_exp', 'Chain 3 expiry label', 'text'],
  ['c3_bid', 'Chain 3: bid column', 'column'],
  ['c3_ask', 'Chain 3: ask column', 'column'],
  ['c4_exp', 'Chain 4 expiry label', 'text'],
  ['c4_bid', 'Chain 4: bid column', 'column'],
  ['c4_ask', 'Chain 4: ask column', 'column'],
  ['c5_exp', 'Chain 5 expiry label', 'text'],
  ['c5_bid', 'Chain 5: bid column', 'column'],
  ['c5_ask', 'Chain 5: ask column', 'column'],
  // v0.26.0 (Thomas 2026-11-28): delta per chain, optional (LEAPS put run stores it when the box is set)
  ['short_delta', 'Chain 1: delta column (optional)', 'column'], ['long_delta', 'Chain 2: delta column (optional)', 'column'],
  ['c3_delta', 'Chain 3: delta column (optional)', 'column'], ['c4_delta', 'Chain 4: delta column (optional)', 'column'], ['c5_delta', 'Chain 5: delta column (optional)', 'column'],
];
// ONE shows up to 5 option chains side by side. Closer to the short expiry (from ~14 DTE) new chains are inserted between
// short and long, so the long one moves right (chain 3, 4, 5) or out of view. Short and long are found by their expiry label
// (date or DTE in brackets), never by position. Chains 1 and 2 are required, 3 to 5 optional.
const CHAINS = ['short', 'long', 'c3', 'c4', 'c5'];
// Controls set (Thomas 2026-11-23, Auto test tab): one small box per ONE button (the app clicks its centre) + 3 areas the
// app watches (status bar with the EST time, the Bid/Ask header row and the price grid, for the popup / loading check).
const CTL_ZONES = [['date_field', 'Date field'], ['chain_focus', 'Chain focus: one strike cell in the CALLS column (click = chain active)'], ['status_bar', 'Status bar (… EST)'], ['header_row', 'Header row (Bid Ask Delta, all chains)'], ['grid_area', 'Price grid (all chains)'],
  // optional since the keyboard shortcuts (Thomas 2026-11-23): kept as a fallback
  ['m5_minus', '5m−'], ['m30_minus', '30m−'], ['day_minus', 'Day−'], ['day_plus', 'Day+'], ['m30_plus', '30m+'], ['m5_plus', '5m+'],
  ['chain_prev', 'Chain ◀'], ['chain_next', 'Chain ▶'], ['scroll_up', 'Scrollbar ▲'], ['scroll_down', 'Scrollbar ▼']];
const CTL_REQ = ['date_field', 'chain_focus', 'status_bar', 'header_row', 'grid_area'];
// Starting guess, centre x / centre y / w / h as fractions of the frame (from a 2576x1404 ONE screenshot).
const DEFAULT_CTL = { date_field: [.187, .053, .072, .016], chain_focus: [.03, .114, .05, .012], m5_minus: [.166, .073, .013, .014], m30_minus: [.181, .073, .013, .014], day_minus: [.196, .073, .013, .014],
  day_plus: [.213, .073, .013, .014], m30_plus: [.231, .073, .013, .014], m5_plus: [.247, .073, .013, .014], chain_prev: [.0097, .197, .006, .012], chain_next: [.0157, .197, .006, .012],
  scroll_up: [.9946, .231, .005, .012], scroll_down: [.9946, .929, .005, .012], status_bar: [.085, .992, .165, .012], header_row: [.505, .214, .96, .013], grid_area: [.505, .58, .96, .71] };
const REQUIRED = ['date_time', 'ticker', 'spy', 'strike', 'short_exp', 'short_bid', 'short_ask', 'long_exp', 'long_bid', 'long_ask'];
const chainNo = p => CHAINS.indexOf(p) + 1;
const LBL_OF = { short_exp: 'short_lbl', long_exp: 'long_lbl' }, EXP_OF = { short_lbl: 'short_exp', long_lbl: 'long_exp' };
const LBL = { ticker: 'Ticker', one_date: 'ONE date', one_time: 'ONE time', spy: 'SPY close', strike: 'Strike', short_exp: 'Short expiry', long_exp: 'Long expiry',
  short_lbl: 'Short label', long_lbl: 'Long label',
  sb: 'Short call bid', sa: 'Short call ask', lb: 'Long call bid', la: 'Long call ask' };
const TILES = ['t-capture', 't-screen', 't-confirm', 't-tp', 't-csv', 't-cal'];

const S = {
  trades: [], sel: null, detail: null, mode: 'entry', zones: null, frame: null, zonesSaved: null, paths: {}, version: '',
  stream: null, image: null, showZones: false, cap: null, busy: false, basis: 'ba', filter: 'all', q: '',
  cursorOverride: {}, csv: '', flash: null, backup: null,
  cal: { frame: null, boxes: {}, active: 'date_time', drag: null, test: null, zoom: 1, set: (() => { try { const v = localStorage.getItem('spycal.calset'); return location.hash === '#t-cal-ctl' ? 'ctl' : location.hash === '#t-cal-put' ? 'put' : ['call', 'put', 'leaps', 'ctl'].includes(v) ? v : 'leaps'; } catch { return 'leaps'; } })() },   // RUT Strangle: RUT puts first
};

// ---------- helpers ----------
function addDays(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
// No trading day: weekend or exchange holiday (full close; table from CODEX_ETFS_OPTIONS via /api/state).
const isWkd = d => [0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) || !!(S.holidays && S.holidays[d]);
function nextTD(d) { let x = addDays(d, 1); while (isWkd(x)) x = addDays(x, 1); return x; }
function prevTD(d) { let x = addDays(d, -1); while (isWkd(x)) x = addDays(x, -1); return x; }
// Monthly expiries: 3rd Friday, Thursday if that Friday is Good Friday or Juneteenth (same rule as lib/expiries.js).
function easterOf(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451); return `${y}-${String(Math.floor((h + l - 7 * m + 114) / 31)).padStart(2, '0')}-${String(((h + l - 7 * m + 114) % 31) + 1).padStart(2, '0')}`; }
function monthlyOf(y, m) { const dow = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay(); let s = `${y}-${String(m).padStart(2, '0')}-${String(((5 - dow + 7) % 7) + 15).padStart(2, '0')}`; if (s === addDays(easterOf(y), -2) || (y >= 2022 && m === 6 && s.endsWith('-19'))) s = addDays(s, -1); return s; }
const isMonthly = s => !!s && monthlyOf(+s.slice(0, 4), +s.slice(5, 7)) === s;
const nextMonthly = s => { let y = +s.slice(0, 4), m = +s.slice(5, 7) + 1; if (m > 12) { m = 1; y++; } return monthlyOf(y, m); };
const dte = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const num = v => (v === '' || v == null ? NaN : +v);
const f2 = v => (v === '' || v == null || isNaN(v) ? '' : (+v).toFixed(2));

async function api(path, opts = {}) {
  const init = opts.body !== undefined
    ? { method: opts.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) }
    : { method: opts.method || 'GET' };
  const r = await fetch(path, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status} ${r.statusText}`);
  return data;
}
let msgTimer = null;
function say(text, kind = 'info', ms = 6000) {
  const m = $('msg'); m.className = `msgbar wrap ${kind}`; m.textContent = text; m.hidden = false;
  clearTimeout(msgTimer); if (ms) msgTimer = setTimeout(() => { m.hidden = true; }, ms);
}

// ---------- trade / cursor ----------
const trade = () => S.trades.find(t => t.entry_date === S.sel);
const row = () => S.detail && S.detail.row;
const shortExpOf = () => (row() && row().short_exp) || trade().short_exp;
const tpF = () => 1 + (S.tpPct || 30) / 100;
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function startDay(t) { return nextTD(t.entry_date); }  // every trading day from the day after entry, none skipped
function cursor() {
  const t = trade(); const se = shortExpOf();
  let c = S.cursorOverride[t.entry_date];
  if (!c) { const log = (S.detail && S.detail.log) || []; c = log.length ? nextTD(log[log.length - 1].one_date) : startDay(t); }
  const end = se < todayISO() ? se : todayISO();  // open trade: the search stops at today
  return c > end ? end : c;
}
function debitOf(r) {
  const sb = num(r.entry_short_bid), sa = num(r.entry_short_ask), lb = num(r.entry_long_bid), la = num(r.entry_long_ask);
  return buyPx(lb, la) - sellPx(sb, sa);  // entry: buy the long, sell the short
}
// Fill price per basis (Thomas 2026-11-20): Bid/ask = sell at bid, buy at ask; Mid = mid;
// Mid-Mid = sell halfway between bid and mid, buy halfway between mid and ask (a quarter of the spread inside).
function sellPx(b, a) { return S.basis === 'ba' ? b : S.basis === 'mm' ? (b + (b + a) / 2) / 2 : (b + a) / 2; }
function buyPx(b, a) { return S.basis === 'ba' ? a : S.basis === 'mm' ? ((b + a) / 2 + a) / 2 : (b + a) / 2; }
const BASIS_TXT = {
  ba: { debit: 'long ask − short bid', value: 'long bid − short ask' },
  mm: { debit: 'long mid-ask − short bid-mid', value: 'long bid-mid − short mid-ask' },
  mid: { debit: 'mid − mid', value: 'mid − mid' },
};
function valueOf(f) {
  const sb = num(f.sb), sa = num(f.sa), lb = num(f.lb), la = num(f.la);
  return sellPx(lb, la) - buyPx(sb, sa);  // exit: sell the long, buy back the short
}

// ---------- loading ----------
async function loadState() {
  const st = await api('/api/state');
  Object.assign(S, { holidays: st.holidays || {}, tpPct: st.tpPct || 30, trades: st.trades, zones: st.zones, frame: st.frame, zonesSaved: st.zonesSaved, zonesPut: st.zonesPut, framePut: st.framePut, zonesPutSaved: st.zonesPutSaved, zonesLeaps: st.zonesLeaps, frameLeaps: st.frameLeaps, zonesLeapsSaved: st.zonesLeapsSaved, zonesOk: st.zonesOk || {}, paths: st.paths, version: st.version });
  if (!S.sel) {
    const next = st.trades.find(t => t.status === 'entry') || st.trades.find(t => t.status === 'open') || st.trades[0];
    S.sel = next.entry_date;
  }
}
async function loadTrade() {
  const prev = S.detail && S.detail.trade && S.detail.trade.entry_date;
  S.detail = await api('/api/trade?d=' + encodeURIComponent(S.sel));
  // a trade with its entry captured opens in Exit mode (daily check), also after a reload
  if (prev !== S.sel) S.mode = S.detail.row ? 'exit' : 'entry';
}
async function loadCsv() { S.csv = (await api('/api/csv')).csv; }
async function refresh() { await loadState(); await loadTrade(); await loadCsv(); renderAll(); }
async function loadTraining() { S.training = await api('/api/training'); OCR.setTraining(S.training); }

// ---------- frame source: shared ONE window or a loaded screenshot ----------
// Frames page (Thomas 2026-11-21): index.html?frames shows only Calibration, as its own tab in the frame page.
// Inside the frame page it uses the one shared ONE window (one_link.js) instead of sharing its own.
const FRAMES_ONLY = new URLSearchParams(location.search).has('frames');
if (FRAMES_ONLY) document.documentElement.classList.add('framesonly');
const LINKED = !!(window.ONE_LINK && ONE_LINK.embedded);
async function shareWindow() {
  if (LINKED) return ONE_LINK.share();
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; renderCapture(); renderTP(); return; }
  try {
    S.stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'window' }, audio: false });
    const v = $('vid'); v.srcObject = S.stream; await v.play();
    S.stream.getVideoTracks()[0].addEventListener('ended', () => { S.stream = null; renderCapture(); renderTP(); });
    S.image = null;
  } catch (e) { S.stream = null; say('Sharing was cancelled.', 'info'); }
  renderCapture(); renderTP();
}
function loadScreenshot(file) {
  const url = URL.createObjectURL(file); const img = new Image();
  img.onload = () => { S.image = img; if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; } $('shot').src = url; renderCapture(); renderTP(); say(`Screenshot loaded: ${img.naturalWidth}×${img.naturalHeight} px.`, 'ok'); };
  img.onerror = () => say('That file could not be read as an image.', 'bad');
  img.src = url;
}
async function grabFrame() {
  const c = document.createElement('canvas');
  if (S.stream && window.ImageCapture) {
    try {
      const bmp = await new ImageCapture(S.stream.getVideoTracks()[0]).grabFrame();
      c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0); bmp.close && bmp.close();
      return c;
    } catch (e) { /* fall back to the video element */ }
  }
  if (S.stream) {
    const v = $('vid');
    for (let i = 0; i < 40 && !v.videoWidth; i++) await new Promise(r => setTimeout(r, 50));
    if (!v.videoWidth) return null;
    c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
    return c;
  }
  if (S.image) { c.width = S.image.naturalWidth; c.height = S.image.naturalHeight; c.getContext('2d').drawImage(S.image, 0, 0); return c; }
  return null;
}
const zonesReady = () => S.zones && REQUIRED.every(k => S.zones[k]);
const sizeOff = fr => S.frame && (Math.abs(fr.width - S.frame.w) > 2 || Math.abs(fr.height - S.frame.h) > 2);

// ---------- reading ----------
function readLegs(frame, strike, sides = ['short', 'long']) {
  const Z = S.zones; const out = { f: {}, conf: {}, crop: {}, raw: {}, box: {}, issues: [], strikeCrop: null, strikeScore: 0 };
  const target = OCR.cleanStrike(String(strike));
  if (!target) {  // no strike yet: never match the header row ("CALLS" cleans to '')
    for (const k of ['sb', 'sa', 'lb', 'la']) { out.f[k] = ''; out.conf[k] = 0; out.raw[k] = ''; out.crop[k] = null; }
    out.issues.push('No strike yet, so no bid/ask read. Type the strike below; the prices are read again.');
    return out;
  }
  // One strike column serves both expiries: find the row once, read bid/ask of both legs on that line.
  const zs = Z.strike;
  const hit = OCR.readColumn(frame, zs).find(r => OCR.cleanStrike(r.text) === target);
  if (!hit) {
    for (const k of ['sb', 'sa', 'lb', 'la']) { out.f[k] = ''; out.conf[k] = 0; out.raw[k] = ''; out.crop[k] = null; }
    out.issues.push(`Strike ${target} not found in the strike column. Scroll ONE so the row is visible, or check the strike.`);
    return out;
  }
  out.strikeCrop = OCR.cropURL(frame, { x: zs.x, y: hit.y0 - 3, w: zs.w, h: hit.y1 - hit.y0 + 6 }); out.strikeScore = hit.score;
  for (const [side, b, a] of [[sides[0], 'sb', 'sa'], [sides[1], 'lb', 'la']]) {
    const zb = side && Z[side + '_bid'], za = side && Z[side + '_ask'];
    if (!zb || !za) { for (const k of [b, a]) { out.f[k] = ''; out.conf[k] = 0; out.raw[k] = ''; out.crop[k] = null; } continue; }  // that expiry is not on screen
    const mid = (hit.y0 + hit.y1) / 2, h = Math.max(4, hit.y1 - hit.y0);
    for (const [k, z] of [[b, zb], [a, za]]) {
      const rows = OCR.readColumn(frame, z);
      const r = rows.find(x => Math.abs((x.y0 + x.y1) / 2 - mid) <= h * 0.6);
      const v = r ? OCR.cleanPrice(r.text) : '';
      out.f[k] = v && r.score >= MIN_OK_DIGITS ? v : '';
      out.conf[k] = r ? r.score : 0; out.raw[k] = r ? r.text : '';
      if (r) out.box[k] = { x: z.x, y: Math.floor(r.y0) - 2, w: z.w, h: Math.ceil(r.y1 - r.y0) + 4 };
      out.crop[k] = OCR.cropURL(frame, { x: z.x, y: hit.y0 - 3, w: z.w, h: hit.y1 - hit.y0 + 6 });
    }
  }
  return out;
}
// A leg has no quote when its bid/ask cell is empty or 0 (not when it is only hard to read: that stays a flag).
const noQuote = legs => ['sb', 'sa', 'lb', 'la'].some(k => legs.raw[k] === '' || (legs.f[k] !== '' && Number(legs.f[k]) === 0));
const fullQuote = legs => ['sb', 'sa', 'lb', 'la'].every(k => Number(legs.f[k]) > 0);
// Strike without bid/ask in one expiry (normally the long leg): the strike is SPY rounded to the $5 level
// (Thomas 2026-11-19). Only that strike is tried; if it has no prices either, it is flagged, never guessed further.
function quotedStrike(frame, strike, spy, sides) {
  const ref = spy > 0 ? spy : Number(strike), k = String(Math.round(ref / 5) * 5);
  if (k === OCR.cleanStrike(String(strike))) return null;
  return { strike: k, legs: readLegs(frame, k, sides) };
}
// Every strike row on screen with bid/ask of both expiry columns (for the price store). Each column is read once and
// lined up by row height. Only cleanly read prices are kept; nothing is filled in.
function readGrid(frame, chains) {
  const Z = S.zones, cols = {}, use = chains.filter(c => c.date && !isWeekly(c.text) && isMonthly(c.date));  // monthlies only
  for (const c of use) cols[c.p] = { bid: OCR.readColumn(frame, Z[c.p + '_bid']), ask: OCR.readColumn(frame, Z[c.p + '_ask']) };
  const out = [];
  for (const s of OCR.readColumn(frame, Z.strike)) {
    const k = OCR.cleanStrike(s.text); if (!k || s.score < MIN_OK_DIGITS) continue;
    const mid = (s.y0 + s.y1) / 2, h = Math.max(4, s.y1 - s.y0), at = rows => { const r = rows.find(x => Math.abs((x.y0 + x.y1) / 2 - mid) <= h * 0.6); const v = r && r.score >= MIN_OK_DIGITS ? OCR.cleanPrice(r.text) : ''; return v !== '' && Number(v) >= 0 ? v : ''; };  /* empty = not read; 0.00 is a real price (Thomas 2026-11-22) */
    for (const c of use) out.push({ strike: k, expiry: c.date, bid: at(cols[c.p].bid), ask: at(cols[c.p].ask) });
  }
  return out;
}
// Save the grid of a confirmed capture. The trade's own row uses the confirmed (maybe corrected) values.
function saveQuotes() {
  const c = S.cap, f = c.fields; if (!c.grid || !f.one_date || !f.short_exp || !f.long_exp) return;
  const own = OCR.cleanStrike(String(f.strike || c.legStrike));
  const rows = c.grid.filter(g => !(g.strike === own && (g.expiry === f.short_exp || g.expiry === f.long_exp)));
  rows.push({ expiry: f.short_exp, strike: own, bid: f.sb, ask: f.sa }, { expiry: f.long_exp, strike: own, bid: f.lb, ask: f.la });  // confirmed values
  api('/api/quotes', { body: { one_date: f.one_date, slot: f.one_time || '09:45', entry_date: trade().entry_date, rows } }).then(r => { S.qstats = r.total; }).catch(() => {});
}
// "Save short, then read long" (Thomas 2026-11-21): the first read's screen (all visible strikes of the short chain and any
// other monthly chain on it) goes into the price store at once. Before, only the trade's strike was kept from it, so the
// short chain of these days had 1 strike stored. Only cleanly read bid AND ask are saved; the second read adds the long chain.
function saveFirstGrid(c) {
  const f = c && c.fields; if (!c.grid || !f || !f.one_date || c.firstGridSaved) return;
  const rows = c.grid.filter(g => g.bid && g.ask); if (!rows.length) return;
  c.firstGridSaved = true;
  api('/api/quotes', { body: { one_date: f.one_date, slot: f.one_time || '09:45', entry_date: trade().entry_date, rows } }).then(r => { S.qstats = r.total; }).catch(e => say(`Short chain not stored: ${e.message}`, 'bad', 9000));
}
// Days already in the price store: log them without a screenshot, up to the first day that is missing,
// the TP day or the short expiry day (those are always confirmed on a real capture).
async function fillFromStore() {
  const t = trade(), r = row(); let n = 0;
  for (;;) {
    const d = cursor(), se = shortExpOf();
    if (d > se || d > todayISO()) break;
    if (((S.detail && S.detail.log) || []).some(l => l.one_date === d)) break;  // a day already logged is re-read from the screen, not from the store
    const q = (await api(`/api/quote?d=${d}&slot=09:45&strike=${encodeURIComponent(r.strike)}`)).quotes, s = q[r.short_exp], l = q[r.long_exp];
    if (!s || !l) break;
    const f = { sb: s.bid, sa: s.ask, lb: l.bid, la: l.ask }, v = valueOf(f), tg = tpF() * debitOf(r);
    if (isNaN(v)) break;  // goal-independent: every day up to the short expiry is just logged
    const res = await post('/api/log-day', { entry_date: t.entry_date, capture_id: null, one_date: d, slot: '09:45', basis: S.basis, value: v, target: tg, prices: f, from_store: true });
    if (!res) break;
    markNew(res.log); delete S.cursorOverride[t.entry_date]; await loadTrade(); n++;
  }
  return n;
}
// Zone -> OCR profile (glyph set, learned pool, binarize variants), as in CODEX_ETFS_OPTIONS.
const PROFILE_OF = { date_time: 'time', ticker: 'ticker', short_exp: 'expiry', long_exp: 'expiry' };
async function readText(frame, z, issues, profile = 'header') {
  try { return await OCR.readText(frame, z, profile); } catch (e) { if (!issues.includes(e.message)) issues.push(e.message); return { text: '', score: 0 }; }
}

// ---------- column headers: first row of each column is text (Strike / Bid / Ask) ----------
// Reading it proves the boxes sit on the right columns. Header height = from the box top to the first digit row.
const HEADER_COLS = [['strike', 'Strike', 'CALLS'], ['short_bid', 'Short bid', 'BID'], ['short_ask', 'Short ask', 'ASK'], ['long_bid', 'Long bid', 'BID'], ['long_ask', 'Long ask', 'ASK']];
// Strike column header must say CALLS (PUTS = wrong side of the chain).
const HEADER_WORDS = { CALLS: /CA[L1I]{2}S?/, PUTS: /PUTS?/, BID: /B[I1L]D|GELD/, ASK: /ASK|BRIEF/ };
function headerBox(frame, Z) {
  const rows = OCR.readColumn(frame, Z.strike).filter(r => OCR.cleanStrike(r.text) && r.score >= MIN_OK_DIGITS);
  const first = rows[0], gaps = rows.slice(1).map((r, i) => r.y0 - rows[i].y0).sort((a, b) => a - b);
  const pitch = gaps.length ? gaps[gaps.length >> 1] : 20;
  const h = first && first.y0 - Z.strike.y > 6 ? first.y0 - Z.strike.y - 1 : pitch;
  return { y: Z.strike.y, h: Math.max(8, Math.round(h)) };
}
async function readHeaders(frame, issues, zones) {
  const Z = zones || S.zones, hb = headerBox(frame, Z), out = [];
  for (const [k, label, want0] of HEADER_COLS) {
    const want = zones && isPutSet() && want0 === 'CALLS' ? 'PUTS' : want0;  // put calibration: the strike header says PUTS
    const z = Z[k]; if (!z) continue;
    const box = { x: z.x, y: hb.y, w: z.w, h: hb.h };
    const r = await readText(frame, box, issues), up = String(r.text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const hitWord = Object.keys(HEADER_WORDS).find(w => HEADER_WORDS[w].test(up));
    out.push({ k, label, want, box, src: r.src, score: r.score, text: r.text, crop: OCR.cropURL(frame, box, 1), st: hitWord === want ? 'pass' : hitWord ? 'fail' : 'warn', got: hitWord || '' });
  }
  return out;
}

async function doCapture() {
  if (S.busy) return;
  let t = trade(), kind = S.mode;
  if (kind === 'exit' && !row()) return say('Capture the entry first. Exit needs the entry debit.', 'bad');
  if (!zonesReady()) { jump('t-cal'); return say('Calibrate the OCR zones first: grab a frame and place the required zones (chains 1 and 2).', 'bad', 9000); }
  const frame = await grabFrame();
  if (!frame) return say('Share the ONE window or load a screenshot first.', 'bad');
  if (sizeOff(frame)) return say(`The ONE window is ${frame.width}×${frame.height} px, but calibration was done at ${S.frame.w}×${S.frame.h}. Resize ONE back or recalibrate.`, 'bad', 12000);
  S.busy = true; S.backup = null; S.flash = null; renderCapture();
  try {
    const Z = S.zones, f = {}, conf = {}, crop = {}, raw = {}, issues = [];
    const expDate = kind === 'entry' ? t.entry_date : cursor();
    const dt = await readText(frame, Z.date_time, issues, 'time');
    f.one_date = OCR.parseDate(OCR.beforeEST(dt.text), expDate) || OCR.parseDate(dt.text, expDate); f.one_time = OCR.parseTime(dt.text);  // the clock in front of "EST" counts
    conf.one_date = f.one_date ? dt.score : 0; conf.one_time = f.one_time ? dt.score : 0;
    raw.one_date = raw.one_time = dt.text; crop.one_date = crop.one_time = OCR.cropURL(frame, Z.date_time);
    // ONE shows the entry date of a trade that has no data yet: that is its entry, so jump to that trade.
    const hit = f.one_date && f.one_date !== t.entry_date && S.trades.find(x => x.entry_date === f.one_date && x.status === 'open');
    if (hit && !S.autoDay) {
      S.sel = hit.entry_date; await loadTrade(); t = trade(); kind = 'entry'; S.mode = 'entry';
      issues.push(`ONE shows ${hit.entry_date}, the entry date of a trade without data: switched to that trade.`); renderList();
    }
    const tk = await readText(frame, Z.ticker, issues, 'ticker'); f.ticker = cleanTicker(tk.text);
    conf.ticker = f.ticker ? tk.score : 0; raw.ticker = tk.text; crop.ticker = OCR.cropURL(frame, Z.ticker);
    // SPY panel = Open High Low Close; the SPY price is the Close (4th value).
    const sp = OCR.readOHLC(frame, Z.spy), closeCell = sp.cells.length === 4 ? sp.cells[3] : null;
    const spv = closeCell ? OCR.cleanPrice(closeCell.text) : '';
    // The Close is red or green (down / up vs the previous close), so its match score runs lower than black digits.
    // Accept it from 60 % when all four prices read and Open/High/Low/Close are consistent (Low <= Close <= High).
    const ov = sp.values.map(Number), plaus = ov.length === 4 && ov.every(x => x > 0) && ov[1] >= Math.max(ov[0], ov[2], ov[3]) && ov[2] <= Math.min(ov[0], ov[1], ov[3]);
    const closeOk = spv && closeCell && (closeCell.score >= MIN_OK_DIGITS || (closeCell.score >= 0.6 && plaus));
    f.spy = closeOk ? spv : ''; conf.spy = closeCell ? closeCell.score : 0;
    if (closeOk && closeCell.score < MIN_OK_DIGITS) issues.push(`SPY close ${spv} read at ${Math.round(closeCell.score * 100)} % (coloured digits); taken because Open/High/Low/Close fit. Check the crop; Accept teaches the shapes.`);
    raw.spy = sp.text; crop.spy = closeCell ? OCR.cropURL(frame, closeCell.box, 1) : OCR.cropURL(frame, Z.spy);
    const ohlc = { values: sp.values, box: closeCell && closeCell.box };
    // Entry strike = SPY Close (the price at the 09:45 slot, red or green) rounded to $1; editable on the confirm table.
    const closeV = f.spy ? Number(f.spy) : NaN;
    let strike = kind === 'entry' ? (t.strike || (closeV > 0 ? String(Math.round(closeV)) : '')) : row().strike;
    if (kind === 'entry' && !t.strike) issues.push(closeV > 0 ? `Strike ${strike} = SPY close ${closeV.toFixed(2)} rounded. Check it on the crop.` : 'SPY close not read, so no strike. Type the strike below.');
    // Every calibrated chain label; short and long are the chains whose label shows their date (or their DTE).
    const base = f.one_date || (kind === 'entry' ? t.entry_date : cursor()), chains = [];
    for (const p of CHAINS) {
      if (!Z[p + '_exp'] || !Z[p + '_bid'] || !Z[p + '_ask']) continue;
      const r = await readText(frame, Z[p + '_exp'], issues, 'expiry'), d = dteOf(r.text);
      chains.push({ p, text: r.text, score: r.score, dte: d, date: OCR.parseDate(r.text) || (d != null ? addDays(base, d) : '') });
    }
    const want = { short_exp: kind === 'entry' ? t.short_exp : row().short_exp, long_exp: kind === 'entry' ? t.long_exp : row().long_exp };
    const pick = { short_exp: null, long_exp: null }, expBox = {};
    for (const k of ['short_exp', 'long_exp']) {
      const w = want[k], dw = dte(base, w);
      let hits = chains.filter(c => !isWeekly(c.text) && (OCR.parseDate(c.text, w) === w || (c.dte != null && c.dte === dw)));
      // Month name misread (German "Mai" read as "Nul") and DTE digit off: accept the one chain whose day + 2-digit year
      // match and whose DTE is within 7 days (monthlies are ~4 weeks apart). Flagged in the checks, never silent.
      if (!hits.length && w) {
        const dd = String(+w.slice(8, 10)), yy = w.slice(2, 4);
        const fz = chains.filter(c => !isWeekly(c.text) && new RegExp(`(?<!\\d)0?${dd}(?!\\d)`).test(String(c.text || '').split('(')[0])
          && new RegExp(`(?<!\\d)(20)?${yy}(?!\\d)`).test(String(c.text || '').split('(')[0]) && (c.dte == null || Math.abs(c.dte - dw) <= 7));
        if (fz.length === 1) { hits = [{ ...fz[0], fuzzy: w }]; }
      }
      // Two chains with the short date (Thomas 2026-11-20, 09-21 trade on 2026-11-11): the SECOND one is the short leg.
      if (k === 'short_exp' && hits.length > 1) { pick[k] = hits[1]; pick.shortTwin = hits.map(c => c.p); }
      else pick[k] = hits[0] || null;
      if (k === 'long_exp') pick.longHits = hits;
    }
    // Entry: the suggestion may differ from what ONE lists; fall back to chains 1 and 2 so the checks show the difference.
    if (kind === 'entry') { if (!pick.short_exp) pick.short_exp = chains[0] || null; if (!pick.long_exp) pick.long_exp = chains.find(c => c !== pick.short_exp) || null; }
    for (const k of ['short_exp', 'long_exp']) {
      const c = pick[k], n = k === 'short_exp' ? 'Short' : 'Long';
      if (!c) { f[k] = ''; conf[k] = 0; raw[k] = ''; crop[k] = null; continue; }
      f[k] = OCR.parseDate(c.text, want[k]); conf[k] = f[k] ? c.score : 0; raw[k] = c.text; crop[k] = OCR.cropURL(frame, Z[c.p + '_exp']);
      // The label exactly as ONE shows it, editable on Check & confirm; a correction there is learned on confirm.
      const lk = LBL_OF[k]; f[lk] = c.text; raw[lk] = c.text; conf[lk] = c.score; crop[lk] = crop[k]; expBox[lk] = Z[c.p + '_exp'];
      if (c.fuzzy) { f[k] = c.fuzzy; conf[k] = 0.5; issues.push(`${n} expiry label read as "${c.text}"; taken as ${c.fuzzy} (day and year match, DTE close). Check the crop.`); }
      // Date unreadable but DTE in brackets read: the date follows from the ONE date + DTE (flagged, not silent).
      if (!f[k] && c.dte != null) { f[k] = addDays(base, c.dte); conf[k] = 0.5; issues.push(`${n} expiry date not readable; taken from DTE (${c.dte}) = ${f[k]}. Check the crop.`); }
      if (c.p !== (k === 'short_exp' ? 'short' : 'long')) issues.push(`${n} expiry ${f[k]} found in chain ${chainNo(c.p)}.`);
    }
    if (pick.shortTwin) issues.push(`Two chains show the short expiry ${f.short_exp}: the second one (chain ${chainNo(pick.short_exp.p)}) is taken as the short.`);
    const sides = [pick.short_exp && pick.short_exp.p, pick.long_exp && pick.long_exp.p];
    let legs = readLegs(frame, strike, sides);
    // Two (or more) chains with the long date: the right one has bid AND ask above the short chain's bid and ask.
    // One fits -> take it; several fit -> you choose (Accept stays locked until then).
    let longChoice = null;
    if (pick.longHits && pick.longHits.length > 1 && sides[0]) {
      const fits = pick.longHits.map(c => ({ c, l: readLegs(frame, strike, [sides[0], c.p]) }))
        .filter(({ l }) => Number(l.f.lb) > Number(l.f.sb) && Number(l.f.la) > Number(l.f.sa));
      if (fits.length === 1) { sides[1] = fits[0].c.p; legs = fits[0].l; issues.push(`Two chains show ${want.long_exp}; chain ${chainNo(fits[0].c.p)} is the one priced above the short.`); }
      else if (fits.length > 1) { sides[1] = fits[0].c.p; legs = fits[0].l; longChoice = fits.map(x => x.c.p); }
      else issues.push(`Two chains show ${want.long_exp}, but neither has bid/ask above the short. Check ONE.`);
    }
    if (kind === 'entry' && strike && !legs.issues.length && noQuote(legs)) {
      const alt = quotedStrike(frame, strike, closeV, sides), side = ['lb', 'la'].some(k => !(Number(legs.f[k]) > 0)) ? 'long' : 'short';
      if (alt) {
        issues.push(`Strike ${strike} has no ${side} bid/ask. Rounded to the $5 level: ${alt.strike}.` + (fullQuote(alt.legs) ? '' : ` ${alt.strike} has no full prices either: check ONE.`));
        strike = alt.strike; legs = alt.legs;
      } else issues.push(`Strike ${strike} (already a $5 level) has no ${side} bid/ask. Check ONE or type a strike.`);
    }
    for (const o of [[f, legs.f], [conf, legs.conf], [crop, legs.crop], [raw, legs.raw]]) for (const [k, v] of Object.entries(o[1])) if (!(k in o[0])) o[0][k] = v;
    issues.push(...legs.issues);
    if (kind === 'entry') { f.strike = OCR.cleanStrike(String(strike)); conf.strike = legs.strikeCrop ? legs.strikeScore : 0; crop.strike = legs.strikeCrop; raw.strike = ''; }
    const missing = [['short_exp', 'sb', 'sa', 'Short'], ['long_exp', 'lb', 'la', 'Long']].filter(([k]) => !pick[k]);
    const P = S.pend;
    for (const [k, b, a, n] of missing) {
      if (P && P.entry_date === t.entry_date && P.kind === kind && P.one_date === f.one_date && P.one_time === f.one_time && P.strike === OCR.cleanStrike(String(strike)) && P.has[k]) {
        f[k] = P.f[k]; conf[k] = P.conf[k]; raw[k] = P.raw[k]; crop[k] = P.crop[k];
        for (const x of [b, a, LBL_OF[k]]) { f[x] = P.f[x]; conf[x] = P.conf[x]; raw[x] = P.raw[x]; crop[x] = P.crop[x]; }
        issues.push(`${n} expiry ${f[k]} taken from the first read (same day, time and strike).`);
      } else issues.push(`${n} expiry ${want[k]} is not in ONE's visible chains. Move the option chains in ONE so it shows, then capture again: the second read adds it.`);
    }
    S.pend = { entry_date: t.entry_date, kind, one_date: f.one_date, one_time: f.one_time, strike: OCR.cleanStrike(String(strike)),
      has: { short_exp: !!f.short_exp && !!f.sb, long_exp: !!f.long_exp && !!f.lb }, f: { ...f, ...legs.f }, conf: { ...conf, ...legs.conf }, raw: { ...raw, ...legs.raw }, crop: { ...crop, ...legs.crop } };
    const headers = await readHeaders(frame, issues);
    const grid = readGrid(frame, chains);
    S.cap = { kind, frame, fields: f, conf, crop, raw, box: { ...(ohlc.box ? { spy: ohlc.box } : {}), ...legs.box, ...expBox }, ohlc, issues, headers, grid, sides, longChoice, longChosen: null, expAck: false, legStrike: OCR.cleanStrike(String(strike)), quiet: !!S.autoDay, extra: !!S.extraNext, extraDay: S.extraNext ? S.extraDay || null : null };
    if (!S.autoDay) {  // Capture day keeps only the prices, no image
      const res = await api('/api/capture', { body: { entry_date: t.entry_date, kind, one_date: f.one_date, png: frame.toDataURL('image/png'), read: { fields: f, conf, raw, issues } } });
      S.cap.captureId = res.id; S.cap.png = res.png;
    }
  } catch (e) { say(`Capture failed: ${e.message}`, 'bad', 12000); }
  finally { S.busy = false; renderAll(); if (S.autoDay) { S.autoDay = false; if (S.cap) return autoDayStep(); } if (S.cap) focusConfirm(); }
}

const isWeekly = s => /^[^A-Za-z0-9]*W(?:EEKLY|KLY|K)?(?![A-Za-z])/i.test(String(s || '').trim());
// Expiry label = "DD MMM YY (DTE)", DTE = 1 to 4 digits in brackets.
const dteOf = s => { const m = String(s || '').match(/\(\s*(\d{1,4})\s*\)/); return m ? +m[1] : null; };
const cleanTicker = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
// ---------- checks (flag, never fix) ----------
function isLast() { return S.cap && S.cap.kind === 'exit' && S.cap.fields.one_date === shortExpOf(); }
function checks() {
  const c = S.cap, t = trade(), f = c.fields, out = [];
  const add = (st, txt, sub) => out.push({ st, txt, sub: sub || '' });
  if (/^RUTW?$/.test(cleanTicker(f.ticker))) add('pass', 'Ticker is RUT', '');
  else add('fail', f.ticker ? `ONE shows ticker ${f.ticker}, not RUT` : 'Ticker not read', 'Switch ONE to RUT and capture again, or type RUT if the crop shows RUT.');
  if (c.kind === 'entry') {
    if (f.one_date === t.entry_date && f.one_time === '09:45') add('pass', 'ONE date and time match', `${t.entry_date} 09:45`);
    else add('fail', 'ONE shows the wrong date or time', `Expected ${t.entry_date} 09:45, read ${f.one_date || '?'} ${f.one_time || '?'}. Set ONE and capture again, or correct the field if the crop shows the right value.`);
  } else {
    const se = shortExpOf();
    if (!f.one_date) add('fail', 'ONE date not read', 'Type it from the crop or capture again.');
    else if (f.one_date <= t.entry_date || f.one_date > se) add('fail', 'Date is outside the trade', `Must be after ${t.entry_date} and on or before the short expiry ${se}.`);
    else {
      if (c.extra) {  // Extra snapshot: any ONE time from 09:50 to 15:45, as many per day as wanted; the 09:45 row stays
        const tm = f.one_time || '';
        if (/^\d\d:\d\d$/.test(tm) && tm >= '09:50' && tm <= '15:45') add('pass', `Extra snapshot ${f.one_date} ${tm}`, 'Between 09:50 and 15:45. The 09:45 row of this day stays.');
        else add('fail', `Extra snapshot: ONE time ${tm || '?'} is not between 09:50 and 15:45`, 'Set ONE to a time from 09:50 to 15:45 and capture again, or correct the time if the crop shows it.');
        if (c.extraDay && f.one_date && f.one_date !== c.extraDay) add('fail', `ONE date ${f.one_date} is not the day you picked (${c.extraDay})`, `Set ONE to ${c.extraDay} and capture again, or correct the date if the crop shows ${c.extraDay}.`);
        if (!((S.detail && S.detail.log) || []).some(l => l.one_date === f.one_date && !l.extra)) add('warn', `09:45 of ${f.one_date} not logged yet`, 'Fine, but capture this day at 09:45 too, so the daily row is complete.');
      } else {
        if (f.one_date === se) add(f.one_time === '09:45' || f.one_time >= '15:00' ? 'pass' : 'warn', `Short expiry day, slot ${f.one_time || '?'}`, 'Same 09:45 slot as every day.');
        else add(f.one_time === '09:45' ? 'pass' : 'warn', `ONE date ${f.one_date}, slot ${f.one_time || '?'}`, f.one_time === '09:45' ? 'Slot 09:45' : 'Not the 09:45 slot; it goes into the note.');
        if (f.one_date !== cursor()) add('warn', `Next unchecked day was ${cursor()}`, 'Fine if you meant to jump; days in between stay unchecked.');
      }
    }
    const r = row();
    for (const [k, n] of [['short_exp', 'Short'], ['long_exp', 'Long']]) {
      if (!f[k]) add('warn', `${n} expiry ${r ? r[k] : ''} not on screen`, 'Move the option chains in ONE so it shows, then capture again (second read).');
      else if (r && f[k] !== r[k]) add('fail', `ONE shows ${n.toLowerCase()} expiry ${f[k]}`, `The trade uses ${r[k]}. Pick that expiry in ONE and capture again.`);
      else {
        // Matching expiry: show it, with the DTE in brackets against the date (as on the entry).
        const shown = dteOf(c.raw[k]), calc = f.one_date ? dte(f.one_date, f[k]) : null;
        const off = shown == null || calc == null ? null : Math.abs(calc - shown);
        add(off == null || off === 0 ? 'pass' : 'warn', `${n} expiry ${f[k]} matches the trade`,
          off == null ? `Label "${c.raw[k] || '-'}"` : off === 0 ? `ONE shows ${shown} DTE, date gives ${calc}` : `ONE shows ${shown} DTE, date gives ${calc}: check the crop`);
      }
    }
  }
  if (c.ohlc) {
    const v = c.ohlc.values.map(Number);
    if (c.ohlc.values.length !== 4 || v.some(isNaN)) add('warn', 'SPY panel: not 4 prices read', `Read "${c.raw.spy || '-'}". Expected Open High Low Close.`);
    else if (v[1] < Math.max(v[0], v[2], v[3]) || v[2] > Math.min(v[0], v[1], v[3])) add('fail', 'SPY Open/High/Low/Close do not fit', `O ${c.ohlc.values[0]} · H ${c.ohlc.values[1]} · L ${c.ohlc.values[2]} · C ${c.ohlc.values[3]}: High must be the highest, Low the lowest. A box or a digit is wrong.`);
    else add('pass', `SPY O/H/L/C plausible, close ${c.ohlc.values[3]}`, `O ${c.ohlc.values[0]} · H ${c.ohlc.values[1]} · L ${c.ohlc.values[2]}`);
  }
  const H = c.headers || [];
  if (H.length && H.every(h => h.st === 'pass')) add('pass', 'Column headers match', 'CALLS · Bid · Ask · Bid · Ask');
  for (const h of H.filter(h => h.st === 'fail')) add('fail', `${h.label} column shows "${h.got}", not "${h.want}"`, 'A box sits on the wrong column. Fix it in Calibration.');
  for (const h of H.filter(h => h.st === 'warn')) add('warn', `${h.label} header not read`, `Read "${h.text || '-'}". Compare the crop in the table.`);
  // Plain information (where a chain was found, a merged second read, a switched trade) is shown green, not as a warning.
  const INFO = /found in chain|the second one \(chain|taken from the first read|switched to that trade|is the one priced above|\(your choice\)/;
  // A corrected label replaces the capture's notes about that label.
  const fixedLbl = n => c.typed && c.typed.has(n === 'Short' ? 'short_lbl' : 'long_lbl');
  for (const msg of c.issues) {
    const m = msg.match(/^(Short|Long) expiry (date not readable|label read as)/);
    if (m && fixedLbl(m[1])) continue;
    add(INFO.test(msg) ? 'pass' : 'warn', msg);
  }
  const missing = Object.keys(f).filter(k => f[k] === '' && !EXP_OF[k]);
  if (missing.length) add('warn', `${missing.length} field(s) not read`, `${missing.map(k => LBL[k]).join(', ')}. Type the value from the crop, or leave empty: it is written empty and flagged in the note.`);
  for (const [n, b, a] of [['Short call', 'sb', 'sa'], ['Long call', 'lb', 'la']]) {
    const B = num(f[b]), A = num(f[a]); if (isNaN(B) || isNaN(A)) continue;
    if (B > A) add('fail', `${n}: bid above ask`, `${f2(B)} > ${f2(A)}`);
    else { const mid = (A + B) / 2, sp = mid > 0 ? (A - B) / mid : 0; /* spread width is no reason to stop (Thomas): not shown */ }
  }
  const sm = (num(f.sb) + num(f.sa)) / 2, lm = (num(f.lb) + num(f.la)) / 2;
  if (!isNaN(sm) && !isNaN(lm)) add(lm > sm ? 'pass' : 'fail', 'Long call worth more than short call', `mid ${f2(lm)} vs ${f2(sm)}`);
  // Price plausibility (Thomas 2026-11-20): catches a wrong chain or misread, e.g. 2026-11-13 short read 0.45/0.49
  // instead of ~10. Coarse on purpose: tested on all 1,186 logged legs, only that day fires.
  //  - a call is worth at least its inner value (tolerance max($1, 0.5 % of SPY): SPY and option quotes are not read at the same instant)
  //  - near the money (±3 %) with 14+ days left, time value >= 0.008 × SPY × √(days/365) (≈ a 2 % vol floor); ±2 % with 5-13 days: 0.006
  {
    const r0 = row(), S0 = num(f.spy), K = num(c.kind === 'entry' ? f.strike : r0 && r0.strike), day = f.one_date || (c.kind === 'entry' ? t.entry_date : '');
    const expOf = { sb: c.kind === 'entry' ? f.short_exp : r0 && r0.short_exp, lb: c.kind === 'entry' ? f.long_exp : r0 && r0.long_exp };
    if (!isNaN(S0) && !isNaN(K) && day) for (const [n, b, a] of [['Short call', 'sb', 'sa'], ['Long call', 'lb', 'la']]) {
      const B = num(f[b]), A = num(f[a]), e = expOf[b]; if (isNaN(B) || isNaN(A) || !e) continue;
      const mid = (A + B) / 2, iv = Math.max(0, S0 - K), dte = Math.max(0, Math.round((Date.parse(e) - Date.parse(day)) / 864e5));
      const m = Math.abs(S0 / K - 1);  // 2nd tier (2026-11-20, 09-21 trade 11-11 short 0.32/0.36 at 9 days): ±2 %, 5-13 days, 0.006 (nearest real value 2× above)
      const floor = m <= 0.03 && dte >= 14 ? 0.008 * S0 * Math.sqrt(dte / 365) : m <= 0.02 && dte >= 5 ? 0.006 * S0 * Math.sqrt(dte / 365) : 0;
      if (A < iv - Math.max(1, 0.005 * S0)) add('warn', `${n}: price below its inner value`, `Ask ${f2(A)}, but SPY ${f2(S0)} − strike ${K} = ${f2(iv)}. Wrong chain or misread? Check the crop.`);
      else if (floor > 0 && mid - iv < floor) add('warn', `${n}: time value too small`, `Mid ${f2(mid)} leaves ${f2(mid - iv)} time value with ${dte} days left near the money (at least ${f2(floor)} expected). Wrong chain or misread? Check the crop.`);
    }
  }
  if (c.kind === 'entry') {
    const spy = num(f.spy), k = num(f.strike);
    if (!isNaN(spy) && !isNaN(k)) add(Math.abs(spy - k) <= 3 ? 'pass' : 'warn', 'Strike within ±$3 of SPY', `SPY ${f2(spy)}, strike ${k}`);
    else add('warn', 'Strike vs SPY not checked', 'SPY price or strike missing');
    // Monthly series only: a label starting with a weekly marker (W, WK, WKLY, WEEKLY) is the wrong expiry.
    for (const [k, n] of [['short_exp', 'Short'], ['long_exp', 'Long']])
      if (isWeekly(c.raw[k])) add('fail', `${n} expiry is a WEEKLY series`, `Label reads "${c.raw[k]}". Pick the monthly expiry in ONE and capture again.`);
    if (!f.short_exp || !f.long_exp) add('fail', 'Expiry not read', 'Type it from the crop.');
    else {
      const same = f.short_exp === t.short_exp && f.long_exp === t.long_exp;
      if (same) add('pass', 'Expiries match the suggestion', `${t.short_exp} / ${t.long_exp}`);
      else add(c.expAck ? 'pass' : 'warn', 'Expiries differ from the suggestion', `Suggested ${t.short_exp} / ${t.long_exp}. ${c.expAck ? 'Confirmed: storing what ONE shows.' : 'Tick the box below to store what ONE shows.'}`);
      const base = f.one_date || t.entry_date;
      for (const [k, n] of [['short_exp', 'Short'], ['long_exp', 'Long']]) {
        const shown = dteOf(c.raw[k]); if (shown == null) { add('warn', `${n} expiry: DTE in brackets not read`, `Label "${c.raw[k] || '-'}"`); continue; }
        const calc = dte(base, f[k]), off = Math.abs(calc - shown);
        // A date the user typed wins over a misread DTE label; the monthly-rule check below still guards it.
        if (off && c.typed && c.typed.has(k)) { add('pass', `${n} expiry ${f[k]} set by you`, `DTE label read as ${shown}, your date gives ${calc}: the label digit was misread.`); continue; }
        // Matched by day + year (month name misread): the DTE digit is known to be shaky; the warning above covers it.
        if (off && c.issues.some(m => m.startsWith(`${n} expiry label read as`))) { add('warn', `${n} expiry: ONE shows ${shown} DTE, date gives ${calc}`, 'Label partly misread; check the crop.'); continue; }
        add(off === 0 ? 'pass' : off === 1 ? 'warn' : 'fail', `${n} expiry: ONE shows ${shown} DTE, date gives ${calc}`, off === 0 ? 'Date and DTE agree' : off === 1 ? 'Off by one day; check the date' : 'Date and DTE disagree: a digit is misread');
      }
      const ds = dte(t.entry_date, f.short_exp), dl = dte(t.entry_date, f.long_exp);
      // Rule (Thomas): entry on the Monday after a monthly expiry; short = 2nd monthly out, long = 3rd monthly out.
      const m1 = (m => m > t.entry_date ? m : nextMonthly(m))(monthlyOf(+t.entry_date.slice(0, 4), +t.entry_date.slice(5, 7))), m2 = nextMonthly(m1), m3 = nextMonthly(m2);
      for (const [k, n] of [['short_exp', 'Short'], ['long_exp', 'Long']])
        if (!isMonthly(f[k])) add('fail', `${n} expiry ${f[k]} is not a monthly (3rd Friday)`, 'Pick the monthly expiry in ONE.');
      add(f.short_exp === m2 ? 'pass' : 'fail', `Short expiry ${ds} DTE`, f.short_exp === m2 ? '2 monthlies out' : `Expected ${m2}, the 2nd monthly after entry`);
      add(f.long_exp === m3 ? 'pass' : 'fail', `Long expiry ${dl} DTE`, f.long_exp === m3 ? '3 monthlies out' : `Expected ${m3}, the 3rd monthly after entry`);
    }
    const d = num(f.la) - num(f.sb); if (!isNaN(d)) add(d > 0 ? 'pass' : 'fail', `Debit ${f2(d)} (long ask − short bid)`, d > 0 ? 'Above 0' : 'Must be above 0');
    if (!f.strike) add('fail', 'Strike missing', '');
  }
  return out;
}
function blocked(ck) {
  const c = S.cap, t = trade();
  if (c.longChoice && !c.longChosen) return true;
  if (ck.some(x => x.st === 'fail')) return true;
  if (c.kind === 'entry' && (c.fields.short_exp !== t.short_exp || c.fields.long_exp !== t.long_exp) && !c.expAck) return true;
  return false;
}

// ---------- render ----------
function renderHeader() {
  $('ver').textContent = 'v' + S.version;
  const done = S.trades.filter(t => t.status === 'done').length;
  const src = S.stream ? ['ok', 'ONE window shared'] : S.image ? ['warn', 'Screenshot loaded'] : ['bad', 'ONE window not shared'];
  $('chips').innerHTML = `<span class="chip ${src[0]}" title="The page reads only the shared ONE window.&#10;&#10;No network, files or memory.">${src[1]}</span>
    <span class="chip ${zonesReady() ? 'ok' : 'bad'}" title="${zonesReady() ? `Zones saved ${esc((S.zonesSaved || '').slice(0, 16).replace('T', ' '))} UTC&#10;at ${S.frame.w}×${S.frame.h} px.&#10;&#10;Recalibrate when the ONE layout changes.` : 'Place the zones in Calibration.'}">${zonesReady() ? 'Calibration OK' : 'Calibration needed'}</span>
    <span class="chip">${done} / ${S.trades.length} done</span>`;
}
function renderList() {
  const counts = { all: S.trades.length, open: 0, entry: 0, done: 0 }; S.trades.forEach(t => counts[t.status]++);
  $('filt').innerHTML = [['all', 'All'], ['open', 'Not started'], ['entry', 'Running'], ['done', 'Done']].map(([k, l]) => `<button class="${S.filter === k ? 'on' : ''}" data-f="${k}">${l} ${counts[k]}</button>`).join('');
  const list = S.trades.filter(t => (S.filter === 'all' || t.status === S.filter) && t.entry_date.includes(S.q));
  $('cnt').textContent = `${list.length} shown`;
  $('rows').innerHTML = list.map(t => {
    const exd = t.ex_div && t.ex_div > t.entry_date && t.ex_div <= t.short_exp;
    return `<div class="tr ${t.entry_date === S.sel ? 'sel' : ''}" data-d="${t.entry_date}" tabindex="0">
      <span class="dot ${t.status === 'done' ? 'full' : t.status === 'entry' ? 'half' : ''}" title="${t.status === 'done' ? 'Entry and exit captured' : t.status === 'entry' ? 'Entry captured, exit open' : 'Nothing captured'}"></span>
      <span><span class="d">${t.entry_date}</span>${t.holiday ? '<span class="tag" title="Monday is a holiday:&#10;entry moved to Tuesday">Tue</span>' : ''}${exd ? `<span class="tag" title="SPY ex-dividend ${t.ex_div}&#10;inside the trade.&#10;&#10;Watch for early assignment&#10;of the short call.">ex-div</span>` : ''}</span>
      ${t.cap_strike ? `<span class="k" title="Strike, captured at entry">K ${esc(t.cap_strike)}</span>` : '<span class="k"></span>'}</div>`;
  }).join('') || '<div class="hint" style="padding:12px">No trade matches.</div>';
}
function renderCapture() {
  const t = trade(), r = row();
  // No Entry/Exit switch: no entry stored yet = entry capture, otherwise a trading day of the running trade.
  S.mode = r ? 'exit' : 'entry';
  const ds = dte(t.entry_date, t.short_exp), dl = dte(t.entry_date, t.long_exp);
  $('capSub').textContent = `${t.entry_date} · ${S.mode === 'entry' ? 'Entry' : 'Exit'}`;
  $('scrSub').textContent = S.stream ? 'shared, live' : S.image ? 'loaded screenshot' : 'not shared';
  $('capFacts').innerHTML = `<div class="facts">
    <div class="fact"><div class="l">Entry date</div><div class="v">${t.entry_date}</div><div class="n">${t.holiday ? 'Tuesday (Monday holiday)' : 'Monday after monthly expiry'} · 09:45 ET</div></div>
    <div class="fact"><div class="l">Strike</div><div class="v">${esc(r && r.strike || t.strike || '—')}</div><div class="n">${r && r.strike ? 'captured' : 'SPY close rounded, set on capture'}</div></div>
    <div class="fact"><div class="l">Short expiry</div><div class="v">${esc(r && r.short_exp || t.short_exp)}</div><div class="n">${r && r.short_exp ? dte(t.entry_date, r.short_exp) : ds} DTE</div></div>
    <div class="fact"><div class="l">Long expiry</div><div class="v">${esc(r && r.long_exp || t.long_exp)}</div><div class="n">${r && r.long_exp ? dte(t.entry_date, r.long_exp) : dl} DTE</div></div>
    <div class="fact"><div class="l">SPY ex-div</div><div class="v">${t.ex_div || '—'}</div><div class="n">${t.ex_div && t.ex_div <= t.short_exp && t.ex_div > t.entry_date ? 'inside the trade' : 'not in the trade'}</div></div>
  </div>`;
  $('mEntry').className = S.mode === 'entry' ? 'on' : ''; $('mExit').className = S.mode === 'exit' ? 'on' : '';
  $('share').textContent = S.stream ? 'Stop sharing' : 'Share ONE window';
  $('share').classList.toggle('attn', !S.stream && !S.image);  // nothing to read from: make Share the obvious next step
  $('zonesBtn').textContent = S.showZones ? 'Hide zones' : 'Show zones';
  const exitBlocked = S.mode === 'exit' && !r;
  $('capBtn').disabled = S.busy || exitBlocked || !(S.stream || S.image);
  $('dayBtn').disabled = S.busy || !r || !(S.stream || S.image);
  $('capBtn').innerHTML = S.busy ? 'Reading…' : `Capture ${S.mode}`;
  const slot = S.mode === 'exit' ? `${cursor()} ${cursor() === shortExpOf() ? 'last slot' : '09:45'}` : `${t.entry_date} 09:45`;
  $('capHint').innerHTML = S.busy ? '<span class="busy">Reading the window…</span>' : `Set ONE to <b>${slot}</b> with both expiries and ${r && r.strike ? 'strike ' + esc(r.strike) : 'the at-the-money strike row'} visible, then capture.`;
  $('capMsg').innerHTML = exitBlocked ? '<div class="msg warn">Capture the entry first. Exit needs the entry debit to find the TP day.</div>'
    : !zonesReady() ? '<div class="msg info row">Calibration needed (once): share the ONE window, then grab a frame and place the zones (chains 1 and 2 required, 3 to 5 optional). <button class="small pri" id="goCal">Open Calibration</button></div>' : '';
  $('vid').hidden = !S.stream; $('shot').hidden = !!S.stream || !S.image; $('ph').hidden = !!(S.stream || S.image);
  $('overlay').innerHTML = S.showZones && S.zones && S.frame ? ZONES.filter(([k]) => S.zones[k]).map(([k, l]) => {
    const z = S.zones[k], W = S.frame.w, H = S.frame.h;
    return `<div class="z" style="left:${z.x / W * 100}%;top:${z.y / H * 100}%;width:${z.w / W * 100}%;height:${z.h / H * 100}%"><span>${esc(l)}</span></div>`;
  }).join('') : '';
  $('capAudit').innerHTML = S.cap && S.cap.png ? `Audit PNG: <span class="mono">${esc(S.cap.png)}</span>` : '';
  renderHeader();
}
function renderConfirm() {
  const c = S.cap;
  if (c && c.quiet) return;  // clean Capture day / Extra snapshot: logged without showing the tile (no blinking)
  if (!c) { $('cfSub').textContent = 'nothing captured'; $('cfBody').innerHTML = `<div class="hint">Capture the ONE window to see the read values here. Every field stays editable. Unsure reads are left empty and flagged.</div>`; return; }
  const t = trade(), f = c.fields;
  const keys = c.kind === 'entry' ? ['ticker', 'one_date', 'one_time', 'spy', 'strike', 'short_lbl', 'short_exp', 'long_lbl', 'long_exp', 'sb', 'sa', 'lb', 'la'] : ['ticker', 'one_date', 'one_time', 'spy', 'short_lbl', 'long_lbl', 'sb', 'sa', 'lb', 'la'];
  $('cfSub').textContent = `${c.kind} · ${f.one_date || 'date unread'}`;
  const diff = k => c.kind === 'entry' && ((k === 'short_exp' && f.short_exp && f.short_exp !== t.short_exp) || (k === 'long_exp' && f.long_exp && f.long_exp !== t.long_exp) || (k === 'one_date' && f.one_date !== t.entry_date));
  const isText = k => ['ticker', 'one_date', 'one_time', 'short_exp', 'long_exp', 'short_lbl', 'long_lbl'].includes(k);
  $('cfBody').innerHTML = oneTable(c) + `<div class="cgrid">
    <div class="fields">${keys.map(k => {
      const low = f[k] === '' || c.conf[k] < (isText(k) ? MIN_OK_TEXT : MIN_OK_DIGITS);
      const showRaw = c.raw[k] && c.raw[k] !== f[k];
      return `<div class="fld ${low ? 'low' : ''} ${diff(k) ? 'diff' : ''}">
        <label for="f_${k}">${LBL[k]}</label>
        <span class="crop ${c.crop[k] ? '' : 'none'}" title="Crop from the capture">${c.crop[k] ? `<img src="${c.crop[k]}" alt="">` : ''}</span>
        <input id="f_${k}" data-k="${k}" value="${esc(f[k])}" ${low ? 'placeholder="not read"' : ''} autocomplete="off" spellcheck="false">
        <span class="cf" title="Read confidence">${Math.round((c.conf[k] || 0) * 100)}%</span>
        ${showRaw ? `<span class="raw">read: ${esc(c.raw[k])}</span>` : ''}</div>`;
    }).join('')}</div>
    <div class="checks" id="checks"></div></div>
    <div id="tpNow"></div>
    <div class="actions" id="acts"></div>`;
  renderChecks();
}
// Comparison table laid out like the ONE chain: Strike | short Bid Ask | long Bid Ask.
// Row 1 = expiry labels, row 2 = header crops (must read Strike/Bid/Ask), row 3 = crops of the strike row, row 4 = values used.
function oneTable(c) {
  const f = c.fields, H = Object.fromEntries((c.headers || []).map(h => [h.k, h]));
  const img = u => (u ? `<img src="${u}" alt="">` : '<span class="na">—</span>');
  const mark = h => (h ? `<span class="hk ${h.st}" title="Read: ${esc(h.text || '—')}">${h.st === 'pass' ? '✓' : h.st === 'fail' ? '✕' : '?'} ${esc(h.want)}</span>` : '');
  const cols = [['strike', 'strike'], ['short_bid', 'sb'], ['short_ask', 'sa'], ['long_bid', 'lb'], ['long_ask', 'la']];
  const isLow = k => f[k] === '' || (c.conf[k] || 0) < MIN_OK_DIGITS;
  const strikeVal = f.strike || c.legStrike;
  const longExp = f.long_exp || (row() && row().long_exp) || trade().long_exp;
  return `<div class="scroll"><table class="onetab">
    <tr><th></th><th class="sk">Strike</th><th colspan="2" class="sh">Short ${esc(f.short_exp || shortExpOf())}${c.crop.short_exp ? `<div class="ec">${img(c.crop.short_exp)}</div>` : ''}</th><th colspan="2" class="lg">Long ${esc(longExp)}${c.crop.long_exp ? `<div class="ec">${img(c.crop.long_exp)}</div>` : ''}</th></tr>
    <tr><td class="rl">Header</td>${cols.map(([k]) => `<td>${img(H[k] && H[k].crop)}${mark(H[k])}</td>`).join('')}</tr>
    <tr><td class="rl">Strike row</td>${cols.map(([, fk]) => `<td>${img(c.crop[fk])}</td>`).join('')}</tr>
    <tr><td class="rl">Value</td>${cols.map(([, fk]) => fk === 'strike' ? `<td class="v">${esc(strikeVal)}</td>` : `<td class="v ${isLow(fk) ? 'low' : ''}">${esc(f[fk]) || 'not read'}</td>`).join('')}</tr>
  </table></div>`;
}
function renderTpNow() {
  const c = S.cap; const el = $('tpNow'); if (!el) return;
  if (!c || c.kind !== 'exit') { el.innerHTML = ''; return; }
  const d = debitOf(row()), tg = tpF() * d, v = valueOf(c.fields), ok = !isNaN(v), hit = ok && v >= tg;
  el.innerHTML = `<div class="tpbox">
    <div class="fact"><div class="l">Entry debit</div><div class="v">${f2(d)}</div><div class="n">${BASIS_TXT[S.basis].debit}</div></div>
    <div class="fact"><div class="l">Target +${S.tpPct}%</div><div class="v">${f2(tg)}</div></div>
    <div class="fact ${ok ? (hit ? 'hit' : 'miss') : ''}"><div class="l">Value now</div><div class="v">${ok ? f2(v) : '—'}</div><div class="n">${BASIS_TXT[S.basis].value}</div></div>
    <div class="fact ${ok ? (hit ? 'hit' : 'miss') : ''}"><div class="l">${ok ? (hit ? 'TP hit' : 'Not yet') : 'No value'}</div><div class="v">${ok ? (v - tg >= 0 ? '+' : '') + f2(v - tg) : '—'}</div><div class="n">gap to target</div></div></div>`;
}
// Red / orange checks colour the fields they are about, so the fields to prove stand out (Thomas 2026-11-20).
const PRICES = ['sb', 'sa', 'lb', 'la'];
const CHECK_FIELDS = [
  [/ticker/i, ['ticker']],
  [/ONE (shows the wrong date|date)|Date is outside|slot|Next unchecked day|Day before|Extra snapshot|09:45 of|not the day you picked/i, ['one_date', 'one_time']],
  [/SPY (close|O\/H\/L\/C|Open|panel)|Strike vs SPY|within ±\$3/i, ['spy']],
  [/Strike/, ['strike']],
  [/short expiry|^Short expiry|Expiries differ|^Expiry not read/i, ['short_lbl', 'short_exp']],
  [/long expiry|^Long expiry|long chains|chains show|Expiries differ|^Expiry not read/i, ['long_lbl', 'long_exp']],
  [/^Short call/, ['sb', 'sa']], [/^Long call:/, ['lb', 'la']],
  [/Long call worth more|Debit|not all four prices|identical prices/i, PRICES],
];
function markFields(ck) {
  const st = {};
  for (const x of ck) {
    if (x.st === 'pass') continue;
    const s = `${x.txt} ${x.sub}`, keys = new Set();
    for (const [re, ks] of CHECK_FIELDS) if (re.test(s)) ks.forEach(k => keys.add(k));
    if (/field\(s\) not read/.test(x.txt)) Object.keys(LBL).filter(k => x.sub.includes(LBL[k])).forEach(k => keys.add(k));
    for (const k of keys) if (st[k] !== 'fail') st[k] = x.st;
  }
  document.querySelectorAll('.fld').forEach(el => {
    const k = el.querySelector('input') && el.querySelector('input').dataset.k;
    el.classList.toggle('ckfail', st[k] === 'fail'); el.classList.toggle('ckwarn', st[k] === 'warn');
  });
}
function renderChecks() {
  const c = S.cap; if (!c) return; const t = trade(); const ck = checks();
  if (c.kind === 'exit') {
    const v = valueOf(c.fields), tg = tpF() * debitOf(row());
    if (!isNaN(v) && v >= tg && !isLast()) {
      const prev = prevTD(c.fields.one_date); const log = S.detail.log || [];
      if (prev > t.entry_date && !log.some(l => l.one_date === prev)) ck.push({ st: 'warn', txt: `Day before (${prev}) not checked`, sub: 'TP may have hit earlier. Check that day first.' });
    }
  }
  $('checks').innerHTML = `<div class="hint" style="font-weight:600;color:var(--ink)">Checks (flag, never fix)</div>` +
    ck.map(x => `<div class="ck ${x.st}"><span class="i">${x.st === 'pass' ? '✓' : x.st === 'warn' ? '!' : '✕'}</span><span class="t">${esc(x.txt)}<small>${esc(x.sub)}</small></span></div>`).join('');
  markFields(ck);
  renderTpNow();
  const bl = blocked(ck);
  let a = '';
  if (c.kind === 'entry') {
    const expDiff = c.fields.short_exp !== t.short_exp || c.fields.long_exp !== t.long_exp;
    a = `${expDiff ? `<label class="hint" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="expAck" ${c.expAck ? 'checked' : ''}> Store the expiries ONE shows</label>` : ''}
      <button class="pri" id="accEntry" ${bl ? 'disabled' : ''}>Accept entry <span class="kbd">Enter</span></button><button id="discard">Discard</button>`;
  } else {
    const v = valueOf(c.fields), tg = tpF() * debitOf(row()), ok = !isNaN(v), hit = ok && v >= tg;
    // No exit decision here (the profit goal decides later): log the day and go to the next trading day.
    // Long expiry not on screen: keep the short leg, move the chains in ONE, read the long leg (second read).
    const longMissing = !c.fields.long_exp && c.fields.sb && c.fields.sa;
    if (longMissing) a = c.savedShort
      ? `<span class="hint">Short saved. Move the option chains in ONE so the long expiry ${esc(row() ? row().long_exp : '')} shows (same day and time).</span><button class="go" id="readLong">Read long</button><button id="discard">Discard</button>`
      : `<button class="go" id="saveShort">Save short, then read long</button><button id="discard">Discard</button>`;
    else a = `<button class="go" id="logDay" ${bl || !ok ? 'disabled' : ''}>${c.extra ? 'Log extra snapshot' : 'Log day, next trading day'} <span class="kbd">Enter</span></button><button id="discard">Discard</button>`;
  }
  if (c.longChoice && !c.longChosen) a = `<span class="hint" style="color:var(--bad)">Two chains show the long expiry and both are priced above the short. Which one is the long leg?</span>` +
    c.longChoice.map(p => `<button class="pri" data-chain="${p}">Use chain ${chainNo(p)}</button>`).join('') + ' ' + a;
  else if (bl) a += `<span class="hint" style="color:var(--bad)">Fix the red check or capture again.</span>`;
  $('acts').innerHTML = a;
}
function renderTP() {
  const t = trade(), r = row(), log = (S.detail && S.detail.log) || [];
  $('tpSub').textContent = r ? (r.exit_date ? `exit ${r.exit_date} ${r.exit_reason}` : `${log.length} day(s) checked`) : 'needs entry';
  if (!r) { $('tpBody').innerHTML = `<div class="hint">Capture the entry of ${t.entry_date} first. The search starts from the entry debit.</div>`; return; }
  const d = debitOf(r), tg = tpF() * d, cur = cursor(), se = shortExpOf();
  // Recalculated with the current profit goal and debit basis (days with stored prices use them; older rows keep their value).
  const logNow = [...log].sort((a, b) => (a.one_date + (a.slot || '')).localeCompare(b.one_date + (b.slot || '')) || a.id - b.id).map(l => {
    const has = ['sb', 'sa', 'lb', 'la'].every(k => l[k]), v = has ? valueOf(l) : l.value;
    return { ...l, v, tg, basisNow: has ? S.basis : l.basis, hitNow: v != null && !isNaN(v) && v >= tg };
  });
  const P4 = x => ['sb', 'sa', 'lb', 'la'].map(k => x[k] || '').join('|');
  logNow.forEach((l, i) => { l.same = i > 0 && !!l.sb && P4(l) === P4(logNow[i - 1]); });
  const first = logNow.find(l => l.hitNow && l.result !== 'EXP');
  // The exit follows from the goal alone: first day at or above target = TP, else EXP on the short expiry.
  const tpNote = first ? `<div class="msg ok">With +${S.tpPct}% the exit is TP on ${esc(first.one_date)}.</div>`
    : log.some(l => l.one_date === se) ? `<div class="msg info">With +${S.tpPct}% no day reaches the target: exit EXP on ${esc(se)}.</div>`
    : `<div class="hint">With +${S.tpPct}% no day has reached the target so far.</div>`;
  const expNote = '';
  $('tpBody').innerHTML = `
    <div class="row">
      <span class="hint">Debit basis</span>
      <div class="toggle" role="group" aria-label="Debit basis"><button id="bBA" class="${S.basis === 'ba' ? 'on' : ''}" title="Long ask − short bid.&#10;Stricter. Default.">Bid/ask</button><button id="bMM" class="${S.basis === 'mm' ? 'on' : ''}" title="Sell = halfway between bid and mid.&#10;Buy = halfway between mid and ask.&#10;&#10;Between Bid/ask and Mid.">Mid-Mid</button><button id="bMid" class="${S.basis === 'mid' ? 'on' : ''}" title="Long mid − short mid.">Mid</button></div>
      <span class="hint">Profit goal</span><select id="tpPct" title="Profit goal in % of the entry debit.&#10;5 to 95 %. Saved at once.&#10;&#10;Exits already stored keep&#10;the goal they were found with.">${Array.from({ length: 19 }, (_, i) => 5 + 5 * i).map(p => `<option value="${p}" ${p === S.tpPct ? 'selected' : ''}>+${p}%</option>`).join('')}</select>
      <span class="hint">Debit <b class="mono">${f2(d)}</b> · target <b class="mono">${f2(tg)}</b></span>
    </div>
    ${r.exit_date ? `<div class="hint">Older stored exit: ${esc(r.exit_date)} ${esc(r.exit_reason)} (not used; the exit follows from the profit goal). Clear it with the button below.</div>` : ""}${`
    <div class="row">
      <span class="hint">Next day to check</span><b class="mono">${cur}</b>
      <button class="small" id="dPrev">◂ Day</button><button class="small" id="dNext">Day ▸</button>
      <button class="pri small" id="dayBtn2" ${S.busy || !(S.stream || S.image) ? 'disabled' : ''} title="Set ONE to this day 09:45,&#10;then click. Same as Capture day&#10;in the Capture tile.&#10;&#10;Shortcut: D">${S.busy ? 'Reading…' : 'Capture day'}</button><button class="small" id="xBtn" ${S.busy || !(S.stream || S.image) ? 'disabled' : ''} title="Extra snapshot: set ONE to any day&#10;of this trade and a time from&#10;09:50 to 15:45, then click.&#10;&#10;Adds a row; the 09:45 row stays.&#10;As many per day as you like.&#10;Counts for the profit goal.&#10;&#10;Shortcut: X">Extra snapshot</button>${S.stream || S.image ? '' : '<span class="hint">Share the ONE window first.</span>'}
      ${se <= todayISO() ? `<button class="small" id="dExp" title="Go to the short expiry.&#10;Capture the last slot&#10;for an EXP exit.">Go to short expiry ${esc(se)}</button>` : `<span class="hint">Trade still running: short expiry ${esc(se)} is after today. Check up to today; it stays open until TP or expiry.</span>`}
      <span class="hint">Starts the first trading day after entry.</span>
    </div>`}
    ${true ? `<div class="scroll"><table class="log"><tr><th>ONE date</th><th>Slot</th><th>Short bid</th><th>Short ask</th><th>Long bid</th><th>Long ask</th><th>Value</th><th title="(value − debit) × 100, one calendar">P&amp;L $</th><th>%</th><th title="Value − target at your profit goal">Gap +${S.tpPct}%</th><th>Gap +20%</th><th>Gap +30%</th><th>Result</th><th title="+ = extra snapshot of this day (09:50-15:45)&#10;Trash = delete the row (asks first)"></th></tr>
      ${[...logNow].reverse().map(l => `<tr data-day="${esc(l.one_date)}" data-lid="${l.id}" style="cursor:pointer"${l.same ? ' class="samerow" title="Same bid/ask as the row before in both expiries.&#10;ONE may not have refreshed: capture this day again."' : l.extra ? ` class="xrow" title="Extra snapshot ${esc(l.one_date)} ${esc(l.slot)}"` : l.one_date === se ? ' class="exprow" title="Short expiry day"' : ''}><td>${esc(l.one_date)}</td><td>${esc(l.slot)}${l.extra ? ' <span class="tag xtag" title="Extra snapshot">extra</span>' : ''}</td>${['sb', 'sa', 'lb', 'la'].map(k => `<td>${esc(l[k] || '')}</td>`).join('')}<td class="${l.v == null || isNaN(l.v) ? '' : l.v < d ? 'vloss' : 'vgain'}" title="${l.v == null || isNaN(l.v) ? '' : l.v < d ? 'Below the entry debit: losing' : 'At or above the entry debit'}">${f2(l.v)}</td>${l.v == null || isNaN(l.v) ? '<td></td>' : `<td class="${l.v < d ? 'vloss' : 'vgain'}">${Math.round((l.v - d) * 100)}</td>`}${l.v == null || isNaN(l.v) ? '<td></td>' : `<td class="${l.v < d ? 'vloss' : 'vgain'}">${(l.v / d * 100 - 100).toFixed(1)}%</td>`}${l.v == null || isNaN(l.v) ? '<td></td><td></td><td></td>' : [l.tg, 1.2 * d, 1.3 * d].map(x => (g => `<td class="${g < 0 ? 'vloss' : 'vgain'}">${f2(g)}</td>`)(l.v - x)).join('')}<td><span class="pill ${l.result === 'EXP' ? 'bad' : l.hitNow ? 'hit' : 'no'}">${esc(l.result === 'EXP' ? 'EXP' : l.hitNow ? 'TP hit' : 'not yet')}</span></td><td class="rt">${l.extra ? '' : `<button class="ico plus" data-xday="${esc(l.one_date)}" ${S.busy || !(S.stream || S.image) ? 'disabled' : ''} title="Extra snapshot of ${esc(l.one_date)}:&#10;set ONE to this day and a time&#10;from 09:50 to 15:45, then click.">+</button>`}<button class="ico del" data-del="${l.id}" title="Delete this row (${esc(l.one_date)} ${esc(l.slot)}).&#10;Asks before deleting.&#10;&#10;Also forgets its stored prices,&#10;so the next capture reads ONE again.">${TRASH}</button></td></tr>`).join('')}
      <tr class="openrow" title="Trade opened: entry prices and debit"><td>${esc(r.entry_date)}</td><td>09:45</td>${['entry_short_bid', 'entry_short_ask', 'entry_long_bid', 'entry_long_ask'].map(k => `<td>${esc(r[k] || '')}</td>`).join('')}<td>${f2(d)}</td><td>0</td><td>0.0%</td><td></td><td></td><td></td><td><span class="pill open">Open · debit</span></td><td></td></tr></table></div>`
      : ''}${log.length ? '' : `<div class="hint">No day checked yet. Set ONE to ${cur} 09:45 and press Capture day.</div>`}
    <div class="row"><button class="small danger" id="clrExit" ${r.exit_date || log.length ? '' : 'disabled'}>Clear exit and TP log</button>
      <button class="small danger" id="clrAll">Clear this trade</button><span class="hint">Audit PNGs are kept.</span></div>`;
}
function renderCSV() {
  const lines = S.csv.trim().split('\n'); const n = Math.max(0, lines.length - 1);
  $('csvSub').textContent = `${n} row(s)`;
  $('csvBody').innerHTML = `<div class="row"><span class="hint">File <span class="mono">${esc(S.paths.csv || '')}</span> · full merged row per trade · import the whole file in the tracker</span></div>
    <div class="row"><button class="small" id="copyCsv">Copy CSV</button><button class="small" id="openExports">Open folder</button><button class="small" id="openCaptures">Open captures</button></div>
    ${S.backup ? `<div class="msg ok">Saved. Backup of the previous file: <span class="mono">${esc(S.backup)}</span></div>` : ''}
    <pre class="csv" id="csvPre">${lines.map((l, i) => i > 0 && S.flash && l.startsWith(S.flash + ',') ? `<span class="fl">${esc(l)}</span>` : esc(l)).join('\n')}</pre>`;
}
function renderAll() { renderHeader(); renderList(); renderCapture(); renderConfirm(); renderTP(); renderCSV(); renderCal(); applyGlow(); }
// The row just inserted glows for 2 s (Thomas 2026-11-20).
function markNew(log) {
  const id = Math.max(0, ...((log || []).map(l => l.id || 0)));
  if (!id) return;
  S.glowId = id; clearTimeout(S.glowT); S.glowT = setTimeout(() => { S.glowId = null; }, 2000);
}
function applyGlow() {
  if (!S.glowId) return;
  const tr = document.querySelector(`table.log tr[data-lid="${S.glowId}"]`);
  if (tr && !tr.classList.contains('glow')) tr.classList.add('glow');
}

// ---------- accept ----------
async function post(path, body) {
  try { return await api(path, { body }); } catch (e) { say(e.message, 'bad', 10000); return null; }
}
// Label edited ("15 Mai 26 (52)"): the expiry date follows from it (date, else ONE date + DTE in brackets).
function labelEdited(lk) {
  const c = S.cap, f = c.fields, k = EXP_OF[lk], v = f[lk];
  const r = row(), want = c.kind === 'entry' ? trade()[k] : r && r[k];
  const base = f.one_date || (c.kind === 'entry' ? trade().entry_date : cursor()), d = dteOf(v);
  const date = OCR.parseDate(v, want) || (d != null ? addDays(base, d) : '');
  c.raw[k] = v;
  if (date) { f[k] = date; c.conf[k] = 1; const el = $('f_' + k); if (el) el.value = date; }
}
// Corrections teach the reader: prices -> digit shapes, expiry labels -> label shapes (only clean values, never guesses).
const LEARN_LBL_BELOW = 0.95;  // a label read below this is learned on confirm even when not corrected
function learnFromConfirm() {
  const c = S.cap; if (!c || !c.box) return;
  const samples = [], notes = [];
  for (const k of ['spy', 'sb', 'sa', 'lb', 'la']) {
    const v = c.fields[k];
    // learn corrected values, and confirmed values that matched weakly (e.g. the red / green Close)
    if (c.box[k] && /^\d+\.\d+$/.test(v || '') && (v !== c.raw[k] || (c.conf[k] || 0) < MIN_OK_DIGITS)) samples.push(...OCR.learnSamples(c.frame, c.box[k], 'digits', v).samples.map(x => ({ ...x, profile: 'digits' })));
  }
  for (const lk of ['short_lbl', 'long_lbl']) {
    const v = c.fields[lk] || '';
    // learn only a label that parses to the expiry in use (so a half-typed label never becomes a shape)
    if (!c.box[lk] || !v || OCR.parseDate(v, c.fields[EXP_OF[lk]]) !== c.fields[EXP_OF[lk]]) continue;
    // and only with the month spelled exactly (the parser accepts "Mal" for "Mai"; learning that would teach i as l)
    if (!/(?<![A-Za-zÄÖÜäöü])(Jan|Jän|Feb|Mar|Mär|Mrz|Apr|May|Mai|Jun|Jul|Aug|Sep|Oct|Okt|Nov|Dec|Dez)(?![a-zäöü])/i.test(v)) { if (v !== c.raw[lk]) notes.push(`${LBL[lk]} not learned: type the month as ONE shows it (e.g. Mai).`); continue; }
    if (v === c.raw[lk] && (c.conf[lk] || 0) >= LEARN_LBL_BELOW) continue;
    const r = OCR.learnSamples(c.frame, c.box[lk], 'expiry', v);
    if (r.error) notes.push(`${LBL[lk]} not learned: ${r.error}.`);
    else { samples.push(...r.samples.map(x => ({ ...x, profile: 'expiry' }))); notes.push(`${LBL[lk]} learned (${r.samples.length} shapes).`); }
  }
  if (samples.length) api('/api/training', { body: { samples } }).then(loadTraining).catch(() => {});
  S.learnNote = notes.join(' ');
  if (S.learnNote) say(S.learnNote, notes.some(n => n.includes('not learned')) ? 'bad' : 'ok', 9000);
}
async function acceptEntry() {
  const f = S.cap.fields, t = trade();
  if (OCR.cleanStrike(f.strike) !== S.cap.legStrike) { rereadLegs(f.strike); return; }  // legs must belong to the strike being saved
  learnFromConfirm(); saveQuotes();
  const res = await post('/api/entry', { entry_date: t.entry_date, capture_id: S.cap.captureId, fields: { strike: f.strike, short_exp: f.short_exp, long_exp: f.long_exp, spy: f.spy, sb: f.sb, sa: f.sa, lb: f.lb, la: f.la } });
  if (!res) return;
  // next step is the daily check: switch to exit mode on the first trading day after entry
  S.cap = null; $('t-confirm').open = false; S.backup = res.backup; S.flash = t.entry_date; S.mode = 'exit'; delete S.cursorOverride[t.entry_date]; await refresh();
  say(`Entry ${t.entry_date} saved. Next: ONE to ${cursor()} 09:45, then Capture day (D).${S.learnNote ? ' ' + S.learnNote : ''}`, 'ok', 10000);
}
async function acceptExit(reason) {
  const f = S.cap.fields, t = trade(), v = valueOf(f), tg = tpF() * debitOf(row());
  learnFromConfirm(); saveQuotes();
  const res = await post('/api/exit', { entry_date: t.entry_date, capture_id: S.cap.captureId, reason, basis: S.basis, value: isNaN(v) ? null : v, target: tg, fields: { one_date: f.one_date, one_time: f.one_time, spy: f.spy, sb: f.sb, sa: f.sa, lb: f.lb, la: f.la } });
  if (!res) return;
  delete S.cursorOverride[t.entry_date];
  S.cap = null; $('t-confirm').open = false; S.backup = res.backup; S.flash = t.entry_date; await refresh(); say(`Exit ${f.one_date} (${reason}) saved.${S.learnNote ? ' ' + S.learnNote : ''}`, 'ok', 9000); jump('t-csv', false);
}
// Capture day: one click per trading day at 09:45. Reads bid/ask of both expiries at the trade's strike and logs them
// when everything is clean; stops at Check & confirm for a TP hit, the short expiry day, or any check to look at.
async function captureDay() {
  const t = trade();
  if (!row()) return say('Capture the entry first. The daily check needs the entry debit.', 'bad');
  S.mode = 'exit'; S.cap = null;
  let n = 0; await keepPlace("t-tp", async () => { n = await fillFromStore(); });
  if (n) { await loadState(); renderAll(); return; }
  S.autoDay = true; await keepPlace("t-tp", doCapture); S.autoDay = false;  // also when doCapture returned early
}
// Extra snapshot: one more reading of a trade day at any ONE time 09:50-15:45 (Thomas 2026-11-20).
async function extraSnapshot() {
  if (!row()) return say('Capture the entry first. The extra snapshot needs the entry debit.', 'bad');
  S.mode = 'exit'; S.cap = null; S.extraNext = true; S.autoDay = true;
  try { await keepPlace('t-tp', doCapture); } finally { S.autoDay = false; S.extraNext = false; S.extraDay = null; }
}
const TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
// Modal confirm (Promise<boolean>). danger = red, prominent; Cancel has the focus, Esc cancels.
function askModal({ title, html, okText = 'OK', danger = false }) {
  return new Promise(res => {
    const d = document.createElement('dialog'); d.className = 'ask' + (danger ? ' danger' : '');
    d.innerHTML = `<div class="hd">${esc(title)}</div><div class="bd">${html}</div><div class="ft"><button data-a="no">Cancel</button><button data-a="ok" class="${danger ? 'dng' : 'pri'}">${esc(okText)}</button></div>`;
    document.body.appendChild(d);
    const done = v => { d.close(); d.remove(); res(v); };
    d.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b) { e.stopPropagation(); done(b.dataset.a === 'ok'); } });
    d.addEventListener('cancel', e => { e.preventDefault(); done(false); });
    d.showModal(); d.querySelector('[data-a="no"]').focus();
  });
}
async function deleteLogRow(btn) {
  // Deletes only after the user confirms (Thomas 2026-11-20). If other trades use the same stored prices,
  // a red warning modal lists them first and asks again.
  const t = trade(), l = ((S.detail && S.detail.log) || []).find(x => x.id === Number(btn.dataset.del));
  if (!l) return;
  btn.classList.add('armed');
  try {
    const imp = await api(`/api/log-delete-impact?d=${encodeURIComponent(t.entry_date)}&id=${l.id}`);
    const rowTxt = `<p><b class="mono">${esc(l.one_date)} ${esc(l.slot || '')}</b> ${l.extra ? '(extra snapshot)' : '(daily row)'} of trade <b class="mono">${esc(t.entry_date)}</b><br>
      <span class="mono">Short ${esc(l.sb || '?')} / ${esc(l.sa || '?')} · Long ${esc(l.lb || '?')} / ${esc(l.la || '?')}</span></p>`;
    if (!await askModal({ title: 'Delete this row?', okText: 'Delete row',
      html: `${rowTxt}<p>Its stored prices at this strike are forgotten too, so the next capture reads ONE again.</p>` })) return;
    if (imp.others && imp.others.length) {
      const li = imp.others.map(o => `<li>Trade <b class="mono">${esc(o.entry_date)}</b> (expiry ${o.shared.map(esc).join(' and ')}): ${o.logged
        ? `its row for ${esc(l.one_date)} stays, but it can no longer be refilled from the store`
        : `<b>not logged yet</b> for ${esc(l.one_date)}: Capture day must read that day from ONE again`}</li>`).join('');
      if (!await askModal({ danger: true, title: `Warning: ${imp.others.length} other trade${imp.others.length > 1 ? 's use' : ' uses'} these prices`, okText: 'Delete anyway',
        html: `${rowTxt}<p>The stored prices for <b class="mono">${esc(l.one_date)} ${esc(l.slot || '09:45')}</b>, strike <b class="mono">${esc(row().strike)}</b> are shared with:</p><ul>${li}</ul><p>Deleting removes them for these trades too. Their logged rows are not touched.</p>` })) return;
    }
  } finally { btn.classList.remove('armed'); }
  const res = await post('/api/log-delete', { entry_date: t.entry_date, id: Number(btn.dataset.del) });
  if (!res) return;
  const d = res.deleted;
  if (!d.extra) S.cursorOverride[t.entry_date] = d.one_date;  // a deleted daily row is the next day to check
  await keepPlace('t-tp', async () => { await loadState(); await loadTrade(); renderAll(); });
  say(`Row ${d.one_date} ${d.slot || ''} deleted.${d.extra ? '' : ' Capture day now starts there.'}`, 'ok', 6000);
}
function autoDayStep() {
  const c = S.cap, f = c.fields, ck = checks(), v = valueOf(f), tg = tpF() * debitOf(row());
  const prices = ['sb', 'sa', 'lb', 'la'].every(k => Number(f[k]) > 0);
  const lg = (S.detail && S.detail.log) || [], prev = lg.filter(l => l.one_date < f.one_date).pop();
  const same = prev && ['sb', 'sa', 'lb', 'la'].every(k => String(prev[k] || '') === String(f[k] || ''));
  // identical prices to the day before (stream too slow): logged anyway, the row turns orange; click it to capture again
  const why = c.longChoice && !c.longChosen ? 'two long chains fit, choose one' : !prices ? 'not all four prices read' : ck.some(x => x.st === 'fail') ? 'a red check' : ck.some(x => x.st === 'warn') ? 'a check to look at'
    : '';  // no TP / expiry decision here: the profit goal is chosen later, the table shows the exit for any goal
  if (why && !c.fields.long_exp && c.fields.sb && S.pend && S.pend.has && S.pend.has.short_exp) { c.savedShort = true; saveFirstGrid(c); }
  if (why) { c.quiet = false; renderConfirm(); focusConfirm(); return say(`${f.one_date || 'Day'}: ${why}. Please confirm below.`, why.startsWith('TP hit') ? 'ok' : 'info', 9000); }
  return logDay();
}
// Re-render without moving the page: the given tile stays at the same spot on screen.
async function keepPlace(id, fn) {
  const el = $(id), y0 = el ? el.getBoundingClientRect().top : 0;
  await fn();
  if (el) { const dy = el.getBoundingClientRect().top - y0; if (dy) window.scrollBy(0, dy); }
}
async function logDay() {
  const f = S.cap.fields, t = trade(), v = valueOf(f), tg = tpF() * debitOf(row()), ex = !!S.cap.extra;
  learnFromConfirm(); saveQuotes();
  const res = await post('/api/log-day', { entry_date: t.entry_date, capture_id: S.cap.captureId || null, one_date: f.one_date, slot: f.one_time, basis: S.basis, value: v, target: tg, spy: f.spy, extra: ex, prices: { sb: f.sb, sa: f.sa, lb: f.lb, la: f.la } });
  if (!res) { if (S.cap) { S.cap.quiet = false; renderConfirm(); focusConfirm(); } return; }  // not saved: show it
  markNew(res.log);
  if (ex) say(`Extra snapshot ${f.one_date} ${f.one_time} logged. The 09:45 row stays.`, 'ok', 6000);
  else delete S.cursorOverride[t.entry_date];
  S.cap = null; $('t-confirm').open = false; await keepPlace('t-tp', async () => { await loadState(); await loadTrade(); renderAll(); });  // state too: the list dot turns full on the expiry day
}
// two-click confirm for destructive buttons
function armed(btn) {
  if (btn.classList.contains('armed')) return true;
  btn.classList.add('armed'); const old = btn.textContent; btn.textContent = 'Click again to confirm';
  setTimeout(() => { btn.classList.remove('armed'); btn.textContent = old; }, 3000);
  return false;
}
async function clear(part, btn) {
  if (!armed(btn)) return;
  const t = trade(); const res = await post('/api/clear', { entry_date: t.entry_date, part });
  if (!res) return; delete S.cursorOverride[t.entry_date];
  S.cap = null; S.backup = res.backup; S.flash = null; await refresh(); say(part === 'all' ? `Trade ${t.entry_date} cleared.` : `Exit of ${t.entry_date} cleared.`, 'ok');
}

// ---------- calibration ----------
// Two zone sets (Thomas 2026-11-21): Calls (capture, Calendar, Bull Call) and Puts (Wheel page). The put screen can have
// the header and strike rows at other heights, so it is calibrated and stored on its own. The switch picks the set edited here.
// Puts set: same boxes as calls, labelled as put chains. Required: the 7 the ATM read uses; chains 2-5 optional (Thomas
// 2026-11-21: every visible put chain is stored, to test longer expiries).
const PUT_KEYS = ['date_time', 'ticker', 'spy', 'strike', 'short_exp', 'short_bid', 'short_ask'];
const isPutSet = () => S.cal.set === 'put' || S.cal.set === 'leaps';
const calZones = () => (S.cal.set === 'ctl' ? CTL_ZONES : isPutSet() ? ZONES.map(z => [z[0], z[1].replace(/^Chain/, 'Put chain'), z[2]]) : ZONES);
const calLabel = k => (calZones().find(z => z[0] === k) || ZONES.find(z => z[0] === k))[1];
const calZ = () => (S.cal.set === 'ctl' ? S.ctlCfg && S.ctlCfg.boxes : S.cal.set === 'put' ? S.zonesPut : S.cal.set === 'leaps' ? S.zonesLeaps : S.zones);
const calF = () => (S.cal.set === 'ctl' ? S.ctlCfg && S.ctlCfg.frame : S.cal.set === 'put' ? S.framePut : S.cal.set === 'leaps' ? S.frameLeaps : S.frame);
const calSavedAt = () => (S.cal.set === 'ctl' ? S.ctlCfg && S.ctlCfg.saved : S.cal.set === 'put' ? S.zonesPutSaved : S.cal.set === 'leaps' ? S.zonesLeapsSaved : S.zonesSaved);
const calReq = () => (S.cal.set === 'ctl' ? CTL_REQ : S.cal.set === 'put' ? PUT_KEYS : S.cal.set === 'leaps' ? [...PUT_KEYS, 'short_delta'] : REQUIRED);
const calName = () => ({ ctl: 'Controls', put: 'Puts', leaps: 'RUT puts', call: 'Calls' })[S.cal.set];
async function loadCtl() { try { S.ctlCfg = await api('/api/ctl'); } catch (e) { S.ctlCfg = { boxes: {}, frame: null }; } }
async function calSetTo(v) {
  if (v === S.cal.set) return; if (v === 'ctl' && !S.ctlCfg) await loadCtl(); S.cal.set = v; S.cal.test = null;
  try { localStorage.setItem('spycal.calset', v); } catch {}
  if (S.cal.frame) { calLoadBoxes(S.cal.frame); calSave(true); } renderCal();
}
function renderCal() {
  const C = S.cal, put = isPutSet(), z = calZ(), fr = calF();
  document.querySelectorAll('#calSet [data-set]').forEach(b => b.classList.toggle('on', b.dataset.set === C.set));
  $('calSetHint').textContent = C.set === 'ctl' ? 'Controls: used by the Auto test tab, which steers ONE mostly by its keyboard shortcuts. Required: the date field, the chain title ("Option Chain: SPY"; one click there makes the chain active for Ctrl+←/→ and Page Up/Down; the app clicks the box centre, never inside the price grid) and 3 areas: the status bar with the EST time, the Bid/Ask/Delta header row (not the expiry dates above it) and the price grid. The button boxes (5m−, Day+, …) are optional, a fallback only. After moving an area box, press Learn clean screen on the Auto test tab again.' : C.set === 'leaps' ? 'LEAPS puts: used only by the LEAPS put run (Auto capture tab). Strike, bid, ask and delta per chain. Grab columns places them on the columns of ONE, Check columns proves it; a run starts only after a passed check.' : put ? 'Puts: used by the Wheel page (daily puts). Strike, bid, ask; put chain 1 required, 2-5 optional.' : 'Calls: used by the capture, Calendar, Bull Call pages and the monthly + weekly runs. Strike, bid, ask.';
  $('calSub').textContent = calName() + ' · ' + (z && fr && calReq().every(k => z[k]) ? `saved at ${fr.w}×${fr.h} px` : 'not calibrated');
  $('zlist').innerHTML = calZones().map(([k, l]) => `<button class="${C.active === k ? 'on' : ''} ${k === 'strike' ? 'zk' : k.startsWith('short') ? 'zs' : k.startsWith('long') ? 'zl' : /^c\d_/.test(k) ? 'zc' : ''}" data-z="${k}" ${calReq().includes(k) ? '' : 'title="Optional"'}><span class="st ${C.boxes[k] ? 'set' : ''}"></span>${esc(l)}</button>`).join('');
  $('calWrap').hidden = !C.frame;
  $('calInfo').textContent = C.frame ? `Frame ${C.frame.width}×${C.frame.height} px · selected: ${calLabel(C.active)} · drag inside = move, corner/edge = resize` : 'Press Grab frame: it asks for the ONE window if none is shared yet.';
  const sv = $('calSaved'), at = calSavedAt(); sv.className = 'savest ' + (C.saveErr ? 'bad' : at ? 'ok' : '');
  sv.textContent = C.saveErr ? 'NOT saved: ' + C.saveErr : at ? `${calName()} saved automatically · ` + new Date(at).toLocaleTimeString('de-DE') : 'Not saved yet';
  $('calTest').disabled = !C.frame || !Object.keys(C.boxes).length || C.set === 'ctl';
  $('calCols').disabled = $('calCheck').disabled = !C.frame || C.set === 'ctl';
  const ok = (S.zonesOk || {})[C.set], fresh = ok && C.set !== 'ctl' && ok.sig === COLS.sig(C.boxes, C.set);
  $('calOk').className = 'savest ' + (C.set === 'ctl' ? '' : fresh ? 'ok' : 'bad'); $('calOk').textContent = C.set === 'ctl' ? '' : fresh ? `Columns checked ✓ ${new Date(ok.at).toLocaleString('de-DE')}` : 'Columns not checked: runs blocked';
  drawCal();
  $('calTestOut').innerHTML = renderTestRead();
}
function drawCal() {
  const C = S.cal, cv = $('calCanvas'); if (!C.frame) return;
  if (cv.width !== C.frame.width) { cv.width = C.frame.width; cv.height = C.frame.height; }
  const x = cv.getContext('2d'); x.drawImage(C.frame, 0, 0);
  // Sizes in screen pixels, so lines stay thin at every zoom. SHORT = red, LONG = green, strike = blue, others amber.
  const px = cv.width / (cv.getBoundingClientRect().width || cv.width), lw = 1 * px;
  const colour = k => (k === 'strike' ? '#2563eb' : k.startsWith('short') ? '#dc2626' : k.startsWith('long') ? '#16a34a' : k.startsWith('c3') ? '#9333ea' : k.startsWith('c4') ? '#0891b2' : k.startsWith('c5') ? '#64748b' : '#d97706');
  const box = (z, label, on, k) => {
    const c = colour(k);
    x.lineWidth = on ? lw * 1.5 : lw; x.setLineDash(on ? [] : [5 * px, 3 * px]); x.strokeStyle = c; x.strokeRect(z.x, z.y, z.w, z.h);
    x.setLineDash([]); x.font = `${Math.round(11 * px)}px system-ui`; const tw = x.measureText(label).width;
    x.globalAlpha = on ? 1 : 0.8; x.fillStyle = c; x.fillRect(z.x, z.y - 15 * px, tw + 8 * px, 15 * px); x.globalAlpha = 1;
    x.fillStyle = '#fff'; x.fillText(label, z.x + 4 * px, z.y - 4 * px);
    if (on) { const hs = 6 * px; x.fillStyle = c; for (const [hx, hy] of [[z.x, z.y], [z.x + z.w, z.y], [z.x, z.y + z.h], [z.x + z.w, z.y + z.h]]) x.fillRect(hx - hs / 2, hy - hs / 2, hs, hs); }
  };
  for (const [k, l] of calZones()) if (C.boxes[k]) box(C.boxes[k], l, k === C.active, k);
  if (C.drag && C.drag.cur) box(C.drag.cur, calLabel(C.active), true, C.active);
}
function calPoint(e) { const cv = $('calCanvas'), r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * cv.width, y: (e.clientY - r.top) / r.height * cv.height }; }
// Starting layout when nothing is saved: all 19 boxes on the frame, to be moved and resized.
// Fractions of the frame: [x, y, w, h].
const DEFAULT_BOXES = {
  date_time: [.02, .03, .20, .05], ticker: [.24, .03, .08, .05], spy: [.34, .03, .12, .05],
  strike: [.02, .20, .08, .70],
  short_exp: [.12, .12, .25, .05], short_bid: [.12, .20, .08, .70], short_ask: [.22, .20, .08, .70],
  long_exp: [.45, .12, .25, .05], long_bid: [.45, .20, .08, .70], long_ask: [.55, .20, .08, .70],
  c3_exp: [.62, .12, .12, .05], c3_bid: [.62, .20, .05, .70], c3_ask: [.68, .20, .05, .70],
  c4_exp: [.75, .12, .10, .05], c4_bid: [.75, .20, .04, .70], c4_ask: [.80, .20, .04, .70],
  c5_exp: [.87, .12, .10, .05], c5_bid: [.87, .20, .04, .70], c5_ask: [.92, .20, .04, .70],
};
// Linked boxes (as in CODEX_ETFS_OPTIONS): bid/ask columns take top + height from the one strike column,
// all four bid/ask columns share one width, and both expiry labels share top, height and width. `changed` = the box just edited (its width wins).
const PRICE_COLS = CHAINS.flatMap(p => [p + '_bid', p + '_ask']);
// delta boxes (Thomas 2026-11-28): top + height from the strike column like bid/ask, but their own width (never shared with bid/ask)
const DELTA_COLS = CHAINS.map(p => p + '_delta');
const EXP_LABELS = CHAINS.map(p => p + '_exp');
function linkBoxes(boxes, changed, W) {
  if (S.cal.set === 'ctl') return boxes;  // control boxes are independent
  const src = PRICE_COLS.includes(changed) ? boxes[changed] : null;   // v0.27.0: width shared only when a column is resized by hand
  const w = src && src.w;
  for (const k of PRICE_COLS) {
    const b = boxes[k], st = boxes.strike; if (!b) continue;
    if (w) { b.w = w; if (W && b.x + b.w > W) b.x = Math.max(0, W - b.w); }
    if (st) { b.y = st.y; b.h = st.h; }
  }
  for (const k of DELTA_COLS) { const b = boxes[k], st = boxes.strike; if (b && st) { b.y = st.y; b.h = st.h; } }
  // All expiry labels share top, bottom and width; the one just edited wins (default: chain 1).
  const from = EXP_LABELS.includes(changed) ? changed : 'short_exp', f = boxes[from];
  if (f) for (const k of EXP_LABELS) { const t = boxes[k]; if (!t || k === from) continue; t.y = f.y; t.h = f.h; t.w = f.w; if (W && t.x + t.w > W) t.x = Math.max(0, W - t.w); }
  return boxes;
}
function defaultBoxes(fr) {
  const out = {};
  for (const [k, [x, y, w, h]] of Object.entries(DEFAULT_BOXES))
    out[k] = { x: Math.round(x * fr.width), y: Math.round(y * fr.height), w: Math.round(w * fr.width), h: Math.round(h * fr.height) };
  return out;
}
async function calGrab() {
  if (S.cal.set === 'ctl' && !S.ctlCfg) await loadCtl();
  const info = m => { $('calInfo').textContent = m; say(m, 'bad', 9000); };
  if (!S.stream && !S.image) { await shareWindow(); if (!S.stream) return info('Nothing shared: press Grab frame again and pick the ONE window, or use Load screenshot.'); }
  const fr = await grabFrame();
  if (!fr) return info('The shared window shows no picture yet. Wait a second and press Grab frame again.');
  S.cal.frame = fr; S.cal.test = null;
  calLoadBoxes(fr);
  renderCal(); calSave(true);
}
// Boxes of the selected set for this frame. Puts without own zones yet start from the call zones (same window size).
function calLoadBoxes(fr) {
  if (S.cal.set === 'ctl') {
    const Z0 = calZ(), F0 = calF(), keep = !!(Z0 && F0 && F0.w === fr.width && F0.h === fr.height && Object.keys(Z0).length), boxes = {};
    for (const [k] of CTL_ZONES) {
      if (keep && Z0[k]) { boxes[k] = { ...Z0[k] }; continue; }
      const [cx, cy, w, h] = DEFAULT_CTL[k]; boxes[k] = { x: Math.round((cx - w / 2) * fr.width), y: Math.round((cy - h / 2) * fr.height), w: Math.max(6, Math.round(w * fr.width)), h: Math.max(6, Math.round(h * fr.height)) };
    }
    S.cal.boxes = boxes; S.cal.active = 'date_field';
    say(keep ? 'Saved control boxes loaded. Drag a box to move it, corner or edge to resize.' : 'Control boxes placed as a starting guess: drag each onto its ONE button (use 2× / 4× zoom), then the 3 areas.', 'info', 12000);
    return;
  }
  const Z0 = calZ(), F0 = calF(), put = isPutSet();
  const fit = (z, f) => z && f && f.w === fr.width && f.h === fr.height;
  const src0 = S.cal.set === 'leaps' && fit(S.zonesPut, S.framePut) ? S.zonesPut : S.zones, srcF = src0 === S.zonesPut ? S.framePut : S.frame;
  const keep = fit(Z0, F0), fromCalls = !keep && put && fit(src0, srcF);
  const def = defaultBoxes(fr), saved = keep ? JSON.parse(JSON.stringify(Z0)) : fromCalls ? JSON.parse(JSON.stringify(src0)) : {};
  if (!saved.strike && saved.short_strike) saved.strike = saved.short_strike;  // older layout had two strike columns
  const boxes = {}; for (const [k] of ZONES) boxes[k] = saved[k] || def[k];
  if (saved.short_bid && saved.long_bid) {  // place missing chains 3-5 one chain-step to the right of the previous chain
    const step = saved.long_bid.x - saved.short_bid.x;
    CHAINS.slice(2).forEach((p, i) => { const prev = CHAINS[i + 1]; for (const s of ['_exp', '_bid', '_ask']) if (!saved[p + s] && boxes[prev + s]) boxes[p + s] = { ...boxes[prev + s], x: Math.min(fr.width - boxes[prev + s].w, boxes[prev + s].x + step) }; });
  }
  const added = keep ? ZONES.filter(([k]) => !saved[k]).map(([, l]) => l) : [];
  S.cal.boxes = linkBoxes(boxes, null, fr.width);
  S.cal.active = 'date_time';
  say(keep ? `Saved ${put ? 'put' : 'call'} zones loaded${added.length ? `; new box placed for ${added.join(', ')}` : ''}. Drag a box to move it, drag a corner or edge to resize it.`
    : fromCalls ? 'Put zones: started from the call zones. Move the header and strike boxes to where the put screen shows them; saved as put zones only.'
    : `${Z0 ? 'The frame size differs from the saved calibration. ' : ''}All boxes are placed as a starting guess. Drag each onto its spot in ONE (inside = move, corner or edge = resize), then Test read and Save zones.`, 'info', 12000);
}
// Test read: every zone (and the first lines of each column) with its crop, what was read, and a field to correct it.
// Apply & Learn turns each correction into glyph templates (as in CODEX_ETFS_OPTIONS) and reads again.
const TEST_LINES = 4;
function meaning(it, v) {
  v = String(v || '').trim(); if (!v) return '—';
  if (it.kind === 'header') { const up = v.toUpperCase().replace(/[^A-Z0-9]/g, ''); const w = Object.keys(HEADER_WORDS).find(x => HEADER_WORDS[x].test(up)); return w === it.want ? `✓ ${it.want}` : `✕ want ${it.want}`; }
  if (it.zone === 'ticker') return /^RUTW?$/.test(cleanTicker(v)) ? '✓ RUT' : `✕ ${cleanTicker(v) || '?'}`;
  if (it.zone === 'date_time') return `${OCR.parseDate(OCR.beforeEST(v)) || OCR.parseDate(v) || '? date'} ${OCR.parseTime(v) || '? time'}`;
  if (/_exp$/.test(it.zone)) { if (isWeekly(v)) return '✕ WEEKLY'; const d = dteOf(v); return `${OCR.parseDate(v) || '? date'} · ${d == null ? '? DTE' : d + ' DTE'}`; }
  if (it.zone === 'strike') return OCR.cleanStrike(v) || '✕ not a strike';
  if (it.kind === 'ohlc') {
    const p = v.split(/\s+/), n = p.map(Number);
    if (p.length !== 4 || n.some(isNaN)) return `✕ need 4 prices (O H L C), got ${p.length}`;
    if (n[1] < Math.max(n[0], n[2], n[3]) || n[2] > Math.min(n[0], n[1], n[3])) return '✕ High/Low do not fit';
    return `✓ close ${p[3]}`;
  }
  if (/_delta$/.test(it.zone)) return /^-?\d{1,3}(\.\d{1,4})?$/.test(v) ? `✓ delta ${v}` : '✕ not a delta';
  return OCR.cleanPrice(v) || '✕ not a price';
}
async function calTest() {
  const C = S.cal, fr = C.frame, items = [], issues = [];
  $('calTest').disabled = true; $('calTestOut').innerHTML = '<span class="busy">Reading every zone…</span>';
  try {
    for (const [k, l, type] of calZones()) {
      const z = C.boxes[k]; if (!z) continue;
      if (type === 'text') { const pf = PROFILE_OF[k] || 'header', r = await readText(fr, z, issues, pf); items.push({ zone: k, label: l, kind: 'text', profile: pf, box: z, read: r.text || '', score: r.score, src: r.src === 'learned' ? `learned · ${r.variant}` : r.src }); }
      else if (type === 'ohlc') { const r = OCR.readOHLC(fr, z); items.push({ zone: k, label: `${l} (value row)`, kind: 'ohlc', profile: 'digits', box: r.rowBox || z, read: r.text || '', score: r.score, src: 'digits' }); }
    }
    if (C.boxes.strike) {
      const hb = headerBox(fr, C.boxes);
      for (const h of await readHeaders(fr, issues, C.boxes)) items.push({ zone: h.k, label: `${h.label} header`, kind: 'header', want: h.want, profile: 'header', box: h.box, read: h.text || '', score: h.score, src: h.src });
      for (const [k, l, type] of calZones()) {
        if (type !== 'column' || !C.boxes[k]) continue;
        const z = C.boxes[k];
        const pf = /_delta$/.test(k) ? 'delta' : 'digits';   // v0.26.1: delta columns carry a minus sign
        OCR.readColumn(fr, z, pf).filter(r => r.y0 >= hb.y + hb.h - 1).slice(0, TEST_LINES).forEach((r, i) =>
          items.push({ zone: k, label: `${l} · line ${i + 1}`, kind: 'line', profile: pf, box: { x: z.x, y: Math.floor(r.y0) - 2, w: z.w, h: Math.ceil(r.y1 - r.y0) + 4 }, read: r.text, score: r.score, src: 'digits' }));
      }
    }
    for (const it of items) it.crop = OCR.cropURL(fr, it.box, 1);
    C.test = { items, issues };
  } catch (e) {
    C.test = { items, issues: [...issues, 'Test read stopped: ' + e.message] };
  }
  renderCal();
}
function renderTestRead() {
  const T = S.cal.test; if (!T) return '';
  const n = OCR.learnedCount('digits'), m = OCR.learnedCount() - n;
  return `<div class="row" style="margin:10px 0 6px">
      <button class="pri" id="calLearn" title="Confirms every row:title="Every row where you changed&#10;the value is learned:&#10;its character shapes become&#10;templates for the next read."#10;unchanged = read correctly,title="Every row where you changed&#10;the value is learned:&#10;its character shapes become&#10;templates for the next read."#10;changed = your correction.title="Every row where you changed&#10;the value is learned:&#10;its character shapes become&#10;templates for the next read."#10;title="Every row where you changed&#10;the value is learned:&#10;its character shapes become&#10;templates for the next read."#10;All shapes are learned,title="Every row where you changed&#10;the value is learned:&#10;its character shapes become&#10;templates for the next read."#10;then the table closes.">Apply &amp; Learn</button>
      <button id="calUnlearn" title="Forget every learned shape.&#10;&#10;Asks before deleting.">Reset learned</button>
      <span class="hint">Correct any wrong value exactly as ONE shows it, then Apply &amp; Learn. Learned so far: ${n} digit shapes, ${m} letter shapes.</span></div>
    <div class="scroll"><table class="log left testtab"><tr><th>Zone</th><th>Crop</th><th>Read</th><th>Correct value</th><th>Means</th><th>Score</th><th>By</th></tr>
    ${T.items.map((it, i) => `<tr><td>${esc(it.label)}</td><td class="cr"><img src="${it.crop}" alt=""></td><td class="mono">${esc(it.read) || '<span class="na">nothing</span>'}</td>
      <td><input class="mono" data-ti="${i}" value="${esc(it.read)}" spellcheck="false" autocomplete="off"></td>
      <td class="mono" id="tm${i}">${esc(meaning(it, it.read))}</td><td>${it.score == null ? '' : Math.round(it.score * 100) + '%'}</td><td class="na">${esc(it.src || '')}</td></tr>`).join('')}
    </table></div>
    ${T.issues.map(m => `<div class="msg warn" style="margin-top:6px">${esc(m)}</div>`).join('')}`;
}
// Apply & Learn (as in CODEX_ETFS_OPTIONS): every row counts as confirmed. Unchanged rows = read correctly,
// changed rows = your correction. All of them are learned, then the table closes.
async function calLearn() {
  const C = S.cal, T = C.test; if (!T || !C.frame) return;
  const samples = [], failed = []; let changed = 0, rows = 0;
  document.querySelectorAll('#calTestOut [data-ti]').forEach(inp => {
    const it = T.items[+inp.dataset.ti], v = inp.value.trim();
    if (!v) return;
    rows++; if (v !== String(it.read || '').trim()) changed++;
    const r = OCR.learnSamples(C.frame, it.box, it.profile, v);
    if (r.samples.length) samples.push(...r.samples.map(x => ({ ...x, profile: it.profile }))); else failed.push(`${it.label}: ${r.error}`);
  });
  if (samples.length) {
    try { await api('/api/training', { body: { samples } }); await loadTraining(); }
    catch (e) { return say('Not learned: ' + e.message, 'bad', 0); }
  }
  C.test = null; renderCal();
  const done = changed ? `${rows} rows confirmed, ${changed} corrected · ${samples.length} shapes learned.` : `All ${rows} rows confirmed correct · ${samples.length} shapes learned.`;
  if (failed.length) say(`${done} Skipped (could not split into characters): ${failed.join('; ')}. Run Test read again to see those rows.`, 'bad', 0);
  else say(done, 'ok', 6000);
}
async function calUnlearn(btn) {
  if (!armed(btn)) return;
  await api('/api/training-reset', { body: {} }); await loadTraining(); say('All learned shapes forgotten.', 'ok'); if (S.cal.test) await calTest();
}
async function calSave(quiet) {
  const C = S.cal; if (!C.frame) return;
  if (C.set === 'ctl') {
    try { await api('/api/ctl', { method: 'PUT', body: { boxes: C.boxes, frame: { w: C.frame.width, h: C.frame.height } } }); await loadCtl(); C.saveErr = null; }
    catch (e) { C.saveErr = e.message; say('Control boxes NOT saved: ' + e.message, 'bad', 0); }
    renderCal(); if (!quiet && !C.saveErr) say('Control boxes saved.', 'ok', 2500); return;
  }
  let res = null;
  try { res = await api('/api/zones', { method: 'PUT', body: { set: C.set, zones: C.boxes, frame: { w: C.frame.width, h: C.frame.height } } }); }
  catch (e) { C.saveErr = e.message; renderCal(); say('Zones NOT saved: ' + e.message, 'bad', 0); return; }
  C.saveErr = null;
  if (!res) return; await loadState(); renderHeader(); renderCapture(); renderCal();
  if (!quiet) say('Zones saved.', 'ok', 2500);
}
// Every move/resize is saved right away, so a reload never loses the layout.
let autoSaveTimer = null;
function autoSave() { clearTimeout(autoSaveTimer); autoSaveTimer = setTimeout(() => calSave(true), 400); }
// Mouse on the frame: inside a box = move it, on a corner or edge = resize it, on empty space = draw the selected zone new.
function calHit(p) {
  const C = S.cal, cv = $('calCanvas'), tol = 8 * cv.width / cv.getBoundingClientRect().width;
  const order = [C.active, ...calZones().map(([k]) => k).filter(k => k !== C.active)];
  for (const k of order) {
    const z = C.boxes[k]; if (!z) continue;
    if (p.x < z.x - tol || p.x > z.x + z.w + tol || p.y < z.y - tol || p.y > z.y + z.h + tol) continue;
    const l = Math.abs(p.x - z.x) <= tol, r = Math.abs(p.x - (z.x + z.w)) <= tol, t = Math.abs(p.y - z.y) <= tol, b = Math.abs(p.y - (z.y + z.h)) <= tol;
    const edge = (PRICE_COLS.includes(k) || DELTA_COLS.includes(k) ? '' : t ? 'n' : b ? 's' : '') + (l ? 'w' : r ? 'e' : '');
    return { k, mode: edge || 'move' };
  }
  return null;
}
const CURSOR = { move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
$('calCanvas').addEventListener('pointerdown', e => {
  const C = S.cal; if (!C.frame) return; e.preventDefault(); $('calCanvas').setPointerCapture(e.pointerId);
  const p = calPoint(e), hit = calHit(p);
  if (hit) { C.active = hit.k; C.drag = { mode: hit.mode, start: p, orig: { ...C.boxes[hit.k] } }; renderCal(); }
  else C.drag = { mode: 'draw', start: p, cur: null };
});
$('calCanvas').addEventListener('pointermove', e => {
  const C = S.cal, cv = $('calCanvas'), d = C.drag, p = calPoint(e);
  if (!d) { const h = C.frame && calHit(p); cv.style.cursor = h ? CURSOR[h.mode] : 'crosshair'; return; }
  const W = C.frame.width, H = C.frame.height, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  if (d.mode === 'draw') {
    d.cur = { x: Math.round(Math.min(d.start.x, p.x)), y: Math.round(Math.min(d.start.y, p.y)), w: Math.round(Math.abs(p.x - d.start.x)), h: Math.round(Math.abs(p.y - d.start.y)) };
  } else {
    const o = d.orig, dx = p.x - d.start.x, dy = p.y - d.start.y;
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
    if (d.mode === 'move') { const mx = clamp(dx, -o.x, W - x1), my = clamp(dy, -o.y, H - y1); x0 += mx; x1 += mx; y0 += my; y1 += my; }
    else {
      if (d.mode.includes('w')) x0 = clamp(o.x + dx, 0, x1 - 4);
      if (d.mode.includes('e')) x1 = clamp(x1 + dx, x0 + 4, W);
      if (d.mode.includes('n')) y0 = clamp(o.y + dy, 0, y1 - 4);
      if (d.mode.includes('s')) y1 = clamp(y1 + dy, y0 + 4, H);
    }
    C.boxes[C.active] = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
    linkBoxes(C.boxes, C.active, W);
  }
  drawCal();
});
$('calCanvas').addEventListener('pointerup', () => {
  const C = S.cal, d = C.drag; C.drag = null; if (!d) return;
  C.test = null;
  if (d.mode === 'draw') {
    if (!d.cur || d.cur.w < 4 || d.cur.h < 4) { drawCal(); return; }
    C.boxes[C.active] = d.cur; linkBoxes(C.boxes, C.active, C.frame.width);
    const next = calZones().find(([k]) => !C.boxes[k]); if (next) C.active = next[0];
  }
  renderCal(); autoSave();
});

// ---------- colour theme (per browser) ----------
function setSkin(v) { if (v) document.documentElement.dataset.skin = v; else delete document.documentElement.dataset.skin; try { localStorage.setItem('spycal.skin', v); } catch {} }
try { let v = localStorage.getItem('spycal.skin') || ''; setSkin(v); $('skin').value = v; } catch {}
$('skin').addEventListener('change', e => setSkin(e.target.value));

// ---------- tiles ----------
// Check & confirm opened by a check: open it and scroll the first flagged field (red, else orange) to the middle of the screen.
function focusConfirm() {
  $('t-confirm').open = true;
  requestAnimationFrame(() => {
    const el = document.querySelector('#t-confirm .fld.ckfail') || document.querySelector('#t-confirm .fld.ckwarn') || document.querySelector('#t-confirm .ck.fail, #t-confirm .ck.warn') || $('t-confirm');
    el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  });
}
function jump(id, collapseOthers = true) {
  if (collapseOthers) TILES.forEach(t => { $(t).open = t === id; }); else $(id).open = true;
  $(id).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}
$('idx').addEventListener('click', e => { const a = e.target.closest('[data-j]'); if (a) jump(a.dataset.j); });
$('expAll').onclick = () => TILES.forEach(t => { $(t).open = true; });
$('colAll').onclick = () => TILES.forEach(t => { $(t).open = false; });

// ---------- events ----------
async function pick(d) { if (d === S.sel) return; S.sel = d; S.cap = null; S.backup = null; S.flash = null; await loadTrade(); renderAll(); }
$('filt').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { S.filter = b.dataset.f; renderList(); } });
$('q').addEventListener('input', e => { S.q = e.target.value.trim(); renderList(); });
$('rows').addEventListener('click', e => { const r = e.target.closest('.tr'); if (r) pick(r.dataset.d); });
$('rows').addEventListener('keydown', e => { const r = e.target.closest('.tr'); if (r && e.key === 'Enter') { e.preventDefault(); pick(r.dataset.d); } });
// Zoom 1x/2x/4x: the canvas gets wider than its box, the box scrolls. Keeps the view centre in place.
function setZoom(z) {
  const C = S.cal, wrap = $('calWrap'), cv = $('calCanvas');
  const cx = (wrap.scrollLeft + wrap.clientWidth / 2) / (cv.offsetWidth || 1), cy = (wrap.scrollTop + wrap.clientHeight / 2) / (cv.offsetHeight || 1);
  C.zoom = z; cv.style.width = z * 100 + '%'; drawCal();
  wrap.scrollLeft = cx * cv.offsetWidth - wrap.clientWidth / 2; wrap.scrollTop = cy * cv.offsetHeight - wrap.clientHeight / 2;
  document.querySelectorAll('#calZoom [data-zoom]').forEach(b => b.classList.toggle('on', +b.dataset.zoom === z));
}
$('calZoom').addEventListener('click', e => { const b = e.target.closest('[data-zoom]'); if (b) setZoom(+b.dataset.zoom); });
$('calSet').addEventListener('click', e => { const b = e.target.closest('[data-set]'); if (b) calSetTo(b.dataset.set); });
// Grab columns / Check columns (Thomas 2026-11-28, v0.27.0): find the columns of ONE by the header row names, place this
// strategy's frames on them, and prove every frame sits in the right column. A passed check unlocks the runs.
async function calCells() {
  if (!S.ctlCfg) await loadCtl(); const b = (S.ctlCfg && S.ctlCfg.boxes) || {};
  return COLS.headerCells(S.cal.frame, b.grid_area, b.header_row);
}
function colReport(r) {
  return `<div class="hint" style="margin-top:6px"><b>${r.ok ? '✓ All frames in the right columns' : '✕ ' + esc(r.why)}</b></div><table class="mini"><tr><th>Frame</th><th>Needs</th><th>ONE column</th><th></th></tr>` +
    r.items.map(x => `<tr><td>${esc(calLabel(x.k))}</td><td>${x.want}</td><td>${esc(x.got)}</td><td>${x.ok ? '✓' : x.inside === false ? '✕ crosses the line' : '✕'}</td></tr>`).join('') + '</table>';
}
async function calCheckCols(after) {
  const C = S.cal; $('calTestOut').innerHTML = '<span class="busy">Reading the column names…</span>';
  try {
    const r = COLS.check(C.boxes, await calCells(), C.set);
    if (r.ok) { const res = await api('/api/zones-ok', { method: 'POST', body: { set: C.set, sig: COLS.sig(C.boxes, C.set), side: r.side } }); S.zonesOk = res.zonesOk; }
    renderCal(); $('calTestOut').innerHTML = (after || '') + colReport(r);
    say(r.ok ? `${calName()}: all frames in the right columns. Runs may start.` : `${calName()}: ${r.why}`, r.ok ? 'ok' : 'bad', r.ok ? 4000 : 0);
  } catch (e) { $('calTestOut').innerHTML = ''; say(e.message, 'bad', 0); }
}
$('calCols').onclick = async () => {
  const C = S.cal; $('calTestOut').innerHTML = '<span class="busy">Finding the columns of ONE…</span>';
  try {
    const g = COLS.grab(C.boxes, await calCells(), C.set); C.boxes = linkBoxes(g.zones, null, C.frame.width); await calSave(true); renderCal();
    await calCheckCols(`<div class="hint">Placed on ${g.chains} chains${g.miss.length ? '; not found: ' + esc(g.miss.join(', ')) : ''}.</div>`);
  } catch (e) { $('calTestOut').innerHTML = ''; say(e.message, 'bad', 0); }
};
$('calCheck').onclick = () => calCheckCols();
$('zlist').addEventListener('click', e => { const b = e.target.closest('[data-z]'); if (b) { S.cal.active = b.dataset.z; renderCal(); } });
$('loadPng').addEventListener('change', e => { const f = e.target.files[0]; if (f) loadScreenshot(f); e.target.value = ''; });

document.addEventListener('click', e => {
  const xb = e.target.closest && e.target.closest('[data-xday]');
  if (xb) { if (!xb.disabled) { S.extraDay = xb.dataset.xday; extraSnapshot(); } return; }
  const delb = e.target.closest && e.target.closest('[data-del]');
  if (delb) { deleteLogRow(delb); return; }
  const dr = e.target.closest && e.target.closest('tr[data-day]');
  if (dr && trade()) { S.cursorOverride[trade().entry_date] = dr.dataset.day; renderTP(); renderCapture(); return; }
  const ch = e.target.closest && e.target.closest('[data-chain]');
  if (ch && S.cap && S.cap.longChoice) {
    const c = S.cap, p = ch.dataset.chain, l = readLegs(c.frame, c.legStrike, [c.sides[0], p]);
    for (const k of ['lb', 'la']) { c.fields[k] = l.f[k]; c.conf[k] = l.conf[k]; c.crop[k] = l.crop[k]; c.raw[k] = l.raw[k]; if (l.box[k]) c.box[k] = l.box[k]; }
    c.sides[1] = p; c.longChosen = p; c.issues.push(`Long leg: chain ${chainNo(p)} (your choice).`);
    renderConfirm(); return;
  }
  const btn = e.target.closest('button'); if (!btn || !btn.id) return; const t = trade();
  const map = {
    mEntry: () => { S.mode = 'entry'; S.cap = null; renderAll(); },
    mExit: () => { S.mode = 'exit'; S.cap = null; renderAll(); },
    share: shareWindow,
    zonesBtn: () => { S.showZones = !S.showZones; if (S.showZones) $('t-screen').open = true; renderCapture(); },
    capBtn: doCapture, dayBtn: captureDay, dayBtn2: captureDay, xBtn: extraSnapshot, accEntry: acceptEntry, accTP: () => acceptExit('TP'), accExp: () => acceptExit('EXP'), logDay,
    discard: () => { S.cap = null; $('t-confirm').open = false; renderAll(); },
    bBA: () => { S.basis = 'ba'; renderTP(); if (S.cap) renderChecks(); },
    bMid: () => { S.basis = 'mid'; renderTP(); if (S.cap) renderChecks(); },
    bMM: () => { S.basis = 'mm'; renderTP(); if (S.cap) renderChecks(); },
    dPrev: () => { const p = prevTD(cursor()); if (p > t.entry_date) S.cursorOverride[t.entry_date] = p; renderTP(); renderCapture(); },
    dNext: () => { const n = nextTD(cursor()); if (n <= shortExpOf() && n <= todayISO()) S.cursorOverride[t.entry_date] = n; renderTP(); renderCapture(); },
    saveShort: () => { if (S.cap) { S.cap.savedShort = true; saveFirstGrid(S.cap); renderChecks(); } },
    readLong: async () => { S.extraNext = !!(S.cap && S.cap.extra); S.extraDay = S.cap && S.cap.extraDay; S.autoDay = true; await keepPlace('t-tp', doCapture); S.autoDay = false; S.extraNext = false; },
    dExp: () => { S.cursorOverride[t.entry_date] = shortExpOf(); S.mode = 'exit'; S.cap = null; renderAll(); jump('t-capture', false); },
    clrExit: () => clear('exit', btn), clrAll: () => clear('all', btn),
    copyCsv: () => {
      navigator.clipboard.writeText(S.csv).then(() => say('CSV copied.', 'ok', 2500), () => {
        const r = document.createRange(); r.selectNodeContents($('csvPre')); getSelection().removeAllRanges(); getSelection().addRange(r); say('Selected. Press Ctrl+C.', 'info');
      });
    },
    openExports: () => post('/api/open-folder', { which: 'exports' }),
    openCaptures: () => post('/api/open-folder', { which: 'captures' }),
    calGrab, calTest, calLearn, calUnlearn: () => calUnlearn(btn),
    goCal: () => jump('t-cal', false),
  };
  if (map[btn.id]) map[btn.id]();
});

// Field edits: re-run the checks. Changing the entry strike re-reads the legs from the same frame.
document.addEventListener('input', e => {
  if (e.target.dataset && e.target.dataset.ti != null && S.cal.test) { const i = +e.target.dataset.ti, el = $('tm' + i); if (el) el.textContent = meaning(S.cal.test.items[i], e.target.value); return; }
  const k = e.target.dataset && e.target.dataset.k;
  if (k && S.cap) { S.cap.fields[k] = e.target.value.trim(); (S.cap.typed ||= new Set()).add(k);
    if (EXP_OF[k]) labelEdited(k);
    renderChecks(); const t = document.querySelector('.onetab'); if (t) t.closest('.scroll').outerHTML = oneTable(S.cap); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'tpPct') { const v = +e.target.value; api('/api/tp-pct', { method: 'PUT', body: { pct: v } }).then(r => { S.tpPct = r.tpPct; renderAll(); }).catch(err => say(`Profit goal not saved: ${err.message}`, 'bad', 12000)); return; }
  if (e.target.id === 'expAck' && S.cap) { S.cap.expAck = e.target.checked; renderChecks(); return; }
  if (e.target.dataset && e.target.dataset.k === 'strike' && S.cap && S.cap.frame) rereadLegs(e.target.value.trim());
});
function rereadLegs(value) {
  const s = OCR.cleanStrike(value); if (!s) return false;
  const legs = readLegs(S.cap.frame, s, S.cap.sides);
  Object.assign(S.cap.fields, legs.f, { strike: s }); Object.assign(S.cap.conf, legs.conf, { strike: legs.strikeCrop ? legs.strikeScore : 0 });
  Object.assign(S.cap.crop, legs.crop, { strike: legs.strikeCrop }); Object.assign(S.cap.raw, legs.raw); Object.assign(S.cap.box, legs.box);
  S.cap.issues = S.cap.issues.filter(m => !m.startsWith('Strike ')).concat(legs.issues);
  S.cap.legStrike = s;
  renderConfirm(); say(`Legs re-read for strike ${s}. Check the values, then accept.`, 'info', 5000);
  return true;
}
document.addEventListener('keydown', e => {
  const inField = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
  if (e.key === 'Enter' && S.cap && !e.target.closest('.tr') && e.target.type !== 'checkbox' && e.target.tagName !== 'BUTTON') {
    const tp = $('accTP'), lg = $('logDay');
    const b = $('accEntry') || $('accExp') || (tp && !tp.disabled ? tp : null) || lg;
    if (b && !b.disabled) { e.preventDefault(); b.click(); }
  }
  if (FRAMES_ONLY) return;  // no capture shortcuts on the Frames page
  if ((e.key === 'd' || e.key === 'D') && !inField && !e.ctrlKey && !e.metaKey && !e.altKey && !$('dayBtn').disabled) { e.preventDefault(); $('dayBtn').click(); return; }
  if ((e.key === 'x' || e.key === 'X') && !inField && !e.ctrlKey && !e.metaKey && !e.altKey && $('xBtn') && !$('xBtn').disabled) { e.preventDefault(); $('xBtn').click(); return; }
  if (e.key === ' ' && !inField && !/BUTTON|SUMMARY|A/.test(e.target.tagName) && !e.target.closest('.tr')) { e.preventDefault(); $('capBtn').click(); }
});

if (LINKED) ONE_LINK.onChange(st => { S.stream = st || null; S.image = null; const v = $('vid'); if (v) { v.srcObject = st || null; if (st) v.play().catch(() => {}); } try { renderCapture(); renderTP(); renderCal(); } catch (e) { /* before the first load */ } });
// The frame page switches this tab to a set (Calendar / Wheel "Adjust frames" links).
window.framesSet = async v => { if (v === 'put' || v === 'call' || v === 'ctl') { await calSetTo(v); $('t-cal').open = true; } };
// #t-cal = "Adjust frames" link from the Strikes page: open Calibration.
loadTraining().catch(() => {}).then(refresh).then(() => { if (!zonesReady()) $('t-cal').open = true; if (FRAMES_ONLY || location.hash === '#t-cal' || location.hash === '#t-cal-put') { $('t-cal').open = true; jump('t-cal', false); } }).catch(e => say(`Could not load: ${e.message}. Is the server running?`, 'bad', 0));
// Warm up the text reader in the background so the first capture is quicker.
setTimeout(() => { OCR.textWorker().catch(() => {}); }, 1500);
