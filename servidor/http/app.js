'use strict';
/* Composição da API e do servidor HTTP. O bootstrap apenas injeta as
   dependências; cada rota cuida do seu próprio domínio. */

const http = require('http');
const { json, applyCors, securityHeaders } = require('./util');
const { createRouter } = require('./router');
const { createStaticHandler } = require('./static');
const { WRITE_METHODS } = require('./security');

const ROUTE_MODULES = [
  require('./routes/status'),
  require('./routes/ping'),
  require('./routes/domain'),
  require('./routes/units'),
  require('./routes/reports'),
  require('./routes/auth'),
  require('./routes/admin'),
];

/* Escritas de autenticação precisam funcionar antes de existir sessão. */
const AUTH_WRITES = new Set([
  '/api/admin/login', '/api/admin/logout',
  '/api/auth/login', '/api/auth/logout',
]);
const ADMIN_OPEN = new Set(['/api/admin/login', '/api/admin/logout', '/api/admin/session']);

function createApiHandler(ctx) {
  const router = createRouter();
  for (const mod of ROUTE_MODULES) mod.register(router, ctx);

  return async function handleApi(req, res, url) {
    const p = url.pathname;
    const method = req.method;
    const clientIp = ctx.security.clientIpOf(req);

    /* Escritas: CSRF + sessão (quando não é a própria máquina). Login/logout
       ficam de fora porque precisam funcionar justamente antes da sessão. */
    if (WRITE_METHODS.has(method) && !AUTH_WRITES.has(p)) {
      const gate = ctx.security.writeGate(req);
      if (!gate.ok) return json(res, gate.code, { ok: false, error: gate.error });
    }

    /* Rotas /api/admin/* (exceto login/logout/session) exigem sessão. */
    if (p.startsWith('/api/admin/') && !ADMIN_OPEN.has(p)) {
      if (!ctx.sessions.getSession(req)) {
        return json(res, 401, { ok: false, error: 'Sessão expirada. Faça login.' });
      }
      /* Senha de fábrica/temporária: permite ler e trocar a senha, mas bloqueia
         alterações até o administrador definir uma senha própria. */
      if (WRITE_METHODS.has(method) && ctx.store.users.mustChangeAdminPassword() &&
          p !== '/api/admin/password' && p !== '/api/admin/settings') {
        return json(res, 403, {
          ok: false, mustChangePassword: true,
          error: 'Troque a senha padrão do administrador antes de alterar dados. Use Configurações → Senha do admin.',
        });
      }
    }

    const handled = await router.dispatch(req, res, url, { clientIp });
    if (!handled) return json(res, 404, { ok: false, error: 'Rota não encontrada.' });
  };
}

function createHttpServer(ctx) {
  const serveStatic = createStaticHandler({ root: ctx.config.ROOT, json });
  const handleApi = createApiHandler(ctx);

  const server = http.createServer(async (req, res) => {
    applyCors(req, res, ctx.config.EXTRA_ORIGINS);
    securityHeaders(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    const url = new URL(req.url, `http://${req.headers.host || ctx.config.HOST + ':' + ctx.config.PORT}`);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url);
      return json(res, 405, { ok: false, error: 'Método não permitido.' });
    } catch (e) {
      if (!res.headersSent) json(res, e.status || 500, { ok: false, error: e.message || 'Erro interno' });
      else try { res.end(); } catch (_) { /* conexão já encerrada */ }
    }
  });

  return server;
}

module.exports = { createApiHandler, createHttpServer, ROUTE_MODULES };
