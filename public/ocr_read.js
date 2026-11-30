// Reads the calibrated zones of a ONE frame.
// Prices, strikes, SPY price: digit template matching (ocr_template_match.js, ONE light theme, SCALE 2).
// Text zones: learned letters first (per zone profile, binarize variants as in CODEX_ETFS_OPTIONS), Tesseract as fallback.
// Never guesses: unreadable -> empty with score 0.
(function (global) {
  'use strict';
  const SCALE = (global.OCR_PIPELINE && global.OCR_PIPELINE.SCALE) || 2;
  const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.'];
  // English + German month names (ONE follows the Windows locale: DEZ, JÄN, MAI, OKT, MÄR/MRZ).
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
    'jän': 1, 'mär': 3, mrz: 3, mae: 3, mai: 5, okt: 10, dez: 12 };
  // In ONE's bold label font i and l are nearly the same shape ("Mai" reads "Mal"): try the swap, only to a real month name.
  const mon = w => { const x = w.toLowerCase(); return MON[x] || MON[x.replace(/[l1|]/g, 'i')] || MON[x.replace(/[i1|]/g, 'l')]; };
  const pad = n => String(n).padStart(2, '0');

  function crop(frame, z, f) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(z.w * f)); c.height = Math.max(1, Math.round(z.h * f));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(frame, z.x, z.y, z.w, z.h, 0, 0, c.width, c.height);
    return c;
  }
  function cropURL(frame, z, pad = 2) {
    const r = { x: Math.max(0, z.x - pad), y: Math.max(0, z.y - pad), w: z.w + 2 * pad, h: z.h + 2 * pad };
    r.w = Math.min(r.w, frame.width - r.x); r.h = Math.min(r.h, frame.height - r.y);
    return crop(frame, r, 1).toDataURL('image/png');
  }

  // ---------- zone profiles, taken over from CODEX_ETFS_OPTIONS ----------
  // Each zone type has its own glyph set, its own learned pool and its own binarize variants:
  //   every zone: normal + inverted; time and expiry: + 'brightText' (white text on a coloured bar);
  //   expiry: + 'blueText'. Every variant is read and the cleanest result wins (old optionOcrBinarizeVariants).
  const UP = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'], LOW = [...'abcdefghijklmnopqrstuvwxyz'], DE = ['Ä', 'Ö', 'Ü', 'ä', 'ö', 'ü', 'ß'];
  const GLYPHS = {
    digits: DIGITS,
    delta: [...DIGITS, '-'],   // v0.26.1: option delta columns ("-13.99"); learned digits are shared, '-' is learned here
    ticker: UP,
    time: [...'0123456789.:/-', ...UP, ...LOW],          // date + time + zone marker (EST/CET)
    expiry: [...UP, ...LOW, ...DE, ...'0123456789', '(', ')', "'", '.'],
    header: [...UP, ...LOW, ...DE, ...'0123456789', '.', '/', '(', ')', '%'],
  };
  const PROFILES = Object.keys(GLYPHS);
  function variants(profile) {
    const v = [{ invert: false }, { invert: true }];
    // red / green prices (the SPY Close): saturated red or green pixels count as ink, light and dark background
    if (profile === 'digits' || profile === 'delta') v.push({ invert: false, mode: 'colorText' }, { invert: true, mode: 'colorText' });
    if (profile === 'expiry') v.push({ invert: false, mode: 'blueText', blueMin: 75, blueMinChroma: 14, blueMinLead: 5, blueMinY: 30 });
    if (profile === 'time' || profile === 'expiry') v.push({ invert: false, mode: 'brightText', brightMinDelta: 14, brightColorDelta: 28, brightMinY: 145, brightMinChannel: 145, brightMaxChroma: 115 });
    return v;
  }

  // ---------- learned glyphs (as in CODEX_ETFS_OPTIONS "Apply & Learn"), one pool per profile ----------
  let TRAIN = {}; const extraCache = {};
  function setTraining(t) { TRAIN = t || {}; for (const k of Object.keys(extraCache)) delete extraCache[k]; }
  function extra(profile) {
    if (!extraCache[profile]) {
      const out = {};
      for (const [l, list] of Object.entries(TRAIN[profile] || {})) out[l] = list.map(s => ({ width: s.width, height: s.height, norm: s.norm, pixels: Float32Array.from(s.pixels) }));
      extraCache[profile] = out;
    }
    return extraCache[profile];
  }
  const learnedCount = profile => (profile ? [profile] : PROFILES).reduce((n, p) => n + Object.values(TRAIN[p] || {}).reduce((m, l) => m + l.length, 0), 0);
  const binOf = (canvas, v) => global._otmBinarizeFromImageData(canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height), v);

  // Glyph samples for the text the user confirms (spaces ignored). Glyph count must match the character count.
  // Tries every binarize variant, each single line and all lines together; takes the first exact fit.
  function learnSamples(frame, z, profile, expected) {
    const allowed = GLYPHS[profile] || GLYPHS.header;
    const labels = [...String(expected || '')].filter(ch => ch.trim() && allowed.includes(ch));
    if (!labels.length) return { samples: [], error: 'nothing to learn' };
    const up = crop(frame, z, SCALE);
    let best = null;
    for (const v of variants(profile)) {
      const bin = binOf(up, v);
      const rows = global._otmFindRows(bin).map(r => ({ ...r, glyphs: global._otmFindGlyphsInStrip(bin, r.y0, r.y1).map(g => ({ ...g, y0: r.y0, y1: r.y1 })) })).filter(r => r.glyphs.length);
      const cands = rows.map(r => ({ rows: [r], glyphs: r.glyphs }));
      if (rows.length > 1) cands.push({ rows, glyphs: rows.flatMap(r => r.glyphs) });
      for (const c of cands) {
        let glyphs = c.glyphs;
        if (glyphs.length < labels.length && c.rows.length === 1 && global._otmSplitToTargetCount) {
          const r = c.rows[0]; glyphs = global._otmSplitToTargetCount(bin, glyphs, r.y0, r.y1, labels.length).map(g => ({ ...g, y0: r.y0, y1: r.y1 }));
        }
        const off = Math.abs(glyphs.length - labels.length);
        if (!best || off < best.off) best = { off, glyphs, bin };
        if (off === 0) break;
      }
      if (best && best.off === 0) break;
    }
    if (!best) return { samples: [], error: 'no characters found in the box' };
    if (best.off) return { samples: [], error: `${best.glyphs.length} shapes found, ${labels.length} characters typed (spaces not counted)` };
    const samples = [];
    labels.forEach((label, i) => {
      const g = best.glyphs[i], t = global._otmBuildSampleFromBin(best.bin, g.y0, g.y1, g.x0, g.x1);
      if (t) samples.push({ label, template: { width: t.width, height: t.height, norm: +t.norm.toFixed(4), pixels: Array.from(t.pixels, v => Math.round(v * 1000) / 1000) } });
    });
    return { samples, error: '' };
  }

  // Text by template matching (built-in digits + learned letters of that profile), best binarize variant.
  // Score = weakest glyph. A space = a gap clearly wider than the usual letter gap of that line.
  function readTextTemplates(frame, z, profile = 'header') {
    const up = crop(frame, z, SCALE);
    let best = null;
    for (const v of variants(profile)) {
      const rows = global._otmDiagnose(up, 0, 0, up.width, up.height, { ...v, allowedLabels: GLYPHS[profile] || GLYPHS.header, extraTemplates: extra(profile), gapThreshold: 1e6 });
      let score = 1, good = 0, n = 0;
      const lines = rows.map(r => {
        const gs = r.cells.flatMap(c => c.glyphs);
        const gaps = gs.slice(1).map((g, i) => g.x0 - gs[i].x1).sort((a, b) => a - b);
        const q = gaps.length ? gaps[gaps.length >> 2] : 0;
        // Expiry labels (bold, tight): word gaps measured 18-20 px vs letter gaps 5-7 px at SCALE 2, line height 40
        // (2026-03-23 frame), so 0.45 x height (= 18) dropped spaces. 0.3 x height = 12 for expiry; other zones unchanged.
        const gap = Math.max(3, q * 2, (r.y1 - r.y0) * (profile === 'expiry' ? 0.3 : 0.45));
        return gs.map((g, i) => { n++; if (g.score >= 0.6) good++; score = Math.min(score, g.score); return (i && g.x0 - gs[i - 1].x1 > gap ? ' ' : '') + g.label; }).join('');
      }).filter(Boolean);
      const res = n ? { text: lines.join(' ').trim(), score, good, variant: v.mode || (v.invert ? 'inverted' : 'normal') } : { text: '', score: 0, good: 0, variant: '' };
      if (!best || res.good > best.good || (res.good === best.good && res.score > best.score)) best = res;
    }
    return best;
  }

  // Digit rows of a zone with the variant that yields the most clean numbers (old optionTemplateRecognizeRows).
  // delta profile: the learned digit shapes plus its own (the minus sign)
  const extraOf = profile => { if (profile !== 'delta') return extra(profile); const a = extra('digits'), b = extra('delta'), o = { ...a }; for (const [l, list] of Object.entries(b)) o[l] = (o[l] || []).concat(list); return o; };
  function digitRows(up, opts, profile = 'digits') {
    let best = null;
    for (const v of variants(profile)) {
      const rows = global._otmRecognizeRows(up, 0, 0, up.width, up.height, { ...opts, ...v, allowedLabels: GLYPHS[profile] || DIGITS, extraTemplates: extraOf(profile) });
      const usable = rows.reduce((n, r) => n + r.cells.filter(c => c.text && !c.text.includes('?') && /\d/.test(c.text)).length, 0);
      if (!best || usable > best.usable) best = { rows, usable };
    }
    return best.rows;
  }

  // One line of digits (e.g. the SPY price). Returns the longest line in the zone.
  function readNumber(frame, z) {
    const up = crop(frame, z, SCALE);
    const rows = digitRows(up, { gapThreshold: 1e6 });
    let best = null;
    for (const r of rows) {
      const text = r.cells.map(c => c.text).join('');
      const score = r.cells.length ? Math.min(...r.cells.map(c => c.score)) : 0;
      if (!best || text.length > best.text.length) best = { text, score };
    }
    return best || { text: '', score: 0 };
  }

  // SPY price panel: 2 rows x 4 columns (labels Open/High/Low/Close, then the values), as in CODEX_ETFS_OPTIONS.
  // Columns are split at the wide gaps; the value row is the one with the most prices. SPY price = Close.
  function readOHLC(frame, z) {
    const up = crop(frame, z, SCALE);
    const rows = digitRows(up, {});
    let best = null;
    for (const r of rows) {
      const y = Math.floor(z.y + r.y0 / SCALE) - 2, h = Math.ceil((r.y1 - r.y0) / SCALE) + 4;
      const cells = r.cells.map(c => ({ text: c.text, score: c.score, box: { x: Math.floor(z.x + c.x0 / SCALE) - 2, y, w: Math.ceil((c.x1 - c.x0) / SCALE) + 4, h } }));
      const prices = cells.filter(c => /^\d+\.\d+$/.test(c.text)).length;
      // most prices wins; on a tie the lower row (values sit below the Open/High/Low/Close labels)
      if (!best || prices >= best.prices) best = { cells, prices, row: { x: z.x, y, w: z.w, h } };
    }
    if (!best || !best.cells.length) return { values: [], cells: [], text: '', score: 0, rowBox: null };
    const last4 = best.cells.slice(-4);
    return { cells: last4, values: last4.map(c => c.text), text: best.cells.map(c => c.text).join(' '), score: Math.min(...last4.map(c => c.score)), rowBox: best.row };
  }

  // A tall column zone: every line with its y-range in frame pixels.
  function readColumn(frame, z, profile = 'digits') {
    const up = crop(frame, z, SCALE);
    const rows = digitRows(up, { gapThreshold: 1e6 }, profile);
    return rows.map(r => ({
      y0: z.y + r.y0 / SCALE, y1: z.y + r.y1 / SCALE,
      text: profile === 'delta' ? deltaSign(r.cells.map(c => c.text).join('')) : r.cells.map(c => c.text).join(''),
      score: r.cells.length ? Math.min(...r.cells.map(c => c.score)) : 0,
    }));
  }
  // v0.26.2 (Thomas 2026-11-28): scaled to the template size, a minus and a dot look alike, so a learned '-' still reads
  // as '.'. A delta never starts with a dot and has at most one: a leading '.' or the first of two dots is the minus.
  function deltaSign(t) { return t.charAt(0) === '.' ? '-' + t.slice(1) : t; }

  let workerP = null;
  function textWorker() {
    if (!global.Tesseract) return Promise.reject(new Error('Text reader (Tesseract) did not load. Check the internet connection and reload.'));
    if (!workerP) workerP = global.Tesseract.createWorker('eng').catch(e => { workerP = null; throw e; });
    return workerP;
  }
  // Learned letters first; Tesseract only when they are not sure (and never longer than 25 s).
  const LEARNED_OK = 0.80;
  async function readText(frame, z, profile = 'header') {
    const tpl = readTextTemplates(frame, z, profile);
    if (tpl.text && !tpl.text.includes('?') && tpl.score >= LEARNED_OK) return { ...tpl, src: 'learned' };
    try {
      const r = await Promise.race([readTextTesseract(frame, z),
        new Promise((_, bad) => setTimeout(() => bad(new Error('Text reader (Tesseract) did not answer within 25 s.')), 25000))]);
      return { ...r, src: 'tesseract' };
    } catch (e) {
      if (tpl.text) return { ...tpl, src: 'learned' };
      throw e;
    }
  }
  async function readTextTesseract(frame, z) {
    const up = crop(frame, z, 3);
    // grayscale helps Tesseract on coloured headers
    const x = up.getContext('2d', { willReadFrequently: true }); const im = x.getImageData(0, 0, up.width, up.height); const d = im.data;
    for (let i = 0; i < d.length; i += 4) { const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000; d[i] = d[i + 1] = d[i + 2] = y; }
    x.putImageData(im, 0, 0);
    const w = await textWorker();
    const { data } = await w.recognize(up);
    return { text: (data.text || '').replace(/\s+/g, ' ').trim(), score: (data.confidence || 0) / 100 };
  }

  // ---------- parsing (strict: anything odd returns '') ----------
  function ymd(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
    const s = `${y}-${pad(m)}-${pad(d)}`;
    const t = new Date(s + 'T12:00:00Z');
    return t.getUTCMonth() + 1 === m && t.getUTCDate() === d ? s : '';
  }
  const fullYear = y => (y < 100 ? 2000 + y : y);
  // Year missing (e.g. "Nov 15"): take the year that puts the date closest to the hint.
  function nearestYear(m, d, hint) {
    const hy = hint ? +hint.slice(0, 4) : new Date().getFullYear();
    let best = '', bestGap = Infinity;
    for (const y of [hy - 1, hy, hy + 1]) {
      const s = ymd(y, m, d); if (!s) continue;
      const gap = hint ? Math.abs(Date.parse(s) - Date.parse(hint)) : 0;
      if (gap < bestGap) { best = s; bestGap = gap; }
    }
    return best;
  }
  function parseDate(text, hint) {
    const t = String(text || '').replace(/[|\\]/g, '/').replace(/[’‘`]/g, "'");
    let m;
    if ((m = t.match(/(20\d\d)[-\/.](\d{1,2})[-\/.](\d{1,2})/))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = t.match(/(\d{1,2})[.,](\d{1,2})[.,](\d{4}|\d{2})(?!\d)/))) return ymd(fullYear(+m[3]), +m[2], +m[1]); // DD.MM.YYYY (OCR may read a dot as comma)
    if ((m = t.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4}|\d{2})(?!\d)/))) return ymd(fullYear(+m[3]), +m[1], +m[2]); // US: M/D/Y
    // Day before month first ("13 Sep 2024"), else "Sep 2024" would be read as Sep 20.
    // Letters include umlauts (JÄN, MÄR); \b does not work next to them, so explicit look-arounds.
    if ((m = t.match(/(?<!\d)(\d{1,2})\.?\s*-?\s*([A-Za-zÄÖÜäöü]{3})[A-Za-zÄÖÜäöü]*\.?\s*-?\s*'?(\d{4}|\d{2})?(?!\d)/)) && mon(m[2]))
      return m[3] ? ymd(fullYear(+m[3]), mon(m[2]), +m[1]) : nearestYear(mon(m[2]), +m[1], hint);
    if ((m = t.match(/(?<![A-Za-zÄÖÜäöü])([A-Za-zÄÖÜäöü]{3})[A-Za-zÄÖÜäöü]*\.?\s*(\d{1,2})(?!\d)(?:st|nd|rd|th)?,?\s*'?(\d{4}|\d{2})?(?!\d)/)) && mon(m[1]))
      return m[3] ? ymd(fullYear(+m[3]), mon(m[1]), +m[2]) : nearestYear(mon(m[1]), +m[2], hint);
    return '';
  }
  // The date/time zone can hold more than one clock (local time and New York time).
  // The value in front of "EST" (or EDT/ET) is the one that counts: the text between the previous
  // time-zone marker (CET, MEZ, …) and "EST". Without an EST marker the first time is used.
  const OTHER_TZ = /\b(?:CET|CEST|MEZ|MESZ|UTC|GMT|BST|WET|PST|PDT|CST|CDT|MST|MDT)\b/gi;
  function beforeEST(text) {
    const t = String(text || ''); const m = t.match(/(?<![A-Za-z])(?:EST|EDT|ET)(?![A-Za-z])/i);
    if (!m) return '';
    let seg = t.slice(0, m.index), last = null, x;
    OTHER_TZ.lastIndex = 0; while ((x = OTHER_TZ.exec(seg))) last = x;
    if (last) seg = seg.slice(last.index + last[0].length);
    return seg;
  }
  function parseTime(text) {
    const est = beforeEST(text);
    if (est) {
      // last clock in the segment = the one directly in front of "EST"
      const all = est.match(/\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AaPp]\.?[Mm]\.?)?/g);
      const v = all && parseTimeRaw(all[all.length - 1]); if (v) return v;
    }
    return parseTimeRaw(text);
  }
  function parseTimeRaw(text) {
    const m = String(text || '').match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])?\.?[Mm]?\b/);
    if (!m) return '';
    let h = +m[1]; const mi = +m[2];
    if (m[3]) { const pm = /p/i.test(m[3]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    if (h > 23 || mi > 59) return '';
    return `${pad(h)}:${pad(mi)}`;
  }
  // Prices must carry a decimal point: a lost '.' would turn 16.80 into 1680.
  const cleanPrice = s => (/^\d+\.\d+$/.test(s) ? s : '');
  const cleanStrike = s => (/^\d+(\.\d+)?$/.test(s) ? String(+s) : '');

  global.ONEOCR = { PROFILES, setTraining, learnSamples, learnedCount, readTextTemplates, readOHLC, crop, cropURL, readNumber, readColumn, readText, parseDate, parseTime, beforeEST, cleanPrice, cleanStrike, textWorker };
})(window);
