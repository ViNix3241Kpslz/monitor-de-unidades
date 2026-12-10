/* ============================================================
   Monitor de Unidades — Renderização do gerenciador de usuários
   ------------------------------------------------------------
   Extraído de users.js para manter cada arquivo abaixo de 500 linhas.
   ============================================================ */
  /* ------------------------------ Render ------------------------------ */
  function render() {
    ensureDom();
    overlay.innerHTML = `
      <section class="um-panel" role="dialog" aria-modal="true" aria-labelledby="umTitle">
        ${headHtml()}
        <div class="um-body" id="umBody">
          ${state.flash ? `<div class="um-flash ${state.flash.kind}">${uesc(state.flash.text)}</div>` : ''}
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
          <input id="umSearch" type="search" placeholder="Buscar por nome, usuário ou domínio" value="${uesc(state.query)}">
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
      <div class="um-row${user.disabled ? ' is-off' : ''}" data-user="${uesc(user.username)}">
        <span class="um-avatar ${user.role}${user.disabled ? ' off' : ''}" aria-hidden="true">${uesc(initials)}</span>
        <div class="um-who">
          <b>${uesc(user.name)}${user.isSelf ? ' <em class="um-you">você</em>' : ''}</b>
          <span class="um-user-line">@${uesc(user.username)}${user.builtin ? ' · <em>padrão</em>' : ''}</span>
          ${user.domain ? `<span class="um-domain-chip" title="Conta do domínio vinculada">🔗 ${uesc(user.domain)}</span>` : ''}
        </div>
        <span class="um-badge ${user.role}">${roleLabel}</span>
        ${user.disabled ? '<span class="um-badge off">Bloqueado</span>' : ''}
        <span class="um-last" title="${user.lastLoginAt ? 'Último acesso' : 'Ainda não acessou'}">${uesc(fmtLast(user.lastLoginAt))}</span>
        <div class="um-row-actions">
          <button type="button" class="mini-btn" data-action="edit" title="Editar usuário" aria-label="Editar ${uesc(user.name)}">✎</button>
          ${user.builtin ? '' : `<button type="button" class="mini-btn danger" data-action="delete" title="Excluir usuário" aria-label="Excluir ${uesc(user.name)}">✕</button>`}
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
          <input id="umName" type="text" maxlength="60" placeholder="Ex.: João da Silva" value="${uesc(d.name)}" autocomplete="off">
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
          <input id="umUsername" type="text" maxlength="32" placeholder="ex.: joao.silva" value="${uesc(d.username)}" autocomplete="off" ${isEdit ? 'readonly' : ''}>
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
          <input id="umDomainQ" type="search" placeholder="Buscar pessoa no domínio (nome ou login)" value="${uesc(state.domainQuery || '')}" autocomplete="off">
          <button type="button" class="btn btn-outline btn-sm um-needs-server" data-action="domain-search">Buscar no domínio</button>
          <button type="button" class="btn btn-outline btn-sm um-needs-server" data-action="domain-local">💻 Este computador</button>
        </div>

        <div class="um-results" id="umResults" ${state.results.length ? '' : 'hidden'}>
          ${state.results.map((item, i) => `
            <button type="button" class="um-result" data-action="pick" data-index="${i}">
              <span class="um-result-ico" aria-hidden="true">${uesc((item.displayName || item.sam || '?').trim().charAt(0).toUpperCase())}</span>
              <span class="um-result-txt">
                <b>${uesc(item.displayName || item.sam || '(sem nome)')}</b>
                <small>${uesc(item.sam || '')}${item.mail ? ' · ' + uesc(item.mail) : ''}</small>
              </span>
              <span class="um-result-add">usar</span>
            </button>`).join('')}
        </div>

        <label class="um-field">
          <span>Conta do domínio</span>
          <div class="um-inline">
            <input id="umDomain" type="text" maxlength="120" placeholder="PREFEITURA\joao.silva" value="${uesc(d.domain)}" autocomplete="off">
            <button type="button" class="btn btn-outline btn-sm um-needs-server" data-action="domain-check">Validar</button>
          </div>
          <small>Também serve para entrar no painel digitando <code>joao.silva</code>, <code>PREFEITURA\joao.silva</code> ou o e-mail corporativo.</small>
        </label>
        <div class="um-domain-info" id="umDomainInfo" ${d.domainName || state.domainInfo ? '' : 'hidden'}>${state.domainInfo || (d.domainName ? `✓ ${uesc(d.domainName)}` : '')}</div>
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

      <div class="um-form-error" id="umFormError" ${state.formError ? '' : 'hidden'}>${state.formError ? uesc(state.formError) : ''}</div>`;
  }

  function createdHtml() {
    const c = state.created;
    if (!c) return '';
    return `
      <div class="um-created">
        <div class="um-created-ico" aria-hidden="true">✓</div>
        <h4>${uesc(c.name)} já pode entrar no painel</h4>
        <p>Entregue as credenciais abaixo. Por segurança, a senha não fica salva em texto — ela só aparece aqui.</p>
        <div class="um-cred"><span>Usuário</span><b>${uesc(c.username)}</b></div>
        <div class="um-cred"><span>Senha</span><b>${uesc(c.password)}</b></div>
        <div class="um-cred"><span>Perfil</span><b>${c.role === 'admin' ? 'Administrador — controle total' : 'Somente leitura'}</b></div>
        ${c.domain ? `<div class="um-cred"><span>Domínio</span><b>${uesc(c.domain)}</b></div>` : ''}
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

  /* --------------------------- Senha / força -------------------------- */
  function updateStrength() {
    const meter = u$('#umStrength');
    if (!meter) return;
    const password = (u$('#umPass')?.value) || '';
    const score = strength(password);
    meter.hidden = !password;
    meter.dataset.score = String(score);
    const labels = ['Muito curta', 'Fraca', 'Razoável', 'Boa', 'Forte', 'Excelente'];
    const span = u$('span', meter);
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
    const p1 = u$('#umPass');
    const p2 = u$('#umPass2');
    if (p1) p1.value = password;
    if (p2) p2.value = password;
    draft().password = password;
    draft().confirm = password;
    updateStrength();
    const note = u$('#umDomainInfo');
    if (note) {
      note.hidden = false;
      note.className = 'um-domain-info warn';
      note.textContent = '🎲 Senha gerada — anote ou copie antes de salvar.';
    }
  }

  function togglePasswords(button) {
    const show = (u$('#umPass')?.type || 'password') === 'password';
    ['#umPass', '#umPass2'].forEach(sel => {
      const input = u$(sel);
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

