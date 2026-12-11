'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase, openDatabaseSafe, removeOrphanHistory, runMigrations } = require('../servidor/db');
const { silentLogger } = require('./unit-helpers');

test('banco em memória aplica o esquema e todas as migrações', () => {
  const db = openDatabase(':memory:', { logger: silentLogger });
  try {
    const versions = db.prepare('SELECT version, name FROM schema_version ORDER BY version').all();
    assert.deepEqual(versions.map(v => v.version), [1, 2, 3, 4, 5]);
    assert.ok(versions.some(v => v.name === 'usuarios-do-painel'));

    // Rodar de novo não reaplica nem falha.
    runMigrations(db, { dbPath: ':memory:', logger: silentLogger });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_version').get().c, 5);
  } finally { db.close(); }
});

test('openDatabaseSafe informa o modo do banco', () => {
  const { db, info } = openDatabaseSafe(':memory:', { logger: silentLogger });
  try {
    assert.equal(info.mode, 'arquivo');
    assert.equal(info.error, '');
    assert.equal(info.recoveredTo, '');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM panel_users').get().c, 2);
  } finally { db.close(); }
});

test('chaves estrangeiras removem histórico junto com a unidade', () => {
  const db = openDatabase(':memory:', { logger: silentLogger });
  try {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO units (id, name, category, note, phone, address, created_at, updated_at)
                VALUES ('u1', 'Unidade FK', 'sistemas', '', '', '', ?, ?)`).run(now, now);
    db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                VALUES ('t1', 'u1', '10.0.0.1', 80, '', '', ?, ?)`).run(now, now);
    db.prepare('INSERT INTO checks (ip_id, ts_ms, online) VALUES (?, ?, 1)').run('t1', Date.now());
    db.prepare('INSERT INTO incidents (ip_id, started_ms, last_ms) VALUES (?, ?, ?)').run('t1', Date.now(), Date.now());

    db.prepare("DELETE FROM units WHERE id = 'u1'").run();
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM unit_ips').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM checks').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM incidents').get().c, 0);
  } finally { db.close(); }
});

test('removeOrphanHistory limpa registros sem IP correspondente', () => {
  const db = openDatabase(':memory:', { logger: silentLogger });
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('INSERT INTO checks (ip_id, ts_ms, online) VALUES (?, ?, 1)').run('fantasma', Date.now());
    db.prepare('INSERT INTO checks_hourly (ip_id, hour_ms, total, online) VALUES (?, ?, 1, 1)').run('fantasma', Date.now());
    db.prepare('INSERT INTO incidents (ip_id, started_ms, last_ms) VALUES (?, ?, ?)').run('fantasma', Date.now(), Date.now());
    db.exec('PRAGMA foreign_keys = ON');

    const removed = removeOrphanHistory(db, silentLogger);
    assert.deepEqual(removed, { checks: 1, hourly: 1, incidents: 1 });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM checks').get().c, 0);
  } finally { db.close(); }
});


test('sessões ficam no SQLite e sobrevivem a um novo store (3.10)', () => {
  const { createSessionStore } = require('../servidor/http');
  const db = openDatabase(':memory:', { logger: silentLogger });
  try {
    const users = { findByUsername: (u) => ({ username: u, role: 'admin', disabled: false }) };
    const a = createSessionStore({ db, users, sessionMs: 60000 });
    const token = a.createPanelSession('admin', 'admin', true);
    const req = { headers: { cookie: `psid=${token}` } };

    const b = createSessionStore({ db, users, sessionMs: 60000 });
    assert.equal(b.getPanelSession(req).username, 'admin');
    /* Sessão admin do painel também vale para as rotas /api/admin/*. */
    assert.equal(b.getSession(req).role, 'admin');

    const sid = b.createSession();
    assert.equal(b.getSession({ headers: { cookie: `sid=${sid}` } }).token, sid);

    b.destroy(token);
    assert.equal(a.getPanelSession(req), null);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 1);
  } finally { db.close(); }
});

test('usuário bloqueado perde a sessão do painel e o acesso admin na hora', () => {
  const { createSessionStore } = require('../servidor/http');
  const db = openDatabase(':memory:', { logger: silentLogger });
  try {
    let disabled = false;
    const users = {
      findByUsername: () => ({ username: 'admin', role: 'admin', disabled }),
    };
    const store = createSessionStore({ db, users, sessionMs: 60000 });
    const token = store.createPanelSession('admin', 'admin', false);
    const req = { headers: { cookie: `psid=${token}` } };

    assert.equal(store.getSession(req).role, 'admin');
    disabled = true;
    assert.equal(store.getSession(req), null);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 0);
  } finally { db.close(); }
});
