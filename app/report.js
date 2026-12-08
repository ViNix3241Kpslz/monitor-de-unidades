/* =========================================================================
   Relatório de disponibilidade — lógica
   ========================================================================= */
(() => {
  'use strict';

  let CAT_LABEL = { ubs: 'UBS', escolas: 'Escolas', social: 'Social', sistemas: 'Sistemas', switches: 'Switchs Gerenciáveis' };
  const $ = (s) => document.querySelector(s);
  const esc = window.MonitorUtil.esc;
  const pct = (v) => (v == null ? '—' : v.toFixed(1).replace('.', ',') + '%');
  const cls = (v) => (v == null ? 'na' : v >= 99 ? 'good' : v >= 90 ? 'warn' : 'bad');
  const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}min`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}min`;
  }

  async function load() {
    const [h24, h7, rep, inc, cats] = await Promise.all([
      fetch('/api/history?hours=24&buckets=24', { cache: 'no-store' }).then(r => r.json()),
      fetch('/api/history?hours=168&buckets=24', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ items: [] })),
      fetch('/api/report/daily', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
      fetch('/api/incidents?hours=168', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ items: [] })),
      fetch('/api/categories', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ items: [] })),
    ]);
    if (cats && Array.isArray(cats.items) && cats.items.length) {
      CAT_LABEL = Object.fromEntries(cats.items.map(c => [c.key, c.label]));
    }

    const map7 = new Map((h7.items || []).map(i => [i.id, i]));
    const items = h24.items || [];

    const onlineNow = items.filter(i => i.lastOnline === true).length;
    const offlineNow = items.filter(i => i.lastOnline === false).length;

    $('#rpSub').textContent = `Gerado em ${new Date().toLocaleString('pt-BR')}`;
    $('#rpStamp').textContent = `Relatório de ${new Date().toLocaleDateString('pt-BR')}`;

    $('#rpSummary').innerHTML = [
      ['Unidades', h24.unitsTotal != null ? h24.unitsTotal : '—', 'cadastradas no banco'],
      ['IPs monitorados', h24.targetsTotal != null ? h24.targetsTotal : items.length, `${onlineNow} online · ${offlineNow} offline`],
      ['Disponibilidade 24h', pct(h24.overall), `${h24.checksTotal || 0} verificações`],
      ['Disponibilidade 7 dias', pct(h7.overall), `${h7.checksTotal || 0} verificações`],
      ['Quedas hoje', rep ? rep.today.count : 0, rep ? `semana: ${rep.week.count}` : ''],
      ['Fora do ar hoje', rep ? fmtDur(rep.today.downMs) : '—', rep && rep.openNow ? `${rep.openNow} IP(s) offline agora` : ''],
    ].map(([label, value, sub]) => `
      <div class="cell"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></div>`).join('');

    $('#rpUnits tbody').innerHTML = items.map(i => {
      const w = map7.get(i.id);
      return `
        <tr>
          <td><b>${esc(i.name)}</b></td>
          <td class="mono">${esc(i.ip)}</td>
          <td>${esc(CAT_LABEL[i.category] || i.category)}</td>
          <td><span class="pill ${cls(i.uptime)}">${pct(i.uptime)}</span></td>
          <td><span class="pill ${cls(w ? w.uptime : null)}">${pct(w ? w.uptime : null)}</span></td>
          <td>${w ? w.checks : 0}</td>
          <td>${i.lastCheck ? fmtDate(i.lastCheck) : '—'}</td>
        </tr>`;
    }).join('') || '<tr><td colspan="7">Nenhuma unidade cadastrada.</td></tr>';

    const incidents = inc.items || [];
    $('#rpIncidents tbody').innerHTML = incidents.map(i => `
      <tr>
        <td><b>${esc(i.name)}</b></td>
        <td class="mono">${esc(i.ip)}</td>
        <td>${fmtDate(i.started)}</td>
        <td>${i.ended ? fmtDate(i.ended) : '—'}</td>
        <td>${fmtDur(i.duration)}</td>
        <td><span class="pill ${i.open ? 'bad' : 'good'}">${i.open ? 'Em andamento' : 'Resolvido'}</span></td>
      </tr>`).join('') || '<tr><td colspan="6">Nenhum incidente no período. 🎉</td></tr>';

    $('#rpFoot').textContent = `Monitor de Unidades — relatório gerado em ${new Date().toLocaleString('pt-BR')} · ${h24.unitsTotal != null ? h24.unitsTotal : '—'} unidade(s) · ${items.length} IP(s) com histórico · ${incidents.length} incidente(s) nos últimos 7 dias.`;
  }

  $('#btnPrint').addEventListener('click', () => window.print());
  load().catch(err => {
    $('#rpSub').textContent = 'Falha ao carregar os dados: ' + err.message;
  });
})();
