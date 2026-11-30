// Wheel page, step 2: calls (Thomas 2026-11-21). Per month the strikes any start month can need as a call (server:
// GET /api/wheel-calls), grouped into screens of at most 40 points. Big numbers = the strikes to have on screen; more
// than one screen = "Screen 1 of 2". Capture & next reads the CALL screen with the call frames, stores every call price
// on screen (all strikes, every visible monthly chain) in the call price store (quotes), then moves to the next screen
// or month. A screen is done when all its strikes are stored for the month's call expiry (= the next monthly).
'use strict';
const CS = { months: [], ci: 0 };
const mCur = () => CS.months[S.i];
const firstOpenScreen = m => Math.max(0, m.screens.findIndex(s => !s.done));
const monthDone = m => m.screens.every(s => s.done);
const firstOpenMonth = (from = 0) => { for (let j = from; j < CS.months.length; j++) if (!monthDone(CS.months[j])) return j; return -1; };

async function loadCalls() { CS.months = (await api('/api/wheel-calls')).months; }

function goCall(i, glow) {
  S.read = null; S.gridNote = ''; $('readout').innerHTML = '';
  S.i = Math.max(0, Math.min(CS.months.length - 1, i));
  CS.ci = firstOpenScreen(mCur());
  renderCalls();
  if (glow) { const el = $('cap'); el.classList.remove('glow'); void el.offsetWidth; el.classList.add('glow'); }
  if (document.activeElement && /INPUT/.test(document.activeElement.tagName)) document.activeElement.blur();
  const row = document.querySelector(`.wrows .r[data-i="${S.i}"]`); if (row) row.scrollIntoView({ block: 'nearest' });
}

function renderCalls() {
  const m = mCur(), n = CS.months.length, done = CS.months.filter(monthDone).length, s = m.screens[CS.ci], ns = m.screens.length;
  $('cnt').textContent = `${done} of ${n}`;
  $('barIn').style.width = (100 * done / n).toFixed(1) + '%';
  $('step').textContent = `Month ${S.i + 1} of ${n}`;
  $('day').innerHTML = `${wd(m.entry)} ${dmy(m.entry)} <small>09:45</small>`;
  $('expLb').textContent = 'Call expiry';
  $('exp').innerHTML = `${dmy(m.exp)} <small>(${dte(m.entry, m.exp)})</small>`;
  if (!s) {  // first month: no put before it, so no call can be needed
    $('scrN').textContent = ''; $('scrN').classList.remove('multi');
    $('cLo').textContent = '–'; $('cTo').hidden = true; $('cHi').hidden = true;
    $('cKs').innerHTML = '<span class="cknote">No call this month: there is no put before it. Skip to the next month.</span>';
  } else {
    $('scrN').textContent = ns > 1 ? `Screen ${CS.ci + 1} of ${ns}` : '1 screen';
    $('scrN').classList.toggle('multi', ns > 1);
    $('cLo').textContent = s.hi; $('cHi').textContent = s.lo;  // top strike first (Thomas) $('cTo').hidden = s.lo === s.hi; $('cHi').hidden = s.lo === s.hi;
    const miss = s.Ks.filter(K => !s.have.includes(K));
    if (s.extra) $('cKs').innerHTML = `<span class="cknote big">Older assignments that can still be held: strikes up to <b>${m.outside[m.outside.length - 1]}</b>. Put <b>${s.hi}</b> to <b>${s.lo}</b> on screen${s.done ? ' — <b>stored</b>' : ''}.</span>`
      + `<span class="cknote">Put chain of ${dmy(m.from)} = ${m.screens.find(x => !x.extra).hi}–${m.screens.find(x => !x.extra).lo}; screens run from the highest old strike down to it without gaps · SPY ${m.spy ?? '?'}</span>`;
    else $('cKs').innerHTML = `<span class="cknote big">Same strikes as the put chain of <b>${dmy(m.from)}</b> (top ${s.hi}, bottom ${s.lo}, ${s.Ks.length} strikes listed). Calls stored: <b>${s.have.length} of ${s.Ks.length}</b>`
      + (s.have.length && miss.length && miss.length <= 12 ? ` · missing ${miss.join(', ')}` : '') + ` · SPY ${m.spy ?? '?'}</span>`
      + (s.notListed && s.notListed.length ? `<span class="cknote">Not listed by ONE on this day ($5 steps), not needed: ${s.notListed.length > 10 ? s.notListed.length + ' strikes' : s.notListed.join(', ')}</span>` : '')
      + (ns > 1 ? `<span class="cknote">All screens, top first: ${m.screens.map((x, j) => (j === CS.ci ? '<b>' : '') + x.hi + '–' + x.lo + (j === CS.ci ? '</b>' : '')).join(' → ')} (older assignments up to ${m.outside[m.outside.length - 1]})</span>` : '');
  }
  $('checks').innerHTML = '';
  // Thomas: tile cyan when a captured screen still has strikes missing
  const partial = !!s && s.have.length > 0 && (s.extra ? !s.done : s.have.length < s.Ks.length);
  $('callBox').classList.toggle('missing', partial);
  $('prev').disabled = S.i === 0; $('skip').disabled = S.i === n - 1;
  $('saved').innerHTML = monthDone(m) ? '<span class="ok">All call strikes of this month stored.</span>' : `<span>Screens done: ${m.screens.filter(x => x.done).length} of ${ns}</span>`;
  renderCallList();
}

function renderCallList() {
  let html = '', yr = '';
  CS.months.forEach((m, i) => {
    const y = m.entry.slice(0, 4); if (y !== yr) { yr = y; html += `<div class="yr">${y}</div>`; }
    const ns = m.screens.length, dn = m.screens.filter(x => x.done).length, all = dn === ns;
    html += `<div class="r${i === S.i ? ' cur' : ''}" data-i="${i}" title="${all ? 'All call strikes stored' : dn + ' of ' + ns + ' screens done'}">`
      + `<span class="wd${all ? ' ok' : dn ? ' half' : ''}"></span><span>${dmy(m.entry)}</span>`
      + `<span class="k">${m.screens.length ? m.screens[0].hi + '–' + m.screens[m.screens.length - 1].lo : '–'}</span><span class="px"></span></div>`;
  });
  $('rows').innerHTML = html;
}

async function readCalls() {
  if (S.busy) return;
  const Z = S.zonesCall, F = S.frameCall, m = mCur(), scr = m.screens[CS.ci];
  const scrIdx = CS.ci;
  if (!scr) { const j = firstOpenMonth(S.i + 1); if (j !== -1) goCall(j, true); return; }  // first month: nothing to capture
  if (!Z || !['date_time', 'ticker', 'spy', 'strike', 'short_exp', 'short_bid', 'short_ask'].every(k => Z[k])) return say('No call frames yet: Frames tab → Calls.', 'bad', 10000);
  if (!stream()) { $('share').classList.add('attn'); return say('Share the ONE window first.', 'bad'); }
  const frame = await grabFrame(); if (!frame) return say('No picture from the shared window. Share it again.', 'bad');
  if (F && (Math.abs(frame.width - F.w) > 2 || Math.abs(frame.height - F.h) > 2))
    return say('The ONE window is ' + frame.width + '×' + frame.height + ' px, the call frames were set at ' + F.w + '×' + F.h + '. Resize ONE or adjust the call frames.', 'bad', 12000);
  const issues = [], wrong = [], crops = [], notes = [];
  let advance = false;
  S.busy = true; $('read').disabled = true; $('read').textContent = 'Reading…';
  try {
    const dt = await txt(frame, Z.date_time, 'time', issues);
    const day = OCR.parseDate(OCR.beforeEST(dt.text), m.entry) || OCR.parseDate(dt.text, m.entry), time = OCR.parseTime(dt.text);
    const tk = cleanTicker((await txt(frame, Z.ticker, 'ticker', issues)).text);
    if (tk !== 'SPY') wrong.push('ticker ' + (tk || 'not read') + ' (need SPY)');
    if (day !== m.entry) wrong.push('date ' + (day ? dmy(day) : 'not read') + ' (need ' + dmy(m.entry) + ')');
    if (time !== '09:45') wrong.push('time ' + (time || 'not read') + ' (need 09:45)');
    const wantT = dte(m.entry, m.exp), chains = [];
    for (const p of CHAINS) {
      if (!Z[p + '_exp'] || !Z[p + '_bid'] || !Z[p + '_ask']) continue;
      const r = await txt(frame, Z[p + '_exp'], 'expiry', issues), d = dteOf(r.text);
      chains.push({ p, text: r.text, dte: d, date: OCR.parseDate(r.text) || (d != null ? addDaysISO(m.entry, d) : ''), weekly: isWeekly(r.text) });
    }
    let pc = chains.find(x => !x.weekly && (OCR.parseDate(x.text, m.exp) === m.exp || x.dte === wantT));
    if (!pc) {  // misread label: the chain left of the exactly read second monthly can only be the next monthly
      const [y, mo] = m.exp.split('-').map(Number), exp2 = monthlyISO(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1), t2 = dte(m.entry, exp2);
      const i2 = chains.findIndex(x => !x.weekly && x.date === exp2 && (x.dte == null || x.dte === t2)), left = i2 > 0 ? chains[i2 - 1] : null;
      if (left && !left.weekly && (left.dte == null || left.dte < t2)) { notes.push('Call chain label read as "' + left.text + '", taken as ' + dmy(m.exp) + '.'); left.date = m.exp; left.dte = null; pc = left; }
    }
    if (!pc) wrong.push('no call chain shows ' + dmy(m.exp) + ' (' + wantT + '); read: ' + (chains.map(x => '"' + (x.text || '?') + '"').join(', ') || 'nothing'));
    else if (pc.dte != null && pc.dte !== wantT) wrong.push('call chain DTE (' + pc.dte + '), need (' + wantT + ')');
    crops.push(['Date', OCR.cropURL(frame, Z.date_time)]);
    if (pc) crops.push(['Expiry', OCR.cropURL(frame, Z[pc.p + '_exp'])]);
    if (wrong.length) { S.read = { crops, note: 'Nothing saved.' }; renderRead(); say('ONE is not on the right screen: ' + wrong.join(' · '), 'bad', 0); return; }
    // SPY Last (4th cell of the price panel) is stored for the day
    const sp = OCR.readOHLC(frame, Z.spy), cell = sp.cells.length === 4 ? sp.cells[3] : null, spv = cell && cell.score >= MIN_OK ? OCR.cleanPrice(cell.text) : '';
    // every call price on screen, every visible monthly chain
    const strikeCol = OCR.readColumn(frame, Z.strike), cols = {}, rows = [];
    const monthlies = chains.filter(x => x.date && !x.weekly && isMonthlyISO(x.date) && x.date > m.entry);
    for (const x of monthlies) cols[x.p] = { bid: OCR.readColumn(frame, Z[x.p + '_bid']), ask: OCR.readColumn(frame, Z[x.p + '_ask']) };
    for (const s of strikeCol) {
      const k = OCR.cleanStrike(s.text); if (!k || s.score < MIN_OK) continue;
      const mid = (s.y0 + s.y1) / 2, hh = Math.max(4, s.y1 - s.y0);
      const at = list => { const r = list.find(y => Math.abs((y.y0 + y.y1) / 2 - mid) <= hh * 0.6); return r && r.score >= MIN_OK ? OCR.cleanPrice(r.text) : ''; };
      for (const x of monthlies) { const b = at(cols[x.p].bid), a = at(cols[x.p].ask); if (b !== '' && a !== '') rows.push({ expiry: x.date, strike: k, bid: b, ask: a }); }
    }
    const res = await api('/api/sv-quotes', { one_date: m.entry, slot: '09:45', rows });
    if (spv) { try { await api('/api/spy-day', { one_date: m.entry, slot: '09:45', spy: spv }); } catch {} }
    S.gridNote = 'Stored ' + res.saved + ' call prices: ' + monthlies.length + ' expir' + (monthlies.length === 1 ? 'y' : 'ies') + '.';
    // which strikes of this month are now stored for the call expiry
    await loadCalls();
    const m2 = CS.months[S.i], s2 = m2.screens.find(x => x.lo === scr.lo) || m2.screens[CS.ci];
    const miss = s2.Ks.filter(K => !s2.have.includes(K));
    for (const K of [s2.lo, s2.hi]) {
      const hit = strikeCol.find(r => OCR.cleanStrike(r.text) === String(K)); if (hit) crops.push(['K ' + K, rowCrop(frame, Z.strike, hit)]);
    }
    // done = top and bottom stored and >= 90 % of the strikes (server rule)
    if (!s2.done) issues.push((miss.includes(s2.hi) ? 'Top strike ' + s2.hi + ' missing. ' : '') + (miss.includes(s2.lo) ? 'Bottom strike ' + s2.lo + ' missing. ' : '')
      + 'Calls stored ' + s2.have.length + ' of ' + s2.Ks.length + '. Scroll ONE so ' + s2.hi + ' to ' + s2.lo + ' show, then Capture again.');
    else if (miss.length) notes.push('Not read: ' + miss.join(', ') + '.');
    S.read = { crops, note: issues.concat(notes).join(' ') };
    advance = s2.done;
    renderCalls(); renderRead();
    if (!advance) say(issues[0], 'bad', 9000);
  } catch (e) { say('Read failed: ' + e.message, 'bad', 10000); }
  finally { S.busy = false; $('read').disabled = false; $('read').textContent = 'Capture & next ▸'; }
  if (!advance) return;
  // Thomas: jump to the next month ONLY when all calls of this month are captured. A screen counts as complete when it is
  // done AND (screen of the put chain) every strike is stored. Otherwise stay, list what is missing, offer 'Accept'.
  const m3 = CS.months[S.i], open = m3.screens.map((x, j) => ({ x, j })).filter(({ x }) => !x.done || (!x.extra && x.have.length < x.Ks.length));
  if (open.length) {
    const t = open.find(o => o.j === CS.ci) || open[0]; CS.ci = t.j; renderCalls();
    const miss = t.x.Ks.filter(K => !t.x.have.includes(K));
    if (t.j !== scrIdx) { const el = $('cap'); el.classList.remove('glow'); void el.offsetWidth; el.classList.add('glow'); say('Screen done. Now screen ' + (t.j + 1) + ' of ' + m3.screens.length + ': strikes ' + t.x.hi + ' to ' + t.x.lo + '.', 'ok', 5000); return; }
    $('checks').innerHTML = '<div class="warn">Still missing on this screen: <b>' + (miss.length ? miss.join(', ') : 'the range ' + t.x.hi + ' to ' + t.x.lo) + '</b>. Capture again, or if ONE does not list them: <button type="button" id="acceptMiss">Accept missing → next month</button></div>';
    $('acceptMiss').onclick = () => { const j = firstOpenMonth(S.i + 1); if (j === -1) say('No open month left.', 'ok'); else goCall(j, true); };
    return;
  }
  const j = firstOpenMonth(S.i + 1);
  say(dmy(m3.entry) + ': all calls captured.' + (notes.length ? ' ' + notes[0] : ''), 'ok', notes.length ? 8000 : 2500);
  if (j === -1) { if (firstOpenMonth(0) === -1) say('All call months stored.', 'ok'); return; }
  goCall(j, true);
}
