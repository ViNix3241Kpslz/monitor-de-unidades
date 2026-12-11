'use strict';
/* =========================================================================
   Troca da própria senha pelo painel.
   -------------------------------------------------------------------------
   Fica separado de routes-admin.js para manter o arquivo abaixo do limite e
   porque a rota é usada por qualquer usuário autenticado, não só pelo admin.
   ========================================================================= */

const { json, readJson } = require('./http');
const { hashPassword, passwordProblem } = require('./lib');

function registerOwnPassword(router, ctx) {
  const { config, store, sessions } = ctx;
  const { users, audit, settings } = store;

  router.post('/api/auth/password', async (req, res, { clientIp }) => {
    const panel = sessions.getPanelSession(req);
    const admin = panel ? null : sessions.getSession(req);
    if (!panel && !admin) {
      return json(res, 401, { ok: false, error: 'Sessão expirada. Entre novamente.' });
    }
    const username = panel ? panel.username : 'admin';
    const body = await readJson(req, config.MAX_BODY);
    const current = String(body.current ?? '');
    const next = String(body.next ?? '');

    const auth = users.authenticate(username, current);
    if (!auth.ok) {
      audit.add(username, 'painel_senha_falhou', `IP ${clientIp}`);
      return json(res, 400, { ok: false, error: 'Senha atual incorreta.' });
    }
    if (next && next === current) {
      return json(res, 400, { ok: false, error: 'A nova senha precisa ser diferente da atual.' });
    }
    const problem = passwordProblem(next, username);
    if (problem) return json(res, 400, { ok: false, error: problem });

    users.update(username, { password: next }, username);
    /* O admin.html usa um hash legado separado; mantém os dois logins iguais
       e encerra a marcação de senha temporária. */
    if (username === 'admin') {
      settings.set('admin_hash', hashPassword(next));
      settings.set('password_is_temp', '0');
    }
    audit.add(username, 'painel_senha_alterada', `IP ${clientIp}`);
    return json(res, 200, {
      ok: true,
      mustChangePassword: users.mustChangePassword(username),
    });
  });
}

module.exports = { registerOwnPassword };
