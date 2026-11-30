// ── Template-basierte OCR für Optionchain-Captures ────────────────────────
//
// Deterministisches Pixel-Matching statt Tesseract für die Zifferer­kennung
// in Optionchain-Captures. Funktioniert nur bei stabiler Font/DPI/Zoom-
// Kombination (User hat einen einzigen Standard-Zoom). Bricht Tesseract-
// Decimal-Loss-Heuristiken nicht-mehr-nötig: '.' ist ein eigener Glyph,
// jedes Glyph wird pixelweise gegen Templates korreliert.
//
// Templates: window.OCR_TEMPLATES_V1 (aus ocr_template_data.js, generiert
// per ocr_templates/spike_extract.py + export_js_data.py). 11 Glyphen:
// 0-9 + '.'. Trimmed auf einheitliche Höhe (30 px), Breite variiert.
//
// Public API:
//   _otmReady()             → boolean: Templates geladen?
//   _otmRecognizeRows(canvas, x, y, w, h, opts?) → Array<{cells: string[]}>
//   _otmRecognizeCell(canvas, x, y, w, h) → string  (Single-Cell-Variante)
//
// Performance: 1400-px-hohes Bild = ~30 Zeilen, pro Zelle ~5 Glyphen,
// pro Glyph 11 Template-Korrelationen mit ~400 Pixel = ~700k Multiplikationen
// in V8 → unter 10 ms. Kein WASM nötig.

// ── Globale OCR-Pipeline-Konstanten ─────────────────────────────────────
// EINMALIGE Quelle der Wahrheit für SCALE, Binarisierungs-Threshold,
// Zell-Gap und Confidence-Default. Alle Pipelines (Trainings-Wizard,
// Backend-Glyph-Extraktion, train_from_samples.py, spike_extract.py,
// Live-Capture in spread_chain.js) MÜSSEN denselben SCALE-Wert verwenden,
// sonst landen Templates und Live-Glyphen in unterschiedlichen Pixel-
// rastern und die Korrelation schlägt zwangsläufig fehl.
//
// Python-Pendant: ocr_templates/ocr_constants.py — Werte bitte synchron
// halten (sind dort hartcodiert mit „DO NOT DRIFT"-Kommentar).
window.OCR_PIPELINE = {
    SCALE: 2,                       // 2× Bilinear-Upscale VOR jeder OCR/Trainings-Operation
    BINARIZE_THRESHOLD: 128,        // Pixel < (oder > bei dark) gelten als Ink
    CELL_GAP_THRESHOLD: 50,         // x-Lücke ≥ dieser Wert = neue Zell-Grenze
    TARGET_GLYPH_HEIGHT: 30,        // Padding-Höhe nach vertikalem Trimming
    WIDTH_MISMATCH_PENALTY: 0.5,    // Strafe pro relativer Breiten-Abweichung
    MIN_CONFIDENCE_DEFAULT: 0.55,   // Confidence-Schwelle für „?"-Substitution
    EXTRA_TEMPLATE_BOOST: 0.08,      // Korrigierte/gelernte Glyphen dürfen Basistemplates überstimmen
};

(function (global) {
    'use strict';

    // Konstanten aus dem globalen Pipeline-Config-Objekt — falls eine andere
    // Stelle den Wert ändern muss, ist OCR_PIPELINE der Single Source of Truth.
    const THRESHOLD = global.OCR_PIPELINE.BINARIZE_THRESHOLD;
    const CELL_GAP_THRESHOLD = global.OCR_PIPELINE.CELL_GAP_THRESHOLD;
    const WIDTH_MISMATCH_PENALTY = global.OCR_PIPELINE.WIDTH_MISMATCH_PENALTY;
    const MIN_CONFIDENCE = global.OCR_PIPELINE.MIN_CONFIDENCE_DEFAULT;
    const EXTRA_TEMPLATE_BOOST = global.OCR_PIPELINE.EXTRA_TEMPLATE_BOOST || 0;

    // ── State ──
    let _templates = null;       // { label: { width, height, pixels: Float32Array } }
    let _templateHeight = 30;    // Standard-Glyph-Höhe nach Trimming

    // Templates lazy aus window.OCR_TEMPLATES_V1 laden + in Float32Array
    // konvertieren (schneller für Dot-Product im Korrelations-Loop).
    function _loadTemplates(){
        if(_templates) return _templates;
        const src = global.OCR_TEMPLATES_V1;
        if(!src || !src.templates){
            console.error('[ocr_template_match] window.OCR_TEMPLATES_V1 nicht gefunden');
            return null;
        }
        _templateHeight = src.glyph_height || 30;
        _templates = {};
        for(const label of Object.keys(src.templates)){
            const t = src.templates[label];
            // pixels[] enthält uint8 (0-255). Float-Werte 0..1 für Dot-Product.
            const arr = new Float32Array(t.pixels.length);
            for(let i = 0; i < t.pixels.length; i++) arr[i] = t.pixels[i] / 255;
            // Norm (Vektorlänge) cachen — wird im Korrelations-Loop für jeden
            // Vergleich gebraucht.
            let normSq = 0;
            for(let i = 0; i < arr.length; i++) normSq += arr[i] * arr[i];
            _templates[label] = {
                width: t.width,
                height: t.height,
                pixels: arr,
                norm: Math.sqrt(normSq),
            };
        }
        return _templates;
    }

    function _otmReady(){
        return _loadTemplates() !== null;
    }

    // Cache invalidieren — nach einem Retraining-Lauf wird ocr_template_data.js
    // neu via <script>-Tag eingespielt; ohne Reset bleibt _templates auf dem
    // alten Float32Array stehen und der nächste OCR-Aufruf erkennt mit den
    // veralteten Glyphen.
    function _otmReset(){
        _templates = null;
    }

    // ── Image-Verarbeitung ──

    // ImageData → Uint8Array (0 = BG, 1 = Text). Spart 4× Memory + macht
    // alle Folge-Operationen single-channel.
    function _otmBrightTextBackground(src){
        let rSum = 0, gSum = 0, bSum = 0, count = 0;
        let fallbackR = 0, fallbackG = 0, fallbackB = 0, fallbackCount = 0;
        for(let i = 0; i < src.length; i += 4){
            const r = src[i], g = src[i+1], b = src[i+2];
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const y = (r * 299 + g * 587 + b * 114) / 1000;
            fallbackR += r; fallbackG += g; fallbackB += b; fallbackCount++;
            if((max - min) > 12 && y < 248){
                rSum += r; gSum += g; bSum += b; count++;
            }
        }
        if(count < Math.max(8, fallbackCount * 0.02)){
            rSum = fallbackR; gSum = fallbackG; bSum = fallbackB; count = fallbackCount || 1;
        }
        return {
            r: rSum / count,
            g: gSum / count,
            b: bSum / count,
            y: ((rSum / count) * 299 + (gSum / count) * 587 + (bSum / count) * 114) / 1000,
        };
    }

    function _otmBinarizeFromImageData(imgData, opts){
        opts = opts || {};
        const invert = !!opts.invert;   // true für Dark-Theme (heller Text auf dunklem BG)
        const threshold = opts.threshold != null ? opts.threshold : THRESHOLD;
        const W = imgData.width, H = imgData.height;
        const src = imgData.data;       // RGBA
        const bw = new Uint8Array(W * H);
        if(opts.mode === 'blueText'){
            const minBlue = opts.blueMin != null ? opts.blueMin : 85;
            const minChroma = opts.blueMinChroma != null ? opts.blueMinChroma : 18;
            const minLead = opts.blueMinLead != null ? opts.blueMinLead : 8;
            const minY = opts.blueMinY != null ? opts.blueMinY : 35;
            for(let i = 0, j = 0; i < src.length; i += 4, j++){
                const r = src[i], g = src[i+1], b = src[i+2];
                const max = Math.max(r, g, b);
                const min = Math.min(r, g, b);
                const y = (r * 299 + g * 587 + b * 114) / 1000;
                const blueLead = b - Math.max(r, g);
                const cyanBlue = b >= g - 8 && g >= r + 8 && b >= r + 22;
                bw[j] = (
                    b >= minBlue
                    && y >= minY
                    && (max - min) >= minChroma
                    && (blueLead >= minLead || cyanBlue)
                ) ? 1 : 0;
            }
            return { bw, width: W, height: H };
        }
        if(opts.mode === 'colorText'){
            // SPY Calendar: prices drawn in red or green (ONE's Close) count as ink next to the normal text,
            // on light (invert=false) or dark (invert=true) backgrounds.
            // Coloured pixels get an ink strength of chroma / peak chroma in the crop, so a red or green glyph
            // is cut at half strength like black text at the normal threshold (same stroke width as learned).
            const minChroma = opts.colorMinChroma != null ? opts.colorMinChroma : 60;
            let peak = 0;
            for(let i = 0; i < src.length; i += 4){
                const r = src[i], g = src[i+1], b = src[i+2];
                const max = Math.max(r, g, b), c = max - Math.min(r, g, b);
                if(c > peak && (r === max || g === max)) peak = c;
            }
            const useColor = peak >= minChroma;
            for(let i = 0, j = 0; i < src.length; i += 4, j++){
                const r = src[i], g = src[i+1], b = src[i+2];
                const max = Math.max(r, g, b), c = max - Math.min(r, g, b);
                const y = (r * 299 + g * 587 + b * 114) / 1000;
                const colored = useColor && (r === max || g === max) && c / peak >= 0.5;
                bw[j] = (colored || (invert ? y > threshold : y < threshold)) ? 1 : 0;
            }
            return { bw, width: W, height: H };
        }
        if(opts.mode === 'brightText'){
            const bg = _otmBrightTextBackground(src);
            const minDelta = opts.brightMinDelta != null ? opts.brightMinDelta : 18;
            const colorDelta = opts.brightColorDelta != null ? opts.brightColorDelta : 34;
            const minY = opts.brightMinY != null ? opts.brightMinY : 150;
            const minChannel = opts.brightMinChannel != null ? opts.brightMinChannel : 155;
            const maxChroma = opts.brightMaxChroma != null ? opts.brightMaxChroma : 105;
            for(let i = 0, j = 0; i < src.length; i += 4, j++){
                const r = src[i], g = src[i+1], b = src[i+2];
                const max = Math.max(r, g, b);
                const min = Math.min(r, g, b);
                const y = (r * 299 + g * 587 + b * 114) / 1000;
                const dr = r - bg.r, dg = g - bg.g, db = b - bg.b;
                const dist = Math.sqrt(dr * dr + dg * dg + db * db);
                bw[j] = (
                    y >= minY
                    && min >= minChannel
                    && (max - min) <= maxChroma
                    && (y >= bg.y + minDelta || dist >= colorDelta)
                ) ? 1 : 0;
            }
            return { bw, width: W, height: H };
        }
        for(let i = 0, j = 0; i < src.length; i += 4, j++){
            // Luminanz nach ITU-R BT.601: Y = 0.299R + 0.587G + 0.114B
            const y = (src[i] * 299 + src[i+1] * 587 + src[i+2] * 114) / 1000 | 0;
            const isDark = invert ? (y > threshold) : (y < threshold);
            bw[j] = isDark ? 1 : 0;
        }
        return { bw, width: W, height: H };
    }

    // Horizontale Projektion → Zeilen-Bounds finden. Zeile = aufeinander-
    // folgende y-Indizes mit ≥1 ink-Pixel.
    function _otmFindRows(bin){
        const { bw, width: W, height: H } = bin;
        const bounds = [];
        let inRow = false, start = 0;
        for(let y = 0; y < H; y++){
            const rowOffset = y * W;
            let hasInk = false;
            for(let x = 0; x < W; x++){
                if(bw[rowOffset + x]){ hasInk = true; break; }
            }
            if(hasInk && !inRow){ start = y; inRow = true; }
            else if(!hasInk && inRow){ bounds.push({ y0: start, y1: y }); inRow = false; }
        }
        if(inRow) bounds.push({ y0: start, y1: H });
        return bounds;
    }

    // Vertikale Projektion in einem y-Streifen → Glyph-Bounds.
    function _otmFindGlyphsInStrip(bin, y0, y1, xMin, xMax){
        const { bw, width: W } = bin;
        const xStart = xMin != null ? xMin : 0;
        const xEnd   = xMax != null ? xMax : W;
        const bounds = [];
        let inCol = false, start = 0;
        for(let x = xStart; x < xEnd; x++){
            let hasInk = false;
            for(let y = y0; y < y1; y++){
                if(bw[y * W + x]){ hasInk = true; break; }
            }
            if(hasInk && !inCol){ start = x; inCol = true; }
            else if(!hasInk && inCol){ bounds.push({ x0: start, x1: x }); inCol = false; }
        }
        if(inCol) bounds.push({ x0: start, x1: xEnd });
        return _otmSplitWideGlyphs(bin, bounds, y0, y1);
    }

    function _otmSplitWideGlyphs(bin, bounds, y0, y1){
        if(bounds.length < 2) return bounds;
        const widths = bounds.map(g => g.x1 - g.x0).slice().sort((a, b) => a - b);
        const median = widths[Math.floor(widths.length / 2)] || 0;
        if(median <= 0) return bounds;
        const out = [];
        for(const g of bounds){
            const w = g.x1 - g.x0;
            if(w > median * 1.7){
                _otmSplitOneGlyph(bin, g, y0, y1, out);
            } else {
                out.push(g);
            }
        }
        return out;
    }

    function _otmSplitOneGlyph(bin, g, y0, y1, out){
        const { bw, width: W } = bin;
        const w = g.x1 - g.x0;
        const mid = Math.floor((g.x0 + g.x1) / 2);
        const span = Math.max(2, Math.floor(w * 0.25));
        let bestX = mid, bestInk = Infinity;
        for(let x = mid - span; x <= mid + span; x++){
            if(x <= g.x0 || x >= g.x1) continue;
            let ink = 0;
            for(let y = y0; y < y1; y++){
                if(bw[y * W + x]) ink++;
            }
            if(ink < bestInk){ bestInk = ink; bestX = x; }
        }
        out.push({ x0: g.x0, x1: bestX });
        out.push({ x0: bestX, x1: g.x1 });
    }

    function _otmSplitToTargetCount(bin, bounds, y0, y1, targetCount){
        if(!bounds || bounds.length >= targetCount) return bounds;
        let current = bounds.slice();
        let safety = 8;
        while(current.length < targetCount && safety-- > 0){
            let widestIdx = 0;
            for(let i = 1; i < current.length; i++){
                if((current[i].x1 - current[i].x0) > (current[widestIdx].x1 - current[widestIdx].x0)){
                    widestIdx = i;
                }
            }
            const g = current[widestIdx];
            if((g.x1 - g.x0) < 6) break;
            const split = [];
            _otmSplitOneGlyph(bin, g, y0, y1, split);
            current.splice(widestIdx, 1, ...split);
        }
        return current;
    }

    // Glyphen anhand großer x-Lücken in Zellen aufteilen.
    function _otmGroupCells(glyphs, gapThreshold){
        const thr = gapThreshold != null ? gapThreshold : CELL_GAP_THRESHOLD;
        const cells = [];
        let current = [];
        let lastEnd = null;
        for(const g of glyphs){
            if(lastEnd != null && (g.x0 - lastEnd) > thr){
                cells.push(current);
                current = [];
            }
            current.push(g);
            lastEnd = g.x1;
        }
        if(current.length) cells.push(current);
        return cells;
    }

    // ── Template-Matching ──

    // Glyph-Region aus dem binarisierten Bild ausschneiden, vertikal trimmen
    // (Bounding der ink-Pixel) und auf die Standard-Höhe paddingen.
    // Liefert Float32Array (zeilenweise) + width.
    function _otmExtractAndNormalize(bin, y0, y1, x0, x1){
        const { bw, width: W } = bin;
        const h = y1 - y0;
        const w = x1 - x0;
        // 1. Vertikales Trimming
        let topInk = -1, botInk = -1;
        for(let yy = 0; yy < h; yy++){
            const rowOffset = (y0 + yy) * W + x0;
            let any = false;
            for(let xx = 0; xx < w; xx++){
                if(bw[rowOffset + xx]){ any = true; break; }
            }
            if(any){
                if(topInk < 0) topInk = yy;
                botInk = yy;
            }
        }
        if(topInk < 0){
            // leer → leerer Float32Array
            return { pixels: new Float32Array(0), width: 0, height: 0 };
        }
        const trimmedH = botInk - topInk + 1;
        // 2. Auf _templateHeight paddingen (zentriert)
        const targetH = _templateHeight;
        const padTop = Math.max(0, (targetH - trimmedH) >> 1);
        const outH = Math.max(targetH, trimmedH);
        const outW = w;
        const out = new Float32Array(outH * outW);
        for(let yy = 0; yy < trimmedH; yy++){
            const srcOffset = (y0 + topInk + yy) * W + x0;
            const dstOffset = (padTop + yy) * outW;
            for(let xx = 0; xx < outW; xx++){
                out[dstOffset + xx] = bw[srcOffset + xx] ? 1.0 : 0.0;
            }
        }
        return { pixels: out, width: outW, height: outH };
    }

    // Normalisierte Cross-Correlation zwischen Glyph + Template (auf gemein-
    // same Breite getrimmt). Liefert Score ∈ [0, 1].
    function _otmCorrelate(glyph, template){
        const w = Math.min(glyph.width, template.width);
        const h = Math.min(glyph.height, template.height);
        if(w === 0 || h === 0) return 0;
        let dot = 0;
        let gNormSq = 0;
        // Beide auf w × h zuschneiden und dot/norm berechnen
        for(let y = 0; y < h; y++){
            const gRow = y * glyph.width;
            const tRow = y * template.width;
            for(let x = 0; x < w; x++){
                const gv = glyph.pixels[gRow + x];
                const tv = template.pixels[tRow + x];
                dot += gv * tv;
                gNormSq += gv * gv;
            }
        }
        const gNorm = Math.sqrt(gNormSq);
        if(gNorm === 0 || template.norm === 0) return 0;
        // Da wir das Template ggf. nicht voll nehmen, ist die gecachte
        // template.norm leicht überzogen. Für relatives Ranking reicht das.
        let score = dot / (gNorm * template.norm);
        // Breiten-Strafe: '.' (5 px) darf nicht gegen eine '0' (19 px) als
        // gleichwertig gelten. Asymmetrische Breite → Score runter.
        const wDiff = Math.abs(glyph.width - template.width);
        const wMax  = Math.max(glyph.width, template.width);
        score *= (1 - WIDTH_MISMATCH_PENALTY * wDiff / wMax);
        return score;
    }

    // Best-matching label für einen einzelnen Glyph.
    // `extraTemplates`: optionaler Mehrfach-Template-Pool pro Label:
    //   { '0': [{pixels, width, height, norm}, ...], '.': [...], ... }
    // Beim Wizard-Retraining werden hier die in-Session bestätigten Glyphen
    // reingereicht — jeder einzelne Sample (kein Mittelwert) konkurriert mit
    // den Disk-Templates. So profitiert die nächste Zelle sofort von der
    // gerade bestätigten Zelle, ohne einen Backend-Roundtrip.
    function _otmAllowedLabels(labels){
        if(!labels) return null;
        if(labels instanceof Set) return labels;
        if(Array.isArray(labels)) return new Set(labels.map(String));
        return null;
    }

    function _otmClassifyGlyph(bin, y0, y1, x0, x1, extraTemplates, allowedLabels){
        const templates = _loadTemplates();
        const allowed = _otmAllowedLabels(allowedLabels);
        const glyph = _otmExtractAndNormalize(bin, y0, y1, x0, x1);
        if(glyph.width === 0) return { label: '?', score: 0 };
        let bestLabel = '?';
        let bestScore = -1;
        if(templates){
            for(const label of Object.keys(templates)){
                if(allowed && !allowed.has(label)) continue;
                const score = _otmCorrelate(glyph, templates[label]);
                if(score > bestScore){
                    bestScore = score;
                    bestLabel = label;
                }
            }
        }
        if(extraTemplates){
            for(const label of Object.keys(extraTemplates)){
                if(allowed && !allowed.has(label)) continue;
                const list = extraTemplates[label] || [];
                for(let i = 0; i < list.length; i++){
                    const score = Math.min(1, _otmCorrelate(glyph, list[i]) + EXTRA_TEMPLATE_BOOST);
                    if(score > bestScore){
                        bestScore = score;
                        bestLabel = label;
                    }
                }
            }
        }
        if(bestScore < 0) return { label: '?', score: 0 };
        return { label: bestLabel, score: bestScore };
    }

    // Eine Zelle (= 1+ Glyphen, links→rechts) zu einem String konkatenieren.
    // `minConfidence` ist konfigurierbar: nach einem Retraining mit gemittelten
    // Templates liegen die Scores oft im 0.45-0.55-Bereich (Mittelwert glättet
    // individuelle Anti-Alias-Pattern). Der Default 0.55 ist auf die ursprüng-
    // lichen Templates getunt — Live-Caller mit frisch trainiertem Pool dürfen
    // einen niedrigeren Wert übergeben.
    function _otmRecognizeCellInternal(bin, y0, y1, cellGlyphs, minConfidence, extraTemplates, allowedLabels){
        const thresh = (minConfidence != null) ? minConfidence : MIN_CONFIDENCE;
        let out = '';
        let minScore = 1.0;
        for(const g of cellGlyphs){
            const r = _otmClassifyGlyph(bin, y0, y1, g.x0, g.x1, extraTemplates, allowedLabels);
            if(r.score < thresh){
                out += '?';
            } else {
                out += r.label;
            }
            if(r.score < minScore) minScore = r.score;
        }
        return { text: out, score: minScore };
    }

    // ── Public API ──

    // Verarbeitet eine Canvas-Region und liefert Tabellenstruktur:
    // [{y0, y1, cells: [{x0, x1, text, score}, ...]}, ...].
    //
    // canvas: HTMLCanvasElement | OffscreenCanvas
    // x, y, w, h: Sub-Region im Canvas (optional, default ganzer Canvas)
    // opts: { invert: bool (Dark-Theme), threshold: int, gapThreshold: int,
    //         minConfidence: float (Default 0.55), allowedLabels: string[] }
    function _otmRecognizeRows(canvas, x, y, w, h, opts){
        opts = opts || {};
        const ctx = canvas.getContext('2d');
        const cx = x || 0, cy = y || 0;
        const cw = w || canvas.width  - cx;
        const ch = h || canvas.height - cy;
        const imgData = ctx.getImageData(cx, cy, cw, ch);
        const bin = _otmBinarizeFromImageData(imgData, opts);
        const rows = _otmFindRows(bin);
        const out = [];
        for(const row of rows){
            const glyphs = _otmFindGlyphsInStrip(bin, row.y0, row.y1);
            const cells = _otmGroupCells(glyphs, opts.gapThreshold);
            const cellResults = cells.map(cellGlyphs => {
                const r = _otmRecognizeCellInternal(bin, row.y0, row.y1, cellGlyphs, opts.minConfidence, opts.extraTemplates, opts.allowedLabels);
                return {
                    x0: cellGlyphs[0].x0,
                    x1: cellGlyphs[cellGlyphs.length-1].x1,
                    text: r.text,
                    score: r.score,
                };
            });
            out.push({ y0: row.y0, y1: row.y1, cells: cellResults });
        }
        return out;
    }

    // Single-Cell-API (für integration): erkennt EINE Zelle.
    function _otmRecognizeCell(canvas, x, y, w, h, opts){
        opts = opts || {};
        const ctx = canvas.getContext('2d');
        const imgData = ctx.getImageData(x, y, w, h);
        const bin = _otmBinarizeFromImageData(imgData, opts);
        const rows = _otmFindRows(bin);
        if(!rows.length) return '';
        const row = rows[0];
        const glyphs = _otmFindGlyphsInStrip(bin, row.y0, row.y1);
        if(!glyphs.length) return '';
        const r = _otmRecognizeCellInternal(bin, row.y0, row.y1, glyphs, opts.minConfidence, opts.extraTemplates, opts.allowedLabels);
        return r.text;
    }

    // Diagnose-Helper: gibt rohe Erkennungs-Daten zurück (Score pro Glyph).
    // Praktisch für die Validierung im Browser-Konsolen-Test UND für den
    // Wizard-Retraining-Flow, der nach jeder bestätigten Zelle die Vorschläge
    // der verbleibenden Zellen mit dem erweiterten Template-Pool neu rechnet.
    //
    // opts.extraTemplates: optionaler { label: [{pixels, width, height, norm}, ...] }
    //   Pool. Wird zusätzlich zu den Disk-Templates für die Klassifikation
    //   verwendet — best match aus (disk ∪ extra) gewinnt.
    function _otmDiagnose(canvas, x, y, w, h, opts){
        opts = opts || {};
        const ctx = canvas.getContext('2d');
        const cx = x || 0, cy = y || 0;
        const cw = w || canvas.width  - cx;
        const ch = h || canvas.height - cy;
        const imgData = ctx.getImageData(cx, cy, cw, ch);
        const bin = _otmBinarizeFromImageData(imgData, opts);
        const rows = _otmFindRows(bin);
        const out = [];
        for(const row of rows){
            const glyphs = _otmFindGlyphsInStrip(bin, row.y0, row.y1);
            const cells = _otmGroupCells(glyphs, opts.gapThreshold);
            const cellResults = cells.map(cellGlyphs => {
                const glyphScores = cellGlyphs.map(g => {
                    const r = _otmClassifyGlyph(bin, row.y0, row.y1, g.x0, g.x1, opts.extraTemplates, opts.allowedLabels);
                    return { x0: g.x0, x1: g.x1, label: r.label, score: r.score };
                });
                return {
                    text: glyphScores.map(g => g.label).join(''),
                    glyphs: glyphScores,
                };
            });
            out.push({ y0: row.y0, y1: row.y1, cells: cellResults });
        }
        return out;
    }

    // Hilfs-API für den Wizard: aus einer Bin-Region einen normalisierten
    // Glyph-Sample bauen, der direkt als Template in `extraTemplates` benutzt
    // werden kann (mit gecachter Norm für die Cross-Correlation).
    function _otmBuildSampleFromBin(bin, y0, y1, x0, x1){
        const g = _otmExtractAndNormalize(bin, y0, y1, x0, x1);
        if(g.width === 0) return null;
        let normSq = 0;
        for(let i = 0; i < g.pixels.length; i++) normSq += g.pixels[i] * g.pixels[i];
        return {
            pixels: g.pixels,
            width: g.width,
            height: g.height,
            norm: Math.sqrt(normSq),
        };
    }

    // Globale Registrierung (analog zum Pattern von spread_chain.js).
    global._otmReady = _otmReady;
    global._otmReset = _otmReset;
    global._otmBuildSampleFromBin = _otmBuildSampleFromBin;
    global._otmBinarizeFromImageData = _otmBinarizeFromImageData;
    global._otmFindRows = _otmFindRows;
    global._otmFindGlyphsInStrip = _otmFindGlyphsInStrip;
    global._otmSplitToTargetCount = _otmSplitToTargetCount;
    global._otmGroupCells = _otmGroupCells;
    global._otmRecognizeRows = _otmRecognizeRows;
    global._otmRecognizeCell = _otmRecognizeCell;
    global._otmDiagnose = _otmDiagnose;
    global._otmClassifyGlyph = _otmClassifyGlyph;

})(typeof window !== 'undefined' ? window : globalThis);
