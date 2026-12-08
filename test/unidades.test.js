'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let app;
let api;
let unitId;

before(async () => {
  app = await startServer();
  api = app.client();
  await api.loginOk();
});

after(async () => { if (app) await app.stop(); });

test('cria unidade com IP e contatos', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST',
    body: {
      name: 'UBS Teste Unitário', category: 'ubs',
      phone: '(11) 99999-0000', address: 'Rua de Teste, 100', note: 'criada no teste',
      ips: [{ ip: '10.20.30.40', port: 8080, label: 'porta 8080', probe: 'tcp' }],
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  unitId = r.data.id;
  assert.equal(r.data.item.name, 'UBS Teste Unitário');
  assert.equal(r.data.item.ips.length, 1);
  assert.equal(r.data.item.ips[0].port, 8080);
  assert.equal(r.data.item.ips[0].probe, 'tcp');
});

test('a unidade aparece na listagem pública', async () => {
  const r = await api.req('/api/ips');
  const found = r.data.items.find(u => u.id === unitId);
  assert.ok(found, 'unidade criada não apareceu');
  assert.equal(found.phone, '(11) 99999-0000');
  assert.equal(found.ips[0].ip, '10.20.30.40');
});

test('IP inválido é recusado', async () => {
  const r = await api.req('/api/units/' + encodeURIComponent(unitId) + '/ips', {
    method: 'POST', body: { ip: '999.1.1.1', port: 80 },
  });
  assert.equal(r.status, 400);
});

test('IP duplicado na mesma unidade é recusado', async () => {
  const r = await api.req('/api/units/' + encodeURIComponent(unitId) + '/ips', {
    method: 'POST', body: { ip: '10.20.30.40', port: 80 },
  });
  assert.equal(r.status, 409);
});

test('IP duplicado em outra unidade é recusado', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST',
    body: { name: 'Outra Unidade', category: 'ubs', ips: [{ ip: '10.20.30.40', port: 80 }] },
  });
  assert.ok([400, 409].includes(r.status), `status ${r.status}`);
});

test('adiciona e remove IP individual', async () => {
  const add = await api.req('/api/units/' + encodeURIComponent(unitId) + '/ips', {
    method: 'POST', body: { ip: '10.20.30.41', port: 443, label: 'HTTPS', probe: 'tcp' },
  });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  const target = add.data.item.ips.find(t => t.ip === '10.20.30.41');
  assert.ok(target);

  const del = await api.req('/api/units/' + encodeURIComponent(unitId) + '/ips/' + encodeURIComponent(target.id), {
    method: 'DELETE',
  });
  assert.equal(del.status, 200);
  assert.equal(del.data.item.ips.some(t => t.ip === '10.20.30.41'), false);
});

test('edita a unidade', async () => {
  const r = await api.req('/api/units/' + encodeURIComponent(unitId), {
    method: 'PUT',
    body: { name: 'UBS Teste Editada', category: 'ubs', phone: '1234', address: '', note: '' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.item.name, 'UBS Teste Editada');
  assert.equal(r.data.item.ips[0].ip, '10.20.30.40', 'editar não deve perder os IPs');
});

test('importação merge agrupa IPs da mesma unidade', async () => {
  const r = await api.req('/api/ips/import', {
    method: 'POST',
    body: {
      mode: 'merge',
      items: [
        { name: 'Escola Teste Import', category: 'escolas', ip: '10.30.0.1' },
        { name: 'Escola Teste Import', category: 'escolas', ip: '10.30.0.2' },
      ],
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.unitsAdded, 1);
  assert.equal(r.data.ipsAdded, 2);
});

test('exclui a unidade e seus IPs', async () => {
  const r = await api.req('/api/units/' + encodeURIComponent(unitId), { method: 'DELETE' });
  assert.equal(r.status, 200);
  const list = await api.req('/api/ips');
  assert.equal(list.data.items.some(u => u.id === unitId), false);
});
