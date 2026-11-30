// Trade list (Thomas, 2026-11-19): one entry per month, on the Monday after the monthly expiry
// (Tuesday when that Monday is an exchange holiday), 09:45 ET, from 2019-01 up to today (list built at server start).
// Expiries: monthlies by rule (lib/expiries.js). Strike: SPY open at entry rounded to $1, taken from the capture
// (no stored suggestion: the brief's appendix strikes belong to its old 28-day entry dates).
// lib/trades.csv (the brief's appendix) is kept only for the SPY ex-dividend dates.
const fs = require('node:fs');
const path = require('node:path');
const { monthly, suggestExpiries, addDays, mondayHoliday } = require('./expiries');

const appendix = fs.readFileSync(path.join(__dirname, 'trades.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map(l => l.split(','));
const EX_DIV = [...new Set(appendix.map(a => a[6]).filter(Boolean))].sort();

// Up to today: trades whose short expiry is still ahead stay open (entry only) until TP or expiry.
const pad = n => String(n).padStart(2, '0'), d0 = new Date();
const FIRST = [2019, 1], LAST_ENTRY = `${d0.getFullYear()}-${pad(d0.getMonth() + 1)}-${pad(d0.getDate())}`;
const TRADES = [];
for (let [y, m] = FIRST; ; ) {
  // monthly() may return a Thursday (holiday Friday); the entry is still the Monday after that week.
  const dow = new Date(monthly(y, m) + 'T12:00:00Z').getUTCDay();
  let entry = addDays(monthly(y, m), (8 - dow) % 7 || 7);
  let holiday = false;
  if (mondayHoliday(entry)) { entry = addDays(entry, 1); holiday = true; }
  if (entry > LAST_ENTRY) break;
  const ex = suggestExpiries(entry);
  TRADES.push({ entry_date: entry, holiday, strike: '', short_exp: ex.short_exp, long_exp: ex.long_exp, model_tp: '',
    ex_div: EX_DIV.find(d => d > entry) || '' });
  if (++m > 12) { m = 1; y++; }
}
TRADES.reverse();  // newest first, as before
const byDate = Object.fromEntries(TRADES.map(t => [t.entry_date, t]));

module.exports = { TRADES, byDate };
