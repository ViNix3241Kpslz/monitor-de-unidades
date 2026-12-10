'use strict';
/* =========================================================================
   Modelos do banco: configurações, auditoria, abas, verificações, unidades,
   usuários, instalação e a montagem do store.
   -------------------------------------------------------------------------
   Consolidado a partir de servidor/models/*.js. Os modelos continuam sendo
   fábricas que recebem o banco e as dependências prontas.
   ========================================================================= */

const crypto = require('crypto');
const {
  hashPassword, verifyPassword, hashPanelPassword, checkPanelPassword,
  foldText, cleanText, validateUnitIp, validTarget, PROBE_MODES,
  nowIso, fmtDur,
} = require('./lib');

/* ---- settings.js ---- */
const { targetJson, createUnitsModel } = require('./models-units');
const {
  PANEL_USERNAME_RE, panelSlug, cleanPanelDomain, normalizePanelDomain,
  createUsersModel,
} = require('./models-users');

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

/* ---- audit.js ---- */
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

/* ---- categories.js ---- */
function categorySlug(label) {
  const s = String(label || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return s || 'aba';
}

function createCategoriesModel(db, options = {}) {
  const defaults = options.defaults || [];
  const nowIso = options.nowIso || (() => new Date().toISOString());

  function list() {
    return db.prepare('SELECT key, label, icon, sort FROM categories ORDER BY sort, label COLLATE NOCASE').all();
  }

  function keys() {
    return list().map(c => c.key);
  }

  function valid(key) {
    return !!db.prepare('SELECT 1 FROM categories WHERE key = ?').get(String(key || ''));
  }

  function label(key) {
    const row = db.prepare('SELECT label FROM categories WHERE key = ?').get(String(key || ''));
    return row ? row.label : String(key || '');
  }

  function fallback() {
    const all = keys();
    return all.includes('sistemas') ? 'sistemas' : (all[0] || 'sistemas');
  }

  function seed() {
    const ts = nowIso();
    const exists = db.prepare('SELECT 1 FROM categories WHERE key = ?');
    const insert = db.prepare(`INSERT INTO categories (key, label, icon, sort, created_at, updated_at)
                               VALUES (?, ?, ?, ?, ?, ?)`);
    db.exec('BEGIN IMMEDIATE');
    try {
      defaults.forEach(c => {
        if (!exists.get(c.key)) insert.run(c.key, c.label, c.icon, c.sort, ts, ts);
      });
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      throw e;
    }
  }

  function create(data = {}) {
    const labelText = String(data.label ?? '').trim().slice(0, 40);
    if (!labelText) throw new Error('Informe o nome da nova aba.');
    const icon = String(data.icon ?? '').trim().slice(0, 12) || '📁';
    let key = String(data.key ?? '').trim().toLowerCase().slice(0, 32);
    if (key && !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key)) {
      throw new Error('Identificador inválido. Use letras, números, hífen ou sublinhado.');
    }
    if (!key) key = categorySlug(labelText);
    if (valid(key)) {
      let n = 2;
      while (valid(`${key}-${n}`)) n++;
      key = `${key}-${n}`;
    }
    if (list().length >= 40) throw new Error('Limite de 40 abas atingido.');
    const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM categories').get().m || 0) + 10;
    const ts = nowIso();
    db.prepare(`INSERT INTO categories (key, label, icon, sort, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)`).run(key, labelText, icon, sort, ts, ts);
    return { key, label: labelText, icon, sort };
  }

  function update(key, changes = {}) {
    const row = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
    if (!row) throw new Error('Aba não encontrada.');
    const nextLabel = changes.label != null ? String(changes.label).trim().slice(0, 40) : row.label;
    if (!nextLabel) throw new Error('O nome da aba não pode ficar vazio.');
    const nextIcon = changes.icon != null ? (String(changes.icon).trim().slice(0, 12) || '📁') : row.icon;
    const nextSort = Number.isFinite(Number(changes.sort)) ? Number(changes.sort) : row.sort;
    db.prepare('UPDATE categories SET label = ?, icon = ?, sort = ?, updated_at = ? WHERE key = ?')
      .run(nextLabel, nextIcon, nextSort, nowIso(), key);
    return { key, label: nextLabel, icon: nextIcon, sort: nextSort };
  }

  function remove(key) {
    const row = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
    if (!row) throw new Error('Aba não encontrada.');
    if (list().length <= 1) throw new Error('É preciso manter pelo menos uma aba.');
    const used = db.prepare('SELECT COUNT(*) AS c FROM units WHERE category = ?').get(key).c;
    if (used) {
      const err = new Error(`A aba "${row.label}" tem ${used} unidade(s). Mova ou exclua essas unidades antes de remover a aba.`);
      err.code = 'IN_USE';
      throw err;
    }
    db.prepare('DELETE FROM categories WHERE key = ?').run(key);
    return { key, label: row.label };
  }

  return {
    list,
    keys,
    valid,
    label,
    fallback,
    seed,
    create,
    update,
    remove,
    slug: categorySlug,
  };
}

/* ---- checks.js ---- */
function createChecksModel(db, options = {}) {
  const audit = options.audit;
  const alerts = options.alerts;
  const countTargets = options.countTargets || (() => 0);
  const runtime = new Map(); // ip_id -> { fails, firstFail, incidentId }

  function state(id) {
    if (!runtime.has(id)) runtime.set(id, { fails: 0, firstFail: 0, incidentId: null });
    return runtime.get(id);
  }

  /* Se quase todos os IPs caírem juntos, provavelmente é a rede local/VPN —
     não abre incidente. */
  function networkDownLikely() {
    const total = countTargets();
    if (total < 5) return false;
    const since = Date.now() - 10 * 60 * 1000;
    const rows = db.prepare(`
      SELECT c.online FROM checks c
      JOIN (SELECT ip_id, MAX(ts_ms) AS m FROM checks WHERE ts_ms >= ? GROUP BY ip_id) t
        ON t.ip_id = c.ip_id AND t.m = c.ts_ms
    `).all(since);
    if (rows.length < Math.max(3, Math.ceil(total * 0.5))) return false;
    const offline = rows.filter(r => !r.online).length;
    return offline / rows.length >= 0.8;
  }

  function record(item, online, ms, ts, loss = null, via = null) {
    const lossNum = loss != null && Number.isFinite(Number(loss)) ? Number(loss) : null;
    const msNum = online && ms != null && Number.isFinite(Number(ms)) ? Number(ms) : null;
    db.prepare('INSERT INTO checks (ip_id, ts_ms, online, ms, loss, via) VALUES (?, ?, ?, ?, ?, ?)')
      .run(item.id, ts, online ? 1 : 0, ms, lossNum, via || null);
    // Resumo por hora: consultas de 7/30 dias não precisam varrer milhões de linhas.
    const hour = Math.floor(ts / 3600000) * 3600000;
    db.prepare(`
      INSERT INTO checks_hourly (ip_id, hour_ms, total, online, ms_sum, ms_n, loss_sum, loss_n)
      VALUES (?, ?, 1, ?, ?, ?, ?, ?)
      ON CONFLICT(ip_id, hour_ms) DO UPDATE SET
        total    = total + 1,
        online   = online + excluded.online,
        ms_sum   = ms_sum + excluded.ms_sum,
        ms_n     = ms_n + excluded.ms_n,
        loss_sum = loss_sum + excluded.loss_sum,
        loss_n   = loss_n + excluded.loss_n
    `).run(
      item.id, hour, online ? 1 : 0,
      msNum == null ? 0 : msNum, msNum == null ? 0 : 1,
      lossNum == null ? 0 : lossNum, lossNum == null ? 0 : 1,
    );
    const st = state(item.id);

    if (online) {
      st.fails = 0;
      st.firstFail = 0;
      if (st.incidentId) {
        const inc = db.prepare('SELECT started_ms FROM incidents WHERE id = ?').get(st.incidentId);
        db.prepare('UPDATE incidents SET ended_ms = ?, last_ms = ? WHERE id = ?').run(ts, ts, st.incidentId);
        const dur = ts - (inc ? inc.started_ms : ts);
        if (alerts) alerts.sendAlert(`✅ ${item.name} (${item.ip}) voltou ao ar — ficou ${fmtDur(dur)} fora do ar.`);
        if (audit) audit.add('servidor', 'incidente_fechado', `${item.name} (${item.ip}) — ${fmtDur(dur)}`);
        st.incidentId = null;
      }
      return;
    }

    st.fails++;
    if (!st.firstFail) st.firstFail = ts;
    if (st.incidentId) {
      db.prepare('UPDATE incidents SET last_ms = ? WHERE id = ?').run(ts, st.incidentId);
      return;
    }
    // Só abre incidente após 2 falhas seguidas (evita falso positivo de 1 pacote)
    if (st.fails >= 2) {
      if (networkDownLikely()) {
        // Queda generalizada: provável perda de conectividade local, não 24 unidades caídas
        st.firstFail = ts;
        return;
      }
      const res = db.prepare('INSERT INTO incidents (ip_id, started_ms, last_ms) VALUES (?, ?, ?)')
        .run(item.id, st.firstFail, ts);
      st.incidentId = Number(res.lastInsertRowid);
      if (alerts) {
        alerts.sendAlert(`🚨 ${item.name} (${item.ip}) está OFFLINE desde ${new Date(st.firstFail).toLocaleString('pt-BR')}.`);
      }
      if (audit) audit.add('servidor', 'incidente_aberto', `${item.name} (${item.ip})`);
    }
  }

  /* Recupera incidentes que já estavam abertos antes de reiniciar o servidor. */
  function recoverOpenIncidents() {
    const rows = db.prepare('SELECT id, ip_id FROM incidents WHERE ended_ms IS NULL').all();
    rows.forEach(r => {
      runtime.set(r.ip_id, { fails: 2, firstFail: 0, incidentId: r.id });
    });
    return rows.length;
  }

  function removeRuntime(ipId) {
    runtime.delete(ipId);
  }

  function clearRuntime() {
    runtime.clear();
  }

  return {
    runtime,
    state,
    networkDownLikely,
    record,
    recoverOpenIncidents,
    removeRuntime,
    clearRuntime,
    nowIso,
  };
}

/* ---- install.js ---- */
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

/* ---- index.js ---- */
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

module.exports = {
  createSettingsModel,
  createAuditModel,
  createCategoriesModel,
  categorySlug,
  createChecksModel,
  targetJson,
  createUnitsModel,
  createUsersModel,
  panelSlug,
  cleanPanelDomain,
  normalizePanelDomain,
  PANEL_USERNAME_RE,
  initializeStore,
  DEFAULT_SETTINGS,
  createStore,
};
