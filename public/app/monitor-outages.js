/* ===== app/outages.js ===== */
/* ============================================================
   Monitor de Unidades — Resumo diário e relatório de quedas
   ------------------------------------------------------------
   Extraído de app.js. Recebe as dependências do painel (estado,
   DOM, API e modais) por injeção, o que permite testar as funções
   puras (formatação de datas, período e TXT) sem carregar o painel.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorOutages = Object.freeze({
    create(deps) {
      const {
        state, API_BASE, $, esc, fetchWithTimeout, showModal, toast, renderHealth,
      } = deps;

  /* --------------------- Resumo de quedas (17:00) ---------------------- */
  function localDateKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  async function loadDailyReport() {
    if (!state.serverMode) return;
    try {
      const res = await fetchWithTimeout(`${API_BASE}/api/report/daily`, { cache: 'no-store' }, 2500);
      if (!res.ok) return;
      state.report = await res.json();
      updateDownBadge();
      renderHealth();
    } catch (_) { /* resumo é opcional */ }
  }

  function updateDownBadge() {
    const el = $('#downBadge');
    if (!el) return;
    const r = state.report;
    if (!state.serverMode || !r) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = `📉 Hoje: ${r.today.count} · Semana: ${r.week.count}`;
    el.title = `Quedas hoje: ${r.today.count} · Semana: ${r.week.count} — clique para ver o resumo`;
    el.classList.toggle('alert', r.today.count > 0);
  }

  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}min`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ${m % 60}min`;
    const d = Math.floor(h / 24);
    return `${d}d ${h % 24}h`;
  }

  function openDigest() {
    const r = state.report;
    if (!r) { toast('Ainda não há resumo disponível.', 'warn'); return; }
    $('#digestSub').textContent = `Hoje, ${new Date(r.generatedAt).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}`;
    $('#digestToday').textContent = r.today.count;
    $('#digestWeek').textContent = r.week.count;
    $('#digestList').innerHTML = r.today.items.length
      ? r.today.items.map(it => `
        <div class="digest-row">
          <div class="digest-row-main"><b>${esc(it.name)}</b><small>${esc(it.ip)}</small></div>
          <div class="digest-row-num">${it.count}×</div>
          <div class="digest-row-time">${it.open ? 'offline agora' : fmtDur(it.downMs)}</div>
        </div>`).join('')
      : '<div class="digest-empty">Nenhuma queda registrada hoje. 🎉</div>';
    const parts = [`Tempo total fora do ar hoje: ${fmtDur(r.today.downMs)}`];
    if (r.openNow) parts.push(`${r.openNow} unidade(s) offline agora`);
    $('#digestFoot').textContent = parts.join(' · ');
    const admin = $('#digestAdmin');
    if (admin) admin.href = `${API_BASE}/admin.html`;
    showModal('modalDigest');
  }

  function fmtDate(ms) {
    if (ms == null) return '—';
    return new Date(ms).toLocaleDateString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
    });
  }

  function fmtDateTime(ms) {
    if (ms == null) return '—';
    return new Date(ms).toLocaleString('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  }

  function fmtPct(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n.toFixed(n >= 99.95 ? 2 : 1).replace('.', ',')}%`;
  }

  function toIsoDate(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function outagePeriodLabel(data) {
    if (!data) return 'Todo o período (até agora)';
    if (data.custom) {
      const from = data.since ? fmtDate(data.since) : 'início';
      const to = data.until ? fmtDate(data.until) : 'agora';
      return `${from} até ${to}`;
    }
    const days = Number(data.days) || 0;
    if (!days) return 'Todo o período (até agora)';
    if (days === 1) return 'Últimas 24 horas';
    if (days >= 90 && days % 30 === 0) return `Últimos ${days / 30} meses`;
    return `Últimos ${days} dias`;
  }

  function renderOutages(data) {
    const t = data.totals;
    $('#outagesTotal').textContent = t.incidents;
    $('#outagesUnits').textContent = t.unitsWithFalls;
    $('#outagesUptime').textContent = fmtPct(t.uptimePct);
    $('#outagesSub').textContent = `${outagePeriodLabel(data)} · gerado em ${fmtDateTime(data.generatedMs)}`;
    const rangeText = data.since
      ? `Período analisado: ${fmtDateTime(data.since)} até ${fmtDateTime(data.until)}`
      : `Todo o histórico registrado, até ${fmtDateTime(data.until || data.generatedMs)}`;
    $('#outageRange').textContent = `${rangeText} · ${t.checks} verificação(ões) considerada(s)`;

    const rowsHtml = data.items.map(u => {
      const upTitle = u.uptimePct != null
        ? `${fmtPct(u.uptimePct)} online (${fmtDur(u.onlineMs)} de ${fmtDur(u.measuredMs)})`
        : 'sem amostras no período';
      const events = u.events && u.events.length ? `
        <details class="outage-details">
          <summary>${u.events.length}${u.eventsTruncated ? '+' : ''} queda(s) — ver de/até</summary>
          <ul class="outage-events">
            ${u.events.map(ev => `
              <li class="outage-event${ev.open ? ' open' : ''}">
                <span class="ev-ip">${esc(ev.ip)}${ev.port ? ':' + ev.port : ''}${ev.label ? ` <em>${esc(ev.label)}</em>` : ''}</span>
                <span class="ev-when">${fmtDateTime(ev.startedMs)} → ${ev.open ? 'em aberto' : fmtDateTime(ev.endedMs)}</span>
                <span class="ev-dur">${fmtDur(ev.durationMs)}</span>
              </li>`).join('')}
          </ul>
          ${u.eventsTruncated ? `<p class="outage-more">Mostrando ${u.events.length} de ${u.eventsTotal} queda(s); o total acima considera todas.</p>` : ''}
        </details>` : '';
      return `
        <div class="outage-item">
          <div class="outage-row">
            <div class="outage-row-main">
              <b>${esc(u.name)}</b>
              <small>${u.count ? `${u.ips.length} IP(s) · última queda ${fmtDateTime(u.lastAt)}` : 'sem quedas registradas'}</small>
            </div>
            <div class="outage-row-num">${u.count}×</div>
            <div class="outage-row-time" title="Tempo fora do ar no período">${u.count ? fmtDur(u.downMs) : '—'}</div>
            <div class="outage-row-up${u.uptimePct == null ? ' none' : ''}" title="${esc(upTitle)}">${fmtPct(u.uptimePct)}</div>
          </div>
          ${events}
        </div>`;
    }).join('');

    $('#outagesList').innerHTML = data.items.length
      ? rowsHtml
      : (state.outageUnit
        ? (t.units === 0
          ? '<div class="digest-empty">Unidade não encontrada ou removida.</div>'
          : '<div class="digest-empty">Nenhuma queda registrada para esta unidade no período — ela ficou online.</div>')
        : (state.outageCategory
          ? (t.units === 0
            ? '<div class="digest-empty">Nenhuma unidade neste bloco.</div>'
            : '<div class="digest-empty">Nenhuma unidade deste bloco teve quedas no período.</div>')
          : (t.units === 0
            ? '<div class="digest-empty">Nenhuma unidade cadastrada.</div>'
            : '<div class="digest-empty">Nenhuma queda registrada no período — todas as unidades ficaram online.</div>')));

    const parts = [
      `${t.incidents} queda(s)`,
      `${t.unitsWithFalls} de ${t.units} unidade(s) afetada(s)`,
      `Tempo somado fora do ar: ${fmtDur(t.downMs)}`,
    ];
    if (t.uptimePct != null) parts.push(`Tempo online: ${fmtPct(t.uptimePct)}`);
    if (t.open) parts.push(`${t.open} em aberto agora`);
    if (t.quietUnits) {
      parts.push(t.quietUptimePct != null
        ? `${t.quietUnits} unidade(s) sem quedas (${fmtPct(t.quietUptimePct)} online)`
        : `${t.quietUnits} unidade(s) sem quedas`);
    }
    $('#outagesFoot').textContent = parts.join(' · ');
  }

  async function loadOutages(days, from, to) {
    const req = (state.outageReq = (state.outageReq || 0) + 1);
    state.outageDays = Number(days) || 0;
    state.outageFrom = from || '';
    state.outageTo = to || '';
    state.outageReport = null;
    $('#btnDownloadOutages').disabled = true;
    $('#outagesList').innerHTML = '<div class="digest-empty">Gerando relatório…</div>';
    $('#outagesTotal').textContent = '—';
    $('#outagesUnits').textContent = '—';
    $('#outagesUptime').textContent = '—';
    $('#outageRange').textContent = '';

    const params = new URLSearchParams();
    if (state.outageFrom || state.outageTo) {
      if (state.outageFrom) params.set('from', state.outageFrom);
      if (state.outageTo) params.set('to', state.outageTo);
    } else {
      params.set('days', String(state.outageDays));
    }
    if (state.outageUnit) params.set('unit', state.outageUnit);
    else if (state.outageCategory) params.set('cat', state.outageCategory);

    try {
      const res = await fetchWithTimeout(`${API_BASE}/api/report/outages?${params.toString()}`, { cache: 'no-store' }, 8000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok) throw new Error((data && data.error) || 'resposta inválida');
      if (req !== state.outageReq) return; // resposta antiga: o período mudou
      state.outageReport = data;
      renderOutages(data);
    } catch (e) {
      if (req !== state.outageReq) return;
      $('#outagesSub').textContent = 'Não foi possível gerar o relatório.';
      $('#outagesList').innerHTML = `<div class="digest-empty">${esc(e.message)}. Verifique se o servidor está ligado.</div>`;
      $('#outagesFoot').textContent = 'O relatório é gerado pelo servidor a partir dos incidentes registrados.';
    } finally {
      if (req === state.outageReq) $('#btnDownloadOutages').disabled = !state.outageReport;
    }
  }

  function updateOutageHeader() {
    const unit = state.outageUnit;
    const cat = state.outageCategory;
    const scoped = !!(unit || cat);
    $('#outageUnitBar').hidden = !scoped;
    $('#outageScopeLabel').textContent = cat && !unit ? 'Bloco' : 'Unidade';
    $('#outageUnitName').textContent = cat && !unit ? (state.outageCategoryLabel || '—') : (state.outageUnitName || '—');
    $('#outagesTitle').textContent = unit
      ? 'Relatório de quedas da unidade'
      : (cat ? 'Relatório de quedas do bloco' : 'Relatório de quedas');
    $('#outagesSub').textContent = unit
      ? `Quedas, tempo fora do ar e tempo online de ${state.outageUnitName || 'uma unidade'}, no período escolhido.`
      : (cat
        ? `Quedas, tempo fora do ar e tempo online de ${state.outageCategoryLabel || 'um bloco'}, no período escolhido.`
        : 'Quedas, tempo fora do ar e tempo online por unidade, no período escolhido.');
  }

  function openOutages(unitId, unitName, category, categoryLabel) {
    state.outageUnit = unitId || null;
    state.outageUnitName = unitId ? (unitName || '') : '';
    state.outageCategory = category || null;
    state.outageCategoryLabel = category ? (categoryLabel || '') : '';
    showModal('modalOutages');
    updateOutageHeader();
    const custom = !!(state.outageFrom || state.outageTo);
    $('#selOutagePeriod').value = custom ? 'custom' : String(state.outageDays || 0);
    $('#outageDates').hidden = !custom;
    if (custom) {
      $('#inpOutageFrom').value = state.outageFrom || '';
      $('#inpOutageTo').value = state.outageTo || '';
    } else if (!$('#inpOutageFrom').value) {
      const today = new Date();
      $('#inpOutageFrom').value = toIsoDate(new Date(today.getTime() - 29 * 86400000));
      $('#inpOutageTo').value = toIsoDate(today);
    }
    loadOutages(state.outageDays || 0, state.outageFrom, state.outageTo);
  }

  function buildOutagesTxt(data) {
    const pad = (v, n) => {
      let s = String(v == null ? '' : v);
      if (s.length > n) s = s.slice(0, Math.max(0, n - 1)) + '…';
      return s.padEnd(n, ' ');
    };
    const when = new Date(data.generatedMs).toLocaleString('pt-BR');
    const t = data.totals;
    const lines = [
      'MONITOR DE UNIDADES — RELATÓRIO DE QUEDAS E DISPONIBILIDADE',
      '='.repeat(90),
      `Gerado em: ${when}`,
      `Período: ${outagePeriodLabel(data)}`,
    ];
    if (data.unitName) lines.push(`Unidade: ${data.unitName}`);
    if (data.categoryLabel) lines.push(`Bloco: ${data.categoryLabel}`);
    if (data.since) lines.push(`De: ${new Date(data.since).toLocaleString('pt-BR')}`);
    if (data.until) lines.push(`Até: ${new Date(data.until).toLocaleString('pt-BR')}`);
    lines.push(
      '',
      `Unidades no período: ${t.units}`,
      `Unidades que caíram: ${t.unitsWithFalls}`,
      `Quedas registradas: ${t.incidents}`,
      `Quedas em aberto agora: ${t.open}`,
      `Tempo somado fora do ar: ${fmtDur(t.downMs)}`,
      `Tempo online: ${fmtPct(t.uptimePct)} (${t.onlineChecks} de ${t.checks} verificações)`,
      '',
      'Cada queda é contada por IP monitorado. Uma unidade com vários IPs pode',
      'ter mais de uma queda registrada no mesmo horário.',
      '',
    );
    if (!data.items.length) {
      lines.push(
        'NENHUMA QUEDA REGISTRADA NO PERÍODO — TODAS AS UNIDADES FICARAM ONLINE.',
        '',
      );
    } else {
      lines.push(
        pad('UNIDADE', 36) + pad('QUEDAS', 8) + pad('ABERTAS', 9) + pad('FORA DO AR', 14) + 'ONLINE',
        '-'.repeat(90),
      );
    }
    for (const u of data.items) {
      lines.push(pad(u.name, 36) + pad(u.count, 8) + pad(u.open, 9) + pad(fmtDur(u.downMs), 14) + fmtPct(u.uptimePct));
      for (const ip of u.ips) {
        const label = `${ip.ip}:${ip.port}${ip.label ? ` (${ip.label})` : ''}`;
        lines.push('   ' + pad(label, 32) + pad(ip.count, 8) + pad(ip.open, 9) + pad(fmtDur(ip.downMs), 14) + fmtPct(ip.uptimePct));
      }
      if (u.events && u.events.length) {
        lines.push('   Quedas (início -> fim / duração):');
        for (const ev of u.events) {
          const name = `${ev.ip}:${ev.port}${ev.label ? ` (${ev.label})` : ''}`;
          const fim = ev.open ? 'em aberto' : new Date(ev.endedMs).toLocaleString('pt-BR');
          lines.push(`     ${fmtDateTime(ev.startedMs)} -> ${fim}  ${fmtDur(ev.durationMs)}  ${name}`);
        }
        if (u.eventsTruncated) lines.push(`     ... e mais ${u.eventsTotal - u.events.length} queda(s).`);
      }
    }
    if (t.quietUnits) {
      lines.push(
        '',
        `Unidades sem quedas no período: ${t.quietUnits}` +
          (t.quietUptimePct != null ? ` (${fmtPct(t.quietUptimePct)} online)` : ''),
      );
    }
    lines.push('', `Relatório gerado em ${when} — Monitor de Unidades`);
    return lines.join('\r\n');
  }

  function downloadOutagesTxt() {
    const data = state.outageReport;
    if (!data) { toast('Gere o relatório primeiro.', 'warn'); return; }
    const text = buildOutagesTxt(data);
    const blob = new Blob(['\uFEFF' + text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const d = new Date(data.generatedMs);
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const slugSource = data.unitName || data.categoryLabel || '';
    const slug = slugSource
      ? slugSource.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40)
      : '';
    const a = document.createElement('a');
    a.href = url;
    a.download = `relatorio-quedas${slug ? '-' + slug : ''}-${stamp}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('TXT do relatório de quedas baixado.', 'ok');
  }

  function maybeShowDigest() {
    if (!state.serverMode) return;
    const now = new Date();
    if (now.getHours() < 17) return;
    const key = 'monitor-digest-' + localDateKey(now);
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
    } catch (_) { /* sem localStorage, mostra mesmo assim */ }
    if (!state.report) { loadDailyReport().then(openDigest); return; }
    openDigest();
  }

      return {
        localDateKey, loadDailyReport, updateDownBadge, fmtDur, openDigest,
        fmtDate, fmtDateTime, fmtPct, toIsoDate, outagePeriodLabel,
        renderOutages, loadOutages, updateOutageHeader, openOutages,
        buildOutagesTxt, downloadOutagesTxt, maybeShowDigest,
      };
    },
  });
})();

/* ===== app/report.js ===== */
/* =========================================================================
   Relatório de disponibilidade — lógica
   ========================================================================= */
(() => {
  'use strict';

  /* Só inicializa na página de relatório (o arquivo também é carregado no painel). */
  if (typeof document === 'undefined' || !document.querySelector('#rpSummary')) return;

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
