'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { buildMessage, encodeHeader, validAddress, sendMail } = require('../servidor/smtp');

test('SMTP: monta mensagem UTF-8 com corpo base64 e CRLF', () => {
  const msg = buildMessage({
    from: 'monitor@example.org',
    to: ['ti@example.org', 'gestor@example.org'],
    subject: 'Alerta de unidade',
    text: 'UBS Centro caiu.\nVoltou?',
    date: new Date('2026-12-11T12:00:00Z'),
    messageId: '<teste@example.org>',
  });
  assert.match(msg, /^From: monitor@example\.org\r\n/);
  assert.match(msg, /^To: ti@example\.org, gestor@example\.org\r\n/m);
  assert.match(msg, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(msg, /Content-Transfer-Encoding: base64/);
  assert.match(msg, /^Message-ID: <teste@example\.org>$/m);
  assert.match(msg, /\r\n\r\n/);
  const body = msg.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'UBS Centro caiu.\nVoltou?');
});

test('SMTP: cabeçalho não aceita injeção de linha', () => {
  const encoded = encodeHeader('Assunto\r\nBcc: invasor@example.org');
  assert.doesNotMatch(encoded, /[\r\n]/);
  assert.equal(validAddress('a@example.org\r\nBcc: x@example.org'), '');
  assert.equal(validAddress('a@example.org'), 'a@example.org');
});

test('SMTP: envia por socket real com AUTH PLAIN', async () => {
  let received = '';
  const server = net.createServer(socket => {
    let buffer = '';
    let dataMode = false;
    let data = '';
    socket.write('220 localhost ESMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (dataMode) {
          if (line === '.') {
            dataMode = false;
            received = data;
            socket.write('250 2.0.0 mensagem aceita\r\n');
          } else {
            data += line.replace(/^\.\./, '.') + '\n';
          }
          continue;
        }
        if (/^EHLO/i.test(line)) socket.write('250-localhost\r\n250-AUTH PLAIN\r\n250 SIZE 1000000\r\n');
        else if (/^AUTH PLAIN/i.test(line)) socket.write('235 2.7.0 autenticado\r\n');
        else if (/^MAIL FROM:/i.test(line)) socket.write('250 2.1.0 ok\r\n');
        else if (/^RCPT TO:/i.test(line)) socket.write('250 2.1.5 ok\r\n');
        else if (/^DATA/i.test(line)) { dataMode = true; socket.write('354 envie os dados\r\n'); }
        else if (/^QUIT/i.test(line)) { socket.write('221 tchau\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await sendMail({
      host: '127.0.0.1',
      port: server.address().port,
      secure: false,
      requireTls: false,
      user: 'monitor',
      pass: 'segredo',
      from: 'monitor@example.org',
      to: ['ti@example.org'],
      timeout: 5000,
    }, { subject: 'Alerta', text: 'UBS Centro caiu.' });
    assert.equal(result.recipients, 1);
    assert.match(received, /^From: monitor@example\.org$/m);
    assert.match(received, /^To: ti@example\.org$/m);
    const body = received.split('\n\n')[1].replace(/\n/g, '');
    assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'UBS Centro caiu.');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
