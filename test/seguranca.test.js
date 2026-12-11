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

test('cabeçalhos de segurança e CORS restrito', async () => {
  const r = await api.req('/api/status', { headers: { Origin: 'https://evil.example' } });
  assert.match(String(r.headers.get('content-security-policy')), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});

test('CORS aceita a própria origem', async () => {
  const r = await api.req('/api/status', { headers: { Origin: app.base } });
  assert.equal(r.headers.get('access-control-allow-origin'), app.base);
});

test('escrita pela rede sem sessão é recusada (S1)', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST', auth: false,
    body: { name: 'Invasor', category: 'ubs', ips: [] },
  });
  assert.equal(r.status, 401);
});

test('escrita com origem externa é recusada (S3/CSRF)', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST', auth: false,
    headers: { Origin: 'https://evil.example' },
    body: { name: 'Invasor', category: 'ubs', ips: [] },
  });
  assert.equal(r.status, 403);
});

test('login errado responde 401', async () => {
  const r = await api.login('senha-errada');
  assert.equal(r.status, 401);
});

test('login correto cria cookie HttpOnly e SameSite', async () => {
  const r = await api.loginOk('admin123');
  const set = r.headers.get('set-cookie') || '';
  assert.match(set, /sid=/);
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Strict/i);
  assert.equal(r.data.mustChangePassword, true, 'a senha de fábrica deve exigir troca');
});

test('escrita com sessão funciona', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST',
    body: { name: 'Unidade Segura', category: 'ubs', ips: [{ ip: '10.10.10.10', port: 80, probe: 'tcp' }] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.item.name, 'Unidade Segura');
});

test('/api/ping pela rede só aceita alvos cadastrados (S6)', async () => {
  const unknown = await api.req('/api/ping', {
    method: 'POST',
    body: { targets: [{ ip: '10.255.255.1', port: 80 }] },
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.results[0].error, 'Alvo não cadastrado');

  const known = await api.req('/api/ping', {
    method: 'POST',
    body: { targets: [{ ip: '10.10.10.10', port: 80, timeout: 300 }], method: 'tcp' },
  });
  assert.equal(known.status, 200);
  assert.equal(known.data.results.length, 1);
  assert.notEqual(known.data.results[0].error, 'Alvo não cadastrado');
});

test('webhook para localhost/rede interna é recusado (S12)', async () => {
  for (const webhookUrl of ['http://127.0.0.1/hook', 'http://localhost:9999/x', 'http://169.254.169.254/latest']) {
    const r = await api.req('/api/admin/settings', { method: 'POST', body: { webhookUrl } });
    assert.equal(r.status, 400, webhookUrl);
  }
});

test('cookie recebe Secure atrás de HTTPS', async () => {
  const c = app.client();
  const r = await c.req('/api/admin/login', {
    method: 'POST', auth: false,
    headers: { 'X-Forwarded-Proto': 'https' },
    body: { password: api.adminPassword },
  });
  assert.match(r.headers.get('set-cookie') || '', /;\s*Secure/i);
});

test('Sec-Fetch-Site de outra origem bloqueia escrita mesmo com sessão', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
    body: { name: 'CSRF moderno', category: 'ubs', ips: [] },
  });
  assert.equal(r.status, 403);
});

test('Sec-Fetch-Site same-origin permite escrita autenticada', async () => {
  const r = await api.req('/api/ips', {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'same-origin' },
    body: { name: 'Origem confiável', category: 'ubs', ips: [] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
});

test('respostas incluem nosniff e Permissions-Policy', async () => {
  const r = await api.req('/');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(String(r.headers.get('permissions-policy')), /camera=\(\)/);
});

test('proxy confiável usa o último X-Forwarded-For e não libera escrita remota', async () => {
  const proxied = await startServer({ MONITOR_TRUST_PROXY: '1', MONITOR_TRUST_LOCAL: '1' });
  try {
    const c = proxied.client();
    const remote = await c.req('/api/ips', {
      method: 'POST', auth: false,
      headers: { 'X-Forwarded-For': '8.8.8.8' },
      body: { name: 'Remoto', category: 'ubs', ips: [] },
    });
    assert.equal(remote.status, 401);

    /* O primeiro valor é controlado pelo cliente; o proxy acrescenta o IP
       real no fim. Um 127.0.0.1 forjado não pode liberar a escrita (A3). */
    const spoofed = await c.req('/api/ips', {
      method: 'POST', auth: false,
      headers: { 'X-Forwarded-For': '127.0.0.1, 203.0.113.9' },
      body: { name: 'Forjado', category: 'ubs', ips: [] },
    });
    assert.equal(spoofed.status, 401);

    const spoofedOnly = await c.req('/api/ips', {
      method: 'POST', auth: false,
      headers: { 'X-Forwarded-For': '127.0.0.1' },
      body: { name: 'Local', category: 'ubs', ips: [] },
    });
    assert.equal(spoofedOnly.status, 401);
  } finally {
    await proxied.stop();
  }
});

/* ---- A1: leituras exigem sessão ---- */
test('GET /api/units sem sessão responde 401 (A1)', async () => {
  const anon = app.client();
  const r = await anon.req('/api/units');
  assert.equal(r.status, 401);
});

test('GET /api/history sem sessão responde 401 (A1)', async () => {
  const anon = app.client();
  const r = await anon.req('/api/history?days=1');
  assert.equal(r.status, 401);
});

test('GET /api/units com sessão do painel responde 200 (A1)', async () => {
  const c = app.client();
  let used = 'C00l3r@';
  let login = await c.req('/api/auth/login', {
    method: 'POST', auth: false, body: { username: 'admin', password: used },
  });
  if (login.status !== 200) {
    used = api.adminPassword;
    login = await c.req('/api/auth/login', {
      method: 'POST', auth: false, body: { username: 'admin', password: used },
    });
  }
  assert.equal(login.status, 200, JSON.stringify(login.data));
  if (login.data.mustChangePassword) {
    const changed = await c.req('/api/auth/password', {
      method: 'POST', body: { current: used, next: 'PainelForte#2026' },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
  }
  const r = await c.req('/api/units');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.items));
});

test('GET /api/domain/search sem admin responde 401/403 (A2)', async () => {
  const anon = app.client();
  assert.equal((await anon.req('/api/domain/search?q=jo')).status, 401);

  const viewer = app.client();
  const login = await viewer.req('/api/auth/login', {
    method: 'POST', auth: false, body: { username: 'teste', password: '1234' },
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal((await viewer.req('/api/domain/search?q=jo')).status, 403);
});

test('TRUST_LOCAL desligado por padrão bloqueia escrita local (A4)', async () => {
  const strict = await startServer({ MONITOR_TRUST_LOCAL: null });
  try {
    const c = strict.client();
    const r = await c.req('/api/ips', {
      method: 'POST', auth: false,
      body: { name: 'Sem login', category: 'ubs', ips: [] },
    });
    assert.equal(r.status, 401);
  } finally {
    await strict.stop();
  }
});
