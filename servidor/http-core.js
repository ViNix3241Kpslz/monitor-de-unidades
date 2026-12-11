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
    "script-src 'self'; connect-src 'self'; " +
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

/* Bloqueio por CONTA (além do bloqueio por IP): depois de 3 erros, a espera
   dobra a cada tentativa, até 30 minutos. Evita ataque distribuído (A6) sem
   permitir que um atacante bloqueie a conta para sempre. */
function createAccountLimiter(options = {}) {
  const baseMs = options.baseMs || 15 * 1000;
  const maxMs = options.maxMs || 30 * 60 * 1000;
  const map = new Map(); // conta -> { count, until, seen }

  function retryAfter(key) {
    const a = map.get(key);
    if (!a || !a.until) return 0;
    return a.until > Date.now() ? a.until - Date.now() : 0;
  }

  function fail(key) {
    const a = map.get(key) || { count: 0, until: 0, seen: 0 };
    a.count++;
    a.seen = Date.now();
    if (a.count >= 3) {
      a.until = Date.now() + Math.min(maxMs, baseMs * (2 ** Math.min(7, a.count - 3)));
    }
    map.set(key, a);
    return retryAfter(key);
  }

  function reset(key) { map.delete(key); }

  function sweep(now = Date.now()) {
    for (const [k, v] of map) {
      if (!v) { map.delete(k); continue; }
      if (v.until < now && v.seen < now - 60 * 60 * 1000) map.delete(k);
    }
  }

  return { retryAfter, fail, reset, sweep, map };
}

/* ---- limits.js ---- */
function createLimits() {
  const adminLogin = createFailLimiter({ max: 8, windowMs: 10 * 60 * 1000 });
  const panelLogin = createFailLimiter({ max: 5, windowMs: 60 * 1000 });
  const domain = createBurstLimiter({ max: 40, windowMs: 60 * 1000 });
  const ping = createBurstLimiter({ max: 80, windowMs: 60 * 1000 });
  const panelAccount = createAccountLimiter();

  function sweep(now = Date.now()) {
    adminLogin.sweep(now);
    panelLogin.sweep(now);
    domain.sweep(now);
    ping.sweep(now);
    panelAccount.sweep(now);
  }

  return { adminLogin, panelLogin, domain, ping, panelAccount, sweep };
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
    /* Proxies (Nginx/Caddy) ACRESCENTAM o IP real ao final da lista; o
       primeiro valor é controlado pelo cliente. Usar o último impede que
       um X-Forwarded-For: 127.0.0.1 forjado libere escrita local. */
    const list = String(req.headers['x-forwarded-for'] || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    const raw = list.length ? list[list.length - 1] : '';
    return raw.replace(/^::ffff:/i, '');
  }

  function hasForwarded(req) {
    return trustProxy && String(req.headers['x-forwarded-for'] || '').trim() !== '';
  }

  function isLoopback(req) {
    /* Requisição que passou por proxy nunca é tratada como "operador local",
       mesmo que o proxy esteja na própria máquina. */
    if (hasForwarded(req)) return false;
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
  const db = options.db || null;
  const sessionMs = options.sessionMs || 8 * 60 * 60 * 1000;
  /* Mapas mantidos como espelho/fallback (testes unitários sem banco). */
  const sessions = new Map();
  const panelSessions = new Map();

  function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  function insert(kind, token, data) {
    if (kind === 'admin') sessions.set(token, { expires: data.expires });
    else panelSessions.set(token, data);
    if (!db) return;
    db.prepare(`
      INSERT INTO sessions (token_hash, kind, username, role, expires_ms, created_ms, last_seen_ms, remember)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(token_hash) DO UPDATE SET
        expires_ms = excluded.expires_ms, role = excluded.role,
        last_seen_ms = excluded.last_seen_ms, remember = excluded.remember
    `).run(
      hashToken(token), kind, data.username || '', data.role || '',
      data.expires, data.since || Date.now(), data.lastSeen || Date.now(),
      data.remember ? 1 : 0,
    );
  }

  function load(kind, token, now) {
    if (!token) return null;
    if (!db) {
      const map = kind === 'admin' ? sessions : panelSessions;
      const s = map.get(token);
      if (!s) return null;
      if (s.expires < now) { map.delete(token); return null; }
      return { token, ...s };
    }
    const row = db.prepare(`
      SELECT * FROM sessions WHERE token_hash = ? AND kind = ?
    `).get(hashToken(token), kind);
    if (!row) return null;
    if (row.expires_ms < now) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
      return null;
    }
    db.prepare('UPDATE sessions SET last_seen_ms = ? WHERE token_hash = ?').run(now, row.token_hash);
    return {
      token,
      username: row.username,
      role: row.role,
      expires: row.expires_ms,
      since: row.created_ms,
      lastSeen: now,
      remember: !!row.remember,
    };
  }

  function createSession() {
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    insert('admin', token, { expires: now + sessionMs, since: now, lastSeen: now });
    return token;
  }

  function activeUser(username) {
    if (!users || typeof users.findByUsername !== 'function') return null;
    const row = users.findByUsername(username);
    return row && !row.disabled ? row : null;
  }

  function getSession(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const now = Date.now();
    const admin = load('admin', cookies.sid, now);
    if (admin) return admin;
    /* Unificação: uma sessão admin do painel (psid) também vale para as
       rotas /api/admin/*, evitando dois logins para a mesma pessoa. O perfil
       é relido do banco para que bloquear o usuário encerre o acesso na hora. */
    const panel = load('panel', cookies.psid, now);
    if (!panel) return null;
    const row = activeUser(panel.username);
    if (!row) { destroy(panel.token); return null; }
    panel.role = row.role;
    return panel.role === 'admin' ? panel : null;
  }

  function createPanelSession(username, role, remember) {
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    insert('panel', token, {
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
    const now = Date.now();
    const s = load('panel', cookies.psid, now);
    if (!s) return null;
    /* Desativar/excluir o usuário encerra a sessão na hora; mudanças de perfil
       também passam a valer sem precisar esperar o próximo login. */
    const row = activeUser(s.username);
    if (!row) {
      destroy(s.token);
      return null;
    }
    s.role = row.role;
    return s;
  }

  function requirePanelAdmin(req) {
    const s = getPanelSession(req);
    if (!s) return { ok: false, code: 401, error: 'Sessão expirada. Entre novamente no painel.' };
    if (s.role !== 'admin') return { ok: false, code: 403, error: 'Somente o administrador pode gerenciar usuários.' };
    return { ok: true, session: s };
  }

  function destroy(token) {
    if (!token) return;
    sessions.delete(token);
    panelSessions.delete(token);
    if (db) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }

  function dropUserSessions(username) {
    for (const [t, s] of panelSessions) if (s.username === username) panelSessions.delete(t);
    if (db) db.prepare("DELETE FROM sessions WHERE kind = 'panel' AND username = ?").run(username);
  }

  function adminCount() {
    if (!db) return sessions.size;
    const row = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE expires_ms > ?').get(Date.now());
    return row ? row.c : 0;
  }

  /* Evita que sessões antigas cresçam para sempre. */
  function sweep(now = Date.now()) {
    for (const [k, v] of sessions) if (!v || v.expires < now) sessions.delete(k);
    for (const [k, v] of panelSessions) if (!v || v.expires < now) panelSessions.delete(k);
    if (db) db.prepare('DELETE FROM sessions WHERE expires_ms < ?').run(now);
  }

  return {
    sessions,
    panelSessions,
    createSession,
    getSession,
    createPanelSession,
    getPanelSession,
    requirePanelAdmin,
    destroy,
    dropUserSessions,
    adminCount,
    sweep,
  };
}

module.exports = {
  json, parseCookies, isOriginAllowed, applyCors, securityHeaders,
  cookieSecure, panelCookieHeader, adminCookieHeader, readBody, readJson,
  createFailLimiter, createBurstLimiter, createAccountLimiter, createLimits,
  createSecurity, WRITE_METHODS, createSessionStore,
};
