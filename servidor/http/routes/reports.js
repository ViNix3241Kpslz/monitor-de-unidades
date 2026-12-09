'use strict';
/* Relatórios: resumo diário, quedas, incidentes e histórico. */

const { json } = require('../util');
const { parseReportDay } = require('../../lib/time');

function register(router, ctx) {
  const { services } = ctx;
  const reports = services.reports;

  router.get('/api/report/daily', (req, res) => {
    return json(res, 200, { ok: true, ...reports.dailyReport() });
  });

  router.get('/api/report/outages', (req, res, { url }) => {
    const days = Math.min(3650, Math.max(0, Number(url.searchParams.get('days')) || 0));
    const fromMs = parseReportDay(url.searchParams.get('from'), false);
    const toMs = parseReportDay(url.searchParams.get('to'), true);
    const unitRaw = String(url.searchParams.get('unit') || '').trim();
    const unitId = unitRaw && unitRaw.length <= 64 ? unitRaw : null;
    const catRaw = String(url.searchParams.get('cat') || '').trim();
    const category = catRaw && catRaw.length <= 64 ? catRaw : null;
    const hasRange = Number.isFinite(fromMs) || Number.isFinite(toMs);
    return json(res, 200, reports.outageReport(hasRange ? 0 : days, fromMs, toMs, unitId, category));
  });

  router.get('/api/incidents', (req, res, { url }) => {
    const hours = Math.min(8760, Math.max(1, Number(url.searchParams.get('hours')) || 168));
    return json(res, 200, reports.incidentsReport(hours));
  });

  router.get('/api/history', (req, res, { url }) => {
    const hours = Math.min(720, Math.max(1, Number(url.searchParams.get('hours')) || 24));
    const buckets = Math.min(96, Math.max(12, Number(url.searchParams.get('buckets')) || 48));
    return json(res, 200, reports.historyReport({ hours, buckets }));
  });
}

module.exports = { register };
