'use strict';
/* Alertas e resumo diário via webhook (Slack/Discord/Teams e similares). */

const { nowIso, fmtDur, dateKeyLocal } = require('../lib/time');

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

module.exports = { createAlerts, validWebhookUrl, digestText };
