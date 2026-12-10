'use strict';
/* =========================================================================
   Utilit?rios, configura??o e sondas do servidor.
   -------------------------------------------------------------------------
   Consolidado a partir de config.js e de servidor/lib/*.js. Re?ne caminhos,
   constantes de ambiente, datas, valida??o, hashes, parsers e probe TCP/ICMP.
   ========================================================================= */

const path = require('path');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { execFile } = require('child_process');

/* ---- config.js ---- */
const SERVER_DIR = __dirname;
const ROOT = path.resolve(__dirname, '..');
const HOST = process.env.MONITOR_HOST || '127.0.0.1';
const PORT = Number(process.env.MONITOR_PORT || 8787);
const DB_PATH = process.env.MONITOR_DB
  ? path.resolve(process.env.MONITOR_DB)
  : path.join(__dirname, 'banco.db');
const VERSION = '3.9.0';
const STARTED_AT = Date.now();
const SESSION_MS = 8 * 60 * 60 * 1000;
const MAX_BODY = 10 * 1024 * 1024;

/* Segurança: por padrão só a própria máquina (loopback) grava sem sessão.
   Em Docker/rede, use MONITOR_TRUST_LOCAL=0 e autentique no admin. */
const TRUST_LOCAL = process.env.MONITOR_TRUST_LOCAL !== '0';
const SECURE_COOKIES = process.env.MONITOR_SECURE_COOKIES === '1';
/* Só confie em X-Forwarded-For quando houver um proxy reverso seu na frente. */
const TRUST_PROXY = process.env.MONITOR_TRUST_PROXY === '1';
/* Token dedicado do add-in/serviço para servidor central (Bearer). Vazio =
   desligado; o add-in local continua usando a confiança de loopback. */
const ADDIN_TOKEN = String(process.env.MONITOR_ADDIN_TOKEN || '').trim();

/* LDAP opcional: quando URL e BASE existem, a consulta ao domínio usa
   `ldapsearch` (Linux/Windows) em vez do `net user`. */
const LDAP_URL = String(process.env.MONITOR_LDAP_URL || '').trim();
const LDAP_BASE = String(process.env.MONITOR_LDAP_BASE || '').trim();
const LDAP_BIND_DN = String(process.env.MONITOR_LDAP_BIND_DN || '').trim();
const LDAP_BIND_PASSWORD = String(process.env.MONITOR_LDAP_BIND_PASSWORD || '');
const LDAP_DOMAIN = String(process.env.MONITOR_LDAP_DOMAIN || '').trim();

/* WAL melhora leitura+escrita simultâneas em servidor/Docker. No Windows
   local o padrão continua DELETE para facilitar copiar a pasta. */
const JOURNAL_MODE = String(process.env.MONITOR_JOURNAL || '').toUpperCase() === 'WAL' ? 'WAL' : 'DELETE';
const EXTRA_ORIGINS = String(process.env.MONITOR_ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean);

/* Abas padrão. O administrador pode criar, renomear e excluir abas; a lista
   real fica na tabela `categories` e é lida em tempo de execução. */
const DEFAULT_CATEGORIES = [
  { key: 'ubs',       label: 'UBS',                  icon: '🏥', sort: 10 },
  { key: 'escolas',   label: 'Escolas',              icon: '🎓', sort: 20 },
  { key: 'social',    label: 'Social',               icon: '🤝', sort: 30 },
  { key: 'sistemas',  label: 'Sistemas',             icon: '🖥️', sort: 40 },
  { key: 'switches',  label: 'Switches Gerenciáveis', icon: '🔀', sort: 50 },
];

/* Protocolo de verificação por IP. Vazio = automático (TCP e, se falhar, ICMP).
   'smtp' faz o diálogo SMTP (banner + EHLO) e serve para servidores de e-mail. */
const PROBE_MODES = ['tcp', 'icmp', 'smtp'];

/* Retenção do histórico: amostras cruas por 30 dias; resumo horário por
   400 dias, o que permite relatórios de quedas de até ~13 meses. */
const RAW_RETENTION_DAYS = Math.max(1, Number(process.env.MONITOR_RAW_RETENTION_DAYS) || 30);
const HOURLY_RETENTION_DAYS = Math.max(RAW_RETENTION_DAYS, Number(process.env.MONITOR_HOURLY_RETENTION_DAYS) || 400);

/* Webhooks: por padrão só endereços públicos (evita SSRF para a rede local). */
const ALLOW_PRIVATE_WEBHOOKS = process.env.MONITOR_ALLOW_PRIVATE_WEBHOOKS === '1';

/* ---- lib/time.js ---- */
const nowIso = () => new Date().toISOString();

function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}min`;
}

function startOfDay(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek(ts = Date.now()) {
  const d = new Date(ts);
  const wd = (d.getDay() + 6) % 7; // segunda = 0
  d.setDate(d.getDate() - wd);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dateKeyLocal(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Converte "AAAA-MM-DD" (data local) em milissegundos. `endOfDay` marca o
   fim do dia, para que o "até" inclua o dia inteiro. Retorna null quando
   o valor está vazio ou inválido. */
function parseReportDay(value, endOfDay = false) {
  const text = String(value == null ? '' : value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return endOfDay ? d.getTime() + 86399999 : d.getTime();
}

/* ---- lib/log.js ---- */
function configureJsonLogs(enabled = process.env.MONITOR_LOG_JSON === '1') {
  if (!enabled) return false;
  const original = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    original[level] = console[level].bind(console);
    console[level] = (...args) => {
      const msg = args.map(a => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }).join(' ');
      original[level](JSON.stringify({ ts: new Date().toISOString(), level, msg }));
    };
  }
  return true;
}

/* ---- lib/validation.js ---- */
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i;

function validTarget(value) {
  const s = String(value ?? '').trim();
  if (IPV4.test(s)) return s.split('.').every(p => Number(p) <= 255);
  if (/^[\d.]+$/.test(s)) return false; // parece IP, mas está fora da faixa
  return HOSTNAME.test(s);
}

function cleanText(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}

/* Normaliza um IP/host de unidade. Devolve { target } ou { error }. */
function validateUnitIp(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'IP inválido' };
  const ip = cleanText(raw.ip, 120);
  if (!validTarget(ip)) return { error: `IP/host inválido: ${ip || '(vazio)'}` };
  const port = Number(raw.port) || 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Porta inválida.' };
  const label = cleanText(raw.label, 60);
  const rawProbe = cleanText(raw.probe, 12).toLowerCase();
  const probe = PROBE_MODES.includes(rawProbe) ? rawProbe : '';
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : '';
  return { target: { id, ip, port, label, probe } };
}

/* ---- lib/password.js ---- */
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(password), salt, 64);
  const known = Buffer.from(hash, 'hex');
  return known.length === test.length && crypto.timingSafeEqual(known, test);
}

function hashPanelPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function checkPanelPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3) return { ok: false, legacy: false };
  const [algo, salt, hash] = parts;
  try {
    if (algo === 'sha256') {
      const test = crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
      const known = Buffer.from(hash, 'hex');
      const got = Buffer.from(test, 'hex');
      return { ok: known.length === got.length && crypto.timingSafeEqual(known, got), legacy: true };
    }
    if (algo === 'scrypt') {
      const known = Buffer.from(hash, 'hex');
      const test = crypto.scryptSync(String(password), salt, known.length || 64);
      return { ok: known.length === test.length && crypto.timingSafeEqual(known, test), legacy: false };
    }
  } catch (_) { /* hash inválido */ }
  return { ok: false, legacy: false };
}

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
  SERVER_DIR, ROOT, HOST, PORT, DB_PATH, VERSION, STARTED_AT, SESSION_MS, MAX_BODY,
  TRUST_LOCAL, SECURE_COOKIES, TRUST_PROXY, ADDIN_TOKEN,
  LDAP_URL, LDAP_BASE, LDAP_BIND_DN, LDAP_BIND_PASSWORD, LDAP_DOMAIN,
  JOURNAL_MODE, EXTRA_ORIGINS, DEFAULT_CATEGORIES, PROBE_MODES,
  RAW_RETENTION_DAYS, HOURLY_RETENTION_DAYS, ALLOW_PRIVATE_WEBHOOKS,
  nowIso, fmtDur, startOfDay, startOfWeek, dateKeyLocal, parseReportDay,
  configureJsonLogs, validTarget, cleanText, validateUnitIp,
  hashPassword, verifyPassword, hashPanelPassword, checkPanelPassword,
  foldText, NET_LABEL_KEYS, parseNetUser, parseNetUserList,
  escapeFilter, parseLdif, userFromEntry, usersFromLdif, isDisabled,
  parsePingOutput, mapLimit, probeTcp, pingHost, probeSmtp, probeHost,
};
