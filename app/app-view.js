/* ============================================================
   Monitor de Unidades — Renderização do painel
   ------------------------------------------------------------
   Extraído de app.js para manter cada arquivo abaixo de 500 linhas.
   Recebe estado, abas e utilidades por injeção; devolve { render }.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorAppView = Object.freeze({
    create(deps) {
      const {
        getState, getCategories, getLabel, $, $$, esc, norm, digitsOf, canEdit,
        isPublicIp, hideUnitTip, fmtTime, addrText, renderStats, refreshBaseBanner,
      } = deps;

  /* Compara IP aceitando com ou sem pontuação: "203.0.113.10" e
     "203011310" encontram o mesmo alvo. */
  function ipMatchesQuery(ip, query) {
    const q = norm(query);
    if (!q) return true;
    if (norm(ip).includes(q)) return true;
    const qd = digitsOf(query);
    return qd.length >= 3 && digitsOf(ip).includes(qd);
  }

  /* Destaca o trecho encontrado sem perder acentos/maiúsculas do original. */
  function highlightHit(text, query) {
    const raw = String(text ?? '');
    const q = norm(query);
    if (!q) return esc(raw);
    let folded = '';
    const map = [];
    for (let i = 0; i < raw.length; i++) {
      const base = raw[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      for (const ch of base) { folded += ch; map.push(i); }
    }
    const pos = folded.indexOf(q);
    if (pos >= 0) {
      const start = map[pos];
      const end = pos + q.length < map.length ? map[pos + q.length] : raw.length;
      return esc(raw.slice(0, start)) + '<mark class="hit">' + esc(raw.slice(start, end)) + '</mark>' + esc(raw.slice(end));
    }
    const qd = digitsOf(query);
    if (qd.length >= 3 && digitsOf(raw).includes(qd)) return `<mark class="hit">${esc(raw)}</mark>`;
    return esc(raw);
  }

  function latencySvg(h) {
    const arr = Array.isArray(h && h.msBuckets) ? h.msBuckets : [];
    const values = arr.filter(v => v != null);
    if (!values.length) return '';
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = Math.max(1, max - min);
    const W = 100, H = 13, pad = 2;
    let d = '';
    let pen = false;
    arr.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      const x = arr.length > 1 ? (i / (arr.length - 1)) * W : W / 2;
      const y = H - pad - ((v - min) / range) * (H - pad * 2);
      d += `${pen ? ' L' : ' M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      pen = true;
    });
    if (!d) return '';
    if (values.length === 1) {
      const y = (H - pad - ((values[0] - min) / range) * (H - pad * 2)).toFixed(1);
      d = `M${W - 7} ${y} L${W} ${y}`;
    }
    const avg = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
    return `<svg class="ip-lat" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Latência média de ${avg} ms"><path d="${d.trim()}"/></svg>`;
  }

  function trendHtml(id) {
    const state = getState();
    const h = state.uptime[id];
    if (!h) return '';
    const bars = Array.isArray(h.buckets) && h.buckets.some(v => v !== null)
      ? `<div class="ip-spark">${h.buckets.map(v => {
        if (v === null) return '<i class="sb empty"></i>';
        const cls = v >= 90 ? 'ok' : v >= 50 ? 'warn' : 'bad';
        return `<i class="sb ${cls}" style="opacity:${(0.3 + (v / 100) * 0.7).toFixed(2)}"></i>`;
      }).join('')}</div>`
      : '';
    const line = latencySvg(h);
    if (!bars && !line) return '';
    const pct = h.uptime != null ? h.uptime.toFixed(1).replace('.', ',') + '%' : 'sem dados';
    const lat = h.avgMs != null ? ` · latência média ${h.avgMs} ms` : '';
    const loss = h.loss != null ? ` · perda ${String(h.loss).replace('.', ',')}%` : '';
    return `<div class="ip-trend" title="Disponibilidade 24h: ${pct}${lat}${loss} · ${h.checks} verificação(ões)">${bars}${line}</div>`;
  }

  function render() {
    const state = getState();
    const categories = getCategories();
    hideUnitTip();
    const scrolls = {};
    $$('.col-list').forEach(el => { scrolls[el.dataset.cat] = el.scrollTop; });

    const q = norm(state.search);
    const rawQ = state.search;
    const editable = canEdit();
    const board = $('#board');
    let foundUnits = 0;
    let foundIps = 0;
    board.innerHTML = categories.map(cat => {
      const allCat = state.units.filter(u => u.category === cat.key);
      const matches = (u) => {
        if (!q) return true;
        if ([u.name, u.phone, u.address, u.note, getLabel(cat.key)].some(v => norm(v).includes(q))) return true;
        return u.ips.some(t => ipMatchesQuery(t.ip, rawQ) || norm(t.label).includes(q) || norm(t.probe).includes(q));
      };
      let all = allCat.filter(matches);
      if (state.publicOnly) all = all.filter(u => u.ips.some(t => isPublicIp(t.ip)));
      const list = all;
      const targets = list.flatMap(u => u.ips);
      foundUnits += list.length;
      foundIps += targets.length;
      const online = targets.filter(t => t.status === 'online').length;
      const offline = targets.filter(t => t.status === 'offline').length;
      const checked = online + offline;
      const pending = targets.length - checked;
      const pct = checked ? Math.round((online / checked) * 100) : 0;
      const ringTitle = checked
        ? `${online} de ${checked} IP(s) verificados online (${pct}%)`
        : `${targets.length} IP(s) — ainda não verificado`;
      const ringStyle = checked
        ? `background: conic-gradient(var(--online) ${pct}%, var(--offline) 0)`
        : 'background: var(--border)';

      const emptyTitle = q
        ? 'Nenhum resultado nesta categoria'
        : (state.publicOnly ? 'Nenhuma unidade com IP público' : 'Nenhuma unidade cadastrada');
      const emptyHint = q
        ? 'Tente outro termo de busca'
        : (state.publicOnly
          ? 'Desative “Só públicos” para ver todas as unidades'
          : (editable ? 'Cadastre uma unidade ou importe uma planilha' : 'Modo visualização — peça a um administrador para cadastrar as unidades'));
      const itemsHtml = list.length ? list.map(unitCardHtml).join('') : `
        <div class="col-empty">
          <span>${q ? '🔍' : cat.icon}</span>
          <div>${emptyTitle}</div>
          <small>${emptyHint}</small>
          ${editable && !q && !state.publicOnly ? `<button class="col-add-btn" data-action="add" data-cat="${cat.key}">+ Cadastrar unidade</button>` : ''}
        </div>`;

      const showFiltered = q && list.length !== allCat.length && list.length > 0;
      return `
      <section class="column" data-cat="${cat.key}">
        <div class="col-head">
          <div class="col-icon">${cat.icon}</div>
          <div class="col-titles">
            <h2>${cat.label}</h2>
            <span class="col-sub">${list.length} unidade${list.length === 1 ? '' : 's'} · ${targets.length} IP${targets.length === 1 ? '' : 's'}${showFiltered ? ` · ${list.length} exibida${list.length === 1 ? '' : 's'}` : ''}</span>
          </div>
          <span class="col-ring" style="${ringStyle}" title="${ringTitle}" role="img" aria-label="${ringTitle}">
            <span>${list.length}</span>
          </span>
        </div>
        <div class="col-summary">
          <span class="pill on" title="${online} IP(s) online"><i></i>${online} online</span>
          <span class="pill off" title="${offline} IP(s) offline"><i></i>${offline} offline</span>
          ${pending ? `<span class="pill idle" title="Aguardando verificação"><i></i>${pending} aguardando</span>` : ''}
        </div>
        <div class="col-body">
          <div class="col-list" data-cat="${cat.key}">${itemsHtml}</div>
        </div>
        <div class="col-actions">
          <button class="btn-report-col" data-action="category-report" data-cat="${cat.key}" data-label="${esc(cat.label)}" title="Relatório de quedas de ${esc(cat.label)}">📄 Relatório do bloco</button>
          ${editable ? `
          <button class="btn-add-col" data-action="add" data-cat="${cat.key}" title="Cadastrar uma unidade nesta categoria">+ Unidade</button>
          <button class="btn-import" data-action="import" data-cat="${cat.key}">ImportList</button>
          <button class="btn-export" data-action="export" data-cat="${cat.key}">ExportList</button>` : `
          <span class="col-locked" title="Perfil de teste — somente visualização">🔒 Somente leitura</span>`}
        </div>
      </section>`;
    }).join('');

    const resultsBar = $('#searchResults');
    if (resultsBar) {
      resultsBar.hidden = !q;
      if (q) {
        const uTxt = `${foundUnits} unidade${foundUnits === 1 ? '' : 's'}`;
        const iTxt = `${foundIps} IP${foundIps === 1 ? '' : 's'}`;
        const plural = (foundUnits === 1 && foundIps === 1) ? '' : 's';
        $('#searchSummary').innerHTML = `🔎 <b>${uTxt}</b> e <b>${iTxt}</b> encontrado${plural} para “${esc(state.search.trim())}”`;
      }
    }
    const clearSearchBtn = $('#btnClearSearch');
    if (clearSearchBtn) clearSearchBtn.hidden = !$('#txtSearch').value;

    Object.entries(scrolls).forEach(([cat, top]) => {
      const el = $(`.col-list[data-cat="${cat}"]`);
      if (el) el.scrollTop = top;
    });

    renderStats();
    const publicCount = state.items.filter(t => isPublicIp(t.ip)).length;
    $('#footerInfo').textContent = `${state.units.length} unidade${state.units.length === 1 ? '' : 's'} · ${state.items.length} IP${state.items.length === 1 ? '' : 's'} · ${publicCount} público${publicCount === 1 ? '' : 's'}${state.publicOnly ? ' · filtro “só públicos” ativo' : ''}`;
    refreshBaseBanner();
  }

  function unitCardHtml(u) {
    const state = getState();
    const editable = canEdit();
    const ips = Array.isArray(u.ips) ? u.ips : [];
    const online = ips.filter(t => t.status === 'online').length;
    const offline = ips.filter(t => t.status === 'offline').length;
    const checking = ips.some(t => t.status === 'checking');
    const agg = !ips.length ? 'empty' : (checking ? 'checking' : (offline ? 'offline' : (online === ips.length ? 'online' : 'unknown')));
    const flash = ips.map(t => state.flash[t.id]).find(f => f && f.until > Date.now());
    const flashCls = flash ? ` flash-${flash.kind}` : '';
    const contact = [
      u.phone ? `<span title="${esc(u.phone)}">📞 ${esc(u.phone)}</span>` : '',
      u.address ? `<span title="${esc(u.address)}">📍 ${esc(u.address)}</span>` : '',
    ].filter(Boolean).join('');
    const rows = ips.length
      ? ips.map(t => targetRowHtml(u, t, editable)).join('')
      : `<div class="unit-empty-ip">Sem IP cadastrado${editable ? ' — use ✎ para adicionar' : ''}.</div>`;
    return `
    <div class="unit-card ${agg}${flashCls}" data-unit-id="${esc(u.id)}">
      <div class="unit-card-head">
        <span class="status-dot" title="${statusTitle(agg)}"></span>
        <div class="unit-card-title">
          <div class="unit-name" tabindex="0" data-tip-id="${esc(u.id)}" aria-label="${esc(u.name)}${contact ? ' — telefone e endereço ao passar o mouse ou focar' : ''}">${highlightHit(u.name, state.search)}</div>
          <div class="unit-contact">${contact || '<span class="muted-inline">Sem telefone ou endereço</span>'}</div>
        </div>
        <div class="unit-card-meta">
          <span class="unit-ip-count" title="${ips.length} IP(s) monitorado(s)">${ips.length} IP${ips.length === 1 ? '' : 's'}</span>
          <button class="mini-btn" data-action="unit-report" data-id="${esc(u.id)}" data-name="${esc(u.name)}" title="Relatório de quedas desta unidade" aria-label="Relatório de quedas de ${esc(u.name)}">📄</button>
          ${editable ? `
          <button class="mini-btn" data-action="edit" data-id="${esc(u.id)}" title="Editar unidade e IPs">✎</button>
          <button class="mini-btn del" data-action="delete-unit" data-id="${esc(u.id)}" title="Excluir unidade">✕</button>` : ''}
        </div>
      </div>
      <div class="unit-ip-rows">${rows}</div>
    </div>`;
  }

  function targetRowHtml(u, t, editable) {
    const state = getState();
    const st = t.status || 'unknown';
    const lossTxt = t.loss != null && t.loss > 0 ? ` · perda ${Math.round(t.loss * 100)}%` : '';
    const viaTxt = t.via === 'tcp' ? 'TCP' : t.via === 'icmp' ? 'ICMP' : t.via === 'smtp' ? 'SMTP' : t.via === 'http' ? 'HTTP' : '';
    const probeTxt = t.probe === 'smtp' ? 'SMTP' : t.probe === 'tcp' ? 'TCP' : t.probe === 'icmp' ? 'ICMP' : '';
    const latency = st === 'online' && t.ms != null ? `${t.ms} ms` : (st === 'offline' ? 'falhou' : '—');
    const latencyTitle = st === 'online'
      ? `${viaTxt || 'Ping'}${t.ms != null ? ` · ${t.ms} ms` : ''}${lossTxt}`
      : (st === 'offline' ? 'Sem resposta na última verificação' : 'Aguardando verificação');
    const addr = addrText(t);
    const portTxt = addr !== String(t.ip || '') ? `:${esc(t.port)}` : '';
    const pub = isPublicIp(t.ip);
    const flash = state.flash[t.id];
    const flashCls = flash && flash.until > Date.now() ? ` flash-${flash.kind}` : '';
    return `
    <div class="ip-item ${st}${flashCls}" data-id="${esc(t.id)}" data-unit-id="${esc(u.id)}">
      <span class="status-dot" title="${statusTitle(st)}"></span>
      <div class="ip-info">
        <div class="ip-sub">
          <span class="ip-addr" data-copy="${esc(addr)}" title="Clique para copiar ${esc(addr)}">${pub ? '<span class="ip-pub" title="IP público" aria-label="IP público">🌐</span>' : ''}${highlightHit(t.ip, state.search)}<span class="ip-port">${portTxt}</span></span>
          ${t.label ? `<span class="ip-note" title="${esc(t.label)}">${highlightHit(t.label, state.search)}</span>` : ''}
          ${probeTxt ? `<span class="ip-proto" title="Protocolo de verificação: ${probeTxt}">${probeTxt}</span>` : ''}
        </div>
      </div>
      <div class="ip-meta">
        <div class="ip-latency" title="${esc(latencyTitle)}">${latency}</div>
        <div class="ip-time">${t.lastCheck ? fmtTime(t.lastCheck) : '—'}</div>
      </div>
      ${trendHtml(t.id)}
      <div class="ip-actions">
        <button class="mini-btn" data-action="test" data-id="${esc(t.id)}" title="Testar agora">▶</button>
        ${editable ? `
        <button class="mini-btn" data-action="edit" data-id="${esc(u.id)}" title="Editar unidade e IPs">✎</button>
        <button class="mini-btn del" data-action="delete-ip" data-id="${esc(t.id)}" data-unit="${esc(u.id)}" title="Excluir este IP">✕</button>` : ''}
      </div>
    </div>`;
  }

  function statusTitle(st) {
    return { online: 'Online', offline: 'Offline', checking: 'Verificando...', unknown: 'Não verificado' }[st] || 'Desconhecido';
  }
      return { render };
    },
  });
})();
