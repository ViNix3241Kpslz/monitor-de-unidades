/* ============================================================
   Monitor de Unidades — Autenticação e perfis de acesso (núcleo)
   ------------------------------------------------------------
   Sessão, armazenamento, API do servidor, menu do usuário e boot.
   A tela de login/bloqueio fica em auth-login.js. Os dois scripts
   compartilham o escopo global lexical (carregados só em index.html).
   ============================================================ */
'use strict';

  const SESSION_KEY  = 'monitor-auth-session-v1';
  const LOCK_KEY     = 'monitor-auth-lock-v1';
  const LEGACY_USERS_KEY = 'monitor-auth-users-v1';
  const MSG_KEY      = 'monitor-auth-msg';
  const STORAGE_KEY  = 'monitor-unidades-v1';   // mesma chave do painel (tema)
  const SESSION_MS   = 8 * 60 * 60 * 1000;      // validade máxima da sessão
  const IDLE_MS      = { admin: 30 * 60 * 1000, viewer: 2 * 60 * 60 * 1000 };
  const MAX_TRIES    = 5;
  const LOCK_MS      = 30 * 1000;
  const API_BASE     = '';                      // sempre o mesmo servidor

  /* As contas e as senhas vivem no servidor (tabela panel_users). O navegador
     guarda apenas a sessão já autenticada e, por compatibilidade, uma cópia
     antiga de usuários que é migrada uma única vez após o login do admin. */

  const ALIASES = { administrador: 'admin', adm: 'admin', test: 'teste', visitante: 'teste', viewer: 'teste' };

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = window.MonitorUtil.esc;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  /* --------------------------- Armazenamento -------------------------- */
  function safeGet(store, key) {
    try { return store.getItem(key); } catch (_) { return null; }
  }
  function safeSet(store, key, value) {
    try { store.setItem(key, value); return true; } catch (_) { return false; }
  }
  function safeDel(store, key) {
    try { store.removeItem(key); } catch (_) { /* ignora */ }
  }

  function normalizeUser(value) {
    const key = String(value ?? '').trim().toLowerCase();
    return ALIASES[key] || key;
  }

  /* --------------------------- Servidor -------------------------------- */
  /* Toda a autenticação é feita no servidor. O navegador só guarda o
     resultado da sessão para pintar a tela mais rápido. */
  let usersCache = [];
  let usersLoaded = false;
  let usersPromise = null;

  async function apiFetch(path, options = {}) {
    const opts = { cache: 'no-store', credentials: 'same-origin', ...options };
    if (opts.body !== undefined && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(API_BASE + path, opts);
    let data = null;
    try { data = await res.json(); } catch (_) { /* resposta sem JSON */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || ('Falha de comunicação (' + res.status + ').'));
      err.status = res.status;
      throw err;
    }
    return data || {};
  }

  function loadUsers() {
    if (usersPromise) return usersPromise;
    usersPromise = apiFetch('/api/auth/users')
      .then(data => {
        usersCache = Array.isArray(data.items) ? data.items : [];
        usersLoaded = true;
        return usersCache.slice();
      })
      .finally(() => { usersPromise = null; });
    return usersPromise;
  }

  function listUsers() {
    if (!usersLoaded) loadUsers().catch(() => { /* a UI mostra o erro */ });
    return usersCache.slice();
  }

  async function createUser(payload = {}) {
    const data = await apiFetch('/api/auth/users', { method: 'POST', body: payload });
    await loadUsers().catch(() => {});
    document.dispatchEvent(new CustomEvent('monitor:users-changed', { detail: { action: 'create', username: data.item && data.item.username } }));
    return data.item;
  }

  async function updateUser(username, patch = {}) {
    const data = await apiFetch('/api/auth/users/' + encodeURIComponent(username), { method: 'PUT', body: patch });
    await loadUsers().catch(() => {});
    document.dispatchEvent(new CustomEvent('monitor:users-changed', { detail: { action: 'update', username } }));
    return data.item;
  }

  async function deleteUser(username) {
    await apiFetch('/api/auth/users/' + encodeURIComponent(username), { method: 'DELETE' });
    await loadUsers().catch(() => {});
    document.dispatchEvent(new CustomEvent('monitor:users-changed', { detail: { action: 'delete', username } }));
    return true;
  }

  async function exportUsers() {
    const data = await apiFetch('/api/auth/users/export');
    return JSON.stringify(data.export, null, 2);
  }

  async function importUsers(json, overwrite = false) {
    let data = json;
    if (typeof json === 'string') {
      try { data = JSON.parse(json); } catch (_) { throw new Error('Arquivo inválido: não é um JSON de usuários.'); }
    }
    const res = await apiFetch('/api/auth/users/import', { method: 'POST', body: { data, overwrite } });
    await loadUsers().catch(() => {});
    document.dispatchEvent(new CustomEvent('monitor:users-changed', { detail: { action: 'import' } }));
    return res;
  }

  /* Migra uma única vez os usuários que ficaram no navegador da versão
     anterior. O servidor aceita os hashes antigos e regrava com scrypt. */
  async function migrateLocalUsers() {
    const raw = safeGet(localStorage, LEGACY_USERS_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const users = parsed && parsed.users ? Object.values(parsed.users) : [];
      if (users.length) {
        await apiFetch('/api/auth/users/import', { method: 'POST', body: { data: { users }, overwrite: true } });
      }
      safeDel(localStorage, LEGACY_USERS_KEY);
    } catch (_) { /* tenta de novo no próximo login */ }
  }

  function slugUser(value) {
    return String(value ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().trim()
      .replace(/[^a-z0-9._-]+/g, '.')
      .replace(/[._-]{2,}/g, '.')
      .replace(/^[._-]+|[._-]+$/g, '')
      .slice(0, 32);
  }

  function readSession() {
    for (const store of [sessionStorage, localStorage]) {
      const raw = safeGet(store, SESSION_KEY);
      if (!raw) continue;
      try {
        const s = JSON.parse(raw);
        if (!s || !s.u || !s.exp || s.exp <= Date.now()) throw new Error('sessão inválida');
        return s;
      } catch (_) {
        safeDel(store, SESSION_KEY);
      }
    }
    return null;
  }

  function writeSession(session, remember) {
    const raw = JSON.stringify(session);
    safeDel(sessionStorage, SESSION_KEY);
    safeDel(localStorage, SESSION_KEY);
    if (remember) safeSet(localStorage, SESSION_KEY, raw);
    else safeSet(sessionStorage, SESSION_KEY, raw);
  }

  function clearSession() {
    safeDel(sessionStorage, SESSION_KEY);
    safeDel(localStorage, SESSION_KEY);
  }

  /* O bloqueio local dá retorno imediato; o servidor também limita
     tentativas por IP e é a autoridade final. */
  function readLocks() {
    try { return JSON.parse(safeGet(localStorage, LOCK_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function writeLocks(locks) {
    safeSet(localStorage, LOCK_KEY, JSON.stringify(locks));
  }
  function lockFor(login) {
    const entry = readLocks()[login];
    if (!entry || !entry.until || entry.until <= Date.now()) return null;
    return entry;
  }

  /* ------------------------------ Estado ------------------------------ */
  let current = readSession();
  let idleTimer = null;
  let lastTouch = Date.now();
  let gateEl = null;
  let lockEl = null;

  function applyRoleToDocument() {
    const role = current ? current.role : 'guest';
    document.documentElement.dataset.role = role;
    document.documentElement.dataset.auth = current ? 'ok' : 'locked';
  }

  function readTheme() {
    try {
      const saved = JSON.parse(safeGet(localStorage, STORAGE_KEY) || '{}');
      return saved && saved.settings && saved.settings.theme === 'dark' ? 'dark' : 'light';
    } catch (_) { return 'light'; }
  }

  /* --------------------------- Relógio do gate ------------------------ */
  let clockTimer = null;
  function startGateClock() {
    const time = $('#authClock');
    const date = $('#authFootDate');
    const tick = () => {
      const now = new Date();
      if (time) time.textContent = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      if (date) date.textContent = now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    };
    tick();
    clearInterval(clockTimer);
    clockTimer = setInterval(tick, 15000);
  }
  /* -------------------------- Sessão em andamento --------------------- */
  function startIdleWatch() {
    if (!current) return;
    lastTouch = Date.now();
    const touch = () => { lastTouch = Date.now(); };
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach(ev =>
      document.addEventListener(ev, touch, { passive: true, capture: true }));
    clearInterval(idleTimer);
    idleTimer = setInterval(() => {
      if (!current) return;
      const idle = Date.now() - lastTouch;
      if (Date.now() > current.exp) { logout('Sua sessão expirou. Entre novamente.'); return; }
      if (idle > (IDLE_MS[current.role] || IDLE_MS.admin)) logout('Sessão encerrada por inatividade.');
    }, 20000);
  }

  function logout(reason = '') {
    if (reason) safeSet(sessionStorage, MSG_KEY, reason);
    /* keepalive encerra a sessão no servidor mesmo com o reload em seguida. */
    try {
      fetch(API_BASE + '/api/auth/logout', {
        method: 'POST', credentials: 'same-origin', keepalive: true,
      }).catch(() => {});
    } catch (_) { /* sem rede: a sessão expira sozinha */ }
    clearSession();
    current = null;
    applyRoleToDocument();
    clearInterval(idleTimer);
    location.reload();
  }

  function switchUser() {
    logout('Escolha outro perfil para entrar.');
  }

  /* ----------------------------- Interface ---------------------------- */
  function mountUserMenu() {
    const host = $('.topbar-right');
    if (!host || $('.user-menu')) return;
    const isAdmin = current.role === 'admin';
    const initials = String(current.n || '?').split(/\s+/).filter(Boolean).slice(0, 2)
      .map(part => part[0]).join('').toUpperCase().slice(0, 2) || '?';
    if (!isAdmin) document.documentElement.classList.add('viewer-mode');
    else document.documentElement.classList.remove('viewer-mode');

    const menu = document.createElement('div');
    menu.className = 'user-menu';
    menu.innerHTML = `
      <button type="button" class="user-chip" id="userChip" aria-haspopup="true" aria-expanded="false" aria-label="Menu da conta" title="Conta · Ctrl+Shift+L bloqueia a tela">
        <span class="user-avatar" aria-hidden="true">${esc(initials)}</span>
        <span class="user-caret" aria-hidden="true">▾</span>
      </button>
      <div class="user-drop" id="userDrop" hidden>
        <div class="user-drop-head">
          <b>${esc(current.n)}</b>
          <span>${isAdmin ? 'Acesso total — pode cadastrar, importar e exportar' : 'Somente leitura — sem alterações nos dados'}</span>
          ${current.dom ? `<span class="user-drop-domain" title="Conta do domínio vinculada">🔗 ${esc(current.dom)}</span>` : ''}
        </div>
        ${isAdmin ? '<button type="button" data-auth="users">👥 Gerenciar usuários</button>' : ''}
        <button type="button" data-auth="lock">🔒 Bloquear tela <kbd>Ctrl+Shift+L</kbd></button>
        <button type="button" data-auth="switch">🔄 Trocar de usuário</button>
        <button type="button" data-auth="logout" class="danger">🚪 Sair</button>
      </div>`;
    host.appendChild(menu);

    const chip = $('#userChip');
    const drop = $('#userDrop');
    const close = () => {
      drop.hidden = true;
      chip.setAttribute('aria-expanded', 'false');
    };
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = drop.hidden;
      drop.hidden = !open;
      chip.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (e) => { if (!menu.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    menu.querySelector('[data-auth="lock"]').addEventListener('click', () => { close(); lockScreen(); });
    const usersBtn = menu.querySelector('[data-auth="users"]');
    if (usersBtn) usersBtn.addEventListener('click', () => {
      close();
      document.dispatchEvent(new CustomEvent('monitor:users-open'));
    });
    menu.querySelector('[data-auth="logout"]').addEventListener('click', () => logout());
    menu.querySelector('[data-auth="switch"]').addEventListener('click', switchUser);
  }

  function mountViewerBanner() {
    if (current.role !== 'viewer' || $('.role-banner')) return;
    const topbar = $('.topbar');
    if (!topbar) return;
    const banner = document.createElement('div');
    banner.className = 'role-banner';
    banner.innerHTML = `
      <span class="role-banner-ico" aria-hidden="true">👁️</span>
      <div>
        <b>Modo visualização</b>
        <span>Você pode acompanhar status, latência, contatos e histórico. Cadastros, importação e exportação estão desativados.</span>
      </div>
      <button type="button" id="roleBannerExit">Sair</button>`;
    topbar.insertAdjacentElement('afterend', banner);
    $('#roleBannerExit').addEventListener('click', () => logout());
  }

  /* ------------------------------- API -------------------------------- */
  window.MonitorAuth = {
    isAuthenticated: () => !!current,
    getSession: () => (current ? { ...current } : null),
    getRole: () => (current ? current.role : null),
    isAdmin: () => !!current && current.role === 'admin',
    isViewer: () => !!current && current.role === 'viewer',
    canWrite: () => !!current && current.role === 'admin',
    lock: () => lockScreen(),
    isLocked: () => !!lockEl,
    logout,
    switchUser,
    /* Gerenciamento de usuários (somente admin) */
    listUsers,
    loadUsers,
    createUser,
    updateUser,
    deleteUser,
    exportUsers,
    importUsers,
    isUsernameAvailable: (value) => !usersCache.some(u => u.username === slugUser(value)),
    suggestUsername: (value) => slugUser(value),
  };

  /* ------------------------------- Boot -------------------------------- */
  document.addEventListener('keydown', (e) => {
    if (!current) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && String(e.key).toLowerCase() === 'l') {
      e.preventDefault();
      lockScreen();
    }
  });

  document.documentElement.dataset.theme = readTheme();
  applyRoleToDocument();

  /* A sessão de verdade é o cookie HttpOnly do servidor. O cache local é só
     para pintar a tela enquanto /api/auth/me responde. */
  async function bootAuth() {
    let me = null;
    try { me = await apiFetch('/api/auth/me'); } catch (_) { me = null; }
    if (me && me.authenticated && me.user) {
      current = {
        u: me.user.username, n: me.user.name, r: me.user.role, role: me.user.role,
        icon: me.user.icon || (me.user.role === 'admin' ? '🛡️' : '👁️'),
        dom: me.user.domain || '', dname: me.user.domainName || '',
        exp: me.expires || (Date.now() + SESSION_MS),
        since: (current && current.since) || Date.now(),
      };
      writeSession(current, !!safeGet(localStorage, SESSION_KEY));
      if (me.mustChangePassword) {
        applyRoleToDocument();
        showPasswordGate(me.user);
        return;
      }
      if (current.role === 'viewer') document.documentElement.classList.add('viewer-mode');
      else document.documentElement.classList.remove('viewer-mode');
      mountUserMenu();
      mountViewerBanner();
      startIdleWatch();
      document.body.style.overflow = '';
      if (current.role === 'admin') {
        migrateLocalUsers().catch(() => {});
        loadUsers().catch(() => {});
      }
      document.dispatchEvent(new CustomEvent('monitor:auth-ready', { detail: { ...current } }));
      return;
    }
    clearSession();
    current = null;
    applyRoleToDocument();
    mountGate();
  }
