// Database layer:
// - DATABASE_URL থাকলে PostgreSQL (Neon/Supabase free) — Render restart হলেও data থাকে।
// - না থাকলে local SQLite file (local test-এর জন্য)।
// সব query-তে ? placeholder ব্যবহার হয়; PostgreSQL-এর জন্য $1,$2... বানিয়ে দেওয়া হয়।
const fs = require('fs');
const path = require('path');

const DATABASE_URL = process.env.DATABASE_URL || '';
const usePg = !!DATABASE_URL;

let pool = null;
let sqlite = null;

if (usePg) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: /sslmode=disable/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
    max: 5,
  });
} else {
  const { DatabaseSync } = require('node:sqlite');
  const dataDir = path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  sqlite = new DatabaseSync(path.join(dataDir, 'app.db'));
  sqlite.exec('PRAGMA journal_mode=WAL;');
  sqlite.exec('PRAGMA foreign_keys=ON;');
}

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + (++i));
}
function fixRow(row) {
  if (!row) return row;
  for (const k of ['c', 'total', 'm', 'app_count', 'download_count']) {
    if (row[k] !== undefined && row[k] !== null && typeof row[k] === 'string' && /^-?\d+$/.test(row[k])) {
      row[k] = Number(row[k]);
    }
  }
  return row;
}

async function query(sql, params = []) {
  if (usePg) {
    const r = await pool.query(toPg(sql), params);
    return r.rows.map(fixRow);
  }
  const stmt = sqlite.prepare(sql);
  if (/^\s*(SELECT|WITH)/i.test(sql)) return stmt.all(...params).map(fixRow);
  const info = stmt.run(...params);
  return [{ lastInsertRowid: Number(info.lastInsertRowid) }];
}

async function get(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || undefined;
}
async function all(sql, params = []) {
  return query(sql, params);
}
async function run(sql, params = []) {
  if (usePg) {
    let s = sql;
    // INSERT হলে নতুন id ফেরত আনা (settings/files বাদে, ওদের id নেই)
    if (/^\s*INSERT\s+INTO\s+(sections|apps|admins|notices|login_attempts|bans|banners)\b/i.test(s) && !/RETURNING/i.test(s)) {
      s = s.replace(/;?\s*$/, '') + ' RETURNING id';
    }
    const r = await pool.query(toPg(s), params);
    return { lastInsertRowid: r.rows[0] ? Number(r.rows[0].id) : 0 };
  }
  const info = sqlite.prepare(sql).run(...params);
  return { lastInsertRowid: Number(info.lastInsertRowid) };
}
async function exec(sql) {
  if (usePg) { await pool.query(sql); return; }
  sqlite.exec(sql);
}

async function initSchema() {
  const idCol = usePg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const blobCol = usePg ? 'BYTEA' : 'BLOB';
  const stmts = [
    `CREATE TABLE IF NOT EXISTS sections (
      id ${idCol}, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS apps (
      id ${idCol}, section_id INTEGER, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '', icon_file TEXT NOT NULL DEFAULT '',
      image_file TEXT NOT NULL DEFAULT '', apk_file TEXT NOT NULL DEFAULT '',
      version TEXT NOT NULL DEFAULT '', size_mb TEXT NOT NULL DEFAULT '',
      download_count INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS admins (
      id ${idCol}, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, admin_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT '', expires_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS login_attempts (
      id ${idCol}, ip TEXT NOT NULL, device_id TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, last_attempt_at TEXT NOT NULL DEFAULT '',
      UNIQUE(ip, device_id))`,
    `CREATE TABLE IF NOT EXISTS bans (
      id ${idCol}, ip TEXT NOT NULL, device_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'Too many failed login attempts',
      created_at TEXT NOT NULL DEFAULT '', UNIQUE(ip, device_id))`,
    `CREATE TABLE IF NOT EXISTS notices (
      id ${idCol}, text TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')`,
    // একাধিক banner (ছবি বা video), সব database-এ স্থায়ী
    `CREATE TABLE IF NOT EXISTS banners (
      id ${idCol}, type TEXT NOT NULL DEFAULT 'image', media_url TEXT NOT NULL DEFAULT '',
      link_url TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '')`,
    // Upload করা সব file (icon, image, banner, APK) database-এ থাকে,
    // তাই Render restart হলেও মুছে যায় না।
    `CREATE TABLE IF NOT EXISTS visits (
      day TEXT NOT NULL, visitor TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, visitor))`,
    `CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY, content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      data ${blobCol} NOT NULL, created_at TEXT NOT NULL DEFAULT '')`,
  ];
  for (const s of stmts) await exec(s);
  console.log(usePg ? 'Database: PostgreSQL (DATABASE_URL)' : 'Database: local SQLite (data/app.db)');
}

module.exports = { get, all, run, exec, initSchema, usePg };
