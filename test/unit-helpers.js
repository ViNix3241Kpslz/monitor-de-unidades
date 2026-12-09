'use strict';
/* Apoio aos testes unitários: banco em memória + modelos/serviços reais. */

const config = require('../servidor/config');
const { openDatabase } = require('../servidor/db');
const { createStore } = require('../servidor/models');
const { initializeStore } = require('../servidor/models/install');
const { createReports } = require('../servidor/services/reports');
const { createAlerts } = require('../servidor/services/alerts');
const { createChecksModel } = require('../servidor/models/checks');

const silentLogger = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

function createMemoryApp(options = {}) {
  const db = openDatabase(':memory:', {
    journalMode: 'DELETE',
    logger: silentLogger,
  });
  const store = createStore(db, {
    defaultCategories: config.DEFAULT_CATEGORIES,
    logger: silentLogger,
  });
  initializeStore(store, { base: options.base || [], logger: silentLogger });

  const reports = createReports({ db, categories: store.categories });
  const alerts = createAlerts({
    settings: store.settings,
    audit: store.audit,
    dailyReport: reports.dailyReport,
    allowPrivate: true,
    logger: silentLogger,
  });
  const checks = createChecksModel(db, {
    audit: store.audit,
    alerts,
    countTargets: store.units.countTargets,
  });
  store.checks = checks;

  return {
    db,
    store,
    reports,
    alerts,
    checks,
    close() { try { db.close(); } catch (_) { /* já fechado */ } },
  };
}

function createUnit(app, name = 'Unidade Teste', ips = []) {
  const { unit, error } = app.store.units.validate({
    name, category: 'sistemas', note: '', phone: '', address: '',
  });
  if (error) throw new Error(error);
  const result = app.store.units.upsert(unit, null, ips);
  return { ...result, unit, item: app.store.units.get(result.id) };
}

module.exports = { createMemoryApp, createUnit, silentLogger };
