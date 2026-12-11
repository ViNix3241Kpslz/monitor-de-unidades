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

const { registerAuth, registerAdmin } = require('./routes-admin');
const { registerOwnPassword } = require('./routes-password');
const { registerSupervisor } = require('./routes-supervisor');

/* ---- routes/status.js ---- */
function registerStatus(router, ctx) {
  const { config, store, services, dbInfo, sessions } = ctx;
  const { settings, units, categories } = store;
  const { sampler } = services;

  router.get('/api/health', (req, res) => {
    return json(res, 200, { ok: true, time: new Date().toISOString() });
  });

  /* Métricas para Prometheus (item 8 do plano). Sem token, só loopback. */
  router.get('/api/metrics', (req, res) => {
    const wanted = config.METRICS_TOKEN;
    if (wanted) {
      const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (got !== wanted) return json(res, 403, { ok: false, error: 'Token de métricas inválido.' });
    } else if (!ctx.security.isLoopback(req)) {
      return json(res, 403, { ok: false, error: 'Métricas disponíveis apenas na máquina local (defina MONITOR_METRICS_TOKEN).' });
    }
    const summary = sampler.lastSummary();
    const last = Number(summary.at) || 0;
    const lines = [
      '# HELP monitor_up Servidor do monitor em execução.',
      '# TYPE monitor_up gauge',
      'monitor_up 1',
      '# HELP monitor_uptime_seconds Tempo desde o início do processo.',
      '# TYPE monitor_uptime_seconds gauge',
      `monitor_uptime_seconds ${Math.round(process.uptime())}`,
      '# HELP monitor_units Unidades cadastradas.',
      '# TYPE monitor_units gauge',
      `monitor_units ${units.countUnits()}`,
      '# HELP monitor_targets IPs monitorados.',
      '# TYPE monitor_targets gauge',
      `monitor_targets ${units.countTargets()}`,
      '# HELP monitor_sampler_enabled Coletor automático ligado (1/0).',
      '# TYPE monitor_sampler_enabled gauge',
      `monitor_sampler_enabled ${sampler.enabled() ? 1 : 0}`,
      '# HELP monitor_sampler_interval_seconds Intervalo do coletor.',
      '# TYPE monitor_sampler_interval_seconds gauge',
      `monitor_sampler_interval_seconds ${sampler.seconds()}`,
      '# HELP monitor_last_collection_timestamp_seconds Última coleta (epoch). 0 = nunca.',
      '# TYPE monitor_last_collection_timestamp_seconds gauge',
      `monitor_last_collection_timestamp_seconds ${last ? Math.floor(last / 1000) : 0}`,
      '# HELP monitor_targets_online Alvos online na última coleta.',
      '# TYPE monitor_targets_online gauge',
      `monitor_targets_online ${Number(summary.online) || 0}`,
      '# HELP monitor_scan_duration_seconds Duração da última coleta neste processo (0 = coletor externo ou sem coleta).',
      '# TYPE monitor_scan_duration_seconds gauge',
      `monitor_scan_duration_seconds ${(Number(sampler.state.lastDuration) || 0) / 1000}`,
    ];
    const body = lines.join('\n') + '\n';
    res.writeHead(200, {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });

  /* Público apenas com o mínimo para a tela de login. Os contadores e o
     estado do coletor só aparecem para quem tem sessão (A1). */
  router.get('/api/status', (req, res) => {
    const base = {
      ok: true, version: config.VERSION,
      app: settings.get('app_name', 'Monitor de Unidades'),
      time: new Date().toISOString(), db: true,
    };
    const session = sessions.getPanelSession(req) || sessions.getSession(req);
    if (!session) return json(res, 200, base);
    const samplerSummary = sampler.lastSummary();
    return json(res, 200, {
      ...base,
      items: units.countUnits(), units: units.countUnits(), targets: units.countTargets(),
      dbMode: dbInfo.mode, baseSeeded: settings.get('base_seeded', '') === '1',
      supervisor: process.env.MONITOR_SUPERVISOR !== '0',
      sampler: sampler.enabled(), samplerInterval: sampler.seconds(),
      samplerLast: samplerSummary.at || null,
      samplerLastCount: samplerSummary.count,
      samplerLastDuration: sampler.state.lastDuration,
      samplerLastOnline: samplerSummary.online,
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
  const { config, services, limits, sessions } = ctx;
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
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, found: false, error: a.error });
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
    const a = sessions.requirePanelAdmin(req);
    if (!a.ok) return json(res, a.code, { ok: false, items: [], error: a.error });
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


function registerRoutes(router, ctx) {
  registerStatus(router, ctx);
  registerPing(router, ctx);
  registerDomain(router, ctx);
  registerUnits(router, ctx);
  registerReports(router, ctx);
  registerAuth(router, ctx);
  registerOwnPassword(router, ctx);
  registerAdmin(router, ctx);
  registerSupervisor(router, ctx);
}

module.exports = {
  registerRoutes,
  registerStatus,
  registerPing,
  registerDomain,
  registerUnits,
  registerReports,
  registerAuth,
  registerOwnPassword,
  registerAdmin,
};
