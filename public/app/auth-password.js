'use strict';
/* ============================================================
   Troca obrigatória da senha de fábrica do administrador.
   ------------------------------------------------------------
   Carregado antes de auth.js; só usa funções globais no momento
   em que o formulário é enviado.
   ============================================================ */

function showPasswordGate(user) {
  if (document.getElementById('pwGate')) return;
  const who = user && user.name ? user.name : 'administrador';
  const gate = document.createElement('div');
  gate.className = 'auth-gate pw-gate';
  gate.id = 'pwGate';
  gate.innerHTML = `
  <div class="auth-grid" aria-hidden="true"></div>
  <div class="auth-glow glow-a" aria-hidden="true"></div>
  <div class="auth-glow glow-b" aria-hidden="true"></div>

  <main class="auth-shell pw-shell">
    <form class="auth-card" id="pwForm" novalidate>
      <div class="auth-card-head">
        <span class="auth-eyebrow">Primeiro acesso</span>
        <h2>Defina uma senha própria</h2>
        <p>${esc(who)}, a senha de fábrica ainda está ativa. Troque agora para liberar o painel.</p>
      </div>

      <label class="auth-field" for="pwCurrent">
        <span>Senha atual</span>
        <div class="auth-input">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
          <input id="pwCurrent" type="password" autocomplete="current-password" placeholder="A senha de fábrica" required>
        </div>
      </label>

      <label class="auth-field" for="pwNext">
        <span>Nova senha</span>
        <div class="auth-input">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l8 4v5c0 5-3.4 8.2-8 9-4.6-.8-8-4-8-9V7z"/></svg>
          <input id="pwNext" type="password" autocomplete="new-password" minlength="10" placeholder="Mínimo de 10 caracteres" required>
        </div>
      </label>

      <label class="auth-field" for="pwConfirm">
        <span>Confirmar nova senha</span>
        <div class="auth-input">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>
          <input id="pwConfirm" type="password" autocomplete="new-password" minlength="10" placeholder="Repita a nova senha" required>
        </div>
      </label>

      <div class="auth-error" id="pwError" role="alert" hidden></div>

      <button class="auth-submit" id="pwSubmit" type="submit">
        <span class="auth-spinner" aria-hidden="true"></span>
        <span class="auth-submit-label">Salvar nova senha</span>
        <span class="auth-arrow" aria-hidden="true">→</span>
      </button>

      <p class="auth-note"><button type="button" id="pwExit">Sair e entrar com outra conta</button></p>
    </form>
  </main>`;
  document.body.appendChild(gate);
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('pwCurrent')?.focus(), 80);

  const form = document.getElementById('pwForm');
  const error = document.getElementById('pwError');
  const submit = document.getElementById('pwSubmit');
  const fail = text => {
    error.hidden = false;
    error.textContent = text;
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake');
  };
  const busy = on => {
    submit.disabled = on;
    submit.classList.toggle('busy', on);
  };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const current = document.getElementById('pwCurrent').value;
    const next = document.getElementById('pwNext').value;
    if (!current || !next) return fail('Preencha a senha atual e a nova senha.');
    if (next !== document.getElementById('pwConfirm').value) return fail('A confirmação não confere.');
    if (next.length < 10) return fail('A nova senha precisa ter pelo menos 10 caracteres.');
    if (next === current) return fail('A nova senha precisa ser diferente da atual.');
    error.hidden = true;
    busy(true);
    try {
      await apiFetch('/api/auth/password', { method: 'POST', body: { current, next } });
      error.hidden = false;
      error.classList.add('info');
      error.textContent = 'Senha alterada. Recarregando o painel…';
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      busy(false);
      fail(err.message || 'Não foi possível trocar a senha.');
    }
  });

  document.getElementById('pwExit').addEventListener('click', () => {
    logout('Defina uma nova senha para continuar.');
  });
}
