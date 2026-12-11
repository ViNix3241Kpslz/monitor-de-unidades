'use strict';
/* =========================================================================
   Núcleo HTTP: roteador, arquivos estáticos e composição do servidor.
   -------------------------------------------------------------------------
   As utilidades, limites, segurança e sessões ficam em http-core.js.
   ========================================================================= */

const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  json, applyCors, securityHeaders, WRITE_METHODS,
} = require('./http-core');

/* ---- router.js ---- */
function createRouter() {
  const routes = [];

  function add(method, path, handler) {
    routes.push({ method, path, handler });
    return api;
  }

  function match(path, pathname) {
    if (typeof path === 'string') return path === pathname ? [] : null;
    const m = pathname.match(path);
    if (!m) return null;
    return m.slice(1);
  }

  async function dispatch(req, res, url, ctx = {}) {
    for (const route of routes) {
      if (route.method !== req.method) continue;
      const params = match(route.path, url.pathname);
      if (!params) continue;
      await route.handler(req, res, { ...ctx, url, params, path: url.pathname });
      return true;
    }
    return false;
  }

  function list() {
    return routes.slice();
  }

  const api = {
    add,
    get: (path, handler) => add('GET', path, handler),
    post: (path, handler) => add('POST', path, handler),
    put: (path, handler) => add('PUT', path, handler),
    patch: (path, handler) => add('PATCH', path, handler),
    delete: (path, handler) => add('DELETE', path, handler),
    dispatch,
    list,
  };
  return api;
}

/* ---- static.js ---- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

const STATIC_FILES = new Set([
  '/index.html', '/admin.html', '/relatorio.html',
]);
const STATIC_DIRS = ['/app/', '/vendor/'];

function createStaticHandler(options = {}) {
  const root = options.root;
  const json = options.json;

  return function serveStatic(req, res, url) {
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch (_) {
      return json(res, 400, { ok: false, error: 'Caminho inválido.' });
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    if (rel === '/admin') rel = '/admin.html';
    rel = rel.replace(/\\/g, '/');

    if (rel.includes('\0') || rel.includes('..')) {
      return json(res, 403, { ok: false, error: 'Acesso negado.' });
    }
    const allowed = STATIC_FILES.has(rel) || STATIC_DIRS.some(d => rel.startsWith(d));
    if (!allowed) {
      return json(res, 404, { ok: false, error: 'Arquivo não encontrado.' });
    }

    const full = path.join(root, rel);

    fs.stat(full, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<h1>404</h1><p>Arquivo não encontrado. <a href="/">Voltar ao painel</a></p>');
      }
      const ext = path.extname(full).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': st.size,
        'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(full).pipe(res);
    });
  };
}



/* ---- app.js ---- */
/* As rotas são carregadas sob demanda: routes.js usa as utilidades deste
   arquivo, então o require no topo criaria um ciclo. */
/* Escritas de autenticação precisam funcionar antes de existir sessão. */
const AUTH_WRITES = new Set([
  '/api/admin/login', '/api/admin/logout',
  '/api/auth/login', '/api/auth/logout',
]);
const ADMIN_OPEN = new Set(['/api/admin/login', '/api/admin/logout', '/api/admin/session']);
/* Leituras realmente públicas: só o necessário para a tela de login e o
   monitoramento externo. Todo o resto de /api exige sessão (A1). */
const PUBLIC_API = new Set([
  '/api/health', '/api/status', '/api/metrics',
  '/api/auth/login', '/api/auth/logout', '/api/auth/me',
  '/api/admin/login', '/api/admin/logout', '/api/admin/session',
]);
/* Enquanto a senha de fábrica do admin não for trocada, só estas rotas
   respondem. O restante da API ficaria legível/gravável com uma senha que
   qualquer pessoa conhece. */
const PASSWORD_CHANGE_API = new Set([
  ...PUBLIC_API,
  '/api/auth/password', '/api/admin/password',
]);

function createApiHandler(ctx) {
  const router = createRouter();
  const { registerRoutes } = require('./routes');
  registerRoutes(router, ctx);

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

    /* Leituras: o inventário de IPs e o histórico não são públicos. Exige
       sessão do painel/admin ou o token do add-in; a lista de exceções é
       explícita para que esquecer uma rota resulte em 401, não em exposição. */
    if (!PUBLIC_API.has(p)) {
      const session = ctx.sessions.getPanelSession(req) || ctx.sessions.getSession(req);
      if (!session && !ctx.security.tokenAllowed(req)) {
        return json(res, 401, { ok: false, error: 'Faça login para acessar os dados.' });
      }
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

    /* Sessão do painel criada com a senha de fábrica: bloqueia leitura e
       escrita até a troca. O admin.html tem sessão própria (sid) e continua
       podendo abrir a tela de configurações para trocar a senha. */
    const panelSession = ctx.sessions.getPanelSession(req);
    const adminSession = ctx.sessions.getSession(req);
    if (panelSession && ctx.store.users.mustChangePassword(panelSession.username) &&
        !(adminSession && p.startsWith('/api/admin/')) &&
        !PASSWORD_CHANGE_API.has(p)) {
      return json(res, 403, {
        ok: false, mustChangePassword: true,
        error: 'Defina uma senha própria para o administrador antes de continuar.',
      });
    }

    const handled = await router.dispatch(req, res, url, { clientIp });
    if (!handled) return json(res, 404, { ok: false, error: 'Rota não encontrada.' });
  };
}

function createHttpServer(ctx) {
  const serveStatic = createStaticHandler({ root: ctx.config.PUBLIC_DIR || ctx.config.ROOT, json });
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
      const status = Number(e.status) || 500;
      /* Erros sem status explícito são internos: o detalhe vai para o log,
         nunca para o cliente (A8). */
      if (status >= 500) {
        console.error('[http] erro interno:', e && e.stack ? e.stack : e);
      }
      const message = status >= 500 ? 'Erro interno do servidor.' : (e.message || 'Erro na requisição.');
      if (!res.headersSent) json(res, status, { ok: false, error: message });
      else try { res.end(); } catch (_) { /* conexão já encerrada */ }
    }
  });

  return server;
}

module.exports = {
  ...require('./http-core'),
  createRouter, createStaticHandler, MIME, STATIC_FILES, STATIC_DIRS,
  createApiHandler, createHttpServer,
};
