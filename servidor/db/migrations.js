'use strict';
/* Migrações versionadas: cada mudança de esquema roda uma única vez e fica
   registrada em schema_version. Também concentra as migrações de dados
   herdadas do modelo antigo (uma linha = um IP). */

const fs = require('fs');

function tableExists(handle, name) {
  return !!handle.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function hasForeignKey(handle, table) {
  try {
    return handle.prepare(`PRAGMA foreign_key_list(${table})`).all().length > 0;
  } catch (_) { return false; }
}

/* Rebuild de uma tabela antiga para ganhar FOREIGN KEY ... ON DELETE CASCADE.
   O SQLite não altera a definição de uma tabela existente, então copiamos os
   dados para uma tabela nova e trocamos as duas. */
function rebuildWithForeignKey(handle, table, ddl, columns) {
  const tmp = `${table}_novo`;
  handle.exec(`DROP TABLE IF EXISTS ${tmp}`);
  handle.exec(`CREATE TABLE ${tmp} (${ddl})`);
  handle.exec(`INSERT INTO ${tmp} (${columns}) SELECT ${columns} FROM ${table}`);
  handle.exec(`DROP TABLE ${table}`);
  handle.exec(`ALTER TABLE ${tmp} RENAME TO ${table}`);
}

function backupDatabase(handle, dbPath, tag) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const dest = `${dbPath}.bak-${tag}-${stamp}`;
  if (dbPath === ':memory:') return '';
  try {
    handle.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return dest;
  } catch (_) {
    try { fs.copyFileSync(dbPath, dest); return dest; } catch (_) { return ''; }
  }
}

const MIGRATIONS = [
  {
    version: 1,
    name: 'colunas-3-4',
    up(handle) {
      const cols = (table) => new Set(handle.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name));
      const checks = cols('checks');
      if (!checks.has('loss')) handle.exec('ALTER TABLE checks ADD COLUMN loss REAL');
      if (!checks.has('via')) handle.exec('ALTER TABLE checks ADD COLUMN via TEXT');
      const ips = cols('unit_ips');
      if (!ips.has('probe')) handle.exec("ALTER TABLE unit_ips ADD COLUMN probe TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 2,
    name: 'agregacao-horaria',
    up(handle) {
      handle.exec('BEGIN IMMEDIATE');
      try {
        handle.exec(`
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
        `);
        const n = handle.prepare('SELECT COUNT(*) AS c FROM checks_hourly').get().c;
        if (!n) {
          // Primeira vez: resume o histórico bruto que já existe.
          handle.exec(`
            INSERT INTO checks_hourly (ip_id, hour_ms, total, online, ms_sum, ms_n, loss_sum, loss_n)
            SELECT ip_id,
                   CAST(ts_ms / 3600000 AS INTEGER) * 3600000 AS hour_ms,
                   COUNT(*),
                   SUM(CASE WHEN online = 1 THEN 1 ELSE 0 END),
                   SUM(CASE WHEN online = 1 AND ms IS NOT NULL THEN ms ELSE 0 END),
                   SUM(CASE WHEN online = 1 AND ms IS NOT NULL THEN 1 ELSE 0 END),
                   SUM(CASE WHEN loss IS NOT NULL THEN loss ELSE 0 END),
                   SUM(CASE WHEN loss IS NOT NULL THEN 1 ELSE 0 END)
            FROM checks
            GROUP BY ip_id, hour_ms
          `);
        }
        handle.exec('COMMIT');
      } catch (err) {
        try { handle.exec('ROLLBACK'); } catch (_) { /* ignora */ }
        throw err;
      }
    },
  },
  {
    version: 3,
    name: 'chaves-estrangeiras',
    up(handle) {
      if (hasForeignKey(handle, 'checks') && hasForeignKey(handle, 'incidents')) return;
      // Órfãos impediriam a criação da FK.
      handle.exec('DELETE FROM checks WHERE ip_id NOT IN (SELECT id FROM unit_ips)');
      handle.exec('DELETE FROM checks_hourly WHERE ip_id NOT IN (SELECT id FROM unit_ips)');
      handle.exec('DELETE FROM incidents WHERE ip_id NOT IN (SELECT id FROM unit_ips)');
      handle.exec('PRAGMA foreign_keys = OFF');
      handle.exec('BEGIN IMMEDIATE');
      try {
        if (!hasForeignKey(handle, 'checks')) {
          rebuildWithForeignKey(handle, 'checks', `
            id     INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_id  TEXT NOT NULL,
            ts_ms  INTEGER NOT NULL,
            online INTEGER NOT NULL,
            ms     INTEGER,
            loss   REAL,
            via    TEXT,
            FOREIGN KEY (ip_id) REFERENCES unit_ips(id) ON DELETE CASCADE
          `, 'id, ip_id, ts_ms, online, ms, loss, via');
          handle.exec('CREATE INDEX IF NOT EXISTS ix_checks_ip_ts ON checks(ip_id, ts_ms)');
          handle.exec('CREATE INDEX IF NOT EXISTS ix_checks_ts ON checks(ts_ms)');
        }
        if (!hasForeignKey(handle, 'incidents')) {
          rebuildWithForeignKey(handle, 'incidents', `
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_id      TEXT NOT NULL,
            started_ms INTEGER NOT NULL,
            last_ms    INTEGER NOT NULL,
            ended_ms   INTEGER,
            FOREIGN KEY (ip_id) REFERENCES unit_ips(id) ON DELETE CASCADE
          `, 'id, ip_id, started_ms, last_ms, ended_ms');
          handle.exec('CREATE INDEX IF NOT EXISTS ix_inc_ip ON incidents(ip_id, started_ms)');
        }
        handle.exec('COMMIT');
      } catch (err) {
        try { handle.exec('ROLLBACK'); } catch (_) { /* ignora */ }
        throw err;
      } finally {
        handle.exec('PRAGMA foreign_keys = ON');
      }
    },
  },
  {
    version: 4,
    name: 'usuarios-do-painel',
    up(handle) {
      handle.exec(`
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
      `);
      const count = handle.prepare('SELECT COUNT(*) AS c FROM panel_users').get().c;
      if (count) return;
      /* Usuários padrão herdados do login antigo do navegador. Os hashes
         (SHA-256 salgado) são mantidos para que as senhas atuais continuem
         válidas; no primeiro login bem-sucedido o servidor regrava a senha
         com scrypt. */
      const now = new Date().toISOString();
      const seed = [
        {
          username: 'admin', name: 'Administrador', role: 'admin', icon: '🛡️',
          salt: 'm0n1t0r-adm-2026',
          hash: 'fb46e76929bfad15b526bf1888c3955bcf0f9ca4bbb5e59bc09b3d367f8a681d',
        },
        {
          username: 'teste', name: 'Usuário Teste', role: 'viewer', icon: '👁️',
          salt: 'm0n1t0r-tst-2026',
          hash: 'a75458af3899ef172c53f859579113dd2713e65c24ca95e39a2baf2804c6b9fe',
        },
      ];
      const insert = handle.prepare(`
        INSERT INTO panel_users
          (username, name, role, icon, domain, domain_name, password_hash,
           disabled, builtin, created_at, updated_at, last_login_at)
        VALUES (?, ?, ?, ?, '', '', ?, 0, 1, ?, ?, '')
      `);
      for (const u of seed) {
        insert.run(u.username, u.name, u.role, u.icon, `sha256$${u.salt}$${u.hash}`, now, now);
      }
    },
  },
];

function runMigrations(handle, options = {}) {
  const dbPath = options.dbPath || ':memory:';
  const logger = options.logger || console;
  handle.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const applied = new Set(handle.prepare('SELECT version FROM schema_version').all().map(r => r.version));
  const pending = MIGRATIONS.filter(m => !applied.has(m.version));
  if (pending.length) {
    // Antes de mexer no esquema de um banco que já tem dados, guarda uma cópia.
    try {
      const rows = handle.prepare('SELECT (SELECT COUNT(*) FROM checks) + (SELECT COUNT(*) FROM units) AS c').get().c;
      if (rows > 0) {
        const backup = backupDatabase(handle, dbPath, 'antes-migracao');
        if (backup) logger.log(`[banco] Backup anterior às migrações: ${backup}`);
      }
    } catch (_) { /* banco novo: nada a copiar */ }
  }
  for (const m of pending) {
    m.up(handle);
    handle.prepare('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)')
      .run(m.version, m.name, new Date().toISOString());
    logger.log(`[banco] Migração ${m.version} aplicada: ${m.name}`);
  }
}

/* Migração do modelo antigo (uma linha = um IP) para o modelo novo
   (unidade com vários IPs). Por decisão do administrador, as unidades são
   preservadas com nome/endereço/telefone, mas os IPs antigos são limpos.
   O arquivo do banco é copiado antes de qualquer alteração destrutiva. */
function migrateLegacyIps(handle, options = {}) {
  const dbPath = options.dbPath || ':memory:';
  const logger = options.logger || console;
  if (!tableExists(handle, 'ips')) return false;
  const legacy = handle.prepare('SELECT COUNT(*) AS c FROM ips').get().c;
  const units = handle.prepare('SELECT COUNT(*) AS c FROM units').get().c;
  if (!legacy) {
    try { handle.exec('DROP TABLE IF EXISTS ips'); } catch (_) { /* já foi */ }
    return false;
  }

  const backup = backupDatabase(handle, dbPath, 'antes-unidades');
  if (backup) logger.log(`[banco] Backup anterior à migração: ${backup}`);

  if (units > 0) {
    // Migração já feita antes; a tabela antiga é apenas sobra.
    try { handle.exec('DROP TABLE IF EXISTS ips'); } catch (_) { /* ignora */ }
    return false;
  }

  handle.exec('BEGIN IMMEDIATE');
  try {
    handle.exec(`
      INSERT OR IGNORE INTO units (id, name, category, note, phone, address, created_at, updated_at)
      SELECT id, name, category, note, phone, address, created_at, updated_at FROM ips
    `);
    // O pedido é manter as unidades sem IP. O histórico dos IPs antigos
    // deixaria de fazer sentido, então ele também é limpo.
    handle.exec('DELETE FROM checks');
    handle.exec('DELETE FROM checks_hourly');
    handle.exec('DELETE FROM incidents');
    handle.exec('DROP TABLE ips');
    handle.exec('COMMIT');
  } catch (err) {
    try { handle.exec('ROLLBACK'); } catch (_) { /* ignora */ }
    throw err;
  }
  const total = handle.prepare('SELECT COUNT(*) AS c FROM units').get().c;
  logger.log(`[banco] Modelo de unidades ativado: ${total} unidade(s), IPs antigos limpos.`);
  return true;
}

/* Junta as unidades duplicadas que existiam apenas para representar o
   "2º IP" da mesma unidade. Depois da limpeza elas viraram a mesma unidade. */
function mergeSecondIpUnits(handle) {
  let rows = [];
  try {
    rows = handle.prepare(`
      SELECT id, name, category, note FROM units
      WHERE name LIKE '%2º IP%' OR name LIKE '%2o IP%' OR name LIKE '%2° IP%'
    `).all();
  } catch (_) { return; }
  const ts = new Date().toISOString();
  for (const row of rows) {
    const baseName = String(row.name).replace(/\s*\(2\s*[ºo°]?\s*IP\)\s*$/i, '').trim();
    if (!baseName || baseName === row.name) continue;
    const base = handle.prepare('SELECT * FROM units WHERE category = ? AND name = ? COLLATE NOCASE')
      .get(row.category, baseName);
    if (!base) continue;
    if (row.note && !String(base.note || '').includes(row.note)) {
      const note = [base.note, row.note].filter(Boolean).join(' · ');
      handle.prepare('UPDATE units SET note = ?, updated_at = ? WHERE id = ?').run(note, ts, base.id);
    }
    try { handle.prepare('UPDATE unit_ips SET unit_id = ? WHERE unit_id = ?').run(base.id, row.id); } catch (_) { /* sem IPs */ }
    handle.prepare('DELETE FROM units WHERE id = ?').run(row.id);
  }
}

module.exports = {
  MIGRATIONS,
  tableExists,
  hasForeignKey,
  rebuildWithForeignKey,
  backupDatabase,
  runMigrations,
  migrateLegacyIps,
  mergeSecondIpUnits,
};
