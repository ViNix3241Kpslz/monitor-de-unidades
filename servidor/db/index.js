'use strict';
/* Abertura do banco: esquema, migrações, recuperação de arquivo danificado
   e manutenção do histórico. */

const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { SCHEMA_SQL } = require('./schema');
const {
  runMigrations,
  migrateLegacyIps,
  mergeSecondIpUnits,
} = require('./migrations');

function openDatabase(file, options = {}) {
  const journalMode = options.journalMode || 'DELETE';
  const logger = options.logger || console;
  let handle = null;
  try {
    handle = new DatabaseSync(file);
    handle.exec(`PRAGMA journal_mode = ${journalMode};`);
    handle.exec('PRAGMA foreign_keys = ON;');
    handle.exec(SCHEMA_SQL);
    // Mudanças de esquema versionadas (colunas novas, agregação e FKs).
    runMigrations(handle, { dbPath: file, logger });
    migrateLegacyIps(handle, { dbPath: file, logger });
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

/* Abre o banco com recuperação. Devolve sempre { db, info }, onde info
   descreve o modo ('arquivo', 'recuperado' ou 'memoria') e eventuais erros. */
function openDatabaseSafe(file, options = {}) {
  const logger = options.logger || console;
  const info = { mode: 'arquivo', error: '', recoveredTo: '' };
  try {
    return { db: openDatabase(file, options), info };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    const corrupt = /not a database|malformed|encrypted|invalid page|database disk image|file is encrypted/i.test(msg);
    if (!corrupt) {
      // Banco em uso por outro processo ou pasta sem permissão: melhor parar com
      // uma mensagem clara do que subir o painel com dados vazios.
      logger.error(`[banco] Não foi possível abrir ${file}: ${msg}`);
      logger.error('[banco] Feche outro servidor/programa que esteja usando o banco e tente de novo.');
      logger.error('[banco] Se a pasta estiver em local somente leitura, mova o projeto para Documentos.');
      throw err;
    }
    info.mode = 'recuperado';
    info.error = msg;
    logger.error(`[banco] Banco danificado (${msg}). Iniciando recuperação...`);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    // Preserva o arquivo problemático em vez de apagá-lo.
    moveAside(`${file}-wal`, `antigo-${stamp}`);
    moveAside(`${file}-shm`, `antigo-${stamp}`);
    moveAside(`${file}-journal`, `antigo-${stamp}`);
    try {
      if (fs.existsSync(file)) {
        const broken = `${file}.corrompido-${stamp}`;
        fs.renameSync(file, broken);
        info.recoveredTo = broken;
        logger.error(`[banco] Arquivo anterior preservado em ${broken}`);
      }
      const db = openDatabase(file, options);
      logger.error('[banco] Banco novo criado — a base inicial será carregada.');
      return { db, info };
    } catch (err2) {
      info.mode = 'memoria';
      info.error = `${msg} / ${(err2 && err2.message) || err2}`;
      logger.error(`[banco] Sem acesso ao arquivo. Usando banco temporário em memória: ${info.error}`);
      const db = new DatabaseSync(':memory:');
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec(SCHEMA_SQL);
      runMigrations(db, { dbPath: ':memory:', logger });
      return { db, info };
    }
  }
}

function pruneChecks(db, options = {}) {
  const rawDays = options.rawDays ?? 30;
  const hourlyDays = options.hourlyDays ?? 400;
  const logger = options.logger || console;
  try {
    const now = Date.now();
    const rawCutoff = now - rawDays * 24 * 60 * 60 * 1000;
    const hourlyCutoff = now - hourlyDays * 24 * 60 * 60 * 1000;
    const r = db.prepare('DELETE FROM checks WHERE ts_ms < ?').run(rawCutoff);
    const h = db.prepare('DELETE FROM checks_hourly WHERE hour_ms < ?').run(hourlyCutoff);
    if (r.changes) logger.log(`[historico] ${r.changes} amostra(s) antigas removidas`);
    if (h.changes) logger.log(`[historico] ${h.changes} resumo(s) horario(s) antigo(s) removido(s)`);
  } catch (e) { logger.warn('Falha ao limpar histórico:', e.message); }
}

/* Limpeza de histórico órfão (IPs removidos ou reimportados com id novo). */
function removeOrphanHistory(db, logger = console) {
  try {
    const c0 = db.prepare('DELETE FROM checks_hourly WHERE ip_id NOT IN (SELECT id FROM unit_ips)').run().changes;
    const c1 = db.prepare('DELETE FROM checks WHERE ip_id NOT IN (SELECT id FROM unit_ips)').run().changes;
    const c2 = db.prepare('DELETE FROM incidents WHERE ip_id NOT IN (SELECT id FROM unit_ips)').run().changes;
    if (c0 || c1 || c2) {
      logger.log(`[limpeza] ${c1} amostra(s), ${c0} resumo(s) e ${c2} incidente(s) órfãos removidos`);
    }
    return { checks: c1, hourly: c0, incidents: c2 };
  } catch (e) {
    logger.warn('[limpeza]', e.message);
    return { checks: 0, hourly: 0, incidents: 0 };
  }
}

module.exports = {
  openDatabase,
  openDatabaseSafe,
  pruneChecks,
  removeOrphanHistory,
  moveAside,
};
