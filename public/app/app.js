/* ============================================================
   Monitor de Unidades — Aplicação
   ============================================================ */
(() => {
  'use strict';

  /* ----------------------------- Constantes ---------------------------- */
  const STORAGE_KEY = 'monitor-unidades-v1';
  // O painel é servido sempre pelo próprio servidor; não há mais modo file://.
  const API_BASE = '';
  const IS_LOCAL_HOST = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(location.hostname);
  // O supervisor só existe na máquina que roda o servidor.
  // No Docker o servidor informa supervisor:false e o controle local é escondido.

  /* Abrir o HTML por duplo clique (file://) não tem acesso ao banco. Em vez de
     parecer que o painel "quebrou", mostramos como abrir corretamente. */
  if (location.protocol === 'file:') {
    document.body.innerHTML = `
      <div style="font-family:system-ui,Segoe UI,sans-serif;max-width:560px;margin:12vh auto;padding:28px;border:1px solid #d8dee9;border-radius:14px;line-height:1.55">
        <h1 style="margin:0 0 10px;font-size:22px">Abra o painel pelo servidor</h1>
        <p style="margin:0 0 12px">Este arquivo não funciona com duplo clique: os dados ficam no banco do servidor.</p>
        <p style="margin:0 0 12px">Inicie pelo atalho <b>scripts\\windows\\iniciar-servidor.bat</b> e acesse
          <a href="http://127.0.0.1:8787/">http://127.0.0.1:8787/</a>.</p>
        <p style="margin:0;color:#5b667a;font-size:14px">Se o servidor já está ligado, use o endereço acima no navegador.</p>
      </div>`;
    return;
  }

  const DEFAULT_CATEGORIES = [
    { key: 'ubs',       label: 'UBS',                  icon: '🏥' },
    { key: 'escolas',   label: 'Escolas',              icon: '🎓' },
    { key: 'social',    label: 'Social',               icon: '🤝' },
    { key: 'sistemas',  label: 'Sistemas',             icon: '🖥️' },
    { key: 'switches',  label: 'Switchs Gerenciáveis', icon: '🔀' },
  ];
  /* A lista pode vir do servidor (abas criadas pelo admin). */
  let CATEGORIES = DEFAULT_CATEGORIES.slice();
  let CAT_LABEL = Object.fromEntries(CATEGORIES.map(c => [c.key, c.label]));
  /* Protocolo por IP: vazio = automático (TCP e, se falhar, ICMP). */
  const PROBE_LABEL = { '': 'Automático', tcp: 'TCP', icmp: 'ICMP', smtp: 'SMTP' };

  const DEFAULT_SETTINGS = {
    monitor: true,
    interval: 30,
    mode: 'auto',
    timeout: 1200,
    port: 80,
    notify: false,
    sound: false,
    theme: 'light',
    density: 'comfort',
  };

  /* ------------------------------- Estado ------------------------------ */
  const state = {
    units: [],
    items: [],
    categories: DEFAULT_CATEGORIES.slice(),
    settings: { ...DEFAULT_SETTINGS },
    checking: false,
    checkProgress: { done: 0, total: 0 },
    flash: {},
    lastScan: null,
    search: '',
    publicOnly: false,
    importData: null,
    importForcedCat: null,
    exportCat: null,
    timer: null,
    timerToken: 0,
    dirty: false,
    undoStack: [],
    lastCategory: 'ubs',
    serverMode: false,
    serverReadOnly: false,
    serverSampler: false,
    serverInfo: null,
    syncing: false,
    uptime: {},
    historyData: null,
    sampleQueue: [],
    sampleTimer: null,
    historyTimer: null,
    healthTimer: null,
    report: null,
    reportTimer: null,
    outageReport: null,
    outageDays: 0,
    outageFrom: '',
    outageTo: '',
    outageUnit: null,
    outageUnitName: '',
    outageCategory: null,
    outageCategoryLabel: '',
    outageReq: 0,
    supervisorOk: false,
    serverPoll: null,
  };

  /* ------------------------------- Utilitários ------------------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const uid = () => 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const esc = window.MonitorUtil.esc;
  const fetchWithTimeout = window.MonitorUtil.fetchWithTimeout;
  const isPublicIp = window.MonitorUtil.isPublicIp;
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const digitsOf = (s) => String(s ?? '').replace(/\D+/g, '');

  /* --------------------------- Perfil de acesso ------------------------ */
  const auth = window.MonitorAuth || null;
  const canEdit = () => !auth || auth.isAdmin();
  function allowEdit(action = 'alterar dados') {
    if (canEdit()) return true;
    toast(`Perfil de teste: somente visualização — não é possível ${action}.`, 'warn', 3800);
    return false;
  }

  /* ------------------------- Abas dinâmicas ---------------------------- */
  function refreshCategorySelects() {
    const catOpts = CATEGORIES.map(c => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('');
    const fld = $('#fldCategory');
    if (fld) {
      const v = fld.value;
      fld.innerHTML = catOpts;
      if (v && CAT_LABEL[v]) fld.value = v;
    }
    const tgt = $('#importTarget');
    if (tgt) {
      const v = tgt.value;
      tgt.innerHTML = '<option value="">Detectar pela planilha / nome</option>' + catOpts;
      if (v && CAT_LABEL[v]) tgt.value = v;
    }
    const all = $('#applyAllCat');
    if (all) {
      const v = all.value;
      all.innerHTML = '<option value="">— escolha —</option>' + catOpts;
      if (v && CAT_LABEL[v]) all.value = v;
    }
  }

  function applyCategories(list, opts = {}) {
    if (!Array.isArray(list) || !list.length) return false;
    const seen = new Set();
    const clean = [];
    list.forEach(c => {
      if (!c || typeof c.key !== 'string') return;
      const key = c.key.trim();
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key) || seen.has(key)) return;
      seen.add(key);
      const label = String(c.label || key).trim() || key;
      clean.push({ key, label, icon: String(c.icon || '📁').trim() || '📁' });
    });
    if (!clean.length) return false;
    CATEGORIES = clean;
    CAT_LABEL = Object.fromEntries(clean.map(c => [c.key, c.label]));
    state.categories = clean;
    if (state.lastCategory && !CAT_LABEL[state.lastCategory]) state.lastCategory = clean[0].key;
    refreshCategorySelects();
    if (opts.persist) save();
    return true;
  }

  /* Porta padrão por protocolo (o campo de porta não aparece mais na tela). */
  function defaultPortForProbe(probe) {
    return probe === 'smtp' ? 25 : 80;
  }
  function fallbackCategoryKey() {
    return CAT_LABEL['sistemas'] ? 'sistemas' : (CATEGORIES[0] ? CATEGORIES[0].key : 'sistemas');
  }
  function addrText(t) {
    const ip = String((t && t.ip) || '');
    const dflt = defaultPortForProbe(t && t.probe);
    const port = Number(t && t.port) || dflt;
    return port === dflt ? ip : `${ip}:${port}`;
  }

  /* ----------------------- Unidades x IPs ------------------------------ */
  function unitById(id) {
    return state.units.find(u => u.id === id) || null;
  }
  function targetById(id) {
    return state.items.find(t => t.id === id) || null;
  }
  function mapServerUnit(u) {
    const ips = Array.isArray(u.ips) ? u.ips : [];
    return {
      id: u.id,
      name: u.name || 'Sem nome',
      category: CAT_LABEL[u.category] ? u.category : fallbackCategoryKey(),
      note: u.note || '',
      phone: u.phone || '',
      address: u.address || '',
      createdAt: u.createdAt || null,
      updatedAt: u.updatedAt || null,
      ips: ips.map(t => ({
        id: t.id,
        ip: t.ip || '',
        port: Number(t.port) || state.settings.port,
        label: t.label || '',
        probe: t.probe || '',
        status: 'unknown', ms: null, loss: null, via: null,
        lastCheck: null, lastChange: null,
      })),
    };
  }

  // Mantém os status já verificados ao recarregar a lista do servidor.
  function adoptStatuses(units) {
    const prev = new Map(state.items.map(t => [t.id, t]));
    units.forEach(u => u.ips.forEach(t => {
      const p = prev.get(t.id);
      if (!p) return;
      t.status = p.status || 'unknown';
      t.ms = p.ms ?? null;
      t.loss = p.loss ?? null;
      t.via = p.via ?? null;
      t.lastCheck = p.lastCheck ?? null;
      t.lastChange = p.lastChange ?? null;
    }));
  }

  // state.items é a visão "achatada" dos IPs (usada pelo ping, histórico e
  // exportação). Cada objeto é o mesmo de unit.ips, então o status reflete
  // automaticamente no card da unidade.
  function flattenUnits() {
    state.items = [];
    state.units.forEach(u => {
      u.ips.forEach(t => {
        t.unitId = u.id;
        t.name = u.name;
        t.category = u.category;
        t.phone = u.phone;
        t.address = u.address;
        t.note = u.note;
        state.items.push(t);
      });
    });
  }

  async function apiJson(path, options = {}, timeout = 10000) {
    const res = await fetchWithTimeout(`${API_BASE}${path}`, {
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    }, timeout);
    let data = null;
    try { data = await res.json(); } catch (_) { /* resposta sem JSON */ }
    if (res.status === 403) {
      state.serverReadOnly = true;
      setDbBadge('readonly');
    }
    if (!res.ok || (data && data.ok === false)) {
      throw new Error((data && data.error) || `Falha na operação (HTTP ${res.status}).`);
    }
    return data || { ok: true };
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
  function fmtClock(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('pt-BR');
  }

  /* ---------------------- Módulos extraídos ---------------------------- */
  let renderStats = () => {};
  let refreshBaseBanner = () => {};
  let hideUnitTip = () => {};
  const appView = window.MonitorAppView.create({
    getState: () => state,
    getCategories: () => CATEGORIES,
    getLabel: key => CAT_LABEL[key],
    $, $$, esc, norm, digitsOf, canEdit, isPublicIp, fmtTime, addrText,
    hideUnitTip: (...a) => hideUnitTip(...a),
    renderStats: (...a) => renderStats(...a),
    refreshBaseBanner: (...a) => refreshBaseBanner(...a),
  });
  const render = appView.render;


  /* ----------------------------- Interface ----------------------------- */
  const ui = window.MonitorUI.create({ state, $, $$, esc });
  const { toast, beep, notify, copyToClipboard, showModal, hideModal } = ui;

  const appData = window.MonitorAppData.create({
    state, API_BASE, STORAGE_KEY, DEFAULT_SETTINGS, fetchWithTimeout, apiJson,
    applyCategories, getLabel: key => CAT_LABEL[key], fallbackCategoryKey,
    flattenUnits, mapServerUnit, adoptStatuses, render, toast, canEdit, uid, norm,
    getServerControl: () => serverControl,
    refreshServerControl: (...a) => refreshServerControl(...a),
    refreshHealth: (...a) => refreshHealth(...a),
    loadDailyReport: (...a) => loadDailyReport(...a),
    maybeShowDigest: (...a) => maybeShowDigest(...a),
  });
  const {
    save, setDbBadge, detectServer, loadFromServer, queueSample,
    flushSamples, loadHistory, load,
  } = appData;

  /* ----------------------- Base de Caieiras ---------------------------- */
  const basePanel = window.MonitorBase.create({
    state, STORAGE_KEY, norm, esc, $, toast, showModal, hideModal,
    allowEdit, canEdit, apiJson, loadFromServer, render,
    flattenUnits, save, fallbackCategoryKey, uid,
    getLabel: key => CAT_LABEL[key],
  });
  const {
    baseEntries, baseStatsHtml, renderBaseList, openBaseModal,
    refreshBaseBanner: refreshBaseBannerFn, applyCaieirasBase, autoSeedBase,
  } = basePanel;
  refreshBaseBanner = refreshBaseBannerFn;


  /* ----------------------- Saúde e estatísticas ------------------------ */
  const healthPanel = window.MonitorHealth.create({
    state, $, isPublicIp, fmtClock, fmtTime,
  });
  const { renderHealth, renderStats: renderStatsFn } = healthPanel;
  renderStats = renderStatsFn;

  /* --------------------- Resumo de quedas (17:00) ---------------------- */
  const outages = window.MonitorOutages.create({
    state, API_BASE, $, esc, fetchWithTimeout, showModal, toast, renderHealth,
  });
  const {
    localDateKey, loadDailyReport, updateDownBadge, fmtDur, openDigest,
    fmtDate, fmtDateTime, fmtPct, toIsoDate, outagePeriodLabel,
    renderOutages, loadOutages, updateOutageHeader, openOutages,
    buildOutagesTxt, downloadOutagesTxt, maybeShowDigest,
  } = outages;

  /* ------------------------- Controle do servidor ---------------------- */
  const serverControl = window.MonitorServerControl.create({
    state, API_BASE, $, toast, allowEdit, showModal, setDbBadge, updateDownBadge,
    initialUrl: IS_LOCAL_HOST ? `http://${location.hostname}:8788` : '',
  });
  const {
    refreshServerControl, openServerModal,
    startServerFromPanel, stopServerFromPanel, restartServerFromPanel,
  } = serverControl;



  /* --------------------------- Monitoramento --------------------------- */
  const checkPanel = window.MonitorCheck.create({
    state, API_BASE, $, toast, notify, beep, queueSample, save, render,
    renderHealth, loadHistory, loadDailyReport, fetchWithTimeout,
  });
  const {
    useServerPing, refreshHealth, checkAll, checkOne, restartTimer,
  } = checkPanel;

  /* ------------------------ Importação de Excel ------------------------ */
  const spreadsheet = window.MonitorSpreadsheet.create({
    state, norm, $, $$, esc, toast, showModal, hideModal,
    allowEdit, canEdit, apiJson, loadFromServer, render, restartTimer,
    uid, flattenUnits, save, checkAll, fallbackCategoryKey, fmtDate, PROBE_LABEL,
    getCategories: () => CATEGORIES,
    getLabel: key => CAT_LABEL[key],
  });
  const {
    mapCategory, extractIp, openImport, handleFile, renderPreview,
    refreshPreviewCount, confirmImport, exportAll, openExport, doExport,
    downloadTemplate,
  } = spreadsheet;

  /* ------------------------ Unidade: adicionar / editar ---------------- */
  const unitEditor = window.MonitorUnitEditor.create({
    state, PROBE_LABEL, extractIp, defaultPortForProbe, allowEdit,
    unitById, targetById, refreshCategorySelects,
    getCategories: () => CATEGORIES,
    getLabel: key => CAT_LABEL[key],
    $, $$, esc, toast, showModal, hideModal, apiJson, loadFromServer,
    flattenUnits, save, uid, render, restartTimer, fallbackCategoryKey, checkAll,
  });
  const {
    openAdd, saveIp, deleteUnit, deleteTarget,
    renderUnitIpsMain, addUnitIpRowMain,
  } = unitEditor;

  /* ---------------------- Tooltip flutuante do nome --------------------- */
  const unitTooltip = window.MonitorTooltip.create({
    unitById, targetById, openAdd, canEdit, esc, norm, isPublicIp, addrText,
    getCategories: () => CATEGORIES,
  });
  const { showUnitTip, hideUnitTip: hideUnitTipFn } = unitTooltip;
  hideUnitTip = hideUnitTipFn;

  /* ----------------------------- Eventos ------------------------------- */
  const events = window.MonitorEvents.create({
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
  });
  const { bindEvents } = events;

  function setTheme(theme) {
    state.settings.theme = theme;
    document.documentElement.dataset.theme = theme;
    $('#btnTheme').textContent = theme === 'dark' ? '☀️' : '🌙';
  }

  function setDensity(density) {
    const mode = density === 'compact' ? 'compact' : 'comfort';
    state.settings.density = mode;
    document.documentElement.dataset.density = mode;
    const btn = $('#btnDensity');
    if (btn) {
      const compact = mode === 'compact';
      btn.classList.toggle('active', compact);
      btn.setAttribute('aria-pressed', String(compact));
      btn.title = compact
        ? 'Densidade compacta — clique para o modo confortável'
        : 'Densidade confortável — clique para compactar a lista';
    }
  }

  function startClock() {
    const tick = () => { $('#clock').textContent = new Date().toLocaleTimeString('pt-BR'); };
    tick(); setInterval(tick, 1000);
  }

  /* ------------------------------- Init -------------------------------- */
  function setupSupervisorUi() {
    const link = $('#srvLogLink');
    const url = serverControl.getUrl();
    if (link) {
      if (url) {
        link.href = url + '/';
        link.textContent = url.replace(/^http:\/\//, '');
      } else {
        link.hidden = true;
      }
    }
    // Em outra maquina nao existe supervisor local para controlar.
    if (!url) {
      const ind = $('#srvIndicator');
      if (ind) ind.hidden = true;
    }
  }

  function init() {
    load();
    refreshCategorySelects();
    autoSeedBase();
    setTheme(state.settings.theme || 'light');
    setDensity(state.settings.density || 'comfort');
    $('#chkMonitor').checked = state.settings.monitor;
    $('#monitorState').textContent = state.settings.monitor ? 'ATIVO' : 'PAUSADO';
    $('#selInterval').value = String(state.settings.interval);
    $('#selMode').value = state.settings.mode;
    render();
    bindEvents();
    startClock();
    restartTimer();
    setupSupervisorUi();
    detectServer();
  }

  if (typeof XLSX === 'undefined') {
    document.addEventListener('DOMContentLoaded', () => toast('Biblioteca de Excel não carregada.', 'err'));
  }

  /* ------------------------------- Boot -------------------------------- */
  let booted = false;
  function boot() {
    if (booted) return;
    if (auth && !auth.isAuthenticated()) {
      // O login (app/auth.js) avisa quando a sessão estiver pronta.
      document.addEventListener('monitor:auth-ready', boot, { once: true });
      return;
    }
    booted = true;
    init();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
