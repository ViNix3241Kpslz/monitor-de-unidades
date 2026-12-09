'use strict';
/* Login e gestão de usuários do painel. A senha é validada no servidor e a
   sessão vive em cookie HttpOnly (psid). */

const { json, readJson, panelCookieHeader } = require('../util');
const { cleanText } = require('../../lib/validation');

function register(router, ctx) {
  const { config, store, sessions, security, limits } = ctx;
  const { users, audit } = store;
  const cookieOptions = { secureCookies: config.SECURE_COOKIES, sessionMs: config.SESSION_MS };

  router.post('/api/auth/login', async (req, res, { clientIp }) => {
    if (req.headers.origin && !security.originAllowed(req)) {
      return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    }
    const body = await readJson(req, config.MAX_BODY);
    const login = cleanText(body.username, 80);
    const password = String(body.password ?? '');
    const remember = !!body.remember;
    if (!login || !password) return json(res, 400, { ok: false, error: 'Informe usuário e senha.' });
    const key = clientIp;
    if (limits.panelLogin.blocked(key)) {
      return json(res, 429, { ok: false, error: 'Muitas tentativas. Aguarde um minuto e tente novamente.' });
    }
    const auth = users.authenticate(login, password);
    if (!auth.ok) {
      limits.panelLogin.fail(key);
      audit.add(auth.row ? auth.row.username : login, 'painel_login_falhou', `IP ${clientIp}`);
      return json(res, 401, { ok: false, error: 'Usuário ou senha incorretos.' });
    }
    limits.panelLogin.reset(key);
    const token = sessions.createPanelSession(auth.row.username, auth.row.role, remember);
    audit.add(auth.row.username, 'painel_login', `IP ${clientIp}`);
    return json(res, 200, {
      ok: true,
      user: users.sanitize(auth.row, auth.row.username),
      expires: Date.now() + config.SESSION_MS,
    }, { 'Set-Cookie': panelCookieHeader(req, token, remember, false, cookieOptions) });
  });

  router.post('/api/auth/logout', (req, res, { clientIp }) => {
    const s = sessions.getPanelSession(req);
    if (s) {
      sessions.panelSessions.delete(s.token);
      audit.add(s.username, 'painel_logout', `IP ${clientIp}`);
    }
    return json(res, 200, { ok: true }, {
      'Set-Cookie': panelCookieHeader(req, '', false, true, cookieOptions),
    });
  });

  router.get('/api/auth/me', (req, res) => {
    const s = sessions.getPanelSession(req);
    if (!s) return json(res, 200, { ok: true, authenticated: false });
    const row = users.findByUsername(s.username);
    if (!row) return json(res, 200, { ok: true, authenticated: false });
    return json(res, 200, {
      ok: true, authenticated: true,
      user: users.sanitize(row, s.username),
      expires: s.expires,
    });
  });

  /* Gestão de usuários do painel: sempre exige sessão admin do painel,
     inclusive na própria máquina (não usa o TRUST_LOCAL). */
  router.get('/api/auth/users', (req, res) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    return json(res, 200, { ok: true, items: users.list(a.session.username) });
  });

  router.post('/api/auth/users', async (req, res) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const body = await readJson(req, config.MAX_BODY);
    try {
      const item = users.create(body);
      audit.add(a.session.username, 'painel_usuario_criado', item.username);
      return json(res, 201, { ok: true, item });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  });

  const panelUserMatch = /^\/api\/auth\/users\/([a-z0-9._-]{1,32})$/i;
  router.put(panelUserMatch, async (req, res, { params }) => {
    return updateUser(req, res, params);
  });
  router.patch(panelUserMatch, async (req, res, { params }) => {
    return updateUser(req, res, params);
  });

  async function updateUser(req, res, params) {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const key = params[0].toLowerCase();
    if (!users.findByUsername(key)) return json(res, 404, { ok: false, error: 'Usuário não encontrado.' });
    const body = await readJson(req, config.MAX_BODY);
    try {
      /* Se o perfil mudou, a sessão já é revalidada no próximo pedido. */
      const item = users.update(key, body, a.session.username);
      audit.add(a.session.username, 'painel_usuario_atualizado', key);
      return json(res, 200, { ok: true, item });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  router.delete(panelUserMatch, (req, res, { params }) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const key = params[0].toLowerCase();
    if (!users.findByUsername(key)) return json(res, 404, { ok: false, error: 'Usuário não encontrado.' });
    try {
      users.remove(key, a.session.username);
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
    sessions.dropUserSessions(key);
    audit.add(a.session.username, 'painel_usuario_excluido', key);
    return json(res, 200, { ok: true });
  });

  router.get('/api/auth/users/export', (req, res) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    return json(res, 200, {
      ok: true,
      export: {
        app: 'monitor-unidades', type: 'usuarios', version: 2,
        exportedAt: new Date().toISOString(), users: users.exportRows(),
      },
    });
  });

  router.post('/api/auth/users/import', async (req, res) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    const body = await readJson(req, config.MAX_BODY);
    const overwrite = !!body.overwrite;
    const data = body.data !== undefined ? body.data : body;
    const incoming = Array.isArray(data) ? data : (data && Array.isArray(data.users) ? data.users : null);
    if (!incoming) return json(res, 400, { ok: false, error: 'Arquivo inválido: lista de usuários não encontrada.' });
    const result = users.importMany(incoming, { overwrite, self: a.session.username });
    audit.add(a.session.username, 'painel_usuarios_importados', `+${result.added} ~${result.updated} !${result.skipped}`);
    return json(res, 200, { ok: true, added: result.added, updated: result.updated, skipped: result.skipped });
  });
}

module.exports = { register };
