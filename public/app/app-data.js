/* ============================================================
   Monitor de Unidades — Persistência e leitura do banco
   ------------------------------------------------------------
   Extraído de app.js para manter cada arquivo abaixo de 500 linhas.
   Reúne localStorage, API do servidor, histórico e fila de amostras.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorAppData = Object.freeze({
    create(deps) {
      const {
        state, API_BASE, STORAGE_KEY, DEFAULT_SETTINGS, fetchWithTimeout, apiJson,
        applyCategories, getLabel, fallbackCategoryKey, flattenUnits, mapServerUnit,
        adoptStatuses, render, toast, canEdit, uid, norm,
        getServerControl, refreshServerControl, refreshHealth, loadDailyReport,
        maybeShowDigest,
      } = deps;

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        settings: state.settings,
        lastScan: state.lastScan,
      }));
    } catch (e) { console.warn('Falha ao salvar no localStorage', e); }
  }

  /* ------------------------ Banco de dados (API) ----------------------- */
  function setDbBadge(kind) {
    const el = $('#dbBadge');
    if (!el) return;
    el.hidden = false;
    el.classList.remove('ok', 'readonly', 'off');
    if (kind === 'ok') {
      el.classList.add('ok');
      el.textContent = '💾 Banco conectado';
      el.href = `${API_BASE}/admin.html`;
      el.target = '_blank';
      el.rel = 'noopener';
      const info = state.serverInfo;
      el.title = info
        ? `Banco conectado · ${info.units ?? info.items ?? 0} unidade(s) · ${info.targets ?? 0} IP(s)${info.dbMode && info.dbMode !== 'arquivo' ? ` · modo ${info.dbMode}` : ''}. Clique para abrir o painel administrativo.`
        : 'Os dados estão salvos no banco de dados. Clique para abrir o painel administrativo.';
    } else if (kind === 'readonly') {
      el.classList.add('readonly');
      el.textContent = '🔒 Banco: somente leitura';
      el.href = `${API_BASE}/admin.html`;
      el.target = '_blank';
      el.rel = 'noopener';
      el.title = 'O administrador bloqueou a gravação pelo painel. As alterações não serão gravadas no banco.';
    } else {
      el.classList.add('off');
      el.textContent = '📴 Servidor offline';
      el.removeAttribute('href');
      el.title = 'Servidor do banco não encontrado. Abra o atalho scripts\\windows\\iniciar-servidor.bat nesta pasta para ligar o servidor e o banco.';
    }
    if (!canEdit()) {
      el.removeAttribute('href');
      el.removeAttribute('target');
      el.removeAttribute('rel');
      el.style.cursor = 'default';
      el.title = kind === 'ok'
        ? 'Os dados estão salvos no banco. Alterações exigem o perfil Admin.'
        : el.title;
    }
  }

  async function detectServer(attempt = 0) {
    try {
      const res = await fetchWithTimeout(`${API_BASE}/api/status`, { cache: 'no-store' }, 2500);
      if (!res.ok) throw new Error('sem servidor');
      const data = await res.json();
      if (!data || !data.ok) throw new Error('resposta inválida');
      state.serverMode = true;
      state.serverSampler = !!data.sampler;
      state.serverInfo = data;
      if (data.supervisor === false) getServerControl().disable();
      setDbBadge('ok');
      refreshServerControl();
      await loadFromServer();
      if (!state.historyTimer) state.historyTimer = setInterval(loadHistory, 5 * 60 * 1000);
      if (!state.healthTimer) {
        state.healthTimer = setInterval(() => {
          if (state.serverMode) refreshHealth();
        }, 30000);
      }
      loadHistory();
      loadDailyReport();
      if (!state.reportTimer) {
        state.reportTimer = setInterval(loadDailyReport, 5 * 60 * 1000);
        setInterval(maybeShowDigest, 60 * 1000);
      }
    } catch (_) {
      state.serverMode = false;
      state.serverInfo = null;
      setDbBadge('off');
      // O servidor pode estar subindo (ou ser ligado depois): tenta por ~1 minuto.
      if (attempt < 20) setTimeout(() => detectServer(attempt + 1), 3000);
    }
  }

  async function loadFromServer() {
    const fetchCategories = async () => {
      try {
        const res = await fetchWithTimeout(`${API_BASE}/api/categories`, { cache: 'no-store' }, 3500);
        if (!res.ok) return;
        const data = await res.json();
        if (data && Array.isArray(data.items)) applyCategories(data.items);
      } catch (_) { /* mantém as abas locais */ }
    };
    const fetchUnits = async () => {
      const res = await fetchWithTimeout(`${API_BASE}/api/ips`, { cache: 'no-store' }, 3500);
      if (!res.ok) throw new Error('falha ao ler o banco');
      const data = await res.json();
      return (Array.isArray(data.items) ? data.items : []).map(mapServerUnit);
    };

    await fetchCategories();
    // Banco vazio (primeiro uso): envia as unidades deste navegador.
    let units = await fetchUnits();
    if (!units.length && state.units.length) {
      const items = state.units.map(u => ({
        name: u.name, category: u.category, note: u.note || '',
        phone: u.phone || '', address: u.address || '',
        ips: (u.ips || []).map(t => ({ ip: t.ip, port: t.port, label: t.label || '', probe: t.probe || '' })),
      }));
      try {
        const r = await apiJson('/api/ips/import', {
          method: 'POST', body: JSON.stringify({ items, mode: 'merge' }),
        }, 20000);
        if (r.unitsAdded) {
          units = await fetchUnits();
          toast('As unidades deste navegador foram enviadas para o banco de dados.', 'ok', 5000);
        }
      } catch (e) {
        toast('Banco vazio e não foi possível enviar as unidades locais: ' + e.message, 'warn', 6000);
      }
    }

    if (units.length) {
      adoptStatuses(units);
      state.units = units;
      flattenUnits();
      state.syncing = true;
      try { save(); } finally { state.syncing = false; }
      render();
    }
    setDbBadge('ok');
  }

  /* --------------------- Histórico de disponibilidade ------------------- */
  function queueSample(item) {
    if (!state.serverMode || state.serverReadOnly) return;
    // Se o servidor já coleta sozinho, não duplica amostras
    if (state.serverSampler) return;
    state.sampleQueue.push({
      id: item.id,
      online: item.status === 'online',
      ms: item.ms ?? null,
      loss: item.loss != null ? item.loss : null,
      via: item.via || null,
    });
    if (state.sampleQueue.length >= 500) { flushSamples(); return; }
    clearTimeout(state.sampleTimer);
    state.sampleTimer = setTimeout(flushSamples, 1500);
  }

  async function flushSamples() {
    if (!state.sampleQueue.length) return;
    const batch = state.sampleQueue.splice(0, 500);
    try {
      await fetch(`${API_BASE}/api/checks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ samples: batch }),
      });
      setTimeout(loadHistory, 700);
    } catch (_) { /* histórico é opcional: não atrapalha o monitoramento */ }
  }

  async function loadHistory() {
    if (!state.serverMode) return;
    try {
      const res = await fetchWithTimeout(`${API_BASE}/api/history?hours=24&buckets=48`, { cache: 'no-store' }, 2500);
      if (!res.ok) return;
      const data = await res.json();
      const map = {};
      (data.items || []).forEach(h => { map[h.id] = h; });
      state.uptime = map;
      state.historyData = data;
      render();
    } catch (_) { /* silencioso */ }
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (Array.isArray(data.categories)) applyCategories(data.categories);
      if (Array.isArray(data.units)) {
        state.units = data.units.map(u => ({
          id: u.id || uid(),
          name: u.name || 'Sem nome',
          category: getLabel(u.category) ? u.category : fallbackCategoryKey(),
          note: u.note || '',
          phone: u.phone || '',
          address: u.address || '',
          ips: (Array.isArray(u.ips) ? u.ips : []).map(t => ({
            id: t.id || uid(),
            ip: t.ip || '',
            port: Number(t.port) || state.settings.port,
            label: t.label || '',
            probe: t.probe || '',
            status: 'unknown', ms: null, loss: null, via: null,
            lastCheck: null, lastChange: null,
          })),
        })).filter(u => u.ips.length || u.name);
      } else if (Array.isArray(data.items)) {
        // Migração do formato antigo (um IP por linha) para unidades.
        const byUnit = new Map();
        data.items.forEach(i => {
          const name = i.name || 'Sem nome';
          const category = getLabel(i.category) ? i.category : fallbackCategoryKey();
          const key = `${category}|${norm(name)}`;
          let unit = byUnit.get(key);
          if (!unit) {
            unit = {
              id: i.unitId || uid(), name, category,
              note: i.note || '', phone: i.phone || '', address: i.address || '', ips: [],
            };
            byUnit.set(key, unit);
          }
          if (i.ip) {
            unit.ips.push({
              id: i.id || uid(), ip: i.ip,
              port: Number(i.port) || state.settings.port,
              label: i.label || '',
              probe: i.probe || '',
              status: 'unknown', ms: null, loss: null, via: null,
              lastCheck: null, lastChange: null,
            });
          }
        });
        state.units = [...byUnit.values()];
      }
      flattenUnits();
      if (data.settings) state.settings = { ...DEFAULT_SETTINGS, ...data.settings };
      if (!['auto', 'icmp', 'smtp', 'tcp'].includes(state.settings.mode)) state.settings.mode = 'auto';
      state.lastScan = data.lastScan || null;
    } catch (e) { console.warn('Falha ao carregar dados salvos', e); }
  }
      return {
        save, setDbBadge, detectServer, loadFromServer, queueSample,
        flushSamples, loadHistory, load,
      };
    },
  });
})();
