'use strict';
/* Coletor periódico: verifica todos os IPs cadastrados e grava o histórico.
   O estado fica visível para /api/status e para o painel administrativo. */

const os = require('os');
const { mapLimit, probeHost } = require('../lib/probe');

function createSampler(options) {
  const settings = options.settings;
  const units = options.units;
  const checks = options.checks;
  const logger = options.logger || console;
  const probe = options.probe || { mapLimit, probeHost };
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

  function schedule() {
    clearTimeout(timer);
    if (!enabled()) return;
    timer = setTimeout(async () => {
      try { await sampleAll(); } catch (e) { logger.warn('[coletor]', e.message); }
      schedule();
    }, seconds() * 1000);
    if (timer.unref) timer.unref();
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  return { enabled, seconds, sampleAll, schedule, stop, state };
}

module.exports = { createSampler };
