/* =========================================================================
   Monitor de Unidades — coletor em processo separado (opcional)
   -------------------------------------------------------------------------
   Por padrão o coletor roda dentro do servidor HTTP. Este arquivo permite
   isolá-lo, útil quando a varredura pesada não deve competir com a API:

     # terminal 1
     MONITOR_SAMPLER=0 npm start
     # terminal 2
     npm run coletor

   Os dois processos compartilham o mesmo SQLite (WAL recomendado). O
   servidor continua lendo a última coleta do banco para métricas e alerta
   de coleta parada.
   ========================================================================= */
'use strict';

const config = require('./lib');
const { configureJsonLogs } = config;
const { openDatabaseSafe } = require('./db');
const { createStore, createChecksModel } = require('./models');
const { createReports, createAlerts, createSampler } = require('./services');

configureJsonLogs();

let db;
try {
  ({ db } = openDatabaseSafe(config.DB_PATH, { journalMode: config.JOURNAL_MODE }));
} catch (_) {
  // openDatabaseSafe já explicou o motivo no console.
  process.exit(1);
}

const store = createStore(db, {
  defaultCategories: config.DEFAULT_CATEGORIES,
  logger: console,
});

const reports = createReports({ db, categories: store.categories });
const alerts = createAlerts({
  settings: store.settings,
  audit: store.audit,
  dailyReport: reports.dailyReport,
  allowPrivate: config.ALLOW_PRIVATE_WEBHOOKS,
  logger: console,
});
const checks = createChecksModel(db, {
  audit: store.audit,
  alerts,
  countTargets: store.units.countTargets,
});
store.checks = checks;
checks.recoverOpenIncidents();

const sampler = createSampler({
  db,
  settings: store.settings,
  units: store.units,
  checks,
  logger: console,
  keepAlive: true,
});

console.log('='.repeat(58));
console.log(' Monitor de Unidades — coletor em processo separado');
console.log(`  Banco:     ${config.DB_PATH} (${config.JOURNAL_MODE})`);
console.log(`  Unidades:  ${store.units.countUnits()} no banco · ${store.units.countTargets()} IP(s)`);
console.log(`  Intervalo: ${sampler.seconds()}s (ajustável no painel)`);
console.log('='.repeat(58));

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  sampler.stop();
  try { db.close(); } catch (_) { /* já fechado */ }
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGBREAK', () => shutdown(0));

sampler.sampleAll()
  .catch(e => console.warn('[coletor]', e.message))
  .finally(() => sampler.schedule());
