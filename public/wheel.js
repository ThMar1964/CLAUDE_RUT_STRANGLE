// SPY Wheel, step 1 (Thomas 2026-11-21): collect the ATM put of every month, oldest first, by hand from ONE.
// Cycle: entry = first trading day after a monthly expiry, 09:45 ET; put = ATM on the NEXT monthly expiry.
// The big strike is a guide (Yahoo open rounded to $1); typing SPY at 09:45 from ONE sets it exactly; +/- adjusts.
// Checks: hard errors block the save; warnings need a second Enter. Never invents a price.
'use strict';
const $ = id => document.getElementById(id);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dmy = d => `${d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}`;
const wd = d => WD[new Date(d + 'T12:00:00Z').getUTCDay()];
const dte = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const num = v => { const s = String(v ?? '').trim().replace(',', '.'); return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null; };
const f2 = v => (v == null || isNaN(v) ? '–' : (+v).toFixed(2));
const S = { mode: (() => { try { return /step=call/.test(location.search) || localStorage.getItem('spycal.wheel.step') === 'call' ? 'call' : 'put'; } catch { return 'put'; } })(), zonesPut: null, framePut: null, zonesCall: null, frameCall: null, cycles: [], puts: {}, i: 0, k: null, kManual: false, warned: '', grid: {}, gridNote: '', zones: null, frame: null, stream: null, busy: false, read: null };
try { const v = localStorage.getItem('spycal.skin') || ''; if (v) document.documentElement.dataset.skin = v; } catch {}

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status} ${r.statusText}`);
  return data;
}
let msgT = null;
function say(text, kind = 'info', ms = 4000) { const m = $('msg'); m.className = `msgbar ${kind}`; m.textContent = text; m.hidden = false; clearTimeout(msgT); if (ms) msgT = setTimeout(() => { m.hidden = true; }, ms); }

const cur = () => S.cycles[S.i];
const firstMissing = (from = 0) => { for (let j = from; j < S.cycles.length; j++) if (!S.puts[S.cycles[j].entry]) return j; return -1; };
// assigned = SPY closed below the put strike on expiry day (Yahoo close)
const assignedOf = (c, p) => (p && c.close != null ? c.close < Number(p.strike) : null);

// Coming back from the Frames tab: take the put frames saved there (no F5 needed).
window.reloadZones = async () => { try { const st = await api('/api/state'); setZones(st); } catch {} };
// put frames for step 1, call frames for step 2 (stored apart)
function setZones(st) { S.zonesPut = st.zonesPut; S.framePut = st.framePut; S.zonesCall = st.zones; S.frameCall = st.frame; S.zones = S.zonesPut; S.frame = S.framePut; }
async function load() {
  const [v, st] = await Promise.all([api('/api/wheel-view'), api('/api/state')]);
  setZones(st);
  try { window.ONEOCR.setTraining(await api('/api/training')); } catch {}
  S.cycles = v.cycles; S.puts = v.puts; S.grid = v.grid || {};
  $('ver').textContent = v.version ? 'v' + v.version : '';
}

function go(i, glow = false) {
  if (S.mode === 'call') return goCall(i, glow);
  S.read = null; S.gridNote = ''; $('readout').innerHTML = '';
  S.i = Math.max(0, Math.min(S.cycles.length - 1, i));
  const c = cur(), p = S.puts[c.entry];
  S.k = p ? Number(p.strike) : c.atm; S.kManual = false; S.warned = '';
  $('spy').value = p && p.spy ? p.spy : '';
  $('bid').value = p ? p.bid : ''; $('ask').value = p ? p.ask : '';
  render();
  if (glow) { const el = $('cap'); el.classList.remove('glow'); void el.offsetWidth; el.classList.add('glow'); }
  if (document.activeElement && /INPUT/.test(document.activeElement.tagName)) document.activeElement.blur();  // Space = Capture & next
  const row = document.querySelector(`.wrows .r[data-i="${S.i}"]`); if (row) row.scrollIntoView({ block: 'nearest' });
}

function checks() {
  const c = cur(), b = num($('bid').value), a = num($('ask').value), spy = num($('spy').value) || c.open, out = [];
  ['bid', 'ask'].forEach(id => $(id).classList.remove('bad'));
  if ($('bid').value.trim() && b == null) { out.push(['bad', 'Bid is not a number.']); $('bid').classList.add('bad'); }
  if ($('ask').value.trim() && a == null) { out.push(['bad', 'Ask is not a number.']); $('ask').classList.add('bad'); }
  if (b != null && a != null) {
    if (b > a) { out.push(['bad', 'Bid is above the ask.']); $('bid').classList.add('bad'); }
    if (!(a > 0)) out.push(['bad', 'Ask must be above 0.']);
    const m = (a + b) / 2, t = Math.max(1, dte(c.entry, c.exp)) / 365, root = spy * Math.sqrt(t);
    // ATM put ≈ 0.4 × vol × SPY × √t. Below vol 7.5 % or above vol 90 % is unusual: probably the wrong row or expiry.
    if (spy && m < 0.03 * root) out.push(['warn', `Mid ${f2(m)} is very low for an ATM put ${dte(c.entry, c.exp)} days out. Right expiry and strike?`]);
    if (spy && m > 0.36 * root) out.push(['warn', `Mid ${f2(m)} is very high for an ATM put. Right expiry and strike?`]);
    if (m > 0 && (a - b) / m > 0.10) out.push(['warn', `Spread ${f2(a - b)} is over 10 % of the mid.`]);
  }
  if (spy && S.k != null && Math.abs(S.k - spy) > 3) out.push(['warn', `Strike ${S.k} is ${f2(Math.abs(S.k - spy))} away from SPY ${f2(spy)}: not ATM.`]);
  return out;
}

function render() {
  if (S.mode === 'call') return renderCalls();
  $('expLb').textContent = 'Put expiry';
  const c = cur(), p = S.puts[c.entry], n = S.cycles.length, done = S.cycles.filter(x => S.puts[x.entry]).length;
  $('cnt').textContent = `${done} of ${n}`;
  $('barIn').style.width = (100 * done / n).toFixed(1) + '%';
  $('step').textContent = `Month ${S.i + 1} of ${n}`;
  $('day').innerHTML = `${wd(c.entry)} ${dmy(c.entry)} <small>09:45</small>`;
  $('exp').innerHTML = `${dmy(c.exp)} <small>(${dte(c.entry, c.exp)})</small>`;
  const spyIn = num($('spy').value);
  // Grey + 'guess' until the strike comes from ONE (SPY Last read or typed, or a stored pick); Yahoo open is 09:30, not 09:45.
  const firm = !!(spyIn || S.kManual || p);
  $('k').textContent = S.k ?? '?'; $('k').classList.toggle('guess', !firm);
  $('kTag').textContent = firm ? '' : 'guess';
  $('ksrc').innerHTML = spyIn ? `From SPY Last ${f2(spyIn)} at 09:45 (ONE), rounded.` + (S.kManual ? ' <span class="chg">Changed by hand.</span>' : '')
    : c.open ? `Guess from the Yahoo open ${f2(c.open)} (09:30). Capture &amp; next takes SPY Last from ONE.` + (S.kManual ? ' <span class="chg">Changed by hand.</span>' : '') : 'No Yahoo open for this day: type SPY at 09:45.';
  const b = num($('bid').value), a = num($('ask').value);
  $('mid').textContent = b != null && a != null ? f2((a + b) / 2) : '–';
  $('checks').innerHTML = checks().map(([k, t]) => `<div class="${k}">${t}</div>`).join('') + (S.warned ? '<div class="warn"><b>Press Enter again to save anyway.</b></div>' : '');
  $('prev').disabled = S.i === 0; $('skip').disabled = S.i === n - 1;
  const as = assignedOf(c, p);
  $('saved').innerHTML = p
    ? `<span>Stored: <b>K ${p.strike}</b> · bid <b>${p.bid}</b> · ask <b>${p.ask}</b>${p.spy ? ` · SPY <b>${p.spy}</b>` : ''}</span>`
      + (c.close != null ? `<span>Expiry close <b>${f2(c.close)}</b> → ${as ? '<span class="as">assigned</span>' : '<span class="ok">expired worthless</span>'}</span>` : '<span>Expiry still open</span>')
      + (S.grid[c.entry] ? `<span>Put store this day: <b>${S.grid[c.entry].n}</b> prices, <b>${S.grid[c.entry].e}</b> expiries</span>` : "")
      + `<button class="danger" id="del" type="button" title="Forgets this month&#39;s pick.&#10;The stored put prices stay.">Delete pick</button>`
    : `<span>Not stored yet.</span>`;
  const del = $('del'); if (del) del.onclick = async () => { if (!confirm(`Delete the pick of ${dmy(c.entry)}? The stored put prices stay.`)) return; await api('/api/wheel-put-delete', { entry: c.entry }); delete S.puts[c.entry]; go(S.i); say('Pick deleted; stored put prices kept.', 'info'); };
  renderList();
}

function renderList() {
  let html = '', yr = '';
  S.cycles.forEach((c, i) => {
    const y = c.entry.slice(0, 4); if (y !== yr) { yr = y; html += `<div class="yr">${y}</div>`; }
    const p = S.puts[c.entry], as = assignedOf(c, p);
    html += `<div class="r${i === S.i ? ' cur' : ''}" data-i="${i}" title="${p ? (as ? 'Put stored; assigned at expiry' : 'Put stored') : 'No put yet'}">`
      + `<span class="wd${p ? (as ? ' as' : ' ok') : ''}"></span><span>${dmy(c.entry)}</span>`
      + `<span class="k">${p ? p.strike : c.atm ?? ''}</span><span class="px">${p ? `${p.bid} / ${p.ask}` : ''}</span></div>`;
  });
  $('rows').innerHTML = html;
}

async function save() {
  const c = cur(), list = checks();
  const bad = list.filter(x => x[0] === 'bad');
  if (!$('bid').value.trim() || !$('ask').value.trim()) { say('Type bid and ask first.', 'bad'); return; }
  if (bad.length) { say(bad[0][1], 'bad'); return; }
  const key = JSON.stringify([S.k, $('bid').value, $('ask').value, $('spy').value]);
  if (list.length && S.warned !== key) { S.warned = key; render(); return; }
  const spy = num($('spy').value);
  try {
    await api('/api/wheel-put', { entry: c.entry, strike: String(S.k), bid: String(num($('bid').value)), ask: String(num($('ask').value)), spy: spy ? String(spy) : '' });
  } catch (e) { say(e.message, 'bad', 0); return; }
  S.puts[c.entry] = { one_date: c.entry, expiry: c.exp, strike: String(S.k), bid: String(num($('bid').value)), ask: String(num($('ask').value)), spy: spy ? String(spy) : null };
  const nxt = firstMissing(S.i + 1);
  if (nxt === -1 && S.i === S.cycles.length - 1) { render(); say('All months stored.', 'ok'); return; }
  say(`Saved ${dmy(c.entry)} · K ${S.k}`, 'ok', 2000);
  go(S.i + 1, true);
}

function setK(k, manual) { S.k = k; if (manual) S.kManual = true; S.warned = ''; render(); }

$('form').addEventListener('submit', e => { e.preventDefault(); save(); });
['spy', 'bid', 'ask'].forEach(id => $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } }));
['bid', 'ask'].forEach(id => $(id).addEventListener('input', () => { S.warned = ''; render(); }));
$('spy').addEventListener('input', () => { const v = num($('spy').value); if (v && !S.kManual) S.k = Math.round(v); else if (!v && !S.kManual) S.k = (S.puts[cur().entry] ? Number(S.puts[cur().entry].strike) : cur().atm); S.warned = ''; render(); });
$('kUp').onclick = () => setK((S.k ?? 0) + 1, true);
$('kDown').onclick = () => setK((S.k ?? 0) - 1, true);
$('prev').onclick = () => go(S.i - 1);
$('skip').onclick = () => go(S.i + 1);
$('nextMiss').onclick = () => { if (S.mode === 'call') { const j = firstOpenMonth(S.i + 1), k = j === -1 ? firstOpenMonth(0) : j; if (k === -1) say('All call months stored.', 'ok'); else goCall(k, true); return; } const j = firstMissing(S.i + 1); const k = j === -1 ? firstMissing(0) : j; if (k === -1) say('All months stored.', 'ok'); else go(k, true); };
$('rows').addEventListener('click', e => { const r = e.target.closest('.r'); if (r) go(+r.dataset.i); });
document.addEventListener('keydown', e => {
  if (S.mode === 'put' && e.key === 'ArrowUp' && !e.ctrlKey) { e.preventDefault(); setK((S.k ?? 0) + 1, true); }
  else if (S.mode === 'put' && e.key === 'ArrowDown' && !e.ctrlKey) { e.preventDefault(); setK((S.k ?? 0) - 1, true); }
  else if (e.ctrlKey && e.key === 'ArrowLeft') { e.preventDefault(); go(S.i - 1); }
  else if (e.ctrlKey && e.key === 'ArrowRight') { e.preventDefault(); go(S.i + 1); }
});
(() => { const el = $('skin'); let v = ''; try { v = localStorage.getItem('spycal.skin') || ''; } catch {} el.value = v;
  el.addEventListener('change', () => { const x = el.value; if (x) document.documentElement.dataset.skin = x; else delete document.documentElement.dataset.skin; try { localStorage.setItem('spycal.skin', x); } catch {} }); })();

// Step switch: 1 · Puts / 2 · Calls (remembered)
function setStep(v) {
  S.mode = v; try { localStorage.setItem('spycal.wheel.step', v); } catch {}
  document.documentElement.classList.toggle('callmode', v === 'call');
  document.querySelectorAll('#stepT [data-step]').forEach(b => b.classList.toggle('on', b.dataset.step === v));
  $('callBox').hidden = v !== 'call';
  $('adj').dataset.frames = v; $('adj').textContent = v === 'call' ? 'Adjust call frames ▸' : 'Adjust put frames ▸';
  $('nextMiss').title = v === 'call' ? 'Oldest month with a call screen still open' : 'Oldest month without a put';
  const want = (location.search.match(/[?&]d=(\d{4}-\d{2}-\d{2})/) || [])[1], wi = want ? S.cycles.findIndex(c => c.entry === want) : -1;  // ?d=YYYY-MM-DD opens that month
  if (v === 'call') { const j = wi >= 0 ? wi : firstOpenMonth(0); goCall(j === -1 ? 0 : j); } else { const j = firstMissing(0); go(j === -1 ? 0 : j); }
}
$('stepT').addEventListener('click', e => { const b = e.target.closest('[data-step]'); if (b && b.dataset.step !== S.mode) setStep(b.dataset.step); });
load().then(() => loadCalls()).then(() => setStep(S.mode)).catch(e => say('Could not load: ' + e.message, 'bad', 0));
