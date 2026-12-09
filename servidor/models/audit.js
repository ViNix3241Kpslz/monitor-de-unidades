'use strict';
/* Trilha de auditoria. Falhas aqui nunca derrubam a requisição. */

function createAuditModel(db, options = {}) {
  const nowIso = options.nowIso || (() => new Date().toISOString());
  return {
    add(actor, action, detail = '') {
      try {
        db.prepare('INSERT INTO audit (ts, actor, action, detail) VALUES (?, ?, ?, ?)')
          .run(nowIso(), actor, action, detail);
      } catch (_) { /* auditoria nunca derruba a requisição */ }
    },
    list(limit = 100) {
      return db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit);
    },
    last() {
      return db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 1').get() || null;
    },
  };
}

module.exports = { createAuditModel };
