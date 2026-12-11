'use strict';
/* Login e gestão de usuários do painel agora são feitos no servidor (S2/E4). */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let app;
let adminPassword = 'C00l3r@';

before(async () => { app = await startServer(); });
after(async () => { if (app) await app.stop(); });

function panelLogin(client, username, password) {
  return client.req('/api/auth/login', {
    method: 'POST', auth: false, body: { username, password },
  });
}

/* O primeiro login com a senha de fábrica força a troca. O helper troca uma
   vez e passa a usar a senha forte nas próximas conexões. */
async function loginAdmin(client) {
  const r = await panelLogin(client, 'admin', adminPassword);
  if (r.status !== 200) return r;
  if (r.data.mustChangePassword) {
    const changed = await client.req('/api/auth/password', {
      method: 'POST',
      body: { current: adminPassword, next: 'SenhaPainel#2026' },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    adminPassword = 'SenhaPainel#2026';
  }
  return r;
}

test('login do painel valida no servidor e cria cookie HttpOnly', async () => {
  const c = app.client();
  const r = await loginAdmin(c);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.username, 'admin');
  assert.equal(r.data.user.role, 'admin');
  assert.equal(r.data.mustChangePassword, true);
  const set = r.headers.get('set-cookie') || '';
  assert.match(set, /psid=/);
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Strict/i);

  const me = await c.req('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.authenticated, true);
  assert.equal(me.data.user.name, 'Administrador');
});

test('senha errada e usuário inexistente respondem igual', async () => {
  const c = app.client();
  const wrong = await panelLogin(c, 'admin', 'nao-e-a-senha');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.error, 'Usuário ou senha incorretos.');
  const missing = await panelLogin(c, 'ninguem', 'x');
  assert.equal(missing.status, 401);
  assert.equal(missing.data.error, 'Usuário ou senha incorretos.');
});

test('sem login, gestão de usuários exige sessão', async () => {
  const c = app.client();
  const r = await c.req('/api/auth/users');
  assert.equal(r.status, 401);
});

test('perfil viewer entra, mas não gerencia usuários nem grava', async () => {
  const v = app.client();
  const r = await panelLogin(v, 'teste', '1234');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.role, 'viewer');

  const users = await v.req('/api/auth/users');
  assert.equal(users.status, 403);

  const write = await v.req('/api/ips', {
    method: 'POST',
    body: { name: 'Tentativa Viewer', category: 'ubs', ips: [] },
  });
  assert.equal(write.status, 401);
});

test('sessão admin do painel permite gravar na rede', async () => {
  const c = app.client();
  const login = await loginAdmin(c);
  assert.equal(login.status, 200);
  const r = await c.req('/api/ips', {
    method: 'POST',
    body: { name: 'Unidade pelo Painel', category: 'ubs', ips: [{ ip: '10.20.30.40', port: 80, probe: 'tcp' }] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.item.name, 'Unidade pelo Painel');
});

test('admin cria, altera a senha, promove e exclui usuário', async () => {
  const admin = app.client();
  assert.equal((await loginAdmin(admin)).status, 200);

  const created = await admin.req('/api/auth/users', {
    method: 'POST',
    body: { name: 'Fulano de Tal', username: 'fulano.tal', role: 'viewer', password: 'SenhaForte#2026' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.item.username, 'fulano.tal');

  const list = await admin.req('/api/auth/users');
  assert.equal(list.status, 200);
  assert.ok(list.data.items.some(u => u.username === 'fulano.tal'));
  assert.ok(list.data.items.some(u => u.username === 'admin' && u.builtin));

  const updated = await admin.req('/api/auth/users/fulano.tal', {
    method: 'PUT',
    body: { password: 'OutraForte#2026', role: 'admin' },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.item.role, 'admin');

  const oldLogin = await panelLogin(app.client(), 'fulano.tal', 'SenhaForte#2026');
  assert.equal(oldLogin.status, 401);

  const novo = app.client();
  const newLogin = await panelLogin(novo, 'fulano.tal', 'OutraForte#2026');
  assert.equal(newLogin.status, 200);
  assert.equal(newLogin.data.user.role, 'admin');

  const removed = await admin.req('/api/auth/users/fulano.tal', { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const after = await panelLogin(app.client(), 'fulano.tal', 'OutraForte#2026');
  assert.equal(after.status, 401);
});

test('usuário padrão não pode ser excluído e logout encerra a sessão', async () => {
  const c = app.client();
  assert.equal((await loginAdmin(c)).status, 200);

  const del = await c.req('/api/auth/users/admin', { method: 'DELETE' });
  assert.equal(del.status, 400);

  assert.equal((await c.req('/api/auth/logout', { method: 'POST' })).status, 200);
  const me = await c.req('/api/auth/me');
  assert.equal(me.data.authenticated, false);
  const users = await c.req('/api/auth/users');
  assert.equal(users.status, 401);
});
