'use strict';
/* Sessões em memória: cookie `sid` do admin e cookie `psid` do painel.
   A sessão do painel é revalidada no banco a cada requisição, então
   desativar/excluir um usuário encerra o acesso na hora. */

const crypto = require('crypto');
const { parseCookies } = require('./util');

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

module.exports = { createSessionStore };
