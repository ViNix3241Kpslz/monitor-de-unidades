'use strict';
/* =========================================================================
   Modelo de unidades e IPs.
   -------------------------------------------------------------------------
   Extraído de models.js para manter cada arquivo abaixo de 500 linhas.
   Reexportado por models.js.
   ========================================================================= */

const crypto = require('crypto');
const {
  foldText, cleanText, validateUnitIp, validTarget, PROBE_MODES, nowIso,
} = require('./lib');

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


module.exports = { targetJson, createUnitsModel };
