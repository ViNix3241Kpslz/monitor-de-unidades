'use strict';
/* Coleta de verificações e ciclo de vida dos incidentes.
   Mantém o estado em memória (falhas seguidas) e grava as amostras cruas
   mais o resumo horário usado nos relatórios. */

const { nowIso, fmtDur } = require('../lib/time');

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

module.exports = { createChecksModel };
