'use strict';
/* Configurações chave/valor persistidas na tabela `settings`. */

function createSettingsModel(db) {
  return {
    get(key, fallback = '') {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? row.value : fallback;
    },
    set(key, value) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value));
    },
    all() {
      return db.prepare('SELECT key, value FROM settings').all();
    },
  };
}

module.exports = { createSettingsModel };
