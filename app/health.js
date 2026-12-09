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
