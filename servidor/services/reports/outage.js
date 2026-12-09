'use strict';
/* Relat?rio de quedas por unidade/bloco, com disponibilidade e eventos. */

const { nowIso } = require('../../lib/time');

function createOutageReport({ db, categories }) {
  function outageReport(days = 0, fromMs = null, toMs = null, unitId = null, category = null) {
    const now = Date.now();
    const hasFrom = Number.isFinite(fromMs);
    const hasTo = Number.isFinite(toMs);
    const custom = hasFrom || hasTo;
    let since = hasFrom ? fromMs : (days > 0 ? now - days * 86400000 : 0);
    let until = hasTo ? toMs : now;
    if (until < since) { const swap = since; since = until; until = swap; }
    const windowMs = Math.max(0, until - since);

    // Filtros opcionais: uma unidade ou um bloco (categoria) inteiro.
    const scopeConds = [];
    const scopeArgs = [];
    if (unitId) { scopeConds.push('t.unit_id = ?'); scopeArgs.push(unitId); }
    if (category) { scopeConds.push('u.category = ?'); scopeArgs.push(category); }
    const filter = scopeConds.length ? ' AND ' + scopeConds.join(' AND ') : '';

    // Incidentes com qualquer sobreposição com a janela.
    const rows = db.prepare(`
      SELECT i.ip_id, i.started_ms, i.ended_ms,
             t.ip, t.port, t.label, t.unit_id
      FROM incidents i
      JOIN unit_ips t ON t.id = i.ip_id
      JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms <= ? AND (i.ended_ms IS NULL OR i.ended_ms >= ?)${filter}
      ORDER BY i.started_ms ASC
    `).all(until, since, ...scopeArgs);

    // Disponibilidade: amostras horárias dentro da janela.
    const hourly = db.prepare(`
      SELECT h.ip_id, t.unit_id,
             COUNT(*) AS hours, SUM(h.total) AS total, SUM(h.online) AS online
      FROM checks_hourly h
      JOIN unit_ips t ON t.id = h.ip_id
      JOIN units u ON u.id = t.unit_id
      WHERE h.hour_ms >= ? AND h.hour_ms <= ?${filter}
      GROUP BY h.ip_id, t.unit_id
    `).all(since, until, ...scopeArgs);

    let units;
    if (unitId) {
      units = db.prepare('SELECT id, name, category FROM units WHERE id = ?').all(unitId);
    } else if (category) {
      units = db.prepare('SELECT id, name, category FROM units WHERE category = ? ORDER BY name COLLATE NOCASE').all(category);
    } else {
      units = db.prepare('SELECT id, name, category FROM units ORDER BY name COLLATE NOCASE').all();
    }
    const ipRows = new Map(db.prepare('SELECT id, unit_id, ip, port, label FROM unit_ips').all()
      .map(r => [r.id, r]));

    const items = units.map(u => ({
      unitId: u.id, name: u.name, category: u.category,
      count: 0, open: 0, downMs: 0, firstAt: null, lastAt: null, ips: [],
      checks: 0, onlineChecks: 0, uptimePct: null, onlineMs: null, measuredMs: null,
      events: [], eventsTotal: 0, eventsTruncated: false,
    }));
    const byId = new Map(items.map(i => [i.unitId, i]));
    const ipStats = new Map();
    const unitHours = new Map();
    const MAX_EVENTS_PER_UNIT = 200;
    const MAX_EVENTS_TOTAL = 4000;
    let eventsKept = 0;

    for (const h of hourly) {
      const stats = {
        hours: Number(h.hours) || 0,
        total: Number(h.total) || 0,
        online: Number(h.online) || 0,
      };
      stats.uptimePct = stats.total > 0 ? (stats.online / stats.total) * 100 : null;
      stats.measuredMs = Math.min(stats.hours * 3600000, windowMs > 0 ? windowMs : Infinity);
      stats.onlineMs = stats.uptimePct != null ? Math.round((stats.uptimePct / 100) * stats.measuredMs) : null;
      ipStats.set(h.ip_id, stats);

      const unit = byId.get(h.unit_id);
      if (!unit) continue;
      unit.checks += stats.total;
      unit.onlineChecks += stats.online;
      unitHours.set(unit.unitId, Math.max(unitHours.get(unit.unitId) || 0, stats.hours));
    }

    for (const unit of items) {
      if (unit.checks > 0) {
        unit.uptimePct = (unit.onlineChecks / unit.checks) * 100;
        const hours = unitHours.get(unit.unitId) || 0;
        unit.measuredMs = Math.min(hours * 3600000, windowMs > 0 ? windowMs : Infinity);
        unit.onlineMs = Math.round((unit.uptimePct / 100) * unit.measuredMs);
      }
    }

    const ipMaps = new Map();
    for (const r of rows) {
      const unit = byId.get(r.unit_id);
      if (!unit) continue; // unidade removida não entra no relatório

      const start = Math.max(r.started_ms, since);
      const end = Math.min(r.ended_ms || until, until);
      const dur = Math.max(0, end - start);
      unit.count++;
      unit.downMs += dur;
      if (!r.ended_ms) unit.open++;
      if (unit.firstAt == null || r.started_ms < unit.firstAt) unit.firstAt = r.started_ms;
      if (unit.lastAt == null || r.started_ms > unit.lastAt) unit.lastAt = r.started_ms;

      let m = ipMaps.get(unit.unitId);
      if (!m) { m = new Map(); ipMaps.set(unit.unitId, m); }
      let ip = m.get(r.ip_id);
      if (!ip) {
        const st = ipStats.get(r.ip_id);
        ip = {
          ip: r.ip || '', port: r.port || 80, label: r.label || '',
          count: 0, open: 0, downMs: 0, lastAt: null,
          checks: st ? st.total : 0,
          onlineChecks: st ? st.online : 0,
          uptimePct: st ? st.uptimePct : null,
          onlineMs: st ? st.onlineMs : null,
          measuredMs: st ? st.measuredMs : null,
        };
        m.set(r.ip_id, ip);
      }
      ip.count++;
      ip.downMs += dur;
      if (!r.ended_ms) ip.open++;
      if (ip.lastAt == null || r.started_ms > ip.lastAt) ip.lastAt = r.started_ms;

      unit.eventsTotal++;
      if (unit.events.length < MAX_EVENTS_PER_UNIT && eventsKept < MAX_EVENTS_TOTAL) {
        unit.events.push({
          ip: r.ip || '', port: r.port || 80, label: r.label || '',
          startedMs: r.started_ms, endedMs: r.ended_ms || null,
          open: !r.ended_ms, durationMs: dur,
        });
        eventsKept++;
      } else {
        unit.eventsTruncated = true;
      }
    }

    // IPs sem nenhuma queda no período também aparecem, com a disponibilidade.
    for (const unit of items) {
      const m = ipMaps.get(unit.unitId) || new Map();
      ipMaps.set(unit.unitId, m);
      for (const [ipId, st] of ipStats) {
        if (m.has(ipId)) continue;
        const row = ipRows.get(ipId);
        if (!row || row.unit_id !== unit.unitId) continue;
        m.set(ipId, {
          ip: row.ip || '', port: row.port || 80, label: row.label || '',
          count: 0, open: 0, downMs: 0, lastAt: null,
          checks: st.total, onlineChecks: st.online, uptimePct: st.uptimePct,
          onlineMs: st.onlineMs, measuredMs: st.measuredMs,
        });
      }
      unit.ips = [...m.values()].sort((a, b) => b.count - a.count || b.downMs - a.downMs);
      unit.events.sort((a, b) => b.startedMs - a.startedMs);
    }

    items.sort((a, b) => b.count - a.count || b.downMs - a.downMs || a.name.localeCompare(b.name, 'pt-BR'));

    // O relatório mostra apenas unidades com queda (inclui as em aberto agora).
    // As demais entram só como resumo no rodapé, para não poluir a lista.
    const allItems = items;
    const activeItems = allItems.filter(u => u.count > 0);

    const totals = allItems.reduce((acc, u) => {
      acc.incidents += u.count;
      acc.open += u.open;
      acc.downMs += u.downMs;
      acc.checks += u.checks;
      acc.onlineChecks += u.onlineChecks;
      if (u.count > 0) acc.unitsWithFalls++;
      return acc;
    }, { units: allItems.length, unitsWithFalls: 0, incidents: 0, open: 0, downMs: 0, checks: 0, onlineChecks: 0 });
    totals.uptimePct = totals.checks > 0 ? (totals.onlineChecks / totals.checks) * 100 : null;

    const quiet = allItems.filter(u => u.count === 0);
    const quietChecks = quiet.reduce((n, u) => n + u.checks, 0);
    const quietOnline = quiet.reduce((n, u) => n + u.onlineChecks, 0);
    totals.quietUnits = quiet.length;
    totals.quietUptimePct = quietChecks > 0 ? (quietOnline / quietChecks) * 100 : null;

    return {
      ok: true,
      generatedAt: nowIso(),
      generatedMs: now,
      days,
      custom,
      unitId: unitId || null,
      unitName: units.length === 1 && unitId ? units[0].name : null,
      category: category || null,
      categoryLabel: category ? categories.label(category) : null,
      since: since > 0 ? since : null,
      until,
      windowMs: since > 0 ? windowMs : null,
      totals,
      items: activeItems,
    };
  }

  return outageReport;
}

module.exports = { createOutageReport };
