/* =========================================================================
   Painel administrativo — lógica
   ========================================================================= */
(() => {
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
    if (!res.ok) throw new Error((data && data.error) || `Erro ${res.status}`);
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

  async function doLogin(e) {
    e.preventDefault();
    const msg = $('#loginMsg');
    msg.hidden = true;
    try {
      const res = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#loginPass').value }) });
      $('#loginPass').value = '';
      showApp();
      await loadCategories();
      await Promise.all([loadOverview(), loadIps()]);
      if (res && res.mustChangePassword) {
        switchTab('settings');
        toast('Você está usando a senha padrão. Defina uma senha forte agora.', 'warn', 20000);
      } else {
        switchTab('overview');
      }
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

  /* ------------------------- Unidades e IPs ------------------------------ */
  function isValidTarget(value) {
    const s = String(value || '').trim();
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) return s.split('.').every(p => Number(p) <= 255);
    if (/^[\d.]+$/.test(s)) return false;
    return /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i.test(s);
  }

  function ipRowHtml(t = {}) {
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

  function renderUnitIps(ips) {
    const list = Array.isArray(ips) ? ips : [];
    $('#unitIpList').innerHTML = list.length
      ? list.map(ipRowHtml).join('')
      : '<div class="unit-ip-empty">Nenhum IP cadastrado. A unidade pode ficar assim e receber IPs depois.</div>';
  }

  function addUnitIpRow() {
    const empty = $('#unitIpList .unit-ip-empty');
    if (empty) empty.remove();
    $('#unitIpList').insertAdjacentHTML('beforeend', ipRowHtml({}));
    const rows = $$('#unitIpList .unit-ip-row');
    const last = rows[rows.length - 1];
    if (last) last.querySelector('.uip-ip').focus();
  }

  function collectUnitIps() {
    const rows = $$('#unitIpList .unit-ip-row');
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const typed = row.querySelector('.uip-ip').value.trim();
      if (!typed) continue;
      const m = typed.match(/^([^\s:]+):(\d{1,5})$/);
      const ip = m ? m[1] : typed;
      let explicitPort = m ? Number(m[2]) : 0;
      if (!isValidTarget(ip)) return { error: `IP/host inválido: ${typed}` };
      if (seen.has(ip)) return { error: `O IP ${ip} foi informado mais de uma vez.` };
      if (explicitPort && (explicitPort < 1 || explicitPort > 65535)) return { error: 'A porta deve estar entre 1 e 65535.' };
      seen.add(ip);
      const probe = row.querySelector('.uip-probe')?.value || '';
      const keptPort = Number(row.dataset.port) || 0;
      const port = explicitPort || keptPort || (probe === 'smtp' ? 25 : 80);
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

  async function loadIps() {
    try {
      const data = await api('/api/ips');
      state.items = data.items || [];
      renderIps();
    } catch (err) { toast(err.message, 'err'); }
  }

  function renderIps() {
    const q = norm($('#ipsSearch').value);
    const qDigits = q.replace(/\D+/g, '');
    const numericQuery = qDigits.length >= 3 && !/[a-z]/.test(q);
    const list = q
      ? state.items.filter(i => {
          if ([i.name, i.phone, i.address, i.note, CAT_LABEL[i.category]]
            .some(v => norm(v).includes(q))) return true;
          return (i.ips || []).some(t =>
            norm(t.ip).includes(q) ||
            norm(t.label || '').includes(q) ||
            (numericQuery && String(t.ip).replace(/\D+/g, '').includes(qDigits))
          );
        })
      : state.items;
    const targets = state.items.reduce((n, i) => n + (i.ips || []).length, 0);

    $('#ipsCount').textContent = `${state.items.length} unidade(s) · ${targets} IP(s) no banco${q ? ` · ${list.length} encontrada(s)` : ''}`;
    $('#ipsEmpty').hidden = list.length > 0;
    $('#ipsBody').innerHTML = list.map(i => {
      const ips = Array.isArray(i.ips) ? i.ips : [];
      const chips = ips.length
        ? `<div class="ip-chip-list">${ips.map(t => {
            const proto = t.probe ? PROBE_LABEL[t.probe] : '';
            const title = [t.label || '', proto].filter(Boolean).join(' · ');
            return `<span class="ip-chip" title="${esc(title)}">${esc(t.ip)}${t.port && t.port !== 80 ? `:${esc(t.port)}` : ''}${proto ? ` <b class="ip-proto">${esc(proto)}</b>` : ''}</span>`;
          }).join('')}</div>`
        : '<span class="muted-cell">Sem IP</span>';
      return `
      <tr>
        <td><b>${esc(i.name)}</b></td>
        <td>${chips}</td>
        <td><span class="cat-badge cat-${esc(i.category)}">${esc(CAT_LABEL[i.category] || i.category)}</span></td>
        <td>${i.phone ? esc(i.phone) : '<span class="muted-cell">—</span>'}</td>
        <td title="${esc(i.address)}">${i.address ? esc(i.address) : '<span class="muted-cell">—</span>'}</td>
        <td title="${esc(i.note)}">${i.note ? esc(i.note) : '<span class="muted-cell">—</span>'}</td>
        <td>
          <div class="row-actions">
            <button class="mini-btn" data-edit="${esc(i.id)}" title="Editar unidade e IPs">✎</button>
            <button class="mini-btn del" data-del="${esc(i.id)}" title="Excluir unidade">✕</button>
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  function openIpModal(item) {
    $('#ipId').value = item ? item.id : '';
    $('#ipTitle').textContent = item ? 'Editar unidade' : 'Nova unidade';
    $('#ipSub').textContent = item
      ? 'Altere os contatos e gerencie os IPs desta unidade.'
      : 'Cadastre a unidade com nome, endereço e telefone. Os IPs são opcionais.';
    $('#ipName').value = item ? item.name : '';
    refreshCategorySelect();
    $('#ipCategory').value = item ? item.category : (CATEGORIES[0] ? CATEGORIES[0].key : 'ubs');
    $('#ipPhone').value = item ? (item.phone || '') : '';
    $('#ipAddress').value = item ? (item.address || '') : '';
    $('#ipNote').value = item ? (item.note || '') : '';
    renderUnitIps(item ? item.ips : []);
    $('#btnDeleteFromModal').hidden = !item;
    $('#btnSaveIp').textContent = item ? 'Salvar alterações' : 'Cadastrar unidade';
    $('#modalIp').hidden = false;
    setTimeout(() => $('#ipName').focus(), 40);
  }

  async function saveIp() {
    const id = $('#ipId').value;
    const name = $('#ipName').value.trim();
    if (!name) { toast('Informe o nome da unidade.', 'warn'); $('#ipName').focus(); return; }
    const collected = collectUnitIps();
    if (collected.error) { toast(collected.error, 'warn'); return; }
    const body = {
      name,
      category: $('#ipCategory').value,
      phone: $('#ipPhone').value.trim(),
      address: $('#ipAddress').value.trim(),
      note: $('#ipNote').value.trim(),
      ips: collected.ips,
    };
    try {
      if (id) await api('/api/ips/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(body) });
      else await api('/api/ips', { method: 'POST', body: JSON.stringify(body) });
      $('#modalIp').hidden = true;
      toast(id ? 'Unidade atualizada.' : 'Unidade cadastrada.', 'ok');
      await loadIps();
      loadOverview();
    } catch (err) { toast(err.message, 'err'); }
  }

  async function deleteIp(id) {
    const item = state.items.find(i => i.id === id);
    if (!item) return;
    const count = (item.ips || []).length;
    if (!confirm(`Excluir "${item.name}"${count ? ` e seus ${count} IP(s)` : ''} do banco?`)) return;
    try {
      await api('/api/ips/' + encodeURIComponent(id), { method: 'DELETE' });
      toast('Unidade excluída.', 'ok');
      await loadIps();
      loadOverview();
    } catch (err) { toast(err.message, 'err'); }
  }

  function exportIps() {
    if (!state.items.length) { toast('Não há unidades para exportar.', 'warn'); return; }
    const rows = [];
    state.items.forEach(i => {
      const ips = Array.isArray(i.ips) && i.ips.length ? i.ips : [null];
      ips.forEach(t => {
        rows.push({
          Unidade: i.name,
          IP: t ? t.ip : '',
          Porta: t ? t.port : '',
          Protocolo: t ? (PROBE_LABEL[t.probe] || 'Automático') : '',
          Rotulo: t ? (t.label || '') : '',
          Categoria: CAT_LABEL[i.category] || i.category,
          Telefone: i.phone || '',
          Endereco: i.address || '',
          Observacao: i.note || '',
          Atualizado: i.updatedAt ? fmtDate(i.updatedAt) : '',
        });
      });
    });
    const units = state.items.map(i => ({
      Unidade: i.name,
      Qtd_IPs: (i.ips || []).length,
      IPs: (i.ips || []).map(t => `${t.ip}${t.port && t.port !== 80 ? `:${t.port}` : ''}`).join(' · '),
      Categoria: CAT_LABEL[i.category] || i.category,
      Telefone: i.phone || '',
      Endereco: i.address || '',
      Observacao: i.note || '',
      Atualizado: i.updatedAt ? fmtDate(i.updatedAt) : '',
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'IPs');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(units), 'Unidades');
    XLSX.writeFile(wb, 'unidades_ips_' + new Date().toISOString().slice(0, 10) + '.xlsx');
  }

  /* --------------------------- Disponibilidade --------------------------- */
  const fmtPct = (v) => (v == null ? '—' : v.toFixed(1).replace('.', ',') + '%');
  const rangeLabel = (h) => (h === 24 ? '24 horas' : h === 168 ? '7 dias' : '30 dias');

  function uptimeClass(v) {
    if (v == null) return 'na';
    if (v >= 99) return 'good';
    if (v >= 90) return 'ok';
    if (v >= 70) return 'warn';
    return 'bad';
  }

  function sparkline(buckets, uptime) {
    if (!Array.isArray(buckets) || !buckets.some(v => v !== null)) return '<span class="muted-cell">—</span>';
    const bars = buckets.map(v => {
      if (v === null) return '<i class="sb empty"></i>';
      const cls = v >= 90 ? 'ok' : v >= 50 ? 'warn' : 'bad';
      return `<i class="sb ${cls}" style="opacity:${(0.3 + (v / 100) * 0.7).toFixed(2)}"></i>`;
    }).join('');
    return `<div class="sparkline" title="Disponibilidade no período: ${fmtPct(uptime)}">${bars}</div>`;
  }

  async function loadAvailability() {
    const hours = Number($('#availRange').value) || 24;
    loadIncidents(hours);
    try {
      const data = await api(`/api/history?hours=${hours}&buckets=48`);
      const rows = (data.items || []).filter(i => i.checks > 0);
      rows.sort((a, b) => (a.uptime ?? 101) - (b.uptime ?? 101));

      $('#availStats').innerHTML = [
        ['Unidades', data.unitsTotal != null ? data.unitsTotal : '—', 'cadastradas no banco'],
        ['IPs com histórico', rows.length, `de ${data.targetsTotal != null ? data.targetsTotal : (data.items || []).length} monitorados`],
        ['Disponibilidade geral', data.overall != null ? fmtPct(data.overall) : '—', `últimas ${rangeLabel(hours)}`],
        ['Latência média', data.overallMs != null ? `${data.overallMs} ms` : '—', 'TCP + ICMP'],
        ['Perda média', data.overallLoss != null ? `${String(data.overallLoss).replace('.', ',')}%` : '—', data.overallLoss ? 'atenção à rede' : 'sem perda'],
        ['Verificações', data.checksTotal, 'amostras no período'],
      ].map(([label, value, sub]) => `
        <div class="stat-card"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(sub)}</small></div>`).join('');

      $('#availEmpty').hidden = rows.length > 0;
      $('#availBody').innerHTML = rows.map(r => `
        <tr>
          <td><b>${esc(r.name)}</b></td>
          <td class="ip-cell">${esc(r.ip)}${r.port && r.port !== 80 ? `:${esc(r.port)}` : ''}${r.label ? `<small class="ip-label">${esc(r.label)}</small>` : ''}</td>
          <td><span class="uptime-pill ${uptimeClass(r.uptime)}">${fmtPct(r.uptime)}</span></td>
          <td>${r.avgMs != null ? `${r.avgMs} ms` : '—'}</td>
          <td>${r.loss != null ? `${String(r.loss).replace('.', ',')}%` : '—'}</td>
          <td>${r.checks}</td>
          <td>${r.last ? esc(fmtDate(new Date(r.last).toISOString())) : '—'}</td>
          <td>${sparkline(r.buckets, r.uptime)}</td>
        </tr>`).join('');
    } catch (err) { toast(err.message, 'err'); }
  }

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}min`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}min`;
  }

  async function loadIncidents(hours) {
    try {
      const data = await api(`/api/incidents?hours=${hours}`);
      const items = data.items || [];
      $('#incEmpty').hidden = items.length > 0;
      $('#incBody').innerHTML = items.map(i => `
        <tr>
          <td><b>${esc(i.name)}</b></td>
          <td class="ip-cell">${esc(i.ip)}${i.port && i.port !== 80 ? `:${esc(i.port)}` : ''}${i.label ? `<small class="ip-label">${esc(i.label)}</small>` : ''}</td>
          <td>${esc(fmtDate(new Date(i.started).toISOString()))}</td>
          <td>${i.ended ? esc(fmtDate(new Date(i.ended).toISOString())) : '<span class="muted-cell">—</span>'}</td>
          <td>${fmtDuration(i.duration)}</td>
          <td>${i.open
            ? '<span class="uptime-pill bad">Em andamento</span>'
            : '<span class="uptime-pill ok">Resolvido</span>'}</td>
        </tr>`).join('');
    } catch (err) { toast(err.message, 'err'); }
  }
  function readWorkbook(buf) {
    const bytes = new Uint8Array(buf);
    const zip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    const ole = bytes.length > 3 && bytes[0] === 0xd0 && bytes[1] === 0xcf;
    if (!zip && !ole) {
      const text = new TextDecoder('utf-8').decode(bytes);
      return text.includes('\ufffd') ? XLSX.read(bytes, { type: 'array' }) : XLSX.read(text, { type: 'string' });
    }
    return XLSX.read(bytes, { type: 'array' });
  }

  function mapCategory(raw) {
    const s = norm(raw);
    if (!s) return '';
    for (const c of CATEGORIES) {
      const key = norm(c.key);
      const label = norm(c.label);
      if (s === key || s === label || (label && s.includes(label))) return c.key;
    }
    if (/ubs|posto|saude|hospital|clinica/.test(s)) return 'ubs';
    if (/escola|emef|emei|creche|educa/.test(s)) return 'escolas';
    if (/social|cras|creas|assist/.test(s)) return 'social';
    if (/switch/.test(s) && CAT_LABEL['switches']) return 'switches';
    if (/sistema|servidor|ti|rede|roteador|switch/.test(s)) return 'sistemas';
    return '';
  }

  function parseSheet(buf) {
    const wb = readWorkbook(buf);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false })
      .filter(r => r.some(c => String(c ?? '').trim()));
    if (!rows.length) throw new Error('A planilha está vazia.');

    const headerIdx = rows.findIndex(r => r.some(c => /ip|nome|unidade|porta|categoria/i.test(String(c))));
    const hIdx = headerIdx >= 0 ? headerIdx : 0;
    const headers = rows[hIdx].map(h => norm(h));
    const find = (re) => headers.findIndex(h => re.test(h));

    const idx = {
      ip: find(/^(ip|ips|endereco ip|host|hostname|ip address)$/),
      name: find(/(nome|unidade|descricao|local|equipamento)/),
      port: find(/(porta|port)$/),
      category: find(/(categoria|grupo|setor|tipo)/),
      phone: find(/(telefone|fone|tel|whatsapp|celular)/),
      address: headers.findIndex((h, i) => i !== idx.ip && /(endereco|logradouro|rua|avenida)/.test(h)),
      note: find(/(observacao|observacoes|obs|nota|comentario)/),
      label: find(/(rotulo|label|apelido)/),
      probe: find(/(protocolo|probe)/),
    };

    const items = [];
    rows.slice(hIdx + 1).forEach(row => {
      const cell = (i) => (i >= 0 ? String(row[i] ?? '').trim() : '');
      let rawIp = cell(idx.ip);
      if (!rawIp) {
        // procura um IPv4 em qualquer célula (planilha "nome + IP juntos")
        for (const c of row) {
          const m = String(c ?? '').match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
          if (m) { rawIp = m[1]; break; }
        }
      }
      const ipMatch = rawIp.match(/((?:\d{1,3}\.){3}\d{1,3}|[a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::(\d{1,5}))?/i);
      const cleanIp = ipMatch && isValidTarget(ipMatch[1]) ? ipMatch[1] : '';
      const port = Number(cell(idx.port)) || (ipMatch && ipMatch[2] ? Number(ipMatch[2]) : 80);
      let name = cell(idx.name);
      if (!name) {
        name = row.map(c => String(c ?? '').replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, ' ').join(' '))
          .replace(/\s+/g, ' ').trim();
      }
      if (!name && cleanIp) name = cleanIp;
      if (!name && !cleanIp) return;
      const category = mapCategory(cell(idx.category)) || mapCategory(name) || 'sistemas';
      const probeText = norm(cell(idx.probe));
      const probe = /smtp/.test(probeText) ? 'smtp' : /icmp/.test(probeText) ? 'icmp' : /tcp/.test(probeText) ? 'tcp' : '';
      items.push({
        name: name || cleanIp, ip: cleanIp, port, category,
        phone: cell(idx.phone), address: cell(idx.address), note: cell(idx.note),
        label: cell(idx.label), probe,
      });
    });
    return items;
  }

  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        state.importItems = parseSheet(e.target.result);
        state.importFile = file.name;
        if (!state.importItems.length) { toast('Nenhuma unidade ou IP válido encontrado na planilha.', 'err'); return; }
        const unitKeys = new Set(state.importItems.map(i => `${i.category}|${norm(i.name)}`));
        const withIp = state.importItems.filter(i => i.ip).length;
        $('#importSummary').hidden = false;
        $('#importSummary').textContent = `📄 ${file.name} — ${unitKeys.size} unidade(s) e ${withIp} IP(s) encontrados.`;

        $('#admPreviewCount').textContent = `${state.importItems.length} linha(s)`;
        $('#admPreviewBody').innerHTML = state.importItems.slice(0, 12).map(i => `
          <tr><td>${esc(i.name)}</td><td class="ip-cell">${i.ip ? esc(i.ip) : '<span class="muted-cell">Sem IP</span>'}</td><td>${i.ip ? esc(i.port) : '—'}</td>
          <td><span class="cat-badge cat-${esc(i.category)}">${esc(CAT_LABEL[i.category])}</span></td></tr>`).join('');
        $('#importPreview').hidden = false;
        $('#importActions').hidden = false;
        toast(`${unitKeys.size} unidade(s) prontas para importar.`, 'ok');
      } catch (err) {
        toast('Erro ao ler a planilha: ' + err.message, 'err', 5000);
      }
    };
    reader.onerror = () => toast('Não foi possível ler o arquivo.', 'err');
    reader.readAsArrayBuffer(file);
  }

  async function doImport() {
    if (!state.importItems.length) return;
    const mode = document.querySelector('input[name="admMode"]:checked')?.value || 'merge';
    const btn = $('#btnDoImport');
    btn.disabled = true;
    try {
      const r = await api('/api/ips/import', { method: 'POST', body: JSON.stringify({ items: state.importItems, mode }) });
      const parts = [];
      if (r.unitsAdded) parts.push(`${r.unitsAdded} unidade(s) nova(s)`);
      if (r.unitsUpdated) parts.push(`${r.unitsUpdated} unidade(s) atualizada(s)`);
      if (r.ipsAdded) parts.push(`${r.ipsAdded} IP(s) novo(s)`);
      if (r.ipsUpdated) parts.push(`${r.ipsUpdated} IP(s) atualizado(s)`);
      if (r.skipped) parts.push(`${r.skipped} ignorado(s)`);
      toast(`Importação concluída: ${parts.join(', ') || 'nada a alterar'}.`, 'ok', 6000);
      state.importItems = [];
      $('#importPreview').hidden = true;
      $('#importActions').hidden = true;
      $('#importSummary').hidden = true;
      $('#admFile').value = '';
      await loadIps();
      loadOverview();
    } catch (err) {
      toast(err.message, 'err', 5000);
    } finally {
      btn.disabled = false;
    }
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
    if (next.length < 6) { toast('A nova senha precisa ter ao menos 6 caracteres.', 'warn'); return; }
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

  /* --------------------------------- Abas -------------------------------- */
  function loadCategoryPanel() {
    renderCategoryPanel();
  }

  function renderCategoryPanel() {
    const body = $('#catBody');
    if (!body) return;
    const counts = {};
    state.items.forEach(i => { counts[i.category] = (counts[i.category] || 0) + 1; });
    body.innerHTML = CATEGORIES.map(c => `
      <tr data-key="${esc(c.key)}">
        <td><input class="cat-icon-input" value="${esc(c.icon)}" maxlength="4" aria-label="Ícone" style="width:74px;text-align:center"></td>
        <td><input class="cat-label-input" value="${esc(c.label)}" maxlength="40" aria-label="Nome da aba"></td>
        <td><code>${esc(c.key)}</code></td>
        <td>${counts[c.key] || 0}</td>
        <td>
          <div class="row-actions">
            <button class="btn btn-outline btn-sm" data-cat-save="${esc(c.key)}" type="button">Salvar</button>
            <button class="mini-btn del" data-cat-del="${esc(c.key)}" title="Excluir aba" type="button">✕</button>
          </div>
        </td>
      </tr>`).join('');
  }

  async function afterCategoryChange(d) {
    if (d && Array.isArray(d.items)) applyCategories(d.items);
    else await loadCategories();
    renderCategoryPanel();
    loadOverview();
    if (state.items.length) renderIps();
  }

  async function addCategory() {
    const label = $('#newCatLabel').value.trim();
    if (!label) { toast('Informe o nome da nova aba.', 'warn'); $('#newCatLabel').focus(); return; }
    const icon = $('#newCatIcon').value.trim() || '📁';
    try {
      const d = await api('/api/admin/categories', {
        method: 'POST', body: JSON.stringify({ label, icon }),
      });
      $('#newCatLabel').value = '';
      $('#newCatIcon').value = '';
      await afterCategoryChange(d);
      toast(`Aba "${label}" criada.`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
  }

  async function saveCategory(key) {
    const row = $(`#catBody tr[data-key="${key}"]`);
    if (!row) return;
    const label = row.querySelector('.cat-label-input').value.trim();
    const icon = row.querySelector('.cat-icon-input').value.trim() || '📁';
    if (!label) { toast('O nome da aba não pode ficar vazio.', 'warn'); return; }
    try {
      const d = await api('/api/admin/categories/' + encodeURIComponent(key), {
        method: 'PUT', body: JSON.stringify({ label, icon }),
      });
      await afterCategoryChange(d);
      toast('Aba atualizada.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  }

  async function deleteCategory(key) {
    const cat = CATEGORIES.find(c => c.key === key);
    if (!cat) return;
    if (!confirm(`Excluir a aba "${cat.label}"?`)) return;
    try {
      const d = await api('/api/admin/categories/' + encodeURIComponent(key), { method: 'DELETE' });
      await afterCategoryChange(d);
      toast('Aba excluída.', 'ok');
    } catch (err) { toast(err.message, 'err', 6000); }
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
    $$('.modal-backdrop').forEach(bd => bd.addEventListener('click', e => { if (e.target === bd) bd.hidden = true; }));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') $$('.modal-backdrop:not([hidden])').forEach(m => { m.hidden = true; });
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
    $('#btnSaveDigest').addEventListener('click', saveDigest);
    $('#btnSendDigest').addEventListener('click', sendDigestNow);
    $('#btnRefreshIncidents').addEventListener('click', () => loadIncidents(Number($('#availRange').value) || 24));
    $('#btnChangePassword').addEventListener('click', changePassword);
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

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
