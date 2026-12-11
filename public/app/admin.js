/* =========================================================================
   Painel administrativo — núcleo, login, visão geral e configurações.
   -------------------------------------------------------------------------
   Dividido em admin.js (núcleo), admin-units.js (unidades/IPs/importação)
   e admin-meta.js (disponibilidade/abas + boot). Os scripts compartilham o
   escopo global lexical porque são carregados apenas em admin.html.
   ========================================================================= */
'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const DEFAULT_CATEGORIES = [
    { key: 'ubs',       label: 'UBS',                  icon: '🏥' },
    { key: 'escolas',   label: 'Escolas',              icon: '🎓' },
    { key: 'social',    label: 'Social',               icon: '🤝' },
    { key: 'sistemas',  label: 'Sistemas',             icon: '🖥️' },
    { key: 'switches',  label: 'Switchs Gerenciáveis', icon: '🔀' },
  ];
  let CATEGORIES = DEFAULT_CATEGORIES.slice();
  let CAT_LABEL = Object.fromEntries(CATEGORIES.map(c => [c.key, c.label]));
  const PROBE_LABEL = { '': 'Automático', tcp: 'TCP', icmp: 'ICMP', smtp: 'SMTP' };

  const state = {
    items: [],
    categories: DEFAULT_CATEGORIES.slice(),
    importItems: [],
    importFile: '',
    overview: null,
  };

  const esc = window.MonitorUtil.esc;
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  /* ---------------------------- Abas dinâmicas -------------------------- */
  function refreshCategorySelect() {
    const sel = $('#ipCategory');
    const catOpts = CATEGORIES.map(c => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('');
    if (sel) {
      const v = sel.value;
      sel.innerHTML = catOpts;
      if (v && CAT_LABEL[v]) sel.value = v;
    }
  }
  function applyCategories(list) {
    if (!Array.isArray(list) || !list.length) return false;
    const seen = new Set();
    const clean = [];
    list.forEach(c => {
      if (!c || typeof c.key !== 'string') return;
      const key = c.key.trim();
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key) || seen.has(key)) return;
      seen.add(key);
      clean.push({
        key,
        label: String(c.label || key).trim() || key,
        icon: String(c.icon || '📁').trim() || '📁',
        sort: Number(c.sort) || 0,
      });
    });
    if (!clean.length) return false;
    CATEGORIES = clean;
    CAT_LABEL = Object.fromEntries(clean.map(c => [c.key, c.label]));
    state.categories = clean;
    refreshCategorySelect();
    return true;
  }
  async function loadCategories() {
    try {
      const d = await api('/api/categories');
      applyCategories(d.items);
    } catch (_) { /* mantém as abas atuais */ }
  }

  /* ------------------------------- Util -------------------------------- */
  function toast(msg, type = '', ms = 3600) {
    const stack = $('#toastStack');
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    const icons = { ok: '✅', err: '⛔', warn: '⚠️' };
    el.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span class="toast-msg">${esc(msg)}</span>`;
    stack.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, ms);
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: options.body ? { 'Content-Type': 'application/json' } : {},
      ...options,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* respostas sem JSON */ }
    if (res.status === 401) { showLogin(); throw new Error('Sessão expirada. Entre novamente.'); }
    if (!res.ok) {
      if (data && data.mustChangePassword) showForcedPasswordChange();
      throw new Error((data && data.error) || `Erro ${res.status}`);
    }
    return data || {};
  }

  /* ------------------------------- Login -------------------------------- */
  function showLogin() {
    $('#adminView').hidden = true;
    $('#loginView').hidden = false;
    setTimeout(() => $('#loginPass').focus(), 50);
  }
  function showApp() {
    $('#loginView').hidden = true;
    $('#adminView').hidden = false;
  }

  function showForcedPasswordChange() {
    if (!$('#modalPwChange')) return;
    $('#modalPwChange').hidden = false;
    setTimeout(() => $('#mpCurrent').focus(), 60);
  }

  async function saveForcedPassword() {
    const current = $('#mpCurrent').value;
    const next = $('#mpNext').value;
    const msg = $('#mpMsg');
    const fail = text => { msg.hidden = false; msg.textContent = text; };
    if (!current || !next) return fail('Preencha a senha atual e a nova senha.');
    if (next !== $('#mpConfirm').value) return fail('A confirmação não confere.');
    if (next.length < 10) return fail('A nova senha precisa ter ao menos 10 caracteres.');
    msg.hidden = true;
    try {
      await api('/api/admin/password', {
        method: 'POST', body: JSON.stringify({ current, next }),
      });
      msg.hidden = false;
      msg.textContent = 'Senha alterada. Recarregando o painel…';
      setTimeout(() => location.reload(), 500);
    } catch (err) {
      fail(err.message);
    }
  }

  async function doLogin(e) {
    e.preventDefault();
    const msg = $('#loginMsg');
    msg.hidden = true;
    try {
      const res = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#loginPass').value }) });
      $('#loginPass').value = '';
      showApp();
      if (res && res.mustChangePassword) {
        showForcedPasswordChange();
        return;
      }
      await loadCategories();
      await Promise.all([loadOverview(), loadIps()]);
      switchTab('overview');
    } catch (err) {
      msg.hidden = false;
      msg.textContent = err.message;
    }
  }

  async function doLogout() {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) {}
    showLogin();
  }

  /* -------------------------------- Tabs -------------------------------- */
  function switchTab(name) {
    $$('.adm-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.adm-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === name));
    if (name === 'overview') loadOverview();
    if (name === 'ips') loadIps();
    if (name === 'availability') loadAvailability();
    if (name === 'settings') loadSettings();
    if (name === 'audit') loadAudit();
    if (name === 'categories') loadCategoryPanel();
  }

  /* ------------------------------ Visão geral ---------------------------- */
  async function loadOverview() {
    try {
      const o = await api('/api/admin/overview');
      state.overview = o;
      if (Array.isArray(o.categories)) applyCategories(o.categories);
      const cats = (Array.isArray(o.categories) && o.categories.length) ? o.categories : CATEGORIES;
      $('#admAppName').textContent = o.app || 'Monitor de Unidades';
      const cards = [
        ['Unidades', o.items, 'cadastradas no banco'],
        ['IPs monitorados', o.targets, 'vinculados às unidades'],
        ...cats.map(c => [c.label, o.byCategory[c.key] || 0, `${o.byCategoryIps[c.key] || 0} IP(s)`]),
        ['Disponibilidade 24h', o.uptime24h != null ? fmtPct(o.uptime24h) : '—', o.checks24h ? `${o.checks24h} verificações` : 'sem histórico'],
        ['Latência média 24h', o.latency24h != null ? `${o.latency24h} ms` : '—', o.latency24h != null ? 'TCP + ICMP' : 'sem amostras'],
        ['Perda média 24h', o.loss24h != null ? `${String(o.loss24h).replace('.', ',')}%` : '—', o.loss24h ? 'atenção à rede' : 'sem perda'],
        ['Incidentes abertos', o.openIncidents || 0, o.openIncidents ? 'verifique a aba Disponibilidade' : 'tudo estável'],
        ['Quedas hoje', o.downsToday || 0, 'desde 00:00'],
        ['Quedas na semana', o.downsWeek || 0, 'desde segunda-feira'],
        ['Banco', (o.dbSize / 1024).toFixed(1) + ' KB', `SQLite · ${o.dbMode || 'arquivo'}`],
      ];
      $('#statGrid').innerHTML = cards.map(([label, value, sub]) => `
        <div class="stat-card"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></div>`).join('');

      const total = Math.max(1, o.items);
      $('#catBars').innerHTML = cats.map(cat => {
        const n = o.byCategory[cat.key] || 0;
        return `<div class="cat-bar"><span>${esc(cat.label)}</span>
          <div class="track"><div class="fill" style="width:${Math.round((n / total) * 100)}%"></div></div>
          <b>${n}</b></div>`;
      }).join('');

      $('#serverKv').innerHTML = [
        ['Versão', o.version],
        ['Ativo há', formatUptime(o.uptime)],
        ['Sessões', o.sessions],
        ['Motor de ping', o.pingEngine || 'Nativo (TCP + ICMP)'],
        ['Gravação pelo painel', o.allowWrite ? 'Permitida' : 'Bloqueada'],
        ['Coleta automática', o.samplerEnabled ? `Ativa (${o.samplerInterval}s)` : 'Desligada'],
        ['Última coleta', o.samplerLast ? `${fmtDate(new Date(o.samplerLast).toISOString())} · ${o.samplerLastCount} IP(s)` : 'aguardando'],
        ['Porta padrão', o.defaultPort],
        ['Senha do admin', o.defaultPassword ? '⚠ padrão — troque!' : 'personalizada'],
        ['Arquivo do banco', o.dbPath || '—'],
        ['Base inicial', o.baseSeeded ? 'carregada' : 'personalizada'],
      ].map(([k, v]) => `<li><span>${esc(k)}</span><b title="${esc(v)}">${esc(v)}</b></li>`).join('');

      if (o.dbError) toast(`Banco em modo ${o.dbMode}: ${o.dbError}`, 'warn', 8000);
      if (o.defaultPassword) {
        toast('A senha do admin ainda é a padrão. Troque em Configurações → Senha do admin.', 'warn', 10000);
      }

      const la = o.lastAudit;
      $('#lastAudit').innerHTML = la
        ? `<b>${esc(la.action)}</b><small>${esc(la.actor)} · ${esc(fmtDate(la.ts))}</small><span>${esc(la.detail || '—')}</span>`
        : '<span class="muted">Nenhum evento ainda.</span>';
    } catch (err) { toast(err.message, 'err'); }
  }

  function formatUptime(s) {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}h ${m}min` : `${m}min`;
  }
  /* ----------------------------- Configurações --------------------------- */
  async function loadSettings() {
    try {
      const s = await api('/api/admin/settings');
      $('#cfgAppName').value = s.appName;
      $('#cfgDefaultPort').value = s.defaultPort;
      $('#cfgAllowWrite').checked = s.allowWrite;
      $('#cfgSampler').checked = s.samplerEnabled;
      $('#cfgSamplerInterval').value = s.samplerInterval;
      $('#cfgAlerts').checked = s.alertsEnabled;
      $('#cfgWebhook').value = s.webhookUrl || '';
      $('#cfgDigest').checked = s.digestEnabled;
      $('#cfgDigestTime').value = s.digestTime || '17:00';
      $('#cfgEmailStatus').textContent = s.emailEnabled
        ? 'SMTP: configurado no ambiente (alertas e resumo também por e-mail).'
        : 'SMTP: não configurado. Defina MONITOR_SMTP_* no ambiente para enviar e-mail.';
    } catch (err) { toast(err.message, 'err'); }
  }

  async function saveSettings() {
    const body = {
      appName: $('#cfgAppName').value.trim(),
      defaultPort: Number($('#cfgDefaultPort').value),
      allowWrite: $('#cfgAllowWrite').checked,
    };
    try {
      await api('/api/admin/settings', { method: 'POST', body: JSON.stringify(body) });
      toast('Configurações salvas.', 'ok');
      loadOverview();
    } catch (err) { toast(err.message, 'err'); }
  }

  async function saveSampler() {
    const body = {
      samplerEnabled: $('#cfgSampler').checked,
      samplerInterval: Number($('#cfgSamplerInterval').value) || 120,
      alertsEnabled: $('#cfgAlerts').checked,
      webhookUrl: $('#cfgWebhook').value.trim(),
    };
    try {
      await api('/api/admin/settings', { method: 'POST', body: JSON.stringify(body) });
      toast('Coleta automática e alertas atualizados.', 'ok');
      loadOverview();
    } catch (err) { toast(err.message, 'err'); }
  }

  async function testWebhook() {
    const url = $('#cfgWebhook').value.trim();
    if (!/^https?:\/\//i.test(url)) { toast('Preencha a URL do webhook primeiro.', 'warn'); return; }
    try {
      const r = await api('/api/admin/test-webhook', { method: 'POST', body: JSON.stringify({ url }) });
      toast(`Webhook respondeu com status ${r.status}. Confira o canal.`, 'ok', 5000);
    } catch (err) { toast(err.message, 'err', 5000); }
  }

  async function testEmail() {
    try {
      const r = await api('/api/admin/test-email', { method: 'POST' });
      toast(`E-mail de teste aceito para ${r.recipients} destinatário(s). Confira a caixa de entrada.`, 'ok', 6000);
    } catch (err) { toast(err.message, 'err', 6000); }
  }

  async function saveDigest() {
    const body = {
      digestEnabled: $('#cfgDigest').checked,
      digestTime: $('#cfgDigestTime').value || '17:00',
    };
    try {
      await api('/api/admin/settings', { method: 'POST', body: JSON.stringify(body) });
      toast('Resumo diário atualizado.', 'ok');
      loadOverview();
    } catch (err) { toast(err.message, 'err'); }
  }

  async function sendDigestNow() {
    try {
      const r = await api('/api/admin/send-digest', { method: 'POST' });
      toast(r.sent
        ? `Resumo enviado (${r.report.today.count} queda(s) hoje, ${r.report.week.count} na semana).`
        : `Resumo gerado, mas o webhook respondeu ${r.status || 'sem resposta'}.`, r.sent ? 'ok' : 'warn', 6000);
    } catch (err) { toast(err.message, 'err', 6000); }
  }

  async function changePassword() {
    const current = $('#pwCurrent').value;
    const next = $('#pwNext').value;
    if (next !== $('#pwConfirm').value) { toast('A confirmação não confere.', 'warn'); return; }
    if (next.length < 10) { toast('A nova senha precisa ter ao menos 10 caracteres.', 'warn'); return; }
    try {
      await api('/api/admin/password', { method: 'POST', body: JSON.stringify({ current, next }) });
      ['#pwCurrent', '#pwNext', '#pwConfirm'].forEach(s => { $(s).value = ''; });
      toast('Senha alterada com sucesso.', 'ok');
      loadAudit();
    } catch (err) { toast(err.message, 'err'); }
  }

  async function doWipe() {
    if ($('#wipeConfirm').value.trim() !== 'APAGAR') { toast('Digite APAGAR para confirmar.', 'warn'); return; }
    const alsoUnits = $('#wipeUnits').checked;
    const msg = alsoUnits
      ? 'Isso remove TODOS os IPs E TODAS AS UNIDADES do banco. Continuar?'
      : 'Isso remove TODOS os IPs e o histórico de verificações, mantendo as unidades. Continuar?';
    if (!confirm(msg)) return;
    try {
      const r = await api('/api/admin/wipe', { method: 'POST', body: JSON.stringify({ confirm: 'APAGAR', units: alsoUnits }) });
      $('#wipeConfirm').value = '';
      $('#wipeUnits').checked = false;
      toast(alsoUnits
        ? `${r.unitsRemoved} unidade(s) e ${r.removed} IP(s) removidos.`
        : `${r.removed} IP(s) removidos. As unidades foram mantidas.`, 'ok');
      await loadIps();
      loadOverview();
      loadAudit();
    } catch (err) { toast(err.message, 'err'); }
  }
  /* -------------------------------- Auditoria ---------------------------- */
  async function loadAudit() {
    try {
      const data = await api('/api/admin/audit?limit=150');
      $('#auditBody').innerHTML = (data.items || []).map(a => `
        <tr>
          <td>${esc(fmtDate(a.ts))}</td>
          <td>${esc(a.actor)}</td>
          <td><b>${esc(a.action)}</b></td>
          <td>${esc(a.detail || '—')}</td>
        </tr>`).join('');
    } catch (err) { toast(err.message, 'err'); }
  }

  function fmtDate(ts) {
    try { return new Date(ts).toLocaleString('pt-BR'); } catch (_) { return ts || '—'; }
  }
  /* --------------------------------- Eventos ----------------------------- */
  function bind() {
    $('#loginForm').addEventListener('submit', doLogin);
    $('#btnLogout').addEventListener('click', doLogout);

    $('#admTabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.adm-tab');
      if (tab) switchTab(tab.dataset.tab);
    });

    $('#btnRefreshOverview').addEventListener('click', loadOverview);
    $('#btnRefreshAudit').addEventListener('click', loadAudit);
    $('#btnRefreshAvail').addEventListener('click', loadAvailability);
    $('#availRange').addEventListener('change', loadAvailability);

    $('#btnAddCategory').addEventListener('click', addCategory);
    $('#newCatLabel').addEventListener('keydown', e => { if (e.key === 'Enter') addCategory(); });
    $('#catBody').addEventListener('click', (e) => {
      const save = e.target.closest('[data-cat-save]');
      const del = e.target.closest('[data-cat-del]');
      if (save) saveCategory(save.dataset.catSave);
      if (del) deleteCategory(del.dataset.catDel);
    });

    $('#ipsSearch').addEventListener('input', renderIps);
    $('#btnNewIp').addEventListener('click', () => openIpModal(null));
    $('#btnExportIps').addEventListener('click', exportIps);
    $('#btnSaveIp').addEventListener('click', saveIp);
    $('#btnAddIp').addEventListener('click', addUnitIpRow);
    $('#unitIpList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-ip]');
      if (!btn) return;
      const row = btn.closest('.unit-ip-row');
      if (row) row.remove();
      if (!$('#unitIpList .unit-ip-row')) renderUnitIps([]);
    });
    $('#btnDeleteFromModal').addEventListener('click', async () => {
      const id = $('#ipId').value;
      if (!id) return;
      $('#modalIp').hidden = true;
      await deleteIp(id);
    });

    $('#ipsBody').addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit]');
      const del = e.target.closest('[data-del]');
      if (edit) openIpModal(state.items.find(i => i.id === edit.dataset.edit));
      if (del) deleteIp(del.dataset.del);
    });

    $$('[data-close]').forEach(b => b.addEventListener('click', () => { $('#' + b.dataset.close).hidden = true; }));
    $$('.modal-backdrop').forEach(bd => bd.addEventListener('click', e => {
      if (e.target === bd && bd.id !== 'modalPwChange') bd.hidden = true;
    }));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        $$('.modal-backdrop:not([hidden])').forEach(m => { if (m.id !== 'modalPwChange') m.hidden = true; });
      }
    });

    const dz = $('#admDropzone'), fi = $('#admFile');
    dz.addEventListener('click', () => fi.click());
    fi.addEventListener('change', () => handleImportFile(fi.files[0]));
    ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
    dz.addEventListener('drop', e => handleImportFile(e.dataTransfer.files[0]));
    $('#btnDoImport').addEventListener('click', doImport);

    $('#btnSaveSettings').addEventListener('click', saveSettings);
    $('#btnSaveSampler').addEventListener('click', saveSampler);
    $('#btnTestWebhook').addEventListener('click', testWebhook);
    $('#btnTestEmail').addEventListener('click', testEmail);
    $('#btnSaveDigest').addEventListener('click', saveDigest);
    $('#btnSendDigest').addEventListener('click', sendDigestNow);
    $('#btnRefreshIncidents').addEventListener('click', () => loadIncidents(Number($('#availRange').value) || 24));
    $('#btnChangePassword').addEventListener('click', changePassword);
    $('#mpSave').addEventListener('click', saveForcedPassword);
    $('#mpLogout').addEventListener('click', () => { $('#modalPwChange').hidden = true; doLogout(); });
    $('#btnWipe').addEventListener('click', doWipe);
    $('#btnBackup').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = '/api/admin/backup';
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('Preparando o backup…', 'ok');
    });
  }
  /* ---------------------------------- Init -------------------------------- */
  async function init() {
    bind();
    try {
      const s = await api('/api/admin/session');
      if (s.authenticated) {
        showApp();
        if (s.mustChangePassword) {
          showForcedPasswordChange();
          return;
        }
        await loadCategories();
        await Promise.all([loadOverview(), loadIps()]);
        const hash = (location.hash || '').replace('#', '');
        if (['overview', 'ips', 'availability', 'import', 'settings', 'audit', 'categories'].includes(hash)) switchTab(hash);
      } else {
        showLogin();
      }
    } catch (_) {
      showLogin();
    }
  }
