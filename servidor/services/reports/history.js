'use strict';
/* Hist?rico agregado por IP (buckets de disponibilidade e lat?ncia). */

const { nowIso } = require('../../lib/time');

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

module.exports = { createHistoryReport };
