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

/* ---- units.js ---- */
function targetJson(r) {
  return {
    id: r.id, ip: r.ip, port: r.port, label: r.label || '',
    probe: r.probe || '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function createUnitsModel(db, options = {}) {
  const categories = options.categories;
  const settings = options.settings;
  const logger = options.logger || console;

  function defaultPort() {
    return Number(settings ? settings.get('default_port', '80') : 80) || 80;
  }

  function validate(raw) {
    if (!raw || typeof raw !== 'object') return { error: 'Item inválido' };
    const name = cleanText(raw.name, 120);
    const category = categories.valid(raw.category) ? raw.category : categories.fallback();
    const note = cleanText(raw.note, 200);
    const phone = cleanText(raw.phone, 40);
    const address = cleanText(raw.address, 200);
    if (!name) return { error: 'Informe o nome da unidade.' };
    return { unit: { name, category, note, phone, address } };
  }

  function shape(u, ips) {
    return {
      id: u.id, name: u.name, category: u.category, note: u.note,
      phone: u.phone, address: u.address,
      createdAt: u.created_at, updatedAt: u.updated_at,
      ips,
      ip: ips[0] ? ips[0].ip : '',
      port: ips[0] ? ips[0].port : 80,
    };
  }

  function get(id) {
    const u = db.prepare('SELECT * FROM units WHERE id = ?').get(id);
    if (!u) return null;
    const ips = db.prepare('SELECT * FROM unit_ips WHERE unit_id = ? ORDER BY ip').all(id).map(targetJson);
    return shape(u, ips);
  }

  function list() {
    const units = db.prepare('SELECT * FROM units ORDER BY category, name COLLATE NOCASE').all();
    const rows = db.prepare('SELECT * FROM unit_ips ORDER BY ip').all();
    const byUnit = new Map();
    rows.forEach(r => {
      if (!byUnit.has(r.unit_id)) byUnit.set(r.unit_id, []);
      byUnit.get(r.unit_id).push(targetJson(r));
    });
    return units.map(u => shape(u, byUnit.get(u.id) || []));
  }

  function listTargets() {
    return db.prepare(`
      SELECT t.id, t.ip, t.port, t.label, t.unit_id, u.name, u.category
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      ORDER BY u.category, u.name COLLATE NOCASE, t.ip
    `).all().map(r => ({
      id: r.id, unitId: r.unit_id, name: r.name, ip: r.ip, port: r.port,
      label: r.label || '', category: r.category,
    }));
  }

  /* Alvos usados pelo coletor: apenas o necessário para a sondagem. */
  function listProbeTargets() {
    return db.prepare(`
      SELECT t.id, t.ip, t.port, t.probe, u.name
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
    `).all();
  }

  function countUnits() {
    return db.prepare('SELECT COUNT(*) AS c FROM units').get().c;
  }

  function countTargets() {
    return db.prepare('SELECT COUNT(*) AS c FROM unit_ips').get().c;
  }

  function ownerOf(ip) {
    return db.prepare(`
      SELECT t.id, t.unit_id, u.name
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      WHERE t.ip = ?
    `).get(ip);
  }

  function findTarget(unitId, targetId) {
    return db.prepare('SELECT * FROM unit_ips WHERE id = ? AND unit_id = ?').get(targetId, unitId) || null;
  }

  /* Cria/atualiza a unidade. Quando `ips` é um array, sincroniza os IPs:
     atualiza os existentes, cria os novos e apaga os que saíram.
     Devolve os IDs removidos para a rota limpar o estado do coletor. */
  function upsert(unit, id, ips) {
    const ts = nowIso();
    let existing = id ? db.prepare('SELECT * FROM units WHERE id = ?').get(id) : null;
    if (!existing) {
      existing = db.prepare('SELECT * FROM units WHERE category = ? AND name = ? COLLATE NOCASE')
        .get(unit.category, unit.name);
    }

    /* Valida todos os IPs antes de gravar qualquer coisa: assim uma entrada
       inválida não deixa a unidade criada pela metade, mesmo fora de uma
       transação explícita (chamadas diretas do modelo). */
    let incoming = null;
    if (Array.isArray(ips)) {
      incoming = [];
      const seen = new Set();
      for (const raw of ips) {
        const { target, error } = validateUnitIp(raw);
        if (error) throw new Error(error);
        if (seen.has(target.ip)) throw new Error(`O IP ${target.ip} foi informado mais de uma vez nesta unidade.`);
        seen.add(target.ip);
        const owner = ownerOf(target.ip);
        if (owner && owner.unit_id !== (existing ? existing.id : '')) {
          throw new Error(`O IP ${target.ip} já está cadastrado na unidade "${owner.name}".`);
        }
        incoming.push(target);
      }
    }

    let unitId;
    if (existing) {
      db.prepare(`UPDATE units SET name = ?, category = ?, note = ?, phone = ?, address = ?, updated_at = ? WHERE id = ?`)
        .run(unit.name, unit.category, unit.note, unit.phone, unit.address, ts, existing.id);
      unitId = existing.id;
    } else {
      unitId = id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : ('unit_' + crypto.randomBytes(8).toString('hex'));
      db.prepare(`INSERT INTO units (id, name, category, note, phone, address, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(unitId, unit.name, unit.category, unit.note, unit.phone, unit.address, ts, ts);
    }

    const removedIpIds = [];
    if (incoming) {
      const current = db.prepare('SELECT * FROM unit_ips WHERE unit_id = ?').all(unitId);
      const keep = new Set();
      for (const target of incoming) {
        let row = target.id ? current.find(c => c.id === target.id) : null;
        if (!row) row = current.find(c => c.ip === target.ip);
        if (row) {
          db.prepare('UPDATE unit_ips SET ip = ?, port = ?, label = ?, probe = ?, updated_at = ? WHERE id = ?')
            .run(target.ip, target.port, target.label, target.probe, ts, row.id);
          keep.add(row.id);
        } else {
          const wanted = target.id && !db.prepare('SELECT 1 FROM unit_ips WHERE id = ?').get(target.id) ? target.id : '';
          const newId = wanted || ('tip_' + crypto.randomBytes(8).toString('hex'));
          db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(newId, unitId, target.ip, target.port, target.label, target.probe, ts, ts);
          keep.add(newId);
        }
      }

      for (const row of current) {
        if (keep.has(row.id)) continue;
        db.prepare('DELETE FROM unit_ips WHERE id = ?').run(row.id);
        db.prepare('DELETE FROM checks WHERE ip_id = ?').run(row.id);
        db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(row.id);
        removedIpIds.push(row.id);
      }
    }

    return { id: unitId, created: !existing, removedIpIds };
  }

  function remove(id) {
    const row = db.prepare('SELECT * FROM units WHERE id = ?').get(id);
    if (!row) return null;
    const targets = db.prepare('SELECT id FROM unit_ips WHERE unit_id = ?').all(row.id);
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM units WHERE id = ?').run(row.id);
      for (const t of targets) {
        db.prepare('DELETE FROM checks WHERE ip_id = ?').run(t.id);
        db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(t.id);
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      throw e;
    }
    return { name: row.name, removedIpIds: targets.map(t => t.id) };
  }

  function insertTarget(unitId, target) {
    const ts = nowIso();
    const id = 'tip_' + crypto.randomBytes(8).toString('hex');
    db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, unitId, target.ip, target.port, target.label, target.probe, ts, ts);
    return id;
  }

  function updateTarget(targetId, target) {
    db.prepare('UPDATE unit_ips SET ip = ?, port = ?, label = ?, probe = ?, updated_at = ? WHERE id = ?')
      .run(target.ip, target.port, target.label, target.probe, nowIso(), targetId);
  }

  function deleteTarget(targetId) {
    const row = db.prepare('SELECT * FROM unit_ips WHERE id = ?').get(targetId);
    if (!row) return null;
    db.prepare('DELETE FROM unit_ips WHERE id = ?').run(targetId);
    db.prepare('DELETE FROM checks WHERE ip_id = ?').run(targetId);
    db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(targetId);
    return row;
  }

  /* Importação em lote (planilha/CSV). Não abre transação: a rota controla. */
  function importMany(payload = {}) {
    const items = Array.isArray(payload.items) ? payload.items : [];
    const mode = ['merge', 'replace', 'replace-ips'].includes(payload.mode) ? payload.mode : 'merge';
    let unitsAdded = 0, unitsUpdated = 0, ipsAdded = 0, ipsUpdated = 0, skipped = 0;
    const groups = new Map();

    for (const raw of items) {
      if (!raw || typeof raw !== 'object') { skipped++; continue; }
      const ip = cleanText(raw.ip, 120);
      const name = cleanText(raw.name, 120) || ip;
      if (!name) { skipped++; continue; }
      const category = categories.valid(raw.category) ? raw.category : categories.fallback();
      const key = category + '|' + foldText(name);
      let group = groups.get(key);
      if (!group) {
        group = {
          unit: {
            name, category,
            note: cleanText(raw.note, 200),
            phone: cleanText(raw.phone, 40),
            address: cleanText(raw.address, 200),
          },
          ips: [],
        };
        groups.set(key, group);
      } else {
        if (!group.unit.note) group.unit.note = cleanText(raw.note, 200);
        if (!group.unit.phone) group.unit.phone = cleanText(raw.phone, 40);
        if (!group.unit.address) group.unit.address = cleanText(raw.address, 200);
      }
      if (ip) {
        const port = Number(raw.port) || defaultPort();
        if (!validTarget(ip)) { skipped++; continue; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { skipped++; continue; }
        const rawProbe = cleanText(raw.probe, 12).toLowerCase();
        group.ips.push({
          ip, port, label: cleanText(raw.label, 60),
          probe: PROBE_MODES.includes(rawProbe) ? rawProbe : '',
        });
      }
    }

    const removedIpIds = [];
    if (mode === 'replace') {
      db.exec('DELETE FROM checks');
      db.exec('DELETE FROM incidents');
      db.exec('DELETE FROM unit_ips');
      db.exec('DELETE FROM units');
    } else if (mode === 'replace-ips') {
      const cats = Array.isArray(payload.categories)
        ? payload.categories.filter(c => categories.valid(c))
        : [...new Set([...groups.values()].map(g => g.unit.category))];
      for (const cat of cats) {
        const targets = db.prepare(`
          SELECT t.id FROM unit_ips t JOIN units u ON u.id = t.unit_id WHERE u.category = ?
        `).all(cat);
        for (const t of targets) {
          db.prepare('DELETE FROM checks WHERE ip_id = ?').run(t.id);
          db.prepare('DELETE FROM incidents WHERE ip_id = ?').run(t.id);
          removedIpIds.push(t.id);
        }
        db.prepare('DELETE FROM unit_ips WHERE unit_id IN (SELECT id FROM units WHERE category = ?)').run(cat);
      }
    }

    for (const group of groups.values()) {
      const r = upsert(group.unit, null, undefined);
      r.created ? unitsAdded++ : unitsUpdated++;
      for (const ip of group.ips) {
        const owner = ownerOf(ip.ip);
        if (owner && owner.unit_id !== r.id) { skipped++; continue; }
        if (owner) {
          db.prepare('UPDATE unit_ips SET port = ?, label = ?, probe = ?, updated_at = ? WHERE id = ?')
            .run(ip.port, ip.label, ip.probe, nowIso(), owner.id);
          ipsUpdated++;
        } else {
          db.prepare(`INSERT INTO unit_ips (id, unit_id, ip, port, label, probe, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run('tip_' + crypto.randomBytes(8).toString('hex'), r.id, ip.ip, ip.port, ip.label, ip.probe, nowIso(), nowIso());
          ipsAdded++;
        }
      }
    }

    return {
      mode,
      unitsAdded, unitsUpdated, ipsAdded, ipsUpdated, skipped,
      added: unitsAdded, updated: unitsUpdated,
      removedIpIds,
      clearedAll: mode === 'replace',
    };
  }

  function wipe(payload = {}) {
    const removedTargets = countTargets();
    const removedUnits = countUnits();
    db.exec('DELETE FROM checks');
    db.exec('DELETE FROM incidents');
    db.exec('DELETE FROM unit_ips');
    if (payload.units === true) db.exec('DELETE FROM units');
    return {
      removedTargets,
      removedUnits: payload.units === true ? removedUnits : 0,
    };
  }

  /* Base inicial: um banco vazio (primeira execução em outro computador)
     recebe as unidades de Caieiras automaticamente. Usa uma marca em
     settings para não repovoar caso o administrador apague tudo de propósito. */
  function seedBase(base) {
    try {
      if (settings.get('base_seeded') === '1') return 0;
      if (countUnits() > 0) { settings.set('base_seeded', '1'); return 0; }
      if (!Array.isArray(base) || !base.length) return 0;
      const now = nowIso();
      const insert = db.prepare(`
        INSERT INTO units (id, name, category, note, phone, address, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const exists = db.prepare('SELECT 1 FROM units WHERE category = ? AND name = ? COLLATE NOCASE');
      let added = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        base.forEach((entry, index) => {
          const name = String(entry.name || '').trim();
          if (!name) return;
          const category = categories.valid(entry.category) ? entry.category : categories.fallback();
          if (exists.get(category, name)) return;
          insert.run(
            `unit_caieiras_${String(index + 1).padStart(3, '0')}`,
            name,
            category,
            String(entry.note || '').trim(),
            String(entry.phone || '').trim(),
            String(entry.address || '').trim(),
            now,
            now,
          );
          added++;
        });
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
        throw e;
      }
      settings.set('base_seeded', '1');
      return added;
    } catch (e) {
      logger.warn('[banco] Falha ao carregar a base inicial:', e.message);
      return 0;
    }
  }

  return {
    validate,
    get,
    list,
    listTargets,
    listProbeTargets,
    countUnits,
    countTargets,
    ownerOf,
    findTarget,
    upsert,
    remove,
    insertTarget,
    updateTarget,
    deleteTarget,
    importMany,
    wipe,
    seedBase,
    targetJson,
  };
}

/* ---- users.js ---- */
const PANEL_USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function panelSlug(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/[._-]{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 32);
}

function cleanPanelDomain(value) {
  let s = String(value ?? '').trim().replace(/\s+/g, '');
  if (!s) return '';
  if (!/^[A-Za-z0-9._-]{1,80}(?:\\[A-Za-z0-9._$-]{1,40}|@[A-Za-z0-9.-]{2,80})?$/.test(s)) {
    throw new Error('Conta do domínio inválida. Use o formato DOMÍNIO\\usuario ou usuario@dominio.');
  }
  return s;
}

function normalizePanelDomain(value) {
  let s = String(value ?? '').trim().toLowerCase();
  if (!s) return '';
  const slash = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (slash >= 0) s = s.slice(slash + 1);
  const at = s.indexOf('@');
  if (at > 0) s = s.slice(0, at);
  return s.replace(/[^a-z0-9._-]/g, '');
}

function createUsersModel(db, options = {}) {
  const settings = options.settings;
  const nowIso = options.nowIso || (() => new Date().toISOString());
  const weakPasswordCache = { hash: '', weak: false };

  function findByUsername(username) {
    return db.prepare('SELECT * FROM panel_users WHERE username = ?').get(String(username || '')) || null;
  }

  function findByLogin(login) {
    const key = String(login ?? '').trim().toLowerCase();
    if (!key) return null;
    let row = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(key);
    if (row) return row;
    const dom = normalizePanelDomain(login);
    if (!dom) return null;
    row = db.prepare("SELECT * FROM panel_users WHERE domain <> ''").all()
      .find(r => normalizePanelDomain(r.domain) === dom);
    return row || null;
  }

  function countAdmins(excludeUsername = '') {
    return db.prepare("SELECT COUNT(*) AS c FROM panel_users WHERE role = 'admin' AND disabled = 0 AND username <> ?")
      .get(excludeUsername).c;
  }

  function count() {
    return db.prepare('SELECT COUNT(*) AS c FROM panel_users').get().c;
  }

  function sanitize(row, self = '') {
    if (!row) return null;
    return {
      username: row.username,
      name: row.name,
      role: row.role,
      icon: row.icon || (row.role === 'admin' ? '🛡️' : '👁️'),
      domain: row.domain || '',
      domainName: row.domain_name || '',
      disabled: !!row.disabled,
      builtin: !!row.builtin,
      createdAt: row.created_at || '',
      updatedAt: row.updated_at || '',
      lastLoginAt: row.last_login_at || '',
      isSelf: row.username === self,
    };
  }

  function list(self = '') {
    const order = { admin: 0, viewer: 1 };
    return db.prepare('SELECT * FROM panel_users').all()
      .sort((a, b) => (Number(b.builtin) - Number(a.builtin))
        || ((order[a.role] ?? 9) - (order[b.role] ?? 9))
        || String(a.name).localeCompare(String(b.name), 'pt-BR'))
      .map(row => sanitize(row, self));
  }

  /* Senha padrão ou redefinida pelo script: precisa ser trocada no primeiro
     acesso. O resultado do scrypt fica em cache por hash para não pesar em
     cada requisição. */
  function mustChangeAdminPassword() {
    if (!settings) return false;
    if (settings.get('password_is_temp', '0') === '1') return true;
    const hash = settings.get('admin_hash');
    if (weakPasswordCache.hash !== hash) {
      weakPasswordCache.hash = hash;
      weakPasswordCache.weak = verifyPassword('admin123', hash);
    }
    return weakPasswordCache.weak;
  }

  function assertDomainFree(domain, exceptUsername = '') {
    if (!domain) return;
    const norm = normalizePanelDomain(domain);
    const clash = db.prepare("SELECT username, domain FROM panel_users WHERE domain <> ''").all()
      .find(r => r.username !== exceptUsername && normalizePanelDomain(r.domain) === norm);
    if (clash) throw new Error('Esta conta do domínio já está vinculada a outro usuário do painel.');
  }

  function create(data = {}) {
    const name = cleanText(data.name, 60).replace(/\s+/g, ' ');
    if (name.length < 2) throw new Error('Informe o nome completo (mínimo 2 letras).');
    const username = panelSlug(data.username || name);
    if (!PANEL_USERNAME_RE.test(username)) {
      throw new Error('Usuário de acesso inválido. Use de 3 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.');
    }
    const role = data.role === 'admin' ? 'admin' : 'viewer';
    const password = String(data.password ?? '');
    if (password.length < 4) throw new Error('A senha precisa ter pelo menos 4 caracteres.');
    if (password.length > 128) throw new Error('A senha pode ter no máximo 128 caracteres.');
    if (findByUsername(username)) throw new Error(`O usuário "${username}" já existe.`);
    const domain = cleanPanelDomain(data.domain);
    assertDomainFree(domain);
    const now = nowIso();
    db.prepare(`
      INSERT INTO panel_users
        (username, name, role, icon, domain, domain_name, password_hash,
         disabled, builtin, created_at, updated_at, last_login_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, '')
    `).run(
      username, name, role,
      role === 'admin' ? '🛡️' : '👁️',
      domain, cleanText(data.domainName, 80),
      hashPanelPassword(password), now, now,
    );
    return sanitize(findByUsername(username));
  }

  function update(key, data = {}, actor = '') {
    const target = findByUsername(key);
    if (!target) throw new Error('Usuário não encontrado.');
    const changes = {};
    if (data.name !== undefined) {
      const name = cleanText(data.name, 60).replace(/\s+/g, ' ');
      if (name.length < 2) throw new Error('Informe o nome completo (mínimo 2 letras).');
      changes.name = name;
    }
    if (data.role !== undefined) {
      const role = data.role === 'admin' ? 'admin' : 'viewer';
      if (role !== target.role) {
        if (key === actor) throw new Error('Você não pode alterar o seu próprio perfil.');
        if (target.role === 'admin' && countAdmins(key) === 0) {
          throw new Error('É preciso manter pelo menos um administrador ativo.');
        }
        changes.role = role;
        changes.icon = role === 'admin' ? '🛡️' : '👁️';
      }
    }
    if (data.disabled !== undefined) {
      const disabled = data.disabled ? 1 : 0;
      if (disabled && key === actor) throw new Error('Você não pode bloquear o seu próprio acesso.');
      if (disabled && target.role === 'admin' && countAdmins(key) === 0) {
        throw new Error('É preciso manter pelo menos um administrador ativo.');
      }
      changes.disabled = disabled;
    }
    if (data.domain !== undefined) {
      const domain = cleanPanelDomain(data.domain);
      assertDomainFree(domain, key);
      changes.domain = domain;
    }
    if (data.domainName !== undefined) changes.domain_name = cleanText(data.domainName, 80);
    if (data.password !== undefined) {
      const password = String(data.password ?? '');
      if (password.length < 4) throw new Error('A senha precisa ter pelo menos 4 caracteres.');
      if (password.length > 128) throw new Error('A senha pode ter no máximo 128 caracteres.');
      changes.password_hash = hashPanelPassword(password);
    }
    const fields = Object.keys(changes);
    if (fields.length) {
      fields.push('updated_at');
      changes.updated_at = nowIso();
      const sets = fields.map(f => `${f} = ?`).join(', ');
      db.prepare(`UPDATE panel_users SET ${sets} WHERE username = ?`)
        .run(...fields.map(f => changes[f]), key);
    }
    return sanitize(findByUsername(key), actor);
  }

  function remove(key, actor = '') {
    const target = findByUsername(key);
    if (!target) throw new Error('Usuário não encontrado.');
    if (target.builtin) throw new Error('Os usuários padrão não podem ser excluídos. Edite ou bloqueie o acesso.');
    if (key === actor) throw new Error('Você não pode excluir o usuário que está conectado.');
    if (target.role === 'admin' && countAdmins(key) === 0) {
      throw new Error('É preciso manter pelo menos um administrador ativo.');
    }
    db.prepare('DELETE FROM panel_users WHERE username = ?').run(key);
    return { username: key };
  }

  /* Valida a senha e devolve o usuário atualizado. A rota cria a sessão. */
  function authenticate(login, password) {
    const row = findByLogin(login);
    const check = row ? checkPanelPassword(password, row.password_hash) : { ok: false, legacy: false };
    if (!row || row.disabled || !check.ok) return { ok: false, row };
    /* Reforça a senha antiga (sha256) para scrypt sem pedir nada ao usuário. */
    if (check.legacy) {
      db.prepare('UPDATE panel_users SET password_hash = ?, updated_at = ? WHERE username = ?')
        .run(hashPanelPassword(password), nowIso(), row.username);
    }
    db.prepare('UPDATE panel_users SET last_login_at = ? WHERE username = ?').run(nowIso(), row.username);
    return { ok: true, row: findByUsername(row.username) };
  }

  function exportRows() {
    return db.prepare('SELECT * FROM panel_users WHERE builtin = 0').all().map(row => {
      const parts = String(row.password_hash || '').split('$');
      return {
        username: row.username, name: row.name, role: row.role,
        domain: row.domain || '', domainName: row.domain_name || '',
        salt: parts[1] || '', hash: parts[2] || '',
        passwordHash: row.password_hash,
        disabled: !!row.disabled,
        createdAt: row.created_at || '', updatedAt: row.updated_at || '',
      };
    });
  }

  function importMany(incoming, opts = {}) {
    const overwrite = !!opts.overwrite;
    const self = opts.self || '';
    const existing = db.prepare('SELECT username, domain, role, builtin FROM panel_users').all();
    const byName = new Map(existing.map(r => [r.username, r]));
    let added = 0, updated = 0, skipped = 0;
    for (const raw of incoming.slice(0, 500)) {
      try {
        const username = panelSlug(raw && raw.username);
        const name = cleanText((raw && raw.name) || username, 60);
        let passwordHash = String((raw && raw.passwordHash) || '');
        if (!passwordHash) {
          const salt = String((raw && raw.salt) || '');
          const hash = String((raw && raw.hash) || '');
          if (/^[0-9a-f]{16,64}$/i.test(salt) && /^[0-9a-f]{64}$/i.test(hash)) {
            passwordHash = `sha256$${salt}$${hash}`;
          }
        }
        if (!PANEL_USERNAME_RE.test(username) || name.length < 2 || !/^(?:scrypt|sha256)\$[0-9a-f]{8,64}\$[0-9a-f]{64,128}$/i.test(passwordHash)) {
          skipped++; continue;
        }
        const current = byName.get(username);
        if (current && !overwrite) { skipped++; continue; }
        if (username === self) { skipped++; continue; }
        const role = raw.role === 'admin' ? 'admin' : 'viewer';
        if (role !== 'admin' && current && current.role === 'admin' && countAdmins(username) === 0) {
          skipped++; continue;
        }
        let domain = '';
        try { domain = cleanPanelDomain(raw.domain); } catch (_) { domain = ''; }
        if (domain) {
          const norm = normalizePanelDomain(domain);
          const clash = existing.some(r => r.username !== username && r.domain && normalizePanelDomain(r.domain) === norm);
          if (clash) { skipped++; continue; }
        }
        const now = nowIso();
        const base = current || { created_at: now };
        db.prepare(`
          INSERT INTO panel_users
            (username, name, role, icon, domain, domain_name, password_hash,
             disabled, builtin, created_at, updated_at, last_login_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
          ON CONFLICT(username) DO UPDATE SET
            name = excluded.name, role = excluded.role, icon = excluded.icon,
            domain = excluded.domain, domain_name = excluded.domain_name,
            password_hash = excluded.password_hash, disabled = excluded.disabled,
            updated_at = excluded.updated_at
        `).run(
          username, name, role,
          role === 'admin' ? '🛡️' : '👁️',
          domain, cleanText(raw.domainName, 80),
          passwordHash, raw.disabled ? 1 : 0,
          current ? (current.builtin ? 1 : 0) : 0,
          base.created_at || now, now,
        );
        if (current) {
          updated++;
          current.role = role; current.domain = domain;
        } else {
          added++;
          const rec = { username, role, domain, builtin: 0 };
          existing.push(rec);
          byName.set(username, rec);
        }
      } catch (_) { skipped++; }
    }
    return { added, updated, skipped };
  }

  return {
    PANEL_USERNAME_RE,
    panelSlug,
    cleanPanelDomain,
    normalizePanelDomain,
    findByUsername,
    findByLogin,
    countAdmins,
    count,
    sanitize,
    list,
    create,
    update,
    remove,
    authenticate,
    exportRows,
    importMany,
    mustChangeAdminPassword,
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
  createUnitsModel,
  targetJson,
  createUsersModel,
  panelSlug,
  cleanPanelDomain,
  normalizePanelDomain,
  PANEL_USERNAME_RE,
  initializeStore,
  DEFAULT_SETTINGS,
  createStore,
};
