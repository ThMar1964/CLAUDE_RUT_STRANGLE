// SQLite database (Node's built-in node:sqlite, no extra package).
// Prices are stored as TEXT exactly as confirmed on screen, so the CSV never shows float noise.
const { DatabaseSync } = require('node:sqlite');
const { DB_FILE } = require('./paths');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS trade_rows (
  entry_date TEXT PRIMARY KEY,
  strike TEXT, short_exp TEXT, long_exp TEXT, spy_entry TEXT,
  entry_short_bid TEXT, entry_short_ask TEXT, entry_long_bid TEXT, entry_long_ask TEXT,
  entry_note TEXT, entry_capture INTEGER,
  exit_date TEXT, exit_reason TEXT,
  exit_short_bid TEXT, exit_short_ask TEXT, exit_long_bid TEXT, exit_long_ask TEXT, spy_exit TEXT,
  exit_note TEXT, exit_capture INTEGER,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS tp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_date TEXT NOT NULL,
  one_date TEXT, slot TEXT,
  value REAL, target REAL, basis TEXT,
  hit INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  capture_id INTEGER,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tp_log_trade ON tp_log(entry_date, one_date);
CREATE TABLE IF NOT EXISTS captures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_date TEXT NOT NULL,
  kind TEXT NOT NULL,           -- entry | exit | calibration
  one_date TEXT,
  png TEXT,                     -- file name in the captures folder (audit trail)
  read_json TEXT,               -- what OCR read, with confidence
  created_at TEXT
);
-- Price store (Thomas 2026-11-19): every bid/ask read in a capture, all visible strikes, both expiry columns.
-- Later trades that need the same day / expiry / strike take the prices from here instead of a new screenshot.
CREATE TABLE IF NOT EXISTS quotes (
  one_date TEXT NOT NULL, slot TEXT NOT NULL, expiry TEXT NOT NULL, strike TEXT NOT NULL,
  bid TEXT, ask TEXT,
  entry_date TEXT,              -- the trade whose capture read it
  created_at TEXT,
  PRIMARY KEY (one_date, slot, expiry, strike)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

function open() {
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // Daily check (Capture day): the four prices at the trade's strike per day. Added to older databases.
  const have = new Set(db.prepare('PRAGMA table_info(tp_log)').all().map(c => c.name));
  for (const c of ['sb', 'sa', 'lb', 'la', 'spy']) if (!have.has(c)) db.exec(`ALTER TABLE tp_log ADD COLUMN ${c} TEXT`);
  // Extra snapshot (Thomas 2026-11-20): more rows per day, ONE time 09:50-15:45; the 09:45 row stays.
  if (!have.has('extra')) db.exec('ALTER TABLE tp_log ADD COLUMN extra INTEGER NOT NULL DEFAULT 0');
  return db;
}

function getSetting(db, key) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!r) return null;
  try { return JSON.parse(r.value); } catch { return null; }
}
function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

module.exports = { open, getSetting, setSetting };
