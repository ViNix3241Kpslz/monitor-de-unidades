'use strict';
/* Verificação de disponibilidade: TCP, ICMP (ping do sistema) e SMTP.
   Não depende de banco nem de HTTP — pode ser testado isoladamente. */

const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');
const { parsePingOutput } = require('./ping-parse');

/* Executa tarefas em paralelo com um limite (evita abrir 100 processos ping). */
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const workers = Array.from({ length: size }, async () => {
    while (true) {
      const index = next++;
      if (index >= list.length) return;
      out[index] = await fn(list[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

function probeTcp(ip, port, timeout = 1800) {
  return new Promise(resolve => {
    const started = Date.now();
    const socket = new net.Socket();
    let done = false;
    const finish = (online) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ online, ms: online ? Math.max(1, Date.now() - started) : null, loss: online ? 0 : null, via: 'tcp' });
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, ip);
  });
}

/* ICMP nativo: usa o ping do próprio sistema, sem PowerShell e sem instalar nada.
   Retorna latência média, perda de pacotes e quantidade de respostas. */
function pingHost(ip, timeout = 1500) {
  const wait = Math.min(5000, Math.max(300, Number(timeout) || 1500));
  const count = 2;
  const args = process.platform === 'win32'
    ? ['-n', String(count), '-w', String(wait), ip]
    : ['-c', String(count), '-W', String(Math.max(1, Math.ceil(wait / 1000))), ip];
  return new Promise(resolve => {
    execFile('ping', args, {
      timeout: wait * count + 1500,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    }, (error, stdout) => {
      const result = parsePingOutput(stdout, count, !!error);
      resolve({ ...result, via: 'icmp' });
    });
  });
}

/* SMTP: prova que o serviço de e-mail está de pé sem enviar mensagem.
   Lê o banner (220), envia EHLO e espera a resposta. Na porta 465 usa TLS.
   Qualquer resposta SMTP válida (2xx, 4xx ou 5xx) conta como serviço online. */
function probeSmtp(ip, port, timeout = 2000) {
  const wait = Math.min(8000, Math.max(500, Number(timeout) || 2000));
  const secure = Number(port) === 465;
  return new Promise(resolve => {
    const started = Date.now();
    let socket;
    try {
      socket = secure
        ? tls.connect({ host: ip, port: Number(port), rejectUnauthorized: false })
        : net.connect({ host: ip, port: Number(port) });
    } catch (err) {
      return resolve({ online: false, ms: null, loss: null, via: 'smtp', error: err.message });
    }
    let done = false;
    let phase = 'greet';
    let greetedMs = null;
    let buffer = '';
    const finish = (online, error) => {
      if (done) return;
      done = true;
      try { socket.write('QUIT\r\n'); } catch (_) {}
      try { socket.destroy(); } catch (_) {}
      resolve({
        online,
        ms: online ? Math.max(1, greetedMs != null ? greetedMs : Date.now() - started) : null,
        loss: online ? 0 : null,
        via: 'smtp',
        ...(error ? { error } : {}),
      });
    };
    socket.setTimeout(wait);
    socket.once('timeout', () => finish(false, 'tempo esgotado'));
    socket.once('error', err => finish(false, (err && err.code) || 'erro de conexão'));
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      let idx;
      while (!done && (idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        const m = line.match(/^(\d{3})([ -])(.*)$/);
        if (!m) continue;
        const code = Number(m[1]);
        const more = m[2] === '-';
        if (phase === 'greet') {
          if (code < 200 || code > 599) return finish(false, `resposta SMTP inesperada: ${code}`);
          if (more) continue;                 // banner com várias linhas
          greetedMs = Date.now() - started;
          if (code >= 400) return finish(true); // o servidor respondeu, mesmo recusando
          phase = 'ehlo';
          try { socket.write('EHLO monitor.local\r\n'); } catch (_) { return finish(false); }
          continue;
        }
        if (more) continue;                   // resposta EHLO com várias linhas
        return finish(true);
      }
    });
  });
}

async function probeHost(ip, port, options = {}) {
  const method = ['auto', 'icmp', 'tcp', 'smtp'].includes(options.method) ? options.method : 'auto';
  const timeout = Math.min(5000, Math.max(300, Number(options.timeout) || 1500));
  if (method === 'smtp') return probeSmtp(ip, port, timeout);
  if (method === 'icmp') return pingHost(ip, timeout);
  const tcp = await probeTcp(ip, port, Math.min(1500, timeout));
  if (tcp.online || method === 'tcp') return tcp;
  return pingHost(ip, timeout);
}

module.exports = {
  mapLimit,
  probeTcp,
  pingHost,
  probeSmtp,
  probeHost,
};
