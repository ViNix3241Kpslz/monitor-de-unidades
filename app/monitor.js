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

/* ===== app/server-control.js ===== */
/* ============================================================
   Monitor de Unidades — Controle do servidor
   ------------------------------------------------------------
   Extraído de app.js. Fala com o supervisor local (porta 8788)
   para ligar, desligar e reiniciar o servidor. No Docker o
   controle é desativado.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorServerControl = Object.freeze({
    create(deps) {
      const {
        state, API_BASE, $, toast, allowEdit, showModal,
        setDbBadge, updateDownBadge, initialUrl,
      } = deps;
      let enabled = true;
      let url = initialUrl || '';

      function disable() {
        enabled = false;
        url = '';
        const btn = $('#btnServer');
        if (btn) btn.hidden = true;
        const ind = $('#srvIndicator');
        if (ind) ind.hidden = true;
        const info = $('#srvLogLink');
        if (info) info.hidden = true;
      }

      function getUrl() { return url; }
      function isEnabled() { return enabled && !!url; }


  /* ------------------------- Controle do servidor ---------------------- */
  async function supervisorFetch(path, options = {}) {
    if (!url) throw new Error('controle local indisponível');
    const res = await fetch(url + path, { ...options, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function updateServerModal(s) {
    const dot = $('#srvDot');
    if (!dot) return;
    const start = $('#btnSrvStart'), stop = $('#btnSrvStop'), restart = $('#btnSrvRestart');

    if (!s) {
      dot.className = 'srv-dot off';
      $('#srvStatus').textContent = 'Controle indisponível';
      $('#srvInfo').textContent = 'Inicie pelo atalho iniciar-servidor.bat (supervisor).';
      start.disabled = true; stop.disabled = true; restart.disabled = true;
      return;
    }
    dot.className = 'srv-dot ' + (s.running ? 'on' : 'off');
    $('#srvStatus').textContent = s.running ? 'Servidor em execução' : 'Servidor desligado';
    const up = s.uptime ? (s.uptime < 60 ? `${s.uptime}s` : `${Math.floor(s.uptime / 60)}min`) : '—';
    $('#srvInfo').textContent = s.running
      ? `pid ${s.pid} · porta ${s.serverPort} · no ar há ${up}${s.restarts ? ` · ${s.restarts} reinício(s)` : ''}`
      : 'Use Ligar para subir de novo (os dados do navegador continuam aqui).';
    start.disabled = !!s.running;
    stop.disabled = !s.running;
    restart.disabled = !s.running;
  }

  async function refreshServerControl() {
    if (!isEnabled()) return null;
    const ind = $('#srvIndicator');
    try {
      const s = await supervisorFetch('/status');
      state.supervisorOk = true;
      if (ind) { ind.classList.remove('off'); ind.classList.toggle('on', !!s.running); }
      updateServerModal(s);
      return s;
    } catch (_) {
      state.supervisorOk = false;
      if (ind) { ind.classList.add('off'); ind.classList.remove('on'); }
      updateServerModal(null);
      return null;
    }
  }

  async function serverAction(path) {
    try {
      return await supervisorFetch(path, { method: 'POST' });
    } catch (e) {
      toast('Não foi possível falar com o supervisor do servidor.', 'err', 5000);
      return null;
    }
  }

  function openServerModal() {
    if (!allowEdit('controlar o servidor')) return;
    if (!isEnabled()) {
      toast('No Docker o servidor é controlado pelo Docker (docker compose restart).', 'warn', 6000);
      return;
    }
    showModal('modalServer');
    refreshServerControl();
    clearInterval(state.serverPoll);
    state.serverPoll = setInterval(() => {
      if ($('#modalServer').hidden) { clearInterval(state.serverPoll); return; }
      refreshServerControl();
    }, 2500);
  }

  async function waitServerUp(maxMs = 9000) {
    const started = Date.now();
    while (Date.now() - started < maxMs) {
      await new Promise(r => setTimeout(r, 600));
      try {
        const r = await fetch(`${API_BASE}/api/status`, { cache: 'no-store' });
        if (r.ok) return true;
      } catch (_) { /* ainda subindo */ }
    }
    return false;
  }

  async function stopServerFromPanel() {
    if (!confirm('Desligar o servidor?\n\nO painel continua aberto e os dados ficam no navegador. Você pode ligar de novo por aqui.')) return;
    const r = await serverAction('/stop');
    if (!r) return;
    state.serverMode = false;
    setDbBadge('off');
    updateDownBadge();
    toast('Servidor desligado.', 'warn');
    refreshServerControl();
  }

  async function startServerFromPanel() {
    const before = await refreshServerControl();
    if (before && before.running) { toast('O servidor já está rodando.', 'ok'); return; }
    await serverAction('/start');
    toast('Ligando o servidor…', 'ok');
    const ok = await waitServerUp();
    if (ok) {
      toast('Servidor no ar. Recarregando o painel…', 'ok');
      setTimeout(() => location.reload(), 700);
    } else {
      toast('O servidor não respondeu. Veja o log no supervisor do servidor.', 'err', 6000);
      refreshServerControl();
    }
  }

  async function restartServerFromPanel() {
    if (!confirm('Reiniciar o servidor? O painel será recarregado em seguida.')) return;
    await serverAction('/restart');
    toast('Reiniciando…', 'ok');
    const ok = await waitServerUp();
    if (ok) setTimeout(() => location.reload(), 700);
    else { toast('O servidor não voltou. Veja o log no supervisor do servidor.', 'err', 6000); refreshServerControl(); }
  }

      return {
        disable, getUrl, isEnabled,
        refreshServerControl, openServerModal,
        startServerFromPanel, stopServerFromPanel, restartServerFromPanel,
      };
    },
  });
})();

/* ===== app/health.js ===== */
/* ============================================================
   Monitor de Unidades — Saúde e estatísticas
   ------------------------------------------------------------
   Extraído de app.js. Desenha o gráfico de latência, os cartões
   de saúde do servidor e os números do topo. Só lê o estado.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorHealth = Object.freeze({
    create(deps) {
      const { state, $, isPublicIp, fmtClock, fmtTime } = deps;

  function renderHealthChart() {
    const box = $('#healthChart');
    if (!box) return;
    const data = state.historyData;
    const items = data && Array.isArray(data.items) ? data.items : [];
    const size = Math.min(64, Math.max(12, Number(data && data.buckets) || 48));
    const sums = new Array(size).fill(0);
    const nums = new Array(size).fill(0);
    items.forEach(h => {
      const arr = Array.isArray(h.msBuckets) ? h.msBuckets : [];
      arr.forEach((v, i) => {
        if (i < size && v != null) { sums[i] += v; nums[i]++; }
      });
    });
    const avg = sums.map((v, i) => (nums[i] ? v / nums[i] : null));
    const values = avg.filter(v => v != null);
    if (!values.length) {
      box.innerHTML = '<span class="health-chart-empty">sem amostras</span>';
      return;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = Math.max(1, max - min);
    const W = 120, H = 24, pad = 2;
    let line = '';
    let area = '';
    let pen = false;
    let firstX = null, lastX = null;
    avg.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      const x = (i / (size - 1)) * W;
      const y = H - pad - ((v - min) / range) * (H - pad * 2);
      line += `${pen ? ' L' : ' M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      if (firstX == null) firstX = x;
      lastX = x;
      pen = true;
    });
    if (values.length === 1) {
      const y = (H - pad - ((values[0] - min) / range) * (H - pad * 2)).toFixed(1);
      line = `M${W - 10} ${y} L${W} ${y}`;
      firstX = lastX = null;
    } else if (firstX != null) {
      area = `${line} L${lastX.toFixed(1)} ${H} L${firstX.toFixed(1)} ${H} Z`;
    }
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <path class="area" d="${area.trim()}"/>
      <path class="line" d="${line.trim()}"/>
    </svg>`;
    box.title = `Latência média dos últimos ${data.hours || 24}h · agora ${Math.round(values[values.length - 1])} ms · pico ${Math.round(max)} ms`;
  }

  function renderHealth() {
    const dot = $('#agentIndicator');
    if (!dot) return;
    const info = state.serverInfo || {};
    const online = state.items.filter(i => i.status === 'online');
    const checked = state.items.filter(i => i.status === 'online' || i.status === 'offline').length;
    const withMs = online.filter(i => Number.isFinite(i.ms));
    const avg = withMs.length ? Math.round(withMs.reduce((a, i) => a + i.ms, 0) / withMs.length) : null;
    const lossValues = online.filter(i => i.loss != null).map(i => i.loss);
    const avgLoss = lossValues.length ? (lossValues.reduce((a, b) => a + b, 0) / lossValues.length) * 100 : null;

    const pingOk = state.serverMode;
    dot.className = 'agent-indicator ' + (pingOk ? 'ok' : 'fail');
    const label = $('#healthPingLabel');
    const sub = $('#healthPingSub');
    if (label) label.textContent = pingOk ? 'Ping do servidor ativo' : 'Servidor offline';
    if (sub) {
      sub.textContent = pingOk
        ? `v${info.version || '—'} · TCP + ICMP nativo · ${checked}/${state.items.length} verificados`
        : 'servidor offline — verificação indisponível';
    }

    const samplerDot = $('#healthSamplerDot');
    const sampler = $('#healthSampler');
    const samplerSub = $('#healthSamplerSub');
    if (samplerDot) samplerDot.className = 'health-dot ' + (info.sampler || state.settings.monitor ? 'ok' : 'idle');
    if (sampler) sampler.textContent = info.sampler ? 'Coleta automática' : 'Coleta pelo painel';
    if (samplerSub) {
      samplerSub.textContent = info.sampler
        ? `a cada ${info.samplerInterval || 120}s${info.samplerLast ? ` · última ${fmtClock(info.samplerLast)}` : ' · aguardando'}`
        : (state.settings.monitor ? `a cada ${state.settings.interval}s` : 'monitoramento pausado');
    }

    const lat = $('#healthLatency');
    const latSub = $('#healthLatencySub');
    const histMs = state.historyData && state.historyData.overallMs != null ? state.historyData.overallMs : null;
    if (lat) lat.textContent = avg != null ? `${avg} ms` : (histMs != null ? `${histMs} ms` : '—');
    if (latSub) {
      if (avgLoss != null) latSub.textContent = `perda média ${avgLoss.toFixed(1).replace('.', ',')}%`;
      else if (withMs.length) latSub.textContent = `${withMs.length} amostra(s)`;
      else if (histMs != null) latSub.textContent = 'média das últimas 24h';
      else latSub.textContent = 'sem amostras';
    }

    const inc = $('#healthIncidents');
    const incSub = $('#healthIncidentsSub');
    const open = state.report ? Number(state.report.openNow) || 0 : 0;
    if (inc) {
      if (!state.report) {
        inc.textContent = 'Carregando…';
        inc.classList.remove('health-bad');
      } else {
        inc.textContent = open ? `${open} em aberto` : 'Sem incidentes';
        inc.classList.toggle('health-bad', open > 0);
      }
    }
    if (incSub) {
      const down = state.report ? Number(state.report.today && state.report.today.count) || 0 : 0;
      incSub.textContent = state.report ? `${down} queda(s) hoje` : 'aguardando resumo';
    }
    renderHealthChart();
  }

  function renderStats() {
    const units = state.units.length;
    const total = state.items.length;
    const online = state.items.filter(i => i.status === 'online').length;
    const offline = state.items.filter(i => i.status === 'offline').length;
    const checked = online + offline;
    const publicCount = state.items.filter(i => isPublicIp(i.ip)).length;
    $('#statTotal').textContent = units;
    $('#statOnline').textContent = online;
    $('#statOffline').textContent = offline;
    $('#statRate').textContent = checked
      ? Math.round((online / checked) * 100) + '%'
      : (state.historyData && state.historyData.overall != null ? Math.round(state.historyData.overall) + '%' : '—');
    $('#statScan').textContent = fmtTime(state.lastScan);
    const statPublic = $('#statPublic');
    if (statPublic) statPublic.textContent = `${total} IP${total === 1 ? '' : 's'} · ${publicCount} público${publicCount === 1 ? '' : 's'}`;
    const onlineSub = $('#statOnlineSub');
    if (onlineSub) onlineSub.textContent = checked ? `${Math.round((online / checked) * 100)}% dos verificados` : 'aguardando';
    const offlineSub = $('#statOfflineSub');
    if (offlineSub) offlineSub.textContent = checked ? `${Math.round((offline / checked) * 100)}% dos verificados` : 'aguardando';
    const rateSub = $('#statRateSub');
    if (rateSub) rateSub.textContent = checked
      ? `${checked} verificação(ões)`
      : (state.historyData && state.historyData.overall != null ? 'histórico 24h' : 'sem histórico');
    const scanSub = $('#statScanSub');
    if (scanSub) scanSub.textContent = state.settings.monitor ? `próxima em até ${state.settings.interval}s` : 'manual';
    const withMs = state.items.filter(i => i.status === 'online' && Number.isFinite(i.ms));
    const avg = withMs.length ? Math.round(withMs.reduce((a, i) => a + i.ms, 0) / withMs.length) : null;
    const histMs = state.historyData && state.historyData.overallMs != null ? state.historyData.overallMs : null;
    $('#statLatency').textContent = avg != null ? `${avg} ms` : (histMs != null ? `${histMs} ms` : '—');
    const latSub = $('#statLatencySub');
    if (latSub) {
      const losses = state.items.filter(i => i.status === 'online' && i.loss != null).map(i => i.loss);
      const loss = losses.length ? (losses.reduce((a, b) => a + b, 0) / losses.length) * 100 : null;
      if (avg != null) latSub.textContent = loss != null ? `${loss.toFixed(1).replace('.', ',')}% de perda` : 'ping do servidor';
      else if (histMs != null) latSub.textContent = 'média das últimas 24h';
      else latSub.textContent = 'sem amostras';
    }
    const publicCountEl = $('#publicCount');
    if (publicCountEl) publicCountEl.textContent = String(publicCount);
    const filterBtn = $('#btnPublicFilter');
    if (filterBtn) {
      filterBtn.classList.toggle('active', state.publicOnly);
      filterBtn.setAttribute('aria-pressed', String(state.publicOnly));
      filterBtn.title = state.publicOnly
        ? 'Mostrando somente IPs públicos — clique para ver todos'
        : 'Mostrar somente IPs públicos (roteáveis na internet)';
    }
    renderHealth();
  }

      return { renderHealth, renderStats };
    },
  });
})();

/* ===== app/check.js ===== */
/* ============================================================
   Monitor de Unidades — Verificação
   ------------------------------------------------------------
   Extraído de app.js. Faz o ping pelo servidor em lotes, aplica os
   resultados, agenda a varredura automática e atualiza o progresso.
   O fetch com prazo vem de app/util.js.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorCheck = Object.freeze({
    create(deps) {
      const {
        state, API_BASE, $, toast, notify, beep, queueSample, save, render,
        renderHealth, loadHistory, loadDailyReport, fetchWithTimeout,
      } = deps;

  /* --------------------------- Monitoramento --------------------------- */
  function useServerPing() {
    return state.serverMode;
  }

  async function refreshHealth() {
    if (!state.serverMode) return;
    try {
      const res = await fetchWithTimeout(`${API_BASE}/api/status`, { cache: 'no-store' }, 2500);
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok) {
        state.serverInfo = data;
        state.serverSampler = !!data.sampler;
        renderHealth();
      }
    } catch (_) { /* mantém o último estado conhecido */ }
  }

  async function serverPing(targets, method) {
    const list = targets.map(t => ({
      ip: t.ip, port: t.port, timeout: t.timeout,
      ...(t.method ? { method: t.method } : {}),
    }));
    const wait = Math.min(120000, Math.max(25000, Math.ceil(list.length / 20) * 15000 + 5000));
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchWithTimeout(`${API_BASE}/api/ping`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ targets: list, method }),
        }, wait);
        if (!res.ok) {
          let msg = 'HTTP ' + res.status;
          try { const body = await res.json(); if (body && body.error) msg = body.error; } catch (_) { /* usa status */ }
          throw new Error(msg);
        }
        const data = await res.json();
        if (!data || !Array.isArray(data.results)) throw new Error('resposta inválida do servidor');
        return data.results;
      } catch (e) {
        lastError = e;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    throw lastError || new Error('falha no ping do servidor');
  }

  function updateScanProgress(done, total) {
    const track = $('#scanTrack'), fill = $('#scanFill'), label = $('#scanLabel');
    if (!track || !fill) return;
    if (!total) { track.hidden = true; return; }
    track.hidden = false;
    const pct = Math.min(100, Math.round((done / total) * 100));
    fill.style.width = pct + '%';
    if (label) label.textContent = done < total ? `${done}/${total} verificados` : 'Varredura concluída';
    if (done >= total) {
      setTimeout(() => { if (!state.checking) track.hidden = true; }, 1100);
    }
  }

  function applyResult(item, r) {
    const prev = item.status;
    item.status = r.online ? 'online' : 'offline';
    item.ms = r.online ? (r.ms ?? null) : null;
    item.loss = r.loss != null ? Number(r.loss) : (r.online ? 0 : 1);
    item.via = r.via || null;
    item.lastCheck = Date.now();
    if (prev !== item.status && (prev === 'online' || prev === 'offline')) {
      item.lastChange = Date.now();
      state.flash[item.id] = { kind: item.status, until: Date.now() + 1900 };
      const msg = `${item.name} (${item.ip}) ficou ${item.status === 'online' ? 'ONLINE' : 'OFFLINE'}`;
      toast(msg, item.status === 'online' ? 'ok' : 'err');
      notify(item.status === 'online' ? 'Unidade online' : 'Unidade offline', msg);
      beep(item.status === 'online' ? 'ok' : 'fail');
    }
    queueSample(item);
  }

  function updateCheckButton(active) {
    const btn = $('#btnCheckAll');
    if (!btn) return;
    btn.disabled = active;
    btn.innerHTML = active
      ? '<span class="spin">⟳</span> Verificando...'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg> Verificar agora';
  }

  async function checkAll() {
    if (state.checking) return;
    if (!state.items.length) { toast('Cadastre ou importe IPs antes de verificar.', 'warn'); return; }
    state.checking = true;
    document.body.classList.add('is-checking');
    state.checkProgress = { done: 0, total: state.items.length };
    updateCheckButton(true);
    updateScanProgress(0, state.items.length);
    state.items.forEach(i => { i.status = 'checking'; });
    render();

    const total = state.items.length;
    let done = 0;
    let serverOk = false;
    if (useServerPing()) {
      const method = state.settings.mode === 'icmp' ? 'icmp' : 'auto';
      try {
        for (let i = 0; i < state.items.length; i += 20) {
          const chunk = state.items.slice(i, i + 20);
          const results = await serverPing(
            chunk.map(it => ({ ip: it.ip, port: it.port, timeout: state.settings.timeout, method: it.probe || undefined })),
            method
          );
          chunk.forEach((item, idx) => {
            applyResult(item, results[idx] || { online: false, ms: null, loss: null, via: 'none' });
            done++;
          });
          state.checkProgress.done = done;
          updateScanProgress(done, total);
          render();
        }
        serverOk = true;
      } catch (e) {
        toast(`Ping do servidor indisponível (${e.message}).`, 'warn', 5000);
      }
    }

    if (!serverOk) {
      toast('Servidor offline: não foi possível verificar. Ligue o servidor (iniciar-servidor.bat).', 'warn', 6000);
      state.items.forEach(i => {
        if (i.status === 'checking') {
          i.status = 'unknown';
          i.ms = null; i.loss = null; i.via = null;
        }
      });
    }

    state.lastScan = Date.now();
    state.checking = false;
    document.body.classList.remove('is-checking');
    updateCheckButton(false);
    updateScanProgress(total, total);
    save();
    render();
    setTimeout(loadHistory, 1800);
    setTimeout(loadDailyReport, 2500);
  }

  async function checkOne(id) {
    const item = state.items.find(i => i.id === id);
    if (!item) return;
    item.status = 'checking';
    render();
    if (!useServerPing()) {
      item.status = 'unknown';
      toast('Servidor offline: não é possível verificar agora.', 'warn', 4000);
      render();
      return;
    }
    let r = null;
    try {
      const arr = await serverPing([{ ip: item.ip, port: item.port, timeout: state.settings.timeout, method: item.probe || undefined }],
        state.settings.mode === 'icmp' ? 'icmp' : 'auto');
      if (arr[0]) r = arr[0];
    } catch (err) {
      item.status = 'unknown';
      toast(`Ping do servidor indisponível: ${err.message}`, 'warn', 5000);
      render();
      return;
    }
    applyResult(item, r || { online: false, ms: null, loss: null, via: 'none' });
    state.lastScan = Date.now();
    save();
    render();
    setTimeout(loadHistory, 1800);
  }

  function restartTimer() {
    const token = ++state.timerToken;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    if (!state.settings.monitor) return;
    const schedule = () => {
      if (token !== state.timerToken) return;
      state.timer = setTimeout(async () => {
        if (token !== state.timerToken) return;
        if (!state.checking && state.items.length) {
          try { await checkAll(); } catch (_) { /* próxima rodada tenta de novo */ }
        }
        schedule();
      }, Math.max(5, state.settings.interval) * 1000);
    };
    schedule();
  }

      return {
        useServerPing, refreshHealth, serverPing, updateScanProgress,
        applyResult, updateCheckButton, checkAll, checkOne, restartTimer,
      };
    },
  });
})();

/* ===== app/events.js ===== */
/* ============================================================
   Monitor de Unidades — Eventos do painel
   ------------------------------------------------------------
   Extraído de app.js. Liga os cliques, teclado, arrastar-e-soltar,
   busca, configurações, modais e atalhos aos handlers do painel.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorEvents = Object.freeze({
    create(deps) {
      const {
        state, $, $$, toast, copyToClipboard, hideModal, showModal,
        allowEdit, canEdit, openImport, openExport, exportAll, doExport,
        handleFile, renderPreview, refreshPreviewCount, confirmImport, downloadTemplate,
        checkOne, checkAll, restartTimer, render, save,
        openOutages, loadOutages, toIsoDate, downloadOutagesTxt,
        openAdd, saveIp, addUnitIpRowMain, renderUnitIpsMain, deleteTarget, deleteUnit,
        openBaseModal, refreshBaseBanner, applyCaieirasBase,
        showUnitTip, hideUnitTip, openDigest, openServerModal,
        startServerFromPanel, stopServerFromPanel, restartServerFromPanel,
        setTheme, setDensity,
      } = deps;

      /* ----------------------------- Eventos ------------------------------- */
      function bindEvents() {
        // Board (delegação)
        $('#board').addEventListener('click', async (e) => {
          // Clique no endereço copia IP:porta
          const addrEl = e.target.closest('.ip-addr');
          if (addrEl && !e.target.closest('button')) {
            const text = addrEl.dataset.copy || addrEl.textContent.trim();
            const ok = await copyToClipboard(text);
            toast(ok ? `Endereço copiado: ${text}` : `Não foi possível copiar ${text}.`, ok ? 'ok' : 'warn', 2200);
            return;
          }

          const btn = e.target.closest('button[data-action]');
          if (!btn) return;
          const { action, cat, id } = btn.dataset;
          if (action === 'import') openImport(cat);
          else if (action === 'export') openExport(cat);
          else if (action === 'test') checkOne(id);
          else if (action === 'unit-report') openOutages(id, btn.dataset.name || '');
          else if (action === 'category-report') openOutages(null, '', cat, btn.dataset.label || '');
          else if (action === 'edit') openAdd(id);
          else if (action === 'delete-ip') deleteTarget(btn.dataset.unit, id);
          else if (action === 'delete-unit') deleteUnit(id);
          else if (action === 'add') openAdd(null, cat);
        });

        // Fechar modais
        $$('[data-close]').forEach(b => b.addEventListener('click', () => hideModal(b.dataset.close)));
        $$('.modal-backdrop').forEach(bd => bd.addEventListener('click', (e) => { if (e.target === bd) hideModal(bd.id); }));
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') $$('.modal-backdrop:not([hidden])').forEach(m => hideModal(m.id));
        });

        // Importação
        $('#btnGlobalImport').addEventListener('click', () => openImport());
        $('#btnGlobalExport').addEventListener('click', exportAll);
        $('#btnDoExport').addEventListener('click', doExport);
        $('#btnOutages').addEventListener('click', () => openOutages());
        $('#btnOutageAll').addEventListener('click', () => openOutages());
        $('#selOutagePeriod').addEventListener('change', e => {
          const v = e.target.value;
          if (v === 'custom') {
            $('#outageDates').hidden = false;
            if (!$('#inpOutageFrom').value) $('#inpOutageFrom').value = toIsoDate(new Date(Date.now() - 29 * 86400000));
            if (!$('#inpOutageTo').value) $('#inpOutageTo').value = toIsoDate(new Date());
            return; // espera o "Aplicar"
          }
          $('#outageDates').hidden = true;
          loadOutages(Number(v));
        });
        $('#btnOutageApply').addEventListener('click', () => {
          const from = $('#inpOutageFrom').value;
          const to = $('#inpOutageTo').value;
          if (!from && !to) { toast('Escolha a data inicial e/ou final.', 'warn'); return; }
          if (from && to && from > to) { toast('A data inicial precisa ser anterior à final.', 'warn'); return; }
          loadOutages(0, from, to);
        });
        $('#btnDownloadOutages').addEventListener('click', downloadOutagesTxt);
        const dz = $('#dropzone'), fi = $('#fileInput');
        dz.addEventListener('click', () => fi.click());
        fi.addEventListener('change', () => handleFile(fi.files[0]));
        ['dragenter','dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
        ['dragleave','drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
        dz.addEventListener('drop', e => handleFile(e.dataTransfer.files[0]));
        ['mapIp','mapName','mapCategory','mapPort','mapNote'].forEach(id => $('#' + id).addEventListener('change', renderPreview));
        $('#importTarget').addEventListener('change', renderPreview);
        $('#chkAuto').addEventListener('change', (e) => {
          $('#manualMap').hidden = e.target.checked;
          $('#autoHint').hidden = !e.target.checked;
          renderPreview();
        });
        $('#applyAllCat').addEventListener('change', (e) => {
          const val = e.target.value;
          if (!val) return;
          document.querySelectorAll('.pv-row:not([hidden]) .row-cat').forEach(sel => { sel.value = val; });
          e.target.value = '';
        });
        // Remover uma linha da prévia (antes de importar)
        $('#previewTable').addEventListener('click', (e) => {
          const del = e.target.closest('.pv-del');
          if (!del) return;
          const row = del.closest('.pv-row');
          if (!row || row.hidden) return;
          row.hidden = true;
          refreshPreviewCount();
          const name = row.querySelector('.row-name')?.value || row.querySelector('.row-ip')?.value || 'linha';
          toast(`"${name}" removido da importação.`, 'ok', 6000, {
            label: 'Desfazer',
            onClick: () => { row.hidden = false; refreshPreviewCount(); },
          });
        });
        $('#btnRestoreRows').addEventListener('click', () => {
          $$('#previewTable .pv-row').forEach(r => { r.hidden = false; });
          $('#btnRestoreRows').hidden = true;
          refreshPreviewCount();
        });
        $('#btnConfirmImport').addEventListener('click', confirmImport);
        $('#btnTemplate').addEventListener('click', downloadTemplate);
        $('#btnChangeFile').addEventListener('click', () => $('#fileInput').click());

        // Adicionar / editar / excluir unidade
        $('#btnAdd').addEventListener('click', () => openAdd());
        $('#btnSaveIp').addEventListener('click', saveIp);
        $('#btnAddIpMain').addEventListener('click', addUnitIpRowMain);
        $('#unitIpListMain').addEventListener('click', (e) => {
          const btn = e.target.closest('[data-remove-ip]');
          if (!btn) return;
          const row = btn.closest('.unit-ip-row');
          if (row) row.remove();
          if (!$('#unitIpListMain .unit-ip-row')) renderUnitIpsMain([]);
        });
        $('#btnDeleteFromModal').addEventListener('click', () => {
          const id = $('#editId').value;
          if (!id) return;
          hideModal('modalAdd');
          deleteUnit(id);
        });

        // Verificação
        $('#btnCheckAll').addEventListener('click', checkAll);

        // Controles
        $('#chkMonitor').addEventListener('change', e => {
          state.settings.monitor = e.target.checked;
          $('#monitorState').textContent = e.target.checked ? 'ATIVO' : 'PAUSADO';
          restartTimer(); save();
          toast(e.target.checked ? 'Monitoramento ativado.' : 'Monitoramento pausado.', e.target.checked ? 'ok' : 'warn');
        });
        $('#selInterval').addEventListener('change', e => { state.settings.interval = Number(e.target.value); restartTimer(); save(); });
        $('#selMode').addEventListener('change', e => { state.settings.mode = e.target.value; save(); toast('Método de verificação alterado.', 'ok'); });
        const clearSearch = (focus = true) => {
          const input = $('#txtSearch');
          if (input) { input.value = ''; if (focus) input.focus(); }
          state.search = '';
          render();
        };
        $('#txtSearch').addEventListener('input', e => { state.search = e.target.value; render(); });
        $('#txtSearch').addEventListener('keydown', e => {
          if (e.key === 'Escape' && e.target.value) { e.preventDefault(); clearSearch(); }
        });
        const clearSearchBtn1 = $('#btnClearSearch');
        if (clearSearchBtn1) clearSearchBtn1.addEventListener('click', () => clearSearch());
        const clearSearchBtn2 = $('#btnClearSearch2');
        if (clearSearchBtn2) clearSearchBtn2.addEventListener('click', () => clearSearch());

        // Filtro “só públicos” e base de Caieiras
        const publicFilter = $('#btnPublicFilter');
        if (publicFilter) publicFilter.addEventListener('click', () => {
          state.publicOnly = !state.publicOnly;
          render();
          toast(state.publicOnly ? 'Mostrando somente IPs públicos.' : 'Mostrando todos os IPs.', 'ok', 2400);
        });
        const btnBase = $('#btnBase');
        if (btnBase) btnBase.addEventListener('click', openBaseModal);
        const btnBannerBase = $('#btnBannerBase');
        if (btnBannerBase) btnBannerBase.addEventListener('click', openBaseModal);
        const btnDismissBase = $('#btnDismissBase');
        if (btnDismissBase) btnDismissBase.addEventListener('click', () => {
          try { localStorage.setItem('monitor-base-banner', '1'); } catch (_) {}
          refreshBaseBanner();
        });
        const btnApplyBase = $('#btnApplyBase');
        if (btnApplyBase) btnApplyBase.addEventListener('click', () => {
          const mode = document.querySelector('input[name="baseMode"]:checked')?.value || 'merge';
          applyCaieirasBase(mode);
        });
        const btnSettingsBase = $('#btnSettingsBase');
        if (btnSettingsBase) btnSettingsBase.addEventListener('click', () => {
          hideModal('modalSettings');
          openBaseModal();
        });

        // Tooltip do nome da unidade (mouse e teclado, sem sair do quadro)
        const boardEl = $('#board');
        boardEl.addEventListener('mouseover', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl) showUnitTip(nameEl);
        });
        boardEl.addEventListener('mouseout', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl && !nameEl.contains(e.relatedTarget)) hideUnitTip(130);
        });
        boardEl.addEventListener('focusin', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl) showUnitTip(nameEl);
        });
        boardEl.addEventListener('focusout', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl && !nameEl.contains(e.relatedTarget)) hideUnitTip(130);
        });
        window.addEventListener('resize', () => hideUnitTip());
        window.addEventListener('scroll', () => hideUnitTip(), true);
        document.addEventListener('pointerdown', (e) => {
          if (e.target.closest('.unit-name') || e.target.closest('.unit-tip')) return;
          hideUnitTip();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideUnitTip(); });

        // Configurações
        $('#btnSettings').addEventListener('click', () => {
          $('#cfgTimeout').value = state.settings.timeout;
          $('#cfgPort').value = state.settings.port;
          $('#cfgNotify').checked = state.settings.notify;
          $('#cfgSound').checked = state.settings.sound;
          showModal('modalSettings');
        });
        $('#btnSaveSettings').addEventListener('click', async () => {
          if (!allowEdit('alterar as configurações')) return;
          state.settings.timeout = Math.max(200, Number($('#cfgTimeout').value) || 1200);
          state.settings.port = Math.max(1, Number($('#cfgPort').value) || 80);
          state.settings.notify = $('#cfgNotify').checked;
          state.settings.sound = $('#cfgSound').checked;
          if (state.settings.notify && 'Notification' in window && Notification.permission === 'default') {
            await Notification.requestPermission();
          }
          save(); hideModal('modalSettings'); toast('Configurações salvas.', 'ok');
        });
        $('#btnClearAll').addEventListener('click', () => {
          if (!allowEdit('limpar os dados')) return;
          if (state.serverMode) {
            toast('No modo banco, use o painel administrativo para apagar os IPs.', 'warn', 6000);
            return;
          }
          if (!confirm('Tem certeza? Todas as unidades e o histórico local serão removidos.')) return;
          state.units = []; state.items = []; state.lastScan = null; save(); render();
          hideModal('modalSettings'); toast('Dados locais removidos.', 'warn');
        });

        // Tema / densidade / ajuda / agente
        $('#btnTheme').addEventListener('click', () => {
          setTheme(state.settings.theme === 'dark' ? 'light' : 'dark');
          save();
        });
        $('#btnDensity').addEventListener('click', () => {
          const compact = state.settings.density !== 'compact';
          setDensity(compact ? 'compact' : 'comfort');
          save();
          toast(compact ? 'Modo compacto — mais IPs visíveis por coluna.' : 'Modo confortável — observações e horários visíveis.', 'ok', 2200);
        });
        $('#btnHelp').addEventListener('click', () => showModal('modalHelp'));
        $('#btnAgentHelp').addEventListener('click', () => showModal('modalHelp'));
        const downBadge = $('#downBadge');
        if (downBadge) downBadge.addEventListener('click', openDigest);
        // Servidor (liga/desliga)
        $('#btnServer').addEventListener('click', openServerModal);
        $('#btnSrvStart').addEventListener('click', startServerFromPanel);
        $('#btnSrvStop').addEventListener('click', stopServerFromPanel);
        $('#btnSrvRestart').addEventListener('click', restartServerFromPanel);

        // Arrastar planilha para qualquer lugar
        document.addEventListener('dragover', e => { e.preventDefault(); });
        document.addEventListener('drop', e => {
          e.preventDefault();
          if (!canEdit()) return;
          const f = e.dataTransfer?.files?.[0];
          if (f && /\.(xlsx|xls|csv|ods|txt)$/i.test(f.name)) { openImport(); setTimeout(() => handleFile(f), 30); }
        });

        // Atalhos
        document.addEventListener('keydown', e => {
          const key = (e.key || '').toLowerCase();
          if (e.key === 'F5') { e.preventDefault(); checkAll(); return; }
          if ((e.ctrlKey || e.metaKey) && key === 'k') { e.preventDefault(); $('#txtSearch').focus(); return; }
          if (key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const tag = (document.activeElement && document.activeElement.tagName) || '';
            if (!/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) { e.preventDefault(); $('#txtSearch').focus(); return; }
          }
        });
      }

      return { bindEvents };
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

/* ===== app/tv.js ===== */
/* =========================================================================
   Modo TV — lógica
   ========================================================================= */
(() => {
  'use strict';

  /* Só inicializa no modo TV (o arquivo também é carregado no painel). */
  if (typeof document === 'undefined' || !document.querySelector('#tvBoard')) return;

  let CATS = [
    { key: 'ubs', label: 'UBS', icon: '🏥' },
    { key: 'escolas', label: 'Escolas', icon: '🎓' },
    { key: 'social', label: 'Social', icon: '🤝' },
    { key: 'sistemas', label: 'Sistemas', icon: '🖥️' },
    { key: 'switches', label: 'Switchs Gerenciáveis', icon: '🔀' },
  ];

  const $ = (s) => document.querySelector(s);
  const esc = window.MonitorUtil.esc;
  const pct = (v) => (v == null ? '—' : v.toFixed(1).replace('.', ',') + '%');
  const upClass = (v) => (v == null ? '' : v >= 99 ? 'good' : v >= 90 ? 'warn' : 'bad');

  let data = { items: [], report: null, overall: null, overallMs: null };
  let failCount = 0;

  function spark(buckets) {
    if (!Array.isArray(buckets)) return '';
    return buckets.map(v => {
      if (v == null) return '<i class="empty"></i>';
      const cls = v >= 90 ? '' : v >= 50 ? 'warn' : 'bad';
      return `<i class="${cls}" style="opacity:${(0.35 + (v / 100) * 0.65).toFixed(2)}"></i>`;
    }).join('');
  }

  function card(it) {
    const st = it.lastOnline === true ? 'online' : it.lastOnline === false ? 'offline' : 'unknown';
    const lat = st === 'online' ? (it.lastMs != null ? `${it.lastMs} ms` : 'ok') : st === 'offline' ? 'sem resposta' : 'aguardando';
    const loss = st === 'online' && it.lastLoss > 0 ? ` · ${String(it.lastLoss).replace('.', ',')}% perda` : '';
    return `
      <article class="tv-card ${st}">
        <div class="tv-card-top">
          <span class="tv-dot"></span>
          <h3 title="${esc(it.name)}">${esc(it.name)}</h3>
        </div>
        <div class="tv-ip">${esc(it.ip)}${it.port ? ':' + esc(it.port) : ''}</div>
        <div class="tv-meta">
          <span class="lat">${lat}${loss}</span>
          <span class="up ${upClass(it.uptime)}">${pct(it.uptime)}</span>
        </div>
        <div class="tv-spark">${spark(it.buckets)}</div>
      </article>`;
  }

  function render() {
    const items = data.items || [];
    const total = items.length;
    const online = items.filter(i => i.lastOnline === true).length;
    const offline = items.filter(i => i.lastOnline === false).length;
    const unknown = total - online - offline;

    $('#tvStats').innerHTML = `
      <div class="tv-stat online"><span>Online</span><strong>${online}</strong></div>
      <div class="tv-stat offline"><span>Offline</span><strong>${offline}</strong></div>
      <div class="tv-stat"><span>Disponibilidade 24h</span><strong>${data.overall != null ? pct(data.overall) : '—'}</strong></div>
      <div class="tv-stat"><span>Latência média</span><strong>${data.overallMs != null ? data.overallMs + ' ms' : '—'}</strong></div>
      <div class="tv-stat warn"><span>Quedas hoje</span><strong>${data.report ? data.report.today.count : '—'}</strong></div>
    `;

    const board = $('#tvBoard');
    if (!total) {
      board.innerHTML = `<div class="tv-col"><h2>Sem IPs</h2><p style="color:var(--text-2)">Cadastre unidades no painel principal.</p></div>`;
      return;
    }

    board.innerHTML = CATS.map(cat => {
      const list = items.filter(i => i.category === cat.key);
      if (!list.length) return '';
      list.sort((a, b) => (a.lastOnline === false ? 0 : 1) - (b.lastOnline === false ? 0 : 1) || a.name.localeCompare(b.name, 'pt-BR'));
      return `
        <section class="tv-col">
          <h2>${cat.icon} ${cat.label} <b>${list.length}</b></h2>
          ${list.map(card).join('')}
        </section>`;
    }).join('');

    if (unknown) {
      board.insertAdjacentHTML('beforeend', `<div class="tv-col"><h2>⏳ Aguardando <b>${unknown}</b></h2></div>`);
    }
  }

  async function load() {
    try {
      const [hist, rep, status, cats] = await Promise.all([
        fetch('/api/history?hours=24&buckets=32', { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/report/daily', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
        fetch('/api/status', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
        fetch('/api/categories', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
      ]);
      if (cats && Array.isArray(cats.items) && cats.items.length) {
        CATS = cats.items.map(c => ({ key: c.key, label: c.label, icon: c.icon || '📁' }));
      }
      data.items = hist.items || [];
      data.overall = hist.overall;
      data.overallMs = hist.overallMs;
      data.unitsTotal = hist.unitsTotal;
      data.targetsTotal = hist.targetsTotal;
      data.report = rep;
      if (status && status.app) $('#tvApp').textContent = status.app;

      failCount = 0;
      $('#tvFoot').classList.remove('warn');
      const units = data.unitsTotal != null ? data.unitsTotal : new Set(data.items.map(i => i.unitId)).size;
      $('#tvFoot').textContent = `Última atualização ${new Date().toLocaleTimeString('pt-BR')} · ${units} unidade(s) · ${data.items.length} IP(s)`;
      render();
    } catch (_) {
      failCount++;
      $('#tvFoot').classList.add('warn');
      $('#tvFoot').textContent = `Sem conexão com o servidor (tentativa ${failCount}) — exibindo os últimos dados`;
    }
  }

  function tickClock() {
    const now = new Date();
    $('#tvClock').textContent = now.toLocaleTimeString('pt-BR');
    $('#tvDate').textContent = now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  }

  function toggleFs() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'f') toggleFs();
  });
  $('#tvFs').addEventListener('click', toggleFs);

  tickClock();
  setInterval(tickClock, 1000);
  load();
  setInterval(load, 10000);
})();
