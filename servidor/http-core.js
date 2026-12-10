'use strict';
/* =========================================================================
   Núcleo HTTP: utilidades, limites, segurança e sessões.
   -------------------------------------------------------------------------
   Extraído de http.js para manter cada arquivo abaixo de 500 linhas.
   Reexportado por http.js.
   ========================================================================= */

const crypto = require('crypto');

/* ---- util.js ---- */
function json(res, code, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function isOriginAllowed(req, extraOrigins = []) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return false;
  if (extraOrigins.includes(origin)) return true;
  try {
    const u = new URL(origin);
    const host = String(req.headers.host || '').toLowerCase();
    if (host && u.host.toLowerCase() === host) return true;
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && ['8787', '8788', '3000'].includes(port)) return true;
  } catch (_) { /* origem inválida */ }
  return false;
}

function applyCors(req, res, extraOrigins = []) {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(req, extraOrigins)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Monitor-Write');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

function securityHeaders(res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self'; connect-src 'self' http://127.0.0.1:8788 http://localhost:8788; " +
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
}

function cookieSecure(req, secureCookies = false) {
  return secureCookies || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
}

/* Cookie da sessão do painel. "Manter conectado" ganha Max-Age; sem ele o
   cookie dura só enquanto a aba/navegador estiver aberto. */
function panelCookieHeader(req, token, remember, clear = false, options = {}) {
  const secure = cookieSecure(req, options.secureCookies) ? '; Secure' : '';
  if (clear) return `psid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
  const max = remember ? `; Max-Age=${Math.floor((options.sessionMs || 0) / 1000)}` : '';
  return `psid=${token}; HttpOnly; SameSite=Strict; Path=/${max}${secure}`;
}

function adminCookieHeader(req, token, clear = false, options = {}) {
  const secure = cookieSecure(req, options.secureCookies) ? '; Secure' : '';
  const max = clear ? '; Max-Age=0' : `; Max-Age=${Math.floor((options.sessionMs || 0) / 1000)}`;
  return `sid=${clear ? '' : token}; HttpOnly; SameSite=Strict; Path=/${max}${secure}`;
}

function readBody(req, maxBody = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', c => {
      if (tooBig) return; // drena sem guardar
      size += c.length;
      if (size > maxBody) {
        tooBig = true;
        chunks.length = 0;
        const err = new Error('Corpo grande demais (limite de 10 MB).');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!tooBig) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

async function readJson(req, maxBody) {
  const buf = await readBody(req, maxBody);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch (_) {
    const err = new Error('JSON inválido.');
    err.status = 400;
    throw err;
  }
}

/* ---- rate-limit.js ---- */
function createFailLimiter(options = {}) {
  const max = options.max || 5;
  const windowMs = options.windowMs || 60 * 1000;
  const map = new Map(); // chave -> { count, until }

  function blocked(key) {
    const a = map.get(key);
    if (!a) return false;
    if (a.until < Date.now()) { map.delete(key); return false; }
    return a.count >= max;
  }

  function fail(key) {
    const a = map.get(key) || { count: 0, until: Date.now() + windowMs };
    a.count++;
    a.until = Date.now() + windowMs;
    map.set(key, a);
  }

  function reset(key) {
    map.delete(key);
  }

  function sweep(now = Date.now()) {
    for (const [k, v] of map) if (!v || v.until < now) map.delete(k);
  }

  return { blocked, fail, reset, sweep, map };
}

/* Conta todas as chamadas (não só falhas). Devolve true quando ainda pode. */
function createBurstLimiter(options = {}) {
  const max = options.max || 60;
  const windowMs = options.windowMs || 60 * 1000;
  const map = new Map(); // chave -> { count, until }

  function allow(key) {
    const now = Date.now();
    const entry = map.get(key);
    if (!entry || entry.until < now) {
      map.set(key, { count: 1, until: now + windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= max;
  }

  function sweep(now = Date.now()) {
    for (const [k, v] of map) if (!v || v.until < now) map.delete(k);
  }

  return { allow, sweep, map };
}

/* ---- limits.js ---- */
function createLimits() {
  const adminLogin = createFailLimiter({ max: 8, windowMs: 10 * 60 * 1000 });
  const panelLogin = createFailLimiter({ max: 5, windowMs: 60 * 1000 });
  const domain = createBurstLimiter({ max: 40, windowMs: 60 * 1000 });
  const ping = createBurstLimiter({ max: 80, windowMs: 60 * 1000 });

  function sweep(now = Date.now()) {
    adminLogin.sweep(now);
    panelLogin.sweep(now);
    domain.sweep(now);
    ping.sweep(now);
  }

  return { adminLogin, panelLogin, domain, ping, sweep };
}


/* ---- security.js ---- */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function createSecurity(options = {}) {
  const config = options.config || {};
  const settings = options.settings;
  const sessions = options.sessions;
  const extraOrigins = config.EXTRA_ORIGINS || [];
  const trustProxy = !!config.TRUST_PROXY;
  const trustLocal = config.TRUST_LOCAL !== false;
  const addinToken = String(config.ADDIN_TOKEN || '').trim();

  function forwardedIp(req) {
    if (!trustProxy) return '';
    const raw = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return raw.replace(/^::ffff:/i, '');
  }

  function isLoopback(req) {
    const ip = trustProxy ? forwardedIp(req) : (req.socket.remoteAddress || '');
    return LOOPBACK.has(ip);
  }

  function clientIpOf(req) {
    return forwardedIp(req) || req.socket.remoteAddress || 'local';
  }

  /* Token Bearer para add-in/serviços em servidor central. Comparação em tempo
     constante para não vazar o segredo por diferença de tempo. */
  function tokenAllowed(req) {
    if (!addinToken) return false;
    const raw = String(req.headers.authorization || '');
    const match = raw.match(/^Bearer\s+(.+)$/i);
    if (!match) return false;
    const got = Buffer.from(match[1].trim());
    const want = Buffer.from(addinToken);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  /* Toda escrita passa por aqui: bloqueia CSRF (origem), respeita o modo
     somente leitura e exige sessão do admin quando a origem não é local.
     O painel na própria máquina continua funcionando sem login adicional. */
  function writeGate(req) {
    if (settings.get('allow_write', '1') === '0') {
      return { ok: false, code: 403, error: 'Escrita desabilitada pelo administrador.' };
    }
    /* Token do add-in/serviço: autentica antes do CSRF porque não há cookie. */
    if (tokenAllowed(req)) return { ok: true };
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site && site !== 'same-origin' && site !== 'none') {
      return { ok: false, code: 403, error: 'Requisição de outra origem bloqueada.' };
    }
    const origin = req.headers.origin;
    if (origin && !isOriginAllowed(req, extraOrigins)) {
      return { ok: false, code: 403, error: 'Origem não permitida.' };
    }
    if (sessions.getSession(req)) return { ok: true };
    /* Sessão do painel com perfil admin também vale para gravações na rede. */
    const panel = sessions.getPanelSession(req);
    if (panel && panel.role === 'admin') return { ok: true };
    if (trustLocal && isLoopback(req)) return { ok: true };
    return { ok: false, code: 401, error: 'Gravação pela rede exige login no servidor. Entre no painel ou abra /admin.html.' };
  }

  return {
    WRITE_METHODS,
    forwardedIp,
    isLoopback,
    clientIpOf,
    tokenAllowed,
    writeGate,
    originAllowed: req => isOriginAllowed(req, extraOrigins),
    extraOrigins,
  };
}

/* ---- sessions.js ---- */
function createSessionStore(options = {}) {
  const users = options.users;
  const sessionMs = options.sessionMs || 8 * 60 * 60 * 1000;
  const sessions = new Map(); // token -> { expires }
  const panelSessions = new Map(); // token -> { username, role, expires, since, lastSeen }

  function createSession() {
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, { expires: Date.now() + sessionMs });
    return token;
  }

  function getSession(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies.sid;
    if (!token) return null;
    const s = sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) { sessions.delete(token); return null; }
    return { token, ...s };
  }

  function createPanelSession(username, role, remember) {
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    panelSessions.set(token, {
      username, role,
      expires: now + sessionMs,
      since: now,
      lastSeen: now,
      remember: !!remember,
    });
    return token;
  }

  function getPanelSession(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies.psid;
    if (!token) return null;
    const s = panelSessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) { panelSessions.delete(token); return null; }
    /* Desativar/excluir o usuário encerra a sessão na hora; mudanças de perfil
       também passam a valer sem precisar esperar o próximo login. */
    const row = users.findByUsername(s.username);
    if (!row || row.disabled) { panelSessions.delete(token); return null; }
    s.role = row.role;
    s.lastSeen = Date.now();
    return { token, ...s };
  }

  function requirePanelAdmin(req) {
    const s = getPanelSession(req);
    if (!s) return { ok: false, code: 401, error: 'Sessão expirada. Entre novamente no painel.' };
    if (s.role !== 'admin') return { ok: false, code: 403, error: 'Somente o administrador pode gerenciar usuários.' };
    return { ok: true, session: s };
  }

  function dropUserSessions(username) {
    for (const [t, s] of panelSessions) if (s.username === username) panelSessions.delete(t);
  }

  function adminCount() {
    return sessions.size;
  }

  /* Evita que os mapas de sessão cresçam para sempre. */
  function sweep(now = Date.now()) {
    for (const [k, v] of sessions) if (!v || v.expires < now) sessions.delete(k);
    for (const [k, v] of panelSessions) if (!v || v.expires < now) panelSessions.delete(k);
  }

  return {
    sessions,
    panelSessions,
    createSession,
    getSession,
    createPanelSession,
    getPanelSession,
    requirePanelAdmin,
    dropUserSessions,
    adminCount,
    sweep,
  };
}

module.exports = {
  json, parseCookies, isOriginAllowed, applyCors, securityHeaders,
  cookieSecure, panelCookieHeader, adminCookieHeader, readBody, readJson,
  createFailLimiter, createBurstLimiter, createLimits,
  createSecurity, WRITE_METHODS, createSessionStore,
};
