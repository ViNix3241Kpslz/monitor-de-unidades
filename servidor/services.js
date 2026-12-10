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

/* ---- reports/daily.js ---- */
function createDailyReport(db) {
  function dailyReport() {
    const now = Date.now();
    const today = startOfDay(now);
    const week = startOfWeek(now);
    const rows = db.prepare(`
      SELECT i.id, i.ip_id, i.started_ms, i.ended_ms,
             u.id AS unit_id, u.name AS unit_name, t.ip, t.port
      FROM incidents i
      LEFT JOIN unit_ips t ON t.id = i.ip_id
      LEFT JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms >= ? OR i.ended_ms IS NULL
    `).all(week);

    const overlap = (r, from, to) => {
      const s = Math.max(r.started_ms, from);
      const e = Math.min(r.ended_ms || now, to);
      return Math.max(0, e - s);
    };

    const todayRows = rows.filter(r => r.started_ms >= today);
    const perItem = new Map();
    for (const r of todayRows) {
      const cur = perItem.get(r.ip_id) || {
        unitId: r.unit_id || '', name: r.unit_name || 'Unidade removida',
        ip: r.ip || '', port: r.port || 80, count: 0, open: 0, downMs: 0,
      };
      cur.count++;
      if (!r.ended_ms) cur.open++;
      cur.downMs += overlap(r, today, now);
      perItem.set(r.ip_id, cur);
    }
    const items = [...perItem.values()].sort((a, b) => b.count - a.count || b.downMs - a.downMs);

    return {
      generatedAt: nowIso(),
      date: dateKeyLocal(now),
      today: {
        count: todayRows.length,
        units: new Set(todayRows.map(r => r.unit_id).filter(Boolean)).size,
        open: todayRows.filter(r => !r.ended_ms).length,
        downMs: rows.reduce((acc, r) => acc + overlap(r, today, now), 0),
        items,
      },
      week: {
        start: week,
        count: rows.length,
        units: new Set(rows.map(r => r.unit_id).filter(Boolean)).size,
      },
      openNow: rows.filter(r => !r.ended_ms).length,
    };
  }

  return dailyReport;
}

/* ---- reports/history.js ---- */
function createHistoryReport(db) {
  function historyReport(params = {}) {
    const hours = Math.min(720, Math.max(1, Number(params.hours) || 24));
    const buckets = Math.min(96, Math.max(12, Number(params.buckets) || 48));
    const since = Date.now() - hours * 3600 * 1000;
    const span = hours * 3600 * 1000;
    const targets = db.prepare(`
      SELECT t.id, t.ip, t.port, t.label, t.unit_id, u.name, u.category
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      ORDER BY u.category, u.name COLLATE NOCASE, t.ip
    `).all();
    // Até 48h vale ler cada amostra (buckets finos). Acima disso, o resumo
    // por hora evita trazer milhões de linhas para o JavaScript.
    const useHourly = hours > 48;
    const rows = useHourly
      ? db.prepare(`
          SELECT ip_id, hour_ms AS ts_ms, total, online, ms_sum, ms_n, loss_sum, loss_n
          FROM checks_hourly WHERE hour_ms >= ?
        `).all(Math.floor(since / 3600000) * 3600000)
      : db.prepare('SELECT ip_id, ts_ms, online, ms, loss FROM checks WHERE ts_ms >= ?').all(since);
    const lastRows = db.prepare(`
      SELECT c.ip_id, c.online, c.ms, c.loss, c.via, c.ts_ms FROM checks c
      JOIN (SELECT ip_id, MAX(ts_ms) AS m FROM checks GROUP BY ip_id) t
        ON t.ip_id = c.ip_id AND t.m = c.ts_ms
    `).all();
    const lastMap = new Map(lastRows.map(r => [r.ip_id, r]));

    const map = new Map();
    for (const r of rows) {
      let g = map.get(r.ip_id);
      if (!g) {
        g = {
          total: 0, on: 0, last: 0,
          b: new Array(buckets).fill(0), n: new Array(buckets).fill(0),
          mb: new Array(buckets).fill(0), mn: new Array(buckets).fill(0),
          msSum: 0, msN: 0, lossSum: 0, lossN: 0,
        };
        map.set(r.ip_id, g);
      }
      let bi = Math.floor(((r.ts_ms - since) / span) * buckets);
      if (bi < 0) bi = 0;
      if (bi >= buckets) bi = buckets - 1;
      if (useHourly) {
        g.total += r.total;
        g.on += r.online;
        if (r.ts_ms > g.last) g.last = r.ts_ms;
        g.b[bi] += r.online * 100;
        g.n[bi] += r.total;
        g.msSum += r.ms_sum;
        g.msN += r.ms_n;
        g.mb[bi] += r.ms_sum;
        g.mn[bi] += r.ms_n;
        g.lossSum += r.loss_sum;
        g.lossN += r.loss_n;
      } else {
        g.total++;
        if (r.online) g.on++;
        if (r.ts_ms > g.last) g.last = r.ts_ms;
        g.b[bi] += r.online ? 100 : 0;
        g.n[bi]++;
        if (r.online && r.ms != null) {
          g.msSum += Number(r.ms);
          g.msN++;
          g.mb[bi] += Number(r.ms);
          g.mn[bi]++;
        }
        if (r.loss != null) {
          g.lossSum += Number(r.loss);
          g.lossN++;
        }
      }
    }

    const items = targets.map(ip => {
      const g = map.get(ip.id);
      const last = lastMap.get(ip.id);
      return {
        id: ip.id, unitId: ip.unit_id, name: ip.name, ip: ip.ip,
        port: ip.port, label: ip.label || '', category: ip.category,
        uptime: g && g.total ? Math.round((g.on / g.total) * 1000) / 10 : null,
        checks: g ? g.total : 0,
        last: last ? last.ts_ms : (g ? g.last : 0),
        lastOnline: last ? !!last.online : null,
        lastMs: last ? last.ms : null,
        lastLoss: last && last.loss != null ? Math.round(Number(last.loss) * 1000) / 10 : null,
        lastVia: last ? last.via : null,
        lastCheck: last ? last.ts_ms : 0,
        avgMs: g && g.msN ? Math.round(g.msSum / g.msN) : null,
        loss: g && g.lossN ? Math.round((g.lossSum / g.lossN) * 1000) / 10 : null,
        buckets: g ? g.b.map((v, i) => (g.n[i] ? Math.round(v / g.n[i]) : null)) : new Array(buckets).fill(null),
        msBuckets: g ? g.mb.map((v, i) => (g.mn[i] ? Math.round(v / g.mn[i]) : null)) : new Array(buckets).fill(null),
      };
    });

    let total = 0, on = 0, msSum = 0, msN = 0, lossSum = 0, lossN = 0;
    for (const g of map.values()) {
      total += g.total; on += g.on;
      msSum += g.msSum; msN += g.msN;
      lossSum += g.lossSum; lossN += g.lossN;
    }
    return {
      ok: true, hours, buckets, since, generatedAt: nowIso(),
      overall: total ? Math.round((on / total) * 1000) / 10 : null,
      overallMs: msN ? Math.round(msSum / msN) : null,
      overallLoss: lossN ? Math.round((lossSum / lossN) * 1000) / 10 : null,
      checksTotal: total,
      unitsTotal: db.prepare('SELECT COUNT(*) AS c FROM units').get().c,
      targetsTotal: targets.length,
      items,
    };
  }

  return historyReport;
}

/* ---- reports/incidents.js ---- */
function createIncidentsReport(db) {
  function incidentsReport(hours = 168) {
    const safeHours = Math.min(8760, Math.max(1, Number(hours) || 168));
    const since = Date.now() - safeHours * 3600 * 1000;
    const rows = db.prepare(`
      SELECT i.id, i.ip_id, i.started_ms, i.last_ms, i.ended_ms,
             t.unit_id, t.ip, t.port, t.label, u.name
      FROM incidents i
      LEFT JOIN unit_ips t ON t.id = i.ip_id
      LEFT JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms >= ? OR i.ended_ms IS NULL
      ORDER BY i.started_ms DESC LIMIT 300
    `).all(since);
    const now = Date.now();
    const items = rows.map(r => ({
      id: r.id,
      ipId: r.ip_id,
      unitId: r.unit_id || '',
      name: r.name || 'Unidade removida',
      ip: r.ip || '',
      port: r.port || 80,
      label: r.label || '',
      started: r.started_ms,
      ended: r.ended_ms || null,
      last: r.last_ms,
      duration: (r.ended_ms || now) - r.started_ms,
      open: !r.ended_ms,
    }));
    return {
      ok: true,
      hours: safeHours,
      open: items.filter(i => i.open).length,
      total: items.length,
      items,
    };
  }

  return incidentsReport;
}

/* ---- reports/outage.js ---- */
function createOutageReport({ db, categories }) {
  function outageReport(days = 0, fromMs = null, toMs = null, unitId = null, category = null) {
    const now = Date.now();
    const hasFrom = Number.isFinite(fromMs);
    const hasTo = Number.isFinite(toMs);
    const custom = hasFrom || hasTo;
    let since = hasFrom ? fromMs : (days > 0 ? now - days * 86400000 : 0);
    let until = hasTo ? toMs : now;
    if (until < since) { const swap = since; since = until; until = swap; }
    const windowMs = Math.max(0, until - since);

    // Filtros opcionais: uma unidade ou um bloco (categoria) inteiro.
    const scopeConds = [];
    const scopeArgs = [];
    if (unitId) { scopeConds.push('t.unit_id = ?'); scopeArgs.push(unitId); }
    if (category) { scopeConds.push('u.category = ?'); scopeArgs.push(category); }
    const filter = scopeConds.length ? ' AND ' + scopeConds.join(' AND ') : '';

    // Incidentes com qualquer sobreposição com a janela.
    const rows = db.prepare(`
      SELECT i.ip_id, i.started_ms, i.ended_ms,
             t.ip, t.port, t.label, t.unit_id
      FROM incidents i
      JOIN unit_ips t ON t.id = i.ip_id
      JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms <= ? AND (i.ended_ms IS NULL OR i.ended_ms >= ?)${filter}
      ORDER BY i.started_ms ASC
    `).all(until, since, ...scopeArgs);

    // Disponibilidade: amostras horárias dentro da janela.
    const hourly = db.prepare(`
      SELECT h.ip_id, t.unit_id,
             COUNT(*) AS hours, SUM(h.total) AS total, SUM(h.online) AS online
      FROM checks_hourly h
      JOIN unit_ips t ON t.id = h.ip_id
      JOIN units u ON u.id = t.unit_id
      WHERE h.hour_ms >= ? AND h.hour_ms <= ?${filter}
      GROUP BY h.ip_id, t.unit_id
    `).all(since, until, ...scopeArgs);

    let units;
    if (unitId) {
      units = db.prepare('SELECT id, name, category FROM units WHERE id = ?').all(unitId);
    } else if (category) {
      units = db.prepare('SELECT id, name, category FROM units WHERE category = ? ORDER BY name COLLATE NOCASE').all(category);
    } else {
      units = db.prepare('SELECT id, name, category FROM units ORDER BY name COLLATE NOCASE').all();
    }
    const ipRows = new Map(db.prepare('SELECT id, unit_id, ip, port, label FROM unit_ips').all()
      .map(r => [r.id, r]));

    const items = units.map(u => ({
      unitId: u.id, name: u.name, category: u.category,
      count: 0, open: 0, downMs: 0, firstAt: null, lastAt: null, ips: [],
      checks: 0, onlineChecks: 0, uptimePct: null, onlineMs: null, measuredMs: null,
      events: [], eventsTotal: 0, eventsTruncated: false,
    }));
    const byId = new Map(items.map(i => [i.unitId, i]));
    const ipStats = new Map();
    const unitHours = new Map();
    const MAX_EVENTS_PER_UNIT = 200;
    const MAX_EVENTS_TOTAL = 4000;
    let eventsKept = 0;

    for (const h of hourly) {
      const stats = {
        hours: Number(h.hours) || 0,
        total: Number(h.total) || 0,
        online: Number(h.online) || 0,
      };
      stats.uptimePct = stats.total > 0 ? (stats.online / stats.total) * 100 : null;
      stats.measuredMs = Math.min(stats.hours * 3600000, windowMs > 0 ? windowMs : Infinity);
      stats.onlineMs = stats.uptimePct != null ? Math.round((stats.uptimePct / 100) * stats.measuredMs) : null;
      ipStats.set(h.ip_id, stats);

      const unit = byId.get(h.unit_id);
      if (!unit) continue;
      unit.checks += stats.total;
      unit.onlineChecks += stats.online;
      unitHours.set(unit.unitId, Math.max(unitHours.get(unit.unitId) || 0, stats.hours));
    }

    for (const unit of items) {
      if (unit.checks > 0) {
        unit.uptimePct = (unit.onlineChecks / unit.checks) * 100;
        const hours = unitHours.get(unit.unitId) || 0;
        unit.measuredMs = Math.min(hours * 3600000, windowMs > 0 ? windowMs : Infinity);
        unit.onlineMs = Math.round((unit.uptimePct / 100) * unit.measuredMs);
      }
    }

    const ipMaps = new Map();
    for (const r of rows) {
      const unit = byId.get(r.unit_id);
      if (!unit) continue; // unidade removida não entra no relatório

      const start = Math.max(r.started_ms, since);
      const end = Math.min(r.ended_ms || until, until);
      const dur = Math.max(0, end - start);
      unit.count++;
      unit.downMs += dur;
      if (!r.ended_ms) unit.open++;
      if (unit.firstAt == null || r.started_ms < unit.firstAt) unit.firstAt = r.started_ms;
      if (unit.lastAt == null || r.started_ms > unit.lastAt) unit.lastAt = r.started_ms;

      let m = ipMaps.get(unit.unitId);
      if (!m) { m = new Map(); ipMaps.set(unit.unitId, m); }
      let ip = m.get(r.ip_id);
      if (!ip) {
        const st = ipStats.get(r.ip_id);
        ip = {
          ip: r.ip || '', port: r.port || 80, label: r.label || '',
          count: 0, open: 0, downMs: 0, lastAt: null,
          checks: st ? st.total : 0,
          onlineChecks: st ? st.online : 0,
          uptimePct: st ? st.uptimePct : null,
          onlineMs: st ? st.onlineMs : null,
          measuredMs: st ? st.measuredMs : null,
        };
        m.set(r.ip_id, ip);
      }
      ip.count++;
      ip.downMs += dur;
      if (!r.ended_ms) ip.open++;
      if (ip.lastAt == null || r.started_ms > ip.lastAt) ip.lastAt = r.started_ms;

      unit.eventsTotal++;
      if (unit.events.length < MAX_EVENTS_PER_UNIT && eventsKept < MAX_EVENTS_TOTAL) {
        unit.events.push({
          ip: r.ip || '', port: r.port || 80, label: r.label || '',
          startedMs: r.started_ms, endedMs: r.ended_ms || null,
          open: !r.ended_ms, durationMs: dur,
        });
        eventsKept++;
      } else {
        unit.eventsTruncated = true;
      }
    }

    // IPs sem nenhuma queda no período também aparecem, com a disponibilidade.
    for (const unit of items) {
      const m = ipMaps.get(unit.unitId) || new Map();
      ipMaps.set(unit.unitId, m);
      for (const [ipId, st] of ipStats) {
        if (m.has(ipId)) continue;
        const row = ipRows.get(ipId);
        if (!row || row.unit_id !== unit.unitId) continue;
        m.set(ipId, {
          ip: row.ip || '', port: row.port || 80, label: row.label || '',
          count: 0, open: 0, downMs: 0, lastAt: null,
          checks: st.total, onlineChecks: st.online, uptimePct: st.uptimePct,
          onlineMs: st.onlineMs, measuredMs: st.measuredMs,
        });
      }
      unit.ips = [...m.values()].sort((a, b) => b.count - a.count || b.downMs - a.downMs);
      unit.events.sort((a, b) => b.startedMs - a.startedMs);
    }

    items.sort((a, b) => b.count - a.count || b.downMs - a.downMs || a.name.localeCompare(b.name, 'pt-BR'));

    // O relatório mostra apenas unidades com queda (inclui as em aberto agora).
    // As demais entram só como resumo no rodapé, para não poluir a lista.
    const allItems = items;
    const activeItems = allItems.filter(u => u.count > 0);

    const totals = allItems.reduce((acc, u) => {
      acc.incidents += u.count;
      acc.open += u.open;
      acc.downMs += u.downMs;
      acc.checks += u.checks;
      acc.onlineChecks += u.onlineChecks;
      if (u.count > 0) acc.unitsWithFalls++;
      return acc;
    }, { units: allItems.length, unitsWithFalls: 0, incidents: 0, open: 0, downMs: 0, checks: 0, onlineChecks: 0 });
    totals.uptimePct = totals.checks > 0 ? (totals.onlineChecks / totals.checks) * 100 : null;

    const quiet = allItems.filter(u => u.count === 0);
    const quietChecks = quiet.reduce((n, u) => n + u.checks, 0);
    const quietOnline = quiet.reduce((n, u) => n + u.onlineChecks, 0);
    totals.quietUnits = quiet.length;
    totals.quietUptimePct = quietChecks > 0 ? (quietOnline / quietChecks) * 100 : null;

    return {
      ok: true,
      generatedAt: nowIso(),
      generatedMs: now,
      days,
      custom,
      unitId: unitId || null,
      unitName: units.length === 1 && unitId ? units[0].name : null,
      category: category || null,
      categoryLabel: category ? categories.label(category) : null,
      since: since > 0 ? since : null,
      until,
      windowMs: since > 0 ? windowMs : null,
      totals,
      items: activeItems,
    };
  }

  return outageReport;
}

/* ---- reports/index ---- */
function createReports(options) {
  return {
    dailyReport: createDailyReport(options.db),
    outageReport: createOutageReport(options),
    incidentsReport: createIncidentsReport(options.db),
    historyReport: createHistoryReport(options.db),
  };
}


module.exports = {
  createAlerts,
  validWebhookUrl,
  digestText,
  createDomainService,
  localDomainInfo,
  headerDomainUser,
  runNet,
  createSampler,
  createDailyReport,
  createHistoryReport,
  createIncidentsReport,
  createOutageReport,
  createReports,
};
