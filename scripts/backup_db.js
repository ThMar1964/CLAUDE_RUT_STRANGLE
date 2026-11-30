// Safe copy of the database into OneDrive on every start (Thomas 2026-11-22); keeps the newest 5.
// VACUUM INTO writes a finished snapshot (WAL included), so the live file is never synced half-written.
// Target: RUT_STRANGLE_BACKUP, else %OneDrive%\Backups\CLAUDE_RUT_STRANGLE.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { DB_FILE } = require('../lib/paths');

const KEEP = 5;
const root = process.env.OneDriveCommercial || process.env.OneDrive;
const DIR = process.env.RUT_STRANGLE_BACKUP || (root && path.join(root, 'Backups', 'CLAUDE_RUT_STRANGLE'));

try {
  if (!DIR) throw new Error('OneDrive folder not found');
  if (!fs.existsSync(DB_FILE)) { console.log('No database yet - nothing to back up.'); process.exit(0); }
  fs.mkdirSync(DIR, { recursive: true });
  const p2 = n => String(n).padStart(2, '0'), d = new Date();
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const out = path.join(DIR, `rut_strangle_${stamp}.sqlite`), tmp = out + '.part';
  const db = new DatabaseSync(DB_FILE);
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  db.close();
  fs.renameSync(tmp, out);  // OneDrive only sees the finished file
  const old = fs.readdirSync(DIR).filter(f => /^rut_strangle_.*\.sqlite$/.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) fs.unlinkSync(path.join(DIR, f));
  console.log(`Database backup: ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB, newest ${KEEP} kept)`);
} catch (e) {
  console.log(`[WARNING] Database backup failed: ${e.message}`);
}
