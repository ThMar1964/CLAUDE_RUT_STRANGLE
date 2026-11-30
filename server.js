// RUT Strangle (duplicated from SPY Backtests 2026-11-30): local website that drives + reads the ONE window for the RUT short strangle backtest.
// Screen capture only. Never invents a number: empty stays empty and is flagged.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dbm = require('./lib/db');
const { DATA, DB_FILE, CAPTURES, EXPORTS, CSV_FILE } = require('./lib/paths');
const { TRADES, byDate } = require('./lib/trades');
// US options market full closes 2003-2027, taken from CODEX_ETFS_OPTIONS (market_calendar_overrides).
const HOLIDAYS = require('./lib/holidays.json').closed;
const { toCsv, writeMaster, stamp } = require('./lib/csv');

const PORT = Number(process.env.PORT || 6549);
const PUBLIC = path.join(__dirname, 'public');
// Read on every request: a version bump shows after F5, no restart.
const version = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;
const db = dbm.open();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8' };

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = 60e6) {
  return new Promise((ok, bad) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { bad(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { bad(new Error('Bad JSON')); } });
    req.on('error', bad);
  });
}
class UserError extends Error {}
const fail = msg => { throw new UserError(msg); };
const now = () => new Date().toISOString();

// ---------- validation: only clean values reach the database ----------
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const PRICE = /^\d+(\.\d+)?$/;
function dateOrEmpty(v, name) { v = String(v ?? '').trim(); if (v && !DATE.test(v)) fail(`${name}: "${v}" is not YYYY-MM-DD`); return v; }
function priceOrEmpty(v, name) { v = String(v ?? '').trim(); if (v && !PRICE.test(v)) fail(`${name}: "${v}" is not a plain number`); return v; }
function trade(d) { const t = byDate[d]; if (!t) fail(`Unknown trade ${d}`); return t; }

// ---------- data access ----------
const getRow = d => db.prepare('SELECT * FROM trade_rows WHERE entry_date = ?').get(d) || null;
const allRows = () => db.prepare('SELECT * FROM trade_rows ORDER BY entry_date DESC').all();
const getLog = d => db.prepare('SELECT * FROM tp_log WHERE entry_date = ? ORDER BY one_date, slot, id').all(d);
// Done = every day up to the short expiry is logged (the short expiry day is in the TP log); exits are no longer stored.
const expLogged = () => new Set(db.prepare('SELECT t.entry_date FROM tp_log t JOIN trade_rows r ON r.entry_date = t.entry_date AND t.one_date = r.short_exp AND t.extra = 0').all().map(x => x.entry_date));
function statusOf(r, done) { return !r ? 'open' : (r.exit_date || (done && done.has(r.entry_date))) ? 'done' : r.entry_short_bid != null || r.entry_long_ask != null ? 'entry' : 'open'; }

// Profit goal in % of the entry debit, 5-95 (Thomas 2026-11-19; default 30). 100% is only theoretical.
const tpPct = () => { const v = dbm.getSetting(db, 'tp_pct'); return Number.isInteger(v) && v >= 5 && v <= 95 ? v : 30; };

function state() {
  const rows = Object.fromEntries(allRows().map(r => [r.entry_date, r]));
  return {
    version: version(), port: PORT,
    paths: { data: DATA, db: DB_FILE, captures: CAPTURES, csv: CSV_FILE },
    zones: dbm.getSetting(db, 'zones'), frame: dbm.getSetting(db, 'frame'), zonesSaved: dbm.getSetting(db, 'zones_saved'),
    // Put screen (Wheel page; Thomas 2026-11-21): own zone set, the header and strike rows can sit at other heights.
    zonesPut: dbm.getSetting(db, 'zones_put'), framePut: dbm.getSetting(db, 'frame_put'), zonesPutSaved: dbm.getSetting(db, 'zones_put_saved'),
    // LEAPS put run (Thomas 2026-11-28, v0.27.0): own set with delta; zonesOk = fingerprint of each set's last passed column check
    zonesLeaps: dbm.getSetting(db, 'zones_leaps'), frameLeaps: dbm.getSetting(db, 'frame_leaps'), zonesLeapsSaved: dbm.getSetting(db, 'zones_leaps_saved'), zonesOk: dbm.getSetting(db, 'zones_ok') || {},
    trades: (done => TRADES.map(t => ({ ...t, cap_strike: (rows[t.entry_date] && rows[t.entry_date].strike) || '', status: statusOf(rows[t.entry_date], done) })))(expLogged()),
    tpPct: tpPct(),
    holidays: HOLIDAYS,
  };
}

function saveCsv() { return writeMaster(allRows()); }

function upsert(d, fields) {
  const cur = getRow(d);
  const merged = { ...(cur || { entry_date: d }), ...fields, updated_at: now() };
  const cols = Object.keys(merged).filter(k => k !== 'entry_date');
  if (cur) db.prepare(`UPDATE trade_rows SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE entry_date = ?`).run(...cols.map(c => merged[c] ?? null), d);
  else db.prepare(`INSERT INTO trade_rows (entry_date, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(d, ...cols.map(c => merged[c] ?? null));
  return getRow(d);
}

// ---------- API ----------
const routes = {
  'GET /api/state': () => state(),

  'GET /api/trade': (q) => {
    const d = q.get('d'); const t = trade(d);
    return { trade: t, row: getRow(d), log: getLog(d) };
  },

  'GET /api/csv': () => ({ csv: toCsv(allRows()), file: CSV_FILE }),

  // Stores the full ONE window frame as the audit PNG plus what OCR read.
  'POST /api/capture': async (q, body) => {
    const t = trade(body.entry_date);
    const kind = ['entry', 'exit', 'calibration'].includes(body.kind) ? body.kind : fail('Unknown capture kind');
    const m = /^data:image\/png;base64,(.+)$/.exec(body.png || '');
    if (!m) fail('Capture image missing');
    const one = DATE.test(body.one_date || '') ? body.one_date : 'unread';
    const name = `${t.entry_date}_${kind}_${one}_${stamp()}.png`;
    fs.writeFileSync(path.join(CAPTURES, name), Buffer.from(m[1], 'base64'));
    const r = db.prepare('INSERT INTO captures (entry_date, kind, one_date, png, read_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(t.entry_date, kind, body.one_date || null, name, JSON.stringify(body.read || {}), now());
    return { id: Number(r.lastInsertRowid), png: name };
  },

  'POST /api/entry': (q, b) => {
    const t = trade(b.entry_date); const f = b.fields || {};
    const fields = {
      strike: priceOrEmpty(f.strike, 'Strike'),
      short_exp: dateOrEmpty(f.short_exp, 'Short expiry'), long_exp: dateOrEmpty(f.long_exp, 'Long expiry'),
      spy_entry: priceOrEmpty(f.spy, 'SPY price'),
      entry_short_bid: priceOrEmpty(f.sb, 'Short bid'), entry_short_ask: priceOrEmpty(f.sa, 'Short ask'),
      entry_long_bid: priceOrEmpty(f.lb, 'Long bid'), entry_long_ask: priceOrEmpty(f.la, 'Long ask'),
    };
    if (!fields.strike) fail('Strike is required');
    const missing = { spy_entry: 'spy', entry_short_bid: 'short bid', entry_short_ask: 'short ask', entry_long_bid: 'long bid', entry_long_ask: 'long ask' };
    const flags = Object.keys(missing).filter(k => !fields[k]).map(k => missing[k]);
    const notes = [];
    if (flags.length) notes.push(`flag: unread ${flags.join('/')}`);
    if (fields.short_exp !== t.short_exp || fields.long_exp !== t.long_exp) notes.push('expiries as shown in ONE');
    const row = upsert(t.entry_date, { ...fields, entry_note: notes.join('; ') || null, entry_capture: b.capture_id || null });
    return { row, backup: saveCsv() };
  },

  'POST /api/log-day': (q, b) => {
    const t = trade(b.entry_date);
    if (!getRow(t.entry_date)) fail('Capture the entry first');
    const one = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required');
    const p = b.prices || {}, extra = b.extra ? 1 : 0, slot = String(b.slot || '');
    if (extra && !(/^\d\d:\d\d$/.test(slot) && slot >= '09:50' && slot <= '15:45')) fail(`Extra snapshot: ONE time ${slot || '?'} is not between 09:50 and 15:45`);
    // a day read again replaces its row: the daily row by day, an extra snapshot by day and time
    if (extra) db.prepare('DELETE FROM tp_log WHERE entry_date = ? AND one_date = ? AND slot = ? AND extra = 1 AND hit = 0').run(t.entry_date, one, slot);
    else db.prepare('DELETE FROM tp_log WHERE entry_date = ? AND one_date = ? AND extra = 0 AND hit = 0').run(t.entry_date, one);
    db.prepare('INSERT INTO tp_log (entry_date, one_date, slot, value, target, basis, hit, result, capture_id, created_at, sb, sa, lb, la, spy, extra) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(t.entry_date, one, slot, Number.isFinite(b.value) ? b.value : null, Number.isFinite(b.target) ? b.target : null,
        ['mid', 'mm'].includes(b.basis) ? b.basis : 'ba', 'not yet', b.capture_id || null, now(),
        priceOrEmpty(p.sb, 'Short bid'), priceOrEmpty(p.sa, 'Short ask'), priceOrEmpty(p.lb, 'Long bid'), priceOrEmpty(p.la, 'Long ask'), priceOrEmpty(b.spy, 'SPY'), extra);
    return { log: getLog(t.entry_date) };
  },

  'POST /api/exit': (q, b) => {
    const t = trade(b.entry_date); const f = b.fields || {};
    if (!getRow(t.entry_date)) fail('Capture the entry first');
    const reason = b.reason === 'TP' || b.reason === 'EXP' ? b.reason : fail('Exit reason must be TP or EXP');
    const exitDate = dateOrEmpty(f.one_date, 'Exit date') || fail('Exit date is required');
    const fields = {
      exit_date: exitDate, exit_reason: reason,
      exit_short_bid: priceOrEmpty(f.sb, 'Short bid'), exit_short_ask: priceOrEmpty(f.sa, 'Short ask'),
      exit_long_bid: priceOrEmpty(f.lb, 'Long bid'), exit_long_ask: priceOrEmpty(f.la, 'Long ask'),
      spy_exit: priceOrEmpty(f.spy, 'SPY price'),
    };
    const missing = { exit_short_bid: 'short bid', exit_short_ask: 'short ask', exit_long_bid: 'long bid', exit_long_ask: 'long ask', spy_exit: 'spy' };
    const flags = Object.keys(missing).filter(k => !fields[k]).map(k => missing[k]);
    const notes = [reason === 'TP' ? `TP +${tpPct()}% ${f.one_time || ''}`.trim() : `EXP last slot ${f.one_time || ''}`.trim()];
    if (b.basis === 'mid') notes.push('TP on mid');
    if (b.basis === 'mm') notes.push('TP on mid-mid');
    if (flags.length) notes.push(`flag: unread exit ${flags.join('/')}`);
    db.prepare('DELETE FROM tp_log WHERE entry_date = ? AND one_date = ? AND extra = 0 AND hit = 0').run(t.entry_date, exitDate);
    db.prepare('INSERT INTO tp_log (entry_date, one_date, slot, value, target, basis, hit, result, capture_id, created_at, sb, sa, lb, la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(t.entry_date, exitDate, String(f.one_time || ''), Number.isFinite(b.value) ? b.value : null, Number.isFinite(b.target) ? b.target : null,
        ['mid', 'mm'].includes(b.basis) ? b.basis : 'ba', reason === 'TP' ? 1 : 0, reason === 'TP' ? 'TP hit' : 'EXP', b.capture_id || null, now(),
        fields.exit_short_bid, fields.exit_short_ask, fields.exit_long_bid, fields.exit_long_ask);
    const row = upsert(t.entry_date, { ...fields, exit_note: notes.join('; '), exit_capture: b.capture_id || null });
    return { row, backup: saveCsv() };
  },

  // Undo for mistakes: clears the exit (and its TP log) or the whole trade. Audit PNGs stay.
  // Delete one row of the daily check (Thomas 2026-11-20): any row, daily 09:45 or extra snapshot.
  // A deleted row also forgets its stored prices at this strike, so the next capture reads the screen again.
  'POST /api/log-delete': (q, b) => {
    const t = trade(b.entry_date), id = Number(b.id);
    const l = db.prepare('SELECT * FROM tp_log WHERE id = ? AND entry_date = ?').get(id, t.entry_date) || fail('Row not found');
    const r = getRow(t.entry_date);
    db.prepare('DELETE FROM tp_log WHERE id = ?').run(id);
    if (r && r.strike) db.prepare('DELETE FROM quotes WHERE one_date = ? AND slot = ? AND strike = ? AND expiry IN (?, ?)').run(l.one_date, l.slot || '09:45', r.strike, r.short_exp, r.long_exp);
    return { log: getLog(t.entry_date), deleted: { one_date: l.one_date, slot: l.slot, extra: l.extra } };
  },

  'POST /api/clear': (q, b) => {
    const t = trade(b.entry_date);
    if (b.part === 'exit') {
      upsert(t.entry_date, { exit_date: null, exit_reason: null, exit_short_bid: null, exit_short_ask: null, exit_long_bid: null, exit_long_ask: null, spy_exit: null, exit_note: null, exit_capture: null });
    } else if (b.part === 'all') {
      db.prepare('DELETE FROM trade_rows WHERE entry_date = ?').run(t.entry_date);
    } else fail('Nothing to clear');
    db.prepare('DELETE FROM tp_log WHERE entry_date = ?').run(t.entry_date);
    return { backup: saveCsv() };
  },

  'PUT /api/zones': (q, b) => {
    const z = b.zones || {}; const fr = b.frame || {};
    if (!(fr.w > 0 && fr.h > 0)) fail('Frame size missing');
    for (const [k, r] of Object.entries(z)) if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || r.w < 2 || r.h < 2) fail(`Zone ${k} is not a box`);
    const sfx = b.set === 'put' ? '_put' : b.set === 'leaps' ? '_leaps' : '';  // calls (default), puts and LEAPS puts are stored apart
    dbm.setSetting(db, 'zones' + sfx, z); dbm.setSetting(db, 'frame' + sfx, { w: fr.w, h: fr.h }); dbm.setSetting(db, 'zones' + sfx + '_saved', now());
    return { ok: true, set: b.set === 'put' || b.set === 'leaps' ? b.set : 'call' };
  },
  // column check passed (v0.27.0): store the frames' fingerprint per set; runs start only while it still matches
  'POST /api/zones-ok': (q, b) => { const set = ['call', 'put', 'leaps'].includes(b.set) ? b.set : fail('set?'); const ok = dbm.getSetting(db, 'zones_ok') || {};
    ok[set] = { sig: String(b.sig || '').slice(0, 40), at: now(), side: String(b.side || '').slice(0, 10) }; dbm.setSetting(db, 'zones_ok', ok); return { ok: true, zonesOk: ok }; },

  'POST /api/open-folder': (q, b) => {
    const dir = b.which === 'captures' ? CAPTURES : EXPORTS;
    spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, dir };
  },
};

// Pages renamed 2026-11-21 (Thomas): old links keep working.
const OLD_NAMES = { '/strikes.html': 'calendar.html', '/strikes.js': 'calendar.js', '/strikes.css': 'calendar.css', '/bcs.html': 'bullcalldebit.html', '/bcs.js': 'bullcalldebit.js', '/bcs.css': 'bullcalldebit.css' };
function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'app.html' : (OLD_NAMES[pathname] || decodeURIComponent(pathname))));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'Not found' });
    send(res, 200, buf, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
  });
}

// ---------- learned OCR glyphs: { <profile>: {label: [sample]} }, newest 15 per label ----------
const OCR_PROFILES = ['digits', 'ticker', 'time', 'expiry', 'header', 'delta'];   // delta: v0.26.1
const MAX_PER_LABEL = 15;
const training = () => dbm.getSetting(db, 'ocr_training') || {};
const trainingCounts = t => Object.fromEntries(OCR_PROFILES.map(p => [p, Object.values(t[p] || {}).reduce((n, l) => n + l.length, 0)]));
routes['GET /api/training'] = () => training();
routes['POST /api/training'] = (q, b) => {
  const t = training(); let added = 0;
  for (const s of b.samples || []) {
    const p = OCR_PROFILES.includes(s.profile) ? s.profile : 'header', label = String(s.label || '');
    const tp = s.template || {};
    if ([...label].length !== 1 || !Array.isArray(tp.pixels) || !(tp.width > 0 && tp.height > 0) || !Number.isFinite(tp.norm)) continue;
    t[p] = t[p] || {}; t[p][label] = [...(t[p][label] || []), { width: tp.width, height: tp.height, norm: tp.norm, pixels: tp.pixels }].slice(-MAX_PER_LABEL);
    added++;
  }
  dbm.setSetting(db, 'ocr_training', t);
  return { ok: true, added, counts: trainingCounts(t) };
};
routes['POST /api/training-reset'] = () => { dbm.setSetting(db, 'ocr_training', {}); return { ok: true }; };

// Older pages sent the zones as POST; accept both so a stale tab can still save.
routes['POST /api/zones'] = routes['PUT /api/zones'];
// Price store: save every price row of a confirmed capture; look up the four prices a trade needs for a day.
routes['POST /api/quotes'] = (q, b) => {
  const one = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required');
  const slot = /^\d{2}:\d{2}$/.test(b.slot || '') ? b.slot : fail('Slot must be HH:MM');
  const ins = db.prepare(`INSERT INTO quotes (one_date, slot, expiry, strike, bid, ask, entry_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, entry_date = excluded.entry_date, created_at = excluded.created_at`);
  let n = 0;
  for (const r of Array.isArray(b.rows) ? b.rows : []) {
    const exp = dateOrEmpty(r.expiry, 'Expiry'), k = priceOrEmpty(r.strike, 'Strike'), bid = priceOrEmpty(r.bid, 'Bid'), ask = priceOrEmpty(r.ask, 'Ask');
    if (!exp || !k || bid === '' || ask === '' || !(Number(bid) >= 0) || !(Number(ask) >= 0)) continue;  // empty = not read; 0.00 is a real price (Thomas 2026-11-22)
    ins.run(one, slot, exp, k, bid, ask, b.entry_date || null, now()); n++;
  }
  return { saved: n, total: db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n };
};
routes['GET /api/quote'] = (q) => {
  const rows = db.prepare('SELECT expiry, bid, ask FROM quotes WHERE one_date = ? AND slot = ? AND strike = ?').all(q.get('d') || '', q.get('slot') || '09:45', q.get('strike') || '');
  return { quotes: Object.fromEntries(rows.map(r => [r.expiry, { bid: r.bid, ask: r.ask }])) };
};
// Before deleting a row: which OTHER trades read the same stored prices (same day, time, strike and a shared expiry)?
// Deleting the row forgets those prices, so these trades would have to read that day from ONE again.
routes['GET /api/log-delete-impact'] = (q) => {
  const t = trade(q.get('d') || ''), id = Number(q.get('id'));
  const l = db.prepare('SELECT * FROM tp_log WHERE id = ? AND entry_date = ?').get(id, t.entry_date) || fail('Row not found');
  const r = getRow(t.entry_date); if (!r || !r.strike) return { others: [], stored: [] };
  const slot = l.slot || '09:45', exps = [r.short_exp, r.long_exp];
  const stored = db.prepare('SELECT expiry FROM quotes WHERE one_date = ? AND slot = ? AND strike = ? AND expiry IN (?, ?)').all(l.one_date, slot, r.strike, ...exps).map(x => x.expiry);
  if (!stored.length) return { others: [], stored };
  const others = allRows().filter(o => o.entry_date !== t.entry_date && String(o.strike) === String(r.strike)
      && o.entry_date < l.one_date && l.one_date <= o.short_exp && (stored.includes(o.short_exp) || stored.includes(o.long_exp)))
    .map(o => ({ entry_date: o.entry_date, short_exp: o.short_exp, long_exp: o.long_exp,
      shared: stored.filter(e => e === o.short_exp || e === o.long_exp),
      logged: !!db.prepare('SELECT 1 FROM tp_log WHERE entry_date = ? AND one_date = ? AND slot = ?').get(o.entry_date, l.one_date, slot) }));
  return { others, stored };
};
routes['GET /api/quotes-stats'] = () => db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT one_date) AS days FROM quotes').get();
routes['PUT /api/tp-pct'] = (q, b) => {
  const v = Number(b.pct);
  if (!Number.isInteger(v) || v < 5 || v > 95) fail('Profit goal must be a whole number from 5 to 95 %');
  dbm.setSetting(db, 'tp_pct', v); return { tpPct: v };
};

// ---------- Strike view (calendar.html, was strikes.html; Thomas 2026-11-21) ----------
// Base strike = the trade's strike rounded to the nearest $5 (both legs on the same strike; a $1 strike may have no long
// prices). Offsets -15 .. +15 in $5 steps. Reads the price store only; writes go through POST /api/quotes and /api/spy-day.
db.exec(`CREATE TABLE IF NOT EXISTS spy_days (one_date TEXT NOT NULL, slot TEXT NOT NULL, spy TEXT, created_at TEXT, PRIMARY KEY (one_date, slot))`);
// Expiry day (Thomas 2026-11-21): ONE can drop far out-of-the-money strikes of the expiring chain. A strike that was
// listed on the entry day and has 0.00/0.01 neighbours (next stored strike below and above) is taken as 0.00/0.01 (assumed).
function fillExpiry(entryDay, exp, chain) {  // chain: { strike: [bid, ask] } of the expiry day; returns the strikes filled
  const was = db.prepare(`SELECT CAST(strike AS REAL) AS k FROM quotes_all WHERE one_date = ? AND slot = '09:45' AND expiry = ?`).all(entryDay, exp).map(x => x.k);
  const ks = Object.keys(chain).map(Number).sort((a, b) => a - b), zero = k => chain[k] && Number(chain[k][0]) === 0 && Number(chain[k][1]) <= 0.01, filled = [];
  for (const K of was) { if (chain[K]) continue; const lo = ks.filter(k => k < K).pop(), hi = ks.find(k => k > K);
    if (lo != null && hi != null && zero(lo) && zero(hi)) { chain[K] = ['0.00', '0.01']; filled.push(K); } }
  return filled;
}
const SV_OFF = [-15, -10, -5, 0, 5, 10, 15];
routes['GET /api/strike-view'] = (q) => {
  // No calendar entry needed (Thomas 2026-11-21): without one, the base strike comes from the SPY close read on the
  // entry day (any page's Read ONE stores it in spy_days), rounded to $5; the expiries follow from the trade.
  const t = trade(q.get('d') || ''), r0 = getRow(t.entry_date);
  const spyE = (db.prepare(`SELECT spy FROM spy_days WHERE one_date = ? AND slot = '09:45'`).get(t.entry_date) || {}).spy || null;
  const r = r0 && r0.strike ? r0 : { entry_date: t.entry_date, short_exp: t.short_exp, long_exp: t.long_exp, spy_entry: spyE, strike: spyE ? String(Math.round(Number(spyE))) : null, fromSpy: true };
  if (!r.strike) return { trade: t, row: r, needEntry: true };
  // ATM (Thomas 2026-11-21): SPY rounded to $1 when BOTH expiries list $1 strikes there on the entry day; otherwise the
  // nearest $5 strike. -15 .. +15 are counted from that ATM. ($1 listed = ATM and a neighbour $1 away are stored.)
  // A strike counts as NOT listed only where the chain has thinned to $5 steps: it lies between two stored $5 strikes with
  // nothing stored in between (e.g. 281-284 between 280 and 285). A single hole inside a $1 run is a read gap, not a reason.
  const listedAt = (ks, K) => { if (ks.has(K)) return true; if (K % 5 === 0) return null; const lo = Math.floor(K / 5) * 5, hi = lo + 5; let gap = true; for (let k = lo + 1; k < hi; k++) if (ks.has(k)) gap = false; return ks.has(lo) && ks.has(hi) && gap ? false : null; };
  const k1 = Math.round(Number(r.spy_entry || spyE || r.strike)), ksOf = exp => new Set(db.prepare(`SELECT CAST(strike AS REAL) AS k FROM quotes_all WHERE one_date = ? AND slot = '09:45' AND expiry = ?`).all(t.entry_date, exp).map(x => x.k));
  const kS = ksOf(r.short_exp), kL = ksOf(r.long_exp), all7 = SV_OFF.map(o => k1 + o);
  const step1 = (kS.has(k1 + 1) || kS.has(k1 - 1)) && (kL.has(k1 + 1) || kL.has(k1 - 1)) && all7.every(K => listedAt(kS, K) !== false && listedAt(kL, K) !== false);
  const k5 = step1 ? k1 : Math.round(k1 / 5) * 5;  // k5 = the ATM strike (name kept for the page)
  // % mode (Thomas 2026-11-22, ?m=pct): rows ATM, +1 .. +5 % = ATM x (1 + p) rounded UP to $1; where ONE lists only $5
  // strikes there (nothing stored between the two $5 strikes around it), the next $5 strike above.
  const pct = q.get('m') === 'pct', OFFS = pct ? [0, 1, 2, 3, 4, 5] : SV_OFF;
  // Same rule as the % chips in the trade list: K is kept when priced in both expiries on the entry day, or when any strike
  // between its two $5 neighbours is (then the chain has $1 steps there); otherwise the next $5 strike above.
  const in2 = K => kS.has(K) && kL.has(K);
  // Thomas 2026-11-22: the first strike >= ATM x (1 + p) priced in BOTH expiries on the entry day, up to the next $5 strike; else that $5 strike.
  const upK = p => { const K = Math.ceil(k5 * (1 + p / 100) - 1e-9), hi = Math.ceil(K / 5) * 5; for (let k = K; k <= hi; k++) if (in2(k)) return k; return hi; };
  const strikes = pct ? OFFS.map(p => (p ? upK(p) : k5)) : SV_OFF.map(o => k5 + o);
  // Exception, not an error (Thomas 2026-11-21, rare): a strike ONE shows as an empty row on the entry day (a hole inside the
  // stored range, e.g. 502 in May 24) is replaced by the next listed strike further from ATM (503). Shown orange.
  const exc = {};
  // Generalised (Thomas 2026-11-21): every one of the 7 strikes, ATM too, needs prices in BOTH expiries on the entry day.
  // If not (and both chains cover that area, i.e. it is not just off screen), use the nearest strike priced in both;
  // on a tie the one further from ATM. $1 and $5 grid alike. The calendar's strikes are its own (Bull Call has its own).
  const both = K => kS.has(K) && kL.has(K);
  OFFS.forEach((o, i) => {
    const K = strikes[i]; if (both(K)) return;
    const inside = s => [...s].some(k => k < K) && [...s].some(k => k > K); if (!inside(kS) || !inside(kL)) return;  // off screen, not missing
    const out = o >= 0 ? 1 : -1;
    for (let d = 1; d <= 10; d++) { const K2 = [K + out * d, K - out * d].find(k => both(k) && !strikes.includes(k)); if (K2 != null) { strikes[i] = K2; exc[K2] = K; break; } }
  });
  const qs = db.prepare(`SELECT one_date, expiry, CAST(strike AS REAL) AS k, bid, ask, src FROM quotes_all WHERE slot = '09:45' AND expiry IN (?, ?)
    AND one_date >= ? AND one_date <= ? AND CAST(strike AS REAL) IN (${strikes.map(() => '?').join(',')})`).all(r.short_exp, r.long_exp, t.entry_date, r.short_exp, ...strikes);
  // Extra rows (Thomas 2026-11-22): $5 steps beyond the 7 rows up to the +5 % strike (and as far below ATM), plus the
  // +5 % strike itself; display only, not part of the checks.
  const top5 = upK(5), xTop = Math.ceil(top5 / 5) * 5, xBot = k5 - (xTop - k5), xstrikes = [];
  for (let K = Math.ceil((Math.max(...strikes) + 1) / 5) * 5; K <= xTop; K += 5) xstrikes.push(K);
  if (!strikes.includes(top5) && !xstrikes.includes(top5)) xstrikes.push(top5);  // also when +5 % lies between two standard rows (low SPY years)
  for (let K = Math.floor((Math.min(...strikes) - 1) / 5) * 5; K >= xBot; K -= 5) xstrikes.push(K);
  xstrikes.sort((a, b) => a - b);
  if (xstrikes.length) qs.push(...db.prepare(`SELECT one_date, expiry, CAST(strike AS REAL) AS k, bid, ask, src FROM quotes_all WHERE slot = '09:45' AND expiry IN (?, ?)
    AND one_date >= ? AND one_date <= ? AND CAST(strike AS REAL) IN (${xstrikes.map(() => '?').join(',')})`).all(r.short_exp, r.long_exp, t.entry_date, r.short_exp, ...xstrikes));
  const quotes = {};
  for (const x of qs) ((quotes[x.one_date] ||= {})[x.expiry] ||= {})[x.k] = x.src === 'a' ? [x.bid, x.ask, 'a'] : [x.bid, x.ask];
  // At the trade's own strike, a price missing in the store is taken from the entry row and the daily log (same capture).
  const own = Number(r.strike), fill = (d, e, b, a) => { const m = ((quotes[d] ||= {})[e] ||= {}); if (!m[own] && b && a) m[own] = [b, a]; };
  if (strikes.includes(own)) {
    fill(t.entry_date, r.short_exp, r.entry_short_bid, r.entry_short_ask); fill(t.entry_date, r.long_exp, r.entry_long_bid, r.entry_long_ask);
    for (const l of db.prepare(`SELECT one_date, sb, sa, lb, la FROM tp_log WHERE entry_date = ? AND extra = 0 AND (slot = '09:45' OR slot = '' OR slot IS NULL)`).all(t.entry_date)) { fill(l.one_date, r.short_exp, l.sb, l.sa); fill(l.one_date, r.long_exp, l.lb, l.la); }
  }
  const assumed = {};
  { const full = Object.fromEntries(db.prepare(`SELECT CAST(strike AS REAL) AS k, bid, ask FROM quotes_all WHERE one_date = ? AND slot = '09:45' AND expiry = ?`).all(r.short_exp, r.short_exp).map(x => [x.k, [x.bid, x.ask]]));
    const f = fillExpiry(t.entry_date, r.short_exp, full); for (const K of f) if (strikes.includes(K)) { ((quotes[r.short_exp] ||= {})[r.short_exp] ||= {})[K] = full[K]; (assumed[K] = true); } }
  const spy = {};
  for (const x of db.prepare(`SELECT one_date, spy FROM tp_log WHERE entry_date = ? AND extra = 0 AND spy IS NOT NULL AND spy != ''`).all(t.entry_date)) spy[x.one_date] = x.spy;
  for (const x of db.prepare(`SELECT one_date, spy FROM spy_days WHERE slot = '09:45' AND one_date >= ? AND one_date <= ?`).all(t.entry_date, r.short_exp)) if (x.spy) spy[x.one_date] = x.spy;
  for (const x of db.prepare(`SELECT one_date, MAX(spy) AS spy FROM call_auto WHERE one_date >= ? AND one_date <= ? AND spy IS NOT NULL GROUP BY one_date`).all(t.entry_date, r.short_exp)) if (!spy[x.one_date]) spy[x.one_date] = x.spy;  // v0.24.3
  if (r.spy_entry) spy[t.entry_date] = spy[t.entry_date] || r.spy_entry;
  const acks = {};
  for (const a of db.prepare(`SELECT one_date, strike, kind FROM sv_ack WHERE one_date >= ? AND one_date <= ?`).all(t.entry_date, r.short_exp)) ((acks[a.one_date] ||= {})[a.strike] ||= []).push(a.kind);
  // % chips (Thomas 2026-11-22): per day the strikes above ATM priced in BOTH expiries (on the short expiry day: the long
  // expiry only, the short leg is at expiry). The page finds the highest +5..+1 % strike stored on the entry day and the last two weeks.
  const cover = {};
  { const m = {};
    for (const x of db.prepare(`SELECT one_date, expiry, CAST(strike AS REAL) AS k FROM quotes_all WHERE slot = '09:45' AND expiry IN (?, ?)
      AND one_date >= ? AND one_date <= ? AND CAST(strike AS REAL) > ? AND ask IS NOT NULL AND ask != ''`).all(r.short_exp, r.long_exp, t.entry_date, r.short_exp, k5))
      (((m[x.one_date] ||= {})[x.k] ||= {})[x.expiry === r.short_exp ? 's' : 'l'] = 1);
    for (const d in m) cover[d] = Object.keys(m[d]).map(Number).filter(k => m[d][k].l && (m[d][k].s || d === r.short_exp)).sort((a, b) => a - b); }
  return { trade: t, row: r, k5, step1, strikes, xstrikes, top5, offs: OFFS, mode: pct ? 'pct' : 'usd', exc, assumed, quotes, spy, acks, cover };
};
// ---------- Bull call debit spread page (bullcalldebit.html, was bcs.html; Thomas 2026-11-21) ----------
// Per trade only two days: entry (09:45) and the short expiry day (0 DTE exit), on the calendar's short-expiry chain.
// Returns every stored strike of that chain on both days; the page picks the pair (buy K, sell K+10, debit <= $5).
routes['GET /api/bcs-view'] = (q) => {
  // No calendar entry needed: the dates follow from the trade (entry day, short expiry). A captured entry row wins.
  const t = trade(q.get('d') || ''), r0 = getRow(t.entry_date);
  const r = { entry_date: t.entry_date, short_exp: (r0 && r0.short_exp) || t.short_exp, spy_entry: (r0 && r0.spy_entry) || null };
  const Q = db.prepare(`SELECT CAST(strike AS REAL) AS k, bid, ask, src FROM quotes_all WHERE one_date = ? AND slot = '09:45' AND expiry = ? ORDER BY CAST(strike AS REAL)`);
  const spyOf = d => { const s = db.prepare(`SELECT spy FROM spy_days WHERE one_date = ? AND slot = '09:45'`).get(d); if (s && s.spy) return s.spy;
    const l = db.prepare(`SELECT spy FROM tp_log WHERE one_date = ? AND extra = 0 AND spy IS NOT NULL AND spy != '' LIMIT 1`).get(d); if (l) return l.spy;
    const a = db.prepare(`SELECT MAX(spy) AS spy FROM call_auto WHERE one_date = ?`).get(d); return a && a.spy ? a.spy : (d === t.entry_date ? r.spy_entry : null); };
  const day = d => ({ day: d, spy: spyOf(d), chain: Q.all(d, r.short_exp).map(x => ({ k: x.k, bid: x.bid, ask: x.ask, ...(x.src === 'a' ? { auto: true } : {}) })) });
  const ex = day(r.short_exp), m = Object.fromEntries(ex.chain.map(x => [x.k, [x.bid, x.ask]])), f = fillExpiry(t.entry_date, r.short_exp, m);
  for (const K of f) ex.chain.push({ k: K, bid: m[K][0], ask: m[K][1], assumed: true });
  ex.chain.sort((a, b) => a.k - b.k);
  return { trade: t, row: r, last: db.prepare('SELECT MAX(one_date) AS d FROM quotes').get().d, entry: day(t.entry_date), exit: ex };
};
// SPY daily open (Yahoo, unadjusted; lib/spy_daily.json from supporting/analysis/spy_daily_fetch.cjs): tells which strikes
// to put on screen before anything of a trade is read. Guidance only, never stored as a price.
const SPY_DAILY = (() => { try { return Object.fromEntries(JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'spy_daily.json'), 'utf8')).map(x => [x.d, x.o])); } catch { return {}; } })();
routes['GET /api/spy-open'] = (q) => ({ open: SPY_DAILY[q.get('d') || ''] || null });
// Overruled warnings (Thomas 2026-11-21): a warning checked by hand and found true (e.g. same 4 prices as the day before
// by coincidence) is accepted per day + strike + check, and no longer counts as a red row. Hard errors cannot be accepted.
db.exec(`CREATE TABLE IF NOT EXISTS sv_ack (one_date TEXT NOT NULL, strike TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT, PRIMARY KEY (one_date, strike, kind))`);
routes['POST /api/sv-ack'] = (q, b) => {
  const one = dateOrEmpty(b.one_date, 'Day') || fail('Day is required');
  const k = priceOrEmpty(b.strike, 'Strike') || fail('Strike is required');
  const kind = ['same', 'inner', 'time', 'rise', 'lms', 'swap_s', 'swap_l'].includes(b.kind) ? b.kind : fail('Unknown check');
  if (b.on) db.prepare(`INSERT OR REPLACE INTO sv_ack (one_date, strike, kind, created_at) VALUES (?, ?, ?, ?)`).run(one, String(Number(k)), kind, now());
  else db.prepare(`DELETE FROM sv_ack WHERE one_date = ? AND strike = ? AND kind = ?`).run(one, String(Number(k)), kind);
  return { ok: true };
};
// Same as POST /api/quotes, but a bid of 0.00 is kept when the ask is above 0 (expiring short calls far out of the money).
routes['POST /api/sv-quotes'] = (q, b) => {
  const one = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required');
  const slot = /^\d{2}:\d{2}$/.test(b.slot || '') ? b.slot : fail('Slot must be HH:MM');
  const ins = db.prepare(`INSERT INTO quotes (one_date, slot, expiry, strike, bid, ask, entry_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, entry_date = excluded.entry_date, created_at = excluded.created_at`);
  let n = 0;
  for (const r of Array.isArray(b.rows) ? b.rows : []) {
    const exp = dateOrEmpty(r.expiry, 'Expiry'), k = priceOrEmpty(r.strike, 'Strike'); let bid = priceOrEmpty(r.bid, 'Bid'), ask = priceOrEmpty(r.ask, 'Ask');
    if (bid !== '' && ask !== '' && Number(bid) > Number(ask)) [bid, ask] = [ask, bid];  // bid above ask: switch (Thomas 2026-11-22)
    if (!exp || !k || bid === '' || ask === '' || !(Number(bid) >= 0) || !(Number(ask) >= 0)) continue;  // empty = not read; 0.00 is a real price
    ins.run(one, slot, exp, k, bid, ask, b.entry_date || null, now()); n++;
  }
  return { saved: n, total: db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n };
};
routes['POST /api/spy-day'] = (q, b) => {
  const one = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required');
  const slot = /^\d{2}:\d{2}$/.test(b.slot || '') ? b.slot : fail('Slot must be HH:MM');
  const spy = priceOrEmpty(b.spy, 'SPY') || fail('SPY is required');
  db.prepare(`INSERT INTO spy_days (one_date, slot, spy, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(one_date, slot) DO UPDATE SET spy = excluded.spy, created_at = excluded.created_at`).run(one, slot, spy, now());
  return { ok: true };
};

// ---------- Wheel page (wheel.html; Thomas 2026-11-21) ----------
// Step 1 of the SPY wheel backtest: one ATM put per month, typed in by hand from ONE.
// Cycle = entry on the first trading day after a monthly expiry, put on the NEXT monthly expiry.
// ATM guide = Yahoo open rounded to $1 (guidance only; the stored strike is what Thomas confirms from ONE at 09:45).
db.exec(`CREATE TABLE IF NOT EXISTS put_quotes (one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT, spy TEXT, created_at TEXT, PRIMARY KEY (one_date, slot, expiry, strike))`);
const { monthly: monthlyExp } = require('./lib/expiries');
const SPY_CLOSE = (() => { try { return Object.fromEntries(JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'spy_daily.json'), 'utf8')).map(x => [x.d, x.c])); } catch { return {}; } })();
const isTradingDay = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && !HOLIDAYS[d]; };
const nextTradingDay = d => { let x = d; do { const t = new Date(x + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); x = t.toISOString().slice(0, 10); } while (!isTradingDay(x)); return x; };
function wheelCycles() {
  const today = new Date().toISOString().slice(0, 10), exps = [];
  for (let y = 2018; y <= 2027; y++) for (let m = 1; m <= 12; m++) exps.push(monthlyExp(y, m));
  const out = [];
  for (let i = 0; i + 1 < exps.length; i++) {
    if (exps[i] < '2018-12-01') continue;
    const entry = nextTradingDay(exps[i]); if (entry < '2019-01-01') continue; if (entry > today) break;
    const open = SPY_DAILY[entry] || null, close = SPY_CLOSE[exps[i + 1]] ?? null;
    out.push({ entry, exp: exps[i + 1], open, atm: open ? Math.round(open) : null, close: exps[i + 1] <= today ? close : null });
  }
  return out;
}
// put_quotes = the put price store: EVERY put read on screen (all strikes, all visible monthly put chains), so longer
// expiries can be tested later (Thomas 2026-11-21). wheel_pick = the month's chosen ATM put (strike + expiry) for the wheel.
db.exec(`CREATE TABLE IF NOT EXISTS wheel_pick (one_date TEXT PRIMARY KEY, expiry TEXT NOT NULL, strike TEXT NOT NULL, spy TEXT, created_at TEXT)`);
// earlier v0.17.x rows: one put per day in put_quotes, no pick yet -> becomes the pick
db.exec(`INSERT OR IGNORE INTO wheel_pick (one_date, expiry, strike, spy, created_at)
  SELECT one_date, expiry, strike, spy, created_at FROM put_quotes q WHERE slot = '09:45'
  AND (SELECT COUNT(*) FROM put_quotes x WHERE x.one_date = q.one_date AND x.slot = '09:45') = 1`);
const upPut = db.prepare(`INSERT INTO put_quotes (one_date, slot, expiry, strike, bid, ask, spy, created_at) VALUES (?, '09:45', ?, ?, ?, ?, ?, ?)
  ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, spy = COALESCE(excluded.spy, put_quotes.spy), created_at = excluded.created_at`);
routes['GET /api/wheel-view'] = () => {
  const puts = {}, grid = {};
  for (const p of db.prepare(`SELECT w.one_date, w.expiry, w.strike, w.spy, q.bid, q.ask FROM wheel_pick w
      LEFT JOIN put_quotes q ON q.one_date = w.one_date AND q.slot = '09:45' AND q.expiry = w.expiry AND CAST(q.strike AS REAL) = CAST(w.strike AS REAL)`).all()) puts[p.one_date] = p;
  for (const g of db.prepare(`SELECT one_date, COUNT(*) AS n, COUNT(DISTINCT expiry) AS e FROM put_quotes WHERE slot = '09:45' GROUP BY one_date`).all()) grid[g.one_date] = { n: g.n, e: g.e };
  return { version: version(), cycles: wheelCycles(), puts, grid };
};
routes['POST /api/wheel-put'] = (q, b) => {
  const c = wheelCycles().find(x => x.entry === b.entry) || fail(`Unknown entry day ${b.entry}`);
  const k = priceOrEmpty(b.strike, 'Strike') || fail('Strike is required');
  const bid = priceOrEmpty(b.bid, 'Bid'), ask = priceOrEmpty(b.ask, 'Ask'), spy = priceOrEmpty(b.spy, 'SPY');
  if (!(Number(ask) > 0)) fail('Ask must be above 0');
  if (bid === '' || Number(bid) > Number(ask)) fail('Bid must be filled and not above the ask');
  const K = String(Number(k));
  upPut.run(c.entry, c.exp, K, bid, ask, spy || null, now());
  // one pick per month: a new strike replaces the pick; the other stored puts stay
  db.prepare(`INSERT INTO wheel_pick (one_date, expiry, strike, spy, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(one_date) DO UPDATE SET expiry = excluded.expiry, strike = excluded.strike, spy = excluded.spy, created_at = excluded.created_at`).run(c.entry, c.exp, K, spy || null, now());
  return { ok: true };
};
// Every put row of a read: all strikes on screen, every visible MONTHLY put chain. Bid 0.00 kept when ask > 0.
routes['POST /api/wheel-grid'] = (q, b) => {
  const c = wheelCycles().find(x => x.entry === b.entry) || fail(`Unknown entry day ${b.entry}`);
  const spy = priceOrEmpty(b.spy, 'SPY');
  let n = 0;
  for (const r of Array.isArray(b.rows) ? b.rows : []) {
    const exp = dateOrEmpty(r.expiry, 'Expiry'), k = priceOrEmpty(r.strike, 'Strike'); let bid = priceOrEmpty(r.bid, 'Bid'), ask = priceOrEmpty(r.ask, 'Ask');
    if (bid !== '' && ask !== '' && Number(bid) > Number(ask)) [bid, ask] = [ask, bid];  // bid above ask: switch (Thomas 2026-11-22)
    if (!exp || exp <= c.entry || !k || bid === '' || ask === '' || !(Number(ask) >= 0)) continue;  // empty = not read; 0.00 is a real price
    const [y, m] = exp.split('-').map(Number); if (monthlyExp(y, m) !== exp) continue;  // monthlies only
    upPut.run(c.entry, exp, String(Number(k)), bid, ask, spy || null, now()); n++;
  }
  if (spy) db.prepare(`INSERT INTO spy_days (one_date, slot, spy, created_at) VALUES (?, '09:45', ?, ?) ON CONFLICT(one_date, slot) DO UPDATE SET spy = excluded.spy, created_at = excluded.created_at`).run(c.entry, spy, now());
  const g = db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT expiry) AS e FROM put_quotes WHERE one_date = ? AND slot = '09:45'`).get(c.entry);
  return { saved: n, grid: { n: g.n, e: g.e } };
};
// ---------- Wheel step 2: calls (Thomas 2026-11-21) ----------
// Every call any start month can need: after an assignment (Yahoo close on put expiry < put strike) a call at the
// assignment strike, next entry day, next monthly; kept while the shares are held (call expired or skipped). A skip
// (below the minimum premium, decided later) is only possible when the call is ATM/OTM. Plus the ATM call of every month
// (Thomas: a call from every month). Strikes are grouped into screens of at most CALL_SPAN points (one ONE screen).
const CALL_SPAN = 40;
routes['GET /api/wheel-calls'] = () => {
  const picks = db.prepare(`SELECT one_date, expiry, strike, spy FROM wheel_pick ORDER BY one_date`).all();
  const cyc = picks.map(p => ({ entry: p.one_date, exp: p.expiry, K: Number(p.strike), spy: Number(p.spy) || null, close: SPY_CLOSE[p.expiry] ?? null }));
  const need = cyc.map(c => new Set(c.spy ? [Math.round(c.spy)] : [])), seen = new Set(), q = [];
  const push = (i, K) => { const k = i + '|' + K; if (i < cyc.length && !seen.has(k)) { seen.add(k); q.push([i, K]); } };
  for (let i = 0; i < cyc.length; i++) push(i, null);
  while (q.length) {
    const [i, K] = q.shift(), c = cyc[i];
    if (K == null) { if (c.close != null) push(i + 1, c.close < c.K ? c.K : null); continue; }
    need[i].add(K);
    if (c.close == null) continue;
    push(i + 1, c.close > K ? null : K);                       // call written
    if (c.spy && K >= Math.round(c.spy)) push(i + 1, K);       // call skipped (ATM/OTM only)
  }
  // Thomas 2026-11-21: the put strike in a test may be ITM, ATM or OTM, so any strike of the month's stored put chain can
  // be assigned. The call screen = the SAME strike range as the stored put chain of that month and expiry (same top, same
  // bottom; one screen). Done = top and bottom stored as calls and >= 90 % of the put strikes (a misread row may be missing).
  // 'outside' = strikes the ATM wheel can need that lie outside that range (far OTM: skipped by any minimum premium).
  const have = db.prepare(`SELECT CAST(strike AS REAL) AS k FROM quotes WHERE one_date = ? AND slot = '09:45' AND expiry = ? AND ask IS NOT NULL AND ask != ''`);
  const putKs = db.prepare(`SELECT DISTINCT CAST(strike AS REAL) AS k FROM put_quotes WHERE one_date = ? AND slot = '09:45' AND expiry = ? ORDER BY 1`);
  // The call of month i is sold after the PREVIOUS month's put was assigned: its strike comes from the previous month's
  // put chain (Thomas: "in February I have to use the strikes from January"). Month 1 has no previous put: no call.
  const chains = {}, chainOf = j => (chains[j] ||= putKs.all(cyc[j].entry, cyc[j].exp).map(x => x.k));
  const months = cyc.map((c, i) => {
    const pv = i > 0 ? cyc[i - 1] : null;
    const got = new Set(have.all(c.entry, c.exp).map(x => x.k));
    // Not listed by ONE (2026-11-21, 19 May 25: 491-499 far from the money, chain in $5 steps): a $1 strike between two
    // stored $5 strikes with nothing stored in between does not exist on that day's call chain -> not counted as missing.
    const unlisted = K => { if (K % 5 === 0) return false; const a = Math.floor(K / 5) * 5; if (!got.has(a) || !got.has(a + 5)) return false; for (let k = a + 1; k < a + 5; k++) if (got.has(k)) return false; return true; };
    const allKs = pv ? putKs.all(pv.entry, pv.exp).map(x => x.k) : [], notListed = allKs.filter(unlisted), Ks = allKs.filter(K => !unlisted(K));
    const lo = allKs[0], hi = allKs[allKs.length - 1], hv = Ks.filter(K => got.has(K));
    const done = Ks.length > 0 && (got.has(lo) || unlisted(lo)) && (got.has(hi) || unlisted(hi)) && hv.length >= 0.9 * Ks.length;
    // Long-held assignments (Thomas 2026-11-21): a put assigned months ago keeps its strike while the calls expire or are
    // skipped. Held = assigned at put expiry j (close < K) and not called away since: at each later expiry m the call is
    // exercised only when close > K AND it could not have been skipped (ITM at writing, K < SPY rounded). Any strike of
    // any earlier put chain counts. Strikes outside screen 1 go into extra screens of at most 45 points.
    const held = new Set();
    for (let j = 0; j < i; j++) {
      const cj = cyc[j]; if (cj.close == null) continue;
      for (const K of chainOf(j)) {
        if (!(cj.close < K) || (K >= lo && K <= hi)) continue;
        let still = true;
        for (let m = j + 1; m < i; m++) { const cm = cyc[m]; if (cm.close != null && cm.close > K && cm.spy && K < Math.round(cm.spy)) { still = false; break; } }
        if (still) held.add(K);
      }
    }
    const outside = [...held].sort((a, b) => a - b);
    const screens = Ks.length ? [{ lo: allKs[0], hi: allKs[allKs.length - 1], Ks, have: hv, done, notListed }] : [];
    const gotKs = [...got];
    // Thomas: "start from the highest strike from the past" -> extra screens run WITHOUT GAPS from screen 1 up to the
    // highest strike that can still be held (and down to the lowest, if any lies below), 45 points each.
    const above = outside.filter(K => K > hi), below = outside.filter(K => K < lo);
    if (Ks.length && above.length) for (let a = hi + 1, top = above[above.length - 1]; a <= top; a += 46) { const b = Math.min(top, a + 45); screens.push({ lo: a, hi: b, Ks: outside.filter(K => K >= a && K <= b), extra: true }); }
    if (Ks.length && below.length) for (let b = lo - 1, bot = below[0]; b >= bot; b -= 46) { const a = Math.max(bot, b - 45); screens.push({ lo: a, hi: b, Ks: outside.filter(K => K >= a && K <= b), extra: true }); }
    // Thomas: highest strike first. Screens run from the top down; ranges are shown top to bottom.
    // (sorted after the done flags below)
    // extra screen done = the call chain on that day was stored across its range (far strikes may only be listed in $5 steps)
    for (const s of screens.slice(1)) { s.have = s.Ks.filter(K => got.has(K)); s.done = gotKs.some(k => k <= s.lo + 5) && gotKs.some(k => k >= s.hi - 5) && gotKs.filter(k => k >= s.lo - 5 && k <= s.hi + 5).length >= Math.min(3, s.Ks.length); }
    screens.sort((x, y) => y.hi - x.hi);
    return { entry: c.entry, exp: c.exp, spy: c.spy, atm: c.spy ? Math.round(c.spy) : null, from: pv ? pv.entry : null, Ks, screens, outside, done: !pv || screens.every(s => s.done) };
  });
  return { months };
};
// Delete = forget the month's pick only; the stored put grid stays.
routes['POST /api/wheel-put-delete'] = (q, b) => {
  const d = dateOrEmpty(b.entry, 'Entry day') || fail('Entry day is required');
  db.prepare(`DELETE FROM wheel_pick WHERE one_date = ?`).run(d);
  return { ok: true };
};

// ---------- Auto capture TEST (Thomas 2026-11-23): the app drives ONE ----------
// A helper (scripts/one_ctl.ps1) clicks only on control points Thomas marked on the Auto test tab (date field, Day-/Day+,
// 30m-/30m+, 5m-/5m+, chain back/forward, scrollbar). Never inside the price grid. Dates are checked against OUR holiday
// list; today and the last two trading days before today are never sent to ONE (ONE errors / needs a restart).
// Test reads go to the table autotest_quotes only, never into quotes / put_quotes.
db.exec(`CREATE TABLE IF NOT EXISTS autotest_quotes (one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT, created_at TEXT, PRIMARY KEY (one_date, slot, expiry, strike));
CREATE TABLE IF NOT EXISTS autotest_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, test TEXT, ok INTEGER, log TEXT);
CREATE TABLE IF NOT EXISTS autotest_dups (one_date TEXT NOT NULL, expiry TEXT NOT NULL, chain INTEGER, state TEXT, at TEXT, PRIMARY KEY (one_date, expiry));`);
// autotest_dups: an expiry ONE shows twice on that day. chain = 0 (left) / 1 (right) of the pair; state = checked | unchecked
// (Thomas 2026-11-23: a checked choice is never overwritten by the other chain; an unchecked one may be).
const CTL_POINTS = ['date_field', 'chain_focus', 'day_minus', 'day_plus', 'm30_minus', 'm30_plus', 'm5_minus', 'm5_plus', 'chain_prev', 'chain_next', 'scroll_up', 'scroll_down'];
const CTL_BOXES = ['status_bar', 'header_row', 'grid_area'];
const isoLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayShift = (s, n) => { const t = new Date(s + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// Newest day ONE may be asked for: the 3rd trading day before today (today + the last two trading days are blocked).
function newestAllowed() { let d = isoLocal(), n = 0; while (n < 3) { d = dayShift(d, -1); if (isTradingDay(d)) n++; } return d; }
function dateGuard(d) {
  if (!DATE.test(d || '')) return { ok: false, why: 'not a date' };
  if (!isTradingDay(d)) return { ok: false, why: HOLIDAYS[d] ? `holiday (${HOLIDAYS[d]})` : 'weekend' };
  const lim = newestAllowed();
  if (d > lim) return { ok: false, why: `too recent: newest allowed is ${lim} (today and the last two trading days are never sent to ONE)` };
  return { ok: true, newest: lim };
}
// The helper runs as administrator (ONE's own manifest says requireAdministrator, and Windows blocks a normal program from
// steering an administrator program). It is started on demand from the Auto test tab (Windows asks once) and waits on the
// named pipe \\.\pipe\rut_one_ctl; the app connects to it. The script is copied to the local data folder first, because
// an administrator process may not see the Google Drive letter.
const net = require('node:net');
const CTL_PIPE = '\\\\.\\pipe\\rut_one_ctl';
let ctlSock = null, ctlBuf = '', ctlId = 0; const ctlWait = new Map();
function ctlConnect() {
  if (ctlSock) return Promise.resolve(ctlSock);
  return new Promise((ok, bad) => {
    const s = net.connect(CTL_PIPE);
    s.once('connect', () => { ctlSock = s; ok(s); });
    s.on('error', e => { if (ctlSock !== s) bad(new UserError('ONE helper is not running: press "Start ONE helper" on the Auto test tab (Windows asks for administrator rights).')); });
    s.on('data', d => {
      ctlBuf += d.toString('utf8'); let i;
      while ((i = ctlBuf.indexOf('\n')) >= 0) {
        const line = ctlBuf.slice(0, i).trim(); ctlBuf = ctlBuf.slice(i + 1); if (!line) continue;
        try { const m = JSON.parse(line), w = ctlWait.get(m.id); if (w) { ctlWait.delete(m.id); w(m); } } catch (e) { console.error('one_ctl:', line); }
      }
    });
    s.on('close', () => { if (ctlSock === s) ctlSock = null; ctlBuf = ''; for (const w of ctlWait.values()) w({ ok: false, error: 'ONE helper stopped.' }); ctlWait.clear(); });
  });
}
routes['GET /api/hotkeys'] = async () => { try { const r = await ctl({ op: 'hotkeys' }, 1500); return { ok: !!r.ok, pause: !!r.pause, stop: !!r.stop }; } catch { return { ok: false }; } };
async function ctl(cmd, ms = 8000) {
  const s = await ctlConnect(), id = ++ctlId;
  return new Promise(ok => {
    const t = setTimeout(() => { ctlWait.delete(id); ok({ ok: false, error: 'ONE helper did not answer.' }); }, ms);
    ctlWait.set(id, m => { clearTimeout(t); ok(m); });
    s.write(JSON.stringify({ ...cmd, id }) + '\n');
  });
}
routes['GET /api/ctl-helper'] = async () => { try { const r = await ctl({ op: 'ping' }, 3000); return { running: !!r.ok, admin: !!r.admin, pid: r.pid }; } catch (e) { return { running: false }; } };
routes['POST /api/ctl-helper-start'] = async () => {
  try { const r = await ctl({ op: 'ping' }, 3000); if (r.ok) return { ok: true, already: true, admin: !!r.admin }; } catch (e) { /* not running: start it */ }
  const local = path.join(DATA, 'one_ctl.ps1');
  fs.copyFileSync(path.join(__dirname, 'scripts', 'one_ctl.ps1'), local);
  // v0.24.1: the Windows task "RUT Strangle ONE helper" (install_one_helper_task.bat, once) starts it with admin rights
  // and no UAC prompt. Only without that task does the old way follow (UAC prompt, which often hides behind windows).
  const t = require('node:child_process').spawnSync('schtasks.exe', ['/run', '/tn', 'RUT Strangle ONE helper'], { windowsHide: true });
  if (t.status === 0) return { ok: true, started: true, task: true };
  const inner = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${local}" -Pipe`;
  spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList '${inner.replace(/'/g, "''")}'`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  return { ok: true, started: true };
};
routes['POST /api/ctl-helper-stop'] = async () => { try { await ctl({ op: 'quit' }, 3000); } catch (e) { /* not running */ } if (ctlSock) ctlSock.destroy(); return { ok: true }; };
const ctlCfg = () => ({ saved: dbm.getSetting(db, 'ctl_saved'), points: dbm.getSetting(db, 'ctl_points') || {}, boxes: dbm.getSetting(db, 'ctl_boxes') || {}, frame: dbm.getSetting(db, 'ctl_frame'), base: dbm.getSetting(db, 'ctl_base'), basePut: dbm.getSetting(db, 'ctl_base_put'), dateFmt: dbm.getSetting(db, 'ctl_datefmt') || 'DD.MM.YYYY' });
routes['GET /api/ctl'] = () => ({ ...ctlCfg(), names: CTL_POINTS, boxNames: CTL_BOXES, newest: newestAllowed(), version: version() });
// Boxes come from the Frames tab, set "Controls" (same tool as the price frames): one small box per ONE button
// (clicked at its centre) plus the 3 area boxes. Without boxes in the body only the date format / clean screen change.
routes['PUT /api/ctl'] = (q, b) => {
  if (b.boxes) {
    const fr = b.frame || {}; if (!(fr.w > 0 && fr.h > 0)) fail('Frame size missing');
    const bx = {}, pts = {};
    for (const [k, r] of Object.entries(b.boxes)) {
      if (!CTL_BOXES.includes(k) && !CTL_POINTS.includes(k)) continue;
      if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || r.w < 2 || r.h < 2) fail(`Box ${k} is not a box`);
      bx[k] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
      if (CTL_POINTS.includes(k)) pts[k] = { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) };
    }
    const old = dbm.getSetting(db, 'ctl_boxes') || {}, moved = CTL_BOXES.some(k => JSON.stringify(old[k] || null) !== JSON.stringify(bx[k] || null));
    dbm.setSetting(db, 'ctl_points', pts); dbm.setSetting(db, 'ctl_boxes', bx); dbm.setSetting(db, 'ctl_frame', { w: fr.w, h: fr.h }); dbm.setSetting(db, 'ctl_saved', now());
    if (moved && b.base === undefined) dbm.setSetting(db, 'ctl_base', null);  // an area box moved: the learned clean screen no longer fits
    if (moved && b.basePut === undefined) dbm.setSetting(db, 'ctl_base_put', null);
  }
  if (b.base !== undefined) dbm.setSetting(db, 'ctl_base', b.base);
  // v0.26.2: own clean screen for ONE's PUT screen (LEAPS run): its header row looks different from the call screen
  if (b.basePut !== undefined) dbm.setSetting(db, 'ctl_base_put', b.basePut);
  if (b.dateFmt) { if (!/^(DD\.MM\.YYYY|MM\/DD\/YYYY|YYYY-MM-DD)$/.test(b.dateFmt)) fail('Unknown date format'); dbm.setSetting(db, 'ctl_datefmt', b.dateFmt); }
  return { ok: true };
};
routes['GET /api/ctl-guard'] = q => dateGuard(q.get('d'));
routes['GET /api/ctl-find'] = () => ctl({ op: 'find' });
// Is anything on top of the price grid (a ONE popup like "Please Wait / Loading" or the date calendar, or another window)?
// Header row too: ONE's date calendar reaches only ~10 px into the grid but covers the header row (2026-11-23).
routes['GET /api/ctl-cover'] = async () => {
  const c = ctlCfg(), B = c.boxes || {}; if (!c.frame || !B.grid_area || !B.header_row) fail('Price grid / header row box not set yet.');
  const out = { ok: true, hits: 0, total: 0, who: [] };
  for (const k of ['header_row', 'grid_area']) {
    const r = await ctl({ op: 'cover', ...B[k], fw: c.frame.w, fh: c.frame.h }); if (!r.ok) return r;
    out.hits += r.hits; out.total += r.total; if (r.who && !out.who.includes(r.who)) out.who.push(r.who);
  }
  out.who = out.who.join('; '); return out;
};
// One action. Clicks / wheel only on a marked control point; typing only a guarded trading date.
routes['POST /api/ctl-act'] = async (q, b) => {
  const c = ctlCfg(); if (!c.frame) fail('Control points not set yet.');
  if (b.act === 'click' || b.act === 'wheel') {
    const p = c.points[b.point]; if (!p) fail(`Control point "${b.point}" is not set.`);
    if (b.act === 'wheel' && !/^scroll_/.test(b.point)) fail('Wheel only on the scrollbar points.');
    const n = Math.max(-30, Math.min(30, Math.trunc(Number(b.n) || 0)));
    const r = await ctl({ op: b.act, x: p.x, y: p.y, fw: c.frame.w, fh: c.frame.h, n });
    if (!r.ok) fail(r.error); return r;
  }
  // ONE keyboard shortcuts (Thomas 2026-11-23). Only these keys; Ctrl+F4 (jump to 16:10) is left out on purpose: in many
  // Windows programs Ctrl+F4 closes a window. Time/day keys act on ONE as a whole, chain keys on the active option chain.
  if (b.act === 'key') {
    const KEYS = { ctrl_f1: '^{F1}', f1: '{F1}', shift_f1: '+{F1}', f2: '{F2}', f3: '{F3}', f4: '{F4}', shift_f4: '+{F4}',   // Shift+F4 = +30 min (Thomas 2026-11-28)
      ctrl_left: '^{LEFT}', ctrl_right: '^{RIGHT}', up: '{UP}', down: '{DOWN}', pgup: '{PGUP}', pgdn: '{PGDN}',
      ctrl_home: '^{HOME}', ctrl_end: '^{END}' };   // v0.24.1 (Thomas 2026-11-25): highest / lowest strike of all chains
    let k = KEYS[b.key]; if (!k) fail(`Key "${b.key}" is not allowed.`);
    // ↑/↓ bursts in one helper call (v0.24.0): SendKeys repeat syntax {DOWN 40}. Max 60, only the arrow keys.
    const n = Math.max(1, Math.min(60, Math.trunc(Number(b.n) || 1)));
    if (n > 1) { if (b.key !== 'up' && b.key !== 'down') fail('Repeat only for ↑ / ↓.'); k = `{${b.key.toUpperCase()} ${n}}`; }
    const r = await ctl({ op: 'keys', keys: k }, 15000); if (!r.ok) fail(r.error); return { ok: true, key: b.key, n };
  }
  if (b.act === 'date') {
    const g = dateGuard(b.date); if (!g.ok) fail(`${b.date} not sent to ONE: ${g.why}`);
    const p = c.points.date_field; if (!p) fail('Control point "date_field" is not set.');
    const [y, m, d] = b.date.split('-'), txt = c.dateFmt === 'MM/DD/YYYY' ? `${m}/${d}/${y}` : c.dateFmt === 'YYYY-MM-DD' ? b.date : `${d}.${m}.${y}`;
    let r = await ctl({ op: 'click', x: p.x, y: p.y, fw: c.frame.w, fh: c.frame.h }); if (!r.ok) fail(r.error);
    r = await ctl({ op: 'keys', keys: '{HOME}' }); if (!r.ok) fail(r.error);  // ONE's date field edits day / month / year parts: Home = day part (Thomas 2026-11-23)
    r = await ctl({ op: 'keys', keys: txt.replace(/[+^%~(){}[\]]/g, '') }); if (!r.ok) fail(r.error);
    r = await ctl({ op: 'keys', keys: '{ENTER}' }); if (!r.ok) fail(r.error);
    return { ok: true, typed: txt };
  }
  fail('Unknown action');
};
// Keep the PC awake during a capture run (v0.24.0). The first overnight run stopped at 01:09 on 2026-11-24: the display
// turned off after 15 min idle and Windows went to sleep (Kernel-Power 42). A hidden PowerShell holds
// SetThreadExecutionState(CONTINUOUS | SYSTEM_REQUIRED | DISPLAY_REQUIRED) until the run ends or this server stops
// (it watches the server's PID, so a killed server never leaves the PC awake for ever). No administrator rights needed.
let awake = null;
function keepAwake(on) {
  if (on && !awake) {
    const ps = `Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[void][W.P]::SetThreadExecutionState([uint32]2147483651)
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 20 }`;
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' });
    p.on('exit', () => { if (awake === p) awake = null; }); awake = p;
  } else if (!on && awake) { awake.kill(); awake = null; }
  return { ok: true, on: !!awake };
}
process.on('exit', () => { if (awake) awake.kill(); });
routes['POST /api/keep-awake'] = (q, b) => keepAwake(!!(b && b.on));
routes['GET /api/keep-awake'] = () => ({ ok: true, on: !!awake });
// Screens off during a run (v0.24.1, Thomas 2026-11-24): DDC/CI power mode (VCP 0xD6: 4 = standby, 1 = on) on every
// monitor. Tested: all 4 monitors went black and came back, Windows kept seeing 4 monitors and ONE kept its position.
// Brightness/contrast 0 was too bright and R/G/B gain 0 left them greenish. Windows itself never turns them back on.
let screensOff = false;
function screens(off) {
  return new Promise(ok => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'scripts', 'ddc.ps1'), '-Set', `0xD6=${off ? 4 : 1}`], { windowsHide: true });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('exit', c => { screensOff = off; ok({ ok: c === 0, off, out: out.trim() }); });
    p.on('error', e => ok({ ok: false, off: screensOff, out: e.message }));
  });
}
process.on('exit', () => { if (screensOff) spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'scripts', 'ddc.ps1'), '-Set', '0xD6=1'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref(); });
routes['POST /api/screens'] = (q, b) => screens(!!(b && b.off));
routes['POST /api/autotest-quotes'] = (q, b) => {
  const d = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required');
  const st = db.prepare(`INSERT INTO autotest_quotes (one_date, slot, expiry, strike, bid, ask, created_at) VALUES (?, '09:45', ?, ?, ?, ?, ?)
    ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, created_at = excluded.created_at`);
  let n = 0; const t = now();
  // replace: expiries whose earlier prices came from the wrong chain of a pair -> all of that day's prices go first.
  for (const e of b.replace || []) db.prepare(`DELETE FROM autotest_quotes WHERE one_date = ? AND expiry = ?`).run(d, dateOrEmpty(e, 'expiry'));
  for (const x of b.dups || []) db.prepare(`INSERT INTO autotest_dups (one_date, expiry, chain, state, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(one_date, expiry) DO UPDATE SET chain = excluded.chain, state = excluded.state, at = excluded.at`).run(d, dateOrEmpty(x.expiry, 'expiry'), x.chain ? 1 : 0, x.state === 'checked' ? 'checked' : 'unchecked', t);
  for (const r of b.rows || []) { const e = dateOrEmpty(r.expiry, 'expiry'), k = priceOrEmpty(r.strike, 'strike'), bi = priceOrEmpty(r.bid, 'bid'), a = priceOrEmpty(r.ask, 'ask'); if (!e || !k || a === '') continue; st.run(d, e, k, bi, a, t); n++; }
  return { ok: true, saved: n };
};
// ---------- automatic CALL capture run (Thomas 2026-11-23: option A, all trading days 2019-01-22 .. newest allowed) ----------
// Own tables: hand-checked calendar prices in "quotes" are never touched. call_auto_days = one row per finished / failed day.
db.exec(`CREATE TABLE IF NOT EXISTS call_auto (one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT, spy TEXT, created_at TEXT, PRIMARY KEY (one_date, slot, expiry, strike));
CREATE TABLE IF NOT EXISTS call_auto_dups (one_date TEXT NOT NULL, expiry TEXT NOT NULL, chain INTEGER, state TEXT, at TEXT, PRIMARY KEY (one_date, expiry));
CREATE TABLE IF NOT EXISTS call_auto_days (one_date TEXT PRIMARY KEY, state TEXT NOT NULL, saved INTEGER, note TEXT, at TEXT);`);
// v0.24.2 (Thomas 2026-11-26): a recapture day can ask for monthlies beyond 65 DTE (rolled covered calls sit at 66-95 DTE).
if (!db.prepare(`SELECT 1 FROM pragma_table_info('call_auto_days') WHERE name = 'max_dte'`).get()) db.exec('ALTER TABLE call_auto_days ADD COLUMN max_dte INTEGER');
// v0.24.4: and strike limits beyond SPY -5 % .. +X % (calendar ATM rows after a strong rally or crash).
if (!db.prepare(`SELECT 1 FROM pragma_table_info('call_auto_days') WHERE name = 'min_k'`).get()) db.exec('ALTER TABLE call_auto_days ADD COLUMN min_k INTEGER');
if (!db.prepare(`SELECT 1 FROM pragma_table_info('call_auto_days') WHERE name = 'max_k'`).get()) db.exec('ALTER TABLE call_auto_days ADD COLUMN max_k INTEGER');
// v0.24.3 (Thomas 2026-11-26): Calendar and Bull Call pages read hand-checked "quotes" first and fall back to the automatic
// run's call_auto (src 'a'); quotes itself stays untouched. bid > ask from the run is switched (same rule as the app).
db.exec(`DROP VIEW IF EXISTS quotes_all; CREATE VIEW quotes_all AS
  SELECT one_date, slot, expiry, strike, bid, ask, 'h' AS src FROM quotes
  UNION ALL SELECT a.one_date, a.slot, a.expiry, a.strike,
    CASE WHEN CAST(a.bid AS REAL) > CAST(a.ask AS REAL) THEN a.ask ELSE a.bid END,
    CASE WHEN CAST(a.bid AS REAL) > CAST(a.ask AS REAL) THEN a.bid ELSE a.ask END, 'a'
  FROM call_auto a WHERE NOT EXISTS (SELECT 1 FROM quotes h WHERE h.one_date = a.one_date AND h.slot = a.slot AND h.expiry = a.expiry AND h.strike = a.strike);`);
const AUTO_FIRST = '2019-01-22';
const VIX = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'vix_daily.json'), 'utf8')); } catch { return []; } })();
function storeQuotes(tq, td, b) {
  const d = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required'), t = now(), spy = b.spy == null ? null : String(b.spy);
  for (const e of b.replace || []) db.prepare(`DELETE FROM ${tq} WHERE one_date = ? AND expiry = ?`).run(d, dateOrEmpty(e, 'expiry'));
  for (const x of b.dups || []) db.prepare(`INSERT INTO ${td} (one_date, expiry, chain, state, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(one_date, expiry) DO UPDATE SET chain = excluded.chain, state = excluded.state, at = excluded.at`).run(d, dateOrEmpty(x.expiry, 'expiry'), x.chain ? 1 : 0, x.state === 'checked' ? 'checked' : 'unchecked', t);
  const st = tq === 'call_auto' || tq === 'weekly_auto'   // weekly_auto: v0.25.0
    ? db.prepare(`INSERT INTO ${tq} (one_date, slot, expiry, strike, bid, ask, spy, created_at) VALUES (?, '09:45', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, spy = excluded.spy, created_at = excluded.created_at`)
    : null;
  let n = 0;
  for (const r of b.rows || []) { const e = dateOrEmpty(r.expiry, 'expiry'), k = priceOrEmpty(r.strike, 'strike'), bi = priceOrEmpty(r.bid, 'bid'), a = priceOrEmpty(r.ask, 'ask'); if (!e || !k || a === '') continue; st.run(d, e, k, bi, a, spy, t); n++; }
  return { ok: true, saved: n };
}
routes['POST /api/autorun-quotes'] = (q, b) => { const g = dateGuard(b.one_date); if (!g.ok) fail(`${b.one_date}: ${g.why}`); return storeQuotes('call_auto', 'call_auto_dups', b); };
routes['GET /api/autorun-dups'] = q => { const out = {}; for (const r of db.prepare('SELECT expiry, chain, state FROM call_auto_dups WHERE one_date = ?').all(dateOrEmpty(q.get('d'), 'day'))) out[r.expiry] = { chain: r.chain, state: r.state }; return out; };
routes['POST /api/autorun-day'] = (q, b) => {
  const d = dateOrEmpty(b.one_date, 'day') || fail('day is required'), st = b.state === 'done' ? 'done' : b.state === 'open' ? 'open' : 'failed';
  if (st === 'open') { db.prepare('DELETE FROM call_auto_days WHERE one_date = ?').run(d); return { ok: true }; }
  const mx = Number(b.max_dte) > 65 ? Math.min(400, Math.round(Number(b.max_dte))) : null;   // kept when not sent
  const mk = Number(b.min_k) > 0 ? Math.round(Number(b.min_k)) : null, xk = Number(b.max_k) > 0 ? Math.round(Number(b.max_k)) : null;   // kept when not sent
  const gaps = st === 'done' ? calendarGaps(d) : [], st2 = gaps.length ? 'failed' : st, note2 = (gaps.length ? 'Done, but ' + gaps.join('; ') + ' | ' : '') + String(b.note || '');
  db.prepare(`INSERT INTO call_auto_days (one_date, state, saved, note, at, max_dte, min_k, max_k) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(one_date) DO UPDATE SET state = excluded.state, saved = excluded.saved, note = excluded.note, at = excluded.at, max_dte = COALESCE(excluded.max_dte, call_auto_days.max_dte), min_k = COALESCE(excluded.min_k, call_auto_days.min_k), max_k = COALESCE(excluded.max_k, call_auto_days.max_k)`)
    .run(d, st2, Number(b.saved) || 0, note2.slice(0, 500), now(), mx, mk, xk);
  return { ok: true, state: st2, missing: gaps };
};
// Done only when every Calendar trade open that day has its strikes in BOTH expiries (Thomas 2026-11-27: 2026-11-20 was
// marked done although the expiring short chain was never on screen). Same rows as the green day dot: the 7 strikes plus
// the extra $5 rows above ATM stored on the entry day.
function calendarGaps(d) {
  const out = [];  // prices read exactly as the Calendar page reads them (strike-view quotes)
  for (const t of Object.values(byDate)) {
    if (!(t.entry_date <= d && d <= t.short_exp)) continue;
    let v; try { v = routes['GET /api/strike-view'](new URLSearchParams('d=' + t.entry_date)); } catch (e) { continue; }
    if (!v || v.needEntry) continue;
    const se = v.row.short_exp, le = v.row.long_exp, at = day => (exp, K) => { const r = ((v.quotes[day] || {})[exp] || {})[K]; return r && r[0] !== '' && r[0] != null && r[1] !== '' && r[1] != null; }, entryHas = at(t.entry_date), has = at(d);
    const ks = [...v.strikes, ...(v.xstrikes || []).filter(K => K > v.k5 && entryHas(se, K) && entryHas(le, K))];
    for (const exp of [se, le]) { const miss = ks.filter(K => !has(exp, K)); if (miss.length) out.push(`Calendar ${t.entry_date}: ${exp}${exp === d ? ' (expiry day, hand capture)' : ''} misses ${miss.length === 1 ? miss[0] : miss[0] + '–' + miss[miss.length - 1] + ' (' + miss.length + ')'}`); }
  }
  return out;
}
// All trading days AUTO_FIRST .. newest allowed with their state, plus VIX close of the trading day BEFORE (known at 09:45).
routes['GET /api/autorun-status'] = () => {
  const last = newestAllowed(), st = {}; for (const r of db.prepare('SELECT one_date, state, saved, note, max_dte, min_k, max_k FROM call_auto_days').all()) st[r.one_date] = r;
  const vix = {}; for (const x of VIX) vix[x.d] = x.c;
  const days = []; let prevVix = null, prevClose = null;
  for (let d = dayShift(AUTO_FIRST, -10); d <= last; d = dayShift(d, 1)) {
    if (!isTradingDay(d)) continue;
    if (d >= AUTO_FIRST) { const r = st[d]; days.push({ d, state: r ? r.state : 'open', saved: r ? r.saved : 0, note: r ? r.note : '', maxDte: r && r.max_dte ? r.max_dte : 65, minK: r && r.min_k ? r.min_k : null, maxK: r && r.max_k ? r.max_k : null, vix: prevVix, pc: prevClose }); }
    if (vix[d] != null) prevVix = vix[d];
    if (SPY_CLOSE[d] != null) prevClose = Math.round(SPY_CLOSE[d] * 100) / 100;
  }
  return { first: AUTO_FIRST, last, days };
};
// ---------- weekly Friday run (Thomas 2026-11-27, v0.25.0) ----------
// Weekly calendars (1-2 / 2-3 / 3-4 weeks) and the Friday roll of the monthly calendar / bull call. Day = the last trading
// day of each week (Friday, Thursday when Friday is a holiday). Per day: the end-of-week expiries 0..4 weeks out, and on a
// monthly expiry day also the next two monthlies (the roll's short and long leg). OWN tables weekly_auto*: quotes and
// call_auto (the 2/3-month calendar and the 2-month bull call data) are never written by this run (Thomas: keep them safe).
db.exec(`CREATE TABLE IF NOT EXISTS weekly_auto (one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT, spy TEXT, created_at TEXT, PRIMARY KEY (one_date, slot, expiry, strike));
CREATE TABLE IF NOT EXISTS weekly_auto_dups (one_date TEXT NOT NULL, expiry TEXT NOT NULL, chain INTEGER, state TEXT, at TEXT, PRIMARY KEY (one_date, expiry));
CREATE TABLE IF NOT EXISTS weekly_auto_days (one_date TEXT PRIMARY KEY, state TEXT NOT NULL, saved INTEGER, note TEXT, at TEXT);`);
const WK_FIRST = '2019-01-18';   // the Friday before the first Monday entry (2019-01-22): first Friday roll
const weekEnd = d => { if (!isTradingDay(d)) return false; for (let x = dayShift(d, 1); new Date(x + 'T12:00:00Z').getUTCDay() <= 5 && new Date(x + 'T12:00:00Z').getUTCDay() > 0; x = dayShift(x, 1)) if (isTradingDay(x)) return false; return true; };
routes['POST /api/wkrun-quotes'] = (q, b) => { const g = dateGuard(b.one_date); if (!g.ok) fail(`${b.one_date}: ${g.why}`); return storeQuotes('weekly_auto', 'weekly_auto_dups', b); };
routes['GET /api/wkrun-dups'] = q => { const out = {}; for (const r of db.prepare('SELECT expiry, chain, state FROM weekly_auto_dups WHERE one_date = ?').all(dateOrEmpty(q.get('d'), 'day'))) out[r.expiry] = { chain: r.chain, state: r.state }; return out; };
routes['POST /api/wkrun-day'] = (q, b) => {
  const d = dateOrEmpty(b.one_date, 'day') || fail('day is required'), st = b.state === 'done' ? 'done' : b.state === 'open' ? 'open' : 'failed';
  if (st === 'open') { db.prepare('DELETE FROM weekly_auto_days WHERE one_date = ?').run(d); return { ok: true }; }
  db.prepare(`INSERT INTO weekly_auto_days (one_date, state, saved, note, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(one_date) DO UPDATE SET state = excluded.state, saved = excluded.saved, note = excluded.note, at = excluded.at`)
    .run(d, st, Number(b.saved) || 0, String(b.note || '').slice(0, 500), now());
  return { ok: true, state: st, missing: [] };
};
routes['GET /api/wkrun-status'] = () => {
  const last = newestAllowed(), st = {}; for (const r of db.prepare('SELECT one_date, state, saved, note FROM weekly_auto_days').all()) st[r.one_date] = r;
  const vix = {}; for (const x of VIX) vix[x.d] = x.c;
  const days = []; let prevVix = null, prevClose = null, first = null;
  for (let d = dayShift(AUTO_FIRST, -10); d <= last; d = dayShift(d, 1)) {
    if (!isTradingDay(d)) continue;
    if (d >= WK_FIRST && weekEnd(d)) { first = first || d; const r = st[d]; days.push({ d, state: r ? r.state : 'open', saved: r ? r.saved : 0, note: r ? r.note : '', maxDte: 65, minK: null, maxK: null, vix: prevVix, pc: prevClose }); }
    if (vix[d] != null) prevVix = vix[d];
    if (SPY_CLOSE[d] != null) prevClose = Math.round(SPY_CLOSE[d] * 100) / 100;
  }
  return { first, last: days.length ? days[days.length - 1].d : last, days };
};
// ---------- LEAPS short-put run (Thomas 2026-11-28, v0.26.0) ----------
// Sell a SPY put with 300+ days to expiry for a set premium, buy it back at e.g. 50 %, sell the next one at that moment.
// Per trading day ONE is read at ONE time: the start of SPY's 5-minute bar that made the day's HIGH (the short put is
// cheapest there, so a buyback target hits there first). First (09:30) / last bar of the day -> the neighbour bar
// (09:35 / 15:50), flagged. The very first day of the run: 09:45. Times from Massive 5-minute bars (lib/spy_hilo_5m.json,
// built by active/spy-calendar/supporting/analysis/spy_hilo_fetch.cjs). PUT screen, every expiry with 300+ days left,
// strikes SPY -45 % .. ATM, bid / ask / delta. OWN tables leaps_auto*: nothing else is written by this run.
db.exec(`CREATE TABLE IF NOT EXISTS leaps_auto (one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT, delta TEXT, spy TEXT, created_at TEXT, PRIMARY KEY (one_date, slot, expiry, strike));
CREATE TABLE IF NOT EXISTS leaps_auto_dups (one_date TEXT NOT NULL, expiry TEXT NOT NULL, chain INTEGER, state TEXT, at TEXT, PRIMARY KEY (one_date, expiry));
CREATE TABLE IF NOT EXISTS leaps_auto_days (one_date TEXT PRIMARY KEY, state TEXT NOT NULL, saved INTEGER, note TEXT, at TEXT, slot TEXT);
CREATE TABLE IF NOT EXISTS leaps_auto_mdays (one_date TEXT PRIMARY KEY, state TEXT NOT NULL, saved INTEGER, note TEXT, at TEXT, slot TEXT);`);
// Monthly set (Thomas 2026-11-28): first trading day after each monthly expiry (3rd Friday, Thursday if that is a holiday),
// always 09:45. Own day table, so the high-bar runs (weekly highs / all days) later still capture these days at their own slot.
const lpTbl = b => (b === 'm' ? 'leaps_auto_mdays' : 'leaps_auto_days');
function lpMonthDays(last) { const out = new Set(); for (let y = 2019; y <= +last.slice(0, 4); y++) for (let m = 1; m <= 12; m++) {
  const f = new Date(Date.UTC(y, m - 1, 1, 12)); f.setUTCDate(1 + ((5 - f.getUTCDay() + 7) % 7) + 14); let e = f.toISOString().slice(0, 10);
  if (!isTradingDay(e)) e = dayShift(e, -1); let d = dayShift(e, 1); while (!isTradingDay(d)) d = dayShift(d, 1); out.add(d); } return out; }
const LP_FIRST = '2019-01-22';
const HILO = (() => { try { const m = {}; for (const x of JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'spy_hilo_5m.json'), 'utf8'))) m[x.d] = x; return m; } catch { return {}; } })();
const lpSlot = d => d === LP_FIRST ? { slot: '09:45', why: 'first day' } : HILO[d] ? { slot: HILO[d].hUse, why: HILO[d].hiShift ? `high in the ${HILO[d].hT} bar, read at ${HILO[d].hUse}` : '' } : { slot: '09:45', why: 'no 5-minute bars: 09:45' };
routes['POST /api/lprun-quotes'] = (q, b) => {
  const g = dateGuard(b.one_date); if (!g.ok) fail(`${b.one_date}: ${g.why}`);
  const d = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required'), slot = /^\d\d:\d\d$/.test(b.slot || '') ? b.slot : fail('Slot must be HH:MM'), t = now(), spy = b.spy == null ? null : String(b.spy);
  for (const e of b.replace || []) db.prepare('DELETE FROM leaps_auto WHERE one_date = ? AND slot = ? AND expiry = ?').run(d, slot, dateOrEmpty(e, 'expiry'));
  for (const x of b.dups || []) db.prepare(`INSERT INTO leaps_auto_dups (one_date, expiry, chain, state, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(one_date, expiry) DO UPDATE SET chain = excluded.chain, state = excluded.state, at = excluded.at`).run(d, dateOrEmpty(x.expiry, 'expiry'), x.chain ? 1 : 0, x.state === 'checked' ? 'checked' : 'unchecked', t);
  const st = db.prepare(`INSERT INTO leaps_auto (one_date, slot, expiry, strike, bid, ask, delta, spy, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, delta = COALESCE(excluded.delta, leaps_auto.delta), spy = excluded.spy, created_at = excluded.created_at`);
  let n = 0;
  for (const r of b.rows || []) { const e = dateOrEmpty(r.expiry, 'expiry'), k = priceOrEmpty(r.strike, 'strike'), bi = priceOrEmpty(r.bid, 'bid'), a = priceOrEmpty(r.ask, 'ask');
    const dl = /^-?\d{1,3}(\.\d{1,4})?$|^-?\.\d{1,4}$/.test(String(r.delta || '')) ? String(r.delta) : null;   // as ONE shows it (0.15 or 15.2)
    if (!e || !k || a === '') continue; st.run(d, slot, e, k, bi, a, dl, spy, t); n++; }
  return { ok: true, saved: n };
};
routes['GET /api/lprun-dups'] = q => { const out = {}; for (const r of db.prepare('SELECT expiry, chain, state FROM leaps_auto_dups WHERE one_date = ?').all(dateOrEmpty(q.get('d'), 'day'))) out[r.expiry] = { chain: r.chain, state: r.state }; return out; };
routes['POST /api/lprun-day'] = (q, b) => {
  const d = dateOrEmpty(b.one_date, 'day') || fail('day is required'), st = b.state === 'done' ? 'done' : b.state === 'open' ? 'open' : 'failed', T = lpTbl(b.set);
  if (st === 'open') { db.prepare(`DELETE FROM ${T} WHERE one_date = ?`).run(d); return { ok: true }; }
  db.prepare(`INSERT INTO ${T} (one_date, state, saved, note, at, slot) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(one_date) DO UPDATE SET state = excluded.state, saved = excluded.saved, note = excluded.note, at = excluded.at, slot = excluded.slot`)
    .run(d, st, Number(b.saved) || 0, String(b.note || '').slice(0, 500), now(), b.set === 'm' ? '09:45' : lpSlot(d).slot);
  return { ok: true, state: st, missing: [] };
};
// Weekly highs first (Thomas 2026-11-28): per Mon–Fri week the day with the highest 5-minute high (cheapest puts =
// best buy-back read), plus the first day. A week without 5-minute bars takes its last trading day. Other days fill up later.
const wkMon = d => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
function lpWeekDays(days) { const best = {}; for (const d of days) { const w = wkMon(d), h = HILO[d] ? HILO[d].h : -1, b = best[w];
  if (!b || h > b.h || (h === b.h && h < 0)) best[w] = { d, h }; } return new Set([LP_FIRST, ...Object.values(best).map(x => x.d)]); }
// Debug picture (2026-11-28): the frame a failed clean check saw, so Claude can look at it (DATAdebug, newest 20 kept).
routes['POST /api/debug-frame'] = (q, b) => { const m = /^data:image\/jpeg;base64,(.+)$/.exec(b.jpg || ''); if (!m) fail('jpg missing');
  const dir = path.join(DATA, 'debug'); fs.mkdirSync(dir, { recursive: true }); const name = `${stamp()}_${String(b.why || '').replace(/[^a-z0-9]+/gi, '_').slice(0, 60)}.jpg`;
  fs.writeFileSync(path.join(dir, name), Buffer.from(m[1], 'base64')); const all = fs.readdirSync(dir).sort(); for (const x of all.slice(0, Math.max(0, all.length - 20))) fs.unlinkSync(path.join(dir, x));
  return { ok: true, name }; };
routes['GET /api/lprun-status'] = q => {
  const set = ['m', 'w', 'a'].includes(q.get('set')) ? q.get('set') : 'a';
  const last = newestAllowed(), st = {}; for (const r of db.prepare(`SELECT one_date, state, saved, note FROM ${lpTbl(set)}`).all()) st[r.one_date] = r;
  const vix = {}; for (const x of VIX) vix[x.d] = x.c;
  const days = []; let prevVix = null, prevClose = null;
  for (let d = dayShift(LP_FIRST, -10); d <= last; d = dayShift(d, 1)) {
    if (!isTradingDay(d)) continue;
    if (d >= LP_FIRST) { const r = st[d], s = lpSlot(d); days.push({ d, state: r ? r.state : 'open', saved: r ? r.saved : 0, note: r ? r.note : '', slot: s.slot, slotWhy: s.why, maxDte: 65, minK: null, maxK: null, vix: prevVix, pc: prevClose }); }
    if (vix[d] != null) prevVix = vix[d];
    if (SPY_CLOSE[d] != null) prevClose = Math.round(SPY_CLOSE[d] * 100) / 100;
  }
  if (set === 'm') { const md = lpMonthDays(last); const ds = days.filter(x => md.has(x.d)).map(x => ({ ...x, slot: '09:45', slotWhy: 'first day after the monthly expiry' }));
    return { first: LP_FIRST, last, days: ds, set, hilo: Object.keys(HILO).length }; }
  const wk = lpWeekDays(days.map(x => x.d)); for (const x of days) if (wk.has(x.d)) { x.wk = true; if (x.d !== LP_FIRST) x.slotWhy = (x.slotWhy ? x.slotWhy + ', ' : '') + 'high of the week'; }
  return { first: LP_FIRST, last, days: set === 'w' ? days.filter(x => x.wk) : days, set, hilo: Object.keys(HILO).length };
};
// ---------- RUT put run (RUT Strangle v0.1.0, Thomas 2026-11-30) ----------
// Short strangle on RUT (index, European, cash-settled): puts first, calls later with the same run on the CALL screen.
// Slots per Mon–Fri week (each with its own done / failed state; slots that fall on the same day + time are read once):
//   entry = Wednesday 09:45 ET (Thursday when Wednesday is a holiday; else the next trading day of that week)
//   fri   = last trading day of the week (Friday, Thursday when Friday is a holiday), 09:45 ET
//   hi    = start of the 5-minute bar that made the WEEK's high (short puts cheapest: profit target)
//   lo    = start of the 5-minute bar that made the WEEK's low (short puts dearest: stop loss)
// hi / lo times from lib/rut_hilo_5m.json (scripts/data/hilo_fetch.js): IWM 5-minute bars, because Massive's I:RUT is not
// in our plan (403). SPY rules kept: a high/low in the 09:30 / 15:55 bar is read at 09:35 / 15:50; half days end at 12:55
// (read at 12:50). A week's hi / lo slots are listed only once the whole week is allowed (its last day <= newest allowed).
// Expiries per slot: only end-of-week expiries (last trading day of each week = the PM-settled weekly RUTW) with 0–35 DTE.
// Strikes: from ATM down until the bid is 0.00 or |delta| < 0.5, never below RUT −35 % (the client decides per screen).
// OWN tables rut_put_auto*: nothing else is written by this run.
db.exec(`CREATE TABLE IF NOT EXISTS rut_put_auto (one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT, delta TEXT, rut TEXT, created_at TEXT, PRIMARY KEY (one_date, slot, expiry, strike));
CREATE TABLE IF NOT EXISTS rut_put_auto_dups (one_date TEXT NOT NULL, expiry TEXT NOT NULL, chain INTEGER, state TEXT, at TEXT, PRIMARY KEY (one_date, expiry));
CREATE TABLE IF NOT EXISTS rut_put_auto_days (one_date TEXT NOT NULL, slot TEXT NOT NULL, kinds TEXT, state TEXT NOT NULL, saved INTEGER, note TEXT, at TEXT, PRIMARY KEY (one_date, slot));`);
const RUT_FIRST = '2019-01-02', RUT_MAX_DTE = 35;
const RUT_DAILY = (() => { try { return Object.fromEntries(JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'rut_daily.json'), 'utf8')).map(x => [x.d, x.c])); } catch { return {}; } })();
const RUT_HILO = (() => { try { const m = {}; for (const x of JSON.parse(fs.readFileSync(path.join(__dirname, 'lib', 'rut_hilo_5m.json'), 'utf8'))) m[x.w] = x; return m; } catch { return {}; } })();
const monOf = d => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
const weekTDs = mon => { const out = []; for (let i = 0; i < 5; i++) { const d = dayShift(mon, i); if (isTradingDay(d)) out.push(d); } return out; };
// end-of-week expiries (last trading day of each Mon–Fri week) from d to d + 35 days
function rutExps(d) { const out = []; for (let m = monOf(d); m <= dayShift(d, RUT_MAX_DTE); m = dayShift(m, 7)) { const t = weekTDs(m), e = t[t.length - 1]; if (e && e >= d && e <= dayShift(d, RUT_MAX_DTE)) out.push(e); } return out; }
function rutSlots(last) {
  const out = new Map(), add = (d, slot, kind, why) => { if (d < RUT_FIRST || d > last) return; const k = d + ' ' + slot, x = out.get(k);
    if (x) { x.kinds.push(kind); if (why) x.why.push(why); } else out.set(k, { d, slot, kinds: [kind], why: why ? [why] : [] }); };
  for (let m = monOf(RUT_FIRST); m <= last; m = dayShift(m, 7)) {
    const t = weekTDs(m); if (!t.length) continue;
    const entry = t.find(d => d >= dayShift(m, 2));   // Wednesday, else the next trading day of the week
    if (entry) add(entry, '09:45', 'entry', entry !== dayShift(m, 2) ? `Wednesday ${dayShift(m, 2)} closed` : '');
    add(t[t.length - 1], '09:45', 'fri', t[t.length - 1] !== dayShift(m, 4) ? 'Friday closed: Thursday' : '');
    const h = RUT_HILO[m];
    if (t[t.length - 1] > last) continue;   // week not complete yet: its high / low can still move
    if (!h) continue;
    add(h.hi.d, h.hi.use, 'hi', h.hi.shift ? `week high in the ${h.hi.t} bar, read at ${h.hi.use}` : '');
    add(h.lo.d, h.lo.use, 'lo', h.lo.shift ? `week low in the ${h.lo.t} bar, read at ${h.lo.use}` : '');
  }
  return [...out.values()].sort((a, b) => a.d.localeCompare(b.d) || a.slot.localeCompare(b.slot));
}
routes['POST /api/rutrun-quotes'] = (q, b) => {
  const g = dateGuard(b.one_date); if (!g.ok) fail(`${b.one_date}: ${g.why}`);
  const d = dateOrEmpty(b.one_date, 'ONE date') || fail('ONE date is required'), slot = /^\d\d:\d\d$/.test(b.slot || '') ? b.slot : fail('Slot must be HH:MM'), t = now(), rut = b.spy == null ? null : String(b.spy);
  for (const e of b.replace || []) db.prepare('DELETE FROM rut_put_auto WHERE one_date = ? AND slot = ? AND expiry = ?').run(d, slot, dateOrEmpty(e, 'expiry'));
  for (const x of b.dups || []) db.prepare(`INSERT INTO rut_put_auto_dups (one_date, expiry, chain, state, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(one_date, expiry) DO UPDATE SET chain = excluded.chain, state = excluded.state, at = excluded.at`).run(d, dateOrEmpty(x.expiry, 'expiry'), x.chain ? 1 : 0, x.state === 'checked' ? 'checked' : 'unchecked', t);
  const st = db.prepare(`INSERT INTO rut_put_auto (one_date, slot, expiry, strike, bid, ask, delta, rut, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(one_date, slot, expiry, strike) DO UPDATE SET bid = excluded.bid, ask = excluded.ask, delta = COALESCE(excluded.delta, rut_put_auto.delta), rut = excluded.rut, created_at = excluded.created_at`);
  let n = 0;
  for (const r of b.rows || []) { const e = dateOrEmpty(r.expiry, 'expiry'), k = priceOrEmpty(r.strike, 'strike'), bi = priceOrEmpty(r.bid, 'bid'), a = priceOrEmpty(r.ask, 'ask');
    const dl = /^-?\d{1,3}(\.\d{1,4})?$|^-?\.\d{1,4}$/.test(String(r.delta || '')) ? String(r.delta) : null;
    if (!e || !k || a === '') continue; st.run(d, slot, e, k, bi, a, dl, rut, t); n++; }
  return { ok: true, saved: n };
};
routes['GET /api/rutrun-dups'] = q => { const out = {}; for (const r of db.prepare('SELECT expiry, chain, state FROM rut_put_auto_dups WHERE one_date = ?').all(dateOrEmpty(q.get('d'), 'day'))) out[r.expiry] = { chain: r.chain, state: r.state }; return out; };
routes['POST /api/rutrun-day'] = (q, b) => {
  const d = dateOrEmpty(b.one_date, 'day') || fail('day is required'), slot = /^\d\d:\d\d$/.test(b.slot || '') ? b.slot : fail('Slot must be HH:MM');
  const st = b.state === 'done' ? 'done' : b.state === 'open' ? 'open' : 'failed';
  if (st === 'open') { db.prepare('DELETE FROM rut_put_auto_days WHERE one_date = ? AND slot = ?').run(d, slot); return { ok: true }; }
  db.prepare(`INSERT INTO rut_put_auto_days (one_date, slot, kinds, state, saved, note, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(one_date, slot) DO UPDATE SET kinds = excluded.kinds, state = excluded.state, saved = excluded.saved, note = excluded.note, at = excluded.at`)
    .run(d, slot, String(b.kinds || '').slice(0, 40), st, Number(b.saved) || 0, String(b.note || '').slice(0, 500), now());
  return { ok: true, state: st, missing: [] };
};
routes['GET /api/rutrun-status'] = () => {
  const last = newestAllowed(), st = {}; for (const r of db.prepare('SELECT one_date, slot, state, saved, note FROM rut_put_auto_days').all()) st[r.one_date + ' ' + r.slot] = r;
  const vix = {}; for (const x of VIX) vix[x.d] = x.c;
  const prev = {}; { let pv = null, pc = null; for (let d = dayShift(RUT_FIRST, -10); d <= last; d = dayShift(d, 1)) { if (!isTradingDay(d)) continue; prev[d] = { vix: pv, pc }; if (vix[d] != null) pv = vix[d]; if (RUT_DAILY[d] != null) pc = RUT_DAILY[d]; } }
  const days = rutSlots(last).map(x => { const r = st[x.d + ' ' + x.slot], p = prev[x.d] || {};
    return { d: x.d, slot: x.slot, kinds: x.kinds.join('+'), slotWhy: [x.kinds.join(' + '), ...x.why].join(', '), exps: rutExps(x.d), state: r ? r.state : 'open', saved: r ? r.saved : 0, note: r ? r.note : '', vix: p.vix ?? null, pc: p.pc ?? null }; });
  return { first: RUT_FIRST, last, days, hilo: Object.keys(RUT_HILO).length, hiloSrc: 'IWM 5-minute bars (I:RUT not in the Massive plan)', maxDte: RUT_MAX_DTE };
};
// Later (calls): same slots and expiries on ONE's CALL screen, own tables rut_call_auto* (not built yet).

routes['GET /api/autotest-dups'] = q => { const out = {}; for (const r of db.prepare('SELECT expiry, chain, state FROM autotest_dups WHERE one_date = ?').all(dateOrEmpty(q.get('d'), 'day'))) out[r.expiry] = { chain: r.chain, state: r.state }; return out; };
routes['GET /api/autotest-quotes'] = q => ({ rows: db.prepare(`SELECT expiry, CAST(strike AS REAL) k, bid, ask FROM autotest_quotes WHERE one_date = ? ORDER BY expiry, k`).all(dateOrEmpty(q.get('d'), 'day')) });
routes['POST /api/autotest-run'] = (q, b) => { db.prepare('INSERT INTO autotest_runs (at, test, ok, log) VALUES (?, ?, ?, ?)').run(now(), String(b.test || ''), b.ok ? 1 : 0, JSON.stringify(b.log || [])); return { ok: true }; };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const key = `${req.method} ${url.pathname}`;
  try {
    if (routes[key]) {
      const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : null;
      return send(res, 200, await routes[key](url.searchParams, body));
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: `No route ${key}` });
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    serveStatic(res, url.pathname);
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    send(res, e instanceof UserError ? 400 : 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`RUT Strangle ${version()}  http://localhost:${PORT}`);
  console.log(`Data: ${DATA}`);
});
