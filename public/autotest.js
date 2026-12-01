// Auto capture TEST page (Thomas 2026-11-23). The app drives ONE: it types the date, steps Day-/Day+, sets 09:45 EST with
// the 30m/5m buttons, pages the option chains with the chain buttons and scrolls the strikes with the scrollbar.
// Rules from Thomas:
//  - the EST time in ONE's bottom status bar is the truth (DST gap weeks in March and late October need 30m-/5m+ clicks)
//  - OUR holiday list is the truth (ONE does not always mark holidays): landing on one -> step again
//  - today and the last two trading days before today are never sent to ONE (server refuses them too)
//  - nothing is read while a popup / loading box covers the chain, or while the screen is still changing
// Test reads are stored in autotest_quotes only. Clicks happen only on the marked control points.
'use strict';
const OCR = window.ONEOCR, MIN_OK = 0.75;
const $ = id => document.getElementById(id);
const CHAINS = ['short', 'long', 'c3', 'c4', 'c5'];
const LABEL = { date_field: 'Date field', day_minus: 'Day−', day_plus: 'Day+', m30_minus: '30m−', m30_plus: '30m+', m5_minus: '5m−', m5_plus: '5m+',
  chain_focus: 'Strike cell (chain focus)', chain_prev: 'Chain ◀', chain_next: 'Chain ▶', scroll_up: 'Scrollbar ▲ (top arrow)', scroll_down: 'Scrollbar ▼ (bottom arrow)',
  status_bar: '▭ Status bar (Trading Day … EST)', header_row: '▭ Header row (Bid Ask Delta … all chains)', grid_area: '▭ Price grid (all chains)' };
const S = { cfg: null, zones: null, holidays: {}, frame: null, pick: null, drag: null, stop: false, busy: false, stream: null };
const pad = n => String(n).padStart(2, '0');
const dayShift = (s, n) => { const t = new Date(s + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const isTD = s => { const w = new Date(s + 'T12:00:00Z').getUTCDay(); return w > 0 && w < 6 && !S.holidays[s]; };
const nextTD = (s, dir) => { let d = s; do d = dayShift(d, dir); while (!isTD(d)); return d; };
const tdBetween = (a, b) => { let n = 0, d = a; const dir = b > a ? 1 : -1; while (d !== b && n < 400) { d = nextTD(d, dir); n++; } return n * dir; };
const monthly = (y, m) => { // 3rd Friday; Thursday when that Friday is a holiday on our list
  const dow = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay(); let s = `${y}-${pad(m)}-${pad(((5 - dow + 7) % 7) + 15)}`;
  if (S.holidays[s]) s = dayShift(s, -1); return s;
};
const isMonthly = s => !!s && monthly(+s.slice(0, 4), +s.slice(5, 7)) === s;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A pointer move fails when the mouse is moved by hand at that moment (Test 1 clicked the same point fine, Test 2 not; 2026-11-23).
// Nothing is clicked then, so retrying is safe: up to 4 tries, 0.7 s apart.
async function api(path, body, method) {
  for (let i = 0; ; i++) {
    try { return await api1(path, body, method); }
    catch (e) { if (i >= 3 || !/did not move the mouse pointer/.test(e.message)) throw e; log(`  pointer move refused (mouse moved by hand?), try ${i + 2} of 4`); await sleep(700); }
  }
}
async function api1(path, body, method) {
  const r = await fetch(path, body === undefined ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status} ${r.statusText}`);
  return data;
}
let msgT = null;
function say(text, kind = 'info', ms = 5000) { const m = $('msg'); m.className = `msgbar ${kind}`; m.textContent = text; m.hidden = false; clearTimeout(msgT); if (ms) msgT = setTimeout(() => { m.hidden = true; }, ms); }
// Copy log (Thomas 2026-11-28): line numbers as shown in the log; empty From / To = from the first / to the last line.
$('copyLog').onclick = async () => { const li = [...$('log').children], n = li.length; if (!n) return say('The log is empty.', 'bad');
  const a = Math.max(1, +$('logFrom').value || 1), b = Math.min(n, +$('logTo').value || n); if (a > b) return say(`No lines ${a}–${b} (log has ${n}).`, 'bad');
  const txt = li.slice(a - 1, b).map((x, i) => `${a + i}. ${x.textContent}`).join('\n');
  try { await navigator.clipboard.writeText(txt); say(`Lines ${a}–${b} copied (${b - a + 1}).`, 'ok'); }
  catch { const t = document.createElement('textarea'); t.value = txt; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); say(`Lines ${a}–${b} copied (${b - a + 1}).`, 'ok'); } };
function log(text, kind = '') { const li = document.createElement('li'); li.className = kind; li.textContent = new Date().toTimeString().slice(0, 8) + '  ' + text; $('log').appendChild(li); li.scrollIntoView({ block: 'nearest' }); RUN && RUN.push([kind, `+${((Date.now() - RUN.t0) / 1000).toFixed(1)}s  ${text}`]); }
const newRun = () => { const r = []; r.t0 = Date.now(); return r; };   // run log with seconds since the day started (v0.24.0)
let RUN = null;

// ---------- the shared ONE window ----------
const embedded = () => !!(window.ONE_LINK && ONE_LINK.embedded);
const stream = () => (embedded() ? ONE_LINK.stream() : S.stream);
async function shareWindow() {
  if (embedded()) return ONE_LINK.share();
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; return renderChips(); }
  try { S.stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'window' }, audio: false }); S.stream.getVideoTracks()[0].addEventListener('ended', () => { S.stream = null; renderChips(); }); }
  catch { S.stream = null; }
  renderChips();
}
async function grabFrame() {
  const st = stream(); if (!st) return null; const c = document.createElement('canvas');
  if (window.ImageCapture) { try { const b = await new ImageCapture(st.getVideoTracks()[0]).grabFrame(); c.width = b.width; c.height = b.height; c.getContext('2d', { willReadFrequently: true }).drawImage(b, 0, 0); if (b.close) b.close(); return c; } catch {} }
  const v = $('vid'); if (v.srcObject !== st) { v.srcObject = st; try { await v.play(); } catch {} }
  for (let i = 0; i < 40 && !v.videoWidth; i++) await sleep(50);
  if (!v.videoWidth) return null; c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0); return c;
}
function startGate() {
  const why = !S.cfg ? 'Loading…' : !stream() ? 'Share the ONE window first.' : !baseOf() ? `Learn the clean ${screenName()} first (section 1).` : '';
  const b = $('runStart'); if (b) { b.disabled = !!S.busy || !!why; b.title = why || 'Start the capture run'; }
}
function renderChips() {
  startGate();
  const on = !!stream(), c = S.cfg, nP = c ? Object.keys(c.points || {}).length : 0, nB = c ? c.boxNames.filter(k => c.boxes[k]).length : 0;
  $('share').hidden = embedded(); $('share').textContent = on ? 'Stop sharing' : 'Share ONE window';
  $('chips').innerHTML = `<span class="chip ${on ? 'ok' : 'bad'}">${on ? 'ONE window shared' : 'ONE window not shared'}</span>`
    + `<span class="chip ${c && nP === c.names.length && nB === c.boxNames.length ? 'ok' : 'bad'}">Control boxes ${nP + nB}/${c ? c.names.length + c.boxNames.length : 14}</span>`
    + `<span class="chip ${c && baseOf() ? 'ok' : 'bad'}">${c && baseOf() ? `Clean ${screenName()} learned` : `Clean ${screenName()} not learned`}</span>`;
  $('frameInfo').textContent = c && c.frame ? `Boxes set at ${c.frame.w}×${c.frame.h} px` : '';
}

// ---------- settings: the boxes come from Frames → Controls; here only the date format and the clean screen ----------
async function saveCfg(extra = {}) { await api('/api/ctl', { dateFmt: $('fmt').value, ...extra }, 'PUT'); S.cfg = await api('/api/ctl'); renderChips(); }
async function reloadCfg() { try { S.cfg = await api('/api/ctl'); renderChips(); } catch {} }
window.reloadZones = reloadCfg;   // the app shell calls this when the tab is shown again (boxes just changed on Frames)
$('fmt').onchange = () => saveCfg().catch(e => say(e.message, 'bad'));

// ---------- popup / loading check ----------
// Header row: its labels (Bid Ask Delta …) never change -> compared with the learned picture.
// Grid lines: the vertical separator lines of the price grid run unbroken from top to bottom on a clean screen;
// a calendar popup or a loading box breaks them. A break longer than ~30 px on any line = covered.
const gray = (d, i) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
function px(frame, b) { return frame.getContext('2d', { willReadFrequently: true }).getImageData(b.x, b.y, b.w, b.h); }
function headerSig(frame, b) { const im = px(frame, b), out = []; for (let y = 0; y < b.h; y += 2) for (let x = 0; x < b.w; x += 3) out.push(Math.round(gray(im.data, (y * b.w + x) * 4))); return out; }
function gridLines(frame, b) {
  const im = px(frame, b), d = im.data, col = x => { const v = []; for (let y = 0; y < b.h; y += 3) v.push(gray(d, (y * b.w + x) * 4)); return v; };
  const medOf = v => { const s = [...v].sort((p, q) => p - q); return s[s.length >> 1]; };
  const meds = [], uni = [];
  for (let x = 0; x < b.w; x++) { const v = col(x), m = medOf(v); meds.push(m); uni.push(v.filter(g => Math.abs(g - m) <= 10).length / v.length); }
  const lines = [];
  for (let x = 3; x < b.w - 3; x++) if (uni[x] >= 0.97 && meds[x] < meds[x - 3] - 12 && meds[x] < meds[x + 3] - 12 && meds[x] <= meds[x - 1] && meds[x] <= meds[x + 1]) { if (!lines.length || x - lines[lines.length - 1].x > 4) lines.push({ x, g: Math.round(meds[x]) }); }
  return lines;
}
// v0.26.2 (Thomas 2026-11-28): the PUT screen has its own clean screen (header row differs from the call screen):
// the LEAPS run checks against it, the other runs against the call screen's.
// RUT Strangle: the RUT put run reads the PUT screen like the LEAPS run did (same clean screen, same frame set 'leaps' = RUT puts)
const isPut = () => S.mode === 'leaps' || S.mode === 'rut';
const baseOf = () => (isPut() ? S.cfg.basePut : S.cfg.base);
const screenName = () => (isPut() ? 'put screen' : 'call screen');
function overlayCheck(frame) {
  const c = { ...S.cfg, base: baseOf() }, out = { ok: true, why: [] };
  if (!c.base) return { ok: false, why: [`clean ${screenName()} not learned yet: ONE on its ${screenName()}, no popup, then press "Learn clean screen" in section 1`] };
  if (frame.width !== c.frame.w || frame.height !== c.frame.h) return { ok: false, why: [`window is ${frame.width}×${frame.height}, points were set at ${c.frame.w}×${c.frame.h}`] };
  const hs = headerSig(frame, c.boxes.header_row), hb = c.base.header; let diff = 0, big = 0;
  for (let i = 0; i < hs.length; i++) { const dd = Math.abs(hs[i] - hb[i]); diff += dd; if (dd > 60) big++; }
  if (big / hs.length > 0.04 || diff / hs.length > 18) { out.ok = false; out.why.push(`header row differs (${Math.round(100 * big / hs.length)} % of pixels)`); }
  // which screen is it? (Thomas 2026-11-28) a LEAPS run on the call screen (or the other way round) says so plainly
  if (!out.ok) { const other = isPut() ? S.cfg.base : S.cfg.basePut; if (other) { let ob = 0; for (let i = 0; i < hs.length; i++) if (Math.abs(hs[i] - other.header[i]) > 60) ob++;
    if (ob / hs.length <= 0.04) out.why.unshift(`ONE shows the ${isPut() ? 'CALL' : 'PUT'} screen: switch ONE to its ${screenName()}`); } }
  const b = c.boxes.grid_area, im = px(frame, b), d = im.data; let broken = 0;
  for (const L of c.base.lines) {
    let run = 0, worst = 0;
    for (let y = 0; y < b.h; y += 3) { const g = gray(d, (y * b.w + L.x) * 4); if (Math.abs(g - L.g) > 18) { run++; worst = Math.max(worst, run); } else run = 0; }
    if (worst >= 10) broken++;
  }
  if (broken) { out.ok = false; out.why.push(`${broken} of ${c.base.lines.length} grid lines covered (popup or loading box)`); }
  return out;
}
$('learn').onclick = async () => {
  try {
    await reloadCfg(); const c = S.cfg; if (!c.boxes.header_row || !c.boxes.grid_area) throw new Error('Place the header row and price grid boxes first: Frames → Controls.');
    const f = await grabFrame(); if (!f) throw new Error('Share the ONE window first.');
    if (f.width !== c.frame.w || f.height !== c.frame.h) throw new Error(`ONE window is ${f.width}×${f.height}, the control boxes were set at ${c.frame.w}×${c.frame.h}.`);
    const lines = gridLines(f, c.boxes.grid_area); if (lines.length < 8) throw new Error(`Only ${lines.length} grid lines found: is the price grid box on the grid, without a popup?`);
    const base = { header: headerSig(f, c.boxes.header_row), lines };
    await saveCfg(isPut() ? { basePut: base } : { base });
    say(`Clean ${screenName()} learned: header row + ${lines.length} grid lines.`, 'ok');
  } catch (e) { say(e.message, 'bad', 9000); }
};

// ---------- reading ----------
async function readStatus(frame) {
  const z = S.cfg.boxes.status_bar; let r; try { r = await OCR.readText(frame, z, 'time'); } catch (e) { return { date: '', time: '', text: '', err: e.message }; }
  const est = OCR.beforeEST(r.text); if (!est) return { date: '', time: '', text: r.text, crop: OCR.cropURL(frame, z) };   // no EST marker -> never trust a clock
  return { date: OCR.parseDate(est) || '', time: OCR.parseTime(r.text) || '', text: r.text, crop: OCR.cropURL(frame, z) };
}
const dteOf = t => { const m = String(t || '').match(/\(\s*(\d{1,4})\s*\)/); return m ? +m[1] : null; };
async function readChains(frame, day) {
  const Z = S.zones, out = [];
  for (const p of CHAINS) {
    if (!Z[p + '_exp']) continue;
    let r; try { r = await OCR.readText(frame, Z[p + '_exp'], 'expiry'); } catch { r = { text: '' }; }
    const d = dteOf(r.text), date = OCR.parseDate(r.text, day) || (d != null ? dayShift(day, d) : '');
    out.push({ p, text: r.text, dte: d, date: date && d != null && dayShift(day, d) !== date ? '' : date });  // date and DTE must agree
  }
  return out;
}
function readStrikes(frame) {
  const raw = OCR.readColumn(frame, S.zones.strike).map(s => ({ ...s, k: OCR.cleanStrike(s.text) }));
  const good = raw.filter(s => s.k && s.score >= MIN_OK).map(s => ({ ...s, k: Number(s.k) })), kept = [];
  // v0.28.2: ONE highlights the at-the-money strike row; OCR then reads it at ~74 % and the whole row was dropped
  // (2019-11-18 "311", 2025-01-21 "601" …: the ATM strike missing in every expiry). Keep such a row when its read value is
  // exactly the middle of the strikes directly above and below it (same step both sides, one row apart each).
  const rowH = good.length > 1 ? Math.min(...good.slice(1).map((s, i) => Math.abs(s.y0 - good[i].y0)).filter(v => v > 4)) : 0;
  for (const s of raw) {
    if (!s.k || s.score >= MIN_OK || !rowH) continue;
    const up = good.filter(g => g.y0 < s.y0).pop(), dn = good.find(g => g.y0 > s.y0);
    if (!up || !dn || Math.abs(s.y0 - up.y0 - rowH) > rowH * 0.4 || Math.abs(dn.y0 - s.y0 - rowH) > rowH * 0.4) continue;
    const k = Number(s.k);
    if (up.k - k > 0 && up.k - k === k - dn.k) { good.push({ ...s, k, rescued: true }); kept.push(s); good.sort((a, b) => a.y0 - b.y0); }
  }
  // diagnosis (v0.28.3: after the rescue, so a kept row is not reported as dropped): rows of the strike column really dropped
  if (S.target === 'run') {
    const hs = raw.map(s => s.y1 - s.y0).sort((a, b) => a - b), med = hs[Math.floor(hs.length / 2)] || 0, key = raw.map(s => s.text).join(',');
    const top = S.zones.strike.y + 30, bad = raw.filter(s => !(s.k && s.score >= MIN_OK) && s.y0 > top && !kept.includes(s));   // top row = the word "CALLS"
    if (key !== S.lastStrikeKey) {
      if (kept.length) log(`  strike ${kept.map(s => s.k).join(', ')} kept (highlighted row, ${Math.round(kept[0].score * 100)} %, fits between its neighbours)`, 'ok');
      if (bad.length) log(`  strike rows dropped: ${bad.map(s => `"${s.text}" ${Math.round(s.score * 100)} % h ${(s.y1 - s.y0).toFixed(1)}/${med.toFixed(1)} y ${Math.round(s.y0)}`).join(' · ')}`);
    }
    S.lastStrikeKey = key;
  }
  return good;
}
async function storeScreen(frame, day, chains) {
  const Z = S.zones, strikes = readStrikes(frame), rows = []; S.diag = 0;
  // >= day (Thomas 2026-11-27): the expiry-day chain (0 DTE) is stored too; a Calendar trade needs it on its exit day.
  const minE = S.mode === 'leaps' && S.target === 'run' ? dayShift(day, LP_MIN_DTE) : day;   // LEAPS run: only expiries 300+ days out
  const want = e => S.mode === 'rut' && S.target === 'run' ? rutWant(e) : S.mode === 'leaps' && S.target === 'run' ? lpWant(e, day) : e >= minE;
  const use = chains.filter(c => c.date && want(c.date) && Z[c.p + '_bid'] && Z[c.p + '_ask']);
  for (const c of use) {
    const bid = OCR.readColumn(frame, Z[c.p + '_bid']), ask = OCR.readColumn(frame, Z[c.p + '_ask']), dlt = Z[c.p + '_delta'] ? OCR.readColumn(frame, Z[c.p + '_delta'], 'delta') : null;
    for (const s of strikes) {
      const m = (s.y0 + s.y1) / 2, hh = Math.max(4, s.y1 - s.y0);
      const cell = list => list.find(y => Math.abs((y.y0 + y.y1) / 2 - m) <= hh * 0.6);
      const at = list => { const r = cell(list); return r && r.score >= MIN_OK ? OCR.cleanPrice(r.text) : ''; };
      const b = at(bid), a = at(ask);
      if (b === '' || a === '') {   // diagnosis (May 2026 run lost pairs of strikes): say why, when the row is not simply empty
        const cb = cell(bid), ca = cell(ask), why = (n, c, v) => v !== '' ? '' : c ? `${n} "${c.text}" ${Math.round(c.score * 100)} %` : `${n} no cell`;
        if ((cb || ca) && (S.diag = (S.diag || 0) + 1) <= 8) log(`  ${c.date} ${s.k}: not stored (${[why('bid', cb, b), why('ask', ca, a)].filter(Boolean).join(', ')})`);
        continue;
      }   // as read, also bid > ask (Thomas 2026-11-23)
      const dc = dlt && cell(dlt), dv = dc && dc.score >= MIN_OK ? cleanDelta(dc.text) : '';   // delta: optional box per chain (v0.26.0)
      rows.push({ p: c.p, expiry: c.date, strike: String(s.k), bid: b, ask: a, ...(dv !== '' ? { delta: dv } : {}) });
    }
  }
  // Same expiry twice (Thomas 2026-11-23). Prices are taken as read; the plausibility check runs only for such pairs.
  // Check: every in-the-money call costs at least ~ its intrinsic value (SPY − strike); needs 2+ ITM strikes per chain.
  //  - one chain passes -> that one, "checked"; both pass / both fail -> the one with more strikes, "checked", flagged;
  //  - check not possible (prices of one chain further up/down, no ITM rows) -> the one with prices, "unchecked".
  // Chain id = 0 (left) / 1 (right) of the pair. A "checked" choice is never replaced by the other chain; an "unchecked" one
  // is replaced by a "checked" one, and then ALL that day's prices of the expiry are deleted first (no leftovers).
  // A pair where only one chain is on screen (Ctrl+→ split it) cannot be told apart: not stored.
  const spot = readSpot(frame), known = await api((S.target === 'run' ? `/api/${runApi()}-dups?d=` : '/api/autotest-dups?d=') + day), drop = new Set(), replace = [], dups = [];
  const isOk = isPut()   // puts: in the money = strike above SPY, worth at least ~ strike − SPY
    ? rs => { const itm = rs.filter(x => spot && +x.strike > spot + 1); return itm.length < 2 ? null : itm.every(x => +x.ask >= 0.9 * (+x.strike - spot)); }
    : rs => { const itm = rs.filter(x => spot && +x.strike < spot - 1); return itm.length < 2 ? null : itm.every(x => +x.ask >= 0.9 * (spot - +x.strike)); };
  for (const e of [...new Set(use.map(c => c.date))]) {
    const pair = use.filter(c => c.date === e).sort((x, y) => CHAINS.indexOf(x.p) - CHAINS.indexOf(y.p)), kn = known[e];
    const rs = pair.map(c => rows.filter(x => x.p === c.p));
    if (pair.length === 1) { if (kn && rs[0].length) { drop.add(pair[0].p); log(`expiry ${e}: only one of its two chains on screen, cannot tell which: not stored`); } continue; }
    if (pair.length > 2) { pair.forEach(c => drop.add(c.p)); log(`expiry ${e} shows ${pair.length} times: not stored`, 'bad'); continue; }
    if (!rs[0].length && !rs[1].length) continue;
    let win, state;
    if (S.mode === 'rut' && rs[0].length && rs[1].length) {
      // v0.2.0 (Thomas 2026-12-01): two chains with the same expiry. Strike counts nearly the same (within 10 %) -> the
      // chain with the tighter bid/ask spreads (median ask − bid over the strikes both have); else the one with more strikes.
      const n = rs.map(r => r.length), near = Math.min(...n) >= 0.9 * Math.max(...n);
      const ks = new Set(rs[0].map(x => x.strike).filter(k => rs[1].some(y => y.strike === k)));
      const med = r => { const a = r.filter(x => ks.has(x.strike)).map(x => +x.ask - +x.bid).filter(v => v >= 0).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
      const sp = rs.map(med);
      if (near && sp[0] != null && sp[1] != null && ks.size >= 3 && sp[0] !== sp[1]) { win = sp[1] < sp[0] ? 1 : 0; state = 'checked';
        log(`expiry ${e} shows twice (${n[0]} / ${n[1]} strikes): kept the ${win ? 'right' : 'left'} chain, tighter spreads (median ${sp[win].toFixed(2)} vs ${sp[1 - win].toFixed(2)})`); }
      else { win = n[1] > n[0] ? 1 : 0; state = near ? 'unchecked' : 'checked';
        log(`expiry ${e} shows twice (${n[0]} / ${n[1]} strikes): kept the ${win ? 'right' : 'left'} chain (${near ? 'spreads not comparable here' : 'more strikes'})`, near ? '' : 'bad'); }
    } else if (rs[0].length && rs[1].length) {
      const v = rs.map(isOk);
      if (v[0] !== null && v[1] !== null && v[0] !== v[1]) { win = v[0] ? 0 : 1; state = 'checked'; log(`expiry ${e} shows twice: chain ${win ? 'right' : 'left'} passes the intrinsic-value check (SPY ${spot})`); }
      else { win = rs[1].length > rs[0].length ? 1 : 0; state = v[0] !== null && v[1] !== null ? 'checked' : 'unchecked';
        log(`expiry ${e} shows twice: ${v[0] === null || v[1] === null ? 'check not possible here' : v[0] ? 'both pass the check' : 'both fail the check'}, kept the ${win ? 'right' : 'left'} chain (more strikes)`, state === 'checked' ? 'bad' : ''); }
    } else { win = rs[0].length ? 0 : 1; state = 'unchecked'; log(`expiry ${e} shows twice, only the ${win ? 'right' : 'left'} chain has prices here: kept, not checked yet`); }
    if (kn && kn.state === 'checked' && kn.chain !== win) { win = kn.chain; state = 'checked'; if (!rs[win].length) { pair.forEach(c => drop.add(c.p)); continue; } log(`  earlier checked choice (${win ? 'right' : 'left'} chain) stays`); }
    else if (kn && kn.chain !== win && state === 'unchecked') { win = kn.chain; if (!rs[win].length) { pair.forEach(c => drop.add(c.p)); continue; } log(`  earlier choice (${win ? 'right' : 'left'} chain) stays until a check decides`); }
    else if (kn && kn.chain !== win) { replace.push(e); log(`  ${e}: earlier prices came from the other chain: replaced`, 'bad'); }
    if (S.mode === 'rut') S.amPm = (S.amPm || []).concat(e);   // listed in the slot note: "two chains: <expiries>"
    drop.add(pair[1 - win].p); if (!kn || kn.state !== state || kn.chain !== win) dups.push({ expiry: e, chain: win, state: kn && kn.state === 'checked' ? 'checked' : state });
  }
  const keep = rows.filter(x => !drop.has(x.p)).map(({ p, ...x }) => x);
  const r = await api(S.target === 'run' ? `/api/${runApi()}-quotes` : '/api/autotest-quotes', { one_date: day, rows: keep, replace, dups, spy: S.spot, ...(isPut() ? { slot: S.slot } : {}) });
  return { saved: r.saved, expiries: [...new Set(keep.map(x => x.expiry))], lo: strikes.length ? Math.min(...strikes.map(s => s.k)) : null, hi: strikes.length ? Math.max(...strikes.map(s => s.k)) : null, rows: keep };
}

// ---------- waiting for ONE: changed, then still, then clean ----------
function sig(frame) {
  const out = [], c = frame.getContext('2d', { willReadFrequently: true });
  for (const b of [S.cfg.boxes.grid_area, S.cfg.boxes.status_bar]) {
    const im = c.getImageData(b.x, b.y, b.w, b.h).data, sx = Math.max(1, Math.floor(b.w / 120)), sy = Math.max(1, Math.floor(b.h / 60));
    for (let y = 0; y < b.h; y += sy) for (let x = 0; x < b.w; x += sx) out.push(gray(im, (y * b.w + x) * 4));
  }
  return out;
}
const sigDiff = (a, b) => { if (!a || !b || a.length !== b.length) return 999; let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
function halt() { if (S.stop) throw new Error('Stopped by you.'); }
// Pause (v0.27.1, as in CLAUDE_EARNINGS): the run waits before the next key / click / day; Stop still works while paused.
async function pauseGate() {
  halt(); if (!S.pause) return;
  log('Paused: press Resume (or the Pause key) to go on', 'act'); const t0 = Date.now();
  while (S.pause) { halt(); await sleep(300); }
  log(`Resumed after ${Math.round((Date.now() - t0) / 1000)} s`, 'ok');
}
function setPauseBtn() { const b = $('runPause'); if (b) b.textContent = S.pause ? 'Resume (Pause key)' : 'Pause (Pause key)'; }
function togglePause() { if (!S.busy && !S.pause) return say('No run in progress.', 'bad'); S.pause = !S.pause; setPauseBtn();
  if (S.pause && S.dark) { S.dark = false; api('/api/screens', { off: false }).catch(() => {}); }   // paused = you want to look: screens on
  say(S.pause ? 'Pausing before the next key…' : 'Resuming…'); }
function doStop() { S.stop = true; S.pause = false; setPauseBtn(); log('Stop pressed (after the current step)', 'bad'); }
// Stop asks first and offers Pause instead
function askStop() {
  if (!S.busy) return say('No run in progress.', 'bad'); if ($('stopAsk')) return;
  const d = document.createElement('div'); d.id = 'stopAsk';
  d.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;z-index:99';
  d.innerHTML = `<div style="background:#fff;border-radius:10px;padding:18px 20px;min-width:320px;box-shadow:0 8px 30px rgba(0,0,0,.25)">
    <b>Stop the run?</b><p class="hint" style="margin:6px 0 14px">Pause keeps everything as it is; you can go on with Resume.</p>
    <div class="row" style="justify-content:flex-end"><button id="askPause" class="pausebtn">Pause instead</button><button id="askStop" class="stopbtn">Stop</button><button id="askNo">Cancel</button></div></div>`;
  document.body.appendChild(d); const close = () => d.remove();
  $('askPause').onclick = () => { close(); if (!S.pause) togglePause(); };
  $('askStop').onclick = () => { close(); doStop(); };
  $('askNo').onclick = close; d.onclick = e => { if (e.target === d) close(); }; $('askPause').focus();
}
// Hotkeys: page keys would land in ONE. The ONE helper reads two keys system-wide: Pause/Break = Pause / Resume,
// Scroll Lock = Stop (no question). Polled every 0.4 s during a run.
let hkBusy = false, hkPrimed = false;
setInterval(async () => {
  if (!S.busy) { hkPrimed = false; return; } if (hkBusy) return; hkBusy = true;
  try {
    const h = await api('/api/hotkeys'); if (!hkPrimed) { hkPrimed = true; return; }   // first read clears old presses
    if (h.stop) { log('Key Scroll Lock pressed: Stop', 'keystop'); doStop(); }
    else if (h.pause) { log(`Key Pause pressed: ${S.pause ? 'Resume' : 'Pause'}`, 'keypause'); togglePause(); }
  } catch {} finally { hkBusy = false; }
}, 400);
// Windows-level check: popups are separate windows and are missing from the shared picture (2026-11-23, "Please Wait").
async function covered() { const r = await api('/api/ctl-cover'); return r.hits ? `${r.hits} of ${r.total} grid points covered by ${r.who}` : ''; }
async function settle(before, needChange = true, ms = 12000) {
  const t0 = Date.now(); let prev = null, changed = !needChange, f = null, cov = null, seen = false;
  while (Date.now() - t0 < ms) {
    halt(); await sleep(200); f = await grabFrame(); if (!f) throw new Error('No picture from the shared window.');
    const s = sig(f);
    if (!changed && sigDiff(s, before) > 1.5) changed = true;
    if (changed && prev && sigDiff(s, prev) < 0.6) { cov = overlayCheck(f); if (cov.ok) { const w = await covered(); if (!w) { S.cleanAt = Date.now(); return { frame: f, changed: true }; } if (!seen) { seen = true; log('  waiting: ' + w); } cov = { ok: false, why: [w] }; } }
    prev = s;
  }
  if (!changed) return { frame: f, changed: false };
  throw new Error('ONE did not settle on a clean screen' + (cov && !cov.ok ? ': ' + cov.why.join('; ') : '') + '.');
}
// A window on top of ONE (v0.24.1, Thomas 2026-11-24): wait up to 15 s for it to go away before failing. Windows
// notifications ("Neue Benachrichtigung") failed 3 days in a row twice on 2026-11-24 and stopped the run; they vanish
// on their own after a few seconds. Nothing is clicked or typed while waiting.
async function coveredWait(ms = 15000) {
  let w = await covered(); if (!w) return ''; const t0 = Date.now(); log('  waiting (up to 15 s): ' + w);
  while (w && Date.now() - t0 < ms) { halt(); await sleep(1000); w = await covered(); }
  if (!w) log(`  window gone after ${((Date.now() - t0) / 1000).toFixed(0)} s`, 'ok');
  return w;
}
// failed clean check: send the picture to the server (DATAdebug), at most one every 20 s
function dbgFrame(f, why) { if (Date.now() - (S.dbgAt || 0) < 20000) return; S.dbgAt = Date.now(); try { api('/api/debug-frame', { jpg: f.toDataURL('image/jpeg', 0.7), why }).catch(() => {}); } catch {} }
async function now() {
  const f = await grabFrame(); if (!f) throw new Error('Share the ONE window first.');
  const cov = overlayCheck(f); if (!cov.ok) { dbgFrame(f, cov.why[0]); throw new Error('Screen not clean: ' + cov.why.join('; ')); }
  const w = await coveredWait(); if (w) throw new Error('Screen not clean: ' + w);
  S.cleanAt = Date.now(); return f;
}
// Before a key: a full clean check (picture + Windows-level cover check) only when the last one is older than 1.5 s;
// otherwise the picture alone (v0.24.0: each key used to run the Windows check up to 3 times = 6 helper calls).
async function beforeKey() {
  if (Date.now() - (S.cleanAt || 0) > 1500) return sig(await now());
  const f = await grabFrame(); if (!f) throw new Error('Share the ONE window first.');
  const cov = overlayCheck(f); if (!cov.ok) throw new Error('Screen not clean: ' + cov.why.join('; '));
  return sig(f);
}
async function press(point, n = 1) {
  for (let i = 0; i < n; i++) {
    halt(); const before = sig(await now());
    await pauseGate(); await api('/api/ctl-act', { act: 'click', point }); log('click ' + LABEL[point], 'act');
    const r = await settle(before); if (!r.changed) log('  (screen did not change)');
  }
  return now();
}
// ONE keyboard shortcuts (Thomas 2026-11-23). Time/day keys act on ONE; chain keys on the active option chain.
const KEYNAME = { ctrl_f1: 'Ctrl+F1 (first bar 09:30)', f1: 'F1 (−5 min)', shift_f1: 'Shift+F1 (−30 min)', f2: 'F2 (Day−)', f3: 'F3 (Day+)', f4: 'F4 (+5 min)', shift_f4: 'Shift+F4 (+30 min)',
  ctrl_left: 'Ctrl+← (chains back)', ctrl_right: 'Ctrl+→ (chains forward)', up: '↑', down: '↓', pgup: 'Page Up', pgdn: 'Page Down',
  ctrl_home: 'Ctrl+Pos1 (highest strike)', ctrl_end: 'Ctrl+End (lowest strike)' };
// Returns the settled frame directly when the screen changed (settle already checked it clean); only an unchanged
// screen is checked again.
async function key(name, n = 1, ms = 8000, dirty = false) {
  let changed = true, last = null;
  for (let i = 0; i < n; i++) {
    await pauseGate(); const before = dirty ? sig(await grabFrame()) : await beforeKey();   // dirty: ONE shows a closed day (grid empty)
    await api('/api/ctl-act', { act: 'key', key: name }); log('key ' + KEYNAME[name], 'act');
    const r = await settle(before, true, ms); if (!r.changed) { changed = false; last = null; log('  (screen did not change)'); } else last = r.frame;
  }
  return { frame: last || await now(), changed };
}
// v0.29.0 (Thomas 2026-11-28): wait for what the key is meant to change, not for a picture change. The picture signature
// missed time keys and Ctrl+←/→ (10:45 -> 09:45 with Shift+F1 ×2, both "(screen did not change)"), so each ran into the
// full 8 s: ~30-40 s per LEAPS day. Done = test true on two still pictures in a row + clean screen; ms = give-up time.
async function keyUntil(name, test, ms = 8000) {
  await pauseGate(); await beforeKey();
  await api('/api/ctl-act', { act: 'key', key: name }); log('key ' + KEYNAME[name], 'act');
  return waitUntil(test, ms);
}
// done = test true on two still pictures in a row + clean screen; ms = give-up time (then the screen as it is, changed: false)
async function waitUntil(test, ms = 8000) {
  const t0 = Date.now(); let prev = null, hits = 0;
  while (Date.now() - t0 < ms) {
    halt(); await sleep(200); const f = await grabFrame(); if (!f) throw new Error('No picture from the shared window.');
    const s = sig(f), still = prev && sigDiff(s, prev) < 0.6; prev = s;
    if (still && await test(f)) {
      if (++hits < 2) continue;
      if (overlayCheck(f).ok) { const w = await coveredWait(); if (w) throw new Error('Screen not clean: ' + w); S.cleanAt = Date.now(); return { frame: f, changed: true }; }
    }
    hits = 0;
  }
  log(`  (no change after ${(ms / 1000).toFixed(0)} s)`); return { frame: await now(), changed: false };
}
// time keys: done when the status-bar time differs from the one before the key
async function timeKeys(name, n) {
  for (let i = 0; i < n; i++) {
    const old = (await status()).time;
    await keyUntil(name, async f => { const x = await readStatus(f); return !!x.time && x.time !== old; });
  }
}
// chain keys: done when the chain labels differ; unchanged after 4 s = end of the list (as the old Ctrl+→ walk, 4 s)
const labelsOf = async (f, day) => (await readChains(f, day)).map(c => c.date).filter(Boolean).sort().join();
async function chainKey(name, day, before, ms = 4000) {
  return keyUntil(name, async f => { const l = await labelsOf(f, day); return !!l && l !== before; }, ms);
}
// Scroll keys (Page Up/Down, ↑/↓) only move the list ONE already holds: no loading. The first Page Up/Down often only moves
// the highlight (no visible change), which used to cost the full 3-4 s wait each time (v0.24.0).
const SCROLL_MS = 1500;
// One click on the chain's title bar ("Option Chain: SPY") makes the chain active for Ctrl+←/→ and Page Up/Down.
async function focusChain() { await pauseGate(); await api('/api/ctl-act', { act: 'click', point: 'chain_focus' }); log('click strike cell (chain active)', 'act'); await sleep(400); }

// ---------- navigation ----------
async function status(f) { const s = await readStatus(f || await now()); if (!s.date || !s.time) throw new Error(`Status bar not read ("${s.text || 'nothing'}")`); return s; }
// Day−/Day+ = F2/F3. A day step over the clock change can land on 09:30 or 16:10: fixTime() afterwards sets 09:45 again.
// Closed day with an empty grid (v0.24.1, 2026-11-25): Day+ onto Thanksgiving 2024-11-28 and Presidents' Day 2025-02-17
// left ONE on a screen the clean check calls "30 of 40 grid lines covered"; the run failed 3 days in a row and stopped.
// Now: if the screen is "covered" after a day step, the status bar is read anyway; if it says closed, step on from there.
const COVERED = /grid lines covered|did not settle/i;
const isClosed = s => !s.date && /closed/i.test(s.text || '');
async function stepTo(target) {
  let cur = (await status()).date, dirty = false;
  for (let i = 0; i < 10; i++) {
    if (cur === target) return status();
    const dir = target > cur ? 1 : -1, expect = nextTD(cur, dir);
    const g = await api('/api/ctl-guard?d=' + expect); if (!g.ok) throw new Error(`Day${dir > 0 ? '+' : '−'} would reach ${expect}: ${g.why}. Key not sent.`);
    let covErr = null;
    try { await key(dir > 0 ? 'f3' : 'f2', 1, 8000, dirty); } catch (e) { if (!COVERED.test(e.message)) throw e; covErr = e; }
    const s = await readStatus(covErr ? await grabFrame() : await now());
    if (covErr && !isClosed(s)) throw covErr;
    dirty = !!covErr;
    // On a closed day ONE shows no date, only e.g. "Market closed for Memorial Day" (2026-11-23): one calendar day further, step again.
    if (!s.date && /closed/i.test(s.text || '')) {
      cur = dayShift(cur, dir); while ([0, 6].includes(new Date(cur + 'T12:00:00Z').getUTCDay())) cur = dayShift(cur, dir);   // ONE skips weekends
      if (isTD(cur)) throw new Error(`ONE says "${s.text}" for ${cur}, but ${cur} is a trading day on our list.`);
      log(`ONE shows "${s.text.trim()}" (${cur}${S.holidays[cur] ? ', on our list: ' + S.holidays[cur] : ''}) → step again`); continue;
    }
    if (!s.date || !s.time) throw new Error(`Status bar not read ("${s.text || 'nothing'}")`);
    cur = s.date;
    if (!isTD(cur)) { log(`ONE shows ${cur}: ${S.holidays[cur] ? 'holiday on our list (' + S.holidays[cur] + ')' : 'weekend'} → step again`); continue; }
    log(`ONE shows ${cur} ${s.time} EST`);
    if ((dir > 0 && cur > target) || (dir < 0 && cur < target)) throw new Error(`Stepped past ${target} (ONE shows ${cur}).`);
  }
  throw new Error(`Did not reach ${target} with F2/F3.`);
}
async function gotoDate(target) {
  const g = await api('/api/ctl-guard?d=' + target); if (!g.ok) throw new Error(`${target} not sent to ONE: ${g.why}`);
  const f0 = await grabFrame(); if (!f0) throw new Error('Share the ONE window first.');
  let s = await readStatus(f0); const closed = isClosed(s);   // a closed day may show an empty grid: no clean check then
  if (closed) log(`ONE shows "${s.text.trim()}", target ${target}: type the date`);   // closed day: no date shown
  else {
    s = await readStatus(await now());
    if (!s.date || !s.time) throw new Error(`Status bar not read ("${s.text || 'nothing'}")`);
    log(`ONE shows ${s.date} ${s.time} EST, target ${target}`);
    if (s.date === target) return s;
    // v0.31.0 (Thomas 2026-11-28): always type the date; no more F3 / F2 steps for nearby days (the fallback below stays)
  }
  const before = sig(closed ? f0 : await now());
  await pauseGate(); const r = await api('/api/ctl-act', { act: 'date', date: target }); log(`typed ${r.typed} into the date field + Enter`, 'act');
  // v0.31.0: wait for the new date in the status bar, not for a picture change (that could run into the full 12 s)
  await waitUntil(async f => { const x = await readStatus(f); return x.date === target; }, 12000); s = await status(); log(`ONE shows ${s.date} ${s.time} EST`);
  if (s.date !== target) { if (s.date && Math.abs(tdBetween(s.date, target)) <= 3) return stepTo(target); throw new Error(`Typed ${target}, ONE shows ${s.date || '?'}.`); }
  return s;
}
// 09:45 EST with Shift+F1 (−30 min), F1 (−5 min) and F4 (+5 min). No Ctrl+F1: it folds ONE's ribbon away (Thomas 2026-11-23).
// Steps never go below 09:30 EST (that would switch to the day before), so the daylight-saving gap weeks need nothing special.
// The status bar (EST) must confirm the result; the chain is made active first so the F-keys don't land in the ribbon.
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
// v0.26.0 (LEAPS run, Thomas 2026-11-28): any 5-minute time (the bar of the day's high). 30-minute steps first, then 5:
// Shift+F1 = −30 min, Shift+F4 = +30 min (Thomas), F1 / F4 = −5 / +5. The status bar confirms every round.
async function fwd30(n) { await timeKeys('shift_f4', n); return true; }
async function fixTime(want = '09:45') {
  let s = await status(); const d0 = s.date, goal = toMin(want);
  if (s.time === want) { log(`time OK: ${d0} ${want} EST`, 'ok'); return s; }
  log(`EST time ${s.time}, need ${want}`);
  await focusChain();
  for (let round = 0; round < 4; round++) {
    const diff = toMin(s.time) - goal;
    if (diff === 0) break;
    if (diff % 5) throw new Error(`EST time ${s.time} is not on the 5-minute grid.`);
    if (diff >= 30) await timeKeys('shift_f1', Math.floor(diff / 30));
    else if (diff > 0) await timeKeys('f1', diff / 5);
    else if (diff <= -30 && await fwd30(Math.floor(-diff / 30))) { /* 30-minute steps forward done */ }
    else await timeKeys('f4', Math.min(12, -diff / 5));
    s = await status(); log(`ONE shows ${s.date} ${s.time} EST`);
    if (s.date !== d0) throw new Error(`Time keys changed the date to ${s.date} (crossed 09:30 or 16:10 EST?).`);
  }
  if (s.time !== want) throw new Error(`After the time keys: ${s.date} ${s.time} EST, need ${d0} ${want}.`);
  log(`time OK: ${d0} ${want} EST`, 'ok'); return s;
}
async function showExpiry(exp, day) {
  let focused = false;
  for (let i = 0; i < 12; i++) {
    const f = await now(), ch = await readChains(f, day), hit = ch.find(c => c.date === exp);
    log('chains: ' + ch.map(c => c.date || `"${c.text}"`).join(' | '));
    if (hit) { log(`${exp} on screen (chain ${CHAINS.indexOf(hit.p) + 1})`, 'ok'); return hit; }
    const ds = ch.map(c => c.date).filter(Boolean).sort(); if (!ds.length) throw new Error('No chain label read.');
    if (!focused) { await focusChain(); focused = true; }
    if (exp < ds[0]) await key('ctrl_left'); else if (exp > ds[ds.length - 1]) await key('ctrl_right');
    else throw new Error(`${exp} lies between the shown chains but is not listed.`);
  }
  throw new Error(`Expiry ${exp} not reached.`);
}
// All strikes lo..hi of one expiry. Page Up / Page Down: the first press jumps to the top / bottom visible strike,
// each further press moves a full page (Thomas 2026-11-23). Up until hi shows, store, then down page by page until lo shows.
async function captureRange(day, exp, lo, hi) {
  const got = new Map(); await focusChain(); let f = await now();
  for (let i = 0; i < 14; i++) {
    const ks = readStrikes(f).map(s => s.k); if (!ks.length) throw new Error('No strikes read.');
    if (Math.max(...ks) >= hi) break;
    f = (await key('pgup', 1, SCROLL_MS)).frame;
  }
  let lastLo = null;
  for (let i = 0; i < 16; i++) {
    const ch = await readChains(f, day); if (!ch.some(c => c.date === exp)) throw new Error(`Expiry ${exp} left the screen while scrolling.`);
    const r = await storeScreen(f, day, ch); r.rows.filter(x => x.expiry === exp).forEach(x => got.set(+x.strike, x));
    if (r.lo !== lastLo) log(`stored ${r.saved} prices, strikes ${r.lo}–${r.hi}, expiries ${r.expiries.join(', ')}`, 'ok');
    if (r.lo <= lo) break;
    lastLo = r.lo; f = (await key('pgdn', 1, SCROLL_MS)).frame;
  }
  const need = []; for (let k = lo; k <= hi; k++) need.push(k);
  const miss = need.filter(k => !got.has(k));
  log(`${exp}: ${need.length - miss.length} of ${need.length} strikes ${lo}–${hi} stored` + (miss.length ? `; empty in ONE: ${miss.join(', ')}` : ''), miss.length > need.length / 2 ? 'bad' : 'ok');
  return { got, miss };
}
// After a date jump ONE keeps the old scroll position (2023-03-21 showed strikes 505–720 with SPY at 390, 2026-11-23).
// So first bring the strikes around the SPY price on screen: Page Up / Page Down until the price lies inside the shown range.
function readSpot(f) { const sp = OCR.readOHLC(f, S.zones.spy), c = sp.cells.length === 4 ? sp.cells[3] : null, v = c ? +OCR.cleanPrice(c.text) : NaN; return v > 0 ? v : null; }
async function centreOnSpot() {
  let f = await now(); const spot = readSpot(f); if (!spot) throw new Error('SPY price (Last) not read.');
  let focused = false;
  for (let i = 0; i < 14; i++) {
    const ks = readStrikes(f).map(s => s.k); if (!ks.length) throw new Error('No strikes read.');
    const lo = Math.min(...ks), hi = Math.max(...ks);
    if (lo <= spot && spot <= hi) { log(`SPY ${spot}: strikes ${lo}–${hi} on screen`); return f; }
    if (!focused) { await focusChain(); focused = true; }
    f = (await key(hi < spot ? 'pgup' : 'pgdn', 1, SCROLL_MS)).frame;
  }
  throw new Error(`Strikes around SPY ${spot} not reached with Page Up/Down.`);
}
async function captureDay(day) {
  // Weeklies are stored too (Thomas 2026-11-23). The covered-call backtest needs a monthly, so if none is on screen,
  // Ctrl+→ until one shows and store that screen as well.
  let f = await centreOnSpot(), ch = await readChains(f, day), saved = 0;
  const store = async () => { const r = await storeScreen(f, day, ch); saved += r.saved; log(`stored ${r.saved} prices, strikes ${r.lo}–${r.hi}, expiries ${r.expiries.join(', ') || 'none'}`, r.saved ? 'ok' : 'bad'); };
  const hasMonthly = () => ch.some(c => c.date && c.date > day && isMonthly(c.date));
  await store();
  if (!hasMonthly()) {
    await focusChain();
    for (let i = 0; i < 8 && !hasMonthly(); i++) { f = (await key('ctrl_right', 1, 4000)).frame; ch = await readChains(f, day); log('chains: ' + ch.map(c => c.date || `"${c.text}"`).join(' | ')); }
    if (!hasMonthly()) throw new Error('No monthly expiry reached with Ctrl+→.');
    await store();
  }
  if (!saved) throw new Error(`Nothing stored for ${day}.`);
}

// ---------- the six tests ----------
const TESTS = [
  { n: 1, title: 'Holiday step', what: 'Fri 2019-05-24 → F3 (Day+); if ONE shows Memorial Day (05-27) → F3 again to Tue 05-28 (our list), 09:45 EST, store.',
    run: async () => { await gotoDate('2019-05-24'); await fixTime(); const s = await stepTo('2019-05-28'); if (s.date !== '2019-05-28') throw new Error('not on 05-28'); await fixTime(); await captureDay('2019-05-28'); } },
  { n: 2, title: 'Daylight-saving gap', what: '2023-03-21 … 03-24 (US already on summer time, Europe not): F3 day by day, Shift+F1 (−30) / F1 (−5) to 09:45 EST, store each day.',
    run: async () => { await gotoDate('2023-03-21'); for (const d of ['2023-03-21', '2023-03-22', '2023-03-23', '2023-03-24']) { if ((await status()).date !== d) await stepTo(d); await fixTime(); await captureDay(d); } } },
  { n: 3, title: 'Roll day: chain + scroll', what: '2019-02-05: Ctrl+→ until 18 Apr 19 (Thursday expiry, Good Friday) shows, Page Up/Down to strikes 275–287, store all.',
    run: async () => { await gotoDate('2019-02-05'); await fixTime(); await showExpiry('2019-04-18', '2019-02-05'); const r = await captureRange('2019-02-05', '2019-04-18', 275, 287); if (r.miss.length > 6) throw new Error('too many strikes missing'); } },
  { n: 4, title: 'Half day', what: '2020-11-27 (day after Thanksgiving): reach it, 09:45 EST, store.',
    run: async () => { await gotoDate('2020-11-27'); await fixTime(); await captureDay('2020-11-27'); } },
  { n: 5, title: 'Blocked date', what: 'The last trading day before today must be refused without touching ONE.',
    run: async () => { let d = new Date(), s = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; s = nextTD(s, -1);
      try { await api('/api/ctl-act', { act: 'date', date: s }); } catch (e) { log('refused: ' + e.message, 'ok'); return; } throw new Error(s + ' was sent to ONE!'); } },
];
function renderTests() {
  return;   // single tests 1-6 removed from the page (Thomas 2026-11-28); kept in code for now
  $('tests').innerHTML = TESTS.map(t => `<div class="test"><span class="n">${t.n}</span><span class="t"><b>${t.title}</b><span>${t.what}</span></span><span class="res" id="res${t.n}"></span><button data-t="${t.n}" class="pri">Run</button></div>`).join('')
    + `<div class="test"><span class="n">6</span><span class="t"><b>Popup / loading box</b><span>Manual: use “Check screen now” above with ONE's date calendar open, then closed.</span></span><span class="res"></span><span></span></div>`;
}
$('tests').addEventListener('click', async e => {
  const b = e.target.closest('[data-t]'); if (!b || S.busy) return; const t = TESTS.find(x => x.n === +b.dataset.t);
  S.busy = true; S.stop = false; RUN = []; document.querySelectorAll('[data-t]').forEach(x => { x.disabled = true; });
  const res = $('res' + t.n); res.className = 'res'; res.textContent = 'running…'; log(`— Test ${t.n}: ${t.title}`);
  let ok = false;
  try { if (!baseOf()) throw new Error(`Learn the clean ${screenName()} first (section 1).`); await t.run(); ok = true; log(`Test ${t.n} PASSED`, 'ok'); }
  catch (err) { log(`Test ${t.n} FAILED: ${err.message}`, 'bad'); }
  res.className = 'res ' + (ok ? 'ok' : 'bad'); res.textContent = ok ? 'PASS' : 'FAIL';
  api('/api/autotest-run', { test: t.title, ok, log: RUN }).catch(() => {});
  S.busy = false; RUN = null; document.querySelectorAll('[data-t]').forEach(x => { x.disabled = false; });
});
$('stop').onclick = askStop;
$('runPause').onclick = togglePause;
try { $('rFast').checked = localStorage.getItem('spycal-fast') !== '0'; } catch {}
$('rFast').onchange = () => { try { localStorage.setItem('spycal-fast', $('rFast').checked ? '1' : '0'); } catch {} };
$('clear').onclick = () => { $('log').innerHTML = ''; };

// ---------- capture run (Thomas 2026-11-23: option A, all trading days; one month as a test run first) ----------
// Per day: 09:45 EST; every monthly with 1..65 DTE (weeklies on the same screens too); strikes SPY −5 % .. SPY +X %,
// X = 1.3 × VIX × √(65/365), 8 %..20 % (VIX close of the day before). Stored in call_auto, never in "quotes".
const monthliesWithin = (day, maxDte) => { const out = []; let y = +day.slice(0, 4), m = +day.slice(5, 7);
  for (let i = 0; i < 6; i++) { const e = monthly(y, m), dte = (Date.parse(e) - Date.parse(day)) / 864e5; if (dte >= 1 && dte <= maxDte) out.push(e); if (++m > 12) { m = 1; y++; } } return out; };
const strikeRange = (spot, vix) => { const up = Math.min(0.20, Math.max(0.08, 1.3 * (vix || 20) / 100 * Math.sqrt(65 / 365))); return { lo: Math.floor(spot * 0.95), hi: Math.ceil(spot * (1 + up)), up }; };
// ONE shows "Last" with 2 or 4 decimals (758.1001 on screen). Must be a clean number and within 15 % of the close before.
function readSpotStrict(f, pc) {
  const sp = OCR.readOHLC(f, S.zones.spy), c = sp.cells.length === 4 ? sp.cells[3] : null, t = c ? OCR.cleanPrice(c.text) : '';
  if (S.mode === 'rut' && /^0(.0+)?$/.test(t)) return 0;   // v0.2.0: ONE shows O/H/L/Last 0.00 = no RUT price at this time yet
  if (!/^\d{2,4}\.\d{2,4}$/.test(t)) throw new Error(`Underlying price (RUT) not read cleanly ("${c ? c.text : ''}").`);
  if (pc && Math.abs(+t / pc - 1) > 0.15) throw new Error(`RUT ${t} is more than 15 % away from the close before (${pc}).`);
  return +t;
}
// Page Up until hi shows, then store every page while Page Down moves to lo. Stops at the top / bottom of the list
// (two presses without a new strike: the first Page Up / Down only jumps to the top / bottom visible strike).
// v0.24.1 (Thomas 2026-11-25): Ctrl+Pos1 first = highest strike of all chains on top, highlight on the top row. Then one
// ↓ burst: (rows − 1) moves the highlight to the bottom row, every further ↓ scrolls one row. The skip is a safe lower
// bound: rows between the bottom row and hi counted in $5 steps (the widest step seen), so hi ends up on screen at least
// 4 rows below the top; with finer steps it lands lower or below the screen, and then the sweep simply starts above hi.
// If hi is above the screen after all (a step wider than $5), the Page Up loop below brings it back as before.
// ---------- fast scroll (v0.28.0, Thomas 2026-11-28) ----------
// Once a day is loaded ONE holds all its prices: scrolling needs no loading. The old sweep waited after every key until the
// screen CHANGED (1.5 s timeout when it did not) plus a cover check before every key: ~5-6 s per page. Now:
//   Ctrl+End  -> lowest strike of the list (the end), Ctrl+Pos1 -> top page;
//   per page one ↓ burst of (rows − 1): exactly one page down, one full row of overlap;
//   wait only until two pictures 0.15 s apart are equal and the top strike moved; one cover check per page.
async function sendKeys(name, n) {
  await pauseGate();
  for (let left = n; left > 0; left -= 60) await api('/api/ctl-act', { act: 'key', key: name, ...(Math.min(60, left) > 1 ? { n: Math.min(60, left) } : {}) });
  log(`key ${KEYNAME[name]}${n > 1 ? ' ×' + n : ''}`, 'act');
}
const topOf = f => { const ks = readStrikes(f).map(x => x.k); return ks.length ? Math.max(...ks) : null; };
// still screen (two equal pictures) whose top strike differs from prevTop (null = any); max ms, then the screen as it is
async function quiet(prevTop, ms = 2500) {
  const t0 = Date.now(); await sleep(200); let f = await grabFrame(); if (!f) throw new Error('No picture from the shared window.'); let s = sig(f);
  while (Date.now() - t0 < ms) {
    halt(); await sleep(150); const g = await grabFrame(); if (!g) throw new Error('No picture from the shared window.'); const t = sig(g);
    const still = sigDiff(t, s) < 0.6; f = g; s = t;
    if (still && (prevTop == null || topOf(f) !== prevTop)) break;
  }
  const cov = overlayCheck(f); if (!cov.ok) return now();   // not clean: the full check (waits for a passing window, else fails)
  const w = await coveredWait(); if (w) throw new Error('Screen not clean: ' + w);
  S.cleanAt = Date.now(); return f;
}
async function sweepFast(day, lo, hi, add, stop) {
  await focusChain(); const t0 = Date.now();
  let f = await now(), top0 = topOf(f);
  await sendKeys('ctrl_end', 1); f = await quiet(top0);
  let endK = (ks => ks.length ? Math.min(...ks) : null)(readStrikes(f).map(x => x.k));
  // v0.28.1: an "end" above the wanted range means Ctrl+End did not land (2026-04-20: end 985, range 385–715 -> 0 strikes): ignore it
  if (endK != null && endK >= hi) { log(`  end strike ${endK} is above the range (${hi}): Ctrl+End did not land, scrolling to the real end`, 'bad'); endK = null; }
  await sendKeys('ctrl_home', 1); f = await quiet(topOf(f));
  let ks = readStrikes(f).map(x => x.k); if (!ks.length) throw new Error('No strikes read.');
  log(`  list ${Math.max(...ks)} … ${endK}, ${ks.length} rows per page`);
  let hl = 0;   // highlight row: 0 = top after Ctrl+Pos1; every ↓ first walks it to the bottom row, then scrolls one row
  // skip the pages above hi (rows counted in the widest step seen, at least $5: never more than the real rows)
  { const so = [...ks].sort((a, b) => a - b); let gap = 5; for (let j = 1; j < so.length; j++) gap = Math.max(gap, so[j] - so[j - 1]);
    const est = Math.floor((so[0] - hi) / gap);
    if (est > 1) { const n = ks.length - 1 + est - 1, pt = Math.max(...ks); await sendKeys('down', n); hl = ks.length - 1; f = await quiet(pt); } }
  for (let i = 0; i < 25; i++) {   // overshot (a step wider than $5): back up as before
    const k2 = readStrikes(f).map(x => x.k); if (!k2.length) throw new Error('No strikes read.'); if (Math.max(...k2) >= hi) break;
    f = (await key('pgup', 1, SCROLL_MS)).frame; hl = 0;
  }
  let pages = 0, last = null;
  for (let i = 0; i < 60; i++) {
    const ch = await readChains(f, day), r = await storeScreen(f, day, ch); add(r); pages++;
    if (stop && stop(r)) { log('  end of the range reached (bid 0.00 or |delta| < 0.5 in every wanted expiry on screen)', 'ok'); break; }
    ks = readStrikes(f).map(x => x.k); if (!ks.length) throw new Error('No strikes read.');
    const mn = Math.min(...ks), mx = Math.max(...ks);
    if (mn <= lo || (endK != null && mn <= endK)) break;
    if (mx === last) { log('  list did not move: end'); break; } last = mx;
    const rows = Math.max(5, ks.length), n = (rows - 1 - hl) + (rows - 1);   // walk the highlight down, then one page minus one row
    await sendKeys('down', n); hl = rows - 1; f = await quiet(mx);
  }
  log(`  ${pages} pages in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
async function sweepRange(day, lo, hi, add, stop) {
  if ($('rFast') && $('rFast').checked) return sweepFast(day, lo, hi, add, stop);
  await focusChain(); let f = (await key('ctrl_home', 1, SCROLL_MS)).frame, last = null, same = 0, atBottom = false;
  { const ks = readStrikes(f).map(x => x.k); if (!ks.length) throw new Error('No strikes read.');
    // The strike column is shared by all 5 chains (union of their strikes), its step can change from row to row. Rows
    // are counted in the widest step seen on this top screen (at least $5), so the count never exceeds the real rows.
    const so = [...ks].sort((a, b) => a - b); let gap = 5; for (let j = 1; j < so.length; j++) gap = Math.max(gap, so[j] - so[j - 1]);
    const bottom = so[0], est = Math.floor((bottom - hi) / gap);
    if (bottom > hi) { f = await keysFast('down', ks.length - 1 + Math.max(0, est + 1 - 4)); atBottom = true; } }
  for (let i = 0; i < 25; i++) {
    const ks = readStrikes(f).map(x => x.k); if (!ks.length) throw new Error('No strikes read.');
    const mx = Math.max(...ks); if (mx >= hi) break;
    same = mx === last ? same + 1 : 0; if (same >= 2) break; last = mx;
    f = (await key('pgup', 1, SCROLL_MS)).frame;
  }
  // Down: a full Page Down lost the half-hidden edge rows (2 strikes per page boundary, May 2026 test run). So: one Page Down
  // puts the highlight on the bottom visible row, then ↓ scrolls row by row, keeping 4 rows of overlap with the page before.
  last = null; same = 0;
  for (let i = 0; i < 40; i++) {
    const ch = await readChains(f, day), r = await storeScreen(f, day, ch); add(r);
    if (stop && stop(r)) { log('  end of the range reached (bid 0.00 or |delta| < 0.5 in every wanted expiry on screen)', 'ok'); break; }
    const ks = readStrikes(f).map(x => x.k), mn = Math.min(...ks); if (mn <= lo) break;
    same = mn === last ? same + 1 : 0; if (same >= 2) break; last = mn;
    if (!atBottom) { await key('pgdn', 1, SCROLL_MS); atBottom = true; }
    f = await keysFast('down', Math.max(5, ks.length - 4));
  }
}
// n presses, only the last one waits for ONE to settle (each ↓ scrolls one row once the highlight sits at the bottom).
async function keysFast(name, n) {
  await pauseGate(); for (let left = n - 1; left > 0; left -= 60) await api('/api/ctl-act', { act: 'key', key: name, n: Math.min(60, left) });   // bursts of max 60 per helper call
  log(`key ${KEYNAME[name]} ×${n}`, 'act'); return (await key(name, 1, SCROLL_MS)).frame;
}
// ---------- run mode (v0.25.0, Thomas 2026-11-27) ----------
// 'month' = the call run above (call_auto, all trading days). 'week' = weekly Friday run: own tables weekly_auto*, so the
// 2/3-month calendar and 2-month bull call data in quotes / call_auto are never written by it.
S.mode = 'rut';   // RUT Strangle: only the RUT put run is offered (the SPY run modes stay in the code)
const runApi = () => S.mode === 'rut' ? 'rutrun' : S.mode === 'week' ? 'wkrun' : S.mode === 'leaps' ? 'lprun' : 'autorun';
// last trading day of the week that contains d (Friday; Thursday when Friday is a holiday) = the end-of-week expiry
const weekEndOf = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); let x = dayShift(d, 5 - w);   // that week's Friday, then back to its last trading day
  for (let i = 0; i < 5 && !isTD(x); i++) x = dayShift(x, -1); return isTD(x) ? x : null; };
// Per weekly day: end-of-week expiries 0..4 weeks out (0 = today's own expiry, the exit of a weekly calendar), strikes
// SPY −5 % .. +5 %. On a monthly expiry day also the next two monthlies after it (Friday roll: short = 2nd monthly about
// 8 weeks out, long = 3rd about 13 weeks), strikes SPY −5 % .. +8–20 % (same as the monthly run). An expiry ONE does not
// list is noted, the others go on; such a day is marked failed with the note (no retry), so the Missing days list shows it.
async function captureWeekDay(x) {
  const day = x.d; await gotoDate(day); await fixTime();
  const spot = readSpotStrict(await now(), x.pc); S.spot = spot;
  const lo = Math.floor(spot * 0.95), hiW = Math.ceil(spot * 1.05), { hi: hiM } = strikeRange(spot, x.vix);
  const need = new Map();
  for (let k = 0; k <= 4; k++) { const e = weekEndOf(dayShift(day, 7 * k)); if (e && e >= day) need.set(e, { e, lo, hi: hiW, kind: `${k} wk` }); }
  if (isMonthly(day)) monthliesWithin(day, 130).filter(e => e > day).slice(1, 3).forEach((e, i) => need.set(e, { e, lo, hi: hiM, kind: i ? 'roll long' : 'roll short' }));
  const list = [...need.values()].sort((a, b) => a.e.localeCompare(b.e));
  log(`SPY ${spot}: weekly ${lo}–${hiW}${isMonthly(day) ? `, roll monthlies to ${hiM}` : ''}; expiries ${list.map(n => `${n.e} (${n.kind})`).join(', ')}`);
  const got = new Map(); let saved = 0; const probs = [], absent = [];
  const add = r => { saved += r.saved; r.rows.forEach(q => { (got.get(q.expiry) || got.set(q.expiry, new Set()).get(q.expiry)).add(+q.strike); }); };
  const hole = n => { const k = [...(got.get(n.e) || [])].filter(v => v >= n.lo - 5 && v <= n.hi + 5).sort((a, b) => a - b);
    if (k.length < 10) return `only ${k.length} strikes`; if (k[0] > n.lo + 5) return `starts at ${k[0]}`; if (k[k.length - 1] < n.hi - 5) return `ends at ${k[k.length - 1]}`;
    for (let i = 1; i < k.length; i++) if (k[i] - k[i - 1] > 5) return `gap ${k[i - 1]}–${k[i]}`; return ''; };
  for (const n of list) {
    if (!hole(n)) continue;   // already complete from an earlier screen
    try { await showExpiry(n.e, day); await sweepRange(day, n.lo, n.hi, add); }
    catch (e) { if (FATAL.test(e.message)) throw e;
      // v0.25.1 (Thomas 2026-11-27, 2024-03-08: ONE has no 2024-03-28 expiry, Good Friday week): an expiry ONE does not list
      // is ONE's data, a retry cannot fix it -> note only, the day still counts as done
      if (/is not listed/.test(e.message)) { absent.push(n.e); log(`${n.e} (${n.kind}): not listed in ONE, noted`, 'bad'); continue; }
      probs.push(`${n.e} (${n.kind}): ${e.message}`); log(`${n.e}: ${e.message}`, 'bad'); continue; }
    const w = hole(n); if (w) probs.push(`${n.e} (${n.kind}): ${w}`);
  }
  const note = list.map(n => `${n.e}: ${[...(got.get(n.e) || [])].filter(k => k >= n.lo && k <= n.hi).length}`).join(', ') + (absent.length ? ` | not in ONE: ${absent.join(', ')}` : '');
  log(`${day} ${probs.length ? 'done with gaps' : 'done'}: ${saved} prices; ${note}`, probs.length ? 'bad' : 'ok');
  return { saved, note, problem: probs.join('; ') };
}
// ---------- LEAPS short-put run (v0.26.0, Thomas 2026-11-28) ----------
// ONE on its PUT screen (put frames from the Frames tab). Per trading day: the time of SPY's 5-minute high bar (from the
// server; the first day 09:45), every put expiry with LP_MIN_DTE+ days left, strikes SPY −45 % .. ATM, bid / ask / delta.
// Ctrl+→ pages the chains 5 at a time; every page with a 300+ day chain is swept, until Ctrl+→ shows nothing new.
const LP_MIN_DTE = 300, LP_DOWN = 0.45;
// Delta sign by option type (Thomas 2026-11-28): a put is always negative, a call always positive. The minus is often read
// as '.' (".13.99"), so the number is taken without any leading sign or dot and the sign comes from the screen type
// (the LEAPS run reads the PUT screen). ONE shows deltas in % and sometimes beyond ±100 far out of / in the money
// (Thomas 2026-11-28): capped at 100, i.e. a put at −100, a call at +100.
const cleanDelta = (t, put = isPut()) => { const m = String(t || '').replace(/[^0-9.]/g, ' ').trim().replace(/^\.+/, '').match(/^(\d{1,6}(\.\d{1,4})?)$/); if (!m) return '';
  const v = +m[1] > 100 ? '100' : m[1]; return (put ? '-' : '') + v; };
// v0.30.0 (Thomas 2026-11-28): weekly highs / all days also read EVERY monthly expiry (3rd Friday) after the day, not only
// 300+ days: a sold LEAPS put can then be followed until it expires (buyback check). The monthly set stays 300+ only.
const lpAllMon = () => S.mode === 'leaps' && $('rWk') && $('rWk').value !== 'm';
const lpWant = (e, day) => e >= dayShift(day, LP_MIN_DTE) || (lpAllMon() && e > day && isMonthly(e));
const firstMonAfter = day => { let y = +day.slice(0, 4), m = +day.slice(5, 7), e = monthly(y, m); if (e <= day) { m++; if (m > 12) { m = 1; y++; } e = monthly(y, m); } return e; };
async function captureLeapsDay(x) {
  const day = x.d; S.slot = x.slot || '09:45'; await gotoDate(day); await fixTime(S.slot);
  const spot = readSpotStrict(await now(), x.pc); S.spot = spot;
  const lo = Math.floor(spot * (1 - LP_DOWN) / 5) * 5, hi = Math.ceil(spot / 5) * 5 + 5, minE = lpAllMon() ? firstMonAfter(day) : dayShift(day, LP_MIN_DTE);
  log(`SPY ${spot} at ${S.slot}${x.slotWhy ? ' (' + x.slotWhy + ')' : ''}: puts ${lo}–${hi}, expiries from ${minE} (${lpAllMon() ? 'every monthly + all ' + LP_MIN_DTE + '+ days' : LP_MIN_DTE + '+ days'})`);
  const got = new Map(); let saved = 0; const probs = [], seen = new Set();
  let kMin = Infinity, kMax = -Infinity;   // strikes the sweeps saw in the strike column (shared by the 5 chains on screen)
  const add = r => { saved += r.saved; if (r.lo != null) kMin = Math.min(kMin, r.lo); if (r.hi != null) kMax = Math.max(kMax, r.hi);
    r.rows.forEach(q => { (got.get(q.expiry) || got.set(q.expiry, new Set()).get(q.expiry)).add(+q.strike); }); };
  await focusChain(); let f = await now(), ch = await readChains(f, day);
  // After a day switch ONE keeps the old chain position, it does not go back to the first chain (Thomas 2026-11-28).
  // So first page LEFT until the screen starts before the 300-day boundary (or the list cannot go further left);
  // then the right-hand loop below can never skip a 300+ day expiry left of the screen.
  // v0.31.1 (Thomas 2026-11-30): ONE still sits on the far-right page of the day before. 10 × Ctrl+← in a row (no wait in
  // between) almost always lands on the first chain; one wait, then the one-step loop below only finishes the rest.
  { const ds = ch.map(c => c.date).filter(Boolean).sort();
    if (ds.length && ds[0] >= minE) {
      const before = ds.join(); await pauseGate();
      for (let i = 0; i < 10; i++) await api('/api/ctl-act', { act: 'key', key: 'ctrl_left' });
      log(`chains: ${before.replace(/,/g, ' | ')} → key ${KEYNAME.ctrl_left} ×10`, 'act');
      f = (await waitUntil(async g => { const l = await labelsOf(g, day); return !!l && l !== before; }, 6000)).frame;
      for (let i = 0; i < 5; i++) {   // keys can still be in ONE's queue: wait until the labels hold still
        await sleep(400); const g = await now(); if (await labelsOf(g, day) === await labelsOf(f, day)) break; f = g; }
      ch = await readChains(f, day);
    } }
  for (let i = 0; i < 80; i++) {
    const ds = ch.map(c => c.date).filter(Boolean).sort(); if (!ds.length) throw new Error('No chain label read.');
    if (ds[0] < minE) break;
    log('chains: ' + ch.map(c => c.date || `"${c.text}"`).join(' | ') + ' → back');
    const before = ds.join(); f = (await chainKey('ctrl_left', day, before)).frame; ch = await readChains(f, day);
    if (ch.map(c => c.date).filter(Boolean).sort().join() === before) break;   // first chain reached
  }
  for (let i = 0; i < 80; i++) {   // move right until the last chain on screen is 300+ days out (2023+: daily expiries, many pages)
    const ds = ch.map(c => c.date).filter(Boolean).sort(); if (!ds.length) throw new Error('No chain label read.');
    log('chains: ' + ch.map(c => c.date || `"${c.text}"`).join(' | '));
    if (ds[ds.length - 1] >= minE) break;
    const before = ds.join(); f = (await chainKey('ctrl_right', day, before)).frame; ch = await readChains(f, day);
    if (ch.map(c => c.date).filter(Boolean).sort().join() === before) throw new Error(`No expiry ${LP_MIN_DTE}+ days out listed (last ${ds[ds.length - 1]}).`);
  }
  for (let page = 0; page < 80; page++) {   // v0.30.0: 30 -> 80 (from the first monthly on, 2023+ lists many daily chains)
    const lp = ch.map(c => c.date).filter(d => d && lpWant(d, day) && !seen.has(d));
    if (lp.length) { log(`page ${page + 1}: ${lp.join(', ')}`); lp.forEach(d => seen.add(d)); await sweepRange(day, lo, hi, add); }
    const before = ch.map(c => c.date).filter(Boolean).sort().join(); f = (await chainKey('ctrl_right', day, before)).frame; ch = await readChains(f, day);
    log('chains: ' + ch.map(c => c.date || `"${c.text}"`).join(' | '));
    if (ch.map(c => c.date).filter(Boolean).sort().join() === before) break;   // end of the list
  }
  if (!seen.size) throw new Error(`No expiry ${LP_MIN_DTE}+ days out on screen.`);
  // complete = every 300+ expiry reaches both ends (±$10) with at least 5 strikes; gaps wider than $10 are noted only
  // A far expiry can list fewer strikes than the others (2019-01-22: 2021-12-17 only from 170, the strike column went down
  // to 140). When the sweep itself reached the end of the range, a later start is ONE's listing: noted, not a failure.
  const gaps = [], short = [];
  for (const e of [...seen].sort()) { const k = [...(got.get(e) || [])].filter(v => v >= lo - 10 && v <= hi + 10).sort((a, b) => a - b);
    if (k.length < 5) { probs.push(`${e}: only ${k.length} strikes`); continue; }
    if (k[0] > lo + 10) (kMin <= lo + 10 ? short : probs).push(`${e}: starts at ${k[0]}`);
    if (k[k.length - 1] < hi - 10) (kMax >= hi - 10 ? short : probs).push(`${e}: ends at ${k[k.length - 1]}`);
    for (let i = 1; i < k.length; i++) if (k[i] - k[i - 1] > 10) { gaps.push(`${e} ${k[i - 1]}–${k[i]}`); break; } }
  const note = `${S.slot} · ` + [...seen].sort().map(e => `${e}: ${[...(got.get(e) || [])].filter(k => k >= lo && k <= hi).length}`).join(', ') + (gaps.length ? ` | gaps: ${gaps.join(', ')}` : '') + (short.length ? ` | ONE lists less: ${short.join(', ')}` : '');
  log(`${day} ${probs.length ? 'done with gaps' : 'done'}: ${saved} prices; ${note}`, probs.length ? 'bad' : 'ok');
  return { saved, note, problem: probs.join('; ') };
}
// ---------- RUT put run (RUT Strangle v0.1.0, Thomas 2026-11-30) ----------
// One slot = one day + time (entry Wednesday, last trading day, week-high bar, week-low bar; from the server). ONE on its
// PUT screen with the RUT puts frames (bid, ask, delta). Expiries: only the end-of-week ones with 0–35 DTE (server list).
// Strikes (Thomas, option C′): from just above ATM down until, in every wanted expiry, two stored strikes at least 3 % out
// of the money show bid 0.00 or |delta| < 0.5 (delta as ONE shows it, in %); never below RUT −35 %. The 3 % guard keeps a
// misread near the money from ending the sweep early.
const RUT_DOWN = 0.35, RUT_END_OTM = 0.97, RUT_WAIT_MAX = 90;   // RUT_WAIT_MAX: minutes to step forward when ONE has no RUT price
let RUTNEED = null;
const rutWant = e => !!RUTNEED && RUTNEED.has(e);
async function tickerCheck(f) {
  if (!S.zones.ticker) return log('  no ticker box in the RUT puts frames: ticker not checked', 'bad');
  let r; try { r = await OCR.readText(f, S.zones.ticker, 'ticker'); } catch { r = { text: '' }; }
  const t = String(r.text || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!t) return log('  ticker not read (box empty?): not checked', 'bad');
  if (!/^RUTW?$/.test(t)) throw new Error(`Ticker: ONE shows "${t}", not RUT. Switch ONE to RUT (put screen), then start again.`);
}
async function captureRutSlot(x) {
  const day = x.d; S.slot = x.slot || '09:45'; S.amPm = []; await gotoDate(day); await fixTime(S.slot);
  let f = await now(); await tickerCheck(f);
  // v0.2.0 (Thomas 2026-12-01): ONE sometimes has no RUT price (O/H/L/Last 0.00) at a time and shows it later that day,
  // no fixed rule. Then +30 min (Shift+F4; v0.2.2 Thomas: the planned time is lost anyway) until a price shows, at most
  // RUT_WAIT_MAX minutes and not past 15:25 (the next step must stay inside the day). The whole slot
  // is read at that later time (options included); the slot key stays the planned time, the note says where it was read.
  let spot = readSpotStrict(f, x.pc), at = S.slot;
  if (spot === 0) {
    log(`no RUT price at ${S.slot} (0.00): stepping +30 min until one shows`, 'bad'); await focusChain();
    while (spot === 0) {
      if (toMin(at) - toMin(S.slot) >= RUT_WAIT_MAX || toMin(at) > toMin('15:25')) throw new Error(`No RUT price in ONE from ${S.slot} to ${at} (O/H/L/Last 0.00).`);
      await timeKeys('shift_f4', 1); const st = await status(); if (st.date !== day) throw new Error(`+30 min changed the date to ${st.date}.`);
      at = st.time; f = await now(); spot = readSpotStrict(f, x.pc);
    }
    log(`RUT price shows at ${at} (planned ${S.slot}): slot read at ${at}`, 'bad');
  }
  S.spot = spot; const late = at !== S.slot ? ` · read at ${at} (no RUT price at ${S.slot})` : '';
  const exps = (x.exps || []).filter(e => e >= day).sort(); if (!exps.length) throw new Error('No end-of-week expiry with 0–35 DTE (server list empty).');
  RUTNEED = new Set(exps);
  const floor = Math.floor(spot * (1 - RUT_DOWN) / 5) * 5, hi = Math.ceil(spot / 5) * 5 + 10, endK = spot * RUT_END_OTM;
  log(`RUT ${spot} at ${S.slot} (${x.slotWhy || x.kinds}): puts from ${hi} down to bid 0.00 / |delta| < 0.5 (floor ${floor}); expiries ${exps.join(', ')}`);
  const got = new Map(), endHits = new Map(); let saved = 0; const seen = new Set();
  const lowDelta = new Map(), lowK = new Map();
  const add = r => { saved += r.saved; r.rows.forEach(q => { (got.get(q.expiry) || got.set(q.expiry, new Set()).get(q.expiry)).add(+q.strike);
    if (!lowK.has(q.expiry) || +q.strike < lowK.get(q.expiry)) { lowK.set(q.expiry, +q.strike); lowDelta.set(q.expiry, q.delta || ''); }
    if (+q.strike <= endK && (Number(q.bid) === 0 || (q.delta != null && q.delta !== '' && Math.abs(+q.delta) < 0.5))) endHits.set(q.expiry, (endHits.get(q.expiry) || 0) + 1); }); };
  const ended = e => (endHits.get(e) || 0) >= 2;
  const stop = r => { const on = r.expiries.filter(rutWant); return on.length > 0 && on.every(ended); };
  await focusChain(); f = await now(); let ch = await readChains(f, day);
  // ONE keeps the chain position of the day before: first page LEFT until the first wanted expiry can be on screen
  { const ds = ch.map(c => c.date).filter(Boolean).sort();
    if (ds.length && ds[0] > exps[0]) {
      const before = ds.join(); await pauseGate();
      for (let i = 0; i < 10; i++) await api('/api/ctl-act', { act: 'key', key: 'ctrl_left' });
      log(`chains: ${before.replace(/,/g, ' | ')} → key ${KEYNAME.ctrl_left} ×10`, 'act');
      f = (await waitUntil(async g => { const l = await labelsOf(g, day); return !!l && l !== before; }, 6000)).frame;
      for (let i = 0; i < 5; i++) { await sleep(400); const g = await now(); if (await labelsOf(g, day) === await labelsOf(f, day)) break; f = g; }
      ch = await readChains(f, day);
    } }
  for (let i = 0; i < 40; i++) {   // still right of the first wanted expiry: one step back at a time
    const ds = ch.map(c => c.date).filter(Boolean).sort(); if (!ds.length) throw new Error('No chain label read.');
    if (ds[0] <= exps[0]) break;
    const before = ds.join(); f = (await chainKey('ctrl_left', day, before)).frame; ch = await readChains(f, day);
    if (ch.map(c => c.date).filter(Boolean).sort().join() === before) break;   // first chain reached
  }
  for (let page = 0; page < 40; page++) {
    const ds = ch.map(c => c.date).filter(Boolean).sort(); if (!ds.length) throw new Error('No chain label read.');
    log('chains: ' + ch.map(c => c.date || `"${c.text}"`).join(' | '));
    const lp = ds.filter(d => rutWant(d) && !seen.has(d));
    if (lp.length) { log(`page ${page + 1}: ${lp.join(', ')}`); lp.forEach(d => seen.add(d)); await sweepRange(day, floor, hi, add, stop); }
    if (exps.every(e => seen.has(e)) || ds[0] > exps[exps.length - 1]) break;
    const before = ds.join(); f = (await chainKey('ctrl_right', day, before)).frame; ch = await readChains(f, day);
    if (ch.map(c => c.date).filter(Boolean).sort().join() === before) break;   // end of the list
  }
  const absent = exps.filter(e => !seen.has(e)), probs = [], gaps = [], lowEnd = [];
  if (!seen.size) throw new Error(`None of the expiries ${exps.join(', ')} found in ONE.`);
  for (const e of [...seen].sort()) { const k = [...(got.get(e) || [])].sort((a, b) => a - b);
    if (k.length < 5) { probs.push(`${e}: only ${k.length} strikes`); continue; }
    if (k[k.length - 1] < Math.floor(spot / 5) * 5 - 10) probs.push(`${e}: ends at ${k[k.length - 1]} (below ATM)`);
    // v0.2.1 (Thomas 2026-12-01): ONE often lists no strike far enough down (lowest strike still delta 4+). That is the
    // market, not a read error: noted, never a failure. The sweep only ends early when every wanted expiry hit the end.
    if (!ended(e) && k[0] > floor + 10) lowEnd.push(`${e}: lowest strike ${k[0]}${lowDelta.get(e) ? ' (delta ' + lowDelta.get(e) + ')' : ''}`);
    for (let i = 1; i < k.length; i++) if (k[i] - k[i - 1] > 25) { gaps.push(`${e} ${k[i - 1]}–${k[i]}`); break; } }
  const note = `${S.slot} ${x.kinds} · RUT ${spot}${late} · ` + [...seen].sort().map(e => `${e}: ${(got.get(e) || new Set()).size}${ended(e) ? '' : ' (no end)'}`).join(', ')
    + (absent.length ? ` | not in ONE: ${absent.join(', ')}` : '') + (gaps.length ? ` | gaps: ${gaps.join(', ')}` : '') + (lowEnd.length ? ` | ONE has no lower strikes: ${lowEnd.join(', ')}` : '') + (S.amPm.length ? ` | two chains (spread rule): ${[...new Set(S.amPm)].join(', ')}` : '');
  log(`${day} ${S.slot} ${probs.length ? 'done with gaps' : 'done'}: ${saved} prices; ${note}`, probs.length ? 'bad' : 'ok');
  return { saved, note, problem: probs.join('; ') };
}
async function captureRunDay(x) {
  if (!S.colsDone) { await columnsOnScreen(); S.colsDone = true; }
  if (S.mode === 'rut') return captureRutSlot(x);
  if (S.mode === 'week') return captureWeekDay(x);
  if (S.mode === 'leaps') return captureLeapsDay(x);
  const day = x.d; await gotoDate(day); await fixTime();
  const spot = readSpotStrict(await now(), x.pc); S.spot = spot;
  const need = monthliesWithin(day, x.maxDte > 65 ? x.maxDte : 65), { lo: lo0, hi: hi0, up } = strikeRange(spot, x.vix);   // maxDte: v0.24.2, set per recapture day
  // v0.24.4: per-day strike limits from the recapture list widen the sweep; the completeness check keeps lo0..hi0
  const lo = x.minK > 0 && x.minK < lo0 ? x.minK : lo0, hi = x.maxK > hi0 ? x.maxK : hi0;
  log(`SPY ${spot}, VIX before ${x.vix == null ? '?' : x.vix}: strikes ${lo}–${hi} (+${Math.round(up * 100)} %), monthlies ${need.join(', ')}`);
  const got = new Map(); let saved = 0;
  const add = r => { saved += r.saved; r.rows.forEach(q => { (got.get(q.expiry) || got.set(q.expiry, new Set()).get(q.expiry)).add(+q.strike); }); };
  // Expiry-day chain (Thomas 2026-11-27: no hand captures). A Missing-list day that is itself a monthly expiry also reads
  // that day's own chain (0 DTE), which a Calendar trade needs on its exit day. Tried first; if ONE does not list it, the
  // day goes on as before and the server keeps it on the Missing days list with a note.
  if (x.state === 'failed' && isMonthly(day) && !need.includes(day)) {
    try { await showExpiry(day, day); await sweepRange(day, lo, hi, add); log(`${day}: expiry-day chain read (0 DTE)`, 'ok'); }
    catch (e) { if (FATAL.test(e.message)) throw e; log(`${day}: expiry-day chain (0 DTE) not read: ${e.message}`, 'bad'); }
  }
  for (const e of need) { if ((got.get(e) || new Set()).size) continue; await showExpiry(e, day); await sweepRange(day, lo, hi, add); }
  const inRange = e => [...(got.get(e) || [])].filter(k => k >= lo && k <= hi).length;
  const off30 = e => Math.abs(Date.parse(e) - Date.parse(day) - 30 * 864e5);
  const e30 = need.reduce((b, e) => off30(e) < off30(b) ? e : b, need[0]);
  const note = need.map(e => `${e}: ${inRange(e)}`).join(', ') + ` strikes in ${lo}–${hi}`;
  // Complete = no hole (v0.24.1, Thomas 2026-11-25): at high SPY prices ONE lists $1 strikes only near the money and $5
  // above (2025-07-08, 2025-08-15: $1 up to 620, then 625, 630 …; 2025-07-03: only $5 in 592–681). A count limit fails
  // there. Now: strikes reach both ends of the range (±$5) and no gap is wider than $5 (a missed screen leaves a big hole).
  const hole = e => { const k = [...(got.get(e) || [])].filter(v => v >= lo0 - 5 && v <= hi0 + 5).sort((a, b) => a - b);
    if (k.length < 10) return `only ${k.length} strikes`; if (k[0] > lo0 + 5) return `starts at ${k[0]}`; if (k[k.length - 1] < hi0 - 5) return `ends at ${k[k.length - 1]}`;
    for (let i = 1; i < k.length; i++) if (k[i] - k[i - 1] > 5) return `gap ${k[i - 1]}–${k[i]}`; return ''; };
  const why = e30 ? hole(e30) : 'no monthly';
  if (why) throw new Error(`Too few strikes for the ~30 DTE monthly ${e30}: ${why}; ${note}.`);
  log(`${day} done: ${saved} prices; ${note}`, 'ok');
  return { saved, note };
}
// Frame sets per strategy (v0.27.0): monthly + weekly runs = Calls, LEAPS run = LEAPS puts. Loaded fresh at every run start,
// so a change on the Frames tab counts without F5; the run starts only when the set passed its column check unchanged.
const runSet = () => (isPut() ? 'leaps' : 'call');   // 'leaps' = the RUT puts set (bid, ask, delta)
function setZonesFrom(st) { S.zonesCall = st.zones || {}; S.zonesPut = st.zonesPut || {}; S.zonesLeaps = st.zonesLeaps || {}; S.zonesOk = st.zonesOk || {}; S.zones = isPut() ? S.zonesLeaps : S.zonesCall; }
async function framesReady() {
  setZonesFrom(await api('/api/state')); S.cfg = await api('/api/ctl'); const set = runSet(), ok = S.zonesOk[set], name = COLS.SETS[set].name;
  if (!ok || ok.sig !== COLS.sig(S.zones, set)) throw new Error(`Frames ${name} ${ok ? 'changed since their last column check' : 'never checked'}: Frames tab → ${set === 'leaps' ? 'RUT puts' : 'Calls'} → Check columns.`);
  log(`Frames ${name}: column check passed ${new Date(ok.at).toLocaleString('de-DE')}`, 'ok');
}
// first screen of every run: the header row of ONE must show the columns where this set's frames are
async function columnsOnScreen() {
  const f = await grabFrame(); if (!f) throw new Error('Share the ONE window first.');
  const r = COLS.check(S.zones, await COLS.headerCells(f, S.cfg.boxes.grid_area, S.cfg.boxes.header_row), runSet());
  if (!r.ok) throw new Error('Columns: ' + r.why);
  log(`Columns on ONE OK: ${r.side}, ${r.items.length} frames in the right columns`, 'ok');
}
let RUNST = null;
const lpSet = (x = {}) => (S.mode === 'leaps' ? { set: $('rWk').value } : S.mode === 'rut' ? { slot: x.slot, kinds: x.kinds } : {});
async function runStatus() { RUNST = await api(`/api/${runApi()}-status` + (S.mode === 'leaps' ? '?set=' + $('rWk').value : '')); renderRun(); return RUNST; }
// LEAPS: weekly highs first (Thomas 2026-11-28); untick later to fill up the other days. Remembered.
try { const v = localStorage.getItem('spycal-lpset'); if (['m', 'w', 'a'].includes(v)) $('rWk').value = v; } catch {}
$('rWk').onchange = async () => { try { localStorage.setItem('spycal-lpset', $('rWk').value); } catch {} S.missOff = new Set(); if (!S.busy) { await runStatus(); presetRange(); } };
const wkShow = () => { $('rWkBox').hidden = S.mode !== 'leaps'; }; wkShow();
function renderRun() {
  if (!RUNST) return; const f = $('rFrom').value, t = $('rTo').value, all = RUNST.days, rng = all.filter(x => x.d >= f && x.d <= t);
  const cnt = l => ({ done: l.filter(x => x.state === 'done').length, failed: l.filter(x => x.state === 'failed').length, open: l.filter(x => x.state === 'open').length });
  const a = cnt(all), r = cnt(rng), avg = S.runAvg ? Math.round(S.runAvg / 1000) : null;
  $('runInfo').innerHTML = `All ${all.length} ${S.mode === 'rut' ? 'slots' : 'days'} (${RUNST.first} … ${RUNST.last}): <b>${a.done}</b> done · <b>${a.failed}</b> failed · <b>${a.open}</b> open`
    + ` &nbsp;|&nbsp; range: <b>${r.done}</b> done · <b>${r.failed}</b> failed · <b>${r.open}</b> open`
    + (avg ? ` &nbsp;|&nbsp; ${avg} s per day, about ${Math.round((r.open + r.failed) * avg / 60)} min left in range` : '');
  // Missing days (Thomas 2026-11-24, v0.24.1): failed days anywhere + days never captured before "From". Each has a tick
  // (on by default; S.missOff remembers the ones you untick); ticked ones run first with the next run when the box above is on.
  const ms = missingDays(), on = ms.filter(x => !S.missOff.has(x.d)).length;
  $('missCnt').textContent = ms.length ? `${on} of ${ms.length} ticked` : 'none';
  $('runFailed').innerHTML = ms.map(x => `<li><label><input type="checkbox" data-miss="${x.d}"${S.missOff.has(x.d) ? '' : ' checked'}> <b>${x.d}${x.slot && S.mode === 'rut' ? ' ' + x.slot + ' · ' + x.kinds : ''}</b></label> ${x.state === 'failed' ? String(x.note || 'failed').replace(/</g, '&lt;') : 'not captured yet'} <button data-retry="${x.d}">Retry now</button></li>`).join('');
}
S.missOff = new Set();
function missingDays() { const f = $('rFrom').value; return RUNST ? RUNST.days.filter(x => x.state === 'failed' || (x.state === 'open' && f && x.d < f)) : []; }
function missingTicked() { return $('rRetry').checked ? missingDays().filter(x => !S.missOff.has(x.d)).map(x => x.d) : []; }
// These stop the run at once instead of marking days failed (v0.24.0): nothing on ONE's side is wrong, the link to it is.
const FATAL = /^Columns: |^Frames |^Ticker: |Stopped by you|Share the ONE window|No picture from the shared window|helper is not running|helper stopped|helper did not answer/i;
async function runCapture(from, to, retryFailed, extra = []) {
  if (S.busy) return; if (!baseOf()) return say(`Learn the clean ${screenName()} first (section 1): ONE on its ${screenName()}, then Learn clean screen.`, 'bad');
  S.busy = true; S.stop = false; S.target = 'run'; $('runStart').disabled = true; let fails = 0;
  try {
    const ka = await api('/api/keep-awake', { on: true }).catch(e => ({ on: false, error: e.message }));
    log(ka.on ? 'PC kept awake (no sleep, display stays on) until the run ends' : 'Could not keep the PC awake: ' + (ka.error || '?'), ka.on ? 'ok' : 'bad');
    if ($('rDark').checked && !(from === to && extra.length === 0)) {   // not for a single "Retry now" day
      const sc = await api('/api/screens', { off: true }).catch(e => ({ ok: false, out: e.message }));
      S.dark = true; log(sc.ok ? 'Screens off (standby) until the run ends' : 'Could not switch the screens off: ' + sc.out, sc.ok ? 'ok' : 'bad');
    }
    await framesReady(); S.colsDone = false;
    const ex = new Set(extra), st = await runStatus();
    const list = st.days.filter(x => x.state !== 'done' && (ex.has(x.d) || (x.d >= from && x.d <= to && (x.state === 'open' || retryFailed))));
    // v0.31.0 (Thomas 2026-11-28): LEAPS weekly highs / all days run sorted by TIME, then date: all 09:35 days, then 09:40 …
    // ONE keeps the time when the date is typed, so the time keys are needed only once per time group.
    if ((S.mode === 'leaps' && $('rWk').value !== 'm') || S.mode === 'rut') { list.sort((a, b) => (a.slot || '').localeCompare(b.slot || '') || a.d.localeCompare(b.d));
      const g = {}; list.forEach(x => g[x.slot] = (g[x.slot] || 0) + 1); log('Order by time: ' + Object.entries(g).map(([t, n]) => `${t} ×${n}`).join(', ')); }
    log(`— Capture run ${from} … ${to}: ${list.length} days${ex.size ? ` (incl. ${list.filter(x => ex.has(x.d)).length} missing days)` : ''}`);
    for (const x of list) {
      await pauseGate(); const t0 = Date.now(); let ok = false, err = ''; RUN = newRun();
      for (let a = 0; a < 2 && !ok; a++) {
        try { log(`— ${x.d}${x.slot && S.mode === 'rut' ? ' ' + x.slot + ' (' + x.slotWhy + ')' : ''}${a ? ' (retry)' : ''}`); const r = await captureRunDay(x);
          // weekly run: an expiry ONE does not list / with gaps -> day stays on the Missing days list with the note, no retry
          const v = await api(`/api/${runApi()}-day`, { ...lpSet(x), one_date: x.d, state: r.problem ? 'failed' : 'done', saved: r.saved, note: r.problem ? `${r.problem} | ${r.note}` : r.note }); ok = true; calSignal({ type: 'day', d: x.d });
          if (r.problem) log(`${x.d}: kept on the Missing days list: ${r.problem}`, 'bad');
          if (v && v.state === 'failed' && v.missing && v.missing.length) log(`${x.d}: prices saved, but kept on the Missing days list: ${v.missing.join('; ')}`, 'bad'); }
        catch (e) { if (FATAL.test(e.message)) throw e; err = e.message; log(`${x.d}: ${err}`, 'bad'); }
      }
      api('/api/autotest-run', { test: 'capture ' + x.d + (x.slot ? ' ' + x.slot : ''), ok, log: RUN }).catch(() => {});
      if (!ok) { await api(`/api/${runApi()}-day`, { ...lpSet(x), one_date: x.d, state: 'failed', note: err }); if (++fails >= 3) throw new Error('3 failed days in a row: run stopped. Check ONE (restart it?), then start again.'); }
      else fails = 0;
      const ms = Date.now() - t0; S.runAvg = S.runAvg ? S.runAvg * 0.7 + ms * 0.3 : ms; await runStatus();
    }
    log(`Capture run ${from} … ${to} finished`, 'ok');
    calSignal({ type: 'run-finished' });
  } catch (e) { log('Capture run stopped: ' + e.message, 'bad'); }
  finally { api('/api/keep-awake', { on: false }).catch(() => {}); if (S.dark) { S.dark = false; api('/api/screens', { off: false }).catch(() => {}); } S.busy = false; S.pause = false; setPauseBtn(); S.target = null; RUN = null; startGate(); runStatus().then(presetRange).catch(() => {}); }
}
$('runStart').onclick = () => runCapture($('rFrom').value, $('rTo').value, false, missingTicked());
// run mode switch (v0.25.0): remembered; locked while a run is busy; reloads that run's day list
$('rMode').value = S.mode;
$('rMode').onchange = async () => { if (S.busy) { $('rMode').value = S.mode; return say('Stop the run first.', 'bad'); }
  S.mode = $('rMode').value; try { localStorage.setItem('spycal-runmode', S.mode); } catch {} S.missOff = new Set(); S.runAvg = null;
  S.zones = isPut() ? S.zonesLeaps : S.zonesCall;   // LEAPS / RUT run reads the PUT screen with its own LEAPS frames
  renderChips(); wkShow();   // clean-screen chip follows the screen type
  $('runModeHint').textContent = RUN_HINT[S.mode]; try { await runStatus(); presetRange(); } catch (e) { $('runInfo').textContent = 'Capture run not available: ' + e.message; } };
const RUN_HINT = { rut: 'Per Mon–Fri week: the entry Wednesday 09:45 (Thursday if Wednesday is closed), the last trading day 09:45, and the 5-minute bars of the week HIGH and the week LOW (times from IWM bars). ONE on its PUT screen; only end-of-week expiries with 0–35 DTE; strikes from ATM down until bid 0.00 or |delta| < 0.5 (never below RUT −35 %); bid / ask / delta. Stored in rut_put_auto only.',
  month: 'Per day: 09:45 EST, every monthly with 1–65 days left (weeklies on the same screens too), strikes SPY −5 % … SPY +8–20 % (by VIX). Stored in call_auto.',
  leaps: 'Per trading day, at the time of SPY\'s 5-minute high bar (first day 09:45): ONE on its PUT screen, every put expiry with 300+ days left, strikes SPY −45 % … ATM, bid / ask / delta (frames: Frames → LEAPS puts). Stored in leaps_auto only.',
  week: 'Per week: its last trading day (Friday, Thursday before a holiday), 09:45 EST: the end-of-week expiries 0–4 weeks out, strikes SPY −5 % … +5 %; on a monthly expiry day also the next two monthlies (Friday roll). Stored in weekly_auto only: hand-checked prices and call_auto are never touched.' };
$('runModeHint').textContent = RUN_HINT[S.mode];
$('rRetry').onchange = renderRun;
// Screens on button removed (Thomas 2026-11-28: useless while the screens are black; any key or mouse move wakes them)
if ($('scrOn')) $('scrOn').onclick = async () => { S.dark = false; const r = await api('/api/screens', { off: false }).catch(e => ({ ok: false, out: e.message })); say(r.ok ? 'Screens on.' : 'Could not switch the screens on: ' + r.out, r.ok ? 'ok' : 'bad'); };
$('runFailed').addEventListener('change', e => { const c = e.target.closest('[data-miss]'); if (!c) return; if (c.checked) S.missOff.delete(c.dataset.miss); else S.missOff.add(c.dataset.miss); renderRun(); });
$('runStop').onclick = askStop;
['rFrom', 'rTo'].forEach(id => { $(id).onchange = renderRun; });
$('runFailed').addEventListener('click', e => { const b = e.target.closest('[data-retry]'); if (b) runCapture(b.dataset.retry, b.dataset.retry, true); });
// Preset (Thomas 2026-11-24, v0.24.1): From = the first day not captured yet, so the next run carries on where the last
// one ended; To = the newest allowed day. Failed days stay in the "failed" list (Retry buttons). Set again after every run.
function presetRange() {
  if (!RUNST) return; const open = RUNST.days.find(x => x.state === 'open');
  $('rFrom').value = open ? open.d : RUNST.first; $('rTo').value = RUNST.last; renderRun();
}
async function initRun() {
  try { await runStatus(); presetRange(); }
  catch (e) { $('runInfo').textContent = 'Capture run not available: ' + e.message; }
}

// Clicking this page takes the focus from ONE, and ONE closes its calendar popup. "Check in 5 s" leaves time to open it again.
$('check5').onclick = async () => {
  for (let i = 5; i > 0; i--) { say(`Open ONE's date calendar now: checking in ${i} s …`, 'info', 1500); await sleep(1000); }
  $('check').onclick();
};
$('check').onclick = async () => {
  const f = await grabFrame(); if (!f) return say('Share the ONE window first.', 'bad');
  const cov = overlayCheck(f), st = S.cfg.boxes.status_bar ? await readStatus(f) : null;
  try { const w = await covered(); if (w) { cov.ok = false; cov.why = (cov.why || []).concat(w); } } catch (e) { cov.ok = false; cov.why = (cov.why || []).concat('window check failed: ' + e.message); }
  $('checkOut').innerHTML = `<span class="${cov.ok ? 'ok' : 'bad'}">${cov.ok ? 'Clean: reading allowed' : 'Blocked: ' + cov.why.join('; ')}</span>`
    + (st ? `<span>Status bar: <b>${st.date || '? date'} ${st.time || '? time'} EST</b> · read “${st.text || ''}”</span>${st.crop ? `<img src="${st.crop}" alt="">` : ''}` : '');
};
$('find').onclick = async () => { try { const r = await api('/api/ctl-find'); say(r.ok ? `ONE found: ${r.w}×${r.h} px at ${r.x},${r.y}${S.cfg.frame ? ` · points set at ${S.cfg.frame.w}×${S.cfg.frame.h}` : ''}` : r.error, r.ok ? 'ok' : 'bad', 9000); } catch (e) { say(e.message, 'bad'); } };
$('share').onclick = shareWindow;
// The ONE helper runs as administrator (ONE requires it); started on demand, Windows asks once.
async function helperState() {
  let h = { running: false }; try { h = await api('/api/ctl-helper'); } catch {}
  const c = $('helperChip'); c.className = 'chip ' + (h.running && h.admin ? 'ok' : 'bad');
  c.textContent = h.running ? (h.admin ? 'ONE helper running (admin)' : 'ONE helper running WITHOUT admin rights') : 'ONE helper not running';
  $('helper').hidden = !!(h.running && h.admin); return h;
}
$('helper').onclick = async () => {
  try {
    await api('/api/ctl-helper-start', {}); say('Windows asks for administrator rights. If no window pops up: double-click install_one_helper_task.bat in the app folder once (asks one time) - after that the helper starts without a prompt.', 'info', 40000);
    for (let i = 0; i < 40; i++) { await sleep(1000); const h = await helperState(); if (h.running) return say(h.admin ? 'ONE helper running.' : 'Helper runs, but without administrator rights.', h.admin ? 'ok' : 'bad'); }
    say('Helper did not start. Double-click "Start ONE helper" on the desktop and answer Yes.', 'bad', 0);
  } catch (e) { say(e.message, 'bad', 0); }
};

(async () => {
  const [cfg, st] = await Promise.all([api('/api/ctl'), api('/api/state')]);
  S.cfg = cfg; setZonesFrom(st); S.holidays = st.holidays || {};
  try { OCR.setTraining(await api('/api/training')); } catch {}
  $('ver').textContent = 'v' + cfg.version; $('fmt').value = cfg.dateFmt;
  $('newest').textContent = `newest day ONE may be asked for: ${cfg.newest}`;
  if (embedded()) ONE_LINK.onChange(() => renderChips());
  renderChips(); renderTests(); helperState(); initRun();
})().catch(e => say('Load failed: ' + e.message, 'bad', 0));

// Tell the Calendar page (other tab/frame) that prices changed, so its trade-list dots refresh (Thomas 2026-11-27).
function calSignal(msg) { try { const c = new BroadcastChannel('spycal-quotes'); c.postMessage(msg); c.close(); } catch (e) { /* old browser: Calendar refreshes on focus */ } }
