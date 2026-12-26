import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.BL_DATA_DIR
  ? path.resolve(process.env.BL_DATA_DIR)
  : path.join(__dirname, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const AUDIO_DIR = path.join(UPLOAD_DIR, 'audio');
export const IMAGE_DIR = path.join(UPLOAD_DIR, 'images');
export const SOUNDFONT_DIR = path.join(UPLOAD_DIR, 'soundfonts');
export const DB_FILE_NAME = 'bandlab.sqlite';
export const DB_PATH = path.join(DATA_DIR, DB_FILE_NAME);
export const SCHEMA_VERSION = 1;
fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(IMAGE_DIR, { recursive: true });
fs.mkdirSync(SOUNDFONT_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 4000;
`);

// Versioned schema is loaded from schema.sql on every boot. All statements are
// idempotent, so existing data directories upgrade in place without losing rows.
const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schemaSql);
db.prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)')
  .run(SCHEMA_VERSION, 'baseline', new Date().toISOString());

export function dbStats() {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((r) => r.name);
  const counts = {};
  for (const name of tables) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS n FROM "${name.replaceAll('"', '""')}"`).get().n;
  }
  let sizeBytes = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try { sizeBytes += fs.statSync(DB_PATH + suffix).size; } catch { /* not created yet */ }
  }
  const schemaVersion = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v;
  return { path: DB_PATH, engine: 'sqlite', schemaVersion, tables, counts, sizeBytes };
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

export const nowIso = () => new Date().toISOString();
