'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  pwd_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  plan TEXT NOT NULL DEFAULT 'free',
  max_hosts INTEGER NOT NULL DEFAULT 5,
  max_devices INTEGER NOT NULL DEFAULT 2,
  disabled INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  nickname TEXT,
  email TEXT,
  avatar TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  days INTEGER NOT NULL DEFAULT 30,
  max_hosts INTEGER NOT NULL DEFAULT 5,
  max_devices INTEGER NOT NULL DEFAULT 2,
  price_cents INTEGER NOT NULL DEFAULT 0,
  features TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS redeem_codes (
  code TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 30,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used INTEGER NOT NULL DEFAULT 0,
  batch TEXT DEFAULT '',
  note TEXT DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS redeem_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  plan_id TEXT NOT NULL,
  days INTEGER NOT NULL,
  before_plan TEXT,
  before_expires_at TEXT,
  after_plan TEXT,
  after_expires_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  note TEXT DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1,
  used INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  device_id TEXT,
  ip TEXT, ua TEXT,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hosts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'password',
  secret_enc TEXT,
  passphrase_enc TEXT,
  group_name TEXT DEFAULT '默认',
  color TEXT DEFAULT '#3ddc97',
  note TEXT DEFAULT '',
  persistent INTEGER NOT NULL DEFAULT 1,
  fingerprint TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used TEXT
);

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  host_id INTEGER,
  host_name TEXT,
  command TEXT NOT NULL,
  cwd TEXT,
  device TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  host_id INTEGER,
  host_name TEXT,
  direction TEXT NOT NULL,
  name TEXT NOT NULL,
  remote_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  error TEXT,
  device TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT,
  platform TEXT,
  ua TEXT,
  last_seen TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_blobs (
  user_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hosts_count INTEGER NOT NULL DEFAULT 0,
  snippets_count INTEGER NOT NULL DEFAULT 0,
  packs_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS prefs (
  user_id INTEGER PRIMARY KEY,
  json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_history_user ON history(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_user ON transfers(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_hosts_user ON hosts(user_id);
CREATE INDEX IF NOT EXISTS idx_redeem_codes_plan ON redeem_codes(plan_id);
CREATE INDEX IF NOT EXISTS idx_redeem_logs_user ON redeem_logs(user_id, id DESC);
`;

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'webssh.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return {
    raw: db,
    get: (sql, ...p) => db.prepare(sql).get(...p),
    all: (sql, ...p) => db.prepare(sql).all(...p),
    run: (sql, ...p) => db.prepare(sql).run(...p),
    exec: (sql) => db.exec(sql),
  };
}

function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const add = [
    ['plan', "TEXT NOT NULL DEFAULT 'free'"],
    ['max_hosts', 'INTEGER NOT NULL DEFAULT 5'],
    ['max_devices', 'INTEGER NOT NULL DEFAULT 2'],
    ['disabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['expires_at', 'TEXT'],
    ['nickname', 'TEXT'],
    ['email', 'TEXT'],
    ['avatar', 'TEXT'],
    ['plan_expires_at', 'TEXT'],
    ['plan_source', "TEXT NOT NULL DEFAULT 'manual'"]
  ];
  for (const [name, def] of add) {
    if (!cols.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`);
  }
  const syncCols = db.prepare('PRAGMA table_info(sync_blobs)').all().map((c) => c.name);
  for (const [name, def] of [
    ['hosts_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['snippets_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['packs_count', 'INTEGER NOT NULL DEFAULT 0']
  ]) {
    if (!syncCols.includes(name)) db.exec(`ALTER TABLE sync_blobs ADD COLUMN ${name} ${def}`);
  }
  seedPlans(db);
}

function seedPlans(db) {
  const stamp = new Date().toISOString();
  const plans = [
    ['free', 'Free 免费版', '基础同步额度，适合个人试用', 0, 5, 2, 0, '5 台主机 · 2 台设备', 1, 0],
    ['pro', 'Pro 专业版', '更多主机与同步设备，适合长期使用', 30, 50, 5, 0, '50 台主机 · 5 台设备', 1, 1]
  ];
  for (const p of plans) {
    if (!db.prepare('SELECT id FROM plans WHERE id = ?').get(p[0])) {
      db.prepare('INSERT INTO plans (id,name,description,days,max_hosts,max_devices,price_cents,features,active,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], stamp, stamp);
    }
  }
}

module.exports = { open };
