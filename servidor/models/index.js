'use strict';
/* Montagem dos modelos. Cada modelo recebe suas dependências prontas,
   o que permite testá-los com um banco em memória. */

const { createSettingsModel } = require('./settings');
const { createAuditModel } = require('./audit');
const { createCategoriesModel } = require('./categories');
const { createUsersModel } = require('./users');
const { createUnitsModel } = require('./units');

/* Modelos sem dependência de serviços. O coletor (checks) é montado no
   bootstrap depois dos alertas, pois precisa deles para notificar quedas. */
function createStore(db, options = {}) {
  const settings = createSettingsModel(db);
  const audit = createAuditModel(db);
  const categories = createCategoriesModel(db, { defaults: options.defaultCategories || [] });
  const users = createUsersModel(db, { settings });
  const units = createUnitsModel(db, { categories, settings, logger: options.logger });
  return { db, settings, audit, categories, users, units };
}

module.exports = { createStore };
