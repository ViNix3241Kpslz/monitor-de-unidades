/* =========================================================================
   Coletor de disponibilidade: agenda a varredura dos IPs, grava as amostras
   e mantém o resumo da última coleta.
   -------------------------------------------------------------------------
   Pode rodar dentro do servidor HTTP (padrão) ou no processo separado
   `servidor/coletor.js` (keepAlive + db para ler a última amostra do banco).
   ========================================================================= */
'use strict';

const os = require('os');
const { mapLimit, probeHost } = require('./lib');

function createSampler(options) {
  const settings = options.settings;
  const units = options.units;
  const checks = options.checks;
  const logger = options.logger || console;
  const probe = options.probe || { mapLimit, probeHost };
  const db = options.db || null;
  const keepAlive = !!options.keepAlive;
  const state = { lastAt: 0, lastCount: 0, lastDuration: 0, lastOnline: 0 };
  let timer = null;

  function enabled() {
    return settings.get('sampler_enabled', '1') === '1';
  }

  function seconds() {
    const n = Number(settings.get('sampler_interval', '120')) || 120;
    return Math.min(3600, Math.max(30, n));
  }

  async function sampleAll() {
    if (!enabled()) return 0;
    const items = units.listProbeTargets();
    if (!items.length) return 0;
    const started = Date.now();
    const parallelism = Math.min(24, Math.max(8, (os.cpus() || []).length * 2));
    const results = await probe.mapLimit(items, parallelism, it => probe.probeHost(it.ip, it.port, {
      method: it.probe || 'auto',
      timeout: it.probe === 'smtp' ? 4000 : 1500,
    }));
    const ts = Date.now();
    items.forEach((it, k) => {
      const r = results[k] || { online: false, ms: null, loss: 1, via: 'none' };
      checks.record(it, r.online, r.ms, ts, r.loss, r.via);
    });
    state.lastAt = ts;
    state.lastCount = items.length;
    state.lastDuration = ts - started;
    state.lastOnline = results.filter(r => r && r.online).length;
    return items.length;
  }

  function lastSummary() {
    if (state.lastAt) {
      return { at: state.lastAt, online: state.lastOnline, count: state.lastCount };
    }
    /* Com o coletor em outro processo, o estado local fica vazio; a última
       amostra do banco mantém métricas e alerta de coleta parada corretos. */
    if (!db) return { at: 0, online: 0, count: 0 };
    try {
      const row = db.prepare('SELECT MAX(ts_ms) AS at FROM checks').get();
      const at = Number(row && row.at) || 0;
      if (!at) return { at: 0, online: 0, count: 0 };
      const agg = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(online), 0) AS online FROM checks WHERE ts_ms = ?').get(at) || {};
      return { at, online: Number(agg.online) || 0, count: Number(agg.total) || 0 };
    } catch (_) {
      return { at: 0, online: 0, count: 0 };
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { await sampleAll(); } catch (e) { logger.warn('[coletor]', e.message); }
      schedule();
    }, seconds() * 1000);
    /* No servidor HTTP o timer não segura o processo; no coletor standalone
       ele precisa segurar. Desligado por configuração, o timer segue apenas
       verificando se o admin reativou a coleta. */
    if (!keepAlive && timer.unref) timer.unref();
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  return { enabled, seconds, sampleAll, schedule, stop, state, lastSummary };
}

module.exports = { createSampler };
