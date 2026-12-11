/* ============================================================
   Monitor de Unidades — Gerenciamento de usuários (núcleo)
   ------------------------------------------------------------
   Estado, ações, utilidades e inicialização. A renderização fica
   em users-view.js e a consulta ao domínio em users-domain.js.
   Os três scripts compartilham o escopo global lexical (index.html).
   ============================================================ */
'use strict';

  const auth = window.MonitorAuth;

  // O painel é servido pelo próprio servidor (não há mais modo file://).
  const U_API_BASE = '';
  const u$ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const uesc = window.MonitorUtil.esc;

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
    setTimeout(() => { (u$('#umSearch') || u$('#umName'))?.focus(); }, 80);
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

    const search = u$('#umSearch');
    if (search) {
      search.addEventListener('input', () => {
        state.query = search.value;
        state.flash = null;
        const body = u$('#umBody');
        if (!body) return;
        const list = listHtml();
        const holder = document.createElement('div');
        holder.innerHTML = list;
        // atualiza só a lista para não perder o foco da busca
        const currentList = u$('#umList');
        const nextList = holder.querySelector('#umList');
        if (currentList && nextList) {
          currentList.replaceWith(nextList);
          bindList();
        }
      });
    }

    const name = u$('#umName');
    if (name) {
      name.addEventListener('input', () => {
        const d = draft();
        d.name = name.value;
        if (!d.usernameTouched) {
          d.username = auth.suggestUsername(name.value);
          const userInput = u$('#umUsername');
          if (userInput) userInput.value = d.username;
        }
        updateStrength();
      });
    }

    const username = u$('#umUsername');
    if (username) {
      username.addEventListener('input', () => {
        const d = draft();
        d.username = username.value;
        d.usernameTouched = true;
      });
    }

    const role = u$('#umRole');
    if (role) role.addEventListener('change', () => { draft().role = role.value === 'admin' ? 'admin' : 'viewer'; });

    const pass = u$('#umPass');
    if (pass) pass.addEventListener('input', updateStrength);
    const pass2 = u$('#umPass2');
    if (pass2) pass2.addEventListener('input', updateStrength);

    const active = u$('#umActive');
    if (active) active.addEventListener('change', () => { draft().disabled = !active.checked; });

    const domain = u$('#umDomain');
    if (domain) {
      domain.addEventListener('input', () => {
        const d = draft();
        d.domain = domain.value;
        d.domainName = '';
        state.domainInfo = '';
        const info = u$('#umDomainInfo');
        if (info) info.hidden = true;
      });
      domain.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onAction('domain-check'); } });
    }

    const domainQ = u$('#umDomainQ');
    if (domainQ) {
      domainQ.addEventListener('input', () => { state.domainQuery = domainQ.value; });
      domainQ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onAction('domain-search'); } });
    }

    const file = u$('#umImportFile');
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
        const input = u$('#umUsername');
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
      case 'import': u$('#umImportFile')?.click(); break;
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
    if (u$('#umName')) d.name = u$('#umName').value;
    if (u$('#umUsername')) d.username = u$('#umUsername').value;
    if (u$('#umRole')) d.role = u$('#umRole').value === 'admin' ? 'admin' : 'viewer';
    if (u$('#umDomain')) d.domain = u$('#umDomain').value;
    if (u$('#umPass')) d.password = u$('#umPass').value;
    if (u$('#umPass2')) d.confirm = u$('#umPass2').value;
    if (u$('#umActive')) d.disabled = !u$('#umActive').checked;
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
    setTimeout(() => u$('#umName')?.focus(), 80);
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
    setTimeout(() => u$('#umName')?.focus(), 80);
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
    const el = u$('#umFormError');
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || '';
  }

  function flash(text, kind = 'ok') {
    state.flash = { kind, text };
    const body = u$('#umBody');
    if (!body) { if (state.open) render(); return; }
    $$('.um-flash', body).forEach(n => n.remove());
    const el = document.createElement('div');
    el.className = `um-flash ${kind}`;
    el.textContent = text;
    body.prepend(el);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.remove(), 4200);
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

  if (auth) bindGlobal();
