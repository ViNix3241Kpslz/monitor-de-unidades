'use strict';
/* =========================================================================
   Serviços do servidor: alertas/webhook, domínio (LDAP/net user), coletor e
   relatórios (dia, histórico, incidentes e quedas).
   -------------------------------------------------------------------------
   Consolidado a partir de servidor/services/*.js e services/reports/*.js.
   ========================================================================= */

const os = require('os');
const { execFile } = require('child_process');
const {
  nowIso, fmtDur, dateKeyLocal, startOfDay, startOfWeek,
  escapeFilter, usersFromLdif, foldText, parseNetUser, parseNetUserList,
  mapLimit, probeHost,
} = require('./lib');

const reports = require('./reports');

/* ---- alerts.js ---- */
/* Aceita só http/https público, sem credenciais. Evita SSRF para
   localhost, rede interna e endpoints de metadados da nuvem. */
function validWebhookUrl(raw, options = {}) {
  const allowPrivate = options.allowPrivate === true;
  const s = String(raw || '').trim();
  if (!s || s.length > 500) return '';
  let u;
  try { u = new URL(s); } catch (_) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  if (!allowPrivate) {
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' ||
        h === '::1' || h === '[::1]' || h === '169.254.169.254' || h === 'metadata.google.internal') return '';
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return '';
  }
  return u.toString();
}

function digestText(rep, appName) {
  const d = rep.today;
  const when = new Date(rep.generatedAt).toLocaleDateString('pt-BR');
  const linhas = [
    `📊 ${appName} — resumo de ${when}`,
    `Quedas hoje: ${d.count}${d.units ? ` (${d.units} unidade(s))` : ''}`,
    `Tempo fora do ar hoje: ${fmtDur(d.downMs)}`,
    `Semana até agora: ${rep.week.count} queda(s)`,
  ];
  if (rep.openNow) linhas.push(`⚠️ ${rep.openNow} IP(s) offline neste momento`);
  return linhas.join('\n');
}

function createAlerts(options = {}) {
  const settings = options.settings;
  const audit = options.audit;
  const dailyReport = options.dailyReport;
  const allowPrivate = options.allowPrivate === true;
  const logger = options.logger || console;

  function validUrl(raw) {
    return validWebhookUrl(raw, { allowPrivate });
  }

  function postWebhook(text, urlOverride = '') {
    const url = validUrl(urlOverride || settings.get('webhook_url', ''));
    if (!url) return Promise.resolve({ sent: false, status: 0 });
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text, text }),
      signal: AbortSignal.timeout(6000),
    })
      .then(r => ({ sent: r.ok, status: r.status }))
      .catch(err => { logger.warn('[webhook] falhou:', err.message); return { sent: false, status: 0 }; });
  }

  function sendAlert(text) {
    if (settings.get('alerts_enabled', '0') !== '1') return;
    postWebhook(text);
  }

  async function sendDigestNow(reason = 'manual') {
    const rep = dailyReport();
    const res = await postWebhook(digestText(rep, settings.get('app_name', 'Monitor de Unidades')));
    audit.add('servidor', 'resumo_diario', `${reason}: hoje=${rep.today.count}, semana=${rep.week.count}`);
    return { report: rep, webhook: res };
  }

  /* Envia automaticamente no horário configurado (padrão 17:00). */
  function maybeSendDigest(now = new Date()) {
    if (settings.get('digest_enabled', '0') !== '1') return false;
    const target = settings.get('digest_time', '17:00');
    const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (cur !== target) return false;
    const today = dateKeyLocal(now.getTime());
    if (settings.get('digest_last', '') === today) return false;
    settings.set('digest_last', today);
    sendDigestNow('agendado').catch(() => {});
    return true;
  }

  async function testWebhook(rawUrl, message = '✅ Teste do Monitor de Unidades — alertas configurados!') {
    const target = validUrl(rawUrl);
    if (!target) return { ok: false, error: 'Informe uma URL de webhook pública válida (http/https).' };
    try {
      const r = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: message, text: message }),
        signal: AbortSignal.timeout(6000),
      });
      return { ok: true, status: r.status };
    } catch (e) {
      return { ok: false, error: 'Não foi possível enviar: ' + e.message };
    }
  }

  return {
    validWebhookUrl: validUrl,
    postWebhook,
    sendAlert,
    sendDigestNow,
    maybeSendDigest,
    digestText: rep => digestText(rep, settings.get('app_name', 'Monitor de Unidades')),
    testWebhook,
    nowIso,
  };
}

/* ---- domain.js ---- */
const DOMAIN_CACHE_MS = 5 * 60 * 1000;
const DOMAIN_SEARCH_MS = 2 * 60 * 1000;

function localDomainInfo() {
  let osUser = '';
  try { osUser = os.userInfo().username; } catch (_) { /* ignora */ }
  const domain = process.env.USERDOMAIN || '';
  const dnsDomain = process.env.USERDNSDOMAIN || '';
  const user = process.env.USERNAME || osUser;
  const machine = os.hostname();
  const account = domain ? `${domain}\\${user}` : user;
  return {
    machine,
    domain,
    dnsDomain,
    user,
    account,
    upn: dnsDomain ? `${user}@${dnsDomain.toLowerCase()}` : '',
    domainJoined: !!dnsDomain || (!!domain && domain.toUpperCase() !== machine.toUpperCase()),
    platform: process.platform,
  };
}

function headerDomainUser(req) {
  const h = req.headers || {};
  const raw = h['x-remote-user'] || h['x-iis-windowsauthuser'] || h['remote-user'] || h['x-forwarded-user'] || '';
  return String(raw || '').split(',')[0].trim().slice(0, 120);
}

/* Executa um comando nativo do Windows (net.exe) sem passar por PowerShell. */
function runNet(args, timeout = 15000) {
  const line = 'chcp 65001>nul & net ' + args.map(a => {
    const s = String(a);
    return /^[A-Za-z0-9._$@/-]+$/.test(s) ? s : `"${s.replace(/"/g, '')}"`;
  }).join(' ');
  return new Promise(resolve => {
    execFile('cmd.exe', ['/d', '/s', '/c', line], {
      timeout,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'buffer',
    }, (error, stdout, stderr) => {
      const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || ''));
      let text = buf.toString('utf8');
      if (text.includes('\uFFFD')) {
        try { text = new TextDecoder('ibm850').decode(buf); } catch (_) { /* mantém utf8 */ }
      }
      resolve({
        ok: !error,
        killed: !!(error && error.killed),
        text,
        stderr: String(stderr || ''),
      });
    });
  });
}

function createDomainService(config = {}) {
  const ldapUrl = config.ldapUrl || '';
  const ldapBase = config.ldapBase || '';
  const ldapBindDn = config.ldapBindDn || '';
  const ldapBindPassword = config.ldapBindPassword || '';
  const ldapDomain = config.ldapDomain || '';
  const ldapEnabled = !!(ldapUrl && ldapBase);
  const domainCache = new Map(); // conta -> { at, data }
  const domainSearchCache = new Map(); // consulta -> { at, data }

  /* Consulta LDAP (opcional). Usa o utilitário `ldapsearch`, presente no
     pacote ldap-utils (Linux) e no Windows com o cliente LDAP instalado.
     Se o utilitário não existir, o servidor cai no `net user`. */
  function runLdapSearch(filter, limit = 12, timeout = 12000) {
    return new Promise(resolve => {
      const args = ['-x', '-H', ldapUrl, '-b', ldapBase, '-s', 'sub', '-l', '12', '-z', String(limit)];
      if (ldapBindDn) args.push('-D', ldapBindDn, '-w', ldapBindPassword);
      args.push(filter, 'sAMAccountName', 'cn', 'displayName', 'mail', 'userPrincipalName', 'userAccountControl');
      execFile('ldapsearch', args, {
        timeout,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
      }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          missing: !!(error && (error.code === 'ENOENT' || error.errno === 'ENOENT')),
          killed: !!(error && error.killed),
          text: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      });
    });
  }

  function ldapBaseInfo() {
    const domain = ldapDomain || ldapBase.split(',').filter(p => /^dc=/i.test(p)).map(p => p.slice(3)).join('.');
    return {
      domain,
      source: 'ldap',
      domainJoined: true,
    };
  }

  async function ldapUserCheck(account) {
    const raw = String(account || '').trim();
    let user = raw;
    if (user.includes('\\')) user = user.slice(user.lastIndexOf('\\') + 1);
    if (user.includes('@')) user = user.slice(0, user.indexOf('@'));
    if (!/^[A-Za-z0-9._$-]{1,80}$/.test(user)) {
      return { data: null, error: 'Conta do domínio inválida. Use DOMÍNIO\\usuario.' };
    }
    const filter = `(&(objectClass=user)(sAMAccountName=${escapeFilter(user)}))`;
    const out = await runLdapSearch(filter, 2);
    if (out.missing) return null; // sem ldapsearch: usa net user
    if (!out.text.trim() && out.ok === false) {
      return {
        data: null,
        error: out.killed
          ? 'A consulta ao LDAP demorou demais.'
          : `Não foi possível consultar o LDAP${out.stderr ? `: ${out.stderr.split(/\r?\n/)[0].slice(0, 160)}` : '.'}`,
      };
    }
    const info = ldapBaseInfo();
    const user0 = usersFromLdif(out.text)[0];
    if (!user0) {
      return {
        data: {
          ok: true, found: false, account: raw,
          domain: info.domain, source: 'ldap',
        },
      };
    }
    return {
      data: {
        ok: true,
        found: true,
        account: raw,
        domain: info.domain,
        source: 'ldap',
        sam: user0.sam,
        displayName: user0.displayName,
        mail: user0.mail,
        upn: user0.upn,
        disabled: user0.disabled,
      },
    };
  }

  async function ldapUserSearch(query) {
    const q = String(query || '').trim();
    if (!q) return { data: { ok: true, items: [], domain: ldapBaseInfo().domain, source: 'ldap' } };
    const escaped = escapeFilter(q);
    const filter = `(&(objectClass=user)(|(sAMAccountName=*${escaped}*)(displayName=*${escaped}*)(cn=*${escaped}*)(mail=*${escaped}*)))`;
    const out = await runLdapSearch(filter, 12, 15000);
    if (out.missing) return null; // sem ldapsearch: usa net user
    if (!out.text.trim() && out.ok === false) {
      return {
        data: null,
        error: out.killed
          ? 'A consulta ao LDAP demorou demais.'
          : `Não foi possível consultar o LDAP${out.stderr ? `: ${out.stderr.split(/\r?\n/)[0].slice(0, 160)}` : '.'}`,
      };
    }
    const info = ldapBaseInfo();
    const data = {
      ok: true,
      items: usersFromLdif(out.text).slice(0, 12).map(u => ({
        sam: u.sam,
        displayName: u.displayName,
        mail: u.mail,
        upn: u.upn,
      })),
      domain: info.domain,
      source: 'ldap',
    };
    return { data };
  }

  async function netUserCheck(account) {
    const info = localDomainInfo();
    const raw = String(account || '').trim();
    if (ldapEnabled) {
      const ldap = await ldapUserCheck(raw);
      if (ldap) return ldap;
    }
    let user = raw;
    if (user.includes('\\')) user = user.slice(user.lastIndexOf('\\') + 1);
    if (user.includes('@')) user = user.slice(0, user.indexOf('@'));
    if (!/^[A-Za-z0-9._$-]{1,80}$/.test(user)) {
      return { data: null, error: 'Conta do domínio inválida. Use DOMÍNIO\\usuario.' };
    }
    const useDomain = info.domainJoined;
    const out = await runNet(['user', user, ...(useDomain ? ['/domain'] : [])], 12000);
    const parsed = parseNetUser(out.text);
    const notFound = /(n[aã]o (?:foi|p[oô]de)|could not be found|no such user|user name could not|unknown user|unable to find user)/i.test(out.text);
    if (!parsed.found && (notFound || out.ok === false)) {
      if (!out.text.trim()) {
        return {
          data: null,
          error: out.killed
            ? 'A consulta ao domínio demorou demais.'
            : 'Não foi possível consultar o domínio. Verifique se este computador está no domínio e se o controlador responde.',
        };
      }
      return {
        data: {
          ok: true, found: false, account: raw,
          domain: useDomain ? (info.domain || info.dnsDomain) : info.machine,
          source: useDomain ? 'domain' : 'local',
        },
      };
    }
    return {
      data: {
        ok: true,
        found: true,
        account: raw,
        domain: useDomain ? (info.domain || info.dnsDomain) : info.machine,
        source: useDomain ? 'domain' : 'local',
        sam: parsed.user || user,
        displayName: parsed.full || parsed.user || user,
        mail: '',
        upn: parsed.upn || (info.dnsDomain ? `${user}@${info.dnsDomain.toLowerCase()}` : ''),
        disabled: parsed.disabled,
      },
    };
  }

  async function netUserSearch(query) {
    const info = localDomainInfo();
    const useDomain = info.domainJoined;
    const cacheKey = (useDomain ? 'd:' : 'l:') + foldText(query);
    const cached = domainSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < DOMAIN_SEARCH_MS) return { data: cached.data };

    if (ldapEnabled) {
      const ldap = await ldapUserSearch(query);
      if (ldap) {
        if (ldap.data) domainSearchCache.set(cacheKey, { at: Date.now(), data: ldap.data });
        return ldap;
      }
    }

    const out = await runNet(['user', ...(useDomain ? ['/domain'] : [])], 20000);
    if (!out.text.trim() && out.ok === false) {
      return {
        data: null,
        error: out.killed
          ? 'A consulta ao domínio demorou demais.'
          : 'Não foi possível listar as contas. Verifique se este computador está no domínio.',
      };
    }
    const q = foldText(query);
    const items = parseNetUserList(out.text)
      .filter(sam => foldText(sam).includes(q))
      .slice(0, 12)
      .map(sam => ({
        sam,
        displayName: sam,
        mail: '',
        upn: info.dnsDomain ? `${sam}@${info.dnsDomain.toLowerCase()}` : '',
      }));
    const data = {
      ok: true,
      items,
      domain: useDomain ? (info.domain || info.dnsDomain) : info.machine,
      source: useDomain ? 'domain' : 'local',
    };
    domainSearchCache.set(cacheKey, { at: Date.now(), data });
    return { data };
  }

  function cachedCheck(account) {
    const key = String(account || '').toLowerCase();
    const entry = domainCache.get(key);
    if (entry && Date.now() - entry.at < DOMAIN_CACHE_MS) return entry.data;
    return null;
  }

  function rememberCheck(account, data) {
    if (data && data.ok) domainCache.set(String(account || '').toLowerCase(), { at: Date.now(), data });
  }

  return {
    enabled: ldapEnabled,
    localDomainInfo,
    headerDomainUser,
    runNet,
    runLdapSearch,
    ldapBaseInfo,
    ldapUserCheck,
    ldapUserSearch,
    netUserCheck,
    netUserSearch,
    cachedCheck,
    rememberCheck,
  };
}

/* ---- sampler.js ---- */
function createSampler(options) {
  const settings = options.settings;
  const units = options.units;
  const checks = options.checks;
  const logger = options.logger || console;
  const probe = options.probe || { mapLimit, probeHost };
  const state = { lastAt: 0, lastCount: 0, lastDuration: 0, lastOnline: 0 };
  let timer = null;

  function enabled() {
    return settings.get('sampler_enabled', '1') === '1';
  }

  function seconds() {
    const n = Number(settings.get('sampler_interval', '120')) || 120;
    return Math.min(3600, Math.max(30, n));
  }

  async function sampleAll() {
    if (!enabled()) return 0;
    const items = units.listProbeTargets();
    if (!items.length) return 0;
    const started = Date.now();
    const parallelism = Math.min(24, Math.max(8, (os.cpus() || []).length * 2));
    const results = await probe.mapLimit(items, parallelism, it => probe.probeHost(it.ip, it.port, {
      method: it.probe || 'auto',
      timeout: it.probe === 'smtp' ? 4000 : 1500,
    }));
    const ts = Date.now();
    items.forEach((it, k) => {
      const r = results[k] || { online: false, ms: null, loss: 1, via: 'none' };
      checks.record(it, r.online, r.ms, ts, r.loss, r.via);
    });
    state.lastAt = ts;
    state.lastCount = items.length;
    state.lastDuration = ts - started;
    state.lastOnline = results.filter(r => r && r.online).length;
    return items.length;
  }

  function schedule() {
    clearTimeout(timer);
    if (!enabled()) return;
    timer = setTimeout(async () => {
      try { await sampleAll(); } catch (e) { logger.warn('[coletor]', e.message); }
      schedule();
    }, seconds() * 1000);
    if (timer.unref) timer.unref();
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  return { enabled, seconds, sampleAll, schedule, stop, state };
}


const {
  createDailyReport, createHistoryReport, createIncidentsReport,
  createOutageReport, createReports,
} = reports;

module.exports = {
  createAlerts, validWebhookUrl, digestText, createDomainService,
  localDomainInfo, headerDomainUser, runNet, createSampler,
  createDailyReport, createHistoryReport, createIncidentsReport,
  createOutageReport, createReports,
};
