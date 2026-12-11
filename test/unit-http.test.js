'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const {
  parseCookies, isOriginAllowed, cookieSecure, panelCookieHeader, adminCookieHeader,
  readJson, createFailLimiter, createBurstLimiter, createSecurity,
} = require('../servidor/http');
const { createSampler } = require('../servidor/services');

test('parseCookies lê cookies simples e codificados', () => {
  const out = parseCookies('sid=abc; psid=xyz%3D1; vazio=');
  assert.equal(out.sid, 'abc');
  assert.equal(out.psid, 'xyz=1');
  assert.equal(out.vazio, '');
});

test('isOriginAllowed aceita mesma origem, localhost e origens extras', () => {
  assert.equal(isOriginAllowed({ headers: { origin: 'http://127.0.0.1:8787', host: '127.0.0.1:8787' } }), true);
  assert.equal(isOriginAllowed({ headers: { origin: 'https://evil.example', host: '127.0.0.1:8787' } }), false);
  assert.equal(isOriginAllowed({ headers: { origin: 'http://localhost:3000', host: '127.0.0.1:8787' } }), true);
  assert.equal(isOriginAllowed({ headers: { origin: 'https://painel.local', host: '127.0.0.1:8787' } }, ['https://painel.local']), true);
  assert.equal(isOriginAllowed({ headers: { origin: 'null' } }), false);
});

test('cookies de sessão têm HttpOnly, SameSite e Secure atrás de HTTPS', () => {
  const req = { headers: { 'x-forwarded-proto': 'https' } };
  assert.equal(cookieSecure(req), true);
  const panel = panelCookieHeader(req, 'tok', true, false, { sessionMs: 1000 });
  assert.match(panel, /psid=tok/);
  assert.match(panel, /HttpOnly/);
  assert.match(panel, /SameSite=Strict/);
  assert.match(panel, /Max-Age=1/);
  assert.match(panel, /Secure/);

  const admin = adminCookieHeader(req, 'abc', false, { sessionMs: 2000 });
  assert.match(admin, /sid=abc/);
  assert.match(admin, /Max-Age=2/);

  assert.match(panelCookieHeader({ headers: {} }, '', false, true), /Max-Age=0/);
});

test('readJson lê corpo e recusa JSON inválido com status 400', async () => {
  const ok = Readable.from([Buffer.from('{"a":1}')]);
  assert.deepEqual(await readJson(ok), { a: 1 });

  const empty = Readable.from([]);
  assert.deepEqual(await readJson(empty), {});

  const bad = Readable.from([Buffer.from('{oops')]);
  await assert.rejects(readJson(bad), err => err.status === 400);
});

test('limite de falhas bloqueia, reseta e expira', () => {
  const limiter = createFailLimiter({ max: 2, windowMs: 50 });
  assert.equal(limiter.blocked('ip'), false);
  limiter.fail('ip');
  limiter.fail('ip');
  assert.equal(limiter.blocked('ip'), true);
  limiter.reset('ip');
  assert.equal(limiter.blocked('ip'), false);
  limiter.fail('ip');
  limiter.sweep(Date.now() + 100);
  assert.equal(limiter.blocked('ip'), false);
});

test('limite de rajada conta todas as chamadas', () => {
  const limiter = createBurstLimiter({ max: 2, windowMs: 1000 });
  assert.equal(limiter.allow('ip'), true);
  assert.equal(limiter.allow('ip'), true);
  assert.equal(limiter.allow('ip'), false);
  assert.equal(limiter.allow('outro'), true);
});

function fakeReq(headers = {}, remote = '8.8.8.8') {
  return { headers, socket: { remoteAddress: remote } };
}

function fakeSettings(allowWrite = true) {
  return { get: (key, fallback) => (key === 'allow_write' ? (allowWrite ? '1' : '0') : fallback) };
}

function noSessions() {
  return { getSession: () => null, getPanelSession: () => null };
}

test('writeGate exige sessão/token/local e bloqueia CSRF', () => {
  const config = { TRUST_LOCAL: false, TRUST_PROXY: false, ADDIN_TOKEN: 'segredo', EXTRA_ORIGINS: [] };
  const security = createSecurity({ config, settings: fakeSettings(), sessions: noSessions() });

  assert.equal(security.writeGate(fakeReq()).code, 401);
  assert.equal(security.writeGate(fakeReq({ origin: 'https://evil.example' })).code, 403);
  assert.equal(security.writeGate(fakeReq({ authorization: 'Bearer segredo' })).ok, true);
  assert.equal(security.writeGate(fakeReq({ authorization: 'Bearer outro' })).code, 401);
  assert.equal(security.tokenAllowed(fakeReq({ authorization: 'Bearer segredo' })), true);
  assert.equal(security.tokenAllowed(fakeReq({ authorization: 'Bearer segredo ' })), true);
  assert.equal(security.tokenAllowed(fakeReq({ authorization: 'Basic segredo' })), false);

  const readOnly = createSecurity({
    config: { TRUST_LOCAL: true, TRUST_PROXY: false, ADDIN_TOKEN: '', EXTRA_ORIGINS: [] },
    settings: fakeSettings(false),
    sessions: noSessions(),
  });
  assert.equal(readOnly.writeGate(fakeReq({}, '127.0.0.1')).code, 403);
});

test('writeGate libera loopback confiável e sessão admin do painel', () => {
  const local = createSecurity({
    config: { TRUST_LOCAL: true, TRUST_PROXY: false, ADDIN_TOKEN: '', EXTRA_ORIGINS: [] },
    settings: fakeSettings(),
    sessions: noSessions(),
  });
  assert.equal(local.writeGate(fakeReq({}, '127.0.0.1')).ok, true);
  assert.equal(local.writeGate(fakeReq({}, '10.1.1.1')).code, 401);

  const panel = createSecurity({
    config: { TRUST_LOCAL: false, TRUST_PROXY: false, ADDIN_TOKEN: '', EXTRA_ORIGINS: [] },
    settings: fakeSettings(),
    sessions: { getSession: () => null, getPanelSession: () => ({ role: 'admin' }) },
  });
  assert.equal(panel.writeGate(fakeReq()).ok, true);
});

test('coletor: última coleta externa vem do banco', () => {
  const values = new Map([['sampler_enabled', '1'], ['sampler_interval', '120']]);
  const settings = { get: (k, f) => (values.has(k) ? values.get(k) : f) };
  const units = { listProbeTargets: () => [] };
  const queries = [];
  const db = {
    prepare(sql) {
      return {
        get(arg) {
          queries.push({ sql, arg });
          if (sql.includes('MAX(ts_ms)')) return { at: 1700000000000 };
          return { total: 3, online: 2 };
        },
      };
    },
  };
  const sampler = createSampler({
    db, settings, units,
    checks: { record() {} },
    probe: {},
    logger: { warn() {} },
  });

  assert.deepEqual(sampler.lastSummary(), { at: 1700000000000, online: 2, count: 3 });
  assert.equal(queries.length, 2);
  assert.match(queries[1].sql, /WHERE ts_ms = \?/);
  assert.equal(queries[1].arg, 1700000000000);

  sampler.state.lastAt = 123;
  sampler.state.lastOnline = 1;
  sampler.state.lastCount = 1;
  assert.deepEqual(sampler.lastSummary(), { at: 123, online: 1, count: 1 });
  assert.equal(queries.length, 2, 'estado local tem prioridade');
});

test('coletor grava resultados e atualiza o estado', async () => {
  const values = new Map([['sampler_enabled', '1'], ['sampler_interval', '10']]);
  const settings = { get: (k, f) => (values.has(k) ? values.get(k) : f) };
  const units = {
    listProbeTargets: () => [
      { id: 't1', ip: '10.0.0.1', port: 80, probe: 'tcp', name: 'Um' },
      { id: 't2', ip: '10.0.0.2', port: 80, probe: 'tcp', name: 'Dois' },
    ],
  };
  const records = [];
  const checks = { record: (...args) => records.push(args) };
  const probe = {
    mapLimit: async (list, limit, fn) => Promise.all(list.map(fn)),
    probeHost: async ip => ({ online: ip.endsWith('.1'), ms: 5, loss: 0, via: 'tcp' }),
  };
  const sampler = createSampler({ settings, units, checks, probe, logger: { warn() {} } });

  assert.equal(sampler.enabled(), true);
  assert.equal(sampler.seconds(), 30, 'intervalo mínimo de 30s');
  assert.equal(await sampler.sampleAll(), 2);
  assert.equal(records.length, 2);
  assert.equal(sampler.state.lastCount, 2);
  assert.equal(sampler.state.lastOnline, 1);
  assert.ok(sampler.state.lastAt > 0);

  values.set('sampler_enabled', '0');
  assert.equal(await sampler.sampleAll(), 0);
  values.set('sampler_interval', '9999');
  assert.equal(sampler.seconds(), 3600);
});
