'use strict';
/* =========================================================================
   Proxy do supervisor local (A7).
   -------------------------------------------------------------------------
   O navegador nunca fala com a porta 8788 nem recebe o token: o servidor
   principal lê o token (arquivo 0600 ou ambiente) e repassa a chamada.
   Só o administrador autenticado pode acionar.
   ========================================================================= */

const fs = require('fs');
const path = require('path');
const { json } = require('./http');

function registerSupervisor(router, ctx) {
  const { config, sessions, audit } = ctx;

  function supervisorToken() {
    const fromEnv = String(process.env.MONITOR_SUPERVISOR_TOKEN || '').trim();
    if (fromEnv) return fromEnv;
    try {
      return fs.readFileSync(path.join(config.SERVER_DIR, 'supervisor.token'), 'utf8').trim();
    } catch (_) { return ''; }
  }

  async function supervisorCall(action) {
    if (process.env.MONITOR_SUPERVISOR === '0') {
      const err = new Error('Supervisor desligado neste ambiente.');
      err.status = 503;
      throw err;
    }
    const token = supervisorToken();
    if (!token) {
      const err = new Error('Supervisor indisponível.');
      err.status = 503;
      throw err;
    }
    const port = Number(process.env.MONITOR_SUPERVISOR_PORT || 8788);
    const r = await fetch(`http://127.0.0.1:${port}/${action || 'status'}`, {
      method: action ? 'POST' : 'GET',
      headers: { 'X-Supervisor-Token': token, Origin: `http://127.0.0.1:${port}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) {
      const err = new Error('Supervisor respondeu HTTP ' + r.status);
      err.status = 502;
      throw err;
    }
    return r.json();
  }

  router.get('/api/admin/supervisor/status', async (req, res) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    try {
      return json(res, 200, { ok: true, status: await supervisorCall('') });
    } catch (e) {
      return json(res, e.status || 502, { ok: false, error: e.message });
    }
  });

  const action = /^\/api\/admin\/supervisor\/(start|stop|restart)$/;
  router.post(action, async (req, res, { params }) => {
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, error: a.error });
    try {
      const result = await supervisorCall(params[0]);
      audit.add(a.session.username, 'supervisor_' + params[0], '');
      return json(res, 200, { ok: true, status: result });
    } catch (e) {
      return json(res, e.status || 502, { ok: false, error: e.message });
    }
  });
}

module.exports = { registerSupervisor };
