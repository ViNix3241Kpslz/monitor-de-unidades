'use strict';
/* Autorização de gravação, token do add-in e identificação do cliente. */

const crypto = require('crypto');
const { isOriginAllowed } = require('./util');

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

module.exports = { createSecurity, WRITE_METHODS };
