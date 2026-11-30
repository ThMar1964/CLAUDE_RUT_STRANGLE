// Where RUT Strangle keeps its data: outside Google Drive and outside git (personal use only).
const path = require('node:path');
const fs = require('node:fs');

const DATA = process.env.RUT_STRANGLE_DATA
  || path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'CLAUDE_RUT_STRANGLE');
const CAPTURES = path.join(DATA, 'captures');
const EXPORTS = path.join(DATA, 'exports');
const BACKUPS = path.join(EXPORTS, 'backups');
for (const d of [DATA, CAPTURES, EXPORTS, BACKUPS]) fs.mkdirSync(d, { recursive: true });

module.exports = {
  DATA,
  DB_FILE: path.join(DATA, 'rut_strangle.sqlite'),
  CAPTURES,
  EXPORTS,
  BACKUPS,
  CSV_FILE: path.join(EXPORTS, 'rut_strangle_master.csv'),
};
