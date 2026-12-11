/* =========================================================================
   Manutenção do banco — scripts de linha de comando.
   -------------------------------------------------------------------------
   Uso (com o servidor desligado):
     servidor\node.exe servidor\manutencao.js reset-senha
     servidor\node.exe servidor\manutencao.js seed
   -------------------------------------------------------------------------
   - reset-senha: gera senha temporária do admin, sem apagar dados.
   - seed: grava/atualiza a base de Caieiras (unidades sem IP).
   ========================================================================= */
'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

/* -------------------------- Redefinir a senha --------------------------- */
function resetAdminPassword() {
  const dbPath = process.env.MONITOR_DB
    ? path.resolve(process.env.MONITOR_DB)
    : path.join(__dirname, 'banco.db');

  if (!fs.existsSync(dbPath)) {
    console.log(`Banco de dados não encontrado em: ${dbPath}`);
    console.log('Inicie o servidor uma vez e tente de novo (ou defina MONITOR_DB).');
    process.exitCode = 1;
    return;
  }

  /* Senha temporária legível, sem caracteres ambíguos. `randomInt` evita o
     viés de módulo de randomBytes() % alphabet.length. */
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let tempPassword = '';
  for (let i = 0; i < 14; i++) tempPassword += alphabet[crypto.randomInt(alphabet.length)];

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 4000;');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(tempPassword, salt, 64).toString('hex');
  db.prepare("INSERT INTO settings (key, value) VALUES ('admin_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(`${salt}:${hash}`);
  db.prepare("INSERT INTO settings (key, value) VALUES ('password_is_temp', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run();
  db.prepare("INSERT INTO audit (ts, actor, action, detail) VALUES (?, 'sistema', 'senha_resetada', 'Reset pelo script manutencao reset-senha')")
    .run(new Date().toISOString());
  db.close();

  console.log('');
  console.log('  Senha temporária do administrador: ' + tempPassword);
  console.log('');
  console.log('  Abra o painel admin, entre com essa senha e defina uma nova em Configurações > Segurança.');
  console.log('  A senha temporária deixa de valer assim que você trocá-la.');
}

/* --------------------------- Base de Caieiras --------------------------- */
function seedCaieiras() {
  const DB_PATH = path.join(__dirname, 'banco.db');
  const BASE = require('../public/app/base-caieiras.js');

  if (!Array.isArray(BASE) || !BASE.length) {
    console.error('Base de Caieiras vazia ou inválida.');
    process.exitCode = 1;
    return;
  }

  if (!fs.existsSync(DB_PATH)) {
    console.error(`Banco não encontrado: ${DB_PATH}`);
    process.exitCode = 1;
    return;
  }

  /* Backup do banco antes de substituir os dados. */
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const backup = `${DB_PATH}.bak-${stamp}`;
  fs.copyFileSync(DB_PATH, backup);

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = ON;');
  db.exec(`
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
    CREATE TABLE IF NOT EXISTS unit_ips (
      id         TEXT PRIMARY KEY,
      unit_id    TEXT NOT NULL,
      ip         TEXT NOT NULL,
      port       INTEGER NOT NULL DEFAULT 80,
      label      TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (unit_id) REFERENCES units(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_unit_ips_ip ON unit_ips(ip);
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO units (id, name, category, note, phone, address, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const hasChecks = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='checks'").get();
  const hasIncidents = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='incidents'").get();
  const hasLegacy = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ips'").get();

  db.exec('BEGIN IMMEDIATE');
  try {
    if (hasChecks) db.exec('DELETE FROM checks');
    if (hasIncidents) db.exec('DELETE FROM incidents');
    db.exec('DELETE FROM unit_ips');
    db.exec('DELETE FROM units');
    if (hasLegacy) db.exec('DROP TABLE ips');

    BASE.forEach((entry, index) => {
      const name = String(entry.name || '').trim();
      if (!name) return;
      insert.run(
        `unit_caieiras_${String(index + 1).padStart(3, '0')}`,
        name,
        String(entry.category || 'sistemas'),
        String(entry.note || '').trim(),
        String(entry.phone || '').trim(),
        String(entry.address || '').trim(),
        now,
        now
      );
    });
    db.prepare(`INSERT INTO settings (key, value) VALUES ('base_seeded', '1')
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
    db.close();
    console.error('Falha ao gravar a base:', err.message);
    process.exitCode = 1;
    return;
  }

  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const total = db.prepare('SELECT COUNT(*) AS c FROM units').get().c;
  const byCat = db.prepare('SELECT category, COUNT(*) AS c FROM units GROUP BY category ORDER BY category').all();
  const withContact = db.prepare("SELECT COUNT(*) AS c FROM units WHERE phone <> '' OR address <> ''").get().c;
  const withIp = db.prepare('SELECT COUNT(*) AS c FROM unit_ips').get().c;
  const sample = db.prepare('SELECT name, category, phone FROM units ORDER BY id LIMIT 3').all();
  db.close();

  console.log(`Banco: ${DB_PATH}`);
  console.log(`Backup: ${backup}`);
  console.log(`Unidades cadastradas: ${total} (sem IP)`);
  console.log('Por categoria:', byCat.map(r => `${r.category}=${r.c}`).join(', '));
  console.log(`Com telefone ou endereço: ${withContact}`);
  console.log(`IPs cadastrados: ${withIp}`);
  console.log('Amostra:', sample.map(r => `${r.name} ${r.phone}`).join(' | '));
}

module.exports = { resetAdminPassword, seedCaieiras };

if (require.main === module) {
  const cmd = String(process.argv[2] || '').toLowerCase();
  if (cmd === 'reset-senha' || cmd === 'senha') resetAdminPassword();
  else if (cmd === 'seed' || cmd === 'seed-caieiras') seedCaieiras();
  else {
    console.log('Uso: node servidor/manutencao.js reset-senha | seed');
    process.exitCode = 1;
  }
}
