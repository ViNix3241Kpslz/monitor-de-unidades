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
      toast('Servidor offline: não foi possível verificar. Ligue o servidor (scripts\\windows\\iniciar-servidor.bat).', 'warn', 6000);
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
