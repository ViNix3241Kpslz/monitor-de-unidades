/* ============================================================
   Monitor de Unidades — Autenticação e perfis de acesso
   ------------------------------------------------------------
   - Tela de login antes de liberar o painel
   - Perfis:
       admin  -> controle total
       teste  -> somente visualização (sem adicionar, editar,
                 excluir, importar, exportar ou mexer na base)
   - Sessão real no servidor (cookie HttpOnly `psid`)
   - Bloqueio temporário após 5 tentativas erradas
   - Encerra a sessão por inatividade

   As contas, as senhas e a sessão são validadas pelo servidor
   (tabela `panel_users`). Este arquivo cuida da interface e guarda
   apenas uma cópia da sessão para acelerar a pintura da tela.
   ============================================================ */
(() => {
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

  const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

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

  /* ---------------------------- Tela de login ------------------------- */
  const GATE_HTML = `
  <div class="auth-grid" aria-hidden="true"></div>
  <div class="auth-glow glow-a" aria-hidden="true"></div>
  <div class="auth-glow glow-b" aria-hidden="true"></div>

  <main class="auth-shell">
    <section class="auth-hero">
      <div class="auth-hero-top">
        <div class="auth-logo" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/>
            <line x1="6" y1="7" x2="6.01" y2="7"/><line x1="6" y1="17" x2="6.01" y2="17"/>
            <path d="M10 7h8M10 17h8"/>
          </svg>
        </div>
        <span class="auth-ui">UI 3.8</span>
      </div>

      <h1>Unidades e IPs<br><span>Online.</span></h1>
      <p class="auth-lead">Acompanhe em tempo real as unidades de saúde, escolas, assistência social e sistemas da rede — status, latência e histórico em um só painel.</p>

      <ul class="auth-points">
        <li><i>📡</i><div><b>Monitoramento contínuo</b><span>online/offline, latência e uptime por unidade</span></div></li>
        <li><i>📊</i><div><b>Histórico e relatórios</b><span>quedas, incidentes e disponibilidade de 24h a 30 dias</span></div></li>
        <li><i>🔐</i><div><b>Perfis de acesso</b><span>administração completa ou somente visualização</span></div></li>
      </ul>

      <div class="auth-hero-foot">
        <span class="auth-live"><i></i> Servidor · ${location.hostname || 'local'}</span>
        <span id="authClock">--:--</span>
      </div>
    </section>

    <form class="auth-card" id="authForm" novalidate>
      <div class="auth-card-head">
        <span class="auth-eyebrow">Acesso restrito</span>
        <h2>Entrar no painel</h2>
        <p>Informe seu usuário e senha para continuar.</p>
      </div>

      <label class="auth-field" for="authUser">
        <span>Usuário</span>
        <div class="auth-input">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>
          <input id="authUser" name="username" type="text" autocomplete="username" spellcheck="false" placeholder="Seu usuário" required>
        </div>
      </label>

      <label class="auth-field" for="authPass">
        <span>Senha</span>
        <div class="auth-input">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
          <input id="authPass" name="password" type="password" autocomplete="current-password" placeholder="Sua senha" required>
          <button type="button" class="auth-eye" id="authEye" aria-label="Mostrar senha" title="Mostrar senha">👁</button>
        </div>
      </label>

      <div class="auth-caps" id="authCaps" hidden>⇪ Caps Lock está ativado</div>
      <div class="auth-error" id="authError" role="alert" hidden></div>

      <div class="auth-row">
        <label class="auth-remember"><input type="checkbox" id="authRemember"> Manter conectado</label>
        <span class="auth-secure">🔒 sessão no servidor</span>
      </div>

      <button class="auth-submit" id="authSubmit" type="submit">
        <span class="auth-spinner" aria-hidden="true"></span>
        <span class="auth-submit-label">Entrar</span>
        <span class="auth-arrow" aria-hidden="true">→</span>
      </button>

      <p class="auth-note">As credenciais são definidas pelo administrador do sistema.</p>
    </form>
  </main>

  <footer class="auth-foot">
    <span>Monitor de Unidades · autenticação no servidor</span>
    <span id="authFootDate">—</span>
  </footer>`;

  const LOCK_HTML = () => {
    const who = current ? esc(current.n) : 'usuário';
    return `
  <div class="auth-grid" aria-hidden="true"></div>
  <div class="auth-glow glow-a" aria-hidden="true"></div>
  <div class="auth-glow glow-b" aria-hidden="true"></div>

  <main class="auth-shell lock-shell">
    <form class="auth-card lock-card" id="authForm" novalidate>
      <div class="lock-badge" aria-hidden="true">🔒</div>
      <span class="auth-eyebrow">Tela bloqueada</span>
      <h2>Painel protegido</h2>
      <p class="lock-sub">Sessão de ${who}. Digite sua senha para voltar ao painel.</p>

      <label class="auth-field" for="authPass">
        <span>Senha</span>
        <div class="auth-input">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
          <input id="authPass" name="password" type="password" autocomplete="current-password" placeholder="Sua senha" required>
          <button type="button" class="auth-eye" id="authEye" aria-label="Mostrar senha" title="Mostrar senha">👁</button>
        </div>
      </label>

      <div class="auth-caps" id="authCaps" hidden>⇪ Caps Lock está ativado</div>
      <div class="auth-error" id="authError" role="alert" hidden></div>

      <button class="auth-submit" id="authSubmit" type="submit">
        <span class="auth-spinner" aria-hidden="true"></span>
        <span class="auth-submit-label">Desbloquear</span>
        <span class="auth-arrow" aria-hidden="true">→</span>
      </button>

      <div class="lock-links">
        <button type="button" id="lockExit">Sair da conta</button>
        <span class="lock-hint"><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>L</kbd> bloqueia a qualquer momento</span>
      </div>
    </form>
  </main>

  <footer class="auth-foot">
    <span>Monitor de Unidades · tela bloqueada</span>
    <span>O monitoramento continua em segundo plano</span>
  </footer>`;
  };

  function mountGate() {
    if (gateEl) return;
    gateEl = document.createElement('div');
    gateEl.className = 'auth-gate';
    gateEl.id = 'authGate';
    gateEl.innerHTML = GATE_HTML;
    document.body.appendChild(gateEl);
    applyRoleToDocument();
    startGateClock();
    bindGate();
  }

  function setError(text, kind = 'error') {
    const el = $('#authError');
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; el.classList.remove('info'); return; }
    el.hidden = false;
    el.textContent = text;
    el.classList.toggle('info', kind === 'info');
  }

  function setBusy(busy) {
    const btn = $('#authSubmit');
    if (!btn) return;
    btn.disabled = busy;
    btn.classList.toggle('busy', busy);
  }

  function startLockCountdown(login, until) {
    const btn = $('#authSubmit');
    const label = btn ? $('.auth-submit-label', btn) : null;
    if (label && !label.dataset.idle) label.dataset.idle = label.textContent;
    setBusy(true);
    let timer = null;
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(timer);
        setBusy(false);
        if (label) label.textContent = label.dataset.idle || 'Entrar';
        setError('Bloqueio encerrado. Você pode tentar novamente.', 'info');
        return;
      }
      if (label) label.textContent = `Aguarde ${left}s`;
      setError(`Muitas tentativas para "${login}". Aguarde ${left} segundo${left === 1 ? '' : 's'}.`);
    };
    tick();
    timer = setInterval(tick, 500);
  }

  function registerFail(login) {
    const locks = readLocks();
    const prev = locks[login];
    const expired = prev && prev.until && prev.until <= Date.now();
    const entry = prev && !expired ? prev : { fails: 0, until: 0 };
    entry.fails = (entry.fails || 0) + 1;
    if (entry.fails >= MAX_TRIES) {
      entry.until = Date.now() + LOCK_MS;
      entry.fails = 0;
    }
    locks[login] = entry;
    writeLocks(locks);
    if (entry.until > Date.now()) {
      startLockCountdown(login, entry.until);
      return;
    }
    const left = MAX_TRIES - entry.fails;
    setError(`Usuário ou senha incorretos. Restam ${left} tentativa${left === 1 ? '' : 's'}.`);
  }

  function bindGate() {
    const form = $('#authForm');
    const userInput = $('#authUser');
    const passInput = $('#authPass');
    const eye = $('#authEye');

    const lockMsg = safeGet(sessionStorage, MSG_KEY);
    if (lockMsg) {
      safeDel(sessionStorage, MSG_KEY);
      setError(lockMsg, 'info');
    }

    userInput.addEventListener('input', () => setError(''));
    eye.addEventListener('click', () => {
      const show = passInput.type === 'password';
      passInput.type = show ? 'text' : 'password';
      eye.textContent = show ? '🙈' : '👁';
      eye.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
      eye.title = show ? 'Ocultar senha' : 'Mostrar senha';
      passInput.focus();
    });

    const caps = (e) => {
      const el = $('#authCaps');
      if (!el || typeof e.getModifierState !== 'function') return;
      el.hidden = !e.getModifierState('CapsLock');
    };
    passInput.addEventListener('keydown', caps);
    passInput.addEventListener('keyup', caps);
    passInput.addEventListener('blur', () => { const el = $('#authCaps'); if (el) el.hidden = true; });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      attemptLogin();
    });

    setTimeout(() => {
      if (passInput.value) return;
      (userInput.value ? passInput : userInput).focus();
    }, 120);
  }

  async function attemptLogin() {
    const userInput = $('#authUser');
    const passInput = $('#authPass');
    const remember = $('#authRemember');
    const login = normalizeUser(userInput.value);
    const pass = passInput.value;

    if (!login) { setError('Informe o usuário.'); userInput.focus(); return; }
    if (!pass) { setError('Informe a senha.'); passInput.focus(); return; }

    const lock = lockFor(login);
    if (lock) { startLockCountdown(login, lock.until); return; }

    setBusy(true);
    setError('');
    userInput.blur();
    passInput.blur();
    await sleep(280);

    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: {
          username: login,
          password: pass,
          remember: !!(remember && remember.checked),
        },
      });
      const locks = readLocks();
      delete locks[login];
      writeLocks(locks);
      success(data.user, !!(remember && remember.checked));
    } catch (err) {
      setBusy(false);
      if (err.status) {
        registerFail(login);
        if (err.status === 429) setError(err.message);
      } else {
        setError('Não foi possível falar com o servidor. Verifique se ele está ligado.');
      }
      shake();
      passInput.value = '';
      passInput.focus();
    }
  }

  function shake() {
    const card = $('#authForm');
    if (!card) return;
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
    setTimeout(() => card.classList.remove('shake'), 500);
  }

  function success(user, remember) {
    const locks = readLocks();
    delete locks[user.username];
    writeLocks(locks);

    current = {
      u: user.username,
      n: user.name,
      r: user.role,
      role: user.role,
      icon: user.icon || (user.role === 'admin' ? '🛡️' : '👁️'),
      dom: user.domain || '',
      dname: user.domainName || '',
      exp: Date.now() + SESSION_MS,
      since: Date.now(),
    };

    writeSession(current, remember);
    applyRoleToDocument();

    const btn = $('#authSubmit');
    const label = btn ? $('.auth-submit-label', btn) : null;
    if (btn) {
      btn.classList.remove('busy');
      btn.classList.add('done');
      btn.disabled = true;
    }
    if (label) label.textContent = `Bem-vindo, ${user.name.split(' ')[0]}`;

    setTimeout(() => {
      if (gateEl) {
        gateEl.classList.add('out');
        setTimeout(() => { if (gateEl) gateEl.remove(); gateEl = null; }, 400);
      }
      document.documentElement.dataset.auth = 'ok';
      document.body.style.overflow = '';
      if (current.role === 'admin') {
        migrateLocalUsers().catch(() => {});
        loadUsers().catch(() => {});
      }
      mountUserMenu();
      mountViewerBanner();
      startIdleWatch();
      document.dispatchEvent(new CustomEvent('monitor:auth-ready', { detail: { ...current } }));
    }, 520);
  }

  /* ------------------------- Bloqueio rápido de tela ------------------- */
  function lockScreen() {
    if (!current || lockEl) return;
    document.querySelectorAll('.modal-backdrop').forEach(m => { m.hidden = true; });
    document.querySelectorAll('.unit-tip').forEach(t => { t.hidden = true; });

    lockEl = document.createElement('div');
    lockEl.className = 'auth-gate lock-gate';
    lockEl.id = 'lockGate';
    lockEl.innerHTML = LOCK_HTML();
    document.body.appendChild(lockEl);

    document.documentElement.dataset.auth = 'locked';
    document.body.classList.add('app-locked');
    document.dispatchEvent(new CustomEvent('monitor:auth-locked'));
    bindLockGate();

    const lock = lockFor(current.u);
    if (lock) startLockCountdown(current.u, lock.until);
    else setBusy(false);
    setTimeout(() => $('#authPass')?.focus(), 120);
  }

  function unlockScreen() {
    const el = lockEl;
    lockEl = null;
    document.documentElement.dataset.auth = 'ok';
    document.body.classList.remove('app-locked');
    document.body.style.overflow = '';
    lastTouch = Date.now();
    if (!el) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 400);
  }

  function bindLockGate() {
    const form = $('#authForm');
    const passInput = $('#authPass');
    const eye = $('#authEye');
    const exit = $('#lockExit');
    if (!form || !passInput) return;

    const caps = (e) => {
      const el = $('#authCaps');
      if (!el || typeof e.getModifierState !== 'function') return;
      el.hidden = !e.getModifierState('CapsLock');
    };
    passInput.addEventListener('keydown', caps);
    passInput.addEventListener('keyup', caps);
    passInput.addEventListener('blur', () => { const el = $('#authCaps'); if (el) el.hidden = true; });
    passInput.addEventListener('input', () => setError(''));

    if (eye) eye.addEventListener('click', () => {
      const show = passInput.type === 'password';
      passInput.type = show ? 'text' : 'password';
      eye.textContent = show ? '🙈' : '👁';
      eye.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
      eye.title = show ? 'Ocultar senha' : 'Mostrar senha';
      passInput.focus();
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      unlockAttempt();
    });

    if (exit) exit.addEventListener('click', () => logout());
  }

  async function unlockAttempt() {
    if (!current) { mountGate(); return; }
    const passInput = $('#authPass');
    const pass = passInput ? passInput.value : '';
    if (!pass) { setError('Informe a senha.'); passInput?.focus(); return; }

    const lock = lockFor(current.u);
    if (lock) { startLockCountdown(current.u, lock.until); return; }

    setBusy(true);
    setError('');
    await sleep(220);

    try {
      const remember = !!safeGet(localStorage, SESSION_KEY);
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { username: current.u, password: pass, remember },
      });
      current = {
        ...current,
        n: data.user.name, r: data.user.role, role: data.user.role,
        icon: data.user.icon || current.icon,
        dom: data.user.domain || '', dname: data.user.domainName || '',
        exp: Date.now() + SESSION_MS,
      };
      writeSession(current, remember);
      const locks = readLocks();
      delete locks[current.u];
      writeLocks(locks);
      unlockScreen();
    } catch (err) {
      setBusy(false);
      if (err.status) {
        registerFail(current.u);
        if (err.status === 429) setError(err.message);
      } else {
        setError('Não foi possível falar com o servidor. Verifique se ele está ligado.');
      }
      shake();
      passInput.value = '';
      passInput.focus();
    }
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
    lock: lockScreen,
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
  bootAuth();
})();
