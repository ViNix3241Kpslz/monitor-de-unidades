/* =========================================================================
   Painel administrativo — disponibilidade, abas e inicialização.
   ========================================================================= */
'use strict';

  /* --------------------------- Disponibilidade --------------------------- */
  const fmtPct = (v) => (v == null ? '—' : v.toFixed(1).replace('.', ',') + '%');
  const rangeLabel = (h) => (h === 24 ? '24 horas' : h === 168 ? '7 dias' : '30 dias');

  function uptimeClass(v) {
    if (v == null) return 'na';
    if (v >= 99) return 'good';
    if (v >= 90) return 'ok';
    if (v >= 70) return 'warn';
    return 'bad';
  }

  function sparkline(buckets, uptime) {
    if (!Array.isArray(buckets) || !buckets.some(v => v !== null)) return '<span class="muted-cell">—</span>';
    const bars = buckets.map(v => {
      if (v === null) return '<i class="sb empty"></i>';
      const cls = v >= 90 ? 'ok' : v >= 50 ? 'warn' : 'bad';
      return `<i class="sb ${cls}" style="opacity:${(0.3 + (v / 100) * 0.7).toFixed(2)}"></i>`;
    }).join('');
    return `<div class="sparkline" title="Disponibilidade no período: ${fmtPct(uptime)}">${bars}</div>`;
  }

  async function loadAvailability() {
    const hours = Number($('#availRange').value) || 24;
    loadIncidents(hours);
    try {
      const data = await api(`/api/history?hours=${hours}&buckets=48`);
      const rows = (data.items || []).filter(i => i.checks > 0);
      rows.sort((a, b) => (a.uptime ?? 101) - (b.uptime ?? 101));

      $('#availStats').innerHTML = [
        ['Unidades', data.unitsTotal != null ? data.unitsTotal : '—', 'cadastradas no banco'],
        ['IPs com histórico', rows.length, `de ${data.targetsTotal != null ? data.targetsTotal : (data.items || []).length} monitorados`],
        ['Disponibilidade geral', data.overall != null ? fmtPct(data.overall) : '—', `últimas ${rangeLabel(hours)}`],
        ['Latência média', data.overallMs != null ? `${data.overallMs} ms` : '—', 'TCP + ICMP'],
        ['Perda média', data.overallLoss != null ? `${String(data.overallLoss).replace('.', ',')}%` : '—', data.overallLoss ? 'atenção à rede' : 'sem perda'],
        ['Verificações', data.checksTotal, 'amostras no período'],
      ].map(([label, value, sub]) => `
        <div class="stat-card"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></div>`).join('');

      $('#availEmpty').hidden = rows.length > 0;
      $('#availBody').innerHTML = rows.map(r => `
        <tr>
          <td><b>${esc(r.name)}</b></td>
          <td class="ip-cell">${esc(r.ip)}${r.port && r.port !== 80 ? `:${esc(r.port)}` : ''}${r.label ? `<small class="ip-label">${esc(r.label)}</small>` : ''}</td>
          <td><span class="uptime-pill ${uptimeClass(r.uptime)}">${fmtPct(r.uptime)}</span></td>
          <td>${r.avgMs != null ? `${r.avgMs} ms` : '—'}</td>
          <td>${r.loss != null ? `${String(r.loss).replace('.', ',')}%` : '—'}</td>
          <td>${r.checks}</td>
          <td>${r.last ? esc(fmtDate(new Date(r.last).toISOString())) : '—'}</td>
          <td>${sparkline(r.buckets, r.uptime)}</td>
        </tr>`).join('');
    } catch (err) { toast(err.message, 'err'); }
  }

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}min`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}min`;
  }

  async function loadIncidents(hours) {
    try {
      const data = await api(`/api/incidents?hours=${hours}`);
      const items = data.items || [];
      $('#incEmpty').hidden = items.length > 0;
      $('#incBody').innerHTML = items.map(i => `
        <tr>
          <td><b>${esc(i.name)}</b></td>
          <td class="ip-cell">${esc(i.ip)}${i.port && i.port !== 80 ? `:${esc(i.port)}` : ''}${i.label ? `<small class="ip-label">${esc(i.label)}</small>` : ''}</td>
          <td>${esc(fmtDate(new Date(i.started).toISOString()))}</td>
          <td>${i.ended ? esc(fmtDate(new Date(i.ended).toISOString())) : '<span class="muted-cell">—</span>'}</td>
          <td>${fmtDuration(i.duration)}</td>
          <td>${i.open
            ? '<span class="uptime-pill bad">Em andamento</span>'
            : '<span class="uptime-pill ok">Resolvido</span>'}</td>
        </tr>`).join('');
    } catch (err) { toast(err.message, 'err'); }
  }
  /* --------------------------------- Abas -------------------------------- */
  function loadCategoryPanel() {
    renderCategoryPanel();
  }

  function renderCategoryPanel() {
    const body = $('#catBody');
    if (!body) return;
    const counts = {};
    state.items.forEach(i => { counts[i.category] = (counts[i.category] || 0) + 1; });
    body.innerHTML = CATEGORIES.map(c => `
      <tr data-key="${esc(c.key)}">
        <td><input class="cat-icon-input" value="${esc(c.icon)}" maxlength="4" aria-label="Ícone" style="width:74px;text-align:center"></td>
        <td><input class="cat-label-input" value="${esc(c.label)}" maxlength="40" aria-label="Nome da aba"></td>
        <td><code>${esc(c.key)}</code></td>
        <td>${counts[c.key] || 0}</td>
        <td>
          <div class="row-actions">
            <button class="btn btn-outline btn-sm" data-cat-save="${esc(c.key)}" type="button">Salvar</button>
            <button class="mini-btn del" data-cat-del="${esc(c.key)}" title="Excluir aba" type="button">✕</button>
          </div>
        </td>
      </tr>`).join('');
  }

  async function afterCategoryChange(d) {
    if (d && Array.isArray(d.items)) applyCategories(d.items);
    else await loadCategories();
    renderCategoryPanel();
    loadOverview();
    if (state.items.length) renderIps();
  }

  async function addCategory() {
    const label = $('#newCatLabel').value.trim();
    if (!label) { toast('Informe o nome da nova aba.', 'warn'); $('#newCatLabel').focus(); return; }
    const icon = $('#newCatIcon').value.trim() || '📁';
    try {
      const d = await api('/api/admin/categories', {
        method: 'POST', body: JSON.stringify({ label, icon }),
      });
      $('#newCatLabel').value = '';
      $('#newCatIcon').value = '';
      await afterCategoryChange(d);
      toast(`Aba "${label}" criada.`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
  }

  async function saveCategory(key) {
    const row = $(`#catBody tr[data-key="${key}"]`);
    if (!row) return;
    const label = row.querySelector('.cat-label-input').value.trim();
    const icon = row.querySelector('.cat-icon-input').value.trim() || '📁';
    if (!label) { toast('O nome da aba não pode ficar vazio.', 'warn'); return; }
    try {
      const d = await api('/api/admin/categories/' + encodeURIComponent(key), {
        method: 'PUT', body: JSON.stringify({ label, icon }),
      });
      await afterCategoryChange(d);
      toast('Aba atualizada.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  }

  async function deleteCategory(key) {
    const cat = CATEGORIES.find(c => c.key === key);
    if (!cat) return;
    if (!confirm(`Excluir a aba "${cat.label}"?`)) return;
    try {
      const d = await api('/api/admin/categories/' + encodeURIComponent(key), { method: 'DELETE' });
      await afterCategoryChange(d);
      toast('Aba excluída.', 'ok');
    } catch (err) { toast(err.message, 'err', 6000); }
  }

/* ---------------------------------- Init -------------------------------- */
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
