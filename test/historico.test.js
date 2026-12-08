'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let app;
let api;
let targetId;

before(async () => {
  app = await startServer();
  api = app.client();
  await api.loginOk();
  const r = await api.req('/api/ips', {
    method: 'POST',
    body: {
      name: 'Unidade Histórico', category: 'sistemas',
      ips: [{ ip: '10.40.0.10', port: 80, probe: 'tcp' }],
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  targetId = r.data.item.ips[0].id;
});

after(async () => { if (app) await app.stop(); });

test('grava amostras de verificação', async () => {
  const ok = await api.req('/api/checks', {
    method: 'POST',
    body: { samples: [{ id: targetId, online: true, ms: 12, loss: 0, via: 'tcp' }] },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.stored, 1);

  const bad = await api.req('/api/checks', {
    method: 'POST',
    body: { samples: [{ id: targetId, online: false, ms: null, loss: 1, via: 'tcp' }] },
  });
  assert.equal(bad.status, 200);
  assert.equal(bad.data.stored, 1);
});

test('amostra de IP inexistente é ignorada', async () => {
  const r = await api.req('/api/checks', {
    method: 'POST',
    body: { samples: [{ id: 'tip_nao_existe', online: true }] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.stored, 0);
});

test('histórico de 24h inclui a unidade e os Checks', async () => {
  const r = await api.req('/api/history?hours=24&buckets=24');
  assert.equal(r.status, 200);
  assert.ok(r.data.checksTotal >= 2);
  assert.ok(r.data.items.some(i => i.ip === '10.40.0.10'));
});

test('parâmetros do histórico são limitados', async () => {
  const big = await api.req('/api/history?hours=99999&buckets=99999');
  assert.equal(big.status, 200);
  assert.equal(big.data.hours, 720);
  assert.equal(big.data.buckets, 96);
});

test('histórico de 30 dias usa o resumo por hora', async () => {
  const r = await api.req('/api/history?hours=720&buckets=96');
  assert.equal(r.status, 200);
  const item = r.data.items.find(i => i.ip === '10.40.0.10');
  assert.ok(item, 'unidade não apareceu no resumo de 30 dias');
  assert.ok(item.checks >= 2, `esperava ao menos 2 amostras, veio ${item.checks}`);
  assert.ok(item.uptime > 0 && item.uptime <= 100);
});

test('duas falhas abrem incidente', async () => {
  const before = await api.req('/api/incidents?hours=24');
  const openBefore = before.data.open;
  for (let i = 0; i < 2; i++) {
    await api.req('/api/checks', {
      method: 'POST',
      body: { samples: [{ id: targetId, online: false, ms: null, loss: 1, via: 'tcp' }] },
    });
  }
  const r = await api.req('/api/incidents?hours=24');
  assert.equal(r.status, 200);
  assert.ok(r.data.open >= openBefore + 1, 'incidente não foi aberto');
  assert.ok(r.data.items.some(i => i.ip === '10.40.0.10' && i.open));
});

test('voltar online fecha o incidente', async () => {
  await api.req('/api/checks', {
    method: 'POST',
    body: { samples: [{ id: targetId, online: true, ms: 8, loss: 0, via: 'tcp' }] },
  });
  const r = await api.req('/api/incidents?hours=24');
  const open = r.data.items.filter(i => i.ip === '10.40.0.10' && i.open);
  assert.equal(open.length, 0);
});

test('relatório diário responde com o resumo', async () => {
  const r = await api.req('/api/report/daily');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.ok(r.data.today && typeof r.data.today.count === 'number');
  assert.ok(r.data.week && typeof r.data.week.count === 'number');
});

test('corpo acima do limite é recusado', async () => {
  const big = 'x'.repeat(10 * 1024 * 1024 + 100);
  const res = await fetch(app.base + '/api/checks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: api.cookie },
    body: JSON.stringify({ samples: [{ id: targetId, blob: big }] }),
  });
  assert.ok([400, 413].includes(res.status), `status ${res.status}`);
});
