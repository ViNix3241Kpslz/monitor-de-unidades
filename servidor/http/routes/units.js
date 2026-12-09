'use strict';
/* CRUD de unidades, IPs individuais, importação e gravação de amostras. */

const { json, readJson } = require('../util');
const { cleanText, validateUnitIp } = require('../../lib/validation');

function register(router, ctx) {
  const { config, store, checks } = ctx;
  const { db, settings, audit, units } = store;

  function writesDisabled() {
    return settings.get('allow_write', '1') === '0';
  }

  function dropRuntime(ids) {
    for (const id of ids || []) checks.removeRuntime(id);
  }

  router.post('/api/ips', async (req, res) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req, config.MAX_BODY);
    const { unit, error } = units.validate(body);
    if (error) return json(res, 400, { ok: false, error });
    try {
      db.exec('BEGIN');
      const r = units.upsert(unit, null, Array.isArray(body.ips) ? body.ips : []);
      db.exec('COMMIT');
      dropRuntime(r.removedIpIds);
      audit.add('painel', r.created ? 'unidade_criada' : 'unidade_atualizada', unit.name);
      return json(res, r.created ? 201 : 200, { ok: true, id: r.id, item: units.get(r.id) });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 400, { ok: false, error: e.message });
    }
  });

  const unitItem = /^\/api\/(?:ips|units)\/([A-Za-z0-9_-]+)$/;
  async function unitItemHandler(req, res, { params }) {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const row = db.prepare('SELECT * FROM units WHERE id = ?').get(params[0]);
    if (!row) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    if (req.method === 'DELETE') {
      try {
        const removed = units.remove(row.id);
        dropRuntime(removed.removedIpIds);
      } catch (e) {
        return json(res, 500, { ok: false, error: e.message });
      }
      audit.add('painel', 'unidade_excluida', row.name);
      return json(res, 200, { ok: true });
    }
    const body = await readJson(req, config.MAX_BODY);
    const { unit, error } = units.validate(body);
    if (error) return json(res, 400, { ok: false, error });
    try {
      db.exec('BEGIN');
      const r = units.upsert(unit, params[0], Array.isArray(body.ips) ? body.ips : undefined);
      db.exec('COMMIT');
      dropRuntime(r.removedIpIds);
      audit.add('painel', 'unidade_atualizada', unit.name);
      return json(res, 200, { ok: true, id: r.id, item: units.get(r.id) });
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 400, { ok: false, error: e.message });
    }
  }
  router.put(unitItem, unitItemHandler);
  router.delete(unitItem, unitItemHandler);

  /* IPs individuais de uma unidade (usado pelo admin e pelo painel). */
  const unitIps = /^\/api\/units\/([A-Za-z0-9_-]+)\/ips$/;
  router.post(unitIps, async (req, res, { params }) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(params[0]);
    if (!unit) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    const { target, error } = validateUnitIp(await readJson(req, config.MAX_BODY));
    if (error) return json(res, 400, { ok: false, error });
    const owner = units.ownerOf(target.ip);
    if (owner) {
      return json(res, 409, {
        ok: false,
        error: owner.unit_id === unit.id
          ? `O IP ${target.ip} já está cadastrado nesta unidade.`
          : `O IP ${target.ip} já está cadastrado na unidade "${owner.name}".`,
      });
    }
    units.insertTarget(unit.id, target);
    audit.add('painel', 'ip_adicionado', `${unit.name} (${target.ip})`);
    return json(res, 201, { ok: true, item: units.get(unit.id) });
  });

  const unitIpItem = /^\/api\/units\/([A-Za-z0-9_-]+)\/ips\/([A-Za-z0-9_-]+)$/;
  async function unitIpHandler(req, res, { params }) {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(params[0]);
    if (!unit) return json(res, 404, { ok: false, error: 'Unidade não encontrada.' });
    const row = units.findTarget(unit.id, params[1]);
    if (!row) return json(res, 404, { ok: false, error: 'IP não encontrado nesta unidade.' });
    if (req.method === 'DELETE') {
      units.deleteTarget(row.id);
      checks.removeRuntime(row.id);
      audit.add('painel', 'ip_excluido', `${unit.name} (${row.ip})`);
      return json(res, 200, { ok: true, item: units.get(unit.id) });
    }
    const { target, error } = validateUnitIp(await readJson(req, config.MAX_BODY));
    if (error) return json(res, 400, { ok: false, error });
    const owner = units.ownerOf(target.ip);
    if (owner && owner.id !== row.id) {
      return json(res, 409, { ok: false, error: `O IP ${target.ip} já está cadastrado na unidade "${owner.name}".` });
    }
    units.updateTarget(row.id, target);
    audit.add('painel', 'ip_atualizado', `${unit.name} (${target.ip})`);
    return json(res, 200, { ok: true, item: units.get(unit.id) });
  }
  router.put(unitIpItem, unitIpHandler);
  router.delete(unitIpItem, unitIpHandler);

  router.post('/api/ips/import', async (req, res) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req, config.MAX_BODY);
    let result;
    db.exec('BEGIN');
    try {
      result = units.importMany({
        items: Array.isArray(body.items) ? body.items : [],
        mode: body.mode,
        categories: body.categories,
      });
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) { /* ignora */ }
      return json(res, 500, { ok: false, error: 'Falha na importação: ' + e.message });
    }
    if (result.clearedAll) checks.clearRuntime();
    else dropRuntime(result.removedIpIds);
    audit.add('admin', 'importacao', `${result.unitsAdded} unidade(s) nova(s), ${result.ipsAdded} IP(s) novo(s), modo ${result.mode}`);
    return json(res, 200, {
      ok: true, mode: result.mode, added: result.added, updated: result.updated,
      unitsAdded: result.unitsAdded, unitsUpdated: result.unitsUpdated,
      ipsAdded: result.ipsAdded, ipsUpdated: result.ipsUpdated, skipped: result.skipped,
    });
  });

  router.post('/api/checks', async (req, res) => {
    if (writesDisabled()) return json(res, 403, { ok: false, error: 'Escrita desabilitada pelo administrador.' });
    const body = await readJson(req, config.MAX_BODY);
    const samples = Array.isArray(body.samples) ? body.samples.slice(0, 500) : [];
    const now = Date.now();
    const find = db.prepare(`
      SELECT t.id, t.ip, t.port, u.name
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      WHERE t.id = ?
    `);
    let stored = 0;
    db.exec('BEGIN');
    try {
      for (const s of samples) {
        const id = typeof s.id === 'string' ? s.id.slice(0, 64) : '';
        const item = id ? find.get(id) : null;
        if (!item) continue;
        const ms = s.ms != null && Number.isFinite(Number(s.ms)) ? Math.max(0, Math.round(Number(s.ms))) : null;
        const loss = s.loss != null && Number.isFinite(Number(s.loss)) ? Math.min(1, Math.max(0, Number(s.loss))) : null;
        const via = ['tcp', 'icmp', 'smtp', 'http', 'none'].includes(s.via) ? s.via : null;
        checks.record(item, !!s.online, ms, now, loss, via);
        stored++;
      }
      db.exec('COMMIT');
    } catch (_) {
      db.exec('ROLLBACK');
      return json(res, 500, { ok: false, error: 'Falha ao gravar o histórico.' });
    }
    return json(res, 200, { ok: true, stored, ts: now });
  });
}

module.exports = { register };
