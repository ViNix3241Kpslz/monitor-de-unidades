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
  let SUPERVISOR_URL = IS_LOCAL_HOST ? `http://${location.hostname}:8788` : '';
  let supervisorEnabled = true;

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
  function fmtDate(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleString('pt-BR');
  }
  function fmtClock(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('pt-BR');
  }

  /* ----------------------- IP público x privado ------------------------ */
  function isPublicIp(ip) {
    const s = String(ip ?? '').trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return false;
    const p = s.split('.').map(Number);
    if (p.some(n => n > 255)) return false;
    const [a, b, c] = p;
    if (a === 0 || a === 10 || a === 127) return false;            // reservados / loopback
    if (a === 100 && b >= 64 && b <= 127) return false;            // CGNAT
    if (a === 169 && b === 254) return false;                      // link-local
    if (a === 172 && b >= 16 && b <= 31) return false;             // faixa privada
    if (a === 192 && b === 168) return false;                      // faixa privada
    if (a === 192 && b === 0 && c === 0) return false;             // IETF
    if (a === 198 && (b === 18 || b === 19)) return false;         // benchmark
    if (a === 198 && b === 51 && c === 100) return false;          // documentação
    if (a === 203 && b === 0 && c === 113) return false;           // documentação
    if (a >= 224) return false;                                    // multicast / reservado
    return true;
  }

  /* ----------------------- Base de Caieiras ---------------------------- */
  function baseEntries() {
    const raw = (typeof window !== 'undefined' && Array.isArray(window.CAIEIRAS_BASE))
      ? window.CAIEIRAS_BASE
      : [];
    const out = [];
    const seen = new Set();
    raw.forEach((entry) => {
      if (!entry || !entry.name) return;
      const category = CAT_LABEL[entry.category] ? entry.category : fallbackCategoryKey();
      const name = String(entry.name).trim();
      const key = `${category}|${norm(name)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        name,
        category,
        address: String(entry.address || '').trim(),
        phone: String(entry.phone || '').trim(),
        note: String(entry.note || '').trim(),
      });
    });
    return out;
  }

  function baseStatsHtml() {
    const base = baseEntries();
    const contactCount = base.filter(e => e.phone || e.address).length;
    return [
      { n: base.length, label: 'unidades' },
      { n: contactCount, label: 'com contato' },
      { n: base.length - contactCount, label: 'sem contato' },
    ].map(s => `<div class="base-stat"><b>${s.n}</b><span>${esc(s.label)}</span></div>`).join('');
  }

  function renderBaseList() {
    const list = $('#baseList');
    if (!list) return;
    list.innerHTML = baseEntries().map(e => {
      const contact = [e.phone ? `📞 ${e.phone}` : '', e.address ? `📍 ${e.address}` : '']
        .filter(Boolean).join(' · ');
      return `<div class="base-row">
        <b title="${esc(e.name)}">${esc(e.name)}</b>
        <small class="${contact ? 'ok' : 'sem'}">${contact ? esc(contact) : 'Contato ainda não confirmado'}</small>
      </div>`;
    }).join('');
  }

  function openBaseModal() {
    if (!allowEdit('usar a base de Caieiras')) return;
    if (!baseEntries().length) {
      toast('A base de Caieiras não está disponível nesta cópia.', 'warn', 4500);
      return;
    }
    const base = baseEntries();
    $('#baseStats').innerHTML = baseStatsHtml();
    const summary = $('#baseListSummary');
    if (summary) summary.textContent = `Ver as ${base.length} unidades da base`;
    const merge = document.querySelector('input[name="baseMode"][value="merge"]');
    if (merge) merge.checked = true;
    renderBaseList();
    showModal('modalBase');
  }

  function refreshBaseBanner() {
    const el = $('#baseBanner');
    if (!el) return;
    if (!canEdit()) { el.hidden = true; return; }
    let dismissed = false;
    try { dismissed = localStorage.getItem('monitor-base-banner') === '1'; } catch (_) {}
    el.hidden = dismissed || !baseEntries().length || state.units.length > 0;
  }

  async function applyCaieirasBase(mode = 'merge', allowUndo = true) {
    if (!canEdit()) return;
    const base = baseEntries();
    if (!base.length) { toast('A base de Caieiras não está disponível.', 'warn'); return; }

    if (state.serverMode) {
      try {
        const r = await apiJson('/api/ips/import', {
          method: 'POST',
          body: JSON.stringify({ items: base, mode: 'merge' }),
        }, 20000);
        await loadFromServer();
        render();
        hideModal('modalBase');
        toast(`Base de Caieiras: ${r.unitsAdded || 0} unidade(s) nova(s), ${r.unitsUpdated || 0} atualizada(s).`, 'ok', 5500);
      } catch (e) {
        toast('Falha ao aplicar a base: ' + e.message, 'err', 6000);
      }
      return;
    }

    let added = 0, filled = 0;
    base.forEach(entry => {
      const unit = state.units.find(u => u.category === entry.category && norm(u.name) === norm(entry.name));
      if (unit) {
        let changed = false;
        if (!unit.phone && entry.phone) { unit.phone = entry.phone; changed = true; }
        if (!unit.address && entry.address) { unit.address = entry.address; changed = true; }
        if (!unit.note && entry.note) { unit.note = entry.note; changed = true; }
        if (changed) filled++;
        return;
      }
      if (mode === 'contacts') return;
      state.units.push({
        id: uid(), name: entry.name, category: entry.category,
        note: entry.note, phone: entry.phone, address: entry.address, ips: [],
      });
      added++;
    });

    if (!added && !filled) {
      toast(mode === 'contacts'
        ? 'Nenhum contato vazio para completar.'
        : 'A base já está aplicada — nada foi alterado.', 'warn', 4200);
      return;
    }

    flattenUnits(); save(); render();
    hideModal('modalBase');
    const parts = [];
    if (added) parts.push(`${added} unidade${added === 1 ? '' : 's'} adicionada${added === 1 ? '' : 's'}`);
    if (filled) parts.push(`${filled} contato${filled === 1 ? '' : 's'} completado${filled === 1 ? '' : 's'}`);
    toast(`Base de Caieiras: ${parts.join(' · ')}.`, 'ok', 5500);
  }

  function autoSeedBase() {
    if (!canEdit()) return false;
    try {
      if (localStorage.getItem(STORAGE_KEY)) return false;
      if (!baseEntries().length) return false;
      applyCaieirasBase('merge', false);
      return true;
    } catch (_) { return false; }
  }

  function toast(msg, type = '', ms = 3200, action = null) {
    const stack = $('#toastStack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    const icons = { ok: '✅', err: '⛔', warn: '⚠️' };
    el.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span class="toast-msg">${esc(msg)}</span>`;
    let done = false;
    const dismiss = () => {
      if (done) return;
      done = true;
      el.classList.add('out');
      setTimeout(() => el.remove(), 260);
    };
    if (action && action.label) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'toast-action';
      b.textContent = action.label;
      b.addEventListener('click', () => { dismiss(); if (typeof action.onClick === 'function') action.onClick(); });
      el.appendChild(b);
    }
    stack.appendChild(el);
    setTimeout(dismiss, ms);
  }

  function beep(kind = 'ok') {
    if (!state.settings.sound) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = kind === 'fail' ? 220 : 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.18);
      setTimeout(() => ctx.close(), 400);
    } catch (_) { /* áudio indisponível */ }
  }

  function notify(title, body) {
    if (!state.settings.notify) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body, icon: '' }); } catch (_) {}
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch (_) { return false; }
    }
  }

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
      if (data.supervisor === false) {
        supervisorEnabled = false;
        SUPERVISOR_URL = '';
        const btn = $('#btnServer');
        if (btn) btn.hidden = true;
        const ind = $('#srvIndicator');
        if (ind) ind.hidden = true;
        const info = $('#srvLogLink');
        if (info) info.hidden = true;
      }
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

  /* ------------------------- Controle do servidor ---------------------- */
  async function supervisorFetch(path, options = {}) {
    if (!SUPERVISOR_URL) throw new Error('controle local indisponível');
    const res = await fetch(SUPERVISOR_URL + path, { ...options, cache: 'no-store' });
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
    if (!supervisorEnabled || !SUPERVISOR_URL) return null;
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
    if (!supervisorEnabled || !SUPERVISOR_URL) {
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

  /* ---------------------- Tooltip flutuante do nome --------------------- */
  let unitTipEl = null;
  let unitTipTimer = null;
  let unitTipId = null;

  function ensureUnitTip() {
    if (unitTipEl) return unitTipEl;
    unitTipEl = document.createElement('div');
    unitTipEl.className = 'unit-tip';
    unitTipEl.hidden = true;
    unitTipEl.setAttribute('role', 'tooltip');
    unitTipEl.addEventListener('mouseenter', () => clearTimeout(unitTipTimer));
    unitTipEl.addEventListener('mouseleave', () => hideUnitTip(140));
    unitTipEl.addEventListener('click', (e) => {
      const edit = e.target.closest('[data-tip-edit]');
      if (!edit) return;
      const id = edit.dataset.tipEdit;
      hideUnitTip();
      openAdd(id);
    });
    document.body.appendChild(unitTipEl);
    return unitTipEl;
  }

  function hideUnitTip(delay = 0) {
    clearTimeout(unitTipTimer);
    const run = () => {
      if (!unitTipEl) return;
      unitTipEl.hidden = true;
      unitTipId = null;
    };
    if (delay) unitTipTimer = setTimeout(run, delay);
    else run();
  }

  function phoneHref(phone) {
    const m = String(phone || '').match(/(?:\+?55\s*)?\(?\d{2}\)?\s*\d{4,5}[-\s]?\d{4}/);
    return m ? m[0].replace(/\D/g, '') : '';
  }

  function showUnitTip(nameEl) {
    const id = nameEl?.dataset?.tipId;
    if (!id) return;
    let unit = unitById(id);
    if (!unit) {
      const t = targetById(id);
      if (t) unit = unitById(t.unitId);
    }
    if (!unit) { hideUnitTip(); return; }
    if (unitTipId === id && unitTipEl && !unitTipEl.hidden) return;

    clearTimeout(unitTipTimer);
    const el = ensureUnitTip();
    const cat = CATEGORIES.find(c => c.key === unit.category);
    const tel = phoneHref(unit.phone);
    const mapsQuery = unit.address || `${unit.name} Caieiras SP`;
    const rows = [];

    if (unit.phone) {
      rows.push(`<div class="unit-tip-row"><span class="ico">📞</span><span>${tel ? `<a href="tel:${esc(tel)}">${esc(unit.phone)}</a>` : esc(unit.phone)}</span></div>`);
    }
    if (unit.address) {
      rows.push(`<div class="unit-tip-row"><span class="ico">📍</span><span class="addr">${esc(unit.address)}</span></div>`);
    }
    const missing = [];
    if (!unit.phone) missing.push('telefone');
    if (!unit.address) missing.push('endereço');
    if (missing.length) {
      rows.push(`<div class="unit-tip-empty">Sem ${missing.join(' e ')} cadastrado${missing.length > 1 ? 's' : ''} — use “Editar unidade”.</div>`);
    }

    const ipRows = unit.ips.length
      ? unit.ips.map(t => {
        const pub = isPublicIp(t.ip);
        return `<div class="unit-tip-row"><span class="ico">🖧</span><span>${esc(addrText(t))} ${pub ? '<span class="ip-pub" title="IP público" aria-label="IP público">🌐</span>' : '<span class="ip-private" title="IP privado">🔒</span>'}${t.label ? `<small class="ip-label">${esc(t.label)}</small>` : ''}</span></div>`;
      }).join('')
      : '<div class="unit-tip-empty">Nenhum IP cadastrado nesta unidade.</div>';

    el.innerHTML = `
      <div class="unit-tip-head">
        <span class="unit-tip-ico">${cat ? cat.icon : '📍'}</span>
        <strong>${esc(unit.name)}</strong>
      </div>
      ${ipRows}
      ${rows.join('')}
      ${unit.note && norm(unit.note) !== norm(unit.name) ? `<div class="unit-tip-note">${esc(unit.note)}</div>` : ''}
      <div class="unit-tip-actions">
        <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery)}" target="_blank" rel="noopener">🗺️ Ver no mapa</a>
        ${canEdit() ? `<button type="button" data-tip-edit="${esc(unit.id)}">✎ Editar unidade</button>` : ''}
      </div>
      <i class="unit-tip-arrow"></i>`;

    el.hidden = false;
    el.classList.remove('above', 'below');
    el.style.visibility = 'hidden';
    el.style.left = '0px';
    el.style.top = '0px';

    const rect = nameEl.getBoundingClientRect();
    const tipRect = el.getBoundingClientRect();
    const margin = 10;
    const above = rect.top > tipRect.height + 18;
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - tipRect.width / 2),
      window.innerWidth - tipRect.width - 8
    );
    const top = Math.min(
      Math.max(8, above ? rect.top - tipRect.height - margin : rect.bottom + margin),
      Math.max(8, window.innerHeight - tipRect.height - 8)
    );
    const arrowX = Math.min(Math.max(14, rect.left + rect.width / 2 - left), Math.max(14, tipRect.width - 14));

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
    el.classList.add(above ? 'above' : 'below');
    el.style.visibility = '';
    unitTipId = id;
  }

  function statusTitle(st) {
    return { online: 'Online', offline: 'Offline', checking: 'Verificando...', unknown: 'Não verificado' }[st] || 'Desconhecido';
  }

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

  /* --------------------------- Monitoramento --------------------------- */
  function useServerPing() {
    return state.serverMode;
  }

  function fetchWithTimeout(url, options = {}, timeout = 1000) {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), timeout);
    return fetch(url, { ...options, signal: ctrl.signal })
      .finally(() => clearTimeout(id));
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

  /* ------------------------ Importação de Excel ------------------------ */
  const HEADER_RULES = [
    { type: 'ip',       re: /^(ip|ips|endereco|endereco ip|host|hostname|address|ip address|ipaddress|ip_address|ip unidade|ip equipamento)$/i },
    { type: 'ip',       re: /\bip\b|\bips\b/i },
    { type: 'category', re: /categoria|grupo|setor|tipo|classificacao|group|category|localidade/i },
    { type: 'name',     re: /nome|unidade|descricao|local|estabelecimento|escola|ubs|identificacao|name|titulo/i },
    { type: 'port',     re: /porta|port/i },
    { type: 'note',     re: /obs|observacao|nota|detalhe/i },
  ];

  function guessType(header) {
    const s = norm(header);
    for (const rule of HEADER_RULES) if (rule.re.test(s)) return rule.type;
    return '';
  }

  function mapCategory(raw) {
    const s = norm(raw);
    if (!s) return '';
    for (const c of CATEGORIES) {
      const key = norm(c.key);
      const label = norm(c.label);
      if (s === key || s === label || (label && s.includes(label))) return c.key;
    }
    if (/ubs|unidade basica|posto de saude|posto|saude|clinica|hospital|policlinica|consultorio/.test(s)) return 'ubs';
    if (/escola|col egio|educacional|educacao|creche|emei|emef|escolar|liceu/.test(s)) return 'escolas';
    if (/social|cras|creas|assistencia|beneficio|acolhimento/.test(s)) return 'social';
    if (/switch/.test(s) && CAT_LABEL['switches']) return 'switches';
    if (/sistema|servidor|server|ti|infra|database|banco|rede|roteador|switch/.test(s)) return 'sistemas';
    return '';
  }

  function extractIp(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const m = s.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
    if (m) {
      const parts = m[1].split('.').map(Number);
      if (parts.length === 4 && parts.every(p => p >= 0 && p <= 255)) {
        const portMatch = s.match(/:(\d{1,5})/);
        return { ip: m[1], port: portMatch ? Number(portMatch[1]) : null };
      }
    }
    const host = s.match(/\b([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\b/i);
    if (host) return { ip: host[1], port: null };
    return { ip: s.replace(/\s+/g, ''), port: null };
  }

  /* ---------- Detecção automática (nome + IP na mesma célula) ---------- */
  function cleanLabel(raw) {
    return String(raw ?? '')
      .replace(/[\u2022\u00b7|;,/\t]+/g, ' ')
      .replace(/[\u2013\u2014-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\s+(?:e|ou|com)\s*$/i, '')
      .replace(/^(?:e|ou|com)\s+/i, '')
      .replace(/^[.:#\s]+|[.:#\s]+$/g, '');
  }

  function ipsInText(text) {
    const s = String(text ?? '');
    const hits = [];
    const re = /(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?/g;
    let m;
    while ((m = re.exec(s))) {
      const parts = m[1].split('.').map(Number);
      if (parts.length !== 4 || parts.some(p => p > 255)) continue;
      hits.push({ ip: m[1], port: m[2] ? Number(m[2]) : null, start: m.index, end: m.index + m[0].length });
    }
    return hits;
  }

  function autoDetectRows(d, fallback) {
    const matrix = (d.rawRows && d.rawRows.length) ? d.rawRows : [d.headers, ...d.dataRows];
    const out = [];
    const seen = new Set();
    matrix.forEach(row => {
      const cells = (row || []).map(c => String(c ?? '').trim());
      if (!cells.some(Boolean)) return;
      const hitsPerCell = cells.map(ipsInText);
      if (!hitsPerCell.some(h => h.length)) return;
      const candidates = [];
      cells.forEach((cell, ci) => {
        const hits = hitsPerCell[ci];
        if (!hits.length) return;
        let leftover = cell;
        hits.slice().reverse().forEach(h => {
          leftover = leftover.slice(0, h.start) + ' ' + leftover.slice(h.end);
        });
        leftover = cleanLabel(leftover);
        let others = '';
        cells.forEach((c, i) => {
          if (i === ci || !c || hitsPerCell[i].length) return;
          if (/^\d{1,5}$/.test(c)) return; // ignora portas e números soltos
          others += ' ' + c;
        });
        others = cleanLabel(others);
        const base = leftover.length > 1 ? leftover : (others.length > 1 ? others : '');
        hits.forEach((h, k) => {
          const name = base ? (hits.length > 1 ? `${base} #${k + 1}` : base) : h.ip;
          const category = mapCategory(base) || mapCategory(cell) || fallback || fallbackCategoryKey();
          candidates.push({ name, ip: h.ip, port: h.port, category });
        });
      });
      // Se o mesmo IP aparece repetido na linha, mantém a versão com nome de verdade
      const byIp = new Map();
      candidates.forEach(c => {
        const prev = byIp.get(c.ip);
        if (!prev) byIp.set(c.ip, c);
        else if (prev.name === prev.ip && c.name !== c.ip) byIp.set(c.ip, c);
      });
      byIp.forEach(c => {
        const key = c.ip + '|' + c.category;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(c);
      });
    });
    return out;
  }

  /* Converte a planilha lida em linhas prontas para importação */
  function importRows() {
    const d = state.importData;
    if (!d) return [];
    const fallback = $('#importTarget').value || state.importForcedCat || '';
    const auto = $('#chkAuto').checked;
    if (auto) return autoDetectRows(d, fallback);

    const iIp = Number($('#mapIp').value);
    const iName = Number($('#mapName').value);
    const iCat = Number($('#mapCategory').value);
    const iPort = Number($('#mapPort').value);
    const iNote = Number($('#mapNote').value);
    if (iIp < 0) return [];

    const rows = [];
    d.dataRows.forEach(row => {
      const rawIp = row[iIp];
      const parsed = extractIp(rawIp);
      if (!parsed || !parsed.ip) return;
      let cat = (iCat >= 0 ? mapCategory(row[iCat]) : '') || mapCategory(row[iName]) || fallback || fallbackCategoryKey();
      if (!CAT_LABEL[cat]) cat = fallbackCategoryKey();
      const port = (iPort >= 0 && Number(row[iPort])) ? Number(row[iPort]) : (parsed.port || state.settings.port);
      let name = iName >= 0 && String(row[iName] ?? '').trim() ? String(row[iName]).trim() : '';
      if (!name) {
        const rest = cleanLabel(String(rawIp ?? '').replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, ' '));
        if (rest.length > 1) name = rest;
      }
      const note = iNote >= 0 ? String(row[iNote] ?? '').trim() : '';
      rows.push({ name: name || parsed.ip, ip: parsed.ip, port, category: cat, note });
    });
    return rows;
  }

  function readSheet(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const isZip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;   // .xlsx / .ods
    const isOle = bytes.length > 3 && bytes[0] === 0xd0 && bytes[1] === 0xcf;  // .xls antigo
    let wb;
    if (!isZip && !isOle && typeof TextDecoder === 'function') {
      // CSV/TXT: decodifica em UTF-8 para não quebrar acentos (ç, ã, é...)
      const text = new TextDecoder('utf-8').decode(bytes);
      wb = text.includes('\ufffd')
        ? XLSX.read(bytes, { type: 'array', cellDates: false }) // fallback p/ arquivos em ANSI
        : XLSX.read(text, { type: 'string', cellDates: false });
    } else {
      wb = XLSX.read(bytes, { type: 'array', cellDates: false });
    }
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false })
      .filter(r => r.some(c => String(c ?? '').trim() !== ''));
    if (!rows.length) throw new Error('A planilha está vazia.');

    let headerIdx = 0, best = 0;
    rows.slice(0, 12).forEach((row, idx) => {
      const score = row.filter(c => guessType(c)).length;
      if (score > best) { best = score; headerIdx = idx; }
    });

    const headers = rows[headerIdx].map((h, i) => String(h ?? '').trim() || `Coluna_${i + 1}`);
    const dataRows = rows.slice(headerIdx + 1);
    const guessed = {
      ip: headers.findIndex(h => guessType(h) === 'ip'),
      name: headers.findIndex(h => guessType(h) === 'name'),
      category: headers.findIndex(h => guessType(h) === 'category'),
      port: headers.findIndex(h => guessType(h) === 'port'),
      note: headers.findIndex(h => guessType(h) === 'note'),
    };
    const foundIpHeader = guessed.ip >= 0;
    if (guessed.ip < 0) guessed.ip = 0;
    return { headers, dataRows, rawRows: rows, foundIpHeader, guessed, sheetName: wb.SheetNames[0] };
  }

  /* Vale usar a varredura automática? (IP e nome na mesma célula / sem coluna de IP) */
  function shouldAutoDetect(parsed) {
    const ipRe = /\d{1,3}(?:\.\d{1,3}){3}/;
    if (!parsed.foundIpHeader) return true;
    const cells = parsed.dataRows.map(r => String(r[parsed.guessed.ip] ?? '')).filter(s => s.trim());
    if (!cells.some(s => ipRe.test(s))) return true; // a coluna detectada não tem IPs
    return cells.some(s => ipRe.test(s) && /[a-z\u00c0-\u00fa]/i.test(s.replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, '')));
  }

  function fillSelect(sel, headers, selected) {
    sel.innerHTML = '<option value="-1">(nenhuma)</option>' + headers.map((h, i) =>
      `<option value="${i}" ${i === selected ? 'selected' : ''}>${esc(h)}</option>`).join('');
  }

  function openImport(cat = null) {
    if (!allowEdit('importar planilhas')) return;
    state.importData = null;
    state.importForcedCat = cat;
    const ctx = $('#importContext');
    if (cat) {
      ctx.hidden = false;
      ctx.textContent = `📥 Importando para: ${CAT_LABEL[cat]} — você pode mudar a unidade de cada IP na tabela abaixo.`;
      $('#importTarget').value = cat;
    } else {
      ctx.hidden = true;
      $('#importTarget').value = '';
    }
    $('#applyAllCat').value = '';
    $('#chkAuto').checked = false;
    $('#manualMap').hidden = false;
    $('#autoHint').hidden = true;
    $('#dropzone').hidden = false;
    $('#importMapping').hidden = true;
    $('#btnConfirmImport').disabled = true;
    $('#previewTable').innerHTML = '';
    $('#previewCount').textContent = '';
    $('#fileInput').value = '';
    showModal('modalImport');
  }

  function handleFile(file) {
    if (!canEdit()) return;
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = readSheet(new Uint8Array(e.target.result));
        state.importData = { ...parsed, fileName: file.name };
        fillSelect($('#mapIp'), parsed.headers, parsed.guessed.ip);
        fillSelect($('#mapName'), parsed.headers, parsed.guessed.name);
        fillSelect($('#mapCategory'), parsed.headers, parsed.guessed.category);
        fillSelect($('#mapPort'), parsed.headers, parsed.guessed.port);
        fillSelect($('#mapNote'), parsed.headers, parsed.guessed.note);
        const auto = shouldAutoDetect(parsed);
        $('#chkAuto').checked = auto;
        $('#manualMap').hidden = auto;
        $('#autoHint').hidden = !auto;
        $('#dropzone').hidden = true;
        $('#importMapping').hidden = false;
        $('#btnConfirmImport').disabled = false;
        renderPreview();
        const found = auto ? importRows().length : parsed.dataRows.length;
        toast(`Planilha "${file.name}" lida: ${found} ${auto ? 'IP(s) encontrado(s)' : 'linha(s)'}.`, 'ok');
      } catch (err) {
        toast('Erro ao ler planilha: ' + err.message, 'err', 5000);
      }
    };
    reader.onerror = () => toast('Não foi possível ler o arquivo.', 'err');
    reader.readAsArrayBuffer(file);
  }

  function renderPreview() {
    const d = state.importData;
    if (!d) return;
    const rows = importRows();
    $('#previewCount').textContent = rows.length ? `${rows.length} IP(s)` : '';
    $('#btnRestoreRows').hidden = true;
    if (!rows.length) {
      $('#previewTable').innerHTML = `<div class="empty-preview">Nenhum IP encontrado. Ajuste o mapeamento ou marque <b>Detectar IPs automaticamente</b>.</div>`;
      return;
    }
    $('#previewTable').innerHTML = `
      <div class="pv-head">
        <span>Unidade</span><span>Nome</span><span>IP</span><span>Porta</span><span>Observação</span><span></span>
      </div>
      ${rows.map((r, idx) => `
        <div class="pv-row" data-row="${idx}">
          <select class="row-cat" aria-label="Unidade">
            ${CATEGORIES.map(c => `<option value="${c.key}" ${c.key === r.category ? 'selected' : ''}>${c.label}</option>`).join('')}
          </select>
          <input class="row-name" value="${esc(r.name)}" placeholder="Nome da unidade" aria-label="Nome">
          <input class="row-ip" value="${esc(r.ip)}" placeholder="10.0.0.1" aria-label="IP">
          <input class="row-port" type="number" min="1" max="65535" value="${esc(r.port ?? '')}" aria-label="Porta">
          <input class="row-note" value="${esc(r.note ?? '')}" placeholder="—" aria-label="Observação">
          <button type="button" class="pv-del" title="Remover esta linha" aria-label="Remover">✕</button>
        </div>`).join('')}`;
  }

  function visiblePreviewRows() {
    return $$('#previewTable .pv-row').filter(el => !el.hidden);
  }
  function refreshPreviewCount() {
    const total = $$('#previewTable .pv-row').length;
    const left = visiblePreviewRows().length;
    $('#previewCount').textContent = total ? `${left} de ${total} IP(s)` : '';
    $('#btnConfirmImport').disabled = left === 0;
    $('#btnRestoreRows').hidden = left === total;
  }

  async function confirmImport() {
    if (!allowEdit('importar planilhas')) return;
    const d = state.importData;
    if (!d) return;

    // Usa o que está na tela (o usuário pode ter ajustado qualquer campo)
    const domRows = $$('#previewTable .pv-row').filter(el => !el.hidden);
    const rows = domRows.length ? domRows.map(el => ({
      category: el.querySelector('.row-cat')?.value || '',
      name: (el.querySelector('.row-name')?.value || '').trim(),
      ip: (el.querySelector('.row-ip')?.value || '').trim(),
      port: Number(el.querySelector('.row-port')?.value),
      note: (el.querySelector('.row-note')?.value || '').trim(),
    })) : importRows();

    if (!rows.length) { toast('Nenhum IP válido encontrado na planilha.', 'err'); return; }

    const fallbackCat = $('#importTarget').value || state.importForcedCat || fallbackCategoryKey();
    const items = rows.map(r => {
      let category = CAT_LABEL[r.category] ? r.category : fallbackCat;
      if (!CAT_LABEL[category]) category = fallbackCategoryKey();
      const ip = String(r.ip || '').trim();
      if (!ip) return null;
      return {
        name: String(r.name || '').trim() || ip,
        ip,
        port: Number(r.port) || state.settings.port,
        category,
        note: String(r.note || '').trim(),
        phone: '', address: '', label: '',
      };
    }).filter(Boolean);
    if (!items.length) { toast('Nenhum IP válido encontrado na planilha.', 'err'); return; }

    const replace = $('#chkReplace').checked;
    const btn = $('#btnConfirmImport');
    btn.disabled = true;

    try {
      if (state.serverMode) {
        const r = await apiJson('/api/ips/import', {
          method: 'POST',
          body: JSON.stringify({ items, mode: replace ? 'replace-ips' : 'merge' }),
        }, 30000);
        await loadFromServer();
        render(); restartTimer();
        hideModal('modalImport');
        toast(`Importação concluída: ${r.unitsAdded || 0} unidade(s) nova(s), ${r.ipsAdded || 0} IP(s) novo(s)${r.skipped ? ` · ${r.skipped} ignorado(s)` : ''}.`, 'ok', 5000);
      } else {
        if (replace) {
          const cats = new Set(items.map(i => i.category));
          state.units = state.units.filter(u => !cats.has(u.category));
        }
        let added = 0;
        items.forEach(i => {
          let unit = state.units.find(u => u.category === i.category && norm(u.name) === norm(i.name));
          if (!unit) {
            unit = { id: uid(), name: i.name, category: i.category, note: i.note || '', phone: '', address: '', ips: [] };
            state.units.push(unit);
          }
          if (!unit.ips.some(t => t.ip === i.ip)) {
            unit.ips.push({
              id: uid(), ip: i.ip, port: i.port, label: '',
              status: 'unknown', ms: null, loss: null, via: null, lastCheck: null, lastChange: null,
            });
            added++;
          }
        });
        flattenUnits(); save(); render(); restartTimer();
        hideModal('modalImport');
        toast(`${added} IP(s) importado(s).`, 'ok', 4500);
      }
      if (state.settings.monitor) setTimeout(() => { if (!state.checking) checkAll(); }, 500);
    } catch (e) {
      toast('Falha na importação: ' + e.message, 'err', 6000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ----------------------------- Exportação ---------------------------- */
  function statusLabel(i) {
    return { online: 'Online', offline: 'Offline', checking: 'Verificando', unknown: 'Não verificado' }[i.status] || '—';
  }
  function itemsToRows(items, catKey) {
    return items.map(i => ({
      Unidade: i.name,
      IP: i.ip,
      Porta: i.port,
      Protocolo: PROBE_LABEL[i.probe] || 'Automático',
      Rotulo: i.label || '',
      Categoria: CAT_LABEL[catKey || i.category] || i.category,
      Status: statusLabel(i),
      Latencia_ms: i.ms ?? '',
      Ultima_Verificacao: i.lastCheck ? fmtDate(i.lastCheck) : '',
      Telefone: i.phone || '',
      Endereco: i.address || '',
      Observacao: i.note || '',
    }));
  }
  function unitsToRows(units) {
    return units.map(u => ({
      Unidade: u.name,
      Qtd_IPs: u.ips.length,
      IPs: u.ips.map(t => `${t.ip}${t.port && t.port !== 80 ? `:${t.port}` : ''}`).join(' · '),
      Categoria: CAT_LABEL[u.category] || u.category,
      Telefone: u.phone || '',
      Endereco: u.address || '',
      Observacao: u.note || '',
    }));
  }
  function writeWorkbook(sheets, fileName) {
    const wb = XLSX.utils.book_new();
    sheets.forEach(({ name, rows }) => {
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Unidade: '', IP: '', Porta: '', Categoria: '', Status: '' }]);
      XLSX.utils.book_append_sheet(wb, ws, name.substring(0, 31));
    });
    XLSX.writeFile(wb, fileName);
    toast(`Planilha "${fileName}" exportada.`, 'ok');
  }
  function exportCategory(catKey) {
    if (!canEdit()) return;
    const units = state.units.filter(u => u.category === catKey);
    const items = units.flatMap(u => u.ips);
    if (!units.length) { toast('Não há unidades nesta categoria para exportar.', 'warn'); return; }
    writeWorkbook([
      { name: CAT_LABEL[catKey], rows: itemsToRows(items, catKey) },
      { name: 'Unidades', rows: unitsToRows(units) },
    ], `unidades_${catKey}_${dateStamp()}.xlsx`);
  }
  function exportAll() {
    if (!canEdit()) return;
    if (!state.units.length) { toast('Não há unidades para exportar.', 'warn'); return; }
    const sheets = [
      { name: 'Unidades', rows: unitsToRows(state.units) },
      { name: 'Todos os IPs', rows: itemsToRows(state.items) },
    ];
    CATEGORIES.forEach(c => {
      const units = state.units.filter(u => u.category === c.key);
      if (!units.length) return;
      sheets.push({ name: c.label, rows: itemsToRows(units.flatMap(u => u.ips), c.key) });
    });
    writeWorkbook(sheets, `unidades_ips_${dateStamp()}.xlsx`);
  }
  function openExport(cat) {
    if (!allowEdit('exportar listas')) return;
    state.exportCat = cat;
    const units = state.units.filter(u => u.category === cat);
    const ips = units.reduce((n, u) => n + u.ips.length, 0);
    $('#exportUnitName').textContent = `${CAT_LABEL[cat]} · ${units.length} unidade(s) · ${ips} IP(s)`;
    const radio = document.querySelector('input[name="exportMode"][value="unit"]');
    if (radio) radio.checked = true;
    showModal('modalExport');
  }
  function doExport() {
    if (!allowEdit('exportar listas')) return;
    const mode = document.querySelector('input[name="exportMode"]:checked')?.value || 'unit';
    hideModal('modalExport');
    if (mode === 'all') exportAll();
    else exportCategory(state.exportCat);
  }
  function downloadTemplate() {
    if (!allowEdit('baixar o modelo de planilha')) return;
    const rows = [
      { Unidade: 'UBS Centro', IP: '10.10.0.11', Porta: 80, Categoria: 'UBS', Observacao: 'Roteador principal' },
      { Unidade: 'EMEF Municipal', IP: '10.10.1.20', Porta: 80, Categoria: 'Escolas', Observacao: 'Portaria' },
      { Unidade: 'CRAS Centro', IP: '10.10.2.10', Porta: 80, Categoria: 'Social', Observacao: 'Recepção' },
      { Unidade: 'Servidor de Banco', IP: '10.10.9.5', Porta: 80, Categoria: 'Sistemas', Observacao: 'TI' },
    ];
    writeWorkbook([{ name: 'Modelo', rows }], 'modelo_ips.xlsx');
  }
  function dateStamp() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}`;
  }

  /* ----------------------------- Modais -------------------------------- */
  function showModal(id) { $('#' + id).hidden = false; document.body.style.overflow = 'hidden'; }
  function hideModal(id) {
    $('#' + id).hidden = true;
    if (!$$('.modal-backdrop:not([hidden])').length) document.body.style.overflow = '';
  }

  /* ------------------------ Unidade: adicionar / editar ---------------- */
  function isValidTarget(value) {
    const s = String(value || '').trim();
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) return s.split('.').every(p => Number(p) <= 255);
    if (/^[\d.]+$/.test(s)) return false;
    return /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i.test(s);
  }

  function unitIpRowHtml(t = {}) {
    const probe = PROBE_LABEL[t.probe] ? t.probe : '';
    const opts = Object.entries(PROBE_LABEL).map(([v, label]) =>
      `<option value="${v}"${v === probe ? ' selected' : ''}>${label}</option>`).join('');
    return `
      <div class="unit-ip-row" data-ip-id="${esc(t.id || '')}" data-port="${esc(t.port || '')}">
        <input class="uip-ip" value="${esc(t.ip || '')}" placeholder="10.10.0.15" aria-label="Endereço IP" autocomplete="off" title="Aceita IP ou IP:porta (ex.: 203.0.113.10:9000)">
        <select class="uip-probe" aria-label="Protocolo de verificação" title="Protocolo usado para verificar este IP">${opts}</select>
        <input class="uip-label" value="${esc(t.label || '')}" placeholder="Rótulo (opcional)" aria-label="Rótulo" autocomplete="off">
        <button type="button" class="mini-btn del" data-remove-ip title="Remover IP" aria-label="Remover IP">✕</button>
      </div>`;
  }

  function renderUnitIpsMain(ips) {
    const list = Array.isArray(ips) ? ips : [];
    $('#unitIpListMain').innerHTML = list.length
      ? list.map(unitIpRowHtml).join('')
      : '<div class="unit-ip-empty">Nenhum IP cadastrado. A unidade pode ficar assim e receber IPs depois.</div>';
  }

  function addUnitIpRowMain() {
    const empty = $('#unitIpListMain .unit-ip-empty');
    if (empty) empty.remove();
    $('#unitIpListMain').insertAdjacentHTML('beforeend', unitIpRowHtml({}));
    const rows = $$('#unitIpListMain .unit-ip-row');
    const last = rows[rows.length - 1];
    if (last) last.querySelector('.uip-ip').focus();
  }

  function collectUnitIpsMain() {
    const rows = $$('#unitIpListMain .unit-ip-row');
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const raw = row.querySelector('.uip-ip').value.trim();
      if (!raw) continue;
      const parsed = extractIp(raw);
      const ip = parsed && parsed.ip ? parsed.ip : raw;
      if (!isValidTarget(ip)) return { error: `IP/host inválido: ${raw}` };
      if (seen.has(ip)) return { error: `O IP ${ip} foi informado mais de uma vez.` };
      seen.add(ip);
      const probe = row.querySelector('.uip-probe')?.value || '';
      const keptPort = Number(row.dataset.port) || 0;
      const port = parsed?.port || keptPort || defaultPortForProbe(probe);
      if (port < 1 || port > 65535) return { error: 'A porta deve estar entre 1 e 65535.' };
      out.push({
        id: row.dataset.ipId || undefined,
        ip,
        port,
        label: row.querySelector('.uip-label').value.trim(),
        probe,
      });
    }
    return { ips: out };
  }

  function openAdd(id, presetCat) {
    if (!allowEdit(id ? 'editar unidades' : 'cadastrar unidades')) return;
    const unit = id ? unitById(id) : null;
    refreshCategorySelects();
    const cat = unit
      ? unit.category
      : (CAT_LABEL[presetCat] ? presetCat : (CAT_LABEL[state.lastCategory] ? state.lastCategory : (CATEGORIES[0] ? CATEGORIES[0].key : 'ubs')));
    $('#editId').value = unit ? unit.id : '';
    $('#addTitle').textContent = unit ? 'Editar unidade' : 'Cadastrar unidade';
    $('#addSub').textContent = unit
      ? 'Altere os contatos e gerencie os IPs desta unidade.'
      : 'Cadastre nome, endereço e telefone. Os IPs são opcionais e podem ser adicionados depois.';
    $('#fldName').value = unit ? unit.name : '';
    $('#fldCategory').value = cat;
    $('#fldPhone').value = unit ? (unit.phone || '') : '';
    $('#fldAddress').value = unit ? (unit.address || '') : '';
    $('#fldNote').value = unit ? (unit.note || '') : '';
    renderUnitIpsMain(unit ? unit.ips : []);
    $('#btnDeleteFromModal').hidden = !unit;
    $('#btnDeleteFromModal').textContent = 'Excluir unidade';
    $('#btnSaveIp').textContent = unit ? 'Salvar alterações' : 'Cadastrar unidade';
    showModal('modalAdd');
    setTimeout(() => $('#fldName').focus(), 50);
  }

  function isValidIpv4(s) {
    const p = String(s).split('.');
    return p.length === 4 && p.every(x => /^\d{1,3}$/.test(x) && Number(x) <= 255);
  }

  async function saveIp() {
    if (!allowEdit('salvar unidades')) return;
    const id = $('#editId').value;
    const name = $('#fldName').value.trim();
    if (!name) { toast('Informe o nome da unidade.', 'warn'); $('#fldName').focus(); return; }
    const category = CAT_LABEL[$('#fldCategory').value] ? $('#fldCategory').value : fallbackCategoryKey();
    const collected = collectUnitIpsMain();
    if (collected.error) { toast(collected.error, 'warn'); return; }
    const ips = collected.ips;
    const body = {
      name,
      category,
      phone: $('#fldPhone').value.trim(),
      address: $('#fldAddress').value.trim(),
      note: $('#fldNote').value.trim(),
      ips,
    };

    const btn = $('#btnSaveIp');
    btn.disabled = true;
    try {
      if (state.serverMode) {
        await apiJson(id ? `/api/ips/${encodeURIComponent(id)}` : '/api/ips', {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(body),
        });
        await loadFromServer();
      } else {
        for (const t of ips) {
          const owner = state.units.find(u => u.id !== id && u.ips.some(x => x.ip === t.ip));
          if (owner) throw new Error(`O IP ${t.ip} já está cadastrado na unidade "${owner.name}".`);
        }
        const unit = id ? unitById(id) : null;
        if (unit) {
          const old = new Map(unit.ips.map(t => [t.id, t]));
          Object.assign(unit, { name, category, phone: body.phone, address: body.address, note: body.note });
          unit.ips = ips.map(t => {
            const prev = t.id ? old.get(t.id) : null;
            return {
              id: prev ? prev.id : uid(),
              ip: t.ip, port: t.port, label: t.label, probe: t.probe || '',
              status: prev ? prev.status : 'unknown',
              ms: prev ? prev.ms : null,
              loss: prev ? prev.loss : null,
              via: prev ? prev.via : null,
              lastCheck: prev ? prev.lastCheck : null,
              lastChange: prev ? prev.lastChange : null,
            };
          });
        } else {
          state.units.push({
            id: uid(), name, category, phone: body.phone, address: body.address, note: body.note,
            ips: ips.map(t => ({
              id: uid(), ip: t.ip, port: t.port, label: t.label, probe: t.probe || '',
              status: 'unknown', ms: null, loss: null, via: null, lastCheck: null, lastChange: null,
            })),
          });
        }
        flattenUnits();
        save();
      }
      state.lastCategory = category;
      render(); restartTimer(); hideModal('modalAdd');
      toast(id ? 'Unidade atualizada.' : `Unidade cadastrada em ${CAT_LABEL[category]}.`, 'ok');
      if (ips.length && state.settings.monitor) setTimeout(() => { if (!state.checking) checkAll(); }, 400);
    } catch (e) {
      toast(e.message, 'err', 6000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------------ Excluir ------------------------------ */
  async function deleteUnit(id) {
    if (!allowEdit('excluir unidades')) return;
    const unit = unitById(id);
    if (!unit) return;
    const count = unit.ips.length;
    if (!confirm(`Excluir "${unit.name}"${count ? ` e seus ${count} IP(s)` : ''}?`)) return;
    try {
      if (state.serverMode) {
        await apiJson(`/api/ips/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await loadFromServer();
      } else {
        state.units = state.units.filter(u => u.id !== id);
        flattenUnits(); save();
      }
      render();
      toast('Unidade excluída.', 'ok');
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  }

  async function deleteTarget(unitId, targetId) {
    if (!allowEdit('excluir IPs')) return;
    const unit = unitById(unitId);
    const target = targetById(targetId);
    if (!unit || !target) return;
    if (!confirm(`Excluir o IP ${target.ip} da unidade "${unit.name}"?`)) return;
    try {
      if (state.serverMode) {
        await apiJson(`/api/units/${encodeURIComponent(unitId)}/ips/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
        await loadFromServer();
      } else {
        unit.ips = unit.ips.filter(t => t.id !== targetId);
        flattenUnits(); save();
      }
      render();
      toast('IP excluído.', 'ok');
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  }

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
    if (link) {
      if (SUPERVISOR_URL) {
        link.href = SUPERVISOR_URL + '/';
        link.textContent = SUPERVISOR_URL.replace(/^http:\/\//, '');
      } else {
        link.hidden = true;
      }
    }
    // Em outra máquina não existe supervisor local para controlar.
    if (!SUPERVISOR_URL) {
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
