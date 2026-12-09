'use strict';
/* Abas (categorias) do painel: lista, criação, renomeação e exclusão. */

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

module.exports = { createCategoriesModel, categorySlug };
