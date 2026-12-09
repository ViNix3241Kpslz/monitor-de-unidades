'use strict';
/* Esquema base do banco. Alterações posteriores ficam em db/migrations.js. */

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS units (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    category   TEXT NOT NULL DEFAULT 'sistemas',
    note       TEXT NOT NULL DEFAULT '',
    phone      TEXT NOT NULL DEFAULT '',
    address    TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_units_cat ON units(category, name COLLATE NOCASE);
  CREATE TABLE IF NOT EXISTS unit_ips (
    id         TEXT PRIMARY KEY,
    unit_id    TEXT NOT NULL,
    ip         TEXT NOT NULL,
    port       INTEGER NOT NULL DEFAULT 80,
    label      TEXT NOT NULL DEFAULT '',
    probe      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (unit_id) REFERENCES units(id) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_unit_ips_ip ON unit_ips(ip);
  CREATE INDEX IF NOT EXISTS ix_unit_ips_unit ON unit_ips(unit_id);
  CREATE TABLE IF NOT EXISTS categories (
    key        TEXT PRIMARY KEY,
    label      TEXT NOT NULL,
    icon       TEXT NOT NULL DEFAULT '',
    sort       INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    ts     TEXT NOT NULL,
    actor  TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS checks (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_id  TEXT NOT NULL,
    ts_ms  INTEGER NOT NULL,
    online INTEGER NOT NULL,
    ms     INTEGER,
    loss   REAL,
    via    TEXT,
    FOREIGN KEY (ip_id) REFERENCES unit_ips(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS ix_checks_ip_ts ON checks(ip_id, ts_ms);
  CREATE INDEX IF NOT EXISTS ix_checks_ts ON checks(ts_ms);
  CREATE TABLE IF NOT EXISTS checks_hourly (
    ip_id    TEXT NOT NULL,
    hour_ms  INTEGER NOT NULL,
    total    INTEGER NOT NULL DEFAULT 0,
    online   INTEGER NOT NULL DEFAULT 0,
    ms_sum   REAL NOT NULL DEFAULT 0,
    ms_n     INTEGER NOT NULL DEFAULT 0,
    loss_sum REAL NOT NULL DEFAULT 0,
    loss_n   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ip_id, hour_ms),
    FOREIGN KEY (ip_id) REFERENCES unit_ips(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS ix_checks_hourly_hour ON checks_hourly(hour_ms);
  CREATE TABLE IF NOT EXISTS incidents (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_id      TEXT NOT NULL,
    started_ms INTEGER NOT NULL,
    last_ms    INTEGER NOT NULL,
    ended_ms   INTEGER,
    FOREIGN KEY (ip_id) REFERENCES unit_ips(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS ix_inc_ip ON incidents(ip_id, started_ms);
  CREATE INDEX IF NOT EXISTS ix_inc_started ON incidents(started_ms);
  CREATE INDEX IF NOT EXISTS ix_inc_ended ON incidents(ended_ms);
  CREATE TABLE IF NOT EXISTS schema_version (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS panel_users (
    username      TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'viewer',
    icon          TEXT NOT NULL DEFAULT '',
    domain        TEXT NOT NULL DEFAULT '',
    domain_name   TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    disabled      INTEGER NOT NULL DEFAULT 0,
    builtin       INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    last_login_at TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS ix_panel_users_role ON panel_users(role);
`;

module.exports = { SCHEMA_SQL };
