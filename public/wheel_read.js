// Wheel page, Read ONE (Thomas 2026-11-21): reads the PUT screen of ONE with the put frames, which are calibrated and
// stored apart from the call frames (the put screen can have the header and strike rows at other heights).
// Checks date + time + ticker + put chain (date or DTE); wrong screen -> nothing saved. SPY close sets the ATM strike
// (unless changed by hand); bid/ask read at that strike. All clean -> saved, next month. Never invents a price.
'use strict';
const OCR = window.ONEOCR, MIN_OK = 0.75;
const PUT_ZONES = ['date_time', 'ticker', 'spy', 'strike', 'short_exp', 'short_bid', 'short_ask'];  // chain 1 = the put chain
const dteOf = t => { const m = String(t || '').match(/\(\s*(\d{1,4})\s*\)/); return m ? +m[1] : null; };
const cleanTicker = t => String(t || '').toUpperCase().replace(/[^A-Z]/g, '');
const CHAINS = ['short', 'long', 'c3', 'c4', 'c5'];  // put chains 1-5 (zone names shared with the call set)
const isWeekly = t => /^[^A-Za-z0-9]*W(?:EEKLY|KLY|K)?(?![A-Za-z])/i.test(String(t || '').trim());
const addDaysISO = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function monthlyISO(y, m) {  // 3rd Friday; Thursday when Good Friday or (from 2022) Juneteenth
  const a = y % 19, b = Math.floor(y / 100), cc = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(cc / 4), k = cc % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, mm = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = y + '-' + String(Math.floor((h + l - 7 * mm + 114) / 31)).padStart(2, '0') + '-' + String(((h + l - 7 * mm + 114) % 31) + 1).padStart(2, '0');
  const dow = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay(); let s = y + '-' + String(m).padStart(2, '0') + '-' + String(((5 - dow + 7) % 7) + 15).padStart(2, '0');
  if (s === addDaysISO(easter, -2) || (y >= 2022 && m === 6 && s.endsWith('-19'))) s = addDaysISO(s, -1);
  return s;
}
const isMonthlyISO = s => !!s && monthlyISO(+s.slice(0, 4), +s.slice(5, 7)) === s;
const zonesReady = () => S.zones && PUT_ZONES.every(k => S.zones[k]);
const embedded = () => !!(window.ONE_LINK && ONE_LINK.embedded);
const stream = () => (embedded() ? ONE_LINK.stream() : S.stream);

async function shareWindow() {
  if (embedded()) return ONE_LINK.share();
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; return renderShare(); }
  try {
    S.stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'window' }, audio: false });
    const v = $('vid'); v.srcObject = S.stream; await v.play();
    S.stream.getVideoTracks()[0].addEventListener('ended', () => { S.stream = null; renderShare(); });
  } catch { S.stream = null; say('Sharing was cancelled.', 'info'); }
  renderShare();
}
function renderShare() {
  const on = !!stream(); $('share').textContent = on ? 'Stop sharing' : 'Share ONE window';
  $('share').classList.toggle('attn', !on); $('share').hidden = embedded();
}
async function grabFrame() {
  const st = stream(); if (!st) return null; const c = document.createElement('canvas');
  if (window.ImageCapture) { try { const b = await new ImageCapture(st.getVideoTracks()[0]).grabFrame(); c.width = b.width; c.height = b.height; c.getContext('2d').drawImage(b, 0, 0); if (b.close) b.close(); return c; } catch {} }
  const v = $('vid'); if (v.srcObject !== st) { v.srcObject = st; try { await v.play(); } catch {} }
  for (let i = 0; i < 40 && !v.videoWidth; i++) await new Promise(r => setTimeout(r, 50));
  if (!v.videoWidth) return null; c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c;
}
async function txt(frame, z, profile, issues) { try { return await OCR.readText(frame, z, profile); } catch (e) { issues.push(e.message); return { text: '', score: 0 }; } }
const rowCrop = (frame, z, hit) => OCR.cropURL(frame, { x: z.x, y: hit.y0 - 3, w: z.w, h: hit.y1 - hit.y0 + 6 });

async function readOne() {
  if (S.mode === 'call') return readCalls();
  if (S.busy) return;
  if (!zonesReady()) return say('No put frames yet: "Adjust put frames" → Puts → Grab frame, then place the boxes.', 'bad', 10000);
  if (!stream()) { $('share').classList.add('attn'); return say('Share the ONE window first.', 'bad'); }
  const frame = await grabFrame(); if (!frame) return say('No picture from the shared window. Share it again.', 'bad');
  if (S.frame && (Math.abs(frame.width - S.frame.w) > 2 || Math.abs(frame.height - S.frame.h) > 2))
    return say('The ONE window is ' + frame.width + '×' + frame.height + ' px, the put frames were set at ' + S.frame.w + '×' + S.frame.h + '. Resize ONE or adjust the put frames.', 'bad', 12000);
  const c = cur(), Z = S.zones, issues = [], wrong = [], crops = [], notes = [];
  let clean = false;
  S.busy = true; $('read').disabled = true; $('read').textContent = 'Reading…';
  S.gridNote = '';
  try {
    const dt = await txt(frame, Z.date_time, 'time', issues);
    const day = OCR.parseDate(OCR.beforeEST(dt.text), c.entry) || OCR.parseDate(dt.text, c.entry), time = OCR.parseTime(dt.text);
    const tk = cleanTicker((await txt(frame, Z.ticker, 'ticker', issues)).text);
    if (tk !== 'SPY') wrong.push('ticker ' + (tk || 'not read') + ' (need SPY)');
    if (day !== c.entry) wrong.push('date ' + (day ? dmy(day) : 'not read') + ' (need ' + dmy(c.entry) + ')');
    if (time !== '09:45') wrong.push('time ' + (time || 'not read') + ' (need 09:45)');
    // Every calibrated put chain: label -> expiry (date or DTE). The wheel's chain = the one showing the next monthly,
    // wherever it sits; its date AND DTE must fit. Weeklies are skipped.
    const wantT = dte(c.entry, c.exp), chains = [];
    for (const p of CHAINS) {
      if (!Z[p + '_exp'] || !Z[p + '_bid'] || !Z[p + '_ask']) continue;
      const r = await txt(frame, Z[p + '_exp'], 'expiry', issues), d = dteOf(r.text);
      const date = OCR.parseDate(r.text) || (d != null ? addDaysISO(c.entry, d) : '');
      chains.push({ p, text: r.text, dte: d, date, weekly: isWeekly(r.text) });
    }
    let pc = chains.find(x => !x.weekly && (OCR.parseDate(x.text, c.exp) === c.exp || x.dte === wantT));
    // Misread label (2026-11-21: '15 Feb 19 (24)' read as '19 Feb 19 (28)'): if the chain to its right is exactly the
    // SECOND monthly (date and DTE fit), the non-weekly chain just left of it can only be the next monthly. Taken and noted.
    if (!pc) {
      const [y, m] = c.exp.split('-').map(Number), exp2 = monthlyISO(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1), t2 = dte(c.entry, exp2);
      const i2 = chains.findIndex(x => !x.weekly && x.date === exp2 && (x.dte == null || x.dte === t2));
      const left = i2 > 0 ? chains[i2 - 1] : null;
      if (left && !left.weekly && (left.dte == null || left.dte < t2)) {
        notes.push('Put chain label read as "' + left.text + '", taken as ' + dmy(c.exp) + ' (' + wantT + ') because the next chain is ' + dmy(exp2) + '. Teach it once: Frames → Puts → Test read → Apply & Learn.');
        left.date = c.exp; left.dte = null; pc = left;
      }
    }
    if (!pc) wrong.push('no put chain shows ' + dmy(c.exp) + ' (' + wantT + '); read: ' + (chains.map(x => '"' + (x.text || '?') + '"').join(', ') || 'nothing'));
    else if (pc.dte != null && pc.dte !== wantT) wrong.push('put chain DTE (' + pc.dte + '), need (' + wantT + ')');
    crops.push(['Date', OCR.cropURL(frame, Z.date_time)]);
    if (pc) crops.push(['Expiry', OCR.cropURL(frame, Z[pc.p + '_exp'])]);
    if (wrong.length) { S.read = { crops, note: 'Nothing saved.' }; renderRead(); say('ONE is not on the right screen: ' + wrong.join(' · '), 'bad', 0); return; }
    // SPY Last (4th cell of the Open/High/Low/Last panel) sets the ATM strike (unless the strike was changed by hand)
    const sp = OCR.readOHLC(frame, Z.spy), cell = sp.cells.length === 4 ? sp.cells[3] : null, spv = cell && cell.score >= MIN_OK ? OCR.cleanPrice(cell.text) : '';
    if (spv) { $('spy').value = spv; if (!S.kManual) S.k = Math.round(Number(spv)); } else issues.push('SPY Last not read cleanly: check the strike.');
    // Store the whole screen first: all strikes x all monthly put chains (for testing longer expiries).
    const strikeCol = OCR.readColumn(frame, Z.strike), cols = {}, rows = [];
    const monthlies = chains.filter(x => x.date && !x.weekly && isMonthlyISO(x.date) && x.date > c.entry);
    for (const x of monthlies) cols[x.p] = { bid: OCR.readColumn(frame, Z[x.p + '_bid']), ask: OCR.readColumn(frame, Z[x.p + '_ask']) };
    for (const s of strikeCol) {
      const k = OCR.cleanStrike(s.text); if (!k || s.score < MIN_OK) continue;
      const m = (s.y0 + s.y1) / 2, hh = Math.max(4, s.y1 - s.y0);
      const at = list => { const r = list.find(y => Math.abs((y.y0 + y.y1) / 2 - m) <= hh * 0.6); return r && r.score >= MIN_OK ? OCR.cleanPrice(r.text) : ''; };
      for (const x of monthlies) { const b = at(cols[x.p].bid), a = at(cols[x.p].ask); if (b !== '' && a !== '') rows.push({ expiry: x.date, strike: k, bid: b, ask: a }); }
    }
    try { const g = await api('/api/wheel-grid', { entry: c.entry, spy: spv || '', rows }); S.grid[c.entry] = g.grid; S.gridNote = 'Stored ' + g.saved + ' put prices: ' + monthlies.length + ' expir' + (monthlies.length === 1 ? 'y' : 'ies') + ' (' + monthlies.map(x => dmy(x.date)).join(', ') + ').'; }
    catch (e) { issues.push('Put grid not stored: ' + e.message); }
    const Zb = { short_bid: Z[pc.p + '_bid'], short_ask: Z[pc.p + '_ask'] };
    const hit = strikeCol.find(r => OCR.cleanStrike(r.text) === String(S.k));
    $('bid').value = ''; $('ask').value = '';
    if (!hit) issues.push('Strike ' + S.k + ' not on screen: scroll ONE so it shows, then Capture again.');
    else {
      const mid = (hit.y0 + hit.y1) / 2, h = Math.max(4, hit.y1 - hit.y0);
      crops.push(['K ' + S.k, rowCrop(frame, Z.strike, hit)]);
      for (const [id, zk] of [['bid', 'short_bid'], ['ask', 'short_ask']]) {
        const z = Zb[zk], r = OCR.readColumn(frame, z).find(x => Math.abs((x.y0 + x.y1) / 2 - mid) <= h * 0.6), v = r && r.score >= MIN_OK ? OCR.cleanPrice(r.text) : '';
        crops.push([id === 'bid' ? 'Bid' : 'Ask', rowCrop(frame, z, hit)]);
        if (v) $(id).value = v; else issues.push('Put ' + id + ' not read cleanly: type it from the crop.');
      }
    }
    S.read = { crops, note: issues.concat(notes).join(' ') }; S.warned = '';
    render(); renderRead();
    clean = !issues.length && !checks().length;
    if (!clean) { say(issues[0] || 'A check needs a look: correct the values, then Enter.', issues.length ? 'bad' : 'info', 8000); $(issues.some(x => /ask/.test(x)) && $('bid').value ? 'ask' : 'bid').focus(); }
  } catch (e) { say('Read failed: ' + e.message, 'bad', 10000); }
  finally { S.busy = false; $('read').disabled = false; $('read').textContent = 'Capture & next ▸'; }
  if (clean) { await save(); if (notes.length) say(notes[0], 'info', 9000); }  // all clean -> saved at once, on to the next month
}
function renderRead() {
  const r = S.read;
  $('readout').innerHTML = r ? r.crops.map(([l, u]) => '<span class="it">' + l + '<img src="' + u + '" alt=""></span>').join('') + (S.gridNote ? '<span>' + S.gridNote + '</span>' : '') + (r.note ? '<span>' + r.note + '</span>' : '') : '';
}

$('share').onclick = shareWindow;
$('read').onclick = readOne;
if (embedded()) ONE_LINK.onChange(() => renderShare());
renderShare();
document.addEventListener('keydown', e => {
  if ((e.key === ' ' || e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.altKey && !e.metaKey && !/INPUT|TEXTAREA|SELECT|BUTTON|A/.test(document.activeElement.tagName)) { e.preventDefault(); readOne(); }
});
