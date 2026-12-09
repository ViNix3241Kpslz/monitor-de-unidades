'use strict';
/* Logs em JSON para Docker/coleta externa. Sem a variável, o formato
   legível continua igual. */

function configureJsonLogs(enabled = process.env.MONITOR_LOG_JSON === '1') {
  if (!enabled) return false;
  const original = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    original[level] = console[level].bind(console);
    console[level] = (...args) => {
      const msg = args.map(a => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }).join(' ');
      original[level](JSON.stringify({ ts: new Date().toISOString(), level, msg }));
    };
  }
  return true;
}

module.exports = { configureJsonLogs };
