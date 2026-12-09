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
