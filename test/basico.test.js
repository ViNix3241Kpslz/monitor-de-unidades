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

test('a página inicial responde 200 e é HTML', async () => {
  const r = await api.req('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /text\/html/);
  assert.match(String(r.headers.get('content-security-policy')), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

test('/api/health responde ok sem dados internos', async () => {
  const r = await api.req('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.deepEqual(Object.keys(r.data).sort(), ['ok', 'time']);
});

test('/api/status informa a versão e a carga inicial de unidades', async () => {
  const r = await api.req('/api/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.match(String(r.data.version), /^\d+\.\d+\.\d+$/);
  assert.ok(r.data.units >= 90, `esperava ao menos 90 unidades, veio ${r.data.units}`);
  assert.equal(r.data.db, true);
});

test('/api/status não expõe caminho do banco, host nem runtime', async () => {
  const r = await api.req('/api/status');
  for (const key of ['dbPath', 'dbError', 'host', 'platform', 'node', 'dbSize']) {
    assert.equal(key in r.data, false, `campo sensível exposto: ${key}`);
  }
});

test('as páginas principais são servidas', async () => {
  for (const p of ['/admin.html', '/tv.html', '/relatorio.html']) {
    const r = await api.req(p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type') || '', /text\/html/, p);
  }
});

test('JS e CSS são servidos', async () => {
  for (const p of [
    '/app/app.js', '/app/util.js', '/app/ui.js', '/app/styles.css',
    '/app/outages.js', '/app/spreadsheet.js', '/app/base-panel.js',
    '/app/check.js', '/app/events.js', '/app/health.js', '/app/server-control.js',
    '/app/tooltip.js', '/app/unit-editor.js',
    '/vendor/xlsx.full.min.js',
  ]) {
    const r = await api.req(p);
    assert.equal(r.status, 200, p);
  }
});

test('o painel carrega os módulos novos antes de app.js', async () => {
  const res = await fetch(app.base + '/');
  const html = await res.text();
  const appPos = html.indexOf('app/app.js');
  assert.ok(appPos > 0, 'app.js não referenciado');
  for (const rel of [
    'app/ui.js', 'app/base-panel.js', 'app/check.js', 'app/events.js',
    'app/health.js', 'app/outages.js', 'app/server-control.js',
    'app/spreadsheet.js', 'app/tooltip.js', 'app/unit-editor.js',
  ]) {
    const pos = html.indexOf(rel);
    assert.ok(pos > 0, `${rel} não referenciado`);
    assert.ok(pos < appPos, `${rel} precisa ser carregado antes de app.js`);
  }
});

test('arquivos internos e segredos não são servidos', async () => {
  const paths = [
    '/servidor/banco.db', '/SERVIDOR/banco.db', '/servidor/servidor.js',
    '/office-addin/certs/localhost.key', '/office-addin/certs/localhost.crt',
    '/README.md', '/.git/config', '/.gitignore', '/package.json',
  ];
  for (const p of paths) {
    const r = await api.req(p);
    assert.ok([403, 404].includes(r.status), `${p} respondeu ${r.status}`);
  }
});

test('path traversal codificado é recusado', async () => {
  for (const p of ['/..%2F..%2FWindows/win.ini', '/app/%2e%2e/servidor/banco.db', '/app/..%5c..%5cservidor%5cbanco.db']) {
    const r = await api.req(p);
    assert.ok([400, 403, 404].includes(r.status), `${p} respondeu ${r.status}`);
  }
});

test('rota desconhecida responde 404 em JSON', async () => {
  const r = await api.req('/api/nao-existe');
  assert.equal(r.status, 404);
  assert.equal(r.data.ok, false);
});

test('JSON inválido é recusado sem derrubar o servidor', async () => {
  await api.loginOk();
  const res = await fetch(app.base + '/api/ips', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: api.cookie },
    body: '{ isso não é json',
  });
  assert.ok([400, 413].includes(res.status), `status ${res.status}`);
  const st = await api.req('/api/status');
  assert.equal(st.status, 200);
});
