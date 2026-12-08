'use strict';
/* Token dedicado do add-in/serviço (MONITOR_ADDIN_TOKEN). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

const TOKEN = 'token-de-teste-1234567890';

async function post(base, path, body, headers = {}) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('sem token, a escrita pela rede é recusada', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.base, '/api/ips', {
      name: 'Sem token', category: 'ubs', ips: [{ ip: '10.99.0.1', port: 80 }],
    });
    assert.equal(res.status, 401);
  } finally {
    await srv.stop();
  }
});

test('token correto autentica a escrita do add-in', async () => {
  const srv = await startServer({ MONITOR_ADDIN_TOKEN: TOKEN });
  try {
    const res = await post(srv.base, '/api/ips', {
      name: 'Token OK', category: 'ubs', ips: [{ ip: '10.99.0.2', port: 80 }],
    }, {
      Authorization: `Bearer ${TOKEN}`,
    });
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.item.name, 'Token OK');
  } finally {
    await srv.stop();
  }
});

test('token errado é recusado e não vaza o segredo', async () => {
  const srv = await startServer({ MONITOR_ADDIN_TOKEN: TOKEN });
  try {
    const res = await post(srv.base, '/api/ips', {
      name: 'Token errado', category: 'ubs', ips: [{ ip: '10.99.0.3', port: 80 }],
    }, {
      Authorization: 'Bearer token-errado',
    });
    assert.equal(res.status, 401);
    const text = await res.text();
    assert.ok(!text.includes(TOKEN));
  } finally {
    await srv.stop();
  }
});
