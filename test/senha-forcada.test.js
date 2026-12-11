'use strict';
/* A senha de fábrica do admin não pode abrir o painel inteiro: o primeiro
   login só libera a troca de senha. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let app;
before(async () => { app = await startServer(); });
after(async () => { if (app) await app.stop(); });

function login(client, password) {
  return client.req('/api/auth/login', {
    method: 'POST', auth: false, body: { username: 'admin', password },
  });
}

test('senha de fábrica bloqueia o painel até a troca', async () => {
  const c = app.client();
  const first = await login(c, 'C00l3r@');
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.mustChangePassword, true);

  const blocked = await c.req('/api/units');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.mustChangePassword, true);

  const weak = await c.req('/api/auth/password', {
    method: 'POST', body: { current: 'C00l3r@', next: '1234' },
  });
  assert.equal(weak.status, 400);

  const changed = await c.req('/api/auth/password', {
    method: 'POST', body: { current: 'C00l3r@', next: 'SenhaForte#2026' },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.data.mustChangePassword, false);

  const units = await c.req('/api/units');
  assert.equal(units.status, 200);
  assert.ok(Array.isArray(units.data.items));

  const old = await login(app.client(), 'C00l3r@');
  assert.equal(old.status, 401);
  const novo = await login(app.client(), 'SenhaForte#2026');
  assert.equal(novo.status, 200);
  assert.equal(novo.data.mustChangePassword, false);
});
