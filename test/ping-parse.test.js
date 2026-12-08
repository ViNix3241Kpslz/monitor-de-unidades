'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parsePingOutput } = require('../servidor/lib/ping-parse');

test('interpreta saída do ping do Windows em português', () => {
  const out = [
    'Disparando 10.0.0.1 com 32 bytes de dados:',
    'Resposta de 10.0.0.1: bytes=32 tempo=3ms TTL=64',
    'Resposta de 10.0.0.1: bytes=32 tempo=4ms TTL=64',
    '',
    'Estatísticas do Ping para 10.0.0.1:',
    '    Pacotes: Enviados = 2, Recebidos = 2, Perdidos = 0 (0% de perda),',
  ].join('\n');
  assert.deepEqual(parsePingOutput(out, 2), {
    online: true, ms: 4, loss: 0, sent: 2, recv: 2,
  });
});

test('interpreta 100% de perda como offline', () => {
  const out = [
    'Disparando 10.0.0.2 com 32 bytes de dados:',
    'Esgotado o tempo limite do pedido.',
    'Esgotado o tempo limite do pedido.',
    '',
    '    Pacotes: Enviados = 2, Recebidos = 0, Perdidos = 2 (100% de perda),',
  ].join('\n');
  assert.deepEqual(parsePingOutput(out, 2, true), {
    online: false, ms: null, loss: 1, sent: 2, recv: 0,
  });
});

test('interpreta saída do Linux em inglês', () => {
  const out = [
    'PING 8.8.8.8 (8.8.8.8) 56(84) bytes of data.',
    '64 bytes from 8.8.8.8: icmp_seq=1 ttl=117 time=12.3 ms',
    '64 bytes from 8.8.8.8: icmp_seq=2 ttl=117 time=14.1 ms',
    '',
    '--- 8.8.8.8 ping statistics ---',
    '2 packets transmitted, 2 received, 0% packet loss, time 1001ms',
  ].join('\n');
  assert.deepEqual(parsePingOutput(out, 2), {
    online: true, ms: 13, loss: 0, sent: 2, recv: 2,
  });
});

test('interpreta resposta do Windows em inglês', () => {
  const out = [
    'Pinging 10.0.0.3 with 32 bytes of data:',
    'Reply from 10.0.0.3: bytes=32 time=5ms TTL=128',
    'Reply from 10.0.0.3: bytes=32 time=7ms TTL=128',
    '',
    '    Packets: Sent = 2, Received = 2, Lost = 0 (0% loss),',
  ].join('\n');
  assert.deepEqual(parsePingOutput(out, 2), {
    online: true, ms: 6, loss: 0, sent: 2, recv: 2,
  });
});

test('perda parcial mantém online com a taxa correta', () => {
  const out = [
    'Resposta de 10.0.0.4: bytes=32 tempo=9ms TTL=64',
    '',
    '    Pacotes: Enviados = 2, Recebidos = 1, Perdidos = 1 (50% de perda),',
  ].join('\n');
  assert.deepEqual(parsePingOutput(out, 2), {
    online: true, ms: 9, loss: 0.5, sent: 2, recv: 1,
  });
});

test('saída vazia com erro é offline', () => {
  assert.deepEqual(parsePingOutput('', 2, true), {
    online: false, ms: null, loss: 1, sent: 2, recv: 0,
  });
});
