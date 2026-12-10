/* ============================================================
   Monitor de Unidades — Vínculo com o domínio (Active Directory)
   ------------------------------------------------------------
   Extraído de users.js para manter cada arquivo abaixo de 500 linhas.
   ============================================================ */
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
      const data = await fetchJson(`${U_API_BASE}/api/domain/whoami`, {}, 4000);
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
    if (s.domainJoined) bits.push(`<span class="um-dot on"></span><span>Domínio <b>${uesc(s.dnsDomain || s.domain)}</b></span>`);
    else bits.push('<span class="um-dot wait"></span><span>Servidor ativo, mas sem domínio detectado.</span>');
    if (s.account) bits.push(`<span class="um-strip-sep">·</span><span>este PC: <code>${uesc(s.account)}</code></span>`);
    if (s.clientAccount) bits.push(`<span class="um-strip-sep">·</span><span>sessão Windows: <code>${uesc(s.clientAccount)}</code></span>`);
    if (!s.domainJoined) bits.push('<span class="um-strip-hint">Informe a conta manualmente.</span>');
    return bits.join(' ');
  }

  function updateServerStrip() {
    const strip = u$('#umServer');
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
    const el = u$('#umDomainInfo');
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
    const input = u$('#umDomainQ');
    const query = String(input?.value || '').trim();
    if (query.length < 2) {
      if (input) input.focus();
      return showDomainInfo('Digite pelo menos 2 letras do nome ou login.', 'warn');
    }
    state.domainQuery = query;
    setDomainBusy(true, 'Buscando no domínio…');
    try {
      const data = await fetchJson(`${U_API_BASE}/api/domain/search?q=${encodeURIComponent(query)}`, {}, 20000);
      if (!data || data.ok === false) throw new Error((data && data.error) || 'Não foi possível consultar o domínio.');
      state.results = Array.isArray(data.items) ? data.items : (data.items ? [data.items] : []);
      renderResults();
      if (!state.results.length) showDomainInfo('Nenhum usuário encontrado. Tente o nome completo ou o login.', 'warn');
      else showDomainInfo(`${state.results.length} conta${state.results.length === 1 ? '' : 's'} encontrada${state.results.length === 1 ? '' : 's'} no domínio. Clique para vincular.`, 'ok');
    } catch (err) {
      state.results = [];
      renderResults();
      showDomainInfo(uesc(domainErrorText(err.message)), 'warn', err.message || '');
    } finally {
      setDomainBusy(false);
    }
  }

  function renderResults() {
    const box = u$('#umResults');
    if (!box) return;
    box.hidden = !state.results.length;
    box.innerHTML = state.results.map((item, i) => `
      <button type="button" class="um-result" data-action="pick" data-index="${i}">
        <span class="um-result-ico" aria-hidden="true">${uesc((item.displayName || item.sam || '?').trim().charAt(0).toUpperCase())}</span>
        <span class="um-result-txt">
          <b>${uesc(item.displayName || item.sam || '(sem nome)')}</b>
          <small>${uesc(item.sam || '')}${item.mail ? ' · ' + uesc(item.mail) : ''}</small>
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

    const domainInput = u$('#umDomain');
    if (domainInput) domainInput.value = d.domain;
    const nameInput = u$('#umName');
    if (nameInput) nameInput.value = d.name;
    const userInput = u$('#umUsername');
    if (userInput) userInput.value = d.username;

    state.results = [];
    renderResults();
    showDomainInfo(`✓ Vinculado a <b>${uesc(item.displayName || item.sam)}</b>${item.mail ? ' · ' + uesc(item.mail) : ''}`, 'ok');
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

    const domainInput = u$('#umDomain');
    if (domainInput) domainInput.value = d.domain;
    const nameInput = u$('#umName');
    if (nameInput) nameInput.value = d.name;
    const userInput = u$('#umUsername');
    if (userInput) userInput.value = d.username;
    showDomainInfo(`✓ Usando a conta deste computador: <b>${uesc(d.domain)}</b>`, 'ok');
  }

  async function checkDomain() {
    if (!serverOk()) return showDomainInfo('Ligue o servidor local para validar a conta. O vínculo manual continua valendo.', 'warn');
    const d = collectForm();
    const account = String(d.domain || '').trim();
    if (!account) {
      u$('#umDomain')?.focus();
      return showDomainInfo('Informe a conta do domínio antes de validar.', 'warn');
    }
    setDomainBusy(true, 'Consultando o domínio…');
    try {
      const data = await fetchJson(`${U_API_BASE}/api/domain/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account }),
      }, 20000);

      if (!data || data.ok === false) {
        const raw = (data && data.error) || 'Falha ao consultar o domínio.';
        showDomainInfo(uesc(domainErrorText(raw)), 'warn', raw);
        return;
      }
      if (!data.found) {
        showDomainInfo('Conta não encontrada no domínio. Confira o login ou vincule mesmo assim (o acesso usa a senha do painel).', 'warn');
        return;
      }

      d.domainName = data.displayName || d.domainName || '';
      if (!String(d.name || '').trim() && data.displayName) {
        d.name = data.displayName;
        const nameInput = u$('#umName');
        if (nameInput) nameInput.value = data.displayName;
      }
      if (!d.usernameTouched && !state.editing && data.sam) {
        d.username = auth.suggestUsername(data.sam);
        const userInput = u$('#umUsername');
        if (userInput) userInput.value = d.username;
      }
      const extra = [data.sam ? `@${uesc(data.sam)}` : '', data.mail ? uesc(data.mail) : ''].filter(Boolean).join(' · ');
      showDomainInfo(`${data.disabled ? '⚠️ Conta encontrada, mas está desativada no domínio.' : '✓ Conta encontrada:'} <b>${uesc(data.displayName || account)}</b>${extra ? ' · ' + extra : ''}`, data.disabled ? 'warn' : 'ok');
    } catch (err) {
      showDomainInfo(uesc(domainErrorText(err.message)), 'warn', err.message || '');
    } finally {
      setDomainBusy(false);
    }
  }

  function setDomainBusy(busy, label) {
    state.domainBusy = busy;
    if (label) showDomainInfo(uesc(label), 'info');
    $$('[data-action="domain-search"], [data-action="domain-check"], [data-action="domain-local"]', overlay).forEach(button => {
      if (busy) button.disabled = true;
      else button.disabled = !serverOk();
    });
  }

