#!/usr/bin/env node
/**
 * BandCraft database helper.
 *
 * Usage:
 *   node scripts/db.mjs info  [--data-dir <dir>] [--json]
 *   node scripts/db.mjs check [--data-dir <dir>] [--json]
 *   node scripts/db.mjs backup [destination.sqlite] [--data-dir <dir>] [--json]
 *
 * Honours BL_DATA_DIR (same as the server) and defaults to server/data.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_NAME = 'bandlab.sqlite';
const USAGE = `Usage: node scripts/db.mjs <info|check|backup> [destination.sqlite] [--data-dir <dir>] [--json]`;

function parseArgs(argv) {
  const positional = [];
  let dataDir = '';
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--data-dir') dataDir = argv[++i] || '';
    else if (arg.startsWith('--data-dir=')) dataDir = arg.slice('--data-dir='.length);
    else positional.push(arg);
  }
  return { positional, dataDir, json };
}

function dbSize(dbPath) {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try { total += fs.statSync(dbPath + suffix).size; } catch { /* not created */ }
  }
  return total;
}

function listTables(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((r) => r.name);
}

function collectInfo(db, dbPath) {
  const tables = listTables(db).map((name) => ({
    name,
    rows: db.prepare(`SELECT COUNT(*) AS n FROM "${name.replaceAll('"', '""')}"`).get().n,
  }));
  const hasMigrations = tables.some((t) => t.name === 'schema_migrations');
  const schemaVersion = hasMigrations
    ? db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v
    : 0;
  return {
    path: dbPath,
    engine: 'sqlite',
    schemaVersion,
    sizeBytes: dbSize(dbPath),
    tables,
  };
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function main() {
  const { positional, dataDir: dataDirArg, json } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] || 'info';
  const target = positional[1] || '';
  if (!['info', 'check', 'backup'].includes(cmd)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const dataDir = path.resolve(dataDirArg || process.env.BL_DATA_DIR || path.join(ROOT, 'server', 'data'));
  const dbPath = path.join(dataDir, DB_NAME);
  if (!fs.existsSync(dbPath)) {
    const message = `Database not found at ${dbPath}. Start the server once to create it.`;
    if (json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    else console.error(message);
    process.exitCode = 1;
    return;
  }

  if (cmd === 'info') {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const info = collectInfo(db, dbPath);
      if (json) { console.log(JSON.stringify(info, null, 2)); return; }
      const kb = (info.sizeBytes / 1024).toFixed(1);
      console.log(`Database: ${info.path}`);
      console.log(`Engine: SQLite (node:sqlite)`);
      console.log(`Schema version: ${info.schemaVersion}`);
      console.log(`Size: ${kb} KB (including WAL)`);
      console.log(`Tables (${info.tables.length}):`);
      const width = Math.max(...info.tables.map((t) => t.name.length), 4);
      for (const t of info.tables) console.log(`  ${t.name.padEnd(width)}  ${t.rows} row${t.rows === 1 ? '' : 's'}`);
    } finally { db.close(); }
    return;
  }

  if (cmd === 'check') {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check);
      const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
      const ok = integrity.length === 1 && integrity[0] === 'ok' && foreignKeys.length === 0;
      if (json) {
        console.log(JSON.stringify({ ok, path: dbPath, integrity, foreignKeyViolations: foreignKeys }, null, 2));
      } else if (ok) {
        console.log(`OK: ${dbPath} passed integrity and foreign-key checks (${listTables(db).length} tables).`);
      } else {
        console.error(`FAILED: integrity=${JSON.stringify(integrity)} foreignKeyViolations=${foreignKeys.length}`);
      }
      if (!ok) process.exitCode = 1;
    } finally { db.close(); }
    return;
  }

  // backup: VACUUM INTO produces a consistent snapshot even while the server is running.
  const dest = path.resolve(target || path.join(dataDir, 'backups', `bandcraft-${stamp()}.sqlite`));
  if (fs.existsSync(dest)) throw new Error(`Backup target already exists: ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const db = new DatabaseSync(dbPath);
  let tables = [];
  try {
    db.exec('PRAGMA busy_timeout = 4000;');
    tables = listTables(db);
    db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
  } finally { db.close(); }
  const copy = new DatabaseSync(dest, { readOnly: true });
  let integrity = [];
  try { integrity = copy.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check); } finally { copy.close(); }
  const ok = integrity.length === 1 && integrity[0] === 'ok';
  const size = fs.statSync(dest).size;
  if (json) {
    console.log(JSON.stringify({ ok, source: dbPath, destination: dest, sizeBytes: size, tables: tables.length }, null, 2));
  } else {
    console.log(`${ok ? 'Backup written' : 'Backup written (verification failed)'}: ${dest}`);
    console.log(`${(size / 1024).toFixed(1)} KB · ${tables.length} tables · integrity ${ok ? 'ok' : 'FAILED'}`);
  }
  if (!ok) process.exitCode = 1;
}

try {
  main();
} catch (err) {
  console.error(`Database command failed: ${err?.message || err}`);
  process.exitCode = 1;
}
