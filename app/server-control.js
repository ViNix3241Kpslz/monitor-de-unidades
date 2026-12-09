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
