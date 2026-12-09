'use strict';
/* Lista de incidentes recentes. */

function createIncidentsReport(db) {
  function incidentsReport(hours = 168) {
    const safeHours = Math.min(8760, Math.max(1, Number(hours) || 168));
    const since = Date.now() - safeHours * 3600 * 1000;
    const rows = db.prepare(`
      SELECT i.id, i.ip_id, i.started_ms, i.last_ms, i.ended_ms,
             t.unit_id, t.ip, t.port, t.label, u.name
      FROM incidents i
      LEFT JOIN unit_ips t ON t.id = i.ip_id
      LEFT JOIN units u ON u.id = t.unit_id
      WHERE i.started_ms >= ? OR i.ended_ms IS NULL
      ORDER BY i.started_ms DESC LIMIT 300
    `).all(since);
    const now = Date.now();
    const items = rows.map(r => ({
      id: r.id,
      ipId: r.ip_id,
      unitId: r.unit_id || '',
      name: r.name || 'Unidade removida',
      ip: r.ip || '',
      port: r.port || 80,
      label: r.label || '',
      started: r.started_ms,
      ended: r.ended_ms || null,
      last: r.last_ms,
      duration: (r.ended_ms || now) - r.started_ms,
      open: !r.ended_ms,
    }));
    return {
      ok: true,
      hours: safeHours,
      open: items.filter(i => i.open).length,
      total: items.length,
      items,
    };
  }

  return incidentsReport;
}

module.exports = { createIncidentsReport };
