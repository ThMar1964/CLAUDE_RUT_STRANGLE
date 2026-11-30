// Master CSV for the tracker import. Header must match the tracker exactly (case-sensitive).
// One full merged row per trade; a backup of the old file is written before every write.
const fs = require('node:fs');
const path = require('node:path');
const { CSV_FILE, BACKUPS } = require('./paths');

const COLS = ['entry_date', 'strike', 'short_exp', 'long_exp', 'spy_entry', 'entry_short_bid', 'entry_short_ask', 'entry_long_bid', 'entry_long_ask',
  'exit_date', 'exit_reason', 'exit_short_bid', 'exit_short_ask', 'exit_long_bid', 'exit_long_ask', 'spy_exit', 'note'];

const cell = v => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function toCsv(rows) {
  const out = [COLS.join(',')];
  for (const r of rows) {
    const note = [r.entry_note, r.exit_note].filter(Boolean).join('; ');
    out.push(COLS.map(c => cell(c === 'note' ? note : r[c])).join(','));
  }
  return out.join('\n') + '\n';
}

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${String(d.getMilliseconds()).padStart(3, '0')}`;
}

// Writes the master CSV. Returns the backup file name (or null when there was no file yet).
function writeMaster(rows) {
  let backup = null;
  if (fs.existsSync(CSV_FILE)) {
    backup = `rut_strangle_master_${stamp()}.csv`;
    fs.copyFileSync(CSV_FILE, path.join(BACKUPS, backup));
  }
  const tmp = CSV_FILE + '.tmp';
  fs.writeFileSync(tmp, toCsv(rows), 'utf8');
  fs.renameSync(tmp, CSV_FILE);
  return backup;
}

module.exports = { COLS, toCsv, writeMaster, stamp };
