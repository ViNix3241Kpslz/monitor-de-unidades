'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let app;
let api;
let unitId;
let ipA;
let ipB;

before(async () => {
  app = await startServer();
  api = app.client();
  await api.loginOk();

  const r = await api.req('/api/ips', {
    method: 'POST',
    body: {
      name: 'Unidade Quedas', category: 'ubs',
      ips: [
        { ip: '10.50.0.10', port: 80, probe: 'tcp', label: 'link A' },
        { ip: '10.50.0.11', port: 80, probe: 'tcp', label: 'link B' },
      ],
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  unitId = r.data.item.id;
  ipA = r.data.item.ips[0].id;
  ipB = r.data.item.ips[1].id;

  // Uma unidade sem quedas também precisa aparecer no relatório.
  const zero = await api.req('/api/ips', {
    method: 'POST',
    body: { name: 'Unidade Sem Queda', category: 'ubs', ips: [{ ip: '10.50.0.12', port: 80 }] },
  });
  assert.equal(zero.status, 201, JSON.stringify(zero.data));
});

after(async () => { if (app) await app.stop(); });

async function sample(id, online) {
  const r = await api.req('/api/checks', {
    method: 'POST',
    body: { samples: [{ id, online, ms: online ? 6 : null, loss: online ? 0 : 1, via: 'tcp' }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

async function fall(id) {
  await sample(id, false);
  await sample(id, false);
}

test('conta as quedas por unidade e por IP até agora', async () => {
  // IP A: 1ª queda, fecha, 2ª queda em aberto.
  await fall(ipA);
  await sample(ipA, true);
  await fall(ipA);

  // IP B: 1 queda, já fechada.
  await fall(ipB);
  await sample(ipB, true);

  const r = await api.req('/api/report/outages?days=0');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ok, true);
  assert.equal(r.data.days, 0);
  assert.ok(r.data.generatedMs > 0);
  assert.equal(r.data.totals.incidents, 3);
  assert.equal(r.data.totals.open, 1);
  assert.equal(r.data.totals.unitsWithFalls, 1);
  assert.ok(r.data.totals.units >= 2);

  const unit = r.data.items.find(u => u.unitId === unitId);
  assert.ok(unit, 'unidade não apareceu no relatório');
  assert.equal(unit.name, 'Unidade Quedas');
  assert.equal(unit.count, 3);
  assert.equal(unit.open, 1);
  assert.equal(unit.ips.length, 2);

  const a = unit.ips.find(i => i.ip === '10.50.0.10');
  const b = unit.ips.find(i => i.ip === '10.50.0.11');
  assert.equal(a.count, 2);
  assert.equal(a.open, 1);
  assert.equal(b.count, 1);
  assert.equal(b.open, 0);

  const zero = r.data.items.find(u => u.name === 'Unidade Sem Queda');
  assert.equal(zero, undefined, 'unidade sem quedas não deve aparecer na lista');
  assert.ok(r.data.totals.quietUnits >= 1);
  assert.equal(r.data.items.length, r.data.totals.unitsWithFalls);
});

test('período de 7 dias inclui as quedas de agora', async () => {
  const r = await api.req('/api/report/outages?days=7');
  assert.equal(r.status, 200);
  assert.equal(r.data.days, 7);
  assert.ok(r.data.since > 0);
  assert.equal(r.data.totals.incidents, 3);
});

test('intervalo personalizado (de/até) inclui o dia de hoje', async () => {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const iso = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const r = await api.req(`/api/report/outages?from=${iso}&to=${iso}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.custom, true);
  assert.equal(r.data.days, 0);
  assert.ok(r.data.since > 0);
  assert.ok(r.data.until > r.data.since);
  assert.ok(r.data.windowMs > 0);
  assert.equal(r.data.totals.incidents, 3);
});

test('intervalo no passado não traz as quedas de agora', async () => {
  const r = await api.req('/api/report/outages?from=2000-01-01&to=2000-01-31');
  assert.equal(r.status, 200);
  assert.equal(r.data.custom, true);
  assert.equal(r.data.totals.incidents, 0);
  assert.equal(r.data.totals.uptimePct, null);
});

test('datas inválidas caem no comportamento de "todo o período"', async () => {
  const r = await api.req('/api/report/outages?from=xx&to=yy');
  assert.equal(r.status, 200);
  assert.equal(r.data.custom, false);
  assert.equal(r.data.days, 0);
  assert.equal(r.data.totals.incidents, 3);
});

test('calcula tempo online e detalha cada queda', async () => {
  const r = await api.req('/api/report/outages?days=0');
  assert.equal(r.status, 200);
  const unit = r.data.items.find(u => u.unitId === unitId);
  assert.ok(unit.checks > 0, 'sem verificações para calcular o tempo online');
  assert.ok(unit.uptimePct != null && unit.uptimePct >= 0 && unit.uptimePct <= 100);
  assert.ok(unit.onlineMs != null && unit.measuredMs != null);
  assert.ok(unit.eventsTotal >= 3);
  assert.ok(unit.events.length >= 3);
  for (const ev of unit.events) {
    assert.ok(ev.startedMs > 0);
    assert.ok(ev.durationMs >= 0);
    assert.equal(typeof ev.open, 'boolean');
  }
  assert.ok(r.data.totals.uptimePct != null);
  assert.ok(r.data.totals.checks > 0);
});

test('filtro por unidade mostra só aquela unidade', async () => {
  const r = await api.req(`/api/report/outages?days=0&unit=${encodeURIComponent(unitId)}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.unitId, unitId);
  assert.equal(r.data.unitName, 'Unidade Quedas');
  assert.equal(r.data.items.length, 1);
  assert.equal(r.data.items[0].unitId, unitId);
  assert.equal(r.data.items[0].count, 3);
  assert.equal(r.data.totals.units, 1);
  assert.equal(r.data.totals.incidents, 3);
});

test('filtro por unidade combina com intervalo personalizado', async () => {
  const r = await api.req(`/api/report/outages?from=2000-01-01&to=2000-01-31&unit=${encodeURIComponent(unitId)}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.custom, true);
  assert.equal(r.data.items.length, 0);
  assert.equal(r.data.totals.units, 1);
  assert.equal(r.data.totals.quietUnits, 1);
  assert.equal(r.data.totals.incidents, 0);
});

test('unidade sem quedas aparece só como resumo, não na lista', async () => {
  const r = await api.req('/api/report/outages?days=0');
  assert.equal(r.status, 200);
  assert.ok(!r.data.items.some(u => u.name === 'Unidade Sem Queda'));
  assert.ok(r.data.items.every(u => u.count > 0));
  assert.ok(r.data.totals.quietUnits >= 1);
  assert.equal(r.data.totals.units, r.data.items.length + r.data.totals.quietUnits);
});

test('unidade inexistente devolve relatório vazio', async () => {
  const r = await api.req('/api/report/outages?days=0&unit=nao_existe');
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 0);
  assert.equal(r.data.totals.incidents, 0);
  assert.equal(r.data.unitName, null);
});

test('filtro por bloco mostra só as unidades daquela aba', async () => {
  const r = await api.req('/api/report/outages?days=0&cat=ubs');
  assert.equal(r.status, 200);
  assert.equal(r.data.category, 'ubs');
  assert.equal(r.data.categoryLabel, 'UBS');
  assert.equal(r.data.unitId, null);
  assert.ok(r.data.totals.units > 0);
  assert.ok(r.data.items.every(u => u.category === 'ubs'));
  assert.ok(r.data.items.some(u => u.unitId === unitId && u.count === 3));
});

test('bloco inexistente devolve relatório vazio', async () => {
  const r = await api.req('/api/report/outages?days=0&cat=nao_existe');
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 0);
  assert.equal(r.data.totals.incidents, 0);
});

test('bloco combina com intervalo personalizado de datas', async () => {
  const r = await api.req('/api/report/outages?from=2000-01-01&to=2000-01-31&cat=ubs');
  assert.equal(r.status, 200);
  assert.equal(r.data.custom, true);
  assert.equal(r.data.category, 'ubs');
  assert.equal(r.data.totals.incidents, 0);
  assert.ok(r.data.items.every(u => u.category === 'ubs'));
});

test('relatório ordena as unidades com mais quedas primeiro', async () => {
  const r = await api.req('/api/report/outages?days=0');
  const counts = r.data.items.map(u => u.count);
  const sorted = [...counts].sort((x, y) => y - x);
  assert.deepEqual(counts, sorted);
});

test('parâmetro de período inválido vira "todo o período"', async () => {
  const r = await api.req('/api/report/outages?days=abc');
  assert.equal(r.status, 200);
  assert.equal(r.data.days, 0);
  assert.equal(r.data.since, null);
});
