// SPY Calendar, third page (Thomas 2026-11-21): bull call debit spread.
// Rule: buy call K, sell call K+10, both on the calendar's short expiry (2nd monthly, ~2 months out). Entry 09:45 on the
// calendar entry day; K ($5 steps) = the debit closest to $5.00 without going over (bid/ask). Exit 09:45 on expiry day
// (0 DTE), no profit target. The spread is never touched in between, so per trade only two days count: entry and exit.
// Prices come from the price store (filled by the calendar captures). Where strikes are missing, Read ONE adds them:
// same reading and checks as the Strikes page (date + time + ticker + DTE must match, else a modal), every visible strike saved.
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const OCR = window.ONEOCR;
const MIN_OK = 0.75, WIDTH = 10, MAX_DEBIT = 5;
const CHAINS = ['short', 'long', 'c3', 'c4', 'c5'];
const REQUIRED = ['date_time', 'ticker', 'spy', 'strike', 'short_exp', 'short_bid', 'short_ask', 'long_exp', 'long_bid', 'long_ask'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = d => `${d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}`;
const S = { trades: [], sel: null, view: null, day: 'entry', basis: 'ba', q: '', stream: null, zones: null, frame: null, busy: false, cap: null, all: {} };
const store = { get(k, d) { try { const v = localStorage.getItem('spycal.bcs.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('spycal.bcs.' + k, JSON.stringify(v)); } catch {} } };
try { const v = localStorage.getItem('spycal.skin') || ''; if (v) document.documentElement.dataset.skin = v; } catch {}

function addDays(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
function easterOf(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451); return `${y}-${String(Math.floor((h + l - 7 * m + 114) / 31)).padStart(2, '0')}-${String(((h + l - 7 * m + 114) % 31) + 1).padStart(2, '0')}`; }
function monthlyOf(y, m) { const dow = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay(); let s = `${y}-${String(m).padStart(2, '0')}-${String(((5 - dow + 7) % 7) + 15).padStart(2, '0')}`; if (s === addDays(easterOf(y), -2) || (y >= 2022 && m === 6 && s.endsWith('-19'))) s = addDays(s, -1); return s; }
const isMonthly = s => !!s && monthlyOf(+s.slice(0, 4), +s.slice(5, 7)) === s;
const dte = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const f2 = v => (v === '' || v == null || isNaN(v) ? '' : (+v).toFixed(2));
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const isWeekly = s => /^[^A-Za-z0-9]*W(?:EEKLY|KLY|K)?(?![A-Za-z])/i.test(String(s || '').trim());
const dteOf = s => { const m = String(s || '').match(/\(\s*(\d{1,4})\s*\)/); return m ? +m[1] : null; };
const cleanTicker = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
const md = (b, a) => (b + a) / 2;
function sellPx(b, a) { return S.basis === 'ba' ? b : S.basis === 'mm' ? (b + md(b, a)) / 2 : md(b, a); }
function buyPx(b, a) { return S.basis === 'ba' ? a : S.basis === 'mm' ? (md(b, a) + a) / 2 : md(b, a); }
async function api(path, opts = {}) {
  const init = opts.body !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : { method: 'GET' };
  const r = await fetch(path, init), data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status} ${r.statusText}`);
  return data;
}
let msgTimer = null;
function say(text, kind = 'info', ms = 6000) { const m = $('msg'); m.className = `msgbar wrap ${kind}`; m.textContent = text; m.hidden = false; clearTimeout(msgTimer); if (ms) msgTimer = setTimeout(() => { m.hidden = true; }, ms); }

// ---------- the spread of one trade ----------
const mapOf = chain => Object.fromEntries((chain || []).map(x => [x.k, { b: +x.bid, a: +x.ask, assumed: !!x.assumed, auto: !!x.auto }]));
// Entry: K = largest bid/ask debit <= $5 (K and K+10 stored). Exit: the same K / K+10 on expiry day.
function evalTrade(v) {
  if (!v || v.needEntry) return { status: 'noentry' };
  const se = v.row.short_exp, open = se > (v.last || todayISO());
  const E = mapOf(v.entry.chain), X = mapOf(v.exit.chain), ks = Object.keys(E).map(Number).sort((a, b) => a - b), spy = +v.entry.spy || +v.row.spy_entry;
  let best = null, pairs = [];
  // Every stored strike counts: $1 steps where ONE lists them (Thomas 2026-11-21), else $5. A strike listed at entry stays
  // listed until expiry, so a strike missing on the exit day is only off screen: it needs a read, never an estimate.
  for (const k of ks) if (E[k + WIDTH]) { const d = E[k].a - E[k + WIDTH].b; pairs.push({ k, d }); if (d > 0 && d <= MAX_DEBIT && (!best || d > best.d)) best = { k, d }; }
  const r = { se, open, spy, pairs, best, E, X };
  if (!ks.length) { r.status = 'entry'; r.need = spy > 0 ? `Entry chain ${dmy(se)} not stored. Put strikes from about ${round5(spy)} to ${round5(spy) + 30} on screen.` : `Nothing stored yet. Set ONE to the entry day 09:45 with the ${dmy(se)} chain, strikes from the money up to about +30, and Read ONE.`; return r; }
  if (!best) {
    const hi = ks[ks.length - 1], lowAllAbove = pairs.length && pairs.every(p => p.d > MAX_DEBIT);
    r.status = 'entry';
    r.need = lowAllAbove || !pairs.length ? `No pair at or under $${MAX_DEBIT.toFixed(2)}: higher strikes needed. Stored up to ${hi}; put strikes ${hi - 10} to ${Math.max(hi + 20, round5(spy) + 30)} on screen.` : `No pair found. Stored ${ks[0]}–${hi}.`;
    return r;
  }
  // Closest to $5 is only proven when the next lower pair (one strike step down) is stored and costs more than $5.
  // next lower stored pair: $1 below, or the $5 strike below when ONE lists nothing in between (thinned chain)
  const lower = pairs.filter(p => p.k < best.k).pop(), proven = E[best.k - 1] != null || (lower && (best.k - lower.k === 1 || (lower.k % 5 === 0 && best.k - lower.k <= 5)));  // strike just below stored: any lower pair costs more (its K+10 may simply not be listed)
  if (!proven) { r.status = 'entry'; r.need = `Pair ${best.k}/${best.k + WIDTH} costs ${best.d.toFixed(2)}; the strike just below (${best.k - 1}) is not stored on the entry day, so a pair closer to ${MAX_DEBIT.toFixed(2)} may exist. Read the entry day with ${best.k - 6} to ${best.k} on screen.`; return r; }
  if (open) { r.status = 'open'; return r; }
  r.miss = [best.k, best.k + WIDTH].filter(k => !X[k]);
  if (r.miss.length) { r.status = 'exit'; r.need = `Exit day ${dmy(se)}: strike ${r.miss.join(' and ')} not stored. Put ${best.k} and ${best.k + WIDTH} on screen.`; return r; }
  r.status = 'ok'; return r;
}
const round5 = x => Math.round(x / 5) * 5;
function pnl(r) {  // in the selected price basis: debit = buy K − sell K+10, value = sell K − buy back K+10
  if (!r || !r.best) return null;
  const e1 = r.E[r.best.k], e2 = r.E[r.best.k + WIDTH], d = buyPx(e1.b, e1.a) - sellPx(e2.b, e2.a);
  const x1 = r.X[r.best.k], x2 = r.X[r.best.k + WIDTH];
  if (!x1 || !x2) return { d };
  const v = sellPx(x1.b, x1.a) - buyPx(x2.b, x2.a);
  return { d, v, p: (v - d) * 100 };
}

// ---------- loading ----------
async function loadState() {
  const st = await api('/api/state');
  Object.assign(S, { holidays: st.holidays || {}, zones: st.zones, frame: st.frame, version: st.version, trades: st.trades });
  if (!S.trades.some(t => t.entry_date === S.sel)) S.sel = store.get('sel', null);
  if (!S.trades.some(t => t.entry_date === S.sel)) S.sel = (S.trades[0] || {}).entry_date;
}
async function loadView() { S.view = await api('/api/bcs-view?d=' + encodeURIComponent(S.sel)); S.all[S.sel] = S.view;
  if (!S.view.entry.spy && !S.view.row.spy_entry) S.view.open = (await api('/api/spy-open?d=' + S.sel).catch(() => ({}))).open; }
async function loadAll() { await Promise.all(S.trades.map(t => api('/api/bcs-view?d=' + t.entry_date).then(v => { S.all[t.entry_date] = v; }).catch(() => {}))); }
async function loadTraining() { OCR.setTraining(await api('/api/training')); }

// ---------- frame source + reading (same as the Strikes page) ----------
async function shareWindow() {
  if (window.ONE_LINK && ONE_LINK.embedded) return ONE_LINK.share();  // inside the frame page: one shared connection
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; renderAll(); return; }
  try { S.stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'window' }, audio: false }); const v = $('vid'); v.srcObject = S.stream; await v.play(); S.stream.getVideoTracks()[0].addEventListener('ended', () => { S.stream = null; renderAll(); }); }
  catch (e) { S.stream = null; say('Sharing was cancelled.', 'info'); }
  renderAll();
}
async function grabFrame() {
  const c = document.createElement('canvas');
  if (S.stream && window.ImageCapture) { try { const bmp = await new ImageCapture(S.stream.getVideoTracks()[0]).grabFrame(); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0); bmp.close && bmp.close(); return c; } catch (e) { /* video element below */ } }
  if (S.stream) { const v = $('vid'); for (let i = 0; i < 40 && !v.videoWidth; i++) await new Promise(r => setTimeout(r, 50)); if (!v.videoWidth) return null; c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c; }
  return null;
}
const zonesReady = () => S.zones && REQUIRED.every(k => S.zones[k]);
const sizeOff = fr => S.frame && (Math.abs(fr.width - S.frame.w) > 2 || Math.abs(fr.height - S.frame.h) > 2);
async function readText(frame, z, issues, profile = 'header') { try { return await OCR.readText(frame, z, profile); } catch (e) { if (!issues.includes(e.message)) issues.push(e.message); return { text: '', score: 0 }; } }
// Every strike row on screen with bid/ask of each visible monthly chain; only cleanly read prices.
function readGrid(frame, chains) {
  const Z = S.zones, cols = {}, use = chains.filter(c => c.date && !isWeekly(c.text) && isMonthly(c.date));
  for (const c of use) cols[c.p] = { bid: OCR.readColumn(frame, Z[c.p + '_bid']), ask: OCR.readColumn(frame, Z[c.p + '_ask']) };
  const out = [];
  for (const s of OCR.readColumn(frame, Z.strike)) {
    const k = OCR.cleanStrike(s.text); if (!k || s.score < MIN_OK) continue;
    const mid = (s.y0 + s.y1) / 2, h = Math.max(4, s.y1 - s.y0), at = rows => { const r = rows.find(x => Math.abs((x.y0 + x.y1) / 2 - mid) <= h * 0.6); const v = r && r.score >= MIN_OK ? OCR.cleanPrice(r.text) : ''; return v !== '' && Number(v) >= 0 ? v : ''; };
    for (const c of use) out.push({ strike: k, expiry: c.date, bid: at(cols[c.p].bid), ask: at(cols[c.p].ask) });
  }
  return out;
}
async function capture() {
  if (S.busy || !S.view || S.view.needEntry) return;
  if (!zonesReady()) return say('Calibrate the OCR zones first, on the capture page.', 'bad', 9000);
  if (!S.stream) { $('share').classList.add('attn'); return say('Share the ONE window first.', 'bad'); }
  const frame = await grabFrame(); if (!frame) return say('No picture from the shared window. Share it again.', 'bad');
  if (sizeOff(frame)) return say(`The ONE window is ${frame.width}×${frame.height} px, calibrated at ${S.frame.w}×${S.frame.h}. Resize ONE or adjust the frames.`, 'bad', 12000);
  const se = S.view.row.short_exp, day = S.day === 'entry' ? S.view.row.entry_date : se;
  S.busy = true; renderCap();
  const Z = S.zones, issues = [], f = {};
  let chains = [], grid = [];
  try {
    const dt = await readText(frame, Z.date_time, issues, 'time');
    f.one_date = OCR.parseDate(OCR.beforeEST(dt.text), day) || OCR.parseDate(dt.text, day); f.one_time = OCR.parseTime(dt.text);
    f.ticker = cleanTicker((await readText(frame, Z.ticker, issues, 'ticker')).text);
    const sp = OCR.readOHLC(frame, Z.spy), cc = sp.cells.length === 4 ? sp.cells[3] : null; f.spy = cc && cc.score >= 0.6 ? OCR.cleanPrice(cc.text) : '';
    for (const p of CHAINS) {
      if (!Z[p + '_exp'] || !Z[p + '_bid'] || !Z[p + '_ask']) continue;
      const r = await readText(frame, Z[p + '_exp'], issues, 'expiry'), d = dteOf(r.text);
      chains.push({ p, text: r.text, dte: d, date: OCR.parseDate(r.text) || (d != null ? addDays(f.one_date || day, d) : '') });
    }
    grid = readGrid(frame, chains);
  } catch (e) { say(`Read failed: ${e.message}`, 'bad', 12000); S.busy = false; return renderAll(); }
  S.busy = false;
  // Date + time + ticker + DTE together prove the right screen; otherwise a modal and nothing is saved.
  const hits = chains.filter(c => !isWeekly(c.text) && (OCR.parseDate(c.text, se) === se || (c.dte != null && c.dte === dte(day, se))));
  const wrong = [];
  if (f.ticker !== 'SPY') wrong.push(['Ticker', f.ticker || 'not read', 'SPY']);
  if (f.one_date !== day) wrong.push(['Date', f.one_date ? dmy(f.one_date) : 'not read', dmy(day)]);
  if (f.one_time !== '09:45') wrong.push(['Time', f.one_time || 'not read', '09:45']);
  if (!hits.length) wrong.push([`Chain ${dmy(se)}`, 'not on screen', `(${dte(day, se)})`]);
  for (const c of hits) if (c.dte != null && c.dte !== dte(day, se)) wrong.push([`${dmy(se)} DTE`, `(${c.dte})`, `(${dte(day, se)})`]);
  if (wrong.length) { renderAll(); return askWrong(wrong); }
  // Only the needed chain counts for the checks; prices must fall as the strike rises.
  const mine = grid.filter(g => g.expiry === se && g.bid !== '' && g.ask !== '').map(g => ({ k: +g.strike, b: +g.bid, a: +g.ask })).sort((a, b) => a.k - b.k);
  const bad = new Set();
  mine.forEach(r => { if (r.b > r.a) bad.add(r.k); });
  for (let i = 0; i + 1 < mine.length; i++) if (md(mine[i + 1].b, mine[i + 1].a) > md(mine[i].b, mine[i].a) + 0.02) { bad.add(mine[i].k); bad.add(mine[i + 1].k); }
  const rows = grid.filter(g => g.bid !== '' && g.ask !== '' && !(g.expiry === se && bad.has(+g.strike)));
  try {
    const res = await api('/api/sv-quotes', { body: { one_date: day, slot: '09:45', entry_date: S.view.row.entry_date, rows } });
    if (f.spy) await api('/api/spy-day', { body: { one_date: day, slot: '09:45', spy: f.spy } });
    await loadView();
    const r = evalTrade(S.view);
    // Entry now has its green dot -> go on to the exit tile and let it glow 2 s, as on the Calendar page (Thomas 2026-11-21).
    if (S.day === 'entry' && r.best && r.status !== 'entry' && !r.open) { S.day = 'exit'; S.glow = { which: 'exit', t: Date.now() }; }
    renderAll();
    say(`${dmy(day)}: ${mine.length - bad.size} strikes of ${dmy(se)} saved (${res.saved} with the other chains).${bad.size ? ` ${bad.size} strike(s) with a failed check not saved: ${[...bad].join(', ')}.` : ''} ${r.status === 'ok' ? 'Trade complete.' : r.need || ''}`, bad.size || r.status === 'entry' || r.status === 'exit' ? 'bad' : 'ok', 12000);
  } catch (e) { say(`Not saved: ${e.message}`, 'bad', 12000); }
}
function askWrong(wrong) {
  let dlg = $('wrongDlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'wrongDlg'; dlg.className = 'ask danger'; document.body.appendChild(dlg); }
  dlg.innerHTML = `<div class="hd">ONE is not on the right screen</div><div class="bd"><p>Nothing was saved. Set ONE to:</p>
    <table class="log left"><tr><th></th><th>ONE shows</th><th>Needed</th></tr>${wrong.map(([n, g, w]) => `<tr><td>${esc(n)}</td><td class="vloss">${esc(g)}</td><td><b>${esc(w)}</b></td></tr>`).join('')}</table></div>
    <div class="ft"><button id="wrongClose">Close</button><button class="pri" id="wrongRetry">Read ONE again</button></div>`;
  dlg.showModal(); $('wrongClose').onclick = () => dlg.close(); $('wrongRetry').onclick = () => { dlg.close(); capture(); };
}

// ---------- render ----------
const STATUS = { ok: ['ok', 'complete'], open: ['open', 'still open'], entry: ['need', 'entry: more strikes'], exit: ['need', 'exit: strikes missing'], noentry: ['open', 'no entry'] };
function renderHeader() {
  $('ver').textContent = S.version ? 'v' + S.version : '';
  $('chips').innerHTML = `<span class="chip ${S.stream ? 'ok' : 'bad'}">${S.stream ? 'ONE window shared' : 'ONE window not shared'}</span><span class="chip ${zonesReady() ? 'ok' : 'bad'}">${zonesReady() ? 'Calibration OK' : 'Calibration needed'}</span>`;
}
function renderList() {
  const list = S.trades.filter(t => t.entry_date.includes(S.q));
  $('cnt').textContent = `${list.length} trades · ${list.filter(t => S.all[t.entry_date] && evalTrade(S.all[t.entry_date]).status === 'ok').length} complete`;
  $('rows').innerHTML = list.map(t => { const r = S.all[t.entry_date] ? evalTrade(S.all[t.entry_date]) : null, need = r && (r.status === 'entry' || r.status === 'exit');
    return `<div class="tr ${t.entry_date === S.sel ? 'sel' : ''} ${r && r.status === 'entry' && !r.pairs.length ? 'noent' : ''}" data-d="${t.entry_date}" tabindex="0"><span class="dot ${r && r.status === 'ok' ? 'full' : r && r.best ? 'half' : ''}"></span>
      <span class="d">${t.entry_date}${need ? ` <span class="warnt" title="${esc(r.need)}">⚠</span>` : ''}</span><span class="k">${r && r.best ? `${r.best.k}/${r.best.k + WIDTH}` : r && !r.pairs.length ? 'no data' : '—'}</span></div>`; }).join('');
}
function renderCap() {
  const v = S.view;
  $('share').textContent = S.stream ? 'Stop sharing' : 'Share ONE window'; $('share').classList.toggle('attn', !S.stream);
  $('capBtn').disabled = S.busy || !v || v.needEntry; $('capBtn').textContent = S.busy ? 'Reading…' : 'Read ONE';
  document.querySelectorAll('#basisT [data-basis]').forEach(b => b.classList.toggle('on', b.dataset.basis === S.basis));
  if (!v || v.needEntry) { $('facts').innerHTML = '<span class="hint">No entry captured for this trade yet (capture page).</span>'; return; }
  const r = evalTrade(v), se = v.row.short_exp;
  $('facts').innerHTML = `<div class="fline"><span><span class="lb">Entry</span> <b>${dmy(v.row.entry_date)}</b> 09:45</span><span class="xs"><span class="lb">expiry</span> <b>${dmy(se)} (${dte(v.row.entry_date, se)})</b></span>
    <span><span class="lb">Spread</span> <b>${r.best ? `buy ${r.best.k} / sell ${r.best.k + WIDTH}` : '—'}</b></span><span><span class="lb">rule</span> width ${WIDTH}, debit ≤ $${MAX_DEBIT.toFixed(2)}, exit 0 DTE</span></div>`;
}
function dayTile(which, d, se, r) {
  // each tile judges its own day only: entry = pair found and proven closest to $5; exit = both strikes priced on expiry day
  const ok = which === 'entry' ? !!(r && r.best) && r.status !== 'entry' : !!(r && r.best && r.X[r.best.k] && r.X[r.best.k + WIDTH]), open = which === 'exit' && r && r.open;
  const gl = S.glow && S.glow.which === which ? Date.now() - S.glow.t : -1, glow = gl >= 0 && gl < 2000;
  return `<div><div class="lbl">${which === 'entry' ? 'Entry' : 'Exit (0 DTE)'}</div><button class="dt ${which === 'entry' ? 'entry' : 'exit'} ${S.day === which ? 'sel' : ''} ${glow ? 'glow' : ''}" ${glow ? `style="animation-delay:-${gl}ms"` : ''} data-which="${which}" ${open ? 'disabled' : ''} title="${which === 'entry' ? 'Entry day' : 'Expiry day'}${!ok && r && r.need && ((which === 'entry') === (r.status === 'entry')) ? '&#10;' + esc(r.need) : ''}">
    <b class="dot7 ${open ? '' : ok ? 'full' : 'none'}"></b><span class="dd">${dmy(d)} (${dte(d, se)})</span>${open ? '<span class="dm">not yet</span>' : ''}</button></div>`;
}
// SPY at the entry: read value if any, else the daily open (guidance only)
const D_ENTRY_SPY = v => v.entry.spy || v.row.spy_entry || v.open || 0;
function renderTrade() {
  const v = S.view;
  if (!v || v.needEntry) { $('trade').innerHTML = ''; $('trSub').textContent = ''; return; }
  const r = evalTrade(v), se = v.row.short_exp, isE = S.day === 'entry', D = isE ? v.entry : v.exit, M = isE ? r.E : r.X, pl = pnl(r);
  $('trSub').textContent = STATUS[r.status][1];
  const pick = r.best ? [r.best.k, r.best.k + WIDTH] : [];
  const pairOf = k => r.pairs.find(p => p.k === k);
  const allK = Object.keys(M).map(Number).sort((a, b) => a - b), lo = r.best ? allK.filter(k => k < r.best.k).pop() ?? r.best.k : null, hi = r.best ? allK.find(k => k > r.best.k + WIDTH) ?? r.best.k + WIDTH : null;
  // With a pair: only the pair, one strike below the long and one above the short (Thomas 2026-11-21). Without: $5 steps.
  const rows = allK.filter(k => r.best ? k >= lo && k <= hi : k % 5 === 0).sort((a, b) => b - a).map(k => { const x = M[k], p = isE ? pairOf(k) : null;
    return `<tr class="${pick.includes(k) ? 'pk' : ''}" data-recap="1"><td class="l">${k}</td><td${x.auto ? ' class="auto" title="From the automatic capture run (not hand-checked)"' : ''}>${f2(x.b)}</td><td${x.auto ? ' class="auto" title="From the automatic capture run (not hand-checked)"' : ''}>${f2(x.a)}</td>${isE ? `<td class="${p && p.d <= MAX_DEBIT && p.d > 0 ? '' : 'na'}">${p ? f2(p.d) : ''}</td>` : ''}<td class="l" style="font-family:var(--sans);font-size:12px">${k === pick[0] ? 'buy (long)' : k === pick[1] ? 'sell (short)' : ''}${x.assumed ? ' · assumed value' : ''}</td></tr>`; }).join('');
  $('trade').innerHTML = `<div class="dtwo">${dayTile('entry', v.row.entry_date, se, r)}${dayTile('exit', se, se, r)}</div>
    ${pl ? `<div class="res" style="margin-top:10px"><span><span class="lb">Debit</span> <b>${f2(pl.d)}</b></span>${pl.v != null ? `<span><span class="lb">Value at exit</span> <b>${f2(pl.v)}</b></span><span><span class="lb">P&amp;L 1 lot</span> <b class="${pl.p < 0 ? 'vloss' : 'vgain'}" style="color:${pl.p < 0 ? 'var(--bad)' : 'var(--ok)'}">${pl.p < 0 ? '−' : '+'}$${Math.abs(Math.round(pl.p))}</b></span>` : ''}</div>` : ''}
    ${r.need && ((isE && r.status === 'entry') || (!isE && r.status === 'exit')) ? `<div class="needbox" style="margin-top:10px">⚠ ${esc(r.need)}</div>` : ''}
    ${(() => { const ref = +D_ENTRY_SPY(v); if (!(ref > 0)) return ''; const low = Math.min(Math.round(ref), Math.round(ref / 5) * 5) - 15;
      return `<div class="lowbox"><span class="lb">Lowest strike on screen</span><b>${low}</b><span class="hint">open strike ${Math.round(ref)} − 15 · SPY at entry ${f2(ref)}${v.entry.spy || v.row.spy_entry ? '' : ' (daily open)'}</span></div>`; })()}
    <div class="det" id="det" style="margin-top:10px"><div class="dh"><span class="xs" style="font-family:var(--mono);font-weight:700;color:#dc2626">${dmy(se)} (${dte(isE ? v.row.entry_date : se, se)})</span><span class="hint">${Object.keys(M).length} strikes stored ${r.best ? 'pair ± one strike' : '$5 steps'} · SPY ${D.spy ? f2(D.spy) : '—'}</span></div>
    ${rows ? `<div class="scroll"><table class="sv chain"><tr><th class="l">Strike</th><th>Bid</th><th>Ask</th>${isE ? `<th title="Buy this strike at the ask, sell the one ${WIDTH} higher at the bid">Debit K/K+${WIDTH}</th>` : ''}<th class="l"></th></tr>${rows}</table></div>` : '<span class="hint">Nothing stored for this chain on this day.</span>'}
    <div class="row"><button class="pri small" id="capDay" ${S.busy ? 'disabled' : ''}>Read ONE</button></div></div>`;
}
function renderOverview() {
  const ts = S.trades.filter(t => S.all[t.entry_date]).map(t => ({ t, v: S.all[t.entry_date], r: evalTrade(S.all[t.entry_date]) }));
  let tot = 0, n = 0, w = 0, need = 0;
  const body = ts.map(({ t, v, r }) => { const pl = pnl(r); if (pl && pl.p != null) { tot += pl.p; n++; if (pl.p > 0) w++; } if (r.status === 'entry' || r.status === 'exit') need++;
    return `<tr data-d="${t.entry_date}" class="${t.entry_date === S.sel ? 'cur' : ''}"><td class="l">${dmy(t.entry_date)}</td><td class="l">${dmy(v.row.short_exp)}</td><td>${v.entry.spy ? f2(v.entry.spy) : ''}</td>
      <td>${r.best ? `${r.best.k}/${r.best.k + WIDTH}` : '—'}</td><td>${pl ? f2(pl.d) : ''}</td><td>${pl && pl.v != null ? f2(pl.v) : ''}</td>
      <td class="${pl && pl.p != null ? (pl.p < 0 ? 'vloss' : 'vgain') : ''}">${pl && pl.p != null ? Math.round(pl.p) : ''}</td><td class="l"><span class="st ${STATUS[r.status][0]}" title="${esc(r.need || '')}">${STATUS[r.status][1]}</span></td></tr>`; }).join('');
  $('ov').innerHTML = `<tr><th class="l">Entry</th><th class="l">Expiry</th><th>SPY</th><th>Buy/Sell</th><th>Debit</th><th>Exit value</th><th>P&amp;L $</th><th class="l">Status</th></tr>${body}`;
  $('ovSub').textContent = `${n} calculated · ${w} wins · P&L ${tot < 0 ? '−' : '+'}$${Math.abs(Math.round(tot)).toLocaleString('en-US')} (1 lot) · ${need} need strikes`;
}
function renderAll() {
  renderHeader(); renderList(); renderCap(); renderTrade(); renderOverview();
  $('vid').hidden = !S.stream; $('ph').hidden = !!S.stream; $('scrSub').textContent = S.stream ? 'shared, live' : 'not shared';
}

// ---------- events ----------
async function selectTrade(d) { S.sel = d; store.set('sel', d); S.view = null; await loadView(); const r = evalTrade(S.view); S.day = r.status === 'exit' ? 'exit' : 'entry'; renderAll(); }
document.addEventListener('click', e => {
  const tr = e.target.closest('.tr[data-d], table.ov tr[data-d]'); if (tr) { selectTrade(tr.dataset.d); return; }
  const dt = e.target.closest('.dt[data-which]'); if (dt) { S.day = dt.dataset.which; renderAll(); return; }
  if (e.target.closest('tr[data-recap]')) { capture(); return; }
  const bb = e.target.closest('[data-basis]'); if (bb) { S.basis = bb.dataset.basis; store.set('basis', S.basis); renderAll(); return; }
  const a = e.target.closest('nav a[data-j]'); if (a) { const el = $(a.dataset.j); el.open = true; el.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
  const btn = e.target.closest('button'); if (!btn || !btn.id) return;
  ({ share: shareWindow, capBtn: capture, capDay: capture })[btn.id]?.();
});
document.addEventListener('dblclick', e => { const dt = e.target.closest('.dt[data-which]'); if (dt) { S.day = dt.dataset.which; renderAll(); capture(); } });
document.addEventListener('input', e => { if (e.target.id === 'q') { S.q = e.target.value.trim(); renderList(); } });
document.addEventListener('keydown', e => { if (e.key === ' ' && !/INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY|A/.test(e.target.tagName)) { e.preventDefault(); capture(); } });

S.basis = ['ba', 'mm', 'mid'].includes(store.get('basis', 'ba')) ? store.get('basis', 'ba') : 'ba';
loadTraining().catch(() => {}).then(loadState).then(loadAll).then(loadView).then(() => { const r = evalTrade(S.view); S.day = r.status === 'exit' ? 'exit' : 'entry'; renderAll(); })
  .catch(e => say(`Could not load: ${e.message}. Is the server running?`, 'bad', 0));
setTimeout(() => { OCR.textWorker().catch(() => {}); }, 1500);

// Colour theme (same switch and stored choice as the capture page, so it applies to every page).
(() => { const el = document.getElementById('skin'); if (!el) return; let v = ''; try { v = localStorage.getItem('spycal.skin') || ''; } catch {} el.value = v;
  el.addEventListener('change', () => { const x = el.value; if (x) document.documentElement.dataset.skin = x; else delete document.documentElement.dataset.skin; try { localStorage.setItem('spycal.skin', x); } catch {} }); })();

// Inside the frame page: follow its shared ONE window (one connection for all pages).
if (window.ONE_LINK && ONE_LINK.embedded) ONE_LINK.onChange(st => { S.stream = st || null; const v = $('vid'); if (v) { v.srcObject = st || null; if (st) v.play().catch(() => {}); } try { renderAll(); } catch (e) { /* first call before the page has loaded its data */ } });

// Coming back from the Frames tab: take the call frames saved there (no F5 needed).
window.reloadZones = async () => { try { const st = await api('/api/state'); S.zones = st.zones; S.frame = st.frame; } catch (e) { /* keep the old frames */ } };
