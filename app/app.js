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
        <p style="margin:0 0 12px">Inicie pelo atalho <b>iniciar-servidor.bat</b> e acesse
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

  /* Compara IP aceitando com ou sem pontuação: "203.0.113.10" e
     "203011310" encontram o mesmo alvo. */
  function ipMatchesQuery(ip, query) {
    const q = norm(query);
    if (!q) return true;
    if (norm(ip).includes(q)) return true;
    const qd = digitsOf(query);
    return qd.length >= 3 && digitsOf(ip).includes(qd);
  }

  /* Destaca o trecho encontrado sem perder acentos/maiúsculas do original. */
  function highlightHit(text, query) {
    const raw = String(text ?? '');
    const q = norm(query);
    if (!q) return esc(raw);
    let folded = '';
    const map = [];
    for (let i = 0; i < raw.length; i++) {
      const base = raw[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      for (const ch of base) { folded += ch; map.push(i); }
    }
    const pos = folded.indexOf(q);
    if (pos >= 0) {
      const start = map[pos];
      const end = pos + q.length < map.length ? map[pos + q.length] : raw.length;
      return esc(raw.slice(0, start)) + '<mark class="hit">' + esc(raw.slice(start, end)) + '</mark>' + esc(raw.slice(end));
    }
    const qd = digitsOf(query);
    if (qd.length >= 3 && digitsOf(raw).includes(qd)) return `<mark class="hit">${esc(raw)}</mark>`;
    return esc(raw);
  }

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

  /* ----------------------------- Interface ----------------------------- */
  const ui = window.MonitorUI.create({ state, $, $$, esc });
  const { toast, beep, notify, copyToClipboard, showModal, hideModal } = ui;

  /* ----------------------- Base de Caieiras ---------------------------- */
  const basePanel = window.MonitorBase.create({
    state, STORAGE_KEY, norm, esc, $, toast, showModal, hideModal,
    allowEdit, canEdit, apiJson, loadFromServer, render,
    flattenUnits, save, fallbackCategoryKey, uid,
    getLabel: key => CAT_LABEL[key],
  });
  const {
    baseEntries, baseStatsHtml, renderBaseList, openBaseModal,
    refreshBaseBanner, applyCaieirasBase, autoSeedBase,
  } = basePanel;

  /* --------------------------- Persistência ---------------------------- */
  /* O banco é a fonte da verdade. O navegador guarda só preferências e a
     última cópia antiga (lida uma vez para migrar quem vinha do modo local). */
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
      el.title = 'Servidor do banco não encontrado. Abra o atalho iniciar-servidor.bat nesta pasta para ligar o servidor e o banco.';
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
      if (data.supervisor === false) serverControl.disable();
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

  /* ----------------------- Saúde e estatísticas ------------------------ */
  const healthPanel = window.MonitorHealth.create({
    state, $, isPublicIp, fmtClock, fmtTime,
  });
  const { renderHealth, renderStats } = healthPanel;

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


  function latencySvg(h) {
    const arr = Array.isArray(h && h.msBuckets) ? h.msBuckets : [];
    const values = arr.filter(v => v != null);
    if (!values.length) return '';
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = Math.max(1, max - min);
    const W = 100, H = 13, pad = 2;
    let d = '';
    let pen = false;
    arr.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      const x = arr.length > 1 ? (i / (arr.length - 1)) * W : W / 2;
      const y = H - pad - ((v - min) / range) * (H - pad * 2);
      d += `${pen ? ' L' : ' M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      pen = true;
    });
    if (!d) return '';
    if (values.length === 1) {
      const y = (H - pad - ((values[0] - min) / range) * (H - pad * 2)).toFixed(1);
      d = `M${W - 7} ${y} L${W} ${y}`;
    }
    const avg = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
    return `<svg class="ip-lat" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Latência média de ${avg} ms"><path d="${d.trim()}"/></svg>`;
  }

  function trendHtml(id) {
    const h = state.uptime[id];
    if (!h) return '';
    const bars = Array.isArray(h.buckets) && h.buckets.some(v => v !== null)
      ? `<div class="ip-spark">${h.buckets.map(v => {
        if (v === null) return '<i class="sb empty"></i>';
        const cls = v >= 90 ? 'ok' : v >= 50 ? 'warn' : 'bad';
        return `<i class="sb ${cls}" style="opacity:${(0.3 + (v / 100) * 0.7).toFixed(2)}"></i>`;
      }).join('')}</div>`
      : '';
    const line = latencySvg(h);
    if (!bars && !line) return '';
    const pct = h.uptime != null ? h.uptime.toFixed(1).replace('.', ',') + '%' : 'sem dados';
    const lat = h.avgMs != null ? ` · latência média ${h.avgMs} ms` : '';
    const loss = h.loss != null ? ` · perda ${String(h.loss).replace('.', ',')}%` : '';
    return `<div class="ip-trend" title="Disponibilidade 24h: ${pct}${lat}${loss} · ${h.checks} verificação(ões)">${bars}${line}</div>`;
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
          category: CAT_LABEL[u.category] ? u.category : fallbackCategoryKey(),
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
          const category = CAT_LABEL[i.category] ? i.category : fallbackCategoryKey();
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

  /* ----------------------------- Renderização -------------------------- */
  function render() {
    hideUnitTip();
    const scrolls = {};
    $$('.col-list').forEach(el => { scrolls[el.dataset.cat] = el.scrollTop; });

    const q = norm(state.search);
    const rawQ = state.search;
    const editable = canEdit();
    const board = $('#board');
    let foundUnits = 0;
    let foundIps = 0;
    board.innerHTML = CATEGORIES.map(cat => {
      const allCat = state.units.filter(u => u.category === cat.key);
      const matches = (u) => {
        if (!q) return true;
        if ([u.name, u.phone, u.address, u.note, CAT_LABEL[cat.key]].some(v => norm(v).includes(q))) return true;
        return u.ips.some(t => ipMatchesQuery(t.ip, rawQ) || norm(t.label).includes(q) || norm(t.probe).includes(q));
      };
      let all = allCat.filter(matches);
      if (state.publicOnly) all = all.filter(u => u.ips.some(t => isPublicIp(t.ip)));
      const list = all;
      const targets = list.flatMap(u => u.ips);
      foundUnits += list.length;
      foundIps += targets.length;
      const online = targets.filter(t => t.status === 'online').length;
      const offline = targets.filter(t => t.status === 'offline').length;
      const checked = online + offline;
      const pending = targets.length - checked;
      const pct = checked ? Math.round((online / checked) * 100) : 0;
      const ringTitle = checked
        ? `${online} de ${checked} IP(s) verificados online (${pct}%)`
        : `${targets.length} IP(s) — ainda não verificado`;
      const ringStyle = checked
        ? `background: conic-gradient(var(--online) ${pct}%, var(--offline) 0)`
        : 'background: var(--border)';

      const emptyTitle = q
        ? 'Nenhum resultado nesta categoria'
        : (state.publicOnly ? 'Nenhuma unidade com IP público' : 'Nenhuma unidade cadastrada');
      const emptyHint = q
        ? 'Tente outro termo de busca'
        : (state.publicOnly
          ? 'Desative “Só públicos” para ver todas as unidades'
          : (editable ? 'Cadastre uma unidade ou importe uma planilha' : 'Modo visualização — peça a um administrador para cadastrar as unidades'));
      const itemsHtml = list.length ? list.map(unitCardHtml).join('') : `
        <div class="col-empty">
          <span>${q ? '🔍' : cat.icon}</span>
          <div>${emptyTitle}</div>
          <small>${emptyHint}</small>
          ${editable && !q && !state.publicOnly ? `<button class="col-add-btn" data-action="add" data-cat="${cat.key}">+ Cadastrar unidade</button>` : ''}
        </div>`;

      const showFiltered = q && list.length !== allCat.length && list.length > 0;
      return `
      <section class="column" data-cat="${cat.key}">
        <div class="col-head">
          <div class="col-icon">${cat.icon}</div>
          <div class="col-titles">
            <h2>${cat.label}</h2>
            <span class="col-sub">${list.length} unidade${list.length === 1 ? '' : 's'} · ${targets.length} IP${targets.length === 1 ? '' : 's'}${showFiltered ? ` · ${list.length} exibida${list.length === 1 ? '' : 's'}` : ''}</span>
          </div>
          <span class="col-ring" style="${ringStyle}" title="${ringTitle}" role="img" aria-label="${ringTitle}">
            <span>${list.length}</span>
          </span>
        </div>
        <div class="col-summary">
          <span class="pill on" title="${online} IP(s) online"><i></i>${online} online</span>
          <span class="pill off" title="${offline} IP(s) offline"><i></i>${offline} offline</span>
          ${pending ? `<span class="pill idle" title="Aguardando verificação"><i></i>${pending} aguardando</span>` : ''}
        </div>
        <div class="col-body">
          <div class="col-list" data-cat="${cat.key}">${itemsHtml}</div>
        </div>
        <div class="col-actions">
          <button class="btn-report-col" data-action="category-report" data-cat="${cat.key}" data-label="${esc(cat.label)}" title="Relatório de quedas de ${esc(cat.label)}">📄 Relatório do bloco</button>
          ${editable ? `
          <button class="btn-add-col" data-action="add" data-cat="${cat.key}" title="Cadastrar uma unidade nesta categoria">+ Unidade</button>
          <button class="btn-import" data-action="import" data-cat="${cat.key}">ImportList</button>
          <button class="btn-export" data-action="export" data-cat="${cat.key}">ExportList</button>` : `
          <span class="col-locked" title="Perfil de teste — somente visualização">🔒 Somente leitura</span>`}
        </div>
      </section>`;
    }).join('');

    const resultsBar = $('#searchResults');
    if (resultsBar) {
      resultsBar.hidden = !q;
      if (q) {
        const uTxt = `${foundUnits} unidade${foundUnits === 1 ? '' : 's'}`;
        const iTxt = `${foundIps} IP${foundIps === 1 ? '' : 's'}`;
        const plural = (foundUnits === 1 && foundIps === 1) ? '' : 's';
        $('#searchSummary').innerHTML = `🔎 <b>${uTxt}</b> e <b>${iTxt}</b> encontrado${plural} para “${esc(state.search.trim())}”`;
      }
    }
    const clearSearchBtn = $('#btnClearSearch');
    if (clearSearchBtn) clearSearchBtn.hidden = !$('#txtSearch').value;

    Object.entries(scrolls).forEach(([cat, top]) => {
      const el = $(`.col-list[data-cat="${cat}"]`);
      if (el) el.scrollTop = top;
    });

    renderStats();
    const publicCount = state.items.filter(t => isPublicIp(t.ip)).length;
    $('#footerInfo').textContent = `${state.units.length} unidade${state.units.length === 1 ? '' : 's'} · ${state.items.length} IP${state.items.length === 1 ? '' : 's'} · ${publicCount} público${publicCount === 1 ? '' : 's'}${state.publicOnly ? ' · filtro “só públicos” ativo' : ''}`;
    refreshBaseBanner();
  }

  function unitCardHtml(u) {
    const editable = canEdit();
    const ips = Array.isArray(u.ips) ? u.ips : [];
    const online = ips.filter(t => t.status === 'online').length;
    const offline = ips.filter(t => t.status === 'offline').length;
    const checking = ips.some(t => t.status === 'checking');
    const agg = !ips.length ? 'empty' : (checking ? 'checking' : (offline ? 'offline' : (online === ips.length ? 'online' : 'unknown')));
    const flash = ips.map(t => state.flash[t.id]).find(f => f && f.until > Date.now());
    const flashCls = flash ? ` flash-${flash.kind}` : '';
    const contact = [
      u.phone ? `<span title="${esc(u.phone)}">📞 ${esc(u.phone)}</span>` : '',
      u.address ? `<span title="${esc(u.address)}">📍 ${esc(u.address)}</span>` : '',
    ].filter(Boolean).join('');
    const rows = ips.length
      ? ips.map(t => targetRowHtml(u, t, editable)).join('')
      : `<div class="unit-empty-ip">Sem IP cadastrado${editable ? ' — use ✎ para adicionar' : ''}.</div>`;
    return `
    <div class="unit-card ${agg}${flashCls}" data-unit-id="${esc(u.id)}">
      <div class="unit-card-head">
        <span class="status-dot" title="${statusTitle(agg)}"></span>
        <div class="unit-card-title">
          <div class="unit-name" tabindex="0" data-tip-id="${esc(u.id)}" aria-label="${esc(u.name)}${contact ? ' — telefone e endereço ao passar o mouse ou focar' : ''}">${highlightHit(u.name, state.search)}</div>
          <div class="unit-contact">${contact || '<span class="muted-inline">Sem telefone ou endereço</span>'}</div>
        </div>
        <div class="unit-card-meta">
          <span class="unit-ip-count" title="${ips.length} IP(s) monitorado(s)">${ips.length} IP${ips.length === 1 ? '' : 's'}</span>
          <button class="mini-btn" data-action="unit-report" data-id="${esc(u.id)}" data-name="${esc(u.name)}" title="Relatório de quedas desta unidade" aria-label="Relatório de quedas de ${esc(u.name)}">📄</button>
          ${editable ? `
          <button class="mini-btn" data-action="edit" data-id="${esc(u.id)}" title="Editar unidade e IPs">✎</button>
          <button class="mini-btn del" data-action="delete-unit" data-id="${esc(u.id)}" title="Excluir unidade">✕</button>` : ''}
        </div>
      </div>
      <div class="unit-ip-rows">${rows}</div>
    </div>`;
  }

  function targetRowHtml(u, t, editable) {
    const st = t.status || 'unknown';
    const lossTxt = t.loss != null && t.loss > 0 ? ` · perda ${Math.round(t.loss * 100)}%` : '';
    const viaTxt = t.via === 'tcp' ? 'TCP' : t.via === 'icmp' ? 'ICMP' : t.via === 'smtp' ? 'SMTP' : t.via === 'http' ? 'HTTP' : '';
    const probeTxt = t.probe === 'smtp' ? 'SMTP' : t.probe === 'tcp' ? 'TCP' : t.probe === 'icmp' ? 'ICMP' : '';
    const latency = st === 'online' && t.ms != null ? `${t.ms} ms` : (st === 'offline' ? 'falhou' : '—');
    const latencyTitle = st === 'online'
      ? `${viaTxt || 'Ping'}${t.ms != null ? ` · ${t.ms} ms` : ''}${lossTxt}`
      : (st === 'offline' ? 'Sem resposta na última verificação' : 'Aguardando verificação');
    const addr = addrText(t);
    const portTxt = addr !== String(t.ip || '') ? `:${esc(t.port)}` : '';
    const pub = isPublicIp(t.ip);
    const flash = state.flash[t.id];
    const flashCls = flash && flash.until > Date.now() ? ` flash-${flash.kind}` : '';
    return `
    <div class="ip-item ${st}${flashCls}" data-id="${esc(t.id)}" data-unit-id="${esc(u.id)}">
      <span class="status-dot" title="${statusTitle(st)}"></span>
      <div class="ip-info">
        <div class="ip-sub">
          <span class="ip-addr" data-copy="${esc(addr)}" title="Clique para copiar ${esc(addr)}">${pub ? '<span class="ip-pub" title="IP público" aria-label="IP público">🌐</span>' : ''}${highlightHit(t.ip, state.search)}<span class="ip-port">${portTxt}</span></span>
          ${t.label ? `<span class="ip-note" title="${esc(t.label)}">${highlightHit(t.label, state.search)}</span>` : ''}
          ${probeTxt ? `<span class="ip-proto" title="Protocolo de verificação: ${probeTxt}">${probeTxt}</span>` : ''}
        </div>
      </div>
      <div class="ip-meta">
        <div class="ip-latency" title="${esc(latencyTitle)}">${latency}</div>
        <div class="ip-time">${t.lastCheck ? fmtTime(t.lastCheck) : '—'}</div>
      </div>
      ${trendHtml(t.id)}
      <div class="ip-actions">
        <button class="mini-btn" data-action="test" data-id="${esc(t.id)}" title="Testar agora">▶</button>
        ${editable ? `
        <button class="mini-btn" data-action="edit" data-id="${esc(u.id)}" title="Editar unidade e IPs">✎</button>
        <button class="mini-btn del" data-action="delete-ip" data-id="${esc(t.id)}" data-unit="${esc(u.id)}" title="Excluir este IP">✕</button>` : ''}
      </div>
    </div>`;
  }

  function statusTitle(st) {
    return { online: 'Online', offline: 'Offline', checking: 'Verificando...', unknown: 'Não verificado' }[st] || 'Desconhecido';
  }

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
  const { showUnitTip, hideUnitTip } = unitTooltip;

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
