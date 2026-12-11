/* ============================================================
   Monitor de Unidades — Tela de login e bloqueio rápido
   ------------------------------------------------------------
   Extraído de auth.js para manter cada arquivo abaixo de 500 linhas.
   Usa a sessão e a API definidas em auth.js.
   ============================================================ */
'use strict';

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
        <span class="auth-ui">UI 3.12</span>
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
      success(data.user, !!(remember && remember.checked), !!data.mustChangePassword);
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

  function success(user, remember, mustChange = false) {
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

    /* Senha de fábrica: não entrega o painel até o admin escolher uma senha
       própria. O servidor também bloqueia a API enquanto a marca existir. */
    if (mustChange) {
      showPasswordGate(user);
      return;
    }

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
      if (data.mustChangePassword) {
        current = { ...current, n: data.user.name, r: data.user.role, role: data.user.role };
        writeSession(current, remember);
        unlockScreen();
        showPasswordGate(data.user);
        return;
      }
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

bootAuth();
