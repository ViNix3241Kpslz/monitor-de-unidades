'use strict';
/* Utilidades HTTP sem estado: respostas JSON, cookies, corpo e cabeçalhos. */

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

module.exports = {
  json,
  parseCookies,
  isOriginAllowed,
  applyCors,
  securityHeaders,
  cookieSecure,
  panelCookieHeader,
  adminCookieHeader,
  readBody,
  readJson,
};
