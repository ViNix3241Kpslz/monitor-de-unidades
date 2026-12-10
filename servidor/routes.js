'use strict';
/* =========================================================================
   Rotas da API, na ordem em que são registradas: status/abas, ping, domínio,
   unidades, relatórios, autenticação do painel e administração.
   -------------------------------------------------------------------------
   Consolidado a partir de servidor/http/routes/*.js. Cada bloco mantém seu
   próprio register e recebe o contexto montado em servidor.js.
   ========================================================================= */

const fs = require('fs');
const path = require('path');
const {
  json, readJson, panelCookieHeader, adminCookieHeader,
} = require('./http');
const {
  cleanText, validTarget, mapLimit, probeHost, validateUnitIp,
  parseReportDay, verifyPassword, hashPassword,
} = require('./lib');

/* ---- routes/status.js ---- */
function registerStatus(router, ctx) {
  const { config, store, services, dbInfo } = ctx;
  const { settings, units, categories } = store;
  const { sampler } = services;

  router.get('/api/health', (req, res) => {
    return json(res, 200, { ok: true, time: new Date().toISOString() });
  });

  /* Público (sem dados internos: caminho do banco, host, versões). */
  router.get('/api/status', (req, res) => {
    return json(res, 200, {
      ok: true, version: config.VERSION, app: settings.get('app_name', 'Monitor de Unidades'),
      items: units.countUnits(), units: units.countUnits(), targets: units.countTargets(),
      time: new Date().toISOString(), db: true,
      dbMode: dbInfo.mode, baseSeeded: settings.get('base_seeded', '') === '1',
      supervisor: process.env.MONITOR_SUPERVISOR !== '0',
      sampler: sampler.enabled(), samplerInterval: sampler.seconds(),
      samplerLast: sampler.state.lastAt || null,
      samplerLastCount: sampler.state.lastCount,
      samplerLastDuration: sampler.state.lastDuration,
      samplerLastOnline: sampler.state.lastOnline,
      uptime: Math.round(process.uptime()),
      startedAt: config.STARTED_AT,
      ping: { engine: 'native', icmp: true, tcp: true, smtp: true, concurrency: 20 },
    });
  });

  const listHandler = (req, res) => json(res, 200, {
    ok: true, items: units.list(),
    units: units.countUnits(), targets: units.countTargets(),
  });
  router.get('/api/ips', listHandler);
  router.get('/api/units', listHandler);

  router.get('/api/categories', (req, res) => {
    return json(res, 200, { ok: true, items: categories.list() });
  });
}

/* ---- routes/ping.js ---- */
function registerPing(router, ctx) {
  const { config, store, security, limits } = ctx;

  router.post('/api/ping', async (req, res, { clientIp }) => {
    if (!limits.ping.allow(clientIp)) {
      return json(res, 429, { ok: false, error: 'Muitos pedidos de ping. Aguarde um minuto.' });
    }
    const body = await readJson(req, config.MAX_BODY);
    const rawTargets = Array.isArray(body.targets) ? body.targets.slice(0, 300) : [];
    if (!rawTargets.length) return json(res, 400, { ok: false, error: 'Envie pelo menos um alvo.' });
    const method = ['auto', 'icmp', 'tcp', 'smtp'].includes(body.method) ? body.method : 'auto';
    const started = Date.now();
    /* Pela rede, só é permitido sondar IPs que já estão cadastrados.
       Isso impede que uma sessão (ou o add-in) vire um scanner interno.
       Na própria máquina (loopback confiável) o operador pode testar
       um IP novo antes de salvar. */
    const trustedLocal = (config.TRUST_LOCAL && security.isLoopback(req)) || security.tokenAllowed(req);
    let knownHosts = null;
    if (!trustedLocal) {
      knownHosts = new Set(
        store.db.prepare('SELECT ip FROM unit_ips').all().map(r => String(r.ip || '').trim().toLowerCase())
      );
    }
    const targets = rawTargets.map(t => {
      const ip = cleanText(t && t.ip, 120);
      const port = Number(t && t.port) || 80;
      const timeout = Math.min(5000, Math.max(300, Number(t && t.timeout) || 1500));
      const own = ['auto', 'tcp', 'icmp', 'smtp'].includes(t && t.method) ? t.method : '';
      const unknown = knownHosts && !knownHosts.has(ip.toLowerCase());
      return {
        ip, port, timeout, method: own || method,
        error: unknown ? 'Alvo não cadastrado' : (!validTarget(ip) ? 'IP/host inválido' : (!Number.isInteger(port) || port < 1 || port > 65535 ? 'Porta inválida' : '')),
      };
    });
    const results = await mapLimit(targets, 20, async t => {
      if (t.error) return { ip: t.ip, port: t.port, online: false, ms: null, loss: null, via: 'none', method: t.method, error: t.error };
      const r = await probeHost(t.ip, t.port, { method: t.method, timeout: t.timeout });
      return {
        ip: t.ip, port: t.port, method: t.method,
        online: !!r.online,
        ms: r.ms ?? null,
        loss: r.loss != null ? Math.round(r.loss * 1000) / 1000 : null,
        sent: r.sent ?? null,
        recv: r.recv ?? null,
        via: r.via || 'none',
        ...(r.error ? { error: r.error } : {}),
        checkedAt: Date.now(),
      };
    });
    return json(res, 200, {
      ok: true, engine: 'native', method, elapsed: Date.now() - started,
      results,
    });
  });
}

/* ---- routes/domain.js ---- */
function registerDomain(router, ctx) {
  const { config, services, limits } = ctx;
  const domain = services.domain;

  router.get('/api/domain/whoami', (req, res) => {
    const local = domain.localDomainInfo();
    if (domain.enabled) {
      const base = domain.ldapBaseInfo();
      local.domain = base.domain;
      local.dnsDomain = base.domain;
      local.domainJoined = true;
      local.platform = 'ldap';
    }
    const clientAccount = domain.headerDomainUser(req);
    return json(res, 200, {
      ok: true,
      ...local,
      clientAccount,
      source: clientAccount ? 'windows-auth' : 'servidor',
    });
  });

  router.post('/api/domain/check', async (req, res, { clientIp }) => {
    if (!limits.domain.allow(clientIp)) {
      return json(res, 429, { ok: false, found: false, error: 'Muitas consultas ao domínio. Aguarde um minuto.' });
    }
    if (process.platform !== 'win32' && !domain.enabled) {
      return json(res, 200, { ok: false, found: false, error: 'Consulta ao domínio disponível apenas no Windows (ou configure MONITOR_LDAP_URL e MONITOR_LDAP_BASE).' });
    }

    const body = await readJson(req, config.MAX_BODY);
    const account = String(body.account || '').replace(/\s+/g, '').slice(0, 120);
    if (!/^[A-Za-z0-9._-]{1,80}(?:\\[A-Za-z0-9._$-]{1,40}|@[A-Za-z0-9.-]{2,80})?$/.test(account)) {
      return json(res, 400, { ok: false, found: false, error: 'Conta do domínio inválida. Use DOMÍNIO\\usuario.' });
    }

    const cached = domain.cachedCheck(account);
    if (cached) return json(res, 200, cached);

    const { data, error } = await domain.netUserCheck(account);
    if (!data) return json(res, 200, { ok: false, found: false, account, error: error || 'Não foi possível consultar o domínio.' });
    domain.rememberCheck(account, data);
    return json(res, 200, data);
  });

  router.get('/api/domain/search', async (req, res, { url, clientIp }) => {
    if (!limits.domain.allow(clientIp)) {
      return json(res, 429, { ok: false, items: [], error: 'Muitas consultas ao domínio. Aguarde um minuto.' });
    }
    if (process.platform !== 'win32' && !domain.enabled) {
      return json(res, 200, { ok: false, items: [], error: 'Consulta ao domínio disponível apenas no Windows (ou configure MONITOR_LDAP_URL e MONITOR_LDAP_BASE).' });
    }

    const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
    if (q.length < 2) return json(res, 200, { ok: true, items: [], domain: domain.localDomainInfo().domain });

    const { data, error } = await domain.netUserSearch(q);
    if (!data) return json(res, 200, { ok: false, items: [], error: error || 'Não foi possível consultar o domínio.' });
    return json(res, 200, data);
  });
}

/* ---- routes/units.js ---- */
function registerUnits(router, ctx) {
  const { config, store, checks } = ctx;
  const { db, settings, audit, units } = store;

  function writesDisabled() {
    return settings.get('allow_write', '1') === '0';
  }

  function dropRuntime(ids) {
    for (const id of ids || []) checks.removeRuntime(id);
  }

  router.post('/api/ips', async (req, res) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req, config.MAX_BODY);
    const { unit, error } = units.validate(body);
    if (error) return json(res, 400, { ok: false, error });
    try {
      db.exec('BEGIN');
      const r = units.upsert(unit, null, Array.isArray(body.ips) ? body.ips : []);
      db.exec('COMMIT');
      dropRuntime(r.removedIpIds);
      audit.add('painel', r.created ? 'unidade_criada' : 'unidade_atualizada', unit.name);
      return json(res, r.created ? 201 : 200, { ok: true, id: r.id, item: units.get(r.id) });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 400, { ok: false, error: e.message });
    }
  });

  const unitItem = /^\/api\/(?:ips|units)\/([A-Za-z0-9_-]+)$/;
  async function unitItemHandler(req, res, { params }) {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const row = db.prepare('SELECT * FROM units WHERE id = ?').get(params[0]);
    if (!row) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    if (req.method === 'DELETE') {
      try {
        const removed = units.remove(row.id);
        dropRuntime(removed.removedIpIds);
      } catch (e) {
        return json(res, 500, { ok: false, error: e.message });
      }
      audit.add('painel', 'unidade_excluida', row.name);
      return json(res, 200, { ok: true });
    }
    const body = await readJson(req, config.MAX_BODY);
    const { unit, error } = units.validate(body);
    if (error) return json(res, 400, { ok: false, error });
    try {
      db.exec('BEGIN');
      const r = units.upsert(unit, params[0], Array.isArray(body.ips) ? body.ips : undefined);
      db.exec('COMMIT');
      dropRuntime(r.removedIpIds);
      audit.add('painel', 'unidade_atualizada', unit.name);
      return json(res, 200, { ok: true, id: r.id, item: units.get(r.id) });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 400, { ok: false, error: e.message });
    }
  }
  router.put(unitItem, unitItemHandler);
  router.delete(unitItem, unitItemHandler);

  /* IPs individuais de uma unidade (usado pelo admin e pelo painel). */
  const unitIps = /^\/api\/units\/([A-Za-z0-9_-]+)\/ips$/;
  router.post(unitIps, async (req, res, { params }) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(params[0]);
    if (!unit) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    const { target, error } = validateUnitIp(await readJson(req, config.MAX_BODY));
    if (error) return json(res, 400, { ok: false, error });
    const owner = units.ownerOf(target.ip);
    if (owner) {
      return json(res, 409, {
        ok: false,
        error: owner.unit_id === unit.id
          ? `O IP ${target.ip} já está cadastrado nesta unidade.`
          : `O IP ${target.ip} já está cadastrado na unidade "${owner.name}".`,
      });
    }
    units.insertTarget(unit.id, target);
    audit.add('painel', 'ip_adicionado', `${unit.name} (${target.ip})`);
    return json(res, 201, { ok: true, item: units.get(unit.id) });
  });

  const unitIpItem = /^\/api\/units\/([A-Za-z0-9_-]+)\/ips\/([A-Za-z0-9_-]+)$/;
  async function unitIpHandler(req, res, { params }) {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(params[0]);
    if (!unit) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    const row = units.findTarget(unit.id, params[1]);
    if (!row) return json(res, 404, { ok: false, error: 'IP não encontrado nesta unidade.' });
    if (req.method === 'DELETE') {
      units.deleteTarget(row.id);
      checks.removeRuntime(row.id);
      audit.add('painel', 'ip_excluido', `${unit.name} (${row.ip})`);
      return json(res, 200, { ok: true, item: units.get(unit.id) });
    }
    const { target, error } = validateUnitIp(await readJson(req, config.MAX_BODY));
    if (error) return json(res, 400, { ok: false, error });
    const owner = units.ownerOf(target.ip);
    if (owner && owner.id !== row.id) {
      return json(res, 409, { ok: false, error: `O IP ${target.ip} já está cadastrado na unidade "${owner.name}".` });
    }
    units.updateTarget(row.id, target);
    audit.add('painel', 'ip_atualizado', `${unit.name} (${target.ip})`);
    return json(res, 200, { ok: true, item: units.get(unit.id) });
  }
  router.put(unitIpItem, unitIpHandler);
  router.delete(unitIpItem, unitIpHandler);

  router.post('/api/ips/import', async (req, res) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req, config.MAX_BODY);
    let result;
    db.exec('BEGIN');
    try {
      result = units.importMany({
        items: Array.isArray(body.items) ? body.items : [],
        mode: body.mode,
        categories: body.categories,
      });
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 500, { ok: false, error: 'Falha na importação: ' + e.message });
    }
    if (result.clearedAll) checks.clearRuntime();
    else dropRuntime(result.removedIpIds);
    audit.add('admin', 'importacao', `${result.unitsAdded} unidade(s) nova(s), ${result.ipsAdded} IP(s) novo(s), modo ${result.mode}`);
    return json(res, 200, {
      ok: true, mode: result.mode, added: result.added, updated: result.updated,
      unitsAdded: result.unitsAdded, unitsUpdated: result.unitsUpdated,
      ipsAdded: result.ipsAdded, ipsUpdated: result.ipsUpdated, skipped: result.skipped,
    });
  });

  router.post('/api/checks', async (req, res) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req, config.MAX_BODY);
    const samples = Array.isArray(body.samples) ? body.samples.slice(0, 500) : [];
    const now = Date.now();
    const find = db.prepare(`
      SELECT t.id, t.ip, t.port, u.name
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      WHERE t.id = ?
    `);
    let stored = 0;
    db.exec('BEGIN');
    try {
      for (const s of samples) {
        const id = typeof s.id === 'string' ? s.id.slice(0, 64) : '';
        const item = id ? find.get(id) : null;
        if (!item) continue;
        const ms = s.ms != null && Number.isFinite(Number(s.ms)) ? Math.max(0, Math.round(Number(s.ms))) : null;
        const loss = s.loss != null && Number.isFinite(Number(s.loss)) ? Math.min(1, Math.max(0, Number(s.loss))) : null;
        const via = ['tcp', 'icmp', 'smtp', 'http', 'none'].includes(s.via) ? s.via : null;
        checks.record(item, !!s.online, ms, now, loss, via);
        stored++;
      }
      db.exec('COMMIT');
    } catch (_) {
      db.exec('ROLLBACK');
      return json(res, 500, { ok: false, error: 'Falha ao gravar o histórico.' });
    }
    return json(res, 200, { ok: true, stored, ts: now });
  });
}

/* ---- routes/reports.js ---- */
function registerReports(router, ctx) {
  const { services } = ctx;
  const reports = services.reports;

  router.get('/api/report/daily', (req, res) => {
    return json(res, 200, { ok: true, ...reports.dailyReport() });
  });

  router.get('/api/report/outages', (req, res, { url }) => {
    const days = Math.min(3650, Math.max(0, Number(url.searchParams.get('days')) || 0));
    const fromMs = parseReportDay(url.searchParams.get('from'), false);
    const toMs = parseReportDay(url.searchParams.get('to'), true);
    const unitRaw = String(url.searchParams.get('unit') || '').trim();
    const unitId = unitRaw && unitRaw.length <= 64 ? unitRaw : null;
    const catRaw = String(url.searchParams.get('cat') || '').trim();
    const category = catRaw && catRaw.length <= 64 ? catRaw : null;
    const hasRange = Number.isFinite(fromMs) || Number.isFinite(toMs);
    return json(res, 200, reports.outageReport(hasRange ? 0 : days, fromMs, toMs, unitId, category));
  });

  router.get('/api/incidents', (req, res, { url }) => {
    const hours = Math.min(8760, Math.max(1, Number(url.searchParams.get('hours')) || 168));
    return json(res, 200, reports.incidentsReport(hours));
  });

  router.get('/api/history', (req, res, { url }) => {
    const hours = Math.min(720, Math.max(1, Number(url.searchParams.get('hours')) || 24));
    const buckets = Math.min(96, Math.max(12, Number(url.searchParams.get('buckets')) || 48));
    return json(res, 200, reports.historyReport({ hours, buckets }));
  });
}

/* ---- routes/auth.js ---- */
function registerAuth(router, ctx) {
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
    const body = await readJson(req, config.MAX_BODY);
    if (!verifyPassword(body.password, settings.get('admin_hash'))) {
      limits.adminLogin.fail(clientIp);
      audit.add('admin', 'login_falhou', `IP ${clientIp}`);
      return json(res, 401, { ok: false, error: 'Senha incorreta.' });
    }
    limits.adminLogin.reset(clientIp);
    const token = sessions.createSession();
    audit.add('admin', 'login', `IP ${clientIp}`);
    return json(res, 200, {
      ok: true,
      mustChangePassword: users.mustChangeAdminPassword(),
    }, { 'Set-Cookie': adminCookieHeader(req, token, false, cookieOptions) });
  });

  router.post('/api/admin/logout', (req, res) => {
    const s = sessions.getSession(req);
    if (s) {
      sessions.sessions.delete(s.token);
      audit.add('admin', 'logout', '');
    }
    return json(res, 200, { ok: true }, {
      'Set-Cookie': adminCookieHeader(req, '', true, cookieOptions),
    });
  });

  router.get('/api/admin/session', (req, res) => {
    return json(res, 200, { ok: true, authenticated: !!sessions.getSession(req) });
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
      samplerLast: sampler.state.lastAt || null,
      samplerLastCount: sampler.state.lastCount,
      samplerLastDuration: sampler.state.lastDuration,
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
    if (!alerts.validWebhookUrl(settings.get('webhook_url', ''))) {
      return json(res, 400, { ok: false, error: 'Configure a URL do webhook antes de enviar o resumo.' });
    }
    const out = await alerts.sendDigestNow('manual');
    return json(res, 200, {
      ok: true, sent: out.webhook.sent, status: out.webhook.status,
      report: out.report,
      text: alerts.digestText(out.report),
    });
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
    if (!verifyPassword(body.current, settings.get('admin_hash'))) {
      audit.add('admin', 'senha_falhou', 'Senha atual incorreta');
      return json(res, 400, { ok: false, error: 'Senha atual incorreta.' });
    }
    if (String(body.next || '').length < 6) return json(res, 400, { ok: false, error: 'A nova senha precisa ter ao menos 6 caracteres.' });
    settings.set('admin_hash', hashPassword(body.next));
    settings.set('password_is_temp', '0');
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

function registerRoutes(router, ctx) {
  registerStatus(router, ctx);
  registerPing(router, ctx);
  registerDomain(router, ctx);
  registerUnits(router, ctx);
  registerReports(router, ctx);
  registerAuth(router, ctx);
  registerAdmin(router, ctx);
}

const ROUTE_MODULES = [
  { register: registerStatus },
  { register: registerPing },
  { register: registerDomain },
  { register: registerUnits },
  { register: registerReports },
  { register: registerAuth },
  { register: registerAdmin },
];

module.exports = {
  registerRoutes,
  ROUTE_MODULES,
  registerStatus,
  registerPing,
  registerDomain,
  registerUnits,
  registerReports,
  registerAuth,
  registerAdmin,
};
