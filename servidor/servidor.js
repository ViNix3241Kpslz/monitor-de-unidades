/* =========================================================================
   Monitor de Unidades — Servidor local + Banco de Dados (SQLite)
   -------------------------------------------------------------------------
   - API JSON em /api
   - Painel administrativo em /admin.html
   - Banco de dados em servidor/banco.db
   - Uso: node.exe servidor.js   (ou servidor\iniciar.bat)
   ========================================================================= */
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { parsePingOutput } = require('./lib/ping-parse');
const { escapeFilter, usersFromLdif } = require('./lib/ldap-parse');
const { foldText, parseNetUser, parseNetUserList } = require('./lib/net-parse');

/* Logs em JSON para Docker/coleta externa. Sem a variável, o formato
   legível continua igual. */
if (process.env.MONITOR_LOG_JSON === '1') {
  const original = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    original[level] = console[level].bind(console);
    console[level] = (...args) => {
      const msg = args.map(a => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }).join(' ');
      original[level](JSON.stringify({ ts: new Date().toISOString(), level, msg }));
    };
  }
}

const HOST = process.env.MONITOR_HOST || '127.0.0.1';
const PORT = Number(process.env.MONITOR_PORT || 8787);
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = process.env.MONITOR_DB
  ? path.resolve(process.env.MONITOR_DB)
  : path.join(__dirname, 'banco.db');
const VERSION = '3.9.0';
const STARTED_AT = Date.now();
const SESSION_MS = 8 * 60 * 60 * 1000;
const MAX_BODY = 10 * 1024 * 1024;
const SAMPLE_STATE = { lastAt: 0, lastCount: 0, lastDuration: 0, lastOnline: 0 };
/* Segurança: por padrão só a própria máquina (loopback) grava sem sessão.
   Em Docker/rede, use MONITOR_TRUST_LOCAL=0 e autentique no admin. */
const TRUST_LOCAL = process.env.MONITOR_TRUST_LOCAL !== '0';
const SECURE_COOKIES = process.env.MONITOR_SECURE_COOKIES === '1';
/* Só confie em X-Forwarded-For quando houver um proxy reverso seu na frente. */
const TRUST_PROXY = process.env.MONITOR_TRUST_PROXY === '1';
/* Token dedicado do add-in/serviço para servidor central (Bearer). Vazio =
   desligado; o add-in local continua usando a confiança de loopback. */
const ADDIN_TOKEN = String(process.env.MONITOR_ADDIN_TOKEN || '').trim();
/* LDAP opcional: quando URL e BASE existem, a consulta ao domínio usa
   `ldapsearch` (Linux/Windows) em vez do `net user`. */
const LDAP_URL = String(process.env.MONITOR_LDAP_URL || '').trim();
const LDAP_BASE = String(process.env.MONITOR_LDAP_BASE || '').trim();
const LDAP_BIND_DN = String(process.env.MONITOR_LDAP_BIND_DN || '').trim();
const LDAP_BIND_PASSWORD = String(process.env.MONITOR_LDAP_BIND_PASSWORD || '');
const LDAP_DOMAIN = String(process.env.MONITOR_LDAP_DOMAIN || '').trim();
const LDAP_ENABLED = !!(LDAP_URL && LDAP_BASE);
/* WAL melhora leitura+escrita simultâneas em servidor/Docker. No Windows
   local o padrão continua DELETE para facilitar copiar a pasta. */
const JOURNAL_MODE = String(process.env.MONITOR_JOURNAL || '').toUpperCase() === 'WAL' ? 'WAL' : 'DELETE';
const EXTRA_ORIGINS = String(process.env.MONITOR_ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean);

/* Abas padrão. O administrador pode criar, renomear e excluir abas; a lista
   real fica na tabela `categories` e é lida em tempo de execução. */
const DEFAULT_CATEGORIES = [
  { key: 'ubs',       label: 'UBS',                 icon: '🏥', sort: 10 },
  { key: 'escolas',   label: 'Escolas',             icon: '🎓', sort: 20 },
  { key: 'social',    label: 'Social',              icon: '🤝', sort: 30 },
  { key: 'sistemas',  label: 'Sistemas',            icon: '🖥️', sort: 40 },
  { key: 'switches',  label: 'Switchs Gerenciáveis', icon: '🔀', sort: 50 },
];
/* Protocolo de verificação por IP. Vazio = automático (TCP e, se falhar, ICMP).
   'smtp' faz o diálogo SMTP (banner + EHLO) e serve para servidores de e-mail. */
const PROBE_MODES = ['tcp', 'icmp', 'smtp'];

/* ------------------------------- Banco ---------------------------------- */
/* O banco fica sempre ao lado deste arquivo (servidor/banco.db), então a
   pasta do projeto pode ser copiada inteira para outro computador. O modo
   DELETE mantém tudo em um único arquivo: nada fica preso em banco.db-wal. */
const DB_INFO = { mode: 'arquivo', error: '', recoveredTo: '' };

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

/* Migrações versionadas: cada mudança de esquema roda uma única vez e fica
   registrada em schema_version. Substitui os ALTER TABLE em try/catch. */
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

function runMigrations(handle) {
  handle.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const applied = new Set(handle.prepare('SELECT version FROM schema_version').all().map(r => r.version));
  const pending = MIGRATIONS.filter(m => !applied.has(m.version));
  if (pending.length) {
    // Antes de mexer no esquema de um banco que já tem dados, guarda uma cópia.
    try {
      const rows = handle.prepare('SELECT (SELECT COUNT(*) FROM checks) + (SELECT COUNT(*) FROM units) AS c').get().c;
      if (rows > 0) {
        const backup = backupDatabase(handle, 'antes-migracao');
        if (backup) console.log(`[banco] Backup anterior às migrações: ${backup}`);
      }
    } catch (_) { /* banco novo: nada a copiar */ }
  }
  for (const m of pending) {
    m.up(handle);
    handle.prepare('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)')
      .run(m.version, m.name, new Date().toISOString());
    console.log(`[banco] Migração ${m.version} aplicada: ${m.name}`);
  }
}

function backupDatabase(handle, tag) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const dest = `${DB_PATH}.bak-${tag}-${stamp}`;
  try {
    handle.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return dest;
  } catch (_) {
    try { fs.copyFileSync(DB_PATH, dest); return dest; } catch (_) { return ''; }
  }
}

/* Migração do modelo antigo (uma linha = um IP) para o modelo novo
   (unidade com vários IPs). Por decisão do administrador, as unidades são
   preservadas com nome/endereço/telefone, mas os IPs antigos são limpos.
   O arquivo do banco é copiado antes de qualquer alteração destrutiva. */
function migrateLegacyIps(handle) {
  if (!tableExists(handle, 'ips')) return false;
  const legacy = handle.prepare('SELECT COUNT(*) AS c FROM ips').get().c;
  const units = handle.prepare('SELECT COUNT(*) AS c FROM units').get().c;
  if (!legacy) {
    try { handle.exec('DROP TABLE IF EXISTS ips'); } catch (_) { /* já foi */ }
    return false;
  }

  const backup = backupDatabase(handle, 'antes-unidades');
  if (backup) console.log(`[banco] Backup anterior à migração: ${backup}`);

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
  console.log(`[banco] Modelo de unidades ativado: ${total} unidade(s), IPs antigos limpos.`);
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

function openDatabase(file) {
  let handle = null;
  try {
    handle = new DatabaseSync(file);
    handle.exec(`PRAGMA journal_mode = ${JOURNAL_MODE};`);
    handle.exec('PRAGMA foreign_keys = ON;');
    handle.exec(SCHEMA_SQL);
    // Mudanças de esquema versionadas (colunas novas, agregação e FKs).
    runMigrations(handle);
    migrateLegacyIps(handle);
    mergeSecondIpUnits(handle);
    return handle;
  } catch (err) {
    // Fecha o handle antes de renomear o arquivo problemático no Windows.
    try { if (handle) handle.close(); } catch (_) { /* ignora */ }
    throw err;
  }
}

function moveAside(from, suffix) {
  try {
    if (fs.existsSync(from)) fs.renameSync(from, `${from}.${suffix}`);
  } catch (_) { /* melhor seguir em frente */ }
}

let db;
try {
  db = openDatabase(DB_PATH);
} catch (err) {
  const msg = (err && err.message) || String(err);
  const corrupt = /not a database|malformed|encrypted|invalid page|database disk image|file is encrypted/i.test(msg);
  if (!corrupt) {
    // Banco em uso por outro processo ou pasta sem permissão: melhor parar com
    // uma mensagem clara do que subir o painel com dados vazios.
    console.error(`[banco] Não foi possível abrir ${DB_PATH}: ${msg}`);
    console.error('[banco] Feche outro servidor/programa que esteja usando o banco e tente de novo.');
    console.error('[banco] Se a pasta estiver em local somente leitura, mova o projeto para Documentos.');
    process.exit(1);
  }
  DB_INFO.mode = 'recuperado';
  DB_INFO.error = msg;
  console.error(`[banco] Banco danificado (${msg}). Iniciando recuperação...`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  // Preserva o arquivo problemático em vez de apagá-lo.
  moveAside(`${DB_PATH}-wal`, `antigo-${stamp}`);
  moveAside(`${DB_PATH}-shm`, `antigo-${stamp}`);
  moveAside(`${DB_PATH}-journal`, `antigo-${stamp}`);
  try {
    if (fs.existsSync(DB_PATH)) {
      const broken = `${DB_PATH}.corrompido-${stamp}`;
      fs.renameSync(DB_PATH, broken);
      DB_INFO.recoveredTo = broken;
      console.error(`[banco] Arquivo anterior preservado em ${broken}`);
    }
    db = openDatabase(DB_PATH);
    console.error('[banco] Banco novo criado — a base inicial será carregada.');
  } catch (err2) {
    DB_INFO.mode = 'memoria';
    DB_INFO.error = `${msg} / ${(err2 && err2.message) || err2}`;
    console.error(`[banco] Sem acesso ao arquivo. Usando banco temporário em memória: ${DB_INFO.error}`);
    db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);
  }
}


/* Retenção do histórico: amostras cruas por 30 dias; resumo horário por
   400 dias, o que permite relatórios de quedas de até ~13 meses. */
const RAW_RETENTION_DAYS = Math.max(1, Number(process.env.MONITOR_RAW_RETENTION_DAYS) || 30);
const HOURLY_RETENTION_DAYS = Math.max(RAW_RETENTION_DAYS, Number(process.env.MONITOR_HOURLY_RETENTION_DAYS) || 400);
function pruneChecks() {
  try {
    const now = Date.now();
    const rawCutoff = now - RAW_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const hourlyCutoff = now - HOURLY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const r = db.prepare('DELETE FROM checks WHERE ts_ms < ?').run(rawCutoff);
    const h = db.prepare('DELETE FROM checks_hourly WHERE hour_ms < ?').run(hourlyCutoff);
    if (r.changes) console.log(`[historico] ${r.changes} amostra(s) antigas removidas`);
    if (h.changes) console.log(`[historico] ${h.changes} resumo(s) horario(s) antigo(s) removido(s)`);
  } catch (e) { console.warn('Falha ao limpar histórico:', e.message); }
}
pruneChecks();
setInterval(pruneChecks, 6 * 60 * 60 * 1000).unref();

const nowIso = () => new Date().toISOString();

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(password), salt, 64);
  const known = Buffer.from(hash, 'hex');
  return known.length === test.length && crypto.timingSafeEqual(known, test);
}

/* --------------------- Usuários do painel (servidor) -------------------- */
/* Antes o login do painel era verificado no navegador. Agora as contas e as
   senhas vivem no SQLite, e a sessão é um cookie HttpOnly validado aqui.
   Hashes antigos (sha256 salgado) continuam aceitos e são regravados com
   scrypt no primeiro login bem-sucedido. */
function hashPanelPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function checkPanelPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3) return { ok: false, legacy: false };
  const [algo, salt, hash] = parts;
  try {
    if (algo === 'sha256') {
      const test = crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
      const known = Buffer.from(hash, 'hex');
      const got = Buffer.from(test, 'hex');
      return { ok: known.length === got.length && crypto.timingSafeEqual(known, got), legacy: true };
    }
    if (algo === 'scrypt') {
      const known = Buffer.from(hash, 'hex');
      const test = crypto.scryptSync(String(password), salt, known.length || 64);
      return { ok: known.length === test.length && crypto.timingSafeEqual(known, test), legacy: false };
    }
  } catch (_) { /* hash inválido */ }
  return { ok: false, legacy: false };
}
function panelSlug(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/[._-]{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 32);
}
function cleanPanelDomain(value) {
  let s = String(value ?? '').trim().replace(/\s+/g, '');
  if (!s) return '';
  if (!/^[A-Za-z0-9._-]{1,80}(?:\\[A-Za-z0-9._$-]{1,40}|@[A-Za-z0-9.-]{2,80})?$/.test(s)) {
    throw new Error('Conta do domínio inválida. Use o formato DOMÍNIO\\usuario ou usuario@dominio.');
  }
  return s;
}
function normalizePanelDomain(value) {
  let s = String(value ?? '').trim().toLowerCase();
  if (!s) return '';
  const slash = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (slash >= 0) s = s.slice(slash + 1);
  const at = s.indexOf('@');
  if (at > 0) s = s.slice(0, at);
  return s.replace(/[^a-z0-9._-]/g, '');
}
const PANEL_USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
function findPanelUser(login) {
  const key = String(login ?? '').trim().toLowerCase();
  if (!key) return null;
  let row = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(key);
  if (row) return row;
  const dom = normalizePanelDomain(login);
  if (!dom) return null;
  row = db.prepare("SELECT * FROM panel_users WHERE domain <> ''").all()
    .find(r => normalizePanelDomain(r.domain) === dom);
  return row || null;
}
function countPanelAdmins(excludeUsername = '') {
  return db.prepare("SELECT COUNT(*) AS c FROM panel_users WHERE role = 'admin' AND disabled = 0 AND username <> ?")
    .get(excludeUsername).c;
}
function sanitizePanelUser(row, self = '') {
  return {
    username: row.username,
    name: row.name,
    role: row.role,
    icon: row.icon || (row.role === 'admin' ? '🛡️' : '👁️'),
    domain: row.domain || '',
    domainName: row.domain_name || '',
    disabled: !!row.disabled,
    builtin: !!row.builtin,
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || '',
    lastLoginAt: row.last_login_at || '',
    isSelf: row.username === self,
  };
}
function listPanelUsers(self = '') {
  const order = { admin: 0, viewer: 1 };
  return db.prepare('SELECT * FROM panel_users').all()
    .sort((a, b) => (Number(b.builtin) - Number(a.builtin))
      || ((order[a.role] ?? 9) - (order[b.role] ?? 9))
      || String(a.name).localeCompare(String(b.name), 'pt-BR'))
    .map(row => sanitizePanelUser(row, self));
}
function panelUserCount() {
  return db.prepare('SELECT COUNT(*) AS c FROM panel_users').get().c;
}
/* Senha padrão ou redefinida pelo script: precisa ser trocada no primeiro acesso.
   O resultado do scrypt fica em cache por hash para não pesar em cada requisição. */
const weakPasswordCache = { hash: '', weak: false };
function mustChangeAdminPassword() {
  if (getSetting('password_is_temp', '0') === '1') return true;
  const hash = getSetting('admin_hash');
  if (weakPasswordCache.hash !== hash) {
    weakPasswordCache.hash = hash;
    weakPasswordCache.weak = verifyPassword('admin123', hash);
  }
  return weakPasswordCache.weak;
}
function audit(actor, action, detail = '') {
  try {
    db.prepare('INSERT INTO audit (ts, actor, action, detail) VALUES (?, ?, ?, ?)')
      .run(nowIso(), actor, action, detail);
  } catch (_) { /* auditoria nunca derruba a requisição */ }
}

/* Primeiro uso: senha padrão + configurações iniciais */
const freshInstall = !getSetting('admin_hash');
if (freshInstall) {
  setSetting('admin_hash', hashPassword('admin123'));
  setSetting('app_name', 'Monitor de Unidades');
  setSetting('default_port', '80');
  setSetting('allow_write', '1');
  audit('sistema', 'instalacao', 'Banco criado com senha padrão');
}
/* Novas chaves padrão (bancos criados antes destas funções) */
for (const [k, v] of Object.entries({
  sampler_enabled: '1',
  sampler_interval: '120',
  alerts_enabled: '0',
  webhook_url: '',
  digest_enabled: '1',
  digest_time: '17:00',
})) {
  if (!getSetting(k)) setSetting(k, v);
}

/* ---------------------------- Abas / Categorias ------------------------- */
function listCategories() {
  return db.prepare('SELECT key, label, icon, sort FROM categories ORDER BY sort, label COLLATE NOCASE').all();
}
function categoryKeys() {
  return listCategories().map(c => c.key);
}
function validCategory(key) {
  return !!db.prepare('SELECT 1 FROM categories WHERE key = ?').get(String(key || ''));
}
function categoryLabel(key) {
  const row = db.prepare('SELECT label FROM categories WHERE key = ?').get(String(key || ''));
  return row ? row.label : String(key || '');
}
function fallbackCategory() {
  const keys = categoryKeys();
  return keys.includes('sistemas') ? 'sistemas' : (keys[0] || 'sistemas');
}
function categorySlug(label) {
  const s = String(label || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return s || 'aba';
}
function seedCategories() {
  const ts = nowIso();
  const exists = db.prepare('SELECT 1 FROM categories WHERE key = ?');
  const insert = db.prepare(`INSERT INTO categories (key, label, icon, sort, created_at, updated_at)
                             VALUES (?, ?, ?, ?, ?, ?)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    DEFAULT_CATEGORIES.forEach(c => {
      if (!exists.get(c.key)) insert.run(c.key, c.label, c.icon, c.sort, ts, ts);
    });
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw e;
  }
}
/* Só semeia uma vez: abas padrão apagadas pelo administrador não voltam. */
if (getSetting('categories_seeded') !== '1') {
  seedCategories();
  setSetting('categories_seeded', '1');
}

/* Base inicial: um banco vazio (primeira execução em outro computador)
   recebe as unidades de Caieiras automaticamente. Usa uma marca em
   settings para não repovoar caso o administrador apague tudo de propósito. */
function seedBaseIfEmpty() {
  try {
    if (getSetting('base_seeded') === '1') return 0;
    if (countUnits() > 0) { setSetting('base_seeded', '1'); return 0; }
    const base = require('../app/base-caieiras.js');
    if (!Array.isArray(base) || !base.length) return 0;
    const now = nowIso();
    const insert = db.prepare(`
      INSERT INTO units (id, name, category, note, phone, address, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const exists = db.prepare('SELECT 1 FROM units WHERE category = ? AND name = ? COLLATE NOCASE');
    let added = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      base.forEach((entry, index) => {
        const name = String(entry.name || '').trim();
        if (!name) return;
        const category = validCategory(entry.category) ? entry.category : fallbackCategory();
        if (exists.get(category, name)) return;
        insert.run(
          `unit_caieiras_${String(index + 1).padStart(3, '0')}`,
          name,
          category,
          String(entry.note || '').trim(),
          String(entry.phone || '').trim(),
          String(entry.address || '').trim(),
          now,
          now
        );
        added++;
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    setSetting('base_seeded', '1');
    audit('sistema', 'base_inicial', `${added} unidades carregadas sem IP`);
    return added;
  } catch (e) {
    console.warn('[banco] Falha ao carregar a base inicial:', e.message);
    return 0;
  }
}
const seedCount = seedBaseIfEmpty();
if (seedCount) console.log(`[banco] Base inicial carregada: ${seedCount} unidades de Caieiras.`);


/* ------------------ Histórico, incidentes e coletor --------------------- */
const runtime = new Map(); // ip_id -> { fails, firstFail, incidentId }

function rt(id) {
  if (!runtime.has(id)) runtime.set(id, { fails: 0, firstFail: 0, incidentId: null });
  return runtime.get(id);
}
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}min`;
}
const ALLOW_PRIVATE_WEBHOOKS = process.env.MONITOR_ALLOW_PRIVATE_WEBHOOKS === '1';
/* Aceita só http/https público, sem credenciais. Evita SSRF para
   localhost, rede interna e endpoints de metadados da nuvem. */
function validWebhookUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 500) return '';
  let u;
  try { u = new URL(s); } catch (_) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  if (!ALLOW_PRIVATE_WEBHOOKS) {
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' ||
        h === '::1' || h === '[::1]' || h === '169.254.169.254' || h === 'metadata.google.internal') return '';
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return '';
  }
  return u.toString();
}
function postWebhook(text) {
  const url = validWebhookUrl(getSetting('webhook_url', ''));
  if (!url) return Promise.resolve({ sent: false, status: 0 });
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: text, text }),
    signal: AbortSignal.timeout(6000),
  })
    .then(r => ({ sent: r.ok, status: r.status }))
    .catch(err => { console.warn('[webhook] falhou:', err.message); return { sent: false, status: 0 }; });
}
function sendAlert(text) {
  if (getSetting('alerts_enabled', '0') !== '1') return;
  postWebhook(text);
}
/* Se quase todos os IPs caírem juntos, provavelmente é a rede local/VPN — não abre incidente */
function networkDownLikely() {
  const total = countTargets();
  if (total < 5) return false;
  const since = Date.now() - 10 * 60 * 1000;
  const rows = db.prepare(`
    SELECT c.online FROM checks c
    JOIN (SELECT ip_id, MAX(ts_ms) AS m FROM checks WHERE ts_ms >= ? GROUP BY ip_id) t
      ON t.ip_id = c.ip_id AND t.m = c.ts_ms
  `).all(since);
  if (rows.length < Math.max(3, Math.ceil(total * 0.5))) return false;
  const offline = rows.filter(r => !r.online).length;
  return offline / rows.length >= 0.8;
}

function recordCheck(item, online, ms, ts, loss = null, via = null) {
  const lossNum = loss != null && Number.isFinite(Number(loss)) ? Number(loss) : null;
  const msNum = online && ms != null && Number.isFinite(Number(ms)) ? Number(ms) : null;
  db.prepare('INSERT INTO checks (ip_id, ts_ms, online, ms, loss, via) VALUES (?, ?, ?, ?, ?, ?)')
    .run(item.id, ts, online ? 1 : 0, ms, lossNum, via || null);
  // Resumo por hora: consultas de 7/30 dias não precisam varrer milhões de linhas.
  const hour = Math.floor(ts / 3600000) * 3600000;
  db.prepare(`
    INSERT INTO checks_hourly (ip_id, hour_ms, total, online, ms_sum, ms_n, loss_sum, loss_n)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?)
    ON CONFLICT(ip_id, hour_ms) DO UPDATE SET
      total    = total + 1,
      online   = online + excluded.online,
      ms_sum   = ms_sum + excluded.ms_sum,
      ms_n     = ms_n + excluded.ms_n,
      loss_sum = loss_sum + excluded.loss_sum,
      loss_n   = loss_n + excluded.loss_n
  `).run(
    item.id, hour, online ? 1 : 0,
    msNum == null ? 0 : msNum, msNum == null ? 0 : 1,
    lossNum == null ? 0 : lossNum, lossNum == null ? 0 : 1,
  );
  const st = rt(item.id);

  if (online) {
    st.fails = 0;
    st.firstFail = 0;
    if (st.incidentId) {
      const inc = db.prepare('SELECT started_ms FROM incidents WHERE id = ?').get(st.incidentId);
      db.prepare('UPDATE incidents SET ended_ms = ?, last_ms = ? WHERE id = ?').run(ts, ts, st.incidentId);
      const dur = ts - (inc ? inc.started_ms : ts);
      sendAlert(`✅ ${item.name} (${item.ip}) voltou ao ar — ficou ${fmtDur(dur)} fora do ar.`);
      audit('servidor', 'incidente_fechado', `${item.name} (${item.ip}) — ${fmtDur(dur)}`);
      st.incidentId = null;
    }
    return;
  }

  st.fails++;
  if (!st.firstFail) st.firstFail = ts;
  if (st.incidentId) {
    db.prepare('UPDATE incidents SET last_ms = ? WHERE id = ?').run(ts, st.incidentId);
    return;
  }
  // Só abre incidente após 2 falhas seguidas (evita falso positivo de 1 pacote)
  if (st.fails >= 2) {
    if (networkDownLikely()) {
      // Queda generalizada: provável perda de conectividade local, não 24 unidades caídas
      st.firstFail = ts;
      return;
    }
    const res = db.prepare('INSERT INTO incidents (ip_id, started_ms, last_ms) VALUES (?, ?, ?)')
      .run(item.id, st.firstFail, ts);
    st.incidentId = Number(res.lastInsertRowid);
    sendAlert(`🚨 ${item.name} (${item.ip}) está OFFLINE desde ${new Date(st.firstFail).toLocaleString('pt-BR')}.`);
    audit('servidor', 'incidente_aberto', `${item.name} (${item.ip})`);
  }
}

function probeTcp(ip, port, timeout = 1800) {
  return new Promise(resolve => {
    const started = Date.now();
    const socket = new net.Socket();
    let done = false;
    const finish = (online) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ online, ms: online ? Math.max(1, Date.now() - started) : null, loss: online ? 0 : null, via: 'tcp' });
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, ip);
  });
}

/* Executa tarefas em paralelo com um limite (evita abrir 100 processos ping). */
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const workers = Array.from({ length: size }, async () => {
    while (true) {
      const index = next++;
      if (index >= list.length) return;
      out[index] = await fn(list[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/* ICMP nativo: usa o ping do próprio sistema, sem PowerShell e sem instalar nada.
   Retorna latência média, perda de pacotes e quantidade de respostas. */
function pingHost(ip, timeout = 1500) {
  const wait = Math.min(5000, Math.max(300, Number(timeout) || 1500));
  const count = 2;
  const args = process.platform === 'win32'
    ? ['-n', String(count), '-w', String(wait), ip]
    : ['-c', String(count), '-W', String(Math.max(1, Math.ceil(wait / 1000))), ip];
  return new Promise(resolve => {
    execFile('ping', args, {
      timeout: wait * count + 1500,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    }, (error, stdout) => {
      const result = parsePingOutput(stdout, count, !!error);
      resolve({ ...result, via: 'icmp' });
    });
  });
}

/* SMTP: prova que o serviço de e-mail está de pé sem enviar mensagem.
   Lê o banner (220), envia EHLO e espera a resposta. Na porta 465 usa TLS.
   Qualquer resposta SMTP válida (2xx, 4xx ou 5xx) conta como serviço online. */
function probeSmtp(ip, port, timeout = 2000) {
  const wait = Math.min(8000, Math.max(500, Number(timeout) || 2000));
  const secure = Number(port) === 465;
  return new Promise(resolve => {
    const started = Date.now();
    let socket;
    try {
      socket = secure
        ? tls.connect({ host: ip, port: Number(port), rejectUnauthorized: false })
        : net.connect({ host: ip, port: Number(port) });
    } catch (err) {
      return resolve({ online: false, ms: null, loss: null, via: 'smtp', error: err.message });
    }
    let done = false;
    let phase = 'greet';
    let greetedMs = null;
    let buffer = '';
    const finish = (online, error) => {
      if (done) return;
      done = true;
      try { socket.write('QUIT\r\n'); } catch (_) {}
      try { socket.destroy(); } catch (_) {}
      resolve({
        online,
        ms: online ? Math.max(1, greetedMs != null ? greetedMs : Date.now() - started) : null,
        loss: online ? 0 : null,
        via: 'smtp',
        ...(error ? { error } : {}),
      });
    };
    socket.setTimeout(wait);
    socket.once('timeout', () => finish(false, 'tempo esgotado'));
    socket.once('error', err => finish(false, (err && err.code) || 'erro de conexão'));
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      let idx;
      while (!done && (idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        const m = line.match(/^(\d{3})([ -])(.*)$/);
        if (!m) continue;
        const code = Number(m[1]);
        const more = m[2] === '-';
        if (phase === 'greet') {
          if (code < 200 || code > 599) return finish(false, `resposta SMTP inesperada: ${code}`);
          if (more) continue;                 // banner com várias linhas
          greetedMs = Date.now() - started;
          if (code >= 400) return finish(true); // o servidor respondeu, mesmo recusando
          phase = 'ehlo';
          try { socket.write('EHLO monitor.local\r\n'); } catch (_) { return finish(false); }
          continue;
        }
        if (more) continue;                   // resposta EHLO com várias linhas
        return finish(true);
      }
    });
  });
}

async function probeHost(ip, port, options = {}) {
  const method = ['auto', 'icmp', 'tcp', 'smtp'].includes(options.method) ? options.method : 'auto';
  const timeout = Math.min(5000, Math.max(300, Number(options.timeout) || 1500));
  if (method === 'smtp') return probeSmtp(ip, port, timeout);
  if (method === 'icmp') return pingHost(ip, timeout);
  const tcp = await probeTcp(ip, port, Math.min(1500, timeout));
  if (tcp.online || method === 'tcp') return tcp;
  return pingHost(ip, timeout);
}

/* ---------------------- Resumo diário / semanal ------------------------- */
function startOfDay(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function startOfWeek(ts = Date.now()) {
  const d = new Date(ts);
  const wd = (d.getDay() + 6) % 7; // segunda = 0
  d.setDate(d.getDate() - wd);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function dateKeyLocal(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Converte "AAAA-MM-DD" (data local) em milissegundos. `endOfDay` marca o
   fim do dia, para que o "até" inclua o dia inteiro. Retorna null quando
   o valor está vazio ou inválido. */
function parseReportDay(value, endOfDay = false) {
  const text = String(value == null ? '' : value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return endOfDay ? d.getTime() + 86399999 : d.getTime();
}

function dailyReport() {
  const now = Date.now();
  const today = startOfDay(now);
  const week = startOfWeek(now);
  const rows = db.prepare(`
    SELECT i.id, i.ip_id, i.started_ms, i.ended_ms,
           u.id AS unit_id, u.name AS unit_name, t.ip, t.port
    FROM incidents i
    LEFT JOIN unit_ips t ON t.id = i.ip_id
    LEFT JOIN units u ON u.id = t.unit_id
    WHERE i.started_ms >= ? OR i.ended_ms IS NULL
  `).all(week);

  const overlap = (r, from, to) => {
    const s = Math.max(r.started_ms, from);
    const e = Math.min(r.ended_ms || now, to);
    return Math.max(0, e - s);
  };

  const todayRows = rows.filter(r => r.started_ms >= today);
  const perItem = new Map();
  for (const r of todayRows) {
    const cur = perItem.get(r.ip_id) || {
      unitId: r.unit_id || '', name: r.unit_name || 'Unidade removida',
      ip: r.ip || '', port: r.port || 80, count: 0, open: 0, downMs: 0,
    };
    cur.count++;
    if (!r.ended_ms) cur.open++;
    cur.downMs += overlap(r, today, now);
    perItem.set(r.ip_id, cur);
  }
  const items = [...perItem.values()].sort((a, b) => b.count - a.count || b.downMs - a.downMs);

  return {
    generatedAt: nowIso(),
    date: dateKeyLocal(now),
    today: {
      count: todayRows.length,
      units: new Set(todayRows.map(r => r.unit_id).filter(Boolean)).size,
      open: todayRows.filter(r => !r.ended_ms).length,
      downMs: rows.reduce((acc, r) => acc + overlap(r, today, now), 0),
      items,
    },
    week: {
      start: week,
      count: rows.length,
      units: new Set(rows.map(r => r.unit_id).filter(Boolean)).size,
    },
    openNow: rows.filter(r => !r.ended_ms).length,
  };
}

/* Relatório de quedas e disponibilidade por unidade. Aceita "últimos N
   dias" (days) ou uma janela explícita (fromMs/toMs). O intervalo é
   recortado: uma queda que começou antes do início do período entra
   apenas pelo tempo em que esteve fora dentro do período. A
   disponibilidade usa o resumo horário (checks_hourly), mantido por mais
   tempo que as amostras cruas. */
function outageReport(days = 0, fromMs = null, toMs = null, unitId = null, category = null) {
  const now = Date.now();
  const hasFrom = Number.isFinite(fromMs);
  const hasTo = Number.isFinite(toMs);
  const custom = hasFrom || hasTo;
  let since = hasFrom ? fromMs : (days > 0 ? now - days * 86400000 : 0);
  let until = hasTo ? toMs : now;
  if (until < since) { const swap = since; since = until; until = swap; }
  const windowMs = Math.max(0, until - since);

  // Filtros opcionais: uma unidade ou um bloco (categoria) inteiro.
  const scopeConds = [];
  const scopeArgs = [];
  if (unitId) { scopeConds.push('t.unit_id = ?'); scopeArgs.push(unitId); }
  if (category) { scopeConds.push('u.category = ?'); scopeArgs.push(category); }
  const filter = scopeConds.length ? ' AND ' + scopeConds.join(' AND ') : '';

  // Incidentes com qualquer sobreposição com a janela.
  const rows = db.prepare(`
    SELECT i.ip_id, i.started_ms, i.ended_ms,
           t.ip, t.port, t.label, t.unit_id
    FROM incidents i
    JOIN unit_ips t ON t.id = i.ip_id
    JOIN units u ON u.id = t.unit_id
    WHERE i.started_ms <= ? AND (i.ended_ms IS NULL OR i.ended_ms >= ?)${filter}
    ORDER BY i.started_ms ASC
  `).all(until, since, ...scopeArgs);

  // Disponibilidade: amostras horárias dentro da janela.
  const hourly = db.prepare(`
    SELECT h.ip_id, t.unit_id,
           COUNT(*) AS hours, SUM(h.total) AS total, SUM(h.online) AS online
    FROM checks_hourly h
    JOIN unit_ips t ON t.id = h.ip_id
    JOIN units u ON u.id = t.unit_id
    WHERE h.hour_ms >= ? AND h.hour_ms <= ?${filter}
    GROUP BY h.ip_id, t.unit_id
  `).all(since, until, ...scopeArgs);

  let units;
  if (unitId) {
    units = db.prepare('SELECT id, name, category FROM units WHERE id = ?').all(unitId);
  } else if (category) {
    units = db.prepare('SELECT id, name, category FROM units WHERE category = ? ORDER BY name COLLATE NOCASE').all(category);
  } else {
    units = db.prepare('SELECT id, name, category FROM units ORDER BY name COLLATE NOCASE').all();
  }
  const ipRows = new Map(db.prepare('SELECT id, unit_id, ip, port, label FROM unit_ips').all()
    .map(r => [r.id, r]));

  const items = units.map(u => ({
    unitId: u.id, name: u.name, category: u.category,
    count: 0, open: 0, downMs: 0, firstAt: null, lastAt: null, ips: [],
    checks: 0, onlineChecks: 0, uptimePct: null, onlineMs: null, measuredMs: null,
    events: [], eventsTotal: 0, eventsTruncated: false,
  }));
  const byId = new Map(items.map(i => [i.unitId, i]));
  const ipStats = new Map();
  const unitHours = new Map();
  const MAX_EVENTS_PER_UNIT = 200;
  const MAX_EVENTS_TOTAL = 4000;
  let eventsKept = 0;

  for (const h of hourly) {
    const stats = {
      hours: Number(h.hours) || 0,
      total: Number(h.total) || 0,
      online: Number(h.online) || 0,
    };
    stats.uptimePct = stats.total > 0 ? (stats.online / stats.total) * 100 : null;
    stats.measuredMs = Math.min(stats.hours * 3600000, windowMs > 0 ? windowMs : Infinity);
    stats.onlineMs = stats.uptimePct != null ? Math.round((stats.uptimePct / 100) * stats.measuredMs) : null;
    ipStats.set(h.ip_id, stats);

    const unit = byId.get(h.unit_id);
    if (!unit) continue;
    unit.checks += stats.total;
    unit.onlineChecks += stats.online;
    unitHours.set(unit.unitId, Math.max(unitHours.get(unit.unitId) || 0, stats.hours));
  }

  for (const unit of items) {
    if (unit.checks > 0) {
      unit.uptimePct = (unit.onlineChecks / unit.checks) * 100;
      const hours = unitHours.get(unit.unitId) || 0;
      unit.measuredMs = Math.min(hours * 3600000, windowMs > 0 ? windowMs : Infinity);
      unit.onlineMs = Math.round((unit.uptimePct / 100) * unit.measuredMs);
    }
  }

  const ipMaps = new Map();
  for (const r of rows) {
    const unit = byId.get(r.unit_id);
    if (!unit) continue; // unidade removida não entra no relatório

    const start = Math.max(r.started_ms, since);
    const end = Math.min(r.ended_ms || until, until);
    const dur = Math.max(0, end - start);
    unit.count++;
    unit.downMs += dur;
    if (!r.ended_ms) unit.open++;
    if (unit.firstAt == null || r.started_ms < unit.firstAt) unit.firstAt = r.started_ms;
    if (unit.lastAt == null || r.started_ms > unit.lastAt) unit.lastAt = r.started_ms;

    let m = ipMaps.get(unit.unitId);
    if (!m) { m = new Map(); ipMaps.set(unit.unitId, m); }
    let ip = m.get(r.ip_id);
    if (!ip) {
      const st = ipStats.get(r.ip_id);
      ip = {
        ip: r.ip || '', port: r.port || 80, label: r.label || '',
        count: 0, open: 0, downMs: 0, lastAt: null,
        checks: st ? st.total : 0,
        onlineChecks: st ? st.online : 0,
        uptimePct: st ? st.uptimePct : null,
        onlineMs: st ? st.onlineMs : null,
        measuredMs: st ? st.measuredMs : null,
      };
      m.set(r.ip_id, ip);
    }
    ip.count++;
    ip.downMs += dur;
    if (!r.ended_ms) ip.open++;
    if (ip.lastAt == null || r.started_ms > ip.lastAt) ip.lastAt = r.started_ms;

    unit.eventsTotal++;
    if (unit.events.length < MAX_EVENTS_PER_UNIT && eventsKept < MAX_EVENTS_TOTAL) {
      unit.events.push({
        ip: r.ip || '', port: r.port || 80, label: r.label || '',
        startedMs: r.started_ms, endedMs: r.ended_ms || null,
        open: !r.ended_ms, durationMs: dur,
      });
      eventsKept++;
    } else {
      unit.eventsTruncated = true;
    }
  }

  // IPs sem nenhuma queda no período também aparecem, com a disponibilidade.
  for (const unit of items) {
    const m = ipMaps.get(unit.unitId) || new Map();
    ipMaps.set(unit.unitId, m);
    for (const [ipId, st] of ipStats) {
      if (m.has(ipId)) continue;
      const row = ipRows.get(ipId);
      if (!row || row.unit_id !== unit.unitId) continue;
      m.set(ipId, {
        ip: row.ip || '', port: row.port || 80, label: row.label || '',
        count: 0, open: 0, downMs: 0, lastAt: null,
        checks: st.total, onlineChecks: st.online, uptimePct: st.uptimePct,
        onlineMs: st.onlineMs, measuredMs: st.measuredMs,
      });
    }
    unit.ips = [...m.values()].sort((a, b) => b.count - a.count || b.downMs - a.downMs);
    unit.events.sort((a, b) => b.startedMs - a.startedMs);
  }

  items.sort((a, b) => b.count - a.count || b.downMs - a.downMs || a.name.localeCompare(b.name, 'pt-BR'));

  // O relatório mostra apenas unidades com queda (inclui as em aberto agora).
  // As demais entram só como resumo no rodapé, para não poluir a lista.
  const allItems = items;
  const activeItems = allItems.filter(u => u.count > 0);

  const totals = allItems.reduce((acc, u) => {
    acc.incidents += u.count;
    acc.open += u.open;
    acc.downMs += u.downMs;
    acc.checks += u.checks;
    acc.onlineChecks += u.onlineChecks;
    if (u.count > 0) acc.unitsWithFalls++;
    return acc;
  }, { units: allItems.length, unitsWithFalls: 0, incidents: 0, open: 0, downMs: 0, checks: 0, onlineChecks: 0 });
  totals.uptimePct = totals.checks > 0 ? (totals.onlineChecks / totals.checks) * 100 : null;

  const quiet = allItems.filter(u => u.count === 0);
  const quietChecks = quiet.reduce((n, u) => n + u.checks, 0);
  const quietOnline = quiet.reduce((n, u) => n + u.onlineChecks, 0);
  totals.quietUnits = quiet.length;
  totals.quietUptimePct = quietChecks > 0 ? (quietOnline / quietChecks) * 100 : null;

  return {
    ok: true,
    generatedAt: nowIso(),
    generatedMs: now,
    days,
    custom,
    unitId: unitId || null,
    unitName: units.length === 1 && unitId ? units[0].name : null,
    category: category || null,
    categoryLabel: category ? categoryLabel(category) : null,
    since: since > 0 ? since : null,
    until,
    windowMs: since > 0 ? windowMs : null,
    totals,
    items: activeItems,
  };
}

function digestText(rep, appName) {
  const d = rep.today;
  const when = new Date(rep.generatedAt).toLocaleDateString('pt-BR');
  const linhas = [
    `📊 ${appName} — resumo de ${when}`,
    `Quedas hoje: ${d.count}${d.units ? ` (${d.units} unidade(s))` : ''}`,
    `Tempo fora do ar hoje: ${fmtDur(d.downMs)}`,
    `Semana até agora: ${rep.week.count} queda(s)`,
  ];
  if (rep.openNow) linhas.push(`⚠️ ${rep.openNow} IP(s) offline neste momento`);
  return linhas.join('\n');
}

async function sendDigestNow(reason = 'manual') {
  const rep = dailyReport();
  const res = await postWebhook(digestText(rep, getSetting('app_name', 'Monitor de Unidades')));
  audit('servidor', 'resumo_diario', `${reason}: hoje=${rep.today.count}, semana=${rep.week.count}`);
  return { report: rep, webhook: res };
}

/* Envia automaticamente no horário configurado (padrão 17:00) */
function maybeSendDigest() {
  if (getSetting('digest_enabled', '0') !== '1') return;
  const target = getSetting('digest_time', '17:00');
  const now = new Date();
  const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (cur !== target) return;
  const today = dateKeyLocal(now.getTime());
  if (getSetting('digest_last', '') === today) return;
  setSetting('digest_last', today);
  sendDigestNow('agendado').catch(() => {});
}
setInterval(maybeSendDigest, 30 * 1000).unref();

function samplerEnabled() { return getSetting('sampler_enabled', '1') === '1'; }
function samplerSeconds() {
  const n = Number(getSetting('sampler_interval', '120')) || 120;
  return Math.min(3600, Math.max(30, n));
}

async function sampleAll() {
  if (!samplerEnabled()) return 0;
  const items = db.prepare(`
    SELECT t.id, t.ip, t.port, t.probe, u.name
    FROM unit_ips t JOIN units u ON u.id = t.unit_id
  `).all();
  if (!items.length) return 0;
  const started = Date.now();
  const parallelism = Math.min(24, Math.max(8, (os.cpus() || []).length * 2));
  const results = await mapLimit(items, parallelism, it => probeHost(it.ip, it.port, {
    method: it.probe || 'auto',
    timeout: it.probe === 'smtp' ? 4000 : 1500,
  }));
  const ts = Date.now();
  items.forEach((it, k) => {
    const r = results[k] || { online: false, ms: null, loss: 1, via: 'none' };
    recordCheck(it, r.online, r.ms, ts, r.loss, r.via);
  });
  SAMPLE_STATE.lastAt = ts;
  SAMPLE_STATE.lastCount = items.length;
  SAMPLE_STATE.lastDuration = ts - started;
  SAMPLE_STATE.lastOnline = results.filter(r => r && r.online).length;
  return items.length;
}

let samplerTimer = null;
function scheduleSampler() {
  clearTimeout(samplerTimer);
  if (!samplerEnabled()) return;
  samplerTimer = setTimeout(async () => {
    try { await sampleAll(); } catch (e) { console.warn('[coletor]', e.message); }
    scheduleSampler();
  }, samplerSeconds() * 1000);
  if (samplerTimer.unref) samplerTimer.unref();
}

/* Limpeza de histórico órfão (IPs removidos ou reimportados com id novo) */
try {
  const c0 = db.prepare('DELETE FROM checks_hourly WHERE ip_id NOT IN (SELECT id FROM unit_ips)').run().changes;
  const c1 = db.prepare('DELETE FROM checks WHERE ip_id NOT IN (SELECT id FROM unit_ips)').run().changes;
  const c2 = db.prepare('DELETE FROM incidents WHERE ip_id NOT IN (SELECT id FROM unit_ips)').run().changes;
  if (c0 || c1 || c2) console.log(`[limpeza] ${c1} amostra(s), ${c0} resumo(s) e ${c2} incidente(s) órfãos removidos`);
} catch (e) { console.warn('[limpeza]', e.message); }

/* Recupera incidentes que já estavam abertos antes de reiniciar o servidor */
db.prepare('SELECT id, ip_id FROM incidents WHERE ended_ms IS NULL').all().forEach(r => {
  runtime.set(r.ip_id, { fails: 2, firstFail: 0, incidentId: r.id });
});

/* ------------------------------ Sessões --------------------------------- */
const sessions = new Map(); // token -> { expires }
/* Sessões do painel: cookie HttpOnly próprio (psid), separado do admin. */
const panelSessions = new Map(); // token -> { username, role, expires, since, lastSeen }

function createSession() {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { expires: Date.now() + SESSION_MS });
  return token;
}
function getSession(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies.sid;
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) { sessions.delete(token); return null; }
  return { token, ...s };
}
function createPanelSession(username, role, remember) {
  const token = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  panelSessions.set(token, {
    username, role,
    expires: now + SESSION_MS,
    since: now,
    lastSeen: now,
    remember: !!remember,
  });
  return token;
}
function getPanelSession(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies.psid;
  if (!token) return null;
  const s = panelSessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) { panelSessions.delete(token); return null; }
  /* Desativar/excluir o usuário encerra a sessão na hora; mudanças de perfil
     também passam a valer sem precisar esperar o próximo login. */
  const row = db.prepare('SELECT username, role, disabled FROM panel_users WHERE username = ?').get(s.username);
  if (!row || row.disabled) { panelSessions.delete(token); return null; }
  s.role = row.role;
  s.lastSeen = Date.now();
  return { token, ...s };
}
function requirePanelAdmin(req) {
  const s = getPanelSession(req);
  if (!s) return { ok: false, code: 401, error: 'Sessão expirada. Entre novamente no painel.' };
  if (s.role !== 'admin') return { ok: false, code: 403, error: 'Somente o administrador pode gerenciar usuários.' };
  return { ok: true, session: s };
}
function parseCookies(header) {
  const out = {};
  header.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

/* ------------------- Autorização de gravação (S1/S3) -------------------- */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function forwardedIp(req) {
  if (!TRUST_PROXY) return '';
  const raw = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return raw.replace(/^::ffff:/i, '');
}
function isLoopback(req) {
  const ip = TRUST_PROXY ? forwardedIp(req) : (req.socket.remoteAddress || '');
  return LOOPBACK.has(ip);
}
function clientIpOf(req) {
  return forwardedIp(req) || req.socket.remoteAddress || 'local';
}

/* Token Bearer para add-in/serviços em servidor central. Comparação em tempo
   constante para não vazar o segredo por diferença de tempo. */
function tokenAllowed(req) {
  if (!ADDIN_TOKEN) return false;
  const raw = String(req.headers.authorization || '');
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const got = Buffer.from(match[1].trim());
  const want = Buffer.from(ADDIN_TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/* Toda escrita passa por aqui: bloqueia CSRF (origem), respeita o modo
   somente leitura e exige sessão do admin quando a origem não é local.
   O painel na própria máquina continua funcionando sem login adicional. */
function writeGate(req) {
  if (getSetting('allow_write', '1') === '0') {
    return { ok: false, code: 403, error: 'Escrita desabilitada pelo administrador.' };
  }
  /* Token do add-in/serviço: autentica antes do CSRF porque não há cookie. */
  if (tokenAllowed(req)) return { ok: true };
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') {
    return { ok: false, code: 403, error: 'Requisição de outra origem bloqueada.' };
  }
  const origin = req.headers.origin;
  if (origin && !originAllowed(req)) {
    return { ok: false, code: 403, error: 'Origem não permitida.' };
  }
  if (getSession(req)) return { ok: true };
  /* Sessão do painel com perfil admin também vale para gravações na rede. */
  const panel = getPanelSession(req);
  if (panel && panel.role === 'admin') return { ok: true };
  if (TRUST_LOCAL && isLoopback(req)) return { ok: true };
  return { ok: false, code: 401, error: 'Gravação pela rede exige login no servidor. Entre no painel ou abra /admin.html.' };
}

/* --------------------------- Utilidades HTTP ---------------------------- */
function json(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return false;
  if (EXTRA_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    const host = String(req.headers.host || '').toLowerCase();
    if (host && u.host.toLowerCase() === host) return true;
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && ['8787', '8788', '3000'].includes(port)) return true;
  } catch (_) { /* origem inválida */ }
  return false;
}
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && originAllowed(req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Monitor-Write');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}
function securityHeaders(res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self'; connect-src 'self' http://127.0.0.1:8788 http://localhost:8788; " +
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
}
function cookieSecure(req) {
  return SECURE_COOKIES || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
}
/* Cookie da sessão do painel. "Manter conectado" ganha Max-Age; sem ele o
   cookie dura só enquanto a aba/navegador estiver aberto. */
function panelCookieHeader(req, token, remember, clear = false) {
  const secure = cookieSecure(req) ? '; Secure' : '';
  if (clear) return `psid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
  const max = remember ? `; Max-Age=${SESSION_MS / 1000}` : '';
  return `psid=${token}; HttpOnly; SameSite=Strict; Path=/${max}${secure}`;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', c => {
      if (tooBig) return; // drena sem guardar
      size += c.length;
      if (size > MAX_BODY) {
        tooBig = true;
        chunks.length = 0;
        const err = new Error('Corpo grande demais (limite de 10 MB).');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!tooBig) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch (_) {
    const err = new Error('JSON inválido.');
    err.status = 400;
    throw err;
  }
}

/* ------------------------------ Validação ------------------------------- */
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i;

function validTarget(value) {
  const s = String(value ?? '').trim();
  if (IPV4.test(s)) return s.split('.').every(p => Number(p) <= 255);
  if (/^[\d.]+$/.test(s)) return false; // parece IP, mas está fora da faixa
  return HOSTNAME.test(s);
}

function cleanText(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}
function validateUnit(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'Item inválido' };
  const name = cleanText(raw.name, 120);
  const category = validCategory(raw.category) ? raw.category : fallbackCategory();
  const note = cleanText(raw.note, 200);
  const phone = cleanText(raw.phone, 40);
  const address = cleanText(raw.address, 200);
  if (!name) return { error: 'Informe o nome da unidade.' };
  return { unit: { name, category, note, phone, address } };
}

function validateUnitIp(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'IP inválido' };
  const ip = cleanText(raw.ip, 120);
  if (!validTarget(ip)) return { error: `IP/host inválido: ${ip || '(vazio)'}` };
  const port = Number(raw.port) || 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Porta inválida.' };
  const label = cleanText(raw.label, 60);
  const rawProbe = cleanText(raw.probe, 12).toLowerCase();
  const probe = PROBE_MODES.includes(rawProbe) ? rawProbe : '';
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : '';
  return { target: { id, ip, port, label, probe } };
}

function targetJson(r) {
  return {
    id: r.id, ip: r.ip, port: r.port, label: r.label || '',
    probe: r.probe || '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function getUnit(id) {
  const u = db.prepare('SELECT * FROM units WHERE id = ?').get(id);
  if (!u) return null;
  const ips = db.prepare('SELECT * FROM unit_ips WHERE unit_id = ? ORDER BY ip').all(id).map(targetJson);
  return {
    id: u.id, name: u.name, category: u.category, note: u.note,
    phone: u.phone, address: u.address,
    createdAt: u.created_at, updatedAt: u.updated_at,
    ips,
    ip: ips[0] ? ips[0].ip : '',
    port: ips[0] ? ips[0].port : 80,
  };
}

function listUnits() {
  const units = db.prepare('SELECT * FROM units ORDER BY category, name COLLATE NOCASE').all();
  const rows = db.prepare('SELECT * FROM unit_ips ORDER BY ip').all();
  const byUnit = new Map();
  rows.forEach(r => {
    if (!byUnit.has(r.unit_id)) byUnit.set(r.unit_id, []);
    byUnit.get(r.unit_id).push(targetJson(r));
  });
  return units.map(u => {
    const ips = byUnit.get(u.id) || [];
    return {
      id: u.id, name: u.name, category: u.category, note: u.note,
      phone: u.phone, address: u.address,
      createdAt: u.created_at, updatedAt: u.updated_at,
      ips,
      ip: ips[0] ? ips[0].ip : '',
      port: ips[0] ? ips[0].port : 80,
    };
  });
}

function listTargets() {
  return db.prepare(`
    SELECT t.id, t.ip, t.port, t.label, t.unit_id, u.name, u.category
    FROM unit_ips t JOIN units u ON u.id = t.unit_id
    ORDER BY u.category, u.name COLLATE NOCASE, t.ip
  `).all().map(r => ({
    id: r.id, unitId: r.unit_id, name: r.name, ip: r.ip, port: r.port,
    label: r.label || '', category: r.category,
  }));
}

function countUnits() {
  return db.prepare('SELECT COUNT(*) AS c FROM units').get().c;
}
function countTargets() {
  return db.prepare('SELECT COUNT(*) AS c FROM unit_ips').get().c;
}

function targetOwner(ip) {
  return db.prepare(`
    SELECT t.id, t.unit_id, u.name
    FROM unit_ips t JOIN units u ON u.id = t.unit_id
    WHERE t.ip = ?
  `).get(ip);
}

function upsertUnit(unit, id, ips) {
  const ts = nowIso();
  let existing = id ? db.prepare('SELECT * FROM units WHERE id = ?').get(id) : null;
  if (!existing) {
    existing = db.prepare('SELECT * FROM units WHERE category = ? AND name = ? COLLATE NOCASE')
      .get(unit.category, unit.name);
  }

  let unitId;
  if (existing) {
    db.prepare(`UPDATE units SET name = ?, category = ?, note = ?, phone = ?, address = ?, updated_at = ? WHERE id = ?`)
      .run(unit.name, unit.category, unit.note, unit.phone, unit.address, ts, existing.id);
    unitId = existing.id;
  } else {
    unitId = id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : ('unit_' + crypto.randomBytes(8).toString('hex'));
    db.prepare(`INSERT INTO units (id, name, category, note, phone, address, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(unitId, unit.name, unit.category, unit.note, unit.phone, unit.address, ts, ts);
  }

  if (Array.isArray(ips)) {
    const current = db.prepare('SELECT * FROM unit_ips WHERE unit_id = ?').all(unitId);
    const incoming = [];
    const seen = new Set();
    for (const raw of ips) {
      const { target, error } = validateUnitIp(raw);
      if (error) throw new Error(error);
      if (seen.has(target.ip)) throw new Error(`O IP ${target.ip} foi informado mais de uma vez nesta unidade.`);
      seen.add(target.ip);
      const owner = targetOwner(target.ip);
      if (owner && owner.unit_id !== unitId) {
        throw new Error(`O IP ${target.ip} já está cadastrado na unidade "${owner.name}".`);
      }
      incoming.push(target);
    }

    const keep = new Set();
    for (const target of incoming) {
      let row = target.id ? current.find(c => c.id === target.id) : null;
      if (!row) row = current.find(c => c.ip === target.ip);
      if (row) {
        db.prepare('UPDATE unit_ips SET ip = ?, port = ?, label = ?, probe = ?, updated_at = ? WHERE id = ?')
          .run(target.ip, target.port, target.label, target.probe, ts, row.id);
        keep.add(row.id);
      } else {
        const wanted = target.id && !db.prepare('SELECT 1 FROM unit_ips WHERE id = ?').get(target.id) ? target.id : '';
        const newId = wanted || ('tip_' + crypto.randomBytes(8).toString('hex'));
        db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(newId, unitId, target.ip, target.port, target.label, target.probe, ts, ts);
        keep.add(newId);
      }
    }

    for (const row of current) {
      if (keep.has(row.id)) continue;
      db.prepare('DELETE FROM unit_ips WHERE id = ?').run(row.id);
      db.prepare('DELETE FROM checks WHERE ip_id = ?').run(row.id);
      db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(row.id);
      runtime.delete(row.id);
    }
  }

  return { id: unitId, created: !existing };
}

/* --------------------------- Limite de login ---------------------------- */
const attempts = new Map(); // ip -> { count, until }
function loginBlocked(ip) {
  const a = attempts.get(ip);
  if (!a) return false;
  if (a.until < Date.now()) { attempts.delete(ip); return false; }
  return a.count >= 8;
}
function registerFail(ip) {
  const a = attempts.get(ip) || { count: 0, until: Date.now() + 10 * 60 * 1000 };
  a.count++;
  a.until = Date.now() + 10 * 60 * 1000;
  attempts.set(ip, a);
}

/* Limite do login do painel: por IP, sem bloquear outros computadores. */
const panelAttempts = new Map(); // ip -> { count, until }
const PANEL_MAX_FAILS = 5;
const PANEL_LOCK_MS = 60 * 1000;
function panelLoginBlocked(key) {
  const a = panelAttempts.get(key);
  if (!a) return false;
  if (a.until < Date.now()) { panelAttempts.delete(key); return false; }
  return a.count >= PANEL_MAX_FAILS;
}
function panelRegisterFail(key) {
  const a = panelAttempts.get(key) || { count: 0, until: Date.now() + PANEL_LOCK_MS };
  a.count++;
  a.until = Date.now() + PANEL_LOCK_MS;
  panelAttempts.set(key, a);
}

/* ----------------------- Domínio (Active Directory) --------------------- */
/* Consulta feita com o comando nativo `net user` (Windows), sem PowerShell.
   Funciona com a conta do usuário que executa o servidor, inclusive em domínio. */
const domainCache = new Map(); // conta -> { at, data }
const domainSearchCache = new Map(); // consulta -> { at, data }
const DOMAIN_CACHE_MS = 5 * 60 * 1000;
const DOMAIN_SEARCH_MS = 2 * 60 * 1000;
const domainRate = new Map(); // ip -> { count, until }

function localDomainInfo() {
  let osUser = '';
  try { osUser = os.userInfo().username; } catch (_) { /* ignora */ }
  const domain = process.env.USERDOMAIN || '';
  const dnsDomain = process.env.USERDNSDOMAIN || '';
  const user = process.env.USERNAME || osUser;
  const machine = os.hostname();
  const account = domain ? `${domain}\\${user}` : user;
  return {
    machine,
    domain,
    dnsDomain,
    user,
    account,
    upn: dnsDomain ? `${user}@${dnsDomain.toLowerCase()}` : '',
    domainJoined: !!dnsDomain || (!!domain && domain.toUpperCase() !== machine.toUpperCase()),
    platform: process.platform,
  };
}

function headerDomainUser(req) {
  const h = req.headers || {};
  const raw = h['x-remote-user'] || h['x-iis-windowsauthuser'] || h['remote-user'] || h['x-forwarded-user'] || '';
  return String(raw || '').split(',')[0].trim().slice(0, 120);
}

/* Executa um comando nativo do Windows (net.exe) sem passar por PowerShell. */
function runNet(args, timeout = 15000) {
  const line = 'chcp 65001>nul & net ' + args.map(a => {
    const s = String(a);
    return /^[A-Za-z0-9._$@/-]+$/.test(s) ? s : `"${s.replace(/"/g, '')}"`;
  }).join(' ');
  return new Promise(resolve => {
    execFile('cmd.exe', ['/d', '/s', '/c', line], {
      timeout,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'buffer',
    }, (error, stdout, stderr) => {
      const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || ''));
      let text = buf.toString('utf8');
      if (text.includes('\uFFFD')) {
        try { text = new TextDecoder('ibm850').decode(buf); } catch (_) { /* mantém utf8 */ }
      }
      resolve({
        ok: !error,
        killed: !!(error && error.killed),
        text,
        stderr: String(stderr || ''),
      });
    });
  });
}

/* Consulta LDAP (opcional). Usa o utilitário `ldapsearch`, presente no
   pacote ldap-utils (Linux) e no Windows com o cliente LDAP instalado.
   Se o utilitário não existir, o servidor cai no `net user`. */
function runLdapSearch(filter, limit = 12, timeout = 12000) {
  return new Promise(resolve => {
    const args = ['-x', '-H', LDAP_URL, '-b', LDAP_BASE, '-s', 'sub', '-l', '12', '-z', String(limit)];
    if (LDAP_BIND_DN) args.push('-D', LDAP_BIND_DN, '-w', LDAP_BIND_PASSWORD);
    args.push(filter, 'sAMAccountName', 'cn', 'displayName', 'mail', 'userPrincipalName', 'userAccountControl');
    execFile('ldapsearch', args, {
      timeout,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        missing: !!(error && (error.code === 'ENOENT' || error.errno === 'ENOENT')),
        killed: !!(error && error.killed),
        text: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

function ldapBaseInfo() {
  const domain = LDAP_DOMAIN || LDAP_BASE.split(',').filter(p => /^dc=/i.test(p)).map(p => p.slice(3)).join('.');
  return {
    domain,
    source: 'ldap',
    domainJoined: true,
  };
}

async function ldapUserCheck(account) {
  const raw = String(account || '').trim();
  let user = raw;
  if (user.includes('\\')) user = user.slice(user.lastIndexOf('\\') + 1);
  if (user.includes('@')) user = user.slice(0, user.indexOf('@'));
  if (!/^[A-Za-z0-9._$-]{1,80}$/.test(user)) {
    return { data: null, error: 'Conta do domínio inválida. Use DOMÍNIO\\usuario.' };
  }
  const filter = `(&(objectClass=user)(sAMAccountName=${escapeFilter(user)}))`;
  const out = await runLdapSearch(filter, 2);
  if (out.missing) return null; // sem ldapsearch: usa net user
  if (!out.text.trim() && out.ok === false) {
    return {
      data: null,
      error: out.killed
        ? 'A consulta ao LDAP demorou demais.'
        : `Não foi possível consultar o LDAP${out.stderr ? `: ${out.stderr.split(/\r?\n/)[0].slice(0, 160)}` : '.'}`,
    };
  }
  const info = ldapBaseInfo();
  const user0 = usersFromLdif(out.text)[0];
  if (!user0) {
    return {
      data: {
        ok: true, found: false, account: raw,
        domain: info.domain, source: 'ldap',
      },
    };
  }
  return {
    data: {
      ok: true,
      found: true,
      account: raw,
      domain: info.domain,
      source: 'ldap',
      sam: user0.sam,
      displayName: user0.displayName,
      mail: user0.mail,
      upn: user0.upn,
      disabled: user0.disabled,
    },
  };
}

async function ldapUserSearch(query) {
  const q = String(query || '').trim();
  if (!q) return { data: { ok: true, items: [], domain: ldapBaseInfo().domain, source: 'ldap' } };
  const escaped = escapeFilter(q);
  const filter = `(&(objectClass=user)(|(sAMAccountName=*${escaped}*)(displayName=*${escaped}*)(cn=*${escaped}*)(mail=*${escaped}*)))`;
  const out = await runLdapSearch(filter, 12, 15000);
  if (out.missing) return null; // sem ldapsearch: usa net user
  if (!out.text.trim() && out.ok === false) {
    return {
      data: null,
      error: out.killed
        ? 'A consulta ao LDAP demorou demais.'
        : `Não foi possível consultar o LDAP${out.stderr ? `: ${out.stderr.split(/\r?\n/)[0].slice(0, 160)}` : '.'}`,
    };
  }
  const info = ldapBaseInfo();
  const data = {
    ok: true,
    items: usersFromLdif(out.text).slice(0, 12).map(u => ({
      sam: u.sam,
      displayName: u.displayName,
      mail: u.mail,
      upn: u.upn,
    })),
    domain: info.domain,
    source: 'ldap',
  };
  return { data };
}

async function netUserCheck(account) {
  const info = localDomainInfo();
  const raw = String(account || '').trim();
  if (LDAP_ENABLED) {
    const ldap = await ldapUserCheck(raw);
    if (ldap) return ldap;
  }
  let user = raw;
  if (user.includes('\\')) user = user.slice(user.lastIndexOf('\\') + 1);
  if (user.includes('@')) user = user.slice(0, user.indexOf('@'));
  if (!/^[A-Za-z0-9._$-]{1,80}$/.test(user)) {
    return { data: null, error: 'Conta do domínio inválida. Use DOMÍNIO\\usuario.' };
  }
  const useDomain = info.domainJoined;
  const out = await runNet(['user', user, ...(useDomain ? ['/domain'] : [])], 12000);
  const parsed = parseNetUser(out.text);
  const notFound = /(n[aã]o (?:foi|p[oô]de)|could not be found|no such user|user name could not|unknown user|unable to find user)/i.test(out.text);
  if (!parsed.found && (notFound || out.ok === false)) {
    if (!out.text.trim()) {
      return {
        data: null,
        error: out.killed
          ? 'A consulta ao domínio demorou demais.'
          : 'Não foi possível consultar o domínio. Verifique se este computador está no domínio e se o controlador responde.',
      };
    }
    return {
      data: {
        ok: true, found: false, account: raw,
        domain: useDomain ? (info.domain || info.dnsDomain) : info.machine,
        source: useDomain ? 'domain' : 'local',
      },
    };
  }
  return {
    data: {
      ok: true,
      found: true,
      account: raw,
      domain: useDomain ? (info.domain || info.dnsDomain) : info.machine,
      source: useDomain ? 'domain' : 'local',
      sam: parsed.user || user,
      displayName: parsed.full || parsed.user || user,
      mail: '',
      upn: parsed.upn || (info.dnsDomain ? `${user}@${info.dnsDomain.toLowerCase()}` : ''),
      disabled: parsed.disabled,
    },
  };
}

async function netUserSearch(query) {
  const info = localDomainInfo();
  const useDomain = info.domainJoined;
  const cacheKey = (useDomain ? 'd:' : 'l:') + foldText(query);
  const cached = domainSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < DOMAIN_SEARCH_MS) return { data: cached.data };

  if (LDAP_ENABLED) {
    const ldap = await ldapUserSearch(query);
    if (ldap) {
      if (ldap.data) domainSearchCache.set(cacheKey, { at: Date.now(), data: ldap.data });
      return ldap;
    }
  }

  const out = await runNet(['user', ...(useDomain ? ['/domain'] : [])], 20000);
  if (!out.text.trim() && out.ok === false) {
    return {
      data: null,
      error: out.killed
        ? 'A consulta ao domínio demorou demais.'
        : 'Não foi possível listar as contas. Verifique se este computador está no domínio.',
    };
  }
  const q = foldText(query);
  const items = parseNetUserList(out.text)
    .filter(sam => foldText(sam).includes(q))
    .slice(0, 12)
    .map(sam => ({
      sam,
      displayName: sam,
      mail: '',
      upn: info.dnsDomain ? `${sam}@${info.dnsDomain.toLowerCase()}` : '',
    }));
  const data = {
    ok: true,
    items,
    domain: useDomain ? (info.domain || info.dnsDomain) : info.machine,
    source: useDomain ? 'domain' : 'local',
  };
  domainSearchCache.set(cacheKey, { at: Date.now(), data });
  return { data };
}


function domainRateBlocked(ip) {
  const now = Date.now();
  const entry = domainRate.get(ip);
  if (!entry || entry.until < now) {
    domainRate.set(ip, { count: 1, until: now + 60 * 1000 });
    return false;
  }
  entry.count++;
  return entry.count > 40;
}

/* Limite do endpoint de ping: o painel manda um lote por varredura. */
const pingRate = new Map();
function pingRateBlocked(ip) {
  const now = Date.now();
  const entry = pingRate.get(ip);
  if (!entry || entry.until < now) {
    pingRate.set(ip, { count: 1, until: now + 60 * 1000 });
    return false;
  }
  entry.count++;
  return entry.count > 80;
}

/* Evita que os mapas de limite cresçam para sempre com IPs distintos. */
const rateSweep = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (!v || v.until < now) attempts.delete(k);
  for (const [k, v] of panelAttempts) if (!v || v.until < now) panelAttempts.delete(k);
  for (const [k, v] of sessions) if (!v || v.expires < now) sessions.delete(k);
  for (const [k, v] of panelSessions) if (!v || v.expires < now) panelSessions.delete(k);
  for (const map of [domainRate, pingRate]) {
    for (const [k, v] of map) if (!v || v.until < now) map.delete(k);
  }
}, 10 * 60 * 1000);
if (rateSweep.unref) rateSweep.unref();

/* -------------------------------- API ----------------------------------- */
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const clientIp = clientIpOf(req);

  /* Escritas: CSRF + sessão (quando não é a própria máquina). Login/logout
     ficam de fora porque precisam funcionar justamente antes da sessão. */
  const AUTH_WRITES = new Set(['/api/admin/login', '/api/admin/logout', '/api/auth/login', '/api/auth/logout']);
  if (WRITE_METHODS.has(method) && !AUTH_WRITES.has(p)) {
    const gate = writeGate(req);
    if (!gate.ok) return json(res, gate.code, { ok: false, error: gate.error });
  }

  /* Público — health check mínimo para Docker/uptime externo. */
  if (p === '/api/health' && method === 'GET') {
    return json(res, 200, { ok: true, time: nowIso() });
  }

  /* Público (sem dados internos: caminho do banco, host, versões). */
  if (p === '/api/status' && method === 'GET') {
    return json(res, 200, {
      ok: true, version: VERSION, app: getSetting('app_name', 'Monitor de Unidades'),
      items: countUnits(), units: countUnits(), targets: countTargets(), time: nowIso(), db: true,
      dbMode: DB_INFO.mode, baseSeeded: getSetting('base_seeded', '') === '1',
      supervisor: process.env.MONITOR_SUPERVISOR !== '0',
      sampler: samplerEnabled(), samplerInterval: samplerSeconds(),
      samplerLast: SAMPLE_STATE.lastAt || null,
      samplerLastCount: SAMPLE_STATE.lastCount,
      samplerLastDuration: SAMPLE_STATE.lastDuration,
      samplerLastOnline: SAMPLE_STATE.lastOnline,
      uptime: Math.round(process.uptime()),
      startedAt: STARTED_AT,
      ping: { engine: 'native', icmp: true, tcp: true, smtp: true, concurrency: 20 },
    });
  }
  if ((p === '/api/ips' || p === '/api/units') && method === 'GET') {
    return json(res, 200, {
      ok: true, items: listUnits(),
      units: countUnits(), targets: countTargets(),
    });
  }
  if (p === '/api/categories' && method === 'GET') {
    return json(res, 200, { ok: true, items: listCategories() });
  }

  /* Ping nativo do servidor: TCP + ICMP + SMTP, em paralelo e com limite.
     Usado pelo painel, pelo modo TV e pelo add-in do Excel. */
  if (p === '/api/ping' && method === 'POST') {
    if (pingRateBlocked(clientIp)) return json(res, 429, { ok: false, error: 'Muitos pedidos de ping. Aguarde um minuto.' });
    const body = await readJson(req);
    const rawTargets = Array.isArray(body.targets) ? body.targets.slice(0, 300) : [];
    if (!rawTargets.length) return json(res, 400, { ok: false, error: 'Envie pelo menos um alvo.' });
    const method = ['auto', 'icmp', 'tcp', 'smtp'].includes(body.method) ? body.method : 'auto';
    const started = Date.now();
    /* Pela rede, só é permitido sondar IPs que já estão cadastrados.
       Isso impede que uma sessão (ou o add-in) vire um scanner interno.
       Na própria máquina (loopback confiável) o operador pode testar
       um IP novo antes de salvar. */
    const trustedLocal = (TRUST_LOCAL && isLoopback(req)) || tokenAllowed(req);
    let knownHosts = null;
    if (!trustedLocal) {
      knownHosts = new Set(
        db.prepare('SELECT ip FROM unit_ips').all().map(r => String(r.ip || '').trim().toLowerCase())
      );
    }
    const targets = rawTargets.map(t => {
      const ip = cleanText(t && t.ip, 120);
      const port = Number(t && t.port) || 80;
      const timeout = Math.min(5000, Math.max(300, Number(t && t.timeout) || 1500));
      const own = ['auto', 'tcp', 'icmp', 'smtp'].includes(t && t.method) ? t.method : '';
      const unknown = knownHosts && !knownHosts.has(ip.toLowerCase());
      return {
        ip, port, timeout, method: own || method,
        error: unknown ? 'Alvo não cadastrado' : (!validTarget(ip) ? 'IP/host inválido' : (!Number.isInteger(port) || port < 1 || port > 65535 ? 'Porta inválida' : '')),
      };
    });
    const results = await mapLimit(targets, 20, async t => {
      if (t.error) return { ip: t.ip, port: t.port, online: false, ms: null, loss: null, via: 'none', method: t.method, error: t.error };
      const r = await probeHost(t.ip, t.port, { method: t.method, timeout: t.timeout });
      return {
        ip: t.ip, port: t.port, method: t.method,
        online: !!r.online,
        ms: r.ms ?? null,
        loss: r.loss != null ? Math.round(r.loss * 1000) / 1000 : null,
        sent: r.sent ?? null,
        recv: r.recv ?? null,
        via: r.via || 'none',
        ...(r.error ? { error: r.error } : {}),
        checkedAt: Date.now(),
      };
    });
    return json(res, 200, {
      ok: true, engine: 'native', method, elapsed: Date.now() - started,
      results,
    });
  }

  /* --------------------- Domínio / Active Directory -------------------- */
  if (p === '/api/domain/whoami' && method === 'GET') {
    const local = localDomainInfo();
    if (LDAP_ENABLED) {
      const base = ldapBaseInfo();
      local.domain = base.domain;
      local.dnsDomain = base.domain;
      local.domainJoined = true;
      local.platform = 'ldap';
    }
    const clientAccount = headerDomainUser(req);
    return json(res, 200, {
      ok: true,
      ...local,
      clientAccount,
      source: clientAccount ? 'windows-auth' : 'servidor',
    });
  }

  if (p === '/api/domain/check' && method === 'POST') {
    if (domainRateBlocked(clientIp)) return json(res, 429, { ok: false, found: false, error: 'Muitas consultas ao domínio. Aguarde um minuto.' });
    if (process.platform !== 'win32' && !LDAP_ENABLED) return json(res, 200, { ok: false, found: false, error: 'Consulta ao domínio disponível apenas no Windows (ou configure MONITOR_LDAP_URL e MONITOR_LDAP_BASE).' });

    const body = await readJson(req);
    const account = String(body.account || '').replace(/\s+/g, '').slice(0, 120);
    if (!/^[A-Za-z0-9._-]{1,80}(?:\\[A-Za-z0-9._$-]{1,40}|@[A-Za-z0-9.-]{2,80})?$/.test(account)) {
      return json(res, 400, { ok: false, found: false, error: 'Conta do domínio inválida. Use DOMÍNIO\\usuario.' });
    }

    const cacheKey = account.toLowerCase();
    const cached = domainCache.get(cacheKey);
    if (cached && Date.now() - cached.at < DOMAIN_CACHE_MS) return json(res, 200, cached.data);

    const { data, error } = await netUserCheck(account);
    if (!data) return json(res, 200, { ok: false, found: false, account, error: error || 'Não foi possível consultar o domínio.' });
    if (data.ok) domainCache.set(cacheKey, { at: Date.now(), data });
    return json(res, 200, data);
  }

  if (p === '/api/domain/search' && method === 'GET') {
    if (domainRateBlocked(clientIp)) return json(res, 429, { ok: false, items: [], error: 'Muitas consultas ao domínio. Aguarde um minuto.' });
    if (process.platform !== 'win32' && !LDAP_ENABLED) return json(res, 200, { ok: false, items: [], error: 'Consulta ao domínio disponível apenas no Windows (ou configure MONITOR_LDAP_URL e MONITOR_LDAP_BASE).' });

    const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
    if (q.length < 2) return json(res, 200, { ok: true, items: [], domain: localDomainInfo().domain });

    const { data, error } = await netUserSearch(q);
    if (!data) return json(res, 200, { ok: false, items: [], error: error || 'Não foi possível consultar o domínio.' });
    return json(res, 200, data);
  }
  if (p === '/api/ips' && method === 'POST') {
    if (getSetting('allow_write', '1') === '0') return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req);
    const { unit, error } = validateUnit(body);
    if (error) return json(res, 400, { ok: false, error });
    try {
      db.exec('BEGIN');
      const r = upsertUnit(unit, null, Array.isArray(body.ips) ? body.ips : []);
      db.exec('COMMIT');
      audit('painel', r.created ? 'unidade_criada' : 'unidade_atualizada', unit.name);
      return json(res, r.created ? 201 : 200, { ok: true, id: r.id, item: getUnit(r.id) });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      return json(res, 400, { ok: false, error: e.message });
    }
  }
  const mItem = p.match(/^\/api\/(?:ips|units)\/([A-Za-z0-9_-]+)$/);
  if (mItem && (method === 'PUT' || method === 'DELETE')) {
    if (getSetting('allow_write', '1') === '0') return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const row = db.prepare('SELECT * FROM units WHERE id = ?').get(mItem[1]);
    if (!row) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    if (method === 'DELETE') {
      const targets = db.prepare('SELECT id FROM unit_ips WHERE unit_id = ?').all(row.id);
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM units WHERE id = ?').run(row.id);
        for (const t of targets) {
          db.prepare('DELETE FROM checks WHERE ip_id = ?').run(t.id);
          db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(t.id);
          runtime.delete(t.id);
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        return json(res, 500, { ok: false, error: e.message });
      }
      audit('painel', 'unidade_excluida', row.name);
      return json(res, 200, { ok: true });
    }
    const body = await readJson(req);
    const { unit, error } = validateUnit(body);
    if (error) return json(res, 400, { ok: false, error });
    try {
      db.exec('BEGIN');
      const r = upsertUnit(unit, mItem[1], Array.isArray(body.ips) ? body.ips : undefined);
      db.exec('COMMIT');
      audit('painel', 'unidade_atualizada', unit.name);
      return json(res, 200, { ok: true, id: r.id, item: getUnit(r.id) });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  /* IPs individuais de uma unidade (usado pelo admin e pelo painel). */
  const mUnitIp = p.match(/^\/api\/units\/([A-Za-z0-9_-]+)\/ips$/);
  if (mUnitIp && method === 'POST') {
    if (getSetting('allow_write', '1') === '0') return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(mUnitIp[1]);
    if (!unit) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    const { target, error } = validateUnitIp(await readJson(req));
    if (error) return json(res, 400, { ok: false, error });
    const owner = targetOwner(target.ip);
    if (owner) {
      return json(res, 409, {
        ok: false,
        error: owner.unit_id === unit.id
          ? `O IP ${target.ip} já está cadastrado nesta unidade.`
          : `O IP ${target.ip} já está cadastrado na unidade "${owner.name}".`,
      });
    }
    const ts = nowIso();
    const id = 'tip_' + crypto.randomBytes(8).toString('hex');
    db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, unit.id, target.ip, target.port, target.label, target.probe, ts, ts);
    audit('painel', 'ip_adicionado', `${unit.name} (${target.ip})`);
    return json(res, 201, { ok: true, item: getUnit(unit.id) });
  }
  const mUnitIpId = p.match(/^\/api\/units\/([A-Za-z0-9_-]+)\/ips\/([A-Za-z0-9_-]+)$/);
  if (mUnitIpId && (method === 'PUT' || method === 'DELETE')) {
    if (getSetting('allow_write', '1') === '0') return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(mUnitIpId[1]);
    if (!unit) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    const row = db.prepare('SELECT * FROM unit_ips WHERE id = ? AND unit_id = ?').get(mUnitIpId[2], unit.id);
    if (!row) return json(res, 404, { ok: false, error: 'IP não encontrado nesta unidade.' });
    if (method === 'DELETE') {
      db.prepare('DELETE FROM unit_ips WHERE id = ?').run(row.id);
      db.prepare('DELETE FROM checks WHERE ip_id = ?').run(row.id);
      db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(row.id);
      runtime.delete(row.id);
      audit('painel', 'ip_excluido', `${unit.name} (${row.ip})`);
      return json(res, 200, { ok: true, item: getUnit(unit.id) });
    }
    const { target, error } = validateUnitIp(await readJson(req));
    if (error) return json(res, 400, { ok: false, error });
    const owner = targetOwner(target.ip);
    if (owner && owner.id !== row.id) {
      return json(res, 409, { ok: false, error: `O IP ${target.ip} já está cadastrado na unidade "${owner.name}".` });
    }
    db.prepare('UPDATE unit_ips SET ip = ?, port = ?, label = ?, probe = ?, updated_at = ? WHERE id = ?')
      .run(target.ip, target.port, target.label, target.probe, nowIso(), row.id);
    audit('painel', 'ip_atualizado', `${unit.name} (${target.ip})`);
    return json(res, 200, { ok: true, item: getUnit(unit.id) });
  }

  if (p === '/api/ips/import' && method === 'POST') {
    if (getSetting('allow_write', '1') === '0') return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req);
    const items = Array.isArray(body.items) ? body.items : [];
    const mode = ['merge', 'replace', 'replace-ips'].includes(body.mode) ? body.mode : 'merge';
    let unitsAdded = 0, unitsUpdated = 0, ipsAdded = 0, ipsUpdated = 0, skipped = 0;
    const groups = new Map();

    for (const raw of items) {
      if (!raw || typeof raw !== 'object') { skipped++; continue; }
      const ip = cleanText(raw.ip, 120);
      const name = cleanText(raw.name, 120) || ip;
      if (!name) { skipped++; continue; }
      const category = validCategory(raw.category) ? raw.category : fallbackCategory();
      const key = category + '|' + foldText(name);
      let group = groups.get(key);
      if (!group) {
        group = {
          unit: {
            name, category,
            note: cleanText(raw.note, 200),
            phone: cleanText(raw.phone, 40),
            address: cleanText(raw.address, 200),
          },
          ips: [],
        };
        groups.set(key, group);
      } else {
        if (!group.unit.note) group.unit.note = cleanText(raw.note, 200);
        if (!group.unit.phone) group.unit.phone = cleanText(raw.phone, 40);
        if (!group.unit.address) group.unit.address = cleanText(raw.address, 200);
      }
      if (ip) {
        const port = Number(raw.port) || Number(getSetting('default_port', '80')) || 80;
        if (!validTarget(ip)) { skipped++; continue; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { skipped++; continue; }
        const rawProbe = cleanText(raw.probe, 12).toLowerCase();
        group.ips.push({
          ip, port, label: cleanText(raw.label, 60),
          probe: PROBE_MODES.includes(rawProbe) ? rawProbe : '',
        });
      }
    }

    db.exec('BEGIN');
    try {
      if (mode === 'replace') {
        db.exec('DELETE FROM checks');
        db.exec('DELETE FROM incidents');
        db.exec('DELETE FROM unit_ips');
        db.exec('DELETE FROM units');
        runtime.clear();
      } else if (mode === 'replace-ips') {
        const cats = Array.isArray(body.categories)
          ? body.categories.filter(c => validCategory(c))
          : [...new Set([...groups.values()].map(g => g.unit.category))];
        for (const cat of cats) {
          const targets = db.prepare(`
            SELECT t.id FROM unit_ips t JOIN units u ON u.id = t.unit_id WHERE u.category = ?
          `).all(cat);
          for (const t of targets) {
            db.prepare('DELETE FROM checks WHERE ip_id = ?').run(t.id);
            db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(t.id);
            runtime.delete(t.id);
          }
          db.prepare('DELETE FROM unit_ips WHERE unit_id IN (SELECT id FROM units WHERE category = ?)').run(cat);
        }
      }

      for (const group of groups.values()) {
        const r = upsertUnit(group.unit, null, undefined);
        r.created ? unitsAdded++ : unitsUpdated++;
        for (const ip of group.ips) {
          const owner = targetOwner(ip.ip);
          if (owner && owner.unit_id !== r.id) { skipped++; continue; }
          if (owner) {
            db.prepare('UPDATE unit_ips SET port = ?, label = ?, probe = ?, updated_at = ? WHERE id = ?')
              .run(ip.port, ip.label, ip.probe, nowIso(), owner.id);
            ipsUpdated++;
          } else {
            db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
              .run('tip_' + crypto.randomBytes(8).toString('hex'), r.id, ip.ip, ip.port, ip.label, ip.probe, nowIso(), nowIso());
            ipsAdded++;
          }
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      return json(res, 500, { ok: false, error: 'Falha na importação: ' + e.message });
    }
    audit('admin', 'importacao', `${unitsAdded} unidade(s) nova(s), ${ipsAdded} IP(s) novo(s), modo ${mode}`);
    return json(res, 200, {
      ok: true, mode, added: unitsAdded, updated: unitsUpdated,
      unitsAdded, unitsUpdated, ipsAdded, ipsUpdated, skipped,
    });
  }
  if (p === '/api/checks' && method === 'POST') {
    if (getSetting('allow_write', '1') === '0') return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req);
    const samples = Array.isArray(body.samples) ? body.samples.slice(0, 500) : [];
    const now = Date.now();
    const find = db.prepare(`
      SELECT t.id, t.ip, t.port, u.name
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      WHERE t.id = ?
    `);
    let stored = 0;
    db.exec('BEGIN');
    try {
      for (const s of samples) {
        const id = typeof s.id === 'string' ? s.id.slice(0, 64) : '';
        const item = id ? find.get(id) : null;
        if (!item) continue;
        const ms = s.ms != null && Number.isFinite(Number(s.ms)) ? Math.max(0, Math.round(Number(s.ms))) : null;
        const loss = s.loss != null && Number.isFinite(Number(s.loss)) ? Math.min(1, Math.max(0, Number(s.loss))) : null;
        const via = ['tcp', 'icmp', 'smtp', 'http', 'none'].includes(s.via) ? s.via : null;
        recordCheck(item, !!s.online, ms, now, loss, via);
        stored++;
      }
      db.exec('COMMIT');
    } catch (_) {
      db.exec('ROLLBACK');
      return json(res, 500, { ok: false, error: 'Falha ao gravar o histórico.' });
    }
    return json(res, 200, { ok: true, stored, ts: now });
  }
  if (p === '/api/report/daily' && method === 'GET') {
    return json(res, 200, { ok: true, ...dailyReport() });
  }
  if (p === '/api/report/outages' && method === 'GET') {
    const days = Math.min(3650, Math.max(0, Number(url.searchParams.get('days')) || 0));
    const fromMs = parseReportDay(url.searchParams.get('from'), false);
    const toMs = parseReportDay(url.searchParams.get('to'), true);
    const unitRaw = String(url.searchParams.get('unit') || '').trim();
    const unitId = unitRaw && unitRaw.length <= 64 ? unitRaw : null;
    const catRaw = String(url.searchParams.get('cat') || '').trim();
    const category = catRaw && catRaw.length <= 64 ? catRaw : null;
    const hasRange = Number.isFinite(fromMs) || Number.isFinite(toMs);
    return json(res, 200, outageReport(hasRange ? 0 : days, fromMs, toMs, unitId, category));
  }
  if (p === '/api/incidents' && method === 'GET') {
    const hours = Math.min(8760, Math.max(1, Number(url.searchParams.get('hours')) || 168));
    const since = Date.now() - hours * 3600 * 1000;
    const rows = db.prepare(`
      SELECT i.id, i.ip_id, i.started_ms, i.last_ms, i.ended_ms,
             t.unit_id, t.ip, t.port, t.label, u.name
      FROM incidents i
      LEFT JOIN unit_ips t ON t.id = i.ip_id
      LEFT JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms >= ? OR i.ended_ms IS NULL
      ORDER BY i.started_ms DESC LIMIT 300
    `).all(since);
    const now = Date.now();
    const items = rows.map(r => ({
      id: r.id,
      ipId: r.ip_id,
      unitId: r.unit_id || '',
      name: r.name || 'Unidade removida',
      ip: r.ip || '',
      port: r.port || 80,
      label: r.label || '',
      started: r.started_ms,
      ended: r.ended_ms || null,
      last: r.last_ms,
      duration: (r.ended_ms || now) - r.started_ms,
      open: !r.ended_ms,
    }));
    return json(res, 200, {
      ok: true, hours,
      open: items.filter(i => i.open).length,
      total: items.length,
      items,
    });
  }
  if (p === '/api/history' && method === 'GET') {
    const hours = Math.min(720, Math.max(1, Number(url.searchParams.get('hours')) || 24));
    const buckets = Math.min(96, Math.max(12, Number(url.searchParams.get('buckets')) || 48));
    const since = Date.now() - hours * 3600 * 1000;
    const span = hours * 3600 * 1000;
    const targets = db.prepare(`
      SELECT t.id, t.ip, t.port, t.label, t.unit_id, u.name, u.category
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      ORDER BY u.category, u.name COLLATE NOCASE, t.ip
    `).all();
    // Até 48h vale ler cada amostra (buckets finos). Acima disso, o resumo
    // por hora evita trazer milhões de linhas para o JavaScript.
    const useHourly = hours > 48;
    const rows = useHourly
      ? db.prepare(`
          SELECT ip_id, hour_ms AS ts_ms, total, online, ms_sum, ms_n, loss_sum, loss_n
          FROM checks_hourly WHERE hour_ms >= ?
        `).all(Math.floor(since / 3600000) * 3600000)
      : db.prepare('SELECT ip_id, ts_ms, online, ms, loss FROM checks WHERE ts_ms >= ?').all(since);
    const lastRows = db.prepare(`
      SELECT c.ip_id, c.online, c.ms, c.loss, c.via, c.ts_ms FROM checks c
      JOIN (SELECT ip_id, MAX(ts_ms) AS m FROM checks GROUP BY ip_id) t
        ON t.ip_id = c.ip_id AND t.m = c.ts_ms
    `).all();
    const lastMap = new Map(lastRows.map(r => [r.ip_id, r]));

    const map = new Map();
    for (const r of rows) {
      let g = map.get(r.ip_id);
      if (!g) {
        g = {
          total: 0, on: 0, last: 0,
          b: new Array(buckets).fill(0), n: new Array(buckets).fill(0),
          mb: new Array(buckets).fill(0), mn: new Array(buckets).fill(0),
          msSum: 0, msN: 0, lossSum: 0, lossN: 0,
        };
        map.set(r.ip_id, g);
      }
      let bi = Math.floor(((r.ts_ms - since) / span) * buckets);
      if (bi < 0) bi = 0;
      if (bi >= buckets) bi = buckets - 1;
      if (useHourly) {
        g.total += r.total;
        g.on += r.online;
        if (r.ts_ms > g.last) g.last = r.ts_ms;
        g.b[bi] += r.online * 100;
        g.n[bi] += r.total;
        g.msSum += r.ms_sum;
        g.msN += r.ms_n;
        g.mb[bi] += r.ms_sum;
        g.mn[bi] += r.ms_n;
        g.lossSum += r.loss_sum;
        g.lossN += r.loss_n;
      } else {
        g.total++;
        if (r.online) g.on++;
        if (r.ts_ms > g.last) g.last = r.ts_ms;
        g.b[bi] += r.online ? 100 : 0;
        g.n[bi]++;
        if (r.online && r.ms != null) {
          g.msSum += Number(r.ms);
          g.msN++;
          g.mb[bi] += Number(r.ms);
          g.mn[bi]++;
        }
        if (r.loss != null) {
          g.lossSum += Number(r.loss);
          g.lossN++;
        }
      }
    }

    const items = targets.map(ip => {
      const g = map.get(ip.id);
      const last = lastMap.get(ip.id);
      return {
        id: ip.id, unitId: ip.unit_id, name: ip.name, ip: ip.ip,
        port: ip.port, label: ip.label || '', category: ip.category,
        uptime: g && g.total ? Math.round((g.on / g.total) * 1000) / 10 : null,
        checks: g ? g.total : 0,
        last: last ? last.ts_ms : (g ? g.last : 0),
        lastOnline: last ? !!last.online : null,
        lastMs: last ? last.ms : null,
        lastLoss: last && last.loss != null ? Math.round(Number(last.loss) * 1000) / 10 : null,
        lastVia: last ? last.via : null,
        lastCheck: last ? last.ts_ms : 0,
        avgMs: g && g.msN ? Math.round(g.msSum / g.msN) : null,
        loss: g && g.lossN ? Math.round((g.lossSum / g.lossN) * 1000) / 10 : null,
        buckets: g ? g.b.map((v, i) => (g.n[i] ? Math.round(v / g.n[i]) : null)) : new Array(buckets).fill(null),
        msBuckets: g ? g.mb.map((v, i) => (g.mn[i] ? Math.round(v / g.mn[i]) : null)) : new Array(buckets).fill(null),
      };
    });

    let total = 0, on = 0, msSum = 0, msN = 0, lossSum = 0, lossN = 0;
    for (const g of map.values()) {
      total += g.total; on += g.on;
      msSum += g.msSum; msN += g.msN;
      lossSum += g.lossSum; lossN += g.lossN;
    }
    return json(res, 200, {
      ok: true, hours, buckets, since, generatedAt: nowIso(),
      overall: total ? Math.round((on / total) * 1000) / 10 : null,
      overallMs: msN ? Math.round(msSum / msN) : null,
      overallLoss: lossN ? Math.round((lossSum / lossN) * 1000) / 10 : null,
      checksTotal: total,
      unitsTotal: countUnits(),
      targetsTotal: targets.length,
      items,
    });
  }

  /* ---------------------- Autenticação do painel ---------------------- */
  /* Login real no servidor: o cookie psid é HttpOnly e a sessão é validada
     em cada requisição. O navegador não guarda mais senhas nem hashes. */
  if (p === '/api/auth/login' && method === 'POST') {
    if (req.headers.origin && !originAllowed(req)) return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    const body = await readJson(req);
    const login = cleanText(body.username, 80);
    const password = String(body.password ?? '');
    const remember = !!body.remember;
    if (!login || !password) return json(res, 400, { ok: false, error: 'Informe usuário e senha.' });
    const key = clientIp;
    if (panelLoginBlocked(key)) {
      return json(res, 429, { ok: false, error: 'Muitas tentativas. Aguarde um minuto e tente novamente.' });
    }
    const row = findPanelUser(login);
    const check = row ? checkPanelPassword(password, row.password_hash) : { ok: false, legacy: false };
    if (!row || row.disabled || !check.ok) {
      panelRegisterFail(key);
      audit(row ? row.username : login, 'painel_login_falhou', `IP ${clientIp}`);
      return json(res, 401, { ok: false, error: 'Usuário ou senha incorretos.' });
    }
    panelAttempts.delete(key);
    /* Reforça a senha antiga (sha256) para scrypt sem pedir nada ao usuário. */
    if (check.legacy) {
      db.prepare('UPDATE panel_users SET password_hash = ?, updated_at = ? WHERE username = ?')
        .run(hashPanelPassword(password), nowIso(), row.username);
    }
    db.prepare('UPDATE panel_users SET last_login_at = ? WHERE username = ?').run(nowIso(), row.username);
    const token = createPanelSession(row.username, row.role, remember);
    audit(row.username, 'painel_login', `IP ${clientIp}`);
    const fresh = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(row.username);
    return json(res, 200, {
      ok: true,
      user: sanitizePanelUser(fresh, row.username),
      expires: Date.now() + SESSION_MS,
    }, { 'Set-Cookie': panelCookieHeader(req, token, remember) });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const s = getPanelSession(req);
    if (s) { panelSessions.delete(s.token); audit(s.username, 'painel_logout', `IP ${clientIp}`); }
    return json(res, 200, { ok: true }, { 'Set-Cookie': panelCookieHeader(req, '', false, true) });
  }
  if (p === '/api/auth/me' && method === 'GET') {
    const s = getPanelSession(req);
    if (!s) return json(res, 200, { ok: true, authenticated: false });
    const row = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(s.username);
    if (!row) return json(res, 200, { ok: true, authenticated: false });
    return json(res, 200, {
      ok: true, authenticated: true,
      user: sanitizePanelUser(row, s.username),
      expires: s.expires,
    });
  }

  /* Gestão de usuários do painel: sempre exige sessão admin do painel,
     inclusive na própria máquina (não usa o TRUST_LOCAL). */
  if (p === '/api/auth/users' && method === 'GET') {
    const a = requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    return json(res, 200, { ok: true, items: listPanelUsers(a.session.username) });
  }
  if (p === '/api/auth/users' && method === 'POST') {
    const a = requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const body = await readJson(req);
    try {
      const name = cleanText(body.name, 60).replace(/\s+/g, ' ');
      if (name.length < 2) throw new Error('Informe o nome completo (mínimo 2 letras).');
      const username = panelSlug(body.username || name);
      if (!PANEL_USERNAME_RE.test(username)) {
        throw new Error('Usuário de acesso inválido. Use de 3 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.');
      }
      const role = body.role === 'admin' ? 'admin' : 'viewer';
      const password = String(body.password ?? '');
      if (password.length < 4) throw new Error('A senha precisa ter pelo menos 4 caracteres.');
      if (password.length > 128) throw new Error('A senha pode ter no máximo 128 caracteres.');
      if (db.prepare('SELECT 1 FROM panel_users WHERE username = ?').get(username)) {
        throw new Error(`O usuário "${username}" já existe.`);
      }
      const domain = cleanPanelDomain(body.domain);
      if (domain) {
        const norm = normalizePanelDomain(domain);
        const clash = db.prepare("SELECT username, domain FROM panel_users WHERE domain <> ''").all()
          .find(r => normalizePanelDomain(r.domain) === norm);
        if (clash) throw new Error('Esta conta do domínio já está vinculada a outro usuário do painel.');
      }
      const now = nowIso();
      db.prepare(`
        INSERT INTO panel_users
          (username, name, role, icon, domain, domain_name, password_hash,
           disabled, builtin, created_at, updated_at, last_login_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, '')
      `).run(
        username, name, role,
        role === 'admin' ? '🛡️' : '👁️',
        domain, cleanText(body.domainName, 80),
        hashPanelPassword(password), now, now,
      );
      audit(a.session.username, 'painel_usuario_criado', username);
      const row = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(username);
      return json(res, 201, { ok: true, item: sanitizePanelUser(row, a.session.username) });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }
  const panelUserMatch = p.match(/^\/api\/auth\/users\/([a-z0-9._-]{1,32})$/i);
  if (panelUserMatch && (method === 'PUT' || method === 'PATCH')) {
    const a = requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const key = panelUserMatch[1].toLowerCase();
    const target = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(key);
    if (!target) return json(res, 404, { ok: false, error: 'Usuário não encontrado.' });
    const body = await readJson(req);
    try {
      const changes = {};
      if (body.name !== undefined) {
        const name = cleanText(body.name, 60).replace(/\s+/g, ' ');
        if (name.length < 2) throw new Error('Informe o nome completo (mínimo 2 letras).');
        changes.name = name;
      }
      if (body.role !== undefined) {
        const role = body.role === 'admin' ? 'admin' : 'viewer';
        if (role !== target.role) {
          if (key === a.session.username) throw new Error('Você não pode alterar o seu próprio perfil.');
          if (target.role === 'admin' && countPanelAdmins(key) === 0) {
            throw new Error('É preciso manter pelo menos um administrador ativo.');
          }
          changes.role = role;
          changes.icon = role === 'admin' ? '🛡️' : '👁️';
        }
      }
      if (body.disabled !== undefined) {
        const disabled = body.disabled ? 1 : 0;
        if (disabled && key === a.session.username) throw new Error('Você não pode bloquear o seu próprio acesso.');
        if (disabled && target.role === 'admin' && countPanelAdmins(key) === 0) {
          throw new Error('É preciso manter pelo menos um administrador ativo.');
        }
        changes.disabled = disabled;
      }
      if (body.domain !== undefined) {
        const domain = cleanPanelDomain(body.domain);
        if (domain) {
          const norm = normalizePanelDomain(domain);
          const clash = db.prepare("SELECT username, domain FROM panel_users WHERE domain <> ''").all()
            .find(r => r.username !== key && normalizePanelDomain(r.domain) === norm);
          if (clash) throw new Error('Esta conta do domínio já está vinculada a outro usuário do painel.');
        }
        changes.domain = domain;
      }
      if (body.domainName !== undefined) changes.domain_name = cleanText(body.domainName, 80);
      if (body.password !== undefined) {
        const password = String(body.password ?? '');
        if (password.length < 4) throw new Error('A senha precisa ter pelo menos 4 caracteres.');
        if (password.length > 128) throw new Error('A senha pode ter no máximo 128 caracteres.');
        changes.password_hash = hashPanelPassword(password);
      }
      const fields = Object.keys(changes);
      if (fields.length) {
        fields.push('updated_at');
        changes.updated_at = nowIso();
        const sets = fields.map(f => `${f} = ?`).join(', ');
        db.prepare(`UPDATE panel_users SET ${sets} WHERE username = ?`)
          .run(...fields.map(f => changes[f]), key);
      }
      /* Se o perfil mudou, a sessão já é revalidada no próximo pedido. */
      audit(a.session.username, 'painel_usuario_atualizado', key);
      const row = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(key);
      return json(res, 200, { ok: true, item: sanitizePanelUser(row, a.session.username) });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }
  if (panelUserMatch && method === 'DELETE') {
    const a = requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const key = panelUserMatch[1].toLowerCase();
    const target = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(key);
    if (!target) return json(res, 404, { ok: false, error: 'Usuário não encontrado.' });
    if (target.builtin) return json(res, 400, { ok: false, error: 'Os usuários padrão não podem ser excluídos. Edite ou bloqueie o acesso.' });
    if (key === a.session.username) return json(res, 400, { ok: false, error: 'Você não pode excluir o usuário que está conectado.' });
    if (target.role === 'admin' && countPanelAdmins(key) === 0) {
      return json(res, 400, { ok: false, error: 'É preciso manter pelo menos um administrador ativo.' });
    }
    db.prepare('DELETE FROM panel_users WHERE username = ?').run(key);
    for (const [t, s] of panelSessions) if (s.username === key) panelSessions.delete(t);
    audit(a.session.username, 'painel_usuario_excluido', key);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/auth/users/export' && method === 'GET') {
    const a = requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const users = db.prepare('SELECT * FROM panel_users WHERE builtin = 0').all().map(row => {
      const parts = String(row.password_hash || '').split('$');
      return {
        username: row.username, name: row.name, role: row.role,
        domain: row.domain || '', domainName: row.domain_name || '',
        salt: parts[1] || '', hash: parts[2] || '',
        passwordHash: row.password_hash,
        disabled: !!row.disabled,
        createdAt: row.created_at || '', updatedAt: row.updated_at || '',
      };
    });
    return json(res, 200, {
      ok: true,
      export: {
        app: 'monitor-unidades', type: 'usuarios', version: 2,
        exportedAt: nowIso(), users,
      },
    });
  }
  if (p === '/api/auth/users/import' && method === 'POST') {
    const a = requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const body = await readJson(req);
    const overwrite = !!body.overwrite;
    const data = body.data !== undefined ? body.data : body;
    const incoming = Array.isArray(data) ? data : (data && Array.isArray(data.users) ? data.users : null);
    if (!incoming) return json(res, 400, { ok: false, error: 'Arquivo inválido: lista de usuários não encontrada.' });
    const existing = db.prepare('SELECT username, domain, role, builtin FROM panel_users').all();
    const byName = new Map(existing.map(r => [r.username, r]));
    let added = 0, updated = 0, skipped = 0;
    for (const raw of incoming.slice(0, 500)) {
      try {
        const username = panelSlug(raw && raw.username);
        const name = cleanText((raw && raw.name) || username, 60);
        let passwordHash = String((raw && raw.passwordHash) || '');
        if (!passwordHash) {
          const salt = String((raw && raw.salt) || '');
          const hash = String((raw && raw.hash) || '');
          if (/^[0-9a-f]{16,64}$/i.test(salt) && /^[0-9a-f]{64}$/i.test(hash)) {
            passwordHash = `sha256$${salt}$${hash}`;
          }
        }
        if (!PANEL_USERNAME_RE.test(username) || name.length < 2 || !/^(?:scrypt|sha256)\$[0-9a-f]{8,64}\$[0-9a-f]{64,128}$/i.test(passwordHash)) {
          skipped++; continue;
        }
        const current = byName.get(username);
        if (current && !overwrite) { skipped++; continue; }
        if (username === a.session.username) { skipped++; continue; }
        const role = raw.role === 'admin' ? 'admin' : 'viewer';
        if (role !== 'admin' && current && current.role === 'admin' && countPanelAdmins(username) === 0) {
          skipped++; continue;
        }
        let domain = '';
        try { domain = cleanPanelDomain(raw.domain); } catch (_) { domain = ''; }
        if (domain) {
          const norm = normalizePanelDomain(domain);
          const clash = existing.some(r => r.username !== username && r.domain && normalizePanelDomain(r.domain) === norm);
          if (clash) { skipped++; continue; }
        }
        const now = nowIso();
        const base = current || { created_at: now };
        db.prepare(`
          INSERT INTO panel_users
            (username, name, role, icon, domain, domain_name, password_hash,
             disabled, builtin, created_at, updated_at, last_login_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
          ON CONFLICT(username) DO UPDATE SET
            name = excluded.name, role = excluded.role, icon = excluded.icon,
            domain = excluded.domain, domain_name = excluded.domain_name,
            password_hash = excluded.password_hash, disabled = excluded.disabled,
            updated_at = excluded.updated_at
        `).run(
          username, name, role,
          role === 'admin' ? '🛡️' : '👁️',
          domain, cleanText(raw.domainName, 80),
          passwordHash, raw.disabled ? 1 : 0,
          current ? (current.builtin ? 1 : 0) : 0,
          base.created_at || now, now,
        );
        if (current) {
          updated++;
          current.role = role; current.domain = domain;
        } else {
          added++;
          const rec = { username, role, domain, builtin: 0 };
          existing.push(rec);
          byName.set(username, rec);
        }
      } catch (_) { skipped++; }
    }
    audit(a.session.username, 'painel_usuarios_importados', `+${added} ~${updated} !${skipped}`);
    return json(res, 200, { ok: true, added, updated, skipped });
  }

  /* Autenticação do admin */
  if (p === '/api/admin/login' && method === 'POST') {
    if (req.headers.origin && !originAllowed(req)) return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    if (loginBlocked(clientIp)) return json(res, 429, { ok: false, error: 'Muitas tentativas. Aguarde 10 minutos.' });
    const body = await readJson(req);
    if (!verifyPassword(body.password, getSetting('admin_hash'))) {
      registerFail(clientIp);
      audit('admin', 'login_falhou', `IP ${clientIp}`);
      return json(res, 401, { ok: false, error: 'Senha incorreta.' });
    }
    attempts.delete(clientIp);
    const token = createSession();
    audit('admin', 'login', `IP ${clientIp}`);
    const secure = cookieSecure(req) ? '; Secure' : '';
    return json(res, 200, {
      ok: true,
      mustChangePassword: mustChangeAdminPassword(),
    }, {
      'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`,
    });
  }
  if (p === '/api/admin/logout' && method === 'POST') {
    const s = getSession(req);
    if (s) { sessions.delete(s.token); audit('admin', 'logout', ''); }
    const secure = cookieSecure(req) ? '; Secure' : '';
    return json(res, 200, { ok: true }, { 'Set-Cookie': `sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
  }
  if (p === '/api/admin/session' && method === 'GET') {
    return json(res, 200, { ok: true, authenticated: !!getSession(req) });
  }

  /* Rotas /api/admin/* (exceto login/logout/session, tratadas acima)
     exigem sessão. Rotas desconhecidas continuam respondendo 404. */
  if (p.startsWith('/api/admin/') && !getSession(req)) {
    return json(res, 401, { ok: false, error: 'Sessão expirada. Faça login.' });
  }

  /* Senha de fábrica/temporária: permite ler e trocar a senha, mas bloqueia
     alterações até o administrador definir uma senha própria. */
  if (p.startsWith('/api/admin/') && mustChangeAdminPassword() &&
      WRITE_METHODS.has(method) &&
      p !== '/api/admin/password' && p !== '/api/admin/settings') {
    return json(res, 403, {
      ok: false, mustChangePassword: true,
      error: 'Troque a senha padrão do administrador antes de alterar dados. Use Configurações → Senha do admin.',
    });
  }

  if (p === '/api/admin/overview' && method === 'GET') {
    const byCat = {};
    const byCatIps = {};
    listCategories().forEach(c => {
      byCat[c.key] = db.prepare('SELECT COUNT(*) AS c FROM units WHERE category = ?').get(c.key).c;
      byCatIps[c.key] = db.prepare(`
        SELECT COUNT(*) AS c FROM unit_ips t JOIN units u ON u.id = t.unit_id WHERE u.category = ?
      `).get(c.key).c;
    });
    let dbSize = 0;
    try { dbSize = fs.statSync(DB_PATH).size; } catch (_) {}
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    const h24 = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(online),0) AS onl FROM checks WHERE ts_ms >= ?').get(dayAgo);
    const perf = db.prepare(`
      SELECT AVG(CASE WHEN online = 1 AND ms IS NOT NULL THEN ms END) AS ms,
             AVG(loss) AS loss,
             MAX(ts_ms) AS last
      FROM checks WHERE ts_ms >= ?
    `).get(dayAgo);
    const rep = dailyReport();
    return json(res, 200, {
      ok: true, version: VERSION, app: getSetting('app_name'),
      items: countUnits(), units: countUnits(), targets: countTargets(),
      byCategory: byCat, byCategoryIps: byCatIps, categories: listCategories(), dbSize,
      dbPath: DB_PATH, dbMode: DB_INFO.mode, dbError: DB_INFO.error || '',
      baseSeeded: getSetting('base_seeded', '') === '1',
      uptime24h: h24.n ? Math.round((h24.onl / h24.n) * 1000) / 10 : null,
      checks24h: h24.n,
      latency24h: perf && perf.ms != null ? Math.round(perf.ms) : null,
      loss24h: perf && perf.loss != null ? Math.round(perf.loss * 1000) / 10 : null,
      lastCheck: perf ? perf.last : null,
      downsToday: rep.today.count,
      downsWeek: rep.week.count,
      digestEnabled: getSetting('digest_enabled', '1') === '1',
      digestTime: getSetting('digest_time', '17:00'),
      openIncidents: db.prepare('SELECT COUNT(*) AS c FROM incidents WHERE ended_ms IS NULL').get().c,
      samplerEnabled: samplerEnabled(), samplerInterval: samplerSeconds(),
      samplerLast: SAMPLE_STATE.lastAt || null,
      samplerLastCount: SAMPLE_STATE.lastCount,
      samplerLastDuration: SAMPLE_STATE.lastDuration,
      pingEngine: 'Nativo (TCP + ICMP + SMTP)',
      uptime: Math.round(process.uptime()), sessions: sessions.size,
      allowWrite: getSetting('allow_write', '1') === '1',
      defaultPort: Number(getSetting('default_port', '80')) || 80,
      lastAudit: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 1').get() || null,
      defaultPassword: mustChangeAdminPassword(),
    });
  }
  if (p === '/api/admin/audit' && method === 'GET') {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
    return json(res, 200, { ok: true, items: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit) });
  }

  /* --------------------------- Abas / Categorias ------------------------- */
  if (p === '/api/admin/categories' && method === 'POST') {
    const body = await readJson(req);
    const label = cleanText(body.label, 40);
    if (!label) return json(res, 400, { ok: false, error: 'Informe o nome da nova aba.' });
    const icon = cleanText(body.icon, 12) || '📁';
    let key = cleanText(body.key, 32).toLowerCase();
    if (key && !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key)) {
      return json(res, 400, { ok: false, error: 'Identificador inválido. Use letras, números, hífen ou sublinhado.' });
    }
    if (!key) key = categorySlug(label);
    if (validCategory(key)) {
      let n = 2;
      while (validCategory(`${key}-${n}`)) n++;
      key = `${key}-${n}`;
    }
    if (listCategories().length >= 40) return json(res, 400, { ok: false, error: 'Limite de 40 abas atingido.' });
    const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM categories').get().m || 0) + 10;
    const ts = nowIso();
    db.prepare(`INSERT INTO categories (key, label, icon, sort, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)`).run(key, label, icon, sort, ts, ts);
    audit('admin', 'aba_criada', label);
    return json(res, 201, { ok: true, item: { key, label, icon, sort }, items: listCategories() });
  }
  const mCat = p.match(/^\/api\/admin\/categories\/([a-z0-9_-]+)$/);
  if (mCat && method === 'PUT') {
    const key = mCat[1];
    const row = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
    if (!row) return json(res, 404, { ok: false, error: 'Aba não encontrada.' });
    const body = await readJson(req);
    const label = body.label != null ? cleanText(body.label, 40) : row.label;
    if (!label) return json(res, 400, { ok: false, error: 'O nome da aba não pode ficar vazio.' });
    const icon = body.icon != null ? (cleanText(body.icon, 12) || '📁') : row.icon;
    const sort = Number.isFinite(Number(body.sort)) ? Number(body.sort) : row.sort;
    db.prepare('UPDATE categories SET label = ?, icon = ?, sort = ?, updated_at = ? WHERE key = ?')
      .run(label, icon, sort, nowIso(), key);
    audit('admin', 'aba_atualizada', `${row.label} → ${label}`);
    return json(res, 200, { ok: true, item: { key, label, icon, sort }, items: listCategories() });
  }
  if (mCat && method === 'DELETE') {
    const key = mCat[1];
    const row = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
    if (!row) return json(res, 404, { ok: false, error: 'Aba não encontrada.' });
    if (listCategories().length <= 1) return json(res, 400, { ok: false, error: 'É preciso manter pelo menos uma aba.' });
    const used = db.prepare('SELECT COUNT(*) AS c FROM units WHERE category = ?').get(key).c;
    if (used) {
      return json(res, 409, {
        ok: false,
        error: `A aba "${row.label}" tem ${used} unidade(s). Mova ou exclua essas unidades antes de remover a aba.`,
      });
    }
    db.prepare('DELETE FROM categories WHERE key = ?').run(key);
    audit('admin', 'aba_excluida', row.label);
    return json(res, 200, { ok: true, items: listCategories() });
  }
  if (p === '/api/admin/settings' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      appName: getSetting('app_name', 'Monitor de Unidades'),
      defaultPort: Number(getSetting('default_port', '80')) || 80,
      allowWrite: getSetting('allow_write', '1') === '1',
      samplerEnabled: samplerEnabled(),
      samplerInterval: samplerSeconds(),
      alertsEnabled: getSetting('alerts_enabled', '0') === '1',
      webhookUrl: getSetting('webhook_url', ''),
      digestEnabled: getSetting('digest_enabled', '1') === '1',
      digestTime: getSetting('digest_time', '17:00'),
    });
  }
  if (p === '/api/admin/settings' && method === 'POST') {
    const body = await readJson(req);
    if (typeof body.appName === 'string' && body.appName.trim()) setSetting('app_name', cleanText(body.appName, 60));
    const port = Number(body.defaultPort);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) setSetting('default_port', String(port));
    if (typeof body.allowWrite === 'boolean') setSetting('allow_write', body.allowWrite ? '1' : '0');
    if (typeof body.samplerEnabled === 'boolean') setSetting('sampler_enabled', body.samplerEnabled ? '1' : '0');
    if (Number.isInteger(Number(body.samplerInterval))) {
      setSetting('sampler_interval', String(Math.min(3600, Math.max(30, Number(body.samplerInterval)))));
    }
    if (typeof body.alertsEnabled === 'boolean') setSetting('alerts_enabled', body.alertsEnabled ? '1' : '0');
    if (typeof body.webhookUrl === 'string') {
      const val = cleanText(body.webhookUrl, 500);
      if (val && !validWebhookUrl(val)) {
        return json(res, 400, { ok: false, error: 'URL de webhook inválida. Use http/https público, sem usuário/senha na URL.' });
      }
      setSetting('webhook_url', val);
    }
    if (typeof body.digestEnabled === 'boolean') setSetting('digest_enabled', body.digestEnabled ? '1' : '0');
    if (typeof body.digestTime === 'string' && /^\d{2}:\d{2}$/.test(body.digestTime)) {
      setSetting('digest_time', body.digestTime);
    }
    audit('admin', 'configuracoes', 'Configurações atualizadas');
    scheduleSampler();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin/send-digest' && method === 'POST') {
    const url = validWebhookUrl(getSetting('webhook_url', ''));
    if (!url) return json(res, 400, { ok: false, error: 'Configure a URL do webhook antes de enviar o resumo.' });
    const out = await sendDigestNow('manual');
    return json(res, 200, {
      ok: true, sent: out.webhook.sent, status: out.webhook.status,
      report: out.report,
      text: digestText(out.report, getSetting('app_name', 'Monitor de Unidades')),
    });
  }
  if (p === '/api/admin/test-webhook' && method === 'POST') {
    const body = await readJson(req);
    const target = validWebhookUrl(cleanText(body.url || getSetting('webhook_url', ''), 500));
    if (!target) return json(res, 400, { ok: false, error: 'Informe uma URL de webhook pública válida (http/https).' });
    try {
      const r = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '✅ Teste do Monitor de Unidades — alertas configurados!',
          text: '✅ Teste do Monitor de Unidades — alertas configurados!',
        }),
        signal: AbortSignal.timeout(6000),
      });
      audit('admin', 'teste_webhook', target);
      return json(res, 200, { ok: true, status: r.status });
    } catch (e) {
      return json(res, 502, { ok: false, error: 'Não foi possível enviar: ' + e.message });
    }
  }
  if (p === '/api/admin/password' && method === 'POST') {
    const body = await readJson(req);
    if (!verifyPassword(body.current, getSetting('admin_hash'))) {
      audit('admin', 'senha_falhou', 'Senha atual incorreta');
      return json(res, 400, { ok: false, error: 'Senha atual incorreta.' });
    }
    if (String(body.next || '').length < 6) return json(res, 400, { ok: false, error: 'A nova senha precisa ter ao menos 6 caracteres.' });
    setSetting('admin_hash', hashPassword(body.next));
    setSetting('password_is_temp', '0');
    audit('admin', 'senha_alterada', '');
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin/backup' && method === 'GET') {
    const tmp = path.join(__dirname, `backup-${Date.now()}.db`);
    try {
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const data = fs.readFileSync(tmp);
      fs.unlinkSync(tmp);
      audit('admin', 'backup', `${data.length} bytes`);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="monitor-backup-${new Date().toISOString().slice(0, 10)}.db"`,
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
      });
      return res.end(data);
    } catch (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
      return json(res, 500, { ok: false, error: 'Falha no backup: ' + e.message });
    }
  }
  if (p === '/api/admin/wipe' && method === 'POST') {
    const body = await readJson(req);
    if (body.confirm !== 'APAGAR') return json(res, 400, { ok: false, error: 'Confirmação inválida.' });
    const targets = countTargets();
    const units = countUnits();
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM checks');
      db.exec('DELETE FROM incidents');
      db.exec('DELETE FROM unit_ips');
      if (body.units === true) db.exec('DELETE FROM units');
      db.exec('COMMIT');
      runtime.clear();
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      return json(res, 500, { ok: false, error: e.message });
    }
    audit('admin', 'limpeza', body.units === true
      ? `${units} unidade(s) e ${targets} IP(s) removidos`
      : `${targets} IP(s) removidos (unidades mantidas)`);
    return json(res, 200, { ok: true, removed: targets, unitsRemoved: body.units === true ? units : 0 });
  }

  return json(res, 404, { ok: false, error: 'Rota não encontrada.' });
}

/* ------------------------------- Estáticos ------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

/* Lista de permitidos: apenas o que o painel precisa. Isso elimina
   path traversal, acesso ao banco/logs e a arquivos do servidor. */
const STATIC_FILES = new Set([
  '/index.html', '/admin.html', '/tv.html', '/relatorio.html',
]);
const STATIC_DIRS = ['/app/', '/vendor/'];

function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (_) {
    return json(res, 400, { ok: false, error: 'Caminho inválido.' });
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/admin') rel = '/admin.html';
  rel = rel.replace(/\\/g, '/');

  if (rel.includes('\0') || rel.includes('..')) {
    return json(res, 403, { ok: false, error: 'Acesso negado.' });
  }
  const allowed = STATIC_FILES.has(rel) || STATIC_DIRS.some(d => rel.startsWith(d));
  if (!allowed) {
    return json(res, 404, { ok: false, error: 'Arquivo não encontrado.' });
  }

  const full = path.join(ROOT, rel);

  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<h1>404</h1><p>Arquivo não encontrado. <a href="/">Voltar ao painel</a></p>');
    }
    const ext = path.extname(full).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(full).pipe(res);
  });
}

/* ------------------------------- Servidor ------------------------------- */
const server = http.createServer(async (req, res) => {
  applyCors(req, res);
  securityHeaders(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, `http://${req.headers.host || HOST + ':' + PORT}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url);
    return json(res, 405, { ok: false, error: 'Método não permitido.' });
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { ok: false, error: e.message || 'Erro interno' });
    else try { res.end(); } catch (_) {}
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[ERRO] A porta ${PORT} já está em uso.`);
    console.error('Feche o outro servidor (ou use MONITOR_PORT=8899 para trocar a porta).\n');
  } else {
    console.error('\n[ERRO] Não foi possível iniciar o servidor:', e.message, '\n');
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('='.repeat(58));
  console.log(' Monitor de Unidades — servidor + banco de dados');
  console.log(`  Painel:    http://${HOST}:${PORT}/`);
  console.log(`  Admin:     http://${HOST}:${PORT}/admin.html`);
  console.log(`  Banco:     ${DB_PATH}`);
  console.log(`  Unidades:  ${countUnits()} no banco · ${countTargets()} IP(s) monitorado(s) (${DB_INFO.mode})`);
  console.log(`  Ping:      nativo (TCP + ICMP + SMTP), até 20 alvos em paralelo`);
  if (DB_INFO.error) console.log(`  Aviso:     ${DB_INFO.error}`);
  if (mustChangeAdminPassword()) {
    console.log('  [SEGURANÇA] A senha do admin é padrão ou temporária. Troque em Admin → Configurações.');
  }
  console.log(`  Segurança: ${TRUST_LOCAL ? 'gravação liberada só nesta máquina' : 'gravação exige login do admin'}`);
  console.log('='.repeat(58));
  scheduleSampler();

  // Iniciado pelo atalho: abre o painel só depois que o banco e o servidor
  // estão prontos (abrir antes disso mostrava "Banco desconectado").
  if (process.env.MONITOR_OPEN === '1') {
    try {
      execFile('cmd', ['/c', 'start', '', `http://${HOST}:${PORT}/`], { windowsHide: true }, () => {});
    } catch (_) { /* sem navegador, o usuário abre manualmente */ }
  }
});

function shutdown(code = 0) {
  try { db.close(); } catch (_) { /* já fechado */ }
  process.exit(code);
}
process.on('SIGINT', () => server.close(() => shutdown(0)));
process.on('SIGTERM', () => server.close(() => shutdown(0)));
process.on('SIGBREAK', () => server.close(() => shutdown(0)));
