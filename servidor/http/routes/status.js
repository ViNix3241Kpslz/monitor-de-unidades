'use strict';
/* Rotas públicas: saúde, status, listagem de unidades e abas. */

const { json } = require('../util');

function register(router, ctx) {
  const { config, store, services, dbInfo } = ctx;
  const { settings, units, categories } = store;
  const { sampler } = services;

  router.get('/api/health', (req, res) => {
    return json(res, 200, { ok: true, time: new Date().toISOString() });
  });

  /* Público (sem dados internos: caminho do banco, host, versões). */
  router.get('/api/status', (req, res) => {
    return json(res, 200, {
      ok: true, version: config.VERSION, app: settings.get('app_name', 'Monitor de Unidades'),
      items: units.countUnits(), units: units.countUnits(), targets: units.countTargets(),
      time: new Date().toISOString(), db: true,
      dbMode: dbInfo.mode, baseSeeded: settings.get('base_seeded', '') === '1',
      supervisor: process.env.MONITOR_SUPERVISOR !== '0',
      sampler: sampler.enabled(), samplerInterval: sampler.seconds(),
      samplerLast: sampler.state.lastAt || null,
      samplerLastCount: sampler.state.lastCount,
      samplerLastDuration: sampler.state.lastDuration,
      samplerLastOnline: sampler.state.lastOnline,
      uptime: Math.round(process.uptime()),
      startedAt: config.STARTED_AT,
      ping: { engine: 'native', icmp: true, tcp: true, smtp: true, concurrency: 20 },
    });
  });

  const listHandler = (req, res) => json(res, 200, {
    ok: true, items: units.list(),
    units: units.countUnits(), targets: units.countTargets(),
  });
  router.get('/api/ips', listHandler);
  router.get('/api/units', listHandler);

  router.get('/api/categories', (req, res) => {
    return json(res, 200, { ok: true, items: categories.list() });
  });
}

module.exports = { register };
