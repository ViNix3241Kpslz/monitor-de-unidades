'use strict';
/* Inicialização do banco: senha/configurações iniciais, abas padrão e a
   base de unidades de Caieiras (somente em banco vazio). */

const { hashPassword } = require('../lib/password');

const DEFAULT_SETTINGS = {
  sampler_enabled: '1',
  sampler_interval: '120',
  alerts_enabled: '0',
  webhook_url: '',
  digest_enabled: '1',
  digest_time: '17:00',
};

function initializeStore(store, options = {}) {
  const { settings, audit, categories, units } = store;
  const base = options.base || [];
  const logger = options.logger || console;

  /* Primeiro uso: senha padrão + configurações iniciais */
  const freshInstall = !settings.get('admin_hash');
  if (freshInstall) {
    settings.set('admin_hash', hashPassword('admin123'));
    settings.set('app_name', 'Monitor de Unidades');
    settings.set('default_port', '80');
    settings.set('allow_write', '1');
    audit.add('sistema', 'instalacao', 'Banco criado com senha padrão');
  }

  /* Novas chaves padrão (bancos criados antes destas funções) */
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (!settings.get(k)) settings.set(k, v);
  }

  /* Só semeia as abas uma vez: abas padrão apagadas pelo administrador
     não voltam. */
  if (settings.get('categories_seeded') !== '1') {
    categories.seed();
    settings.set('categories_seeded', '1');
  }

  const seededUnits = units.seedBase(base);
  if (seededUnits) {
    logger.log(`[banco] Base inicial carregada: ${seededUnits} unidades de Caieiras.`);
    audit.add('sistema', 'base_inicial', `${seededUnits} unidades carregadas sem IP`);
  }

  return { freshInstall, seededUnits };
}

module.exports = { initializeStore, DEFAULT_SETTINGS };
