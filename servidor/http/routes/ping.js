'use strict';
/* Ping nativo do servidor: TCP + ICMP + SMTP, em paralelo e com limite.
   Usado pelo painel, pelo modo TV e pelo add-in do Excel. */

const { json, readJson } = require('../util');
const { cleanText, validTarget } = require('../../lib/validation');
const { mapLimit, probeHost } = require('../../lib/probe');

function register(router, ctx) {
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

module.exports = { register };
