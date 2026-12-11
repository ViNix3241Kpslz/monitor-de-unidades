/* =========================================================================
   Monitor de Unidades — Servidor local + Banco de Dados (SQLite)
   -------------------------------------------------------------------------
   - API JSON em /api
   - Painel administrativo em /admin.html
   - Banco de dados em servidor/banco.db
   - Uso: node.exe servidor.js   (ou servidor\iniciar.bat)

   Este arquivo é o ponto de composição: abre o banco, monta os modelos e
   serviços e sobe o servidor HTTP. A lógica fica em:
     db.js      esquema, migrações e manutenção do banco
     models.js  unidades, usuários, abas, configurações, auditoria e checks
     services.js relatórios, alertas, coletor e domínio
     http.js    sessões, segurança e servidor HTTP
     routes.js  rotas da API
   ========================================================================= */
'use strict';

const { execFile } = require('child_process');
const config = require('./lib');
const { configureJsonLogs } = config;
const { openDatabaseSafe, pruneChecks, removeOrphanHistory } = require('./db');
const { createStore, initializeStore, createChecksModel } = require('./models');
const { createReports, createAlerts, createSampler, createDomainService } = require('./services');
const { createSessionStore, createSecurity, createLimits, createHttpServer } = require('./http');
const { createMaintenance } = require('./maintenance');

/* Logs em JSON para Docker/coleta externa. Sem a variável, o formato
   legível continua igual. */
configureJsonLogs();

/* ------------------------------- Banco ---------------------------------- */
let db;
let dbInfo;
try {
  ({ db, info: dbInfo } = openDatabaseSafe(config.DB_PATH, {
    journalMode: config.JOURNAL_MODE,
  }));
} catch (_) {
  // openDatabaseSafe já explicou o motivo no console.
  process.exit(1);
}

const store = createStore(db, {
  defaultCategories: config.DEFAULT_CATEGORIES,
  logger: console,
});

/* Base inicial de Caieiras (somente em banco vazio). */
let base = [];
try { base = require('../public/app/base-caieiras.js'); } catch (_) { /* opcional */ }
initializeStore(store, { base, logger: console });

if (store.users.mustChangeAdminPassword()) {
  console.warn('[seguranca] Senha de fábrica do admin ativa. O primeiro login exigirá a troca antes de liberar o painel.');
}

/* Retenção do histórico: amostras cruas por 30 dias; resumo horário por
   400 dias, o que permite relatórios de quedas de até ~13 meses. */
pruneChecks(db, {
  rawDays: config.RAW_RETENTION_DAYS,
  hourlyDays: config.HOURLY_RETENTION_DAYS,
  logger: console,
});
setInterval(() => pruneChecks(db, {
  rawDays: config.RAW_RETENTION_DAYS,
  hourlyDays: config.HOURLY_RETENTION_DAYS,
  logger: console,
}), 6 * 60 * 60 * 1000).unref();

/* Limpeza de histórico órfão (IPs removidos ou reimportados com id novo). */
removeOrphanHistory(db);

/* --------------------------- Serviços e modelos ------------------------- */
const reports = createReports({ db, categories: store.categories });
const alerts = createAlerts({
  settings: store.settings,
  audit: store.audit,
  dailyReport: reports.dailyReport,
  allowPrivate: config.ALLOW_PRIVATE_WEBHOOKS,
  smtp: config.SMTP,
  logger: console,
});
const checks = createChecksModel(db, {
  audit: store.audit,
  alerts,
  countTargets: store.units.countTargets,
});
store.checks = checks;

/* Recupera incidentes que já estavam abertos antes de reiniciar o servidor. */
checks.recoverOpenIncidents();

const sampler = createSampler({
  db,
  settings: store.settings,
  units: store.units,
  checks,
  logger: console,
});

const domain = createDomainService({
  ldapUrl: config.LDAP_URL,
  ldapBase: config.LDAP_BASE,
  ldapBindDn: config.LDAP_BIND_DN,
  ldapBindPassword: config.LDAP_BIND_PASSWORD,
  ldapDomain: config.LDAP_DOMAIN,
});

const sessions = createSessionStore({
  db,
  users: store.users,
  sessionMs: config.SESSION_MS,
});
const security = createSecurity({ config, settings: store.settings, sessions });
const limits = createLimits();
const maintenance = createMaintenance({
  db,
  config,
  settings: store.settings,
  audit: store.audit,
  alerts,
  sampler,
  logger: console,
});

/* Backup diário consistente (VACUUM INTO), retenção de cópias e de
   auditoria, e alerta de coleta parada. */
const maintFirst = setTimeout(() => maintenance.tick(), 60 * 1000);
if (maintFirst.unref) maintFirst.unref();
setInterval(() => maintenance.tick(), 15 * 60 * 1000).unref();

/* Envia o resumo diário no horário configurado (padrão 17:00). */
setInterval(() => alerts.maybeSendDigest(), 30 * 1000).unref();

/* Evita que os mapas de limite/sessão cresçam para sempre. */
const rateSweep = setInterval(() => {
  limits.sweep();
  sessions.sweep();
}, 10 * 60 * 1000);
if (rateSweep.unref) rateSweep.unref();

/* ------------------------------- Servidor ------------------------------- */
const ctx = {
  config,
  store,
  checks,
  dbInfo,
  services: { reports, alerts, sampler, domain, maintenance },
  sessions,
  security,
  limits,
};

const server = createHttpServer(ctx);

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[ERRO] A porta ${config.PORT} já está em uso.`);
    console.error('Feche o outro servidor (ou use MONITOR_PORT=8899 para trocar a porta).\n');
  } else {
    console.error('\n[ERRO] Não foi possível iniciar o servidor:', e.message, '\n');
  }
  process.exit(1);
});

server.listen(config.PORT, config.HOST, () => {
  console.log('='.repeat(58));
  console.log(' Monitor de Unidades — servidor + banco de dados');
  console.log(`  Painel:    http://${config.HOST}:${config.PORT}/`);
  console.log(`  Admin:     http://${config.HOST}:${config.PORT}/admin.html`);
  console.log(`  Banco:     ${config.DB_PATH}`);
  console.log(`  Unidades:  ${store.units.countUnits()} no banco · ${store.units.countTargets()} IP(s) monitorado(s) (${dbInfo.mode})`);
  console.log('  Ping:      nativo (TCP + ICMP + SMTP), até 20 alvos em paralelo');
  if (dbInfo.error) console.log(`  Aviso:     ${dbInfo.error}`);
  if (store.users.mustChangeAdminPassword()) {
    console.log('  [SEGURANÇA] A senha do admin é padrão ou temporária. Troque em Admin → Configurações.');
  }
  console.log(`  Segurança: ${config.TRUST_LOCAL ? 'gravação liberada só nesta máquina' : 'gravação exige login do admin'}`);
  console.log(`  Coletor:   ${config.SAMPLER ? 'neste processo' : 'desligado aqui (use npm run coletor)'}`);
  console.log('='.repeat(58));
  if (config.SAMPLER) sampler.schedule();

  // Iniciado pelo atalho: abre o painel só depois que o banco e o servidor
  // estão prontos (abrir antes disso mostrava "Banco desconectado").
  if (process.env.MONITOR_OPEN === '1') {
    try {
      execFile('cmd', ['/c', 'start', '', `http://${config.HOST}:${config.PORT}/`], { windowsHide: true }, () => {});
    } catch (_) { /* sem navegador, o usuário abre manualmente */ }
  }
});

function shutdown(code = 0) {
  sampler.stop();
  try { db.close(); } catch (_) { /* já fechado */ }
  process.exit(code);
}
process.on('SIGINT', () => server.close(() => shutdown(0)));
process.on('SIGTERM', () => server.close(() => shutdown(0)));
process.on('SIGBREAK', () => server.close(() => shutdown(0)));
