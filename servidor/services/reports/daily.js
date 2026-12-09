'use strict';
/* Resumo do dia e da semana para o painel e o alerta das 17h. */

const { nowIso, startOfDay, startOfWeek, dateKeyLocal } = require('../../lib/time');

function createDailyReport(db) {
  function dailyReport() {
    const now = Date.now();
    const today = startOfDay(now);
    const week = startOfWeek(now);
    const rows = db.prepare(`
      SELECT i.id, i.ip_id, i.started_ms, i.ended_ms,
             u.id AS unit_id, u.name AS unit_name, t.ip, t.port
      FROM incidents i
      LEFT JOIN unit_ips t ON t.id = i.ip_id
      LEFT JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms >= ? OR i.ended_ms IS NULL
    `).all(week);

    const overlap = (r, from, to) => {
      const s = Math.max(r.started_ms, from);
      const e = Math.min(r.ended_ms || now, to);
      return Math.max(0, e - s);
    };

    const todayRows = rows.filter(r => r.started_ms >= today);
    const perItem = new Map();
    for (const r of todayRows) {
      const cur = perItem.get(r.ip_id) || {
        unitId: r.unit_id || '', name: r.unit_name || 'Unidade removida',
        ip: r.ip || '', port: r.port || 80, count: 0, open: 0, downMs: 0,
      };
      cur.count++;
      if (!r.ended_ms) cur.open++;
      cur.downMs += overlap(r, today, now);
      perItem.set(r.ip_id, cur);
    }
    const items = [...perItem.values()].sort((a, b) => b.count - a.count || b.downMs - a.downMs);

    return {
      generatedAt: nowIso(),
      date: dateKeyLocal(now),
      today: {
        count: todayRows.length,
        units: new Set(todayRows.map(r => r.unit_id).filter(Boolean)).size,
        open: todayRows.filter(r => !r.ended_ms).length,
        downMs: rows.reduce((acc, r) => acc + overlap(r, today, now), 0),
        items,
      },
      week: {
        start: week,
        count: rows.length,
        units: new Set(rows.map(r => r.unit_id).filter(Boolean)).size,
      },
      openNow: rows.filter(r => !r.ended_ms).length,
    };
  }

  return dailyReport;
}

module.exports = { createDailyReport };
