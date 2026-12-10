'use strict';
/* =========================================================================
   Utilit?rios, configura??o e sondas do servidor.
   -------------------------------------------------------------------------
   Consolidado a partir de config.js e de servidor/lib/*.js. Re?ne caminhos,
   constantes de ambiente, datas, valida??o, hashes, parsers e probe TCP/ICMP.
   ========================================================================= */

const path = require('path');


const crypto = require('crypto');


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


const netLib = require('./lib-net');

module.exports = {
  SERVER_DIR, ROOT, HOST, PORT, DB_PATH, VERSION, STARTED_AT, SESSION_MS, MAX_BODY,
  TRUST_LOCAL, SECURE_COOKIES, TRUST_PROXY, ADDIN_TOKEN,
  LDAP_URL, LDAP_BASE, LDAP_BIND_DN, LDAP_BIND_PASSWORD, LDAP_DOMAIN,
  JOURNAL_MODE, EXTRA_ORIGINS, DEFAULT_CATEGORIES, PROBE_MODES,
  RAW_RETENTION_DAYS, HOURLY_RETENTION_DAYS, ALLOW_PRIVATE_WEBHOOKS,
  nowIso, fmtDur, startOfDay, startOfWeek, dateKeyLocal, parseReportDay,
  configureJsonLogs, validTarget, cleanText, validateUnitIp,
  hashPassword, verifyPassword, hashPanelPassword, checkPanelPassword,
  ...netLib,
};
