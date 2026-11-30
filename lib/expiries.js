// Monthly SPY expiries (3rd Friday; Thursday when that Friday is an exchange holiday).
// Rule (Thomas, 2026-11-19): entry on the Monday after a monthly expiry; short = 2nd monthly after entry, long = 3rd (2/3 months out).
// The brief's appendix used entry + 63 / + 91 days, which mostly lands on weeklies; those are kept only for reference.
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
function addDays(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const dte = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

function easter(y) { // Gregorian computus
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return iso(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}
const dowOf = s => new Date(s + 'T12:00:00Z').getUTCDay();
// Juneteenth (since 2022), observed Friday when on Saturday, Monday when on Sunday.
function juneteenth(y) { const s = iso(y, 6, 19), d = dowOf(s); return d === 6 ? iso(y, 6, 18) : d === 0 ? iso(y, 6, 20) : s; }
// Exchange holidays that can fall on a 3rd Friday (day 15-21): Good Friday, Juneteenth.
function monthly(y, m) {
  const firstDow = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay();
  let s = iso(y, m, ((5 - firstDow + 7) % 7) + 1 + 14);
  if (s === addDays(easter(y), -2) || (y >= 2022 && s === juneteenth(y))) s = addDays(s, -1);
  return s;
}
// Exchange holidays that can fall on the Monday after a monthly (day 18-24): MLK Day, Presidents Day (3rd Monday), Juneteenth.
function mondayHoliday(s) {
  const [y, m, d] = s.split('-').map(Number);
  if (dowOf(s) !== 1) return false;
  if ((m === 1 || m === 2) && d >= 15 && d <= 21) return true;
  return y >= 2022 && s === juneteenth(y);
}
function monthliesAfter(date, count = 8) {
  let [y, m] = date.split('-').map(Number); const out = [];
  while (out.length < count) { const s = monthly(y, m); if (s > date) out.push(s); if (++m > 12) { m = 1; y++; } }
  return out;
}
function suggestExpiries(entry) {
  const ms = monthliesAfter(entry);  // entry = Monday after a monthly expiry
  return { short_exp: ms[1], long_exp: ms[2] };  // 2 and 3 monthlies out (51-60 / 80-95 DTE)
}
const isMonthly = s => { const [y, m] = s.split('-').map(Number); return monthly(y, m) === s; };

module.exports = { addDays, mondayHoliday, monthly, monthliesAfter, suggestExpiries, isMonthly, dte };
