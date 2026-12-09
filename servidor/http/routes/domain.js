'use strict';
/* Consulta ao domínio / Active Directory. */

const { json, readJson } = require('../util');

function register(router, ctx) {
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

module.exports = { register };
