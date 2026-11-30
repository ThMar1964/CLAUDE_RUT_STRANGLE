// Column finder + column check per strategy (Thomas 2026-11-28, v0.27.0).
// ONE draws a vertical line between every column of the price grid. The cells of the header row between those lines carry
// the column names (PUTS/CALLS, Bid, Ask, Delta, Theta, Model, Pos). From them:
//   grab()  places a strategy's frames exactly on the columns it needs (strike, bid, ask, and delta for LEAPS),
//   check() proves every frame of a set sits inside the right column, before a run reads a single price.
// Strategy sets: call = Calendar / monthly / weekly runs, capture, Bull Call (CALLS, bid, ask)
//                put  = Wheel page, daily puts (PUTS, bid, ask)
//                leaps = LEAPS put run (PUTS, bid, ask, delta)
(function (g) {
  const CHAINS = ['short', 'long', 'c3', 'c4', 'c5'];
  const SETS = {
    call: { side: 'CALLS', cols: ['bid', 'ask'], name: 'Calls (Calendar, monthly + weekly runs)' },
    put: { side: 'PUTS', cols: ['bid', 'ask'], name: 'Puts (Wheel, daily puts)' },
    leaps: { side: 'PUTS', cols: ['bid', 'ask', 'delta'], name: 'RUT puts (bid, ask, delta)' },
  };
  const WORDS = { CALLS: /CA[L1I]{2}S?/, PUTS: /P[UV][T7]S?/, BID: /B[I1L]D/, ASK: /A[S5]K/, DELTA: /DE[L1I]T/, THETA: /THE?TA/, MODEL: /MOD/, POS: /^P[O0]S$/ };
  const COLWORD = { bid: 'BID', ask: 'ASK', delta: 'DELTA' };
  const gray = (d, i) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;

  // x of every vertical line through the price grid (absolute frame px); same rule as the clean-screen check
  function vLines(frame, b) {
    const im = frame.getContext('2d', { willReadFrequently: true }).getImageData(b.x, b.y, b.w, b.h), d = im.data;
    const col = x => { const v = []; for (let y = 0; y < b.h; y += 3) v.push(gray(d, (y * b.w + x) * 4)); return v; };
    const medOf = v => { const s = [...v].sort((p, q) => p - q); return s[s.length >> 1]; };
    const meds = [], uni = [];
    for (let x = 0; x < b.w; x++) { const v = col(x), m = medOf(v); meds.push(m); uni.push(v.filter(q => Math.abs(q - m) <= 10).length / v.length); }
    const out = [];
    for (let x = 3; x < b.w - 3; x++) if (uni[x] >= 0.97 && meds[x] < meds[x - 3] - 12 && meds[x] < meds[x + 3] - 12 && meds[x] <= meds[x - 1] && meds[x] <= meds[x + 1]) { if (!out.length || b.x + x - out[out.length - 1] > 4) out.push(b.x + x); }
    return out;
  }
  // header cells between the lines, each with the word it shows
  async function headerCells(frame, grid, head) {
    if (!grid || !head) throw new Error('Controls: place the header row and price grid boxes first (Frames → Controls).');
    const lines = vLines(frame, grid); if (lines.length < 6) throw new Error(`Only ${lines.length} column lines found in the price grid: is a popup on ONE?`);
    const edges = [Math.max(0, Math.min(grid.x, lines[0] - 200)), ...lines], cells = [];
    for (let i = 0; i < edges.length - 1; i++) {
      const L = edges[i], R = edges[i + 1]; if (R - L < 20) continue;
      const r = await OCR.readText(frame, { x: L + 3, y: head.y, w: R - L - 6, h: head.h }, 'header').catch(() => ({ text: '' }));
      const up = String(r.text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      cells.push({ L, R, text: r.text || '', word: Object.keys(WORDS).find(w => WORDS[w].test(up)) || '' });
    }
    // the strike column is the first named PUTS/CALLS; anything left of it is not a column
    const s = cells.findIndex(c => c.word === 'PUTS' || c.word === 'CALLS');
    return s > 0 ? cells.slice(s) : cells;
  }
  // chains in screen order: each BID starts a chain, ASK/DELTA after it belong to it
  function layout(cells) {
    const side = cells[0] && (cells[0].word === 'PUTS' || cells[0].word === 'CALLS') ? cells[0].word : '';
    const chains = []; let cur = null;
    for (const c of cells.slice(side ? 1 : 0)) {
      if (c.word === 'BID') { cur = { bid: c }; chains.push(cur); continue; }
      if (cur && (c.word === 'ASK' || c.word === 'DELTA') && !cur[c.word.toLowerCase()]) cur[c.word.toLowerCase()] = c;
    }
    return { side, strike: side ? cells[0] : null, chains: chains.slice(0, 5) };
  }
  const inner = c => ({ x: c.L + 3, w: c.R - c.L - 6 });
  // frames of a set placed on the columns; strike top/height kept, every column takes them
  function grab(Z, cells, set) {
    const S = SETS[set], lay = layout(cells), out = JSON.parse(JSON.stringify(Z || {})), miss = [];
    if (!lay.side) throw new Error('No PUTS / CALLS column found in the header row.');
    if (lay.side !== S.side) throw new Error(`ONE shows the ${lay.side} screen; ${S.name} needs ${S.side}.`);
    const st = out.strike || { y: 450, h: 1400 }; out.strike = { ...st, ...inner(lay.strike) };
    CHAINS.forEach((p, i) => {
      const ch = lay.chains[i];
      for (const c of S.cols) {
        if (!ch || !ch[c]) { if (i < 2 || ch) miss.push(`chain ${i + 1} ${c}`); continue; }
        out[p + '_' + c] = { ...inner(ch[c]), y: out.strike.y, h: out.strike.h };
      }
      if (ch && out[p + '_exp']) out[p + '_exp'].x = ch.bid.L + 3;   // expiry label starts over the chain's bid column
    });
    return { zones: out, miss, chains: lay.chains.length };
  }
  // every frame of the set inside the column with the right name
  function check(Z, cells, set) {
    const S = SETS[set], lay = layout(cells), items = [];
    const at = b => cells.find(c => b.x + b.w / 2 >= c.L && b.x + b.w / 2 < c.R);
    const one = (k, want) => {
      const b = Z && Z[k]; if (!b) return;
      const c = at(b), inside = c && b.x >= c.L - 1 && b.x + b.w <= c.R + 1;
      items.push({ k, want, got: c ? c.word || `"${c.text}"` : 'no column', ok: !!c && c.word === want && inside, inside: !!inside });
    };
    one('strike', S.side);
    CHAINS.forEach(p => S.cols.forEach(c => one(p + '_' + c, COLWORD[c])));
    if (!Z || !Z.short_bid) items.push({ k: 'short_bid', want: 'BID', got: 'no frame', ok: false });
    if (set === 'leaps' && (!Z || !Z.short_delta)) items.push({ k: 'short_delta', want: 'DELTA', got: 'no frame', ok: false });
    const bad = items.filter(x => !x.ok);
    return { ok: !bad.length && lay.side === S.side, side: lay.side, items, bad,
      why: lay.side && lay.side !== S.side ? `ONE shows the ${lay.side} screen; ${S.name} needs ${S.side}` : bad.map(x => `${x.k}: ${x.inside === false && x.got === x.want ? 'crosses the column line' : `under "${x.got}", needs ${x.want}`}`).join('; ') };
  }
  // fingerprint of the frames a set reads; a run starts only when it equals the one of the last passed check
  function sig(Z, set) {
    const keys = ['strike', ...CHAINS.flatMap(p => SETS[set].cols.map(c => p + '_' + c))];
    const s = keys.map(k => (Z && Z[k] ? [k, Z[k].x, Z[k].y, Z[k].w, Z[k].h].join(',') : k + ':-')).join('|');
    let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36);
  }
  g.COLS = { SETS, headerCells, layout, grab, check, sig };
})(window);
