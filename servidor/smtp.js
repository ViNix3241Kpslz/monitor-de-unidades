'use strict';
/* =========================================================================
   Cliente SMTP mínimo, sem dependências.
   -------------------------------------------------------------------------
   Usado apenas para alertas de queda/retorno e resumo diário. Suporta TLS
   implícito (465), STARTTLS (587/25), AUTH LOGIN/PLAIN e destinatários
   múltiplos. Não é um cliente de e-mail genérico.
   ========================================================================= */

const net = require('net');
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

const CRLF = '\r\n';
const DEFAULT_TIMEOUT = 12000;

class LineReader {
  constructor(socket) {
    this.buffer = '';
    this.lines = [];
    this.waiters = [];
    socket.on('data', chunk => this.push(chunk));
  }

  push(chunk) {
    this.buffer += chunk.toString('utf8');
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      this.lines.push(this.buffer.slice(0, idx).replace(/\r$/, ''));
      this.buffer = this.buffer.slice(idx + 1);
    }
    this.flush();
  }

  flush() {
    while (this.waiters.length && this.lines.length) {
      this.waiters.shift()(this.lines.shift());
    }
  }

  next(timeout = DEFAULT_TIMEOUT) {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SMTP: tempo esgotado')), timeout);
      this.waiters.push(line => { clearTimeout(timer); resolve(line); });
    });
  }
}

function validAddress(value) {
  const s = String(value || '').trim();
  if (!s || /[\r\n]/.test(s)) return '';
  return s;
}

function encodeHeader(value) {
  const text = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function buildMessage({ from, to, subject, text, date = new Date(), messageId = '' }) {
  const recipients = Array.isArray(to) ? to : [to];
  const body = Buffer.from(String(text || ''), 'utf8').toString('base64')
    .replace(/(.{76})/g, `$1${CRLF}`);
  const id = messageId || `<${crypto.randomUUID()}@${os.hostname() || 'localhost'}>`;
  return [
    `From: ${from}`,
    `To: ${recipients.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${id}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join(CRLF);
}

async function readReply(reader) {
  const lines = [];
  for (;;) {
    const line = await reader.next();
    lines.push(line);
    if (/^\d{3} /.test(line) || !/^\d{3}-/.test(line)) break;
  }
  return {
    code: Number(lines[0].slice(0, 3)),
    text: lines.join('\n'),
    lines,
  };
}

function connect(options) {
  const { host, port, secure, allowSelfSigned, timeout } = options;
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({
        host,
        port,
        servername: host,
        rejectUnauthorized: !allowSelfSigned,
      })
      : net.connect({ host, port });
    const event = secure ? 'secureConnect' : 'connect';
    const fail = err => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('SMTP: tempo esgotado ao conectar')), timeout);
    socket.once('error', fail);
    socket.once(event, () => {
      clearTimeout(timer);
      socket.removeListener('error', fail);
      socket.setTimeout(timeout);
      resolve(socket);
    });
  });
}

function startTls(socket, options) {
  return new Promise((resolve, reject) => {
    const secured = tls.connect({
      socket,
      servername: options.host,
      rejectUnauthorized: !options.allowSelfSigned,
    });
    secured.once('secureConnect', () => resolve(secured));
    secured.once('error', reject);
  });
}

async function sendMail(config, message = {}) {
  const host = validAddress(config.host);
  const from = validAddress(config.from);
  const recipients = (Array.isArray(config.to) ? config.to : [config.to])
    .map(validAddress).filter(Boolean).slice(0, 20);
  if (!host || !from || !recipients.length) {
    throw new Error('SMTP: host, remetente e destinatário são obrigatórios.');
  }

  const options = {
    host,
    port: Number(config.port) || 587,
    secure: config.secure === true || Number(config.port) === 465,
    allowSelfSigned: config.allowSelfSigned === true,
    timeout: Math.min(30000, Math.max(3000, Number(config.timeout) || DEFAULT_TIMEOUT)),
    requireTls: config.requireTls !== false,
  };
  let socket = await connect(options);
  let reader = new LineReader(socket);
  const command = async cmd => {
    socket.write(cmd + CRLF);
    return readReply(reader);
  };

  try {
    let reply = await readReply(reader);
    if (reply.code !== 220) throw new Error(`SMTP: saudação ${reply.code}.`);

    const ehlo = `EHLO ${os.hostname() || 'localhost'}`;
    reply = await command(ehlo);
    if (reply.code !== 250) throw new Error(`SMTP: EHLO ${reply.code}.`);
    let caps = reply.text.toUpperCase();

    if (!options.secure && /STARTTLS/.test(caps)) {
      reply = await command('STARTTLS');
      if (reply.code !== 220) throw new Error(`SMTP: STARTTLS ${reply.code}.`);
      socket = await startTls(socket, options);
      reader = new LineReader(socket);
      reply = await command(ehlo);
      if (reply.code !== 250) throw new Error(`SMTP: EHLO pós-TLS ${reply.code}.`);
      caps = reply.text.toUpperCase();
    } else if (!options.secure && options.requireTls) {
      throw new Error('SMTP: o servidor não oferece STARTTLS; conexão recusada.');
    }

    if (config.user) {
      if (!/AUTH/.test(caps)) throw new Error('SMTP: o servidor não oferece autenticação.');
      if (/AUTH[^\n]*PLAIN/.test(caps)) {
        const token = Buffer.from(`\0${config.user}\0${config.pass || ''}`, 'utf8').toString('base64');
        reply = await command(`AUTH PLAIN ${token}`);
      } else {
        reply = await command('AUTH LOGIN');
        if (reply.code === 334) {
          reply = await command(Buffer.from(String(config.user), 'utf8').toString('base64'));
        }
        if (reply.code === 334) {
          reply = await command(Buffer.from(String(config.pass || ''), 'utf8').toString('base64'));
        }
      }
      if (reply.code !== 235) throw new Error(`SMTP: autenticação ${reply.code}.`);
    }

    reply = await command(`MAIL FROM:<${from}>`);
    if (reply.code !== 250) throw new Error(`SMTP: MAIL FROM ${reply.code}.`);
    for (const rcpt of recipients) {
      reply = await command(`RCPT TO:<${rcpt}>`);
      if (reply.code !== 250 && reply.code !== 251) {
        throw new Error(`SMTP: RCPT TO ${rcpt} respondeu ${reply.code}.`);
      }
    }

    reply = await command('DATA');
    if (reply.code !== 354) throw new Error(`SMTP: DATA ${reply.code}.`);
    const data = buildMessage({
      from,
      to: recipients,
      subject: message.subject || 'Monitor de Unidades',
      text: message.text || '',
    }).split(CRLF).map(line => (line.startsWith('.') ? `.${line}` : line)).join(CRLF);
    socket.write(data + CRLF + '.' + CRLF);
    reply = await readReply(reader);
    if (reply.code !== 250) throw new Error(`SMTP: mensagem recusada (${reply.code}).`);
    try { await command('QUIT'); } catch (_) { /* encerramento best-effort */ }
    return { ok: true, recipients: recipients.length };
  } finally {
    try { socket.end(); } catch (_) { /* já encerrado */ }
  }
}

module.exports = { sendMail, buildMessage, encodeHeader, validAddress };
