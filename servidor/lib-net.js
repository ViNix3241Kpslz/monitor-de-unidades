'use strict';
/* =========================================================================
   Parsers de rede (net user, LDAP, ping) e sondas TCP/ICMP/SMTP.
   -------------------------------------------------------------------------
   Extraído de lib.js para manter cada arquivo abaixo de 500 linhas.
   Reexportado por lib.js: os consumidores continuam usando require('./lib').
   ========================================================================= */

const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');

/* ---- lib/net-parse.js ---- */
function foldText(v) {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

const NET_LABEL_KEYS = {
  user: ['nome do usuario', 'nome de usuario', 'user name', 'nombre de usuario', "nom d'utilisateur", 'benutzername'],
  full: ['nome completo', 'full name', 'nombre completo', 'nom complet', 'vollstandiger name'],
  active: ['conta ativa', 'account active', 'cuenta activa', 'compte actif', 'konto aktiv'],
  upn: ['nome principal de usuario', 'nome principal do usuario', 'user principal name', 'nombre principal de usuario', "nom d'utilisateur principal"],
  comment: ['comentario do usuario', 'user comment', 'comentario del usuario', 'benutzerkommentar'],
};

/* Lê a ficha de um usuário (`net user fulano`), em português ou inglês. */
function parseNetUser(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([^:]{2,52}?)\s{2,}(.+)$/) || line.match(/^([^:]{2,52}?):\s*(.+)$/);
    if (!m) continue;
    const key = foldText(m[1]);
    const value = m[2].trim();
    for (const [field, labels] of Object.entries(NET_LABEL_KEYS)) {
      if (labels.includes(key)) out[field] = value;
    }
  }
  out.found = !!(out.user || out.full || out.active);
  out.disabled = /^(nao|no|non|nein|nicht)\b/.test(foldText(out.active || ''));
  return out;
}

/* Lê a lista de contas (`net user` / `net user /domain`). */
function parseNetUserList(text) {
  const users = [];
  let inList = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^-{10,}$/.test(line)) { inList = !inList; continue; }
    if (!inList) continue;
    if (/^(o comando|the command|el comando|der befehl|le commande)/i.test(line)) break;
    for (const token of line.split(/\s+/)) {
      if (/^[\p{L}\p{N}._$-]{1,60}$/u.test(token)) users.push(token);
    }
  }
  return [...new Set(users)];
}

/* ---- lib/ldap-parse.js ---- */
/* Escapa um valor para dentro de um filtro LDAP (RFC 4515). */
function escapeFilter(value) {
  return String(value ?? '').replace(/[\0()*\\]/g, ch => {
    const code = ch.charCodeAt(0).toString(16).padStart(2, '0');
    return '\\' + code;
  });
}

/* Lê a saída do `ldapsearch` (LDIF). Suporta valores em base64 (attr::) e
   linhas de continuação (começam com um espaço). */
function parseLdif(text) {
  const entries = [];
  let current = null;
  let last = null;

  const flush = () => {
    if (current) entries.push(current);
    current = null;
    last = null;
  };

  for (const raw of String(text || '').split(/\r?\n/)) {
    if (raw === '') { flush(); continue; }
    if (raw.startsWith('#')) continue;

    if (raw.startsWith(' ')) {
      if (current && last) {
        current.attrs[last.key][last.index] += raw.slice(1);
      }
      continue;
    }

    const colon = raw.indexOf(':');
    if (colon < 0) continue;

    const key = raw.slice(0, colon).trim();
    let rest = raw.slice(colon + 1);
    let base64 = false;
    if (rest.startsWith(':')) { base64 = true; rest = rest.slice(1); }
    if (rest.startsWith(' ')) rest = rest.slice(1);

    if (!current) current = { dn: '', attrs: {} };

    if (key.toLowerCase() === 'dn') {
      current.dn = base64 ? Buffer.from(rest, 'base64').toString('utf8') : rest;
      continue;
    }

    current.attrs[key] = current.attrs[key] || [];
    current.attrs[key].push(base64 ? Buffer.from(rest, 'base64').toString('utf8') : rest);
    last = { key, index: current.attrs[key].length - 1 };
  }

  flush();
  return entries;
}

function first(entry, name) {
  const attrs = entry && entry.attrs ? entry.attrs : {};
  const key = Object.keys(attrs).find(k => k.toLowerCase() === name.toLowerCase());
  return key && attrs[key].length ? String(attrs[key][0]) : '';
}

function isDisabled(userAccountControl) {
  const n = Number(userAccountControl);
  return Number.isFinite(n) && (n & 0x2) !== 0; // ACCOUNTDISABLE
}

/* Converte uma entrada LDAP em um usuário do painel. */
function userFromEntry(entry) {
  const account = first(entry, 'sAMAccountName') || first(entry, 'uid');
  const cn = first(entry, 'cn');
  const displayName = first(entry, 'displayName') || cn || account;
  const mail = first(entry, 'mail');
  const upn = first(entry, 'userPrincipalName');
  return {
    sam: account || upn.split('@')[0] || '',
    displayName,
    mail,
    upn,
    disabled: isDisabled(first(entry, 'userAccountControl')),
  };
}

/* Entradas que realmente têm um login (ignora objetos que não são usuário). */
function usersFromLdif(text) {
  return parseLdif(text)
    .map(userFromEntry)
    .filter(u => !!u.sam);
}

/* ---- lib/ping-parse.js ---- */
function parsePingOutput(text, count = 2, failed = false) {
  const output = String(text || '');
  const lines = output.split(/\r?\n/);
  const replies = lines.filter(line => {
    const s = line.trim();
    if (/ttl[=\s:]/i.test(s)) return true;
    return /^(?:resposta|reply|respuesta|réponse|antwort|antwort von)\b/i.test(s) &&
      /\d+(?:[.,]\d+)?\s*ms/i.test(s);
  });
  const times = [];
  for (const line of replies) {
    const m = line.match(/[=<]\s*(\d+(?:[.,]\d+)?)\s*ms/i);
    if (m) times.push(Number(m[1].replace(',', '.')));
  }
  let lossPct = null;
  const lossBefore = output.match(/(?:loss|perda|p[eé]rdida|perte|verlust)\D{0,24}(\d+(?:[.,]\d+)?)\s*%/i);
  const lossAfter = output.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+|of\s+|de\s+la\s+|des\s+)?(?:loss|perda|p[eé]rdida|perte|verlust)/i);
  if (lossAfter) lossPct = Number(lossAfter[1].replace(',', '.'));
  else if (lossBefore) lossPct = Number(lossBefore[1].replace(',', '.'));

  const recv = replies.length;
  const online = recv > 0 || (lossPct != null && lossPct < 100 && !failed);
  const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : null;
  const loss = lossPct != null
    ? Math.min(1, Math.max(0, lossPct / 100))
    : (online ? Math.max(0, 1 - recv / count) : 1);

  return {
    online,
    ms: online && avg != null ? Math.max(1, Math.round(avg)) : null,
    loss: online || loss != null ? Math.round(loss * 1000) / 1000 : null,
    sent: count,
    recv,
  };
}

/* ---- lib/probe.js ---- */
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
  /* Certificado inválido não significa serviço fora do ar. O handshake TLS
     prova que existe um listener; a sonda não envia credenciais nem dados. */
  const certError = code => /CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY|INVALID_CA|PATH_LENGTH|CRL_|ALTNAME/.test(String(code || ''));
  return new Promise(resolve => {
    const started = Date.now();
    let socket;
    try {
      /* A sonda só verifica disponibilidade: lê o banner e envia EHLO/QUIT.
         A validação TLS é feita normalmente; erros de certificado são
         tratados como serviço online, sem abrir mão da validação. */
      socket = secure
        ? tls.connect({ host: ip, port: Number(port) })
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
    socket.once('error', err => {
      const code = (err && err.code) || 'erro de conexão';
      if (secure && certError(code)) {
        greetedMs = Date.now() - started;
        return finish(true, `TLS: ${code}`);
      }
      finish(false, code);
    });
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
  foldText, NET_LABEL_KEYS, parseNetUser, parseNetUserList,
  escapeFilter, parseLdif, userFromEntry, usersFromLdif, isDisabled,
  parsePingOutput, mapLimit, probeTcp, pingHost, probeSmtp, probeHost,
};
