'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { probeTcp, probeHost, mapLimit } = require('../servidor/lib/probe');

function listen(server) {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

test('probeTcp identifica porta aberta e fechada', async () => {
  const server = net.createServer(socket => socket.destroy());
  const port = await listen(server);
  try {
    const open = await probeTcp('127.0.0.1', port, 500);
    assert.equal(open.online, true);
    assert.equal(open.via, 'tcp');
    assert.ok(open.ms >= 1);

    const probe = await probeHost('127.0.0.1', port, { method: 'tcp', timeout: 500 });
    assert.equal(probe.online, true);
    assert.equal(probe.via, 'tcp');
  } finally {
    await close(server);
  }

  const closed = await probeTcp('127.0.0.1', port, 300);
  assert.equal(closed.online, false);
  assert.equal(closed.ms, null);
  assert.equal(closed.via, 'tcp');
});

test('mapLimit lida com lista vazia e limite maior que a lista', async () => {
  assert.deepEqual(await mapLimit([], 5, async x => x), []);
  const out = await mapLimit([1, 2], 99, async x => x + 1);
  assert.deepEqual(out, [2, 3]);
});

test('probeHost rejeita método desconhecido e usa TCP', async () => {
  const server = net.createServer(socket => socket.destroy());
  const port = await listen(server);
  try {
    const r = await probeHost('127.0.0.1', port, { method: 'inexistente', timeout: 400 });
    assert.equal(r.via, 'tcp');
    assert.equal(r.online, true);
  } finally {
    await close(server);
  }
});
