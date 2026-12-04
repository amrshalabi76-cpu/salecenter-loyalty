'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
const db = new Database(process.env.DB_FILE || path.join(config.dataDir, 'loyalty.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS customers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  serial           TEXT NOT NULL UNIQUE,          -- Apple serialNumber / Google object suffix
  code             TEXT NOT NULL UNIQUE,          -- 8 digits, printed in the QR
  token            TEXT NOT NULL UNIQUE,          -- secret for the customer's web card + Apple auth
  name             TEXT NOT NULL,
  phone            TEXT NOT NULL UNIQUE,
  nfc              TEXT UNIQUE,                   -- optional NFC card/keyfob UID
  stamps           INTEGER NOT NULL DEFAULT 0,    -- stamps on the current card
  rewards_available INTEGER NOT NULL DEFAULT 0,   -- completed cards waiting to be redeemed
  total_stamps     INTEGER NOT NULL DEFAULT 0,
  rewards_redeemed INTEGER NOT NULL DEFAULT 0,
  notes            TEXT NOT NULL DEFAULT '',
  wallet_apple     INTEGER NOT NULL DEFAULT 0,
  wallet_google    INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_visit       TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  type        TEXT NOT NULL,      -- join | stamp | unstamp | redeem | unredeem | adjust | promo | settings
  delta       INTEGER NOT NULL DEFAULT 0,
  amount      REAL,
  staff       TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  undone      INTEGER NOT NULL DEFAULT 0,
  snapshot    TEXT,               -- customer counters before this event (for undo)
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS events_customer ON events(customer_id, created_at);
CREATE INDEX IF NOT EXISTS events_created ON events(created_at);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Apple Wallet web service
CREATE TABLE IF NOT EXISTS apple_devices (
  device_id  TEXT PRIMARY KEY,
  push_token TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS apple_registrations (
  device_id TEXT NOT NULL REFERENCES apple_devices(device_id) ON DELETE CASCADE,
  serial    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (device_id, serial)
);
CREATE TABLE IF NOT EXISTS apple_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS staff_sessions (
  token      TEXT PRIMARY KEY,
  role       TEXT NOT NULL,      -- admin | cashier
  name       TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL
);
`);

db.exec(`
-- Mobile app
CREATE TABLE IF NOT EXISTS otp_codes (
  phone        TEXT PRIMARY KEY,
  code_hash    TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  sends        INTEGER NOT NULL DEFAULT 0,      -- sends in the current window
  window_start INTEGER NOT NULL,
  last_sent    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash  TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL DEFAULT '',
  push_token  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS app_sessions_customer ON app_sessions(customer_id);
CREATE TABLE IF NOT EXISTS offers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL,
  ends_at    TEXT,                 -- YYYY-MM-DD (inclusive) or NULL
  active     INTEGER NOT NULL DEFAULT 1,
  notified   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

// ---- migrations (add columns to databases created by older versions) ----
const hasCol = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some(r => r.name === c);
if (!hasCol('events', 'branch')) db.exec("ALTER TABLE events ADD COLUMN branch TEXT NOT NULL DEFAULT ''");
if (!hasCol('customers', 'home_branch')) db.exec("ALTER TABLE customers ADD COLUMN home_branch TEXT NOT NULL DEFAULT ''");
if (!hasCol('staff_sessions', 'branch')) db.exec("ALTER TABLE staff_sessions ADD COLUMN branch TEXT NOT NULL DEFAULT ''");
db.exec('CREATE INDEX IF NOT EXISTS events_branch ON events(branch, created_at)');

module.exports = db;
