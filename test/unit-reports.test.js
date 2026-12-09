'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryApp, createUnit } = require('./unit-helpers');

function targetOf(app, unitId, ip) {
  const row = app.store.units.get(unitId).ips.find(t => t.ip === ip);
  return { id: row.id, ip: row.ip, port: row.port, name: app.store.units.get(unitId).name };
}

test('checks: duas falhas abrem incidente e voltar online fecha', () => {
  const app = createMemoryApp();
  try {
    const created = createUnit(app, 'Unidade Coleta', [{ ip: '10.60.0.1', probe: 'tcp' }]);
    const item = targetOf(app, created.id, '10.60.0.1');
    const now = Date.now();

    app.checks.record(item, false, null, now - 3000, 1, 'tcp');
    assert.equal(app.checks.state(item.id).fails, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS c FROM incidents').get().c, 0);

    app.checks.record(item, false, null, now - 2000, 1, 'tcp');
    assert.equal(app.checks.state(item.id).fails, 2);
    const open = app.db.prepare('SELECT * FROM incidents').all();
    assert.equal(open.length, 1);
    assert.equal(open[0].ended_ms, null);
    assert.equal(app.checks.state(item.id).incidentId, open[0].id);

    app.checks.record(item, false, null, now - 1000, 1, 'tcp');
    assert.equal(app.db.prepare('SELECT last_ms FROM incidents WHERE id = ?').get(open[0].id).last_ms, now - 1000);

    app.checks.record(item, true, 12, now, 0, 'tcp');
    const closed = app.db.prepare('SELECT * FROM incidents WHERE id = ?').get(open[0].id);
    assert.equal(closed.ended_ms, now);
    assert.equal(app.checks.state(item.id).incidentId, null);
    assert.equal(app.checks.state(item.id).fails, 0);
  } finally { app.close(); }
});

test('checks: resumo horário acumula e recupera incidentes em aberto', () => {
  const app = createMemoryApp();
  try {
    const created = createUnit(app, 'Unidade Recuperada', [{ ip: '10.60.0.2' }]);
    const item = targetOf(app, created.id, '10.60.0.2');
    const now = Date.now();

    app.checks.record(item, false, null, now - 2000, 1, 'tcp');
    app.checks.record(item, false, null, now - 1000, 1, 'tcp');
    const incident = app.db.prepare('SELECT * FROM incidents WHERE ended_ms IS NULL').get();
    assert.ok(incident);

    // Simula reinício do servidor: estado em memória perdido, banco mantém.
    app.checks.clearRuntime();
    assert.equal(app.checks.runtime.size, 0);
    const recovered = app.checks.recoverOpenIncidents();
    assert.equal(recovered, 1);
    assert.equal(app.checks.state(item.id).incidentId, incident.id);

    app.checks.record(item, true, 8, now, 0, 'tcp');
    assert.equal(app.db.prepare('SELECT ended_ms FROM incidents WHERE id = ?').get(incident.id).ended_ms, now);

    const hourly = app.db.prepare('SELECT SUM(total) AS total, SUM(online) AS online FROM checks_hourly').get();
    assert.equal(hourly.total, 3);
    assert.equal(hourly.online, 1);
  } finally { app.close(); }
});

test('relatórios: resumo diário, quedas, incidentes e histórico', () => {
  const app = createMemoryApp();
  try {
    const principal = createUnit(app, 'Unidade Relatório', [
      { ip: '10.70.0.1' }, { ip: '10.70.0.2' },
    ]);
    const quiet = createUnit(app, 'Unidade Sem Queda', [{ ip: '10.70.0.3' }]);
    const a = targetOf(app, principal.id, '10.70.0.1');
    const b = targetOf(app, principal.id, '10.70.0.2');
    const c = targetOf(app, quiet.id, '10.70.0.3');
    const now = Date.now();

    app.checks.record(a, false, null, now - 4000, 1, 'tcp');
    app.checks.record(a, false, null, now - 3000, 1, 'tcp');
    app.checks.record(a, true, 5, now - 2000, 0, 'tcp');
    app.checks.record(b, true, 7, now - 1000, 0, 'tcp');
    app.checks.record(c, true, 9, now, 0, 'tcp');

    const daily = app.reports.dailyReport();
    assert.equal(daily.today.count, 1);
    assert.equal(daily.today.units, 1);
    assert.equal(daily.openNow, 0);
    assert.ok(daily.today.downMs >= 1000);

    const outages = app.reports.outageReport(0);
    assert.equal(outages.ok, true);
    assert.equal(outages.totals.incidents, 1);
    assert.equal(outages.totals.unitsWithFalls, 1);
    assert.equal(outages.totals.quietUnits, 1);
    assert.equal(outages.items.length, 1);
    assert.equal(outages.items[0].unitId, principal.id);
    assert.equal(outages.items[0].ips.length, 2);
    const ipA = outages.items[0].ips.find(i => i.ip === '10.70.0.1');
    assert.equal(ipA.count, 1);
    assert.ok(Math.abs(ipA.uptimePct - 100 / 3) < 1e-9);

    const past = app.reports.outageReport(0, new Date(2000, 0, 1).getTime(), new Date(2000, 0, 31).getTime());
    assert.equal(past.custom, true);
    assert.equal(past.totals.incidents, 0);
    assert.equal(past.totals.uptimePct, null);

    const incidents = app.reports.incidentsReport(24);
    assert.equal(incidents.total, 1);
    assert.equal(incidents.open, 0);
    assert.equal(incidents.items[0].name, 'Unidade Relatório');

    const history24 = app.reports.historyReport({ hours: 24, buckets: 24 });
    assert.equal(history24.checksTotal, 5);
    assert.equal(history24.items.length, 3);
    assert.ok(history24.overall > 0 && history24.overall <= 100);
    assert.ok(history24.items.some(i => i.ip === '10.70.0.3' && i.checks === 1));

    const history30d = app.reports.historyReport({ hours: 720, buckets: 96 });
    assert.equal(history30d.hours, 720);
    assert.equal(history30d.checksTotal, 5);
    assert.ok(history30d.items.find(i => i.ip === '10.70.0.1').uptime > 0);
  } finally { app.close(); }
});

test('alertas: texto do resumo diário', () => {
  const app = createMemoryApp();
  try {
    const created = createUnit(app, 'Unidade Resumo', [{ ip: '10.80.0.1' }]);
    const item = targetOf(app, created.id, '10.80.0.1');
    const now = Date.now();
    app.checks.record(item, false, null, now - 2000, 1, 'tcp');
    app.checks.record(item, false, null, now - 1000, 1, 'tcp');

    const text = app.alerts.digestText(app.reports.dailyReport());
    assert.match(text, /Quedas hoje: 1/);
    assert.match(text, /1 unidade/);
    assert.match(text, /1 IP\(s\) offline/);
  } finally { app.close(); }
});
