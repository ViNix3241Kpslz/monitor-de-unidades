'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let app;
let api;

before(async () => {
  app = await startServer();
  api = app.client();
});

after(async () => { if (app) await app.stop(); });

test('rotas do admin exigem sessão', async () => {
  for (const p of ['/api/admin/overview', '/api/admin/settings', '/api/admin/audit']) {
    const r = await api.req(p, { auth: false });
    assert.equal(r.status, 401, p);
  }
  const s = await api.req('/api/admin/session', { auth: false });
  assert.equal(s.status, 200);
  assert.equal(s.data.authenticated, false);
});

test('login e visão geral', async () => {
  const login = await api.login('admin123');
  assert.equal(login.status, 200);
  assert.equal(login.data.mustChangePassword, true);
  const s = await api.req('/api/admin/session');
  assert.equal(s.data.authenticated, true);
  assert.equal(s.data.mustChangePassword, true);

  const r = await api.req('/api/admin/overview');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.ok(r.data.units >= 90);
  assert.ok('dbPath' in r.data, 'o admin pode ver o caminho do banco');
  assert.equal(r.data.defaultPassword, true);
});

test('senha padrão bloqueia alterações administrativas', async () => {
  const r = await api.req('/api/admin/categories', {
    method: 'POST', body: { label: 'Aba Bloqueada' },
  });
  assert.equal(r.status, 403);
  assert.equal(r.data.mustChangePassword, true);
});

test('troca a senha e limpa o aviso de senha padrão', async () => {
  const wrong = await api.req('/api/admin/password', {
    method: 'POST', body: { current: 'errada', next: 'NovaSenha#2026' },
  });
  assert.equal(wrong.status, 400);

  const ok = await api.req('/api/admin/password', {
    method: 'POST', body: { current: 'admin123', next: 'NovaSenha#2026' },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));

  const c = app.client();
  const login = await c.login('NovaSenha#2026');
  assert.equal(login.status, 200);
  assert.equal(login.data.mustChangePassword, false);

  const old = await c.login('admin123');
  assert.equal(old.status, 401);
});

test('cria, renomeia e exclui uma aba', async () => {
  const created = await api.req('/api/admin/categories', {
    method: 'POST', body: { label: 'Aba de Teste', icon: '🧪' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const key = created.data.item.key;

  const renamed = await api.req('/api/admin/categories/' + encodeURIComponent(key), {
    method: 'PUT', body: { label: 'Aba Renomeada' },
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.item.label, 'Aba Renomeada');

  const removed = await api.req('/api/admin/categories/' + encodeURIComponent(key), { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.items.some(c => c.key === key), false);
});

test('não exclui aba que tem unidades', async () => {
  const cat = await api.req('/api/admin/categories', {
    method: 'POST', body: { label: 'Aba Ocupada' },
  });
  const key = cat.data.item.key;
  await api.req('/api/ips', {
    method: 'POST', body: { name: 'Unidade da Aba', category: key, ips: [] },
  });
  const del = await api.req('/api/admin/categories/' + encodeURIComponent(key), { method: 'DELETE' });
  assert.equal(del.status, 409);
});

test('atualiza configurações e audita', async () => {
  const r = await api.req('/api/admin/settings', {
    method: 'POST', body: { appName: 'Monitor de Teste', samplerInterval: 300 },
  });
  assert.equal(r.status, 200);
  const s = await api.req('/api/admin/settings');
  assert.equal(s.data.appName, 'Monitor de Teste');
  assert.equal(s.data.samplerInterval, 300);

  const audit = await api.req('/api/admin/audit?limit=20');
  assert.equal(audit.status, 200);
  assert.ok(audit.data.items.some(i => i.action === 'configuracoes'));
});

test('backup do banco é baixado', async () => {
  const r = await api.req('/api/admin/backup');
  assert.equal(r.status, 200);
  assert.match(String(r.headers.get('content-disposition')), /attachment/i);
});

test('bloqueia após tentativas erradas', async () => {
  const c = app.client();
  let blocked = false;
  for (let i = 0; i < 12; i++) {
    const r = await c.login('senha-errada-' + i);
    if (r.status === 429) { blocked = true; break; }
  }
  assert.equal(blocked, true, 'o limite de login não bloqueou');
});
