/* ============================================================
   Monitor de Unidades — Gerenciamento de usuários (admin)
   ------------------------------------------------------------
   - Lista, cria, edita, bloqueia e exclui usuários do painel
   - Vínculo com conta do domínio (Active Directory):
       * busca de pessoas no domínio (via servidor local)
       * detecção do usuário deste computador
       * validação da conta digitada manualmente
     A conta vinculada também funciona como nome de login.
   - Exporta/importa a lista (JSON) para replicar em outro PC

   Os usuários ficam no banco do servidor (tabela `panel_users`),
   com senha em scrypt + salt. A consulta ao domínio é feita pelo
   servidor local (http://127.0.0.1:8787) e exige que ele esteja
   ligado e o PC esteja no domínio. Sem servidor, o vínculo pode
   ser preenchido manualmente.
   ============================================================ */
(() => {
  'use strict';

  const auth = window.MonitorAuth;
  if (!auth) return;

  // O painel é servido pelo próprio servidor (não há mais modo file://).
  const API_BASE = '';
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = window.MonitorUtil.esc;

  const state = {
    open: false,
    view: 'list',          // list | form | created
    editing: null,         // username em edição
    users: [],
    query: '',
    domainQuery: '',
    draft: null,
    server: null,
    serverState: 'idle',   // idle | loading | ok | offline
    domainBusy: false,
    results: [],
    created: null,
    flash: null,
    formError: null,
  };

  /* ------------------------------- DOM -------------------------------- */
  let overlay = null;
  let flashTimer = null;

  function ensureDom() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'um-backdrop';
    overlay.id = 'usersModal';
    overlay.hidden = true;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    return overlay;
  }

  function bindGlobal() {
    document.addEventListener('monitor:users-open', () => open());
    document.addEventListener('monitor:auth-locked', () => close());
    document.addEventListener('keydown', (e) => {
      if (!state.open) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    }, true);
    document.addEventListener('monitor:users-changed', () => {
      if (!state.open) return;
      if (state.view === 'list') refreshUsers();
    });
  }

  function open() {
    if (!auth.isAdmin()) return;
    ensureDom();
    state.open = true;
    state.view = 'list';
    state.editing = null;
    state.draft = null;
    state.created = null;
    state.query = '';
    state.domainQuery = '';
    state.results = [];
    state.formError = null;
    state.flash = null;
    refreshUsers();
    render();
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    checkServer();
    setTimeout(() => { ($('#umSearch') || $('#umName'))?.focus(); }, 80);
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.view = 'list';
    state.editing = null;
    state.draft = null;
    state.created = null;
    state.results = [];
    state.formError = null;
    if (overlay) overlay.hidden = true;
    if (!$$('.modal-backdrop:not([hidden])').length) document.body.style.overflow = '';
  }

  async function refreshUsers() {
    try { state.users = await auth.loadUsers(); }
    catch (err) { state.users = []; flash(err.message || 'Não foi possível carregar os usuários.', 'err'); }
    render();
  }

  /* ------------------------------ Render ------------------------------ */
  function render() {
    ensureDom();
    overlay.innerHTML = `
      <section class="um-panel" role="dialog" aria-modal="true" aria-labelledby="umTitle">
        ${headHtml()}
        <div class="um-body" id="umBody">
          ${state.flash ? `<div class="um-flash ${state.flash.kind}">${esc(state.flash.text)}</div>` : ''}
          ${state.view === 'list' ? listHtml() : state.view === 'form' ? formHtml() : createdHtml()}
        </div>
        ${footHtml()}
      </section>
      <input type="file" id="umImportFile" accept="application/json,.json" hidden>`;
    bind();
  }

  function headHtml() {
    return `
      <header class="um-head">
        <div class="um-head-ico" aria-hidden="true">👥</div>
        <div class="um-head-txt">
          <h3 id="umTitle">Usuários do painel</h3>
          <p>${state.view === 'list'
            ? 'Crie acessos, defina o perfil e vincule a conta do domínio (Active Directory).'
            : state.view === 'form'
              ? (state.editing ? 'Edite os dados, o perfil ou a senha do usuário.' : 'Preencha os dados para liberar um novo acesso ao painel.')
              : 'Acesso criado com sucesso.'}</p>
        </div>
        <button type="button" class="um-close" data-action="close" aria-label="Fechar">&times;</button>
      </header>`;
  }

  function listHtml() {
    const counts = {
      total: state.users.length,
      admins: state.users.filter(u => u.role === 'admin' && !u.disabled).length,
      viewers: state.users.filter(u => u.role === 'viewer' && !u.disabled).length,
      blocked: state.users.filter(u => u.disabled).length,
    };
    const q = state.query.trim().toLowerCase();
    const list = state.users.filter(u => !q
      || String(u.name).toLowerCase().includes(q)
      || String(u.username).toLowerCase().includes(q)
      || String(u.domain).toLowerCase().includes(q));

    return `
      <div class="um-summary">
        <span class="um-chip"><b>${counts.total}</b> usuário${counts.total === 1 ? '' : 's'}</span>
        <span class="um-chip ok"><b>${counts.admins}</b> admin${counts.admins === 1 ? '' : 's'}</span>
        <span class="um-chip"><b>${counts.viewers}</b> leitura</span>
        ${counts.blocked ? `<span class="um-chip off"><b>${counts.blocked}</b> bloqueado${counts.blocked === 1 ? '' : 's'}</span>` : ''}
      </div>

      <div class="um-toolbar">
        <div class="um-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input id="umSearch" type="search" placeholder="Buscar por nome, usuário ou domínio" value="${esc(state.query)}">
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-action="export">⤓ Exportar</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="import">⤒ Importar</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="new">+ Novo usuário</button>
      </div>

      <div class="um-server" id="umServer">${serverStripHtml()}</div>

      <div class="um-list" id="umList">
        ${list.length ? list.map(rowHtml).join('') : `
          <div class="um-empty">
            <span aria-hidden="true">🔎</span>
            <b>${q ? 'Nenhum usuário encontrado' : 'Nenhum usuário cadastrado'}</b>
            <p>${q ? 'Tente outro termo de busca.' : 'Clique em “Novo usuário” para criar o primeiro acesso.'}</p>
          </div>`}
      </div>`;
  }

  function rowHtml(user) {
    const initials = String(user.name || user.username).split(/\s+/).filter(Boolean).slice(0, 2)
      .map(part => part[0]).join('').toUpperCase().slice(0, 2) || '?';
    const roleLabel = user.role === 'admin' ? 'Admin' : 'Somente leitura';
    return `
      <div class="um-row${user.disabled ? ' is-off' : ''}" data-user="${esc(user.username)}">
        <span class="um-avatar ${user.role}${user.disabled ? ' off' : ''}" aria-hidden="true">${esc(initials)}</span>
        <div class="um-who">
          <b>${esc(user.name)}${user.isSelf ? ' <em class="um-you">você</em>' : ''}</b>
          <span class="um-user-line">@${esc(user.username)}${user.builtin ? ' · <em>padrão</em>' : ''}</span>
          ${user.domain ? `<span class="um-domain-chip" title="Conta do domínio vinculada">🔗 ${esc(user.domain)}</span>` : ''}
        </div>
        <span class="um-badge ${user.role}">${roleLabel}</span>
        ${user.disabled ? '<span class="um-badge off">Bloqueado</span>' : ''}
        <span class="um-last" title="${user.lastLoginAt ? 'Último acesso' : 'Ainda não acessou'}">${esc(fmtLast(user.lastLoginAt))}</span>
        <div class="um-row-actions">
          <button type="button" class="mini-btn" data-action="edit" title="Editar usuário" aria-label="Editar ${esc(user.name)}">✎</button>
          ${user.builtin ? '' : `<button type="button" class="mini-btn danger" data-action="delete" title="Excluir usuário" aria-label="Excluir ${esc(user.name)}">✕</button>`}
        </div>
      </div>`;
  }

  function formHtml() {
    const d = state.draft || newDraft();
    const isEdit = state.view === 'form' && !!state.editing;
    return `
      <button type="button" class="um-back" data-action="back">← Voltar para a lista</button>

      <div class="um-grid">
        <label class="um-field">
          <span>Nome completo</span>
          <input id="umName" type="text" maxlength="60" placeholder="Ex.: João da Silva" value="${esc(d.name)}" autocomplete="off">
        </label>
        <label class="um-field">
          <span>Perfil de acesso</span>
          <select id="umRole" ${d.isSelf ? 'disabled title="Você não pode alterar o seu próprio perfil"' : ''}>
            <option value="viewer"${d.role === 'viewer' ? ' selected' : ''}>👁️ Somente leitura</option>
            <option value="admin"${d.role === 'admin' ? ' selected' : ''}>🛡️ Administrador (controle total)</option>
          </select>
        </label>
      </div>

      <label class="um-field">
        <span>Usuário de acesso</span>
        <div class="um-inline">
          <input id="umUsername" type="text" maxlength="32" placeholder="ex.: joao.silva" value="${esc(d.username)}" autocomplete="off" ${isEdit ? 'readonly' : ''}>
          ${isEdit ? '' : '<button type="button" class="btn btn-outline btn-sm" data-action="suggest">Sugerir</button>'}
        </div>
        <small>${isEdit
          ? 'O nome de acesso não pode ser alterado depois de criado.'
          : 'Letras minúsculas, números, ponto, hífen ou sublinhado (3 a 32 caracteres).'}</small>
      </label>

      <section class="um-domain">
        <div class="um-domain-head">
          <div>
            <b>🔗 Vínculo com o domínio</b>
            <span>Opcional — conecta este acesso a uma pessoa do Active Directory.</span>
          </div>
          ${d.domain ? `<span class="um-linked">Vinculado</span>` : ''}
        </div>

        <div class="um-domain-search">
          <input id="umDomainQ" type="search" placeholder="Buscar pessoa no domínio (nome ou login)" value="${esc(state.domainQuery || '')}" autocomplete="off">
          <button type="button" class="btn btn-outline btn-sm um-needs-server" data-action="domain-search">Buscar no domínio</button>
          <button type="button" class="btn btn-outline btn-sm um-needs-server" data-action="domain-local">💻 Este computador</button>
        </div>

        <div class="um-results" id="umResults" ${state.results.length ? '' : 'hidden'}>
          ${state.results.map((item, i) => `
            <button type="button" class="um-result" data-action="pick" data-index="${i}">
              <span class="um-result-ico" aria-hidden="true">${esc((item.displayName || item.sam || '?').trim().charAt(0).toUpperCase())}</span>
              <span class="um-result-txt">
                <b>${esc(item.displayName || item.sam || '(sem nome)')}</b>
                <small>${esc(item.sam || '')}${item.mail ? ' · ' + esc(item.mail) : ''}</small>
              </span>
              <span class="um-result-add">usar</span>
            </button>`).join('')}
        </div>

        <label class="um-field">
          <span>Conta do domínio</span>
          <div class="um-inline">
            <input id="umDomain" type="text" maxlength="120" placeholder="PREFEITURA\joao.silva" value="${esc(d.domain)}" autocomplete="off">
            <button type="button" class="btn btn-outline btn-sm um-needs-server" data-action="domain-check">Validar</button>
          </div>
          <small>Também serve para entrar no painel digitando <code>joao.silva</code>, <code>PREFEITURA\joao.silva</code> ou o e-mail corporativo.</small>
        </label>
        <div class="um-domain-info" id="umDomainInfo" ${d.domainName || state.domainInfo ? '' : 'hidden'}>${state.domainInfo || (d.domainName ? `✓ ${esc(d.domainName)}` : '')}</div>
      </section>

      <div class="um-grid">
        <label class="um-field">
          <span>Senha do painel</span>
          <div class="um-inline">
            <input id="umPass" type="password" maxlength="128" placeholder="${isEdit ? 'Deixe em branco para manter' : 'Mínimo 4 caracteres'}" autocomplete="new-password">
            <button type="button" class="btn btn-outline btn-sm" data-action="eye" title="Mostrar/ocultar senhas" aria-label="Mostrar senhas">👁</button>
            <button type="button" class="btn btn-outline btn-sm" data-action="generate" title="Gerar uma senha forte">🎲</button>
          </div>
        </label>
        <label class="um-field">
          <span>Confirmar senha</span>
          <input id="umPass2" type="password" maxlength="128" placeholder="Repita a senha" autocomplete="new-password">
        </label>
      </div>
      <div class="um-strength" id="umStrength" hidden>
        <i></i><i></i><i></i><i></i><i></i>
        <span>Força da senha</span>
      </div>

      ${isEdit ? `
        <label class="um-switch">
          <input type="checkbox" id="umActive" ${d.disabled ? '' : 'checked'} ${d.isSelf ? 'disabled' : ''}>
          <span>Usuário ativo <small>${d.isSelf ? '— você não pode bloquear o próprio acesso' : '— desmarque para impedir o login sem excluir o usuário'}</small></span>
        </label>` : ''}

      <div class="um-form-error" id="umFormError" ${state.formError ? '' : 'hidden'}>${state.formError ? esc(state.formError) : ''}</div>`;
  }

  function createdHtml() {
    const c = state.created;
    if (!c) return '';
    return `
      <div class="um-created">
        <div class="um-created-ico" aria-hidden="true">✓</div>
        <h4>${esc(c.name)} já pode entrar no painel</h4>
        <p>Entregue as credenciais abaixo. Por segurança, a senha não fica salva em texto — ela só aparece aqui.</p>
        <div class="um-cred"><span>Usuário</span><b>${esc(c.username)}</b></div>
        <div class="um-cred"><span>Senha</span><b>${esc(c.password)}</b></div>
        <div class="um-cred"><span>Perfil</span><b>${c.role === 'admin' ? 'Administrador — controle total' : 'Somente leitura'}</b></div>
        ${c.domain ? `<div class="um-cred"><span>Domínio</span><b>${esc(c.domain)}</b></div>` : ''}
        <div class="um-created-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="copy-cred">📋 Copiar credenciais</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="back">Voltar para a lista</button>
        </div>
      </div>`;
  }

  function footHtml() {
    if (state.view === 'form') {
      return `
        <footer class="um-foot">
          <span class="um-foot-note">${state.editing ? 'Alterações valem no próximo login.' : 'A senha é validada e guardada no servidor (scrypt + salt).'}</span>
          <button type="button" class="btn btn-ghost" data-action="back">Cancelar</button>
          <button type="button" class="btn btn-primary" data-action="save">${state.editing ? 'Salvar alterações' : 'Criar usuário'}</button>
        </footer>`;
    }
    if (state.view === 'created') {
      return '<footer class="um-foot"><span class="um-foot-note"></span><button type="button" class="btn btn-primary" data-action="close">Concluir</button></footer>';
    }
    return `
      <footer class="um-foot">
        <span class="um-foot-note">Usuários salvos no banco do servidor. Use <b>Exportar</b> para replicar em outro servidor.</span>
        <button type="button" class="btn btn-outline" data-action="close">Fechar</button>
      </footer>`;
  }

  /* ------------------------------- Ações ------------------------------ */
  function bindAction(el) {
    if (!el || el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', () => onAction(el.dataset.action, el));
  }

  function bindList(root = overlay) {
    $$('.um-row', root).forEach(row => {
      if (row.dataset.bound) return;
      row.dataset.bound = '1';
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        startEdit(row.dataset.user);
      });
    });
    $$('#umList [data-action]', root).forEach(bindAction);
  }

  function bind() {
    $$('[data-action]', overlay).forEach(el => {
      if (el.closest('#umResults')) return;
      if (el.closest('#umList')) return;
      bindAction(el);
    });
    bindList();

    const search = $('#umSearch');
    if (search) {
      search.addEventListener('input', () => {
        state.query = search.value;
        state.flash = null;
        const body = $('#umBody');
        if (!body) return;
        const list = listHtml();
        const holder = document.createElement('div');
        holder.innerHTML = list;
        // atualiza só a lista para não perder o foco da busca
        const currentList = $('#umList');
        const nextList = holder.querySelector('#umList');
        if (currentList && nextList) {
          currentList.replaceWith(nextList);
          bindList();
        }
      });
    }

    const name = $('#umName');
    if (name) {
      name.addEventListener('input', () => {
        const d = draft();
        d.name = name.value;
        if (!d.usernameTouched) {
          d.username = auth.suggestUsername(name.value);
          const userInput = $('#umUsername');
          if (userInput) userInput.value = d.username;
        }
        updateStrength();
      });
    }

    const username = $('#umUsername');
    if (username) {
      username.addEventListener('input', () => {
        const d = draft();
        d.username = username.value;
        d.usernameTouched = true;
      });
    }

    const role = $('#umRole');
    if (role) role.addEventListener('change', () => { draft().role = role.value === 'admin' ? 'admin' : 'viewer'; });

    const pass = $('#umPass');
    if (pass) pass.addEventListener('input', updateStrength);
    const pass2 = $('#umPass2');
    if (pass2) pass2.addEventListener('input', updateStrength);

    const active = $('#umActive');
    if (active) active.addEventListener('change', () => { draft().disabled = !active.checked; });

    const domain = $('#umDomain');
    if (domain) {
      domain.addEventListener('input', () => {
        const d = draft();
        d.domain = domain.value;
        d.domainName = '';
        state.domainInfo = '';
        const info = $('#umDomainInfo');
        if (info) info.hidden = true;
      });
      domain.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onAction('domain-check'); } });
    }

    const domainQ = $('#umDomainQ');
    if (domainQ) {
      domainQ.addEventListener('input', () => { state.domainQuery = domainQ.value; });
      domainQ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onAction('domain-search'); } });
    }

    const file = $('#umImportFile');
    if (file) file.addEventListener('change', importFile);

    updateStrength();
    updateServerButtons();
  }

  function onAction(action, el) {
    switch (action) {
      case 'close': close(); break;
      case 'new': startCreate(); break;
      case 'edit': {
        const row = el.closest('.um-row');
        if (row) startEdit(row.dataset.user);
        break;
      }
      case 'delete': {
        const row = el.closest('.um-row');
        if (row) removeUser(row.dataset.user);
        break;
      }
      case 'back': state.flash = null; showList(); break;
      case 'save': saveForm(); break;
      case 'suggest': {
        const d = draft();
        d.username = auth.suggestUsername(d.name || d.domain || '');
        d.usernameTouched = false;
        const input = $('#umUsername');
        if (input) input.value = d.username;
        break;
      }
      case 'generate': generatePassword(); break;
      case 'eye': togglePasswords(el); break;
      case 'domain-search': searchDomain(); break;
      case 'domain-local': useLocalAccount(); break;
      case 'domain-check': checkDomain(); break;
      case 'pick': {
        const index = Number(el.dataset.index);
        pickDomain(index);
        break;
      }
      case 'copy-cred': copyCredentials(el); break;
      case 'export': exportFile(); break;
      case 'import': $('#umImportFile')?.click(); break;
      default: break;
    }
  }

  function newDraft() {
    return {
      name: '', username: '', role: 'viewer', domain: '', domainName: '',
      password: '', confirm: '', disabled: false, isSelf: false,
      usernameTouched: false,
    };
  }

  function draft() {
    if (!state.draft) state.draft = newDraft();
    return state.draft;
  }

  function collectForm() {
    const d = draft();
    if ($('#umName')) d.name = $('#umName').value;
    if ($('#umUsername')) d.username = $('#umUsername').value;
    if ($('#umRole')) d.role = $('#umRole').value === 'admin' ? 'admin' : 'viewer';
    if ($('#umDomain')) d.domain = $('#umDomain').value;
    if ($('#umPass')) d.password = $('#umPass').value;
    if ($('#umPass2')) d.confirm = $('#umPass2').value;
    if ($('#umActive')) d.disabled = !$('#umActive').checked;
    return d;
  }

  function showList() {
    state.view = 'list';
    state.editing = null;
    state.draft = null;
    state.results = [];
    state.formError = null;
    state.domainInfo = '';
    refreshUsers();
  }

  function startCreate() {
    state.view = 'form';
    state.editing = null;
    state.draft = newDraft();
    state.results = [];
    state.formError = null;
    state.domainInfo = '';
    state.flash = null;
    render();
    setTimeout(() => $('#umName')?.focus(), 80);
  }

  function startEdit(username) {
    const user = state.users.find(u => u.username === username);
    if (!user) return;
    state.view = 'form';
    state.editing = user.username;
    state.draft = {
      name: user.name,
      username: user.username,
      role: user.role,
      domain: user.domain,
      domainName: user.domainName,
      password: '',
      confirm: '',
      disabled: user.disabled,
      isSelf: user.isSelf,
      usernameTouched: true,
    };
    state.results = [];
    state.formError = null;
    state.domainInfo = '';
    state.flash = null;
    render();
    setTimeout(() => $('#umName')?.focus(), 80);
  }

  async function saveForm() {
    const d = collectForm();
    state.formError = null;
    setFormError('');

    if (!d.name.trim()) return setFormError('Informe o nome completo.');
    if (d.password || d.confirm) {
      if (d.password !== d.confirm) return setFormError('As senhas não conferem. Preencha a senha e a confirmação.');
      if (d.password.length < 4) return setFormError('A senha precisa ter pelo menos 4 caracteres.');
    } else if (!state.editing) {
      return setFormError('Defina uma senha para o novo usuário.');
    }

    try {
      if (state.editing) {
        await auth.updateUser(state.editing, {
          name: d.name,
          role: d.role,
          domain: d.domain,
          domainName: d.domainName,
          disabled: d.disabled,
          password: d.password || undefined,
        });
        state.flash = { kind: 'ok', text: `Usuário "${d.name.trim()}" atualizado.` };
        showList();
      } else {
        const user = await auth.createUser({
          name: d.name,
          username: d.username,
          role: d.role,
          password: d.password,
          domain: d.domain,
          domainName: d.domainName,
        });
        state.created = { ...user, password: d.password };
        state.view = 'created';
        state.flash = null;
        render();
      }
    } catch (err) {
      setFormError(err.message || 'Não foi possível salvar o usuário.');
    }
  }

  async function removeUser(username) {
    const user = state.users.find(u => u.username === username);
    if (!user) return;
    const label = user.name || user.username;
    if (!confirm(`Excluir o usuário "${label}"?\n\nO acesso será removido imediatamente e não poderá ser desfeito.`)) return;
    try {
      await auth.deleteUser(username);
      state.flash = { kind: 'ok', text: `Usuário "${label}" excluído.` };
      showList();
    } catch (err) {
      state.flash = { kind: 'err', text: err.message };
      refreshUsers();
    }
  }

  function setFormError(message) {
    state.formError = message || null;
    const el = $('#umFormError');
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || '';
  }

  function flash(text, kind = 'ok') {
    state.flash = { kind, text };
    const body = $('#umBody');
    if (!body) { if (state.open) render(); return; }
    $$('.um-flash', body).forEach(n => n.remove());
    const el = document.createElement('div');
    el.className = `um-flash ${kind}`;
    el.textContent = text;
    body.prepend(el);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.remove(), 4200);
  }

  /* --------------------------- Senha / força -------------------------- */
  function updateStrength() {
    const meter = $('#umStrength');
    if (!meter) return;
    const password = ($('#umPass')?.value) || '';
    const score = strength(password);
    meter.hidden = !password;
    meter.dataset.score = String(score);
    const labels = ['Muito curta', 'Fraca', 'Razoável', 'Boa', 'Forte', 'Excelente'];
    const span = $('span', meter);
    if (span) span.textContent = password ? `Força da senha: ${labels[score]}` : '';
  }

  function strength(password) {
    const value = String(password || '');
    if (!value) return 0;
    let score = 0;
    if (value.length >= 4) score++;
    if (value.length >= 8) score++;
    if (value.length >= 12) score++;
    if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
    if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score++;
    return Math.min(score, 5);
  }

  function randomChar(pool) {
    const bytes = new Uint32Array(1);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else bytes[0] = Math.floor(Math.random() * 0xffffffff);
    return pool[bytes[0] % pool.length];
  }

  function generatePassword() {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const symbols = '@#%&*-_=+';
    const all = upper + lower + digits + symbols;
    const chars = [
      randomChar(upper), randomChar(lower), randomChar(digits), randomChar(symbols),
    ];
    while (chars.length < 12) chars.push(randomChar(all));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomChar('0123456789').charCodeAt(0) % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const password = chars.join('');
    const p1 = $('#umPass');
    const p2 = $('#umPass2');
    if (p1) p1.value = password;
    if (p2) p2.value = password;
    draft().password = password;
    draft().confirm = password;
    updateStrength();
    const note = $('#umDomainInfo');
    if (note) {
      note.hidden = false;
      note.className = 'um-domain-info warn';
      note.textContent = '🎲 Senha gerada — anote ou copie antes de salvar.';
    }
  }

  function togglePasswords(button) {
    const show = ($('#umPass')?.type || 'password') === 'password';
    ['#umPass', '#umPass2'].forEach(sel => {
      const input = $(sel);
      if (input) input.type = show ? 'text' : 'password';
    });
    if (button) {
      button.textContent = show ? '🙈' : '👁';
      button.setAttribute('aria-label', show ? 'Ocultar senhas' : 'Mostrar senhas');
    }
  }

  async function copyCredentials(button) {
    const c = state.created;
    if (!c) return;
    const text = [
      `Monitor de Unidades — acesso ao painel`,
      `Usuário: ${c.username}`,
      `Senha: ${c.password}`,
      `Perfil: ${c.role === 'admin' ? 'Administrador (controle total)' : 'Somente leitura'}`,
      c.domain ? `Conta do domínio: ${c.domain}` : '',
      `Endereço: ${location.href.split('#')[0]}`,
    ].filter(Boolean).join('\n');

    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); } catch (__) { /* ignora */ }
      area.remove();
    }
    if (button) {
      button.textContent = '✓ Copiado';
      setTimeout(() => { button.textContent = '📋 Copiar credenciais'; }, 2200);
    }
  }

  /* ------------------------- Servidor / domínio ----------------------- */
  function fetchJson(url, options = {}, timeout = 4000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    return fetch(url, { ...options, signal: controller.signal, cache: 'no-store' })
      .then(res => res.json())
      .finally(() => clearTimeout(timer));
  }

  function serverOk() {
    return state.serverState === 'ok' && !!state.server;
  }

  async function checkServer(retry = 0) {
    if (state.serverState === 'loading') return;
    state.serverState = 'loading';
    updateServerStrip();
    try {
      const data = await fetchJson(`${API_BASE}/api/domain/whoami`, {}, 4000);
      state.server = data && data.ok !== false ? data : null;
      state.serverState = state.server ? 'ok' : 'offline';
    } catch (_) {
      state.server = null;
      state.serverState = 'offline';
      if (retry < 2) setTimeout(() => checkServer(retry + 1), 2000);
    }
    updateServerStrip();
    updateServerButtons();
  }

  function serverStripHtml() {
    if (state.serverState === 'loading') {
      return '<span class="um-dot wait"></span><span>Verificando o servidor local…</span>';
    }
    if (!serverOk()) {
      return '<span class="um-dot off"></span><span><b>Servidor offline</b> — você ainda pode vincular a conta do domínio digitando-a manualmente.</span>';
    }
    const s = state.server;
    const bits = [];
    if (s.domainJoined) bits.push(`<span class="um-dot on"></span><span>Domínio <b>${esc(s.dnsDomain || s.domain)}</b></span>`);
    else bits.push('<span class="um-dot wait"></span><span>Servidor ativo, mas sem domínio detectado.</span>');
    if (s.account) bits.push(`<span class="um-strip-sep">·</span><span>este PC: <code>${esc(s.account)}</code></span>`);
    if (s.clientAccount) bits.push(`<span class="um-strip-sep">·</span><span>sessão Windows: <code>${esc(s.clientAccount)}</code></span>`);
    if (!s.domainJoined) bits.push('<span class="um-strip-hint">Informe a conta manualmente.</span>');
    return bits.join(' ');
  }

  function updateServerStrip() {
    const strip = $('#umServer');
    if (strip) strip.innerHTML = serverStripHtml();
  }

  function updateServerButtons() {
    const ok = serverOk();
    $$('.um-needs-server', overlay).forEach(button => {
      button.disabled = !ok;
      button.title = ok ? '' : 'Ligue o servidor local para consultar o domínio';
    });
  }

  function showDomainInfo(text, kind = 'ok', detail = '') {
    state.domainInfo = text;
    const el = $('#umDomainInfo');
    if (!el) return;
    el.hidden = false;
    el.className = `um-domain-info ${kind}`;
    el.innerHTML = text;
    if (detail) el.title = detail; else el.removeAttribute('title');
  }

  // Converte erros técnicos do domínio em orientação para o usuário.
  function domainErrorText(message) {
    const msg = String(message || '');
    if (/muitas consultas/i.test(msg)) return 'Muitas consultas ao domínio em pouco tempo. Aguarde um minuto e tente de novo.';
    if (/demorou demais|timed?\s?out/i.test(msg)) return 'A consulta ao domínio demorou demais. Você pode salvar a conta digitada para vincular manualmente.';
    if (/não existe ou não pôde ser contatado|não pôde ser contatado|não foi possível contatar|findone|ldap|server is not operational|domínio especificado|não está no domínio|no such host|net user|controlador não respondeu/i.test(msg)) {
      return 'Não foi possível validar agora: este computador não está no domínio (ou o controlador não respondeu). Salve a conta digitada para vincular manualmente.';
    }
    return 'Não foi possível consultar o domínio agora. Você pode salvar a conta digitada para vincular manualmente.';
  }

  async function searchDomain() {
    if (!serverOk()) return showDomainInfo('Ligue o servidor local para buscar no domínio. Você pode informar a conta manualmente.', 'warn');
    const input = $('#umDomainQ');
    const query = String(input?.value || '').trim();
    if (query.length < 2) {
      if (input) input.focus();
      return showDomainInfo('Digite pelo menos 2 letras do nome ou login.', 'warn');
    }
    state.domainQuery = query;
    setDomainBusy(true, 'Buscando no domínio…');
    try {
      const data = await fetchJson(`${API_BASE}/api/domain/search?q=${encodeURIComponent(query)}`, {}, 20000);
      if (!data || data.ok === false) throw new Error((data && data.error) || 'Não foi possível consultar o domínio.');
      state.results = Array.isArray(data.items) ? data.items : (data.items ? [data.items] : []);
      renderResults();
      if (!state.results.length) showDomainInfo('Nenhum usuário encontrado. Tente o nome completo ou o login.', 'warn');
      else showDomainInfo(`${state.results.length} conta${state.results.length === 1 ? '' : 's'} encontrada${state.results.length === 1 ? '' : 's'} no domínio. Clique para vincular.`, 'ok');
    } catch (err) {
      state.results = [];
      renderResults();
      showDomainInfo(esc(domainErrorText(err.message)), 'warn', err.message || '');
    } finally {
      setDomainBusy(false);
    }
  }

  function renderResults() {
    const box = $('#umResults');
    if (!box) return;
    box.hidden = !state.results.length;
    box.innerHTML = state.results.map((item, i) => `
      <button type="button" class="um-result" data-action="pick" data-index="${i}">
        <span class="um-result-ico" aria-hidden="true">${esc((item.displayName || item.sam || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="um-result-txt">
          <b>${esc(item.displayName || item.sam || '(sem nome)')}</b>
          <small>${esc(item.sam || '')}${item.mail ? ' · ' + esc(item.mail) : ''}</small>
        </span>
        <span class="um-result-add">usar</span>
      </button>`).join('');
    $$('.um-result', box).forEach(el => el.addEventListener('click', () => pickDomain(Number(el.dataset.index))));
  }

  function pickDomain(index) {
    const item = state.results[index];
    if (!item) return;
    const d = draft();
    const domainName = state.server && (state.server.domain || state.server.dnsDomain) ? state.server.domain || String(state.server.dnsDomain).split('.')[0] : '';
    d.domain = domainName ? `${domainName}\\${item.sam}` : (item.upn || item.sam || '');
    d.domainName = item.displayName || '';
    if (!String(d.name || '').trim()) d.name = item.displayName || item.sam || '';
    if (!d.usernameTouched && !state.editing) d.username = auth.suggestUsername(item.sam || item.displayName || '');

    const domainInput = $('#umDomain');
    if (domainInput) domainInput.value = d.domain;
    const nameInput = $('#umName');
    if (nameInput) nameInput.value = d.name;
    const userInput = $('#umUsername');
    if (userInput) userInput.value = d.username;

    state.results = [];
    renderResults();
    showDomainInfo(`✓ Vinculado a <b>${esc(item.displayName || item.sam)}</b>${item.mail ? ' · ' + esc(item.mail) : ''}`, 'ok');
    if (userInput) userInput.focus(); else nameInput?.focus();
  }

  function useLocalAccount() {
    if (!serverOk()) return showDomainInfo('Servidor offline — digite a conta do domínio manualmente.', 'warn');
    const s = state.server;
    const d = draft();
    d.domain = s.clientAccount || s.account || '';
    d.domainName = s.user || '';
    if (!d.domain) return showDomainInfo('Não foi possível identificar o usuário deste computador.', 'warn');
    if (!String(d.name || '').trim()) d.name = s.user || d.domain;
    if (!d.usernameTouched && !state.editing) d.username = auth.suggestUsername(s.user || d.domain);

    const domainInput = $('#umDomain');
    if (domainInput) domainInput.value = d.domain;
    const nameInput = $('#umName');
    if (nameInput) nameInput.value = d.name;
    const userInput = $('#umUsername');
    if (userInput) userInput.value = d.username;
    showDomainInfo(`✓ Usando a conta deste computador: <b>${esc(d.domain)}</b>`, 'ok');
  }

  async function checkDomain() {
    if (!serverOk()) return showDomainInfo('Ligue o servidor local para validar a conta. O vínculo manual continua valendo.', 'warn');
    const d = collectForm();
    const account = String(d.domain || '').trim();
    if (!account) {
      $('#umDomain')?.focus();
      return showDomainInfo('Informe a conta do domínio antes de validar.', 'warn');
    }
    setDomainBusy(true, 'Consultando o domínio…');
    try {
      const data = await fetchJson(`${API_BASE}/api/domain/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account }),
      }, 20000);

      if (!data || data.ok === false) {
        const raw = (data && data.error) || 'Falha ao consultar o domínio.';
        showDomainInfo(esc(domainErrorText(raw)), 'warn', raw);
        return;
      }
      if (!data.found) {
        showDomainInfo('Conta não encontrada no domínio. Confira o login ou vincule mesmo assim (o acesso usa a senha do painel).', 'warn');
        return;
      }

      d.domainName = data.displayName || d.domainName || '';
      if (!String(d.name || '').trim() && data.displayName) {
        d.name = data.displayName;
        const nameInput = $('#umName');
        if (nameInput) nameInput.value = data.displayName;
      }
      if (!d.usernameTouched && !state.editing && data.sam) {
        d.username = auth.suggestUsername(data.sam);
        const userInput = $('#umUsername');
        if (userInput) userInput.value = d.username;
      }
      const extra = [data.sam ? `@${esc(data.sam)}` : '', data.mail ? esc(data.mail) : ''].filter(Boolean).join(' · ');
      showDomainInfo(`${data.disabled ? '⚠️ Conta encontrada, mas está desativada no domínio.' : '✓ Conta encontrada:'} <b>${esc(data.displayName || account)}</b>${extra ? ' · ' + extra : ''}`, data.disabled ? 'warn' : 'ok');
    } catch (err) {
      showDomainInfo(esc(domainErrorText(err.message)), 'warn', err.message || '');
    } finally {
      setDomainBusy(false);
    }
  }

  function setDomainBusy(busy, label) {
    state.domainBusy = busy;
    if (label) showDomainInfo(esc(label), 'info');
    $$('[data-action="domain-search"], [data-action="domain-check"], [data-action="domain-local"]', overlay).forEach(button => {
      if (busy) button.disabled = true;
      else button.disabled = !serverOk();
    });
  }

  /* --------------------------- Exportar/importar ---------------------- */
  async function exportFile() {
    try {
      const json = await auth.exportUsers();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const d = new Date();
      link.href = url;
      link.download = `usuarios-monitor-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      flash('Lista de usuários exportada.', 'ok');
    } catch (err) {
      flash(err.message || 'Não foi possível exportar.', 'err');
    }
  }

  async function importFile(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const overwrite = confirm('Importar usuários do arquivo?\n\nOK = substituir os usuários existentes com o mesmo nome\nCancelar = manter os existentes e adicionar apenas os novos');
      const result = await auth.importUsers(text, overwrite);
      flash(`Importação concluída: ${result.added} novo${result.added === 1 ? '' : 's'}, ${result.updated} atualizado${result.updated === 1 ? '' : 's'}${result.skipped ? `, ${result.skipped} ignorado${result.skipped === 1 ? '' : 's'}` : ''}.`, 'ok');
      refreshUsers();
    } catch (err) {
      flash(err.message || 'Arquivo inválido.', 'err');
    }
  }

  /* ------------------------------- Util ------------------------------- */
  function fmtLast(iso) {
    if (!iso) return 'nunca';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'nunca';
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    if (sameDay) return `hoje ${date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  bindGlobal();
})();
