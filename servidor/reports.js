'use strict';
/* =========================================================================
   Relatórios: resumo diário, histórico, incidentes e quedas.
   -------------------------------------------------------------------------
   Extraído de services.js para manter cada arquivo abaixo de 500 linhas.
   Reexportado por services.js.
   ========================================================================= */

const { nowIso, dateKeyLocal, startOfDay, startOfWeek } = require('./lib');

/* ---- reports/daily.js ---- */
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

/* ---- reports/history.js ---- */
function createHistoryReport(db) {
  function historyReport(params = {}) {
    const hours = Math.min(720, Math.max(1, Number(params.hours) || 24));
    const buckets = Math.min(96, Math.max(12, Number(params.buckets) || 48));
    const since = Date.now() - hours * 3600 * 1000;
    const span = hours * 3600 * 1000;
    const targets = db.prepare(`
      SELECT t.id, t.ip, t.port, t.label, t.unit_id, u.name, u.category
      FROM unit_ips t JOIN units u ON u.id = t.unit_id
      ORDER BY u.category, u.name COLLATE NOCASE, t.ip
    `).all();
    // Até 48h vale ler cada amostra (buckets finos). Acima disso, o resumo
    // por hora evita trazer milhões de linhas para o JavaScript.
    const useHourly = hours > 48;
    const rows = useHourly
      ? db.prepare(`
          SELECT ip_id, hour_ms AS ts_ms, total, online, ms_sum, ms_n, loss_sum, loss_n
          FROM checks_hourly WHERE hour_ms >= ?
        `).all(Math.floor(since / 3600000) * 3600000)
      : db.prepare('SELECT ip_id, ts_ms, online, ms, loss FROM checks WHERE ts_ms >= ?').all(since);
    const lastRows = db.prepare(`
      SELECT c.ip_id, c.online, c.ms, c.loss, c.via, c.ts_ms FROM checks c
      JOIN (SELECT ip_id, MAX(ts_ms) AS m FROM checks GROUP BY ip_id) t
        ON t.ip_id = c.ip_id AND t.m = c.ts_ms
    `).all();
    const lastMap = new Map(lastRows.map(r => [r.ip_id, r]));

    const map = new Map();
    for (const r of rows) {
      let g = map.get(r.ip_id);
      if (!g) {
        g = {
          total: 0, on: 0, last: 0,
          b: new Array(buckets).fill(0), n: new Array(buckets).fill(0),
          mb: new Array(buckets).fill(0), mn: new Array(buckets).fill(0),
          msSum: 0, msN: 0, lossSum: 0, lossN: 0,
        };
        map.set(r.ip_id, g);
      }
      let bi = Math.floor(((r.ts_ms - since) / span) * buckets);
      if (bi < 0) bi = 0;
      if (bi >= buckets) bi = buckets - 1;
      if (useHourly) {
        g.total += r.total;
        g.on += r.online;
        if (r.ts_ms > g.last) g.last = r.ts_ms;
        g.b[bi] += r.online * 100;
        g.n[bi] += r.total;
        g.msSum += r.ms_sum;
        g.msN += r.ms_n;
        g.mb[bi] += r.ms_sum;
        g.mn[bi] += r.ms_n;
        g.lossSum += r.loss_sum;
        g.lossN += r.loss_n;
      } else {
        g.total++;
        if (r.online) g.on++;
        if (r.ts_ms > g.last) g.last = r.ts_ms;
        g.b[bi] += r.online ? 100 : 0;
        g.n[bi]++;
        if (r.online && r.ms != null) {
          g.msSum += Number(r.ms);
          g.msN++;
          g.mb[bi] += Number(r.ms);
          g.mn[bi]++;
        }
        if (r.loss != null) {
          g.lossSum += Number(r.loss);
          g.lossN++;
        }
      }
    }

    const items = targets.map(ip => {
      const g = map.get(ip.id);
      const last = lastMap.get(ip.id);
      return {
        id: ip.id, unitId: ip.unit_id, name: ip.name, ip: ip.ip,
        port: ip.port, label: ip.label || '', category: ip.category,
        uptime: g && g.total ? Math.round((g.on / g.total) * 1000) / 10 : null,
        checks: g ? g.total : 0,
        last: last ? last.ts_ms : (g ? g.last : 0),
        lastOnline: last ? !!last.online : null,
        lastMs: last ? last.ms : null,
        lastLoss: last && last.loss != null ? Math.round(Number(last.loss) * 1000) / 10 : null,
        lastVia: last ? last.via : null,
        lastCheck: last ? last.ts_ms : 0,
        avgMs: g && g.msN ? Math.round(g.msSum / g.msN) : null,
        loss: g && g.lossN ? Math.round((g.lossSum / g.lossN) * 1000) / 10 : null,
        buckets: g ? g.b.map((v, i) => (g.n[i] ? Math.round(v / g.n[i]) : null)) : new Array(buckets).fill(null),
        msBuckets: g ? g.mb.map((v, i) => (g.mn[i] ? Math.round(v / g.mn[i]) : null)) : new Array(buckets).fill(null),
      };
    });

    let total = 0, on = 0, msSum = 0, msN = 0, lossSum = 0, lossN = 0;
    for (const g of map.values()) {
      total += g.total; on += g.on;
      msSum += g.msSum; msN += g.msN;
      lossSum += g.lossSum; lossN += g.lossN;
    }
    return {
      ok: true, hours, buckets, since, generatedAt: nowIso(),
      overall: total ? Math.round((on / total) * 1000) / 10 : null,
      overallMs: msN ? Math.round(msSum / msN) : null,
      overallLoss: lossN ? Math.round((lossSum / lossN) * 1000) / 10 : null,
      checksTotal: total,
      unitsTotal: db.prepare('SELECT COUNT(*) AS c FROM units').get().c,
      targetsTotal: targets.length,
      items,
    };
  }

  return historyReport;
}

/* ---- reports/incidents.js ---- */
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

/* ---- reports/outage.js ---- */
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

/* ---- reports/index ---- */
function createReports(options) {
  return {
    dailyReport: createDailyReport(options.db),
    outageReport: createOutageReport(options),
    incidentsReport: createIncidentsReport(options.db),
    historyReport: createHistoryReport(options.db),
  };
}


module.exports = {
  createDailyReport, createHistoryReport, createIncidentsReport,
  createOutageReport, createReports,
};

