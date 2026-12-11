'use strict';
/* =========================================================================
   Manutenção periódica: backup agendado, retenção de backups/auditoria e
   alerta quando o próprio coletor para de rodar.
   -------------------------------------------------------------------------
   Tudo roda no mesmo processo e é idempotente: o tick pode ser chamado a
   cada 15 minutos sem repetir o backup do dia.
   ========================================================================= */

const fs = require('fs');
const path = require('path');
const { nowIso } = require('./lib');

function createMaintenance(options = {}) {
  const db = options.db;
  const config = options.config;
  const settings = options.settings;
  const audit = options.audit;
  const alerts = options.alerts;
  const sampler = options.sampler;
  const logger = options.logger || console;
  const dbPath = config.DB_PATH || '';

  const backupDir = config.BACKUP_DIR
    || path.join(path.dirname(dbPath || config.SERVER_DIR), 'backups');

  function dayKey(d = new Date()) {
    return d.toISOString().slice(0, 10);
  }

  function pruneBackups() {
    const keep = Math.max(1, Number(config.BACKUP_RETENTION_DAYS) || 7);
    let removed = 0;
    try {
      const cutoff = Date.now() - keep * 86400000;
      for (const name of fs.readdirSync(backupDir)) {
        if (!/^monitor-.*\.db$/.test(name)) continue;
        const full = path.join(backupDir, name);
        try {
          if (fs.statSync(full).mtimeMs < cutoff) { fs.unlinkSync(full); removed++; }
        } catch (_) { /* arquivo em uso */ }
      }
    } catch (_) { /* pasta ainda não existe */ }
    return removed;
  }

  function backupNow(reason = 'manual') {
    if (!dbPath || dbPath === ':memory:') {
      return { ok: false, error: 'Banco em memória: não há arquivo para copiar.' };
    }
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dest = path.join(backupDir, `monitor-${stamp}.db`);
    try {
      /* VACUUM INTO gera uma cópia consistente mesmo com WAL e servidor no ar. */
      db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
      const removed = pruneBackups();
      audit.add('sistema', 'backup_automatico', `${reason}: ${path.basename(dest)}${removed ? `, ${removed} antigo(s) removido(s)` : ''}`);
      return { ok: true, file: dest, removed };
    } catch (e) {
      logger.warn('[backup] falhou:', e.message);
      audit.add('sistema', 'backup_falhou', `${reason}: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  function pruneAudit() {
    const days = Number(config.AUDIT_RETENTION_DAYS) || 0;
    if (days <= 0) return 0;
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    try {
      const r = db.prepare('DELETE FROM audit WHERE ts < ?').run(cutoff);
      return Number(r.changes) || 0;
    } catch (_) { return 0; }
  }

  /* Se o coletor estiver ligado e a última amostra ficar velha (3x o
     intervalo), avisa pelo webhook uma vez por hora. O monitor externo
     (Prometheus/cron) continua sendo a proteção para o processo inteiro. */
  function checkSamplerStale() {
    if (!sampler || !sampler.enabled()) return false;
    const summary = sampler.lastSummary ? sampler.lastSummary() : { at: sampler.state.lastAt };
    const last = Number(summary.at) || 0;
    if (!last) return false;
    const limit = sampler.seconds() * 1000 * 3;
    if (Date.now() - last < limit) return false;
    const cooldown = 60 * 60 * 1000;
    if (Number(settings.get('last_stale_alert', '0')) > Date.now() - cooldown) return false;
    settings.set('last_stale_alert', String(Date.now()));
    audit.add('sistema', 'coleta_atrasada', `última há ${Math.round((Date.now() - last) / 1000)} s`);
    if (alerts && alerts.sendAlert) {
      alerts.sendAlert(`⚠️ O coletor do Monitor de Unidades está sem gravar desde ${new Date(last).toLocaleString('pt-BR')}. Verifique o servidor.`);
    }
    return true;
  }

  function tick() {
    try { pruneAudit(); } catch (_) { /* nunca derruba o servidor */ }
    try { checkSamplerStale(); } catch (e) { logger.warn('[manutencao] alerta de coleta:', e.message); }
    try {
      const hour = Number(settings.get('backup_hour', String(config.BACKUP_HOUR ?? 2)));
      const today = dayKey();
      const done = settings.get('last_backup_day', '');
      if (done !== today && new Date().getHours() >= hour) {
        const r = backupNow('agendado');
        if (r.ok) settings.set('last_backup_day', today);
      }
    } catch (e) {
      logger.warn('[manutencao] backup agendado:', e.message);
    }
  }

  return { tick, backupNow, pruneBackups, pruneAudit, checkSamplerStale, backupDir };
}

module.exports = { createMaintenance };
