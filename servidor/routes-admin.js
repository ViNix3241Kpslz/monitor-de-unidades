'use strict';
/* =========================================================================
   Rotas de autenticação do painel e administração.
   -------------------------------------------------------------------------
   Extraído de routes.js para manter cada arquivo abaixo de 500 linhas.
   Reexportado por routes.js.
   ========================================================================= */

const fs = require('fs');
const path = require('path');
const {
  json, readJson, panelCookieHeader, adminCookieHeader, parseCookies,
} = require('./http');
const { cleanText, verifyPassword, hashPassword, passwordProblem } = require('./lib');

/* ---- routes/auth.js ---- */
function registerAuth(router, ctx) {
  const { config, store, sessions, security, limits } = ctx;
  const { users, audit, settings } = store;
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
    const accountKey = login.toLowerCase();
    const wait = limits.panelAccount.retryAfter(accountKey);
    if (wait > 0) {
      return json(res, 429, {
        ok: false,
        error: `Muitas tentativas para esta conta. Tente novamente em ${Math.ceil(wait / 1000)} s.`,
        retryAfter: Math.ceil(wait / 1000),
      });
    }
    const auth = users.authenticate(login, password);
    if (!auth.ok) {
      limits.panelLogin.fail(key);
      limits.panelAccount.fail(accountKey);
      audit.add(auth.row ? auth.row.username : login, 'painel_login_falhou', `IP ${clientIp}`);
      return json(res, 401, { ok: false, error: 'Usuário ou senha incorretos.' });
    }
    limits.panelLogin.reset(key);
    limits.panelAccount.reset(accountKey);
    const token = sessions.createPanelSession(auth.row.username, auth.row.role, remember);
    audit.add(auth.row.username, 'painel_login', `IP ${clientIp}`);
    return json(res, 200, {
      ok: true,
      user: users.sanitize(auth.row, auth.row.username),
      expires: Date.now() + config.SESSION_MS,
      mustChangePassword: users.mustChangePassword(auth.row.username),
    }, { 'Set-Cookie': panelCookieHeader(req, token, remember, false, cookieOptions) });
  });

  router.post('/api/auth/logout', (req, res, { clientIp }) => {
    const s = sessions.getPanelSession(req);
    if (s) {
      sessions.destroy(s.token);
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
      mustChangePassword: users.mustChangePassword(s.username),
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
      /* A senha do admin do painel também vale no admin.html (hash legado). */
      if (key === 'admin' && body.password !== undefined) {
        settings.set('admin_hash', hashPassword(String(body.password)));
        settings.set('password_is_temp', '0');
      }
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

/* ---- routes/admin.js ---- */
function registerAdmin(router, ctx) {
  const { config, store, services, sessions, security, limits, dbInfo } = ctx;
  const { db, settings, audit, categories, users, units } = store;
  const { reports, alerts, sampler } = services;
  const cookieOptions = { secureCookies: config.SECURE_COOKIES, sessionMs: config.SESSION_MS };

  /* Autenticação do admin */
  router.post('/api/admin/login', async (req, res, { clientIp }) => {
    if (req.headers.origin && !security.originAllowed(req)) {
      return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    }
    if (limits.adminLogin.blocked(clientIp)) {
      return json(res, 429, { ok: false, error: 'Muitas tentativas. Aguarde 10 minutos.' });
    }
    const accountKey = '__admin__';
    const wait = limits.panelAccount.retryAfter(accountKey);
    if (wait > 0) {
      return json(res, 429, { ok: false, error: `Muitas tentativas. Tente novamente em ${Math.ceil(wait / 1000)} s.` });
    }
    const body = await readJson(req, config.MAX_BODY);
    const legacyOk = verifyPassword(body.password, settings.get('admin_hash'));
    const panelAdmin = users.findByUsername('admin');
    const panelOk = !!(panelAdmin && !panelAdmin.disabled
      && users.authenticate('admin', String(body.password ?? '')).ok);
    if (!legacyOk && !panelOk) {
      limits.adminLogin.fail(clientIp);
      limits.panelAccount.fail(accountKey);
      audit.add('admin', 'login_falhou', `IP ${clientIp}`);
      return json(res, 401, { ok: false, error: 'Senha incorreta.' });
    }
    limits.adminLogin.reset(clientIp);
    limits.panelAccount.reset(accountKey);
    /* Um login do admin.html também vale como sessão admin do painel (psid);
       o cookie sid continua por compatibilidade. */
    const panelToken = sessions.createPanelSession('admin', 'admin', false);
    const token = sessions.createSession();
    audit.add('admin', 'login', `IP ${clientIp}`);
    return json(res, 200, {
      ok: true,
      mustChangePassword: users.mustChangeAdminPassword(),
    }, {
      'Set-Cookie': [
        adminCookieHeader(req, token, false, cookieOptions),
        panelCookieHeader(req, panelToken, false, false, cookieOptions),
      ],
    });
  });

  router.post('/api/admin/logout', (req, res) => {
    const s = sessions.getSession(req);
    if (s) {
      sessions.destroy(s.token);
      audit.add('admin', 'logout', '');
    }
    /* Encerra também a sessão do painel criada no mesmo login. */
    const cookies = parseCookies(req.headers.cookie || '');
    if (cookies.psid) sessions.destroy(cookies.psid);
    return json(res, 200, { ok: true }, {
      'Set-Cookie': [
        adminCookieHeader(req, '', true, cookieOptions),
        panelCookieHeader(req, '', false, true, cookieOptions),
      ],
    });
  });

  router.get('/api/admin/session', (req, res) => {
    const authenticated = !!sessions.getSession(req);
    return json(res, 200, {
      ok: true,
      authenticated,
      mustChangePassword: authenticated && users.mustChangeAdminPassword(),
    });
  });

  router.get('/api/admin/overview', (req, res) => {
    const byCat = {};
    const byCatIps = {};
    categories.list().forEach(c => {
      byCat[c.key] = db.prepare('SELECT COUNT(*) AS c FROM units WHERE category = ?').get(c.key).c;
      byCatIps[c.key] = db.prepare(`
        SELECT COUNT(*) AS c FROM unit_ips t JOIN units u ON u.id = t.unit_id WHERE u.category = ?
      `).get(c.key).c;
    });
    let dbSize = 0;
    try { dbSize = fs.statSync(config.DB_PATH).size; } catch (_) { /* memória ou arquivo ausente */ }
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    const h24 = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(online),0) AS onl FROM checks WHERE ts_ms >= ?').get(dayAgo);
    const perf = db.prepare(`
      SELECT AVG(CASE WHEN online = 1 AND ms IS NOT NULL THEN ms END) AS ms,
             AVG(loss) AS loss,
             MAX(ts_ms) AS last
      FROM checks WHERE ts_ms >= ?
    `).get(dayAgo);
    const rep = reports.dailyReport();
    const samplerSummary = sampler.lastSummary();
    return json(res, 200, {
      ok: true, version: config.VERSION, app: settings.get('app_name'),
      items: units.countUnits(), units: units.countUnits(), targets: units.countTargets(),
      byCategory: byCat, byCategoryIps: byCatIps, categories: categories.list(), dbSize,
      dbPath: config.DB_PATH, dbMode: dbInfo.mode, dbError: dbInfo.error || '',
      baseSeeded: settings.get('base_seeded', '') === '1',
      uptime24h: h24.n ? Math.round((h24.onl / h24.n) * 1000) / 10 : null,
      checks24h: h24.n,
      latency24h: perf && perf.ms != null ? Math.round(perf.ms) : null,
      loss24h: perf && perf.loss != null ? Math.round(perf.loss * 1000) / 10 : null,
      lastCheck: perf ? perf.last : null,
      downsToday: rep.today.count,
      downsWeek: rep.week.count,
      digestEnabled: settings.get('digest_enabled', '1') === '1',
      digestTime: settings.get('digest_time', '17:00'),
      openIncidents: db.prepare('SELECT COUNT(*) AS c FROM incidents WHERE ended_ms IS NULL').get().c,
      samplerEnabled: sampler.enabled(), samplerInterval: sampler.seconds(),
      samplerLast: samplerSummary.at || null,
      samplerLastCount: samplerSummary.count,
      samplerLastDuration: sampler.state.lastDuration,
      samplerLastOnline: samplerSummary.online,
      pingEngine: 'Nativo (TCP + ICMP + SMTP)',
      uptime: Math.round(process.uptime()), sessions: sessions.adminCount(),
      allowWrite: settings.get('allow_write', '1') === '1',
      defaultPort: Number(settings.get('default_port', '80')) || 80,
      lastAudit: audit.last(),
      defaultPassword: users.mustChangeAdminPassword(),
    });
  });

  router.get('/api/admin/audit', (req, res, { url }) => {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
    return json(res, 200, { ok: true, items: audit.list(limit) });
  });

  /* --------------------------- Abas / Categorias ------------------------- */
  router.post('/api/admin/categories', async (req, res) => {
    const body = await readJson(req, config.MAX_BODY);
    try {
      const item = categories.create(body);
      audit.add('admin', 'aba_criada', item.label);
      return json(res, 201, { ok: true, item, items: categories.list() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  });

  const catItem = /^\/api\/admin\/categories\/([a-z0-9_-]+)$/;
  router.put(catItem, async (req, res, { params }) => {
    const key = params[0];
    const row = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
    if (!row) return json(res, 404, { ok: false, error: 'Aba não encontrada.' });
    const body = await readJson(req, config.MAX_BODY);
    try {
      const item = categories.update(key, body);
      audit.add('admin', 'aba_atualizada', `${row.label} → ${item.label}`);
      return json(res, 200, { ok: true, item, items: categories.list() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  });

  router.delete(catItem, (req, res, { params }) => {
    const key = params[0];
    const row = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
    if (!row) return json(res, 404, { ok: false, error: 'Aba não encontrada.' });
    try {
      categories.remove(key);
    } catch (e) {
      return json(res, e.code === 'IN_USE' ? 409 : 400, { ok: false, error: e.message });
    }
    audit.add('admin', 'aba_excluida', row.label);
    return json(res, 200, { ok: true, items: categories.list() });
  });

  router.get('/api/admin/settings', (req, res) => {
    return json(res, 200, {
      ok: true,
      appName: settings.get('app_name', 'Monitor de Unidades'),
      defaultPort: Number(settings.get('default_port', '80')) || 80,
      allowWrite: settings.get('allow_write', '1') === '1',
      samplerEnabled: sampler.enabled(),
      samplerInterval: sampler.seconds(),
      alertsEnabled: settings.get('alerts_enabled', '0') === '1',
      webhookUrl: settings.get('webhook_url', ''),
      digestEnabled: settings.get('digest_enabled', '1') === '1',
      digestTime: settings.get('digest_time', '17:00'),
      emailEnabled: alerts.emailEnabled(),
    });
  });

  router.post('/api/admin/settings', async (req, res) => {
    const body = await readJson(req, config.MAX_BODY);
    if (typeof body.appName === 'string' && body.appName.trim()) settings.set('app_name', cleanText(body.appName, 60));
    const port = Number(body.defaultPort);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) settings.set('default_port', String(port));
    if (typeof body.allowWrite === 'boolean') settings.set('allow_write', body.allowWrite ? '1' : '0');
    if (typeof body.samplerEnabled === 'boolean') settings.set('sampler_enabled', body.samplerEnabled ? '1' : '0');
    if (Number.isInteger(Number(body.samplerInterval))) {
      settings.set('sampler_interval', String(Math.min(3600, Math.max(30, Number(body.samplerInterval)))));
    }
    if (typeof body.alertsEnabled === 'boolean') settings.set('alerts_enabled', body.alertsEnabled ? '1' : '0');
    if (typeof body.webhookUrl === 'string') {
      const val = cleanText(body.webhookUrl, 500);
      if (val && !alerts.validWebhookUrl(val)) {
        return json(res, 400, { ok: false, error: 'URL de webhook inválida. Use http/https público, sem usuário/senha na URL.' });
      }
      settings.set('webhook_url', val);
    }
    if (typeof body.digestEnabled === 'boolean') settings.set('digest_enabled', body.digestEnabled ? '1' : '0');
    if (typeof body.digestTime === 'string' && /^\d{2}:\d{2}$/.test(body.digestTime)) {
      settings.set('digest_time', body.digestTime);
    }
    audit.add('admin', 'configuracoes', 'Configurações atualizadas');
    sampler.schedule();
    return json(res, 200, { ok: true });
  });

  router.post('/api/admin/send-digest', async (req, res) => {
    if (!alerts.validWebhookUrl(settings.get('webhook_url', '')) && !alerts.emailEnabled()) {
      return json(res, 400, { ok: false, error: 'Configure o webhook ou o SMTP antes de enviar o resumo.' });
    }
    const out = await alerts.sendDigestNow('manual');
    return json(res, 200, {
      ok: true, sent: out.webhook.sent || out.email.sent,
      status: out.webhook.status, email: out.email,
      report: out.report,
      text: alerts.digestText(out.report),
    });
  });

  router.post('/api/admin/test-email', async (req, res) => {
    if (!alerts.emailEnabled()) {
      return json(res, 400, { ok: false, error: 'SMTP não configurado. Defina MONITOR_SMTP_* no ambiente.' });
    }
    const result = await alerts.sendEmail(
      '✅ Teste do Monitor de Unidades — envio de e-mail configurado!',
      'Teste de e-mail — Monitor de Unidades',
    );
    if (!result.sent) return json(res, 502, { ok: false, error: result.error || 'Falha no envio.' });
    audit.add('admin', 'teste_email', `${result.status} destinatário(s)`);
    return json(res, 200, { ok: true, recipients: result.status });
  });

  router.post('/api/admin/test-webhook', async (req, res) => {
    const body = await readJson(req, config.MAX_BODY);
    const target = alerts.validWebhookUrl(cleanText(body.url || settings.get('webhook_url', ''), 500));
    if (!target) return json(res, 400, { ok: false, error: 'Informe uma URL de webhook pública válida (http/https).' });
    const result = await alerts.testWebhook(target);
    if (!result.ok) return json(res, 502, { ok: false, error: result.error });
    audit.add('admin', 'teste_webhook', target);
    return json(res, 200, { ok: true, status: result.status });
  });

  router.post('/api/admin/password', async (req, res) => {
    const body = await readJson(req, config.MAX_BODY);
    const panelAdmin = users.findByUsername('admin');
    const legacyOk = verifyPassword(body.current, settings.get('admin_hash'));
    const panelOk = !!(panelAdmin && !panelAdmin.disabled
      && users.authenticate('admin', String(body.current ?? '')).ok);
    if (!legacyOk && !panelOk) {
      audit.add('admin', 'senha_falhou', 'Senha atual incorreta');
      return json(res, 400, { ok: false, error: 'Senha atual incorreta.' });
    }
    const problem = passwordProblem(body.next, 'admin');
    if (problem) return json(res, 400, { ok: false, error: problem });
    settings.set('admin_hash', hashPassword(body.next));
    settings.set('password_is_temp', '0');
    /* Mantém os dois logins com a mesma senha (quando a conta admin existe). */
    try { if (panelAdmin) users.update('admin', { password: String(body.next) }, ''); } catch (_) { /* senha legada */ }
    audit.add('admin', 'senha_alterada', '');
    return json(res, 200, { ok: true });
  });

  router.get('/api/admin/backup', (req, res) => {
    const tmp = path.join(config.SERVER_DIR, `backup-${Date.now()}.db`);
    try {
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const data = fs.readFileSync(tmp);
      fs.unlinkSync(tmp);
      audit.add('admin', 'backup', `${data.length} bytes`);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="monitor-backup-${new Date().toISOString().slice(0, 10)}.db"`,
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
      });
      return res.end(data);
    } catch (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* ignora */ }
      return json(res, 500, { ok: false, error: 'Falha no backup: ' + e.message });
    }
  });

  router.post('/api/admin/wipe', async (req, res) => {
    const body = await readJson(req, config.MAX_BODY);
    if (body.confirm !== 'APAGAR') return json(res, 400, { ok: false, error: 'Confirmação inválida.' });
    const targets = units.countTargets();
    const unitCount = units.countUnits();
    let result;
    db.exec('BEGIN');
    try {
      result = units.wipe({ units: body.units === true });
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 500, { ok: false, error: e.message });
    }
    checksClearRuntime();
    audit.add('admin', 'limpeza', body.units === true
      ? `${unitCount} unidade(s) e ${targets} IP(s) removidos`
      : `${targets} IP(s) removidos (unidades mantidas)`);
    return json(res, 200, {
      ok: true,
      removed: result.removedTargets,
      unitsRemoved: result.removedUnits,
    });
  });

  function checksClearRuntime() {
    if (ctx.checks) ctx.checks.clearRuntime();
  }
}

module.exports = { registerAuth, registerAdmin };
