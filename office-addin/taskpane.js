/* ============================================================
   Monitor de Unidades — Add-in do Excel (Office.js)
   ============================================================ */
(() => {
  'use strict';

  const STORAGE_KEY = 'monitor-addin-v1';
  const CATEGORIES = [
    { key: 'ubs', label: 'UBS', icon: '🏥' },
    { key: 'escolas', label: 'Escolas', icon: '🎓' },
    { key: 'social', label: 'Social', icon: '🤝' },
    { key: 'sistemas', label: 'Sistemas', icon: '🖥️' },
  ];
  const CAT_LABEL = Object.fromEntries(CATEGORIES.map(c => [c.key, c.label]));

  const state = {
    items: [],
    timeout: 1200,
    serverOk: false,
    checking: false,
    replaceOnImport: false,
    search: '',
    editingId: null,
  };

  const $ = (s) => document.querySelector(s);
  const uid = () => 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

  function toast(msg, type = '', action = null) {
    const el = $('#toast');
    el.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => { el.hidden = true; action.onClick(); });
      el.appendChild(btn);
    }
    el.className = 'toast ' + type;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, action ? 6000 : 3600);
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        items: state.items,
        timeout: state.timeout,
        replaceOnImport: state.replaceOnImport,
      }));
    } catch (_) {}
  }
  function loadState() {
    try {
      const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (Array.isArray(d.items)) state.items = d.items;
      if (d.timeout) state.timeout = d.timeout;
      state.replaceOnImport = !!d.replaceOnImport;
    } catch (_) {}
  }

  /* ----------------------- Leitura da planilha ----------------------- */
  function guessType(header) {
    const s = norm(header);
    if (/^(ip|ips|endereco|endereco ip|host|hostname|address|ip address|ip_address|ip unidade)$/.test(s) || /\bip\b|\bips\b/.test(s)) return 'ip';
    if (/categoria|grupo|setor|tipo|classificacao|group|category/.test(s)) return 'category';
    if (/nome|unidade|descricao|local|estabelecimento|escola|ubs|identificacao|name/.test(s)) return 'name';
    if (/porta|port/.test(s)) return 'port';
    return '';
  }

  function mapCategory(raw) {
    const s = norm(raw);
    if (!s) return '';
    if (/ubs|unidade basica|posto de saude|posto|saude|clinica|hospital/.test(s)) return 'ubs';
    if (/escola|col egio|educacional|educacao|creche|emei|emef|escolar/.test(s)) return 'escolas';
    if (/social|cras|creas|assistencia|beneficio/.test(s)) return 'social';
    if (/sistema|servidor|server|ti|infra|rede|roteador|switch/.test(s)) return 'sistemas';
    return '';
  }

  function extractIp(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const m = s.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
    if (m) {
      const parts = m[1].split('.').map(Number);
      if (parts.every(p => p >= 0 && p <= 255)) {
        const pm = s.match(/:(\d{1,5})/);
        return { ip: m[1], port: pm ? Number(pm[1]) : null };
      }
    }
    const host = s.match(/\b([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\b/i);
    return { ip: host ? host[1] : s.replace(/\s+/g, ''), port: null };
  }

  function cleanLabel(raw) {
    return String(raw ?? '')
      .replace(/[\u2022\u00b7|;,/\t]+/g, ' ')
      .replace(/[\u2013\u2014-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\s+(?:e|ou|com)\s*$/i, '')
      .replace(/^(?:e|ou|com)\s+/i, '')
      .replace(/^[.:#\s]+|[.:#\s]+$/g, '');
  }

  function ipsInText(text) {
    const s = String(text ?? '');
    const hits = [];
    const re = /(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?/g;
    let m;
    while ((m = re.exec(s))) {
      const parts = m[1].split('.').map(Number);
      if (parts.some(p => p > 255)) continue;
      hits.push({ ip: m[1], port: m[2] ? Number(m[2]) : null, start: m.index, end: m.index + m[0].length });
    }
    return hits;
  }

  /* Varre todas as células e monta { nome, ip } mesmo com nome+IP na mesma célula */
  function autoRows(matrix, target) {
    const out = [];
    const seen = new Set();
    matrix.forEach(row => {
      const cells = (row || []).map(c => String(c ?? '').trim());
      if (!cells.some(Boolean)) return;
      const hitsPerCell = cells.map(ipsInText);
      if (!hitsPerCell.some(h => h.length)) return;
      const candidates = [];
      cells.forEach((cell, ci) => {
        const hits = hitsPerCell[ci];
        if (!hits.length) return;
        let leftover = cell;
        hits.slice().reverse().forEach(h => { leftover = leftover.slice(0, h.start) + ' ' + leftover.slice(h.end); });
        leftover = cleanLabel(leftover);
        let others = '';
        cells.forEach((c, i) => {
          if (i === ci || !c || hitsPerCell[i].length) return;
          if (/^\d{1,5}$/.test(c)) return;
          others += ' ' + c;
        });
        others = cleanLabel(others);
        const base = leftover.length > 1 ? leftover : (others.length > 1 ? others : '');
        hits.forEach((h, k) => {
          const name = base ? (hits.length > 1 ? `${base} #${k + 1}` : base) : h.ip;
          const category = target || mapCategory(base) || mapCategory(cell) || 'sistemas';
          candidates.push({ name, ip: h.ip, port: h.port, category });
        });
      });
      const byIp = new Map();
      candidates.forEach(c => {
        const prev = byIp.get(c.ip);
        if (!prev) byIp.set(c.ip, c);
        else if (prev.name === prev.ip && c.name !== c.ip) byIp.set(c.ip, c);
      });
      byIp.forEach(c => {
        const key = c.ip + '|' + c.category;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(c);
      });
    });
    return out;
  }

  async function importFromSheet(target) {
    try {
      await Excel.run(async (context) => {
        const sheet = context.workbook.worksheets.getActiveWorksheet();
        const range = sheet.getUsedRange(true);
        range.load('values');
        await context.sync();
        const rows = range.values.filter(r => r.some(c => String(c ?? '').trim() !== ''));
        if (!rows.length) throw new Error('A planilha ativa está vazia.');

        let headerIdx = 0, best = 0;
        rows.slice(0, 12).forEach((row, idx) => {
          const score = row.filter(c => guessType(c)).length;
          if (score > best) { best = score; headerIdx = idx; }
        });

        const headers = rows[headerIdx].map((h, i) => String(h ?? '').trim() || `Coluna_${i + 1}`);
        const iIp = headers.findIndex(h => guessType(h) === 'ip');
        const iName = headers.findIndex(h => guessType(h) === 'name');
        const iCat = headers.findIndex(h => guessType(h) === 'category');
        const iPort = headers.findIndex(h => guessType(h) === 'port');
        const body = rows.slice(headerIdx + 1);

        // Nome + IP na mesma célula (ou planilha sem cabeçalho de IP) => varredura automática
        const ipRe = /\d{1,3}(?:\.\d{1,3}){3}/;
        const ipColCells = body.map(row => String(row[iIp] ?? '')).filter(s => s.trim());
        const mixed = iIp >= 0 && (
          (!ipColCells.some(s => ipRe.test(s))) ||
          ipColCells.some(s => ipRe.test(s) && /[a-z\u00c0-\u00fa]/i.test(s.replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, '')))
        );
        const useAuto = iIp < 0 || mixed;

        const created = [];
        let skipped = 0;

        if (useAuto) {
          autoRows(rows, target).forEach(a => created.push({
            id: uid(), name: a.name, ip: a.ip, port: a.port || 80, category: a.category,
            note: '', status: 'unknown', ms: null, lastCheck: null,
          }));
        } else {
          body.forEach(row => {
            const parsed = extractIp(row[iIp]);
            if (!parsed || !parsed.ip) { skipped++; return; }
            const category = target || ((iCat >= 0 ? mapCategory(row[iCat]) : '') || mapCategory(row[iName]) || 'sistemas');
            let name = iName >= 0 && String(row[iName] ?? '').trim() ? String(row[iName]).trim() : '';
            if (!name) {
              const rest = cleanLabel(String(row[iIp] ?? '').replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, ' '));
              if (rest.length > 1) name = rest;
            }
            created.push({
              id: uid(),
              name: name || parsed.ip,
              ip: parsed.ip,
              port: (iPort >= 0 && Number(row[iPort])) ? Number(row[iPort]) : (parsed.port || 80),
              category,
              note: '',
              status: 'unknown',
              ms: null,
              lastCheck: null,
            });
          });
        }
        if (!created.length) throw new Error('Nenhum IP válido foi encontrado.');

        if (state.replaceOnImport) {
          state.items = target ? state.items.filter(i => i.category !== target) : [];
        }
        const existing = new Set(state.items.map(i => i.category + '|' + i.ip));
        let added = 0;
        created.forEach(i => {
          const k = i.category + '|' + i.ip;
          if (!existing.has(k)) { state.items.push(i); existing.add(k); added++; }
        });
        saveState(); render();
        const where = target ? ` em ${CAT_LABEL[target]}` : '';
        const dups = created.length - added;
        toast(`${added} IP(s) importado(s)${where}${useAuto ? ' · detecção automática' : ''}${dups ? ` · ${dups} já existia(m)` : ''}${skipped ? ` · ${skipped} ignorado(s)` : ''}.`, 'ok');
      });
    } catch (e) {
      toast('Erro: ' + e.message, 'err');
    }
  }

  /* -------------------------- Exportação ---------------------------- */
  async function writeSheet(context, name, list) {
    const sheets = context.workbook.worksheets;
    let sheet = sheets.getItemOrNullObject(name);
    await context.sync();
    if (sheet.isNullObject) {
      sheet = sheets.add(name);
    } else {
      sheet.getUsedRange().clear();
    }

    const header = ['Unidade', 'IP', 'Porta', 'Categoria', 'Status', 'Latência (ms)', 'Última verificação'];
    const body = list.map(i => [
      i.name, i.ip, i.port, CAT_LABEL[i.category] || i.category,
      ({ online:'Online', offline:'Offline', checking:'Verificando', unknown:'Não verificado' })[i.status] || '—',
      i.status === 'online' && i.ms != null ? i.ms : '',
      i.lastCheck ? new Date(i.lastCheck).toLocaleString('pt-BR') : '',
    ]);
    const online = list.filter(i => i.status === 'online').length;
    const data = [
      header,
      ...body,
      [],
      ['RESUMO', '', '', '', `Online: ${online} / ${list.length}`, '', ''],
      ['Gerado em', new Date().toLocaleString('pt-BR'), '', '', '', '', ''],
    ];

    const range = sheet.getRange(0, 0, data.length, header.length);
    range.values = data;
    await context.sync();

    const head = sheet.getRange(0, 0, 1, header.length);
    head.format.font.bold = true;
    head.format.font.color = '#ffffff';
    head.format.fill.color = '#4f46e5';
    range.format.autofitColumns();
    sheet.freezePanes.freezeRows(1);
    await context.sync();
    return sheet;
  }

  async function exportToSheet(target) {
    const list = target ? state.items.filter(i => i.category === target) : state.items;
    if (!list.length) {
      toast(target ? `Nenhum IP em ${CAT_LABEL[target]}.` : 'Importe os IPs antes de exportar.', 'warn');
      return;
    }
    try {
      await Excel.run(async (context) => {
        if (target) {
          const s = await writeSheet(context, `Monitoramento - ${CAT_LABEL[target]}`, list);
          s.activate();
          await context.sync();
        } else {
          await writeSheet(context, 'Monitoramento', list);
          for (const c of CATEGORIES) {
            const items = state.items.filter(i => i.category === c.key);
            if (items.length) await writeSheet(context, `Monitoramento - ${c.label}`, items);
          }
        }
      });
      toast(target ? `Status de ${CAT_LABEL[target]} exportado.` : 'Status exportado (com abas separadas por unidade).', 'ok');
    } catch (e) {
      toast('Erro ao exportar: ' + e.message, 'err');
    }
  }

  /* ------------------------ Monitoramento --------------------------- */
  function fetchTimeout(url, opts, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(t));
  }

  async function detectServer() {
    try {
      const res = await fetchTimeout('/api/status', {}, 2500);
      const data = await res.json();
      if (res.ok && data && data.ok) {
        state.serverOk = true;
        $('#agentDot').className = 'agent-dot ok';
        $('#agentText').textContent = `Servidor conectado — ping nativo TCP + ICMP (v${data.version || '—'})`;
        return;
      }
    } catch (_) { /* servidor fora do ar */ }
    state.serverOk = false;
    $('#agentDot').className = 'agent-dot off';
    $('#agentText').textContent = 'Servidor offline — a verificação depende dele';
  }

  async function serverPing(targets) {
    const wait = Math.min(60000, Math.max(6000, Math.ceil(targets.length / 20) * 5000 + 4000));
    const res = await fetchTimeout('/api/ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targets: targets.map(i => ({ ip: i.ip, port: i.port, timeout: state.timeout })),
        method: 'auto',
      }),
    }, wait);
    const data = await res.json();
    if (!res.ok || !Array.isArray(data.results)) throw new Error((data && data.error) || 'resposta inválida');
    return data.results;
  }

  function applyResult(item, r) {
    const prev = item.status;
    item.status = r.online ? 'online' : 'offline';
    item.ms = r.online ? (r.ms ?? null) : null;
    item.lastCheck = Date.now();
    if (prev !== item.status && prev !== 'unknown') {
      toast(`${item.name}: ${item.status === 'online' ? 'ONLINE' : 'OFFLINE'}`, item.status === 'online' ? 'ok' : 'err');
    }
  }

  function setProgress(pct, text) {
    $('#progress').hidden = pct == null;
    if (pct != null) {
      $('#progressBar').style.width = pct + '%';
      $('#progressText').textContent = text;
    }
  }

  async function checkAll() {
    if (state.checking) return;
    if (!state.items.length) { toast('Importe os IPs primeiro.', 'warn'); return; }
    state.checking = true;
    $('#btnVerificar').disabled = true;
    state.items.forEach(i => { i.status = 'checking'; });
    render();
    setProgress(10, 'Consultando o servidor...');

    let results = null;
    if (state.serverOk) {
      try {
        const arr = await serverPing(state.items);
        if (Array.isArray(arr) && arr.length === state.items.length) results = arr;
      } catch (_) {
        state.serverOk = false;
        $('#agentDot').className = 'agent-dot off';
        $('#agentText').textContent = 'Servidor não respondeu — verificação indisponível';
      }
    }

    if (!results) {
      state.items.forEach(item => {
        item.status = 'unknown';
        item.ms = null;
        item.lastCheck = null;
      });
      setProgress(null);
      toast('Servidor offline: ligue o iniciar-servidor.bat para verificar.', 'warn');
      state.checking = false;
      $('#btnVerificar').disabled = false;
      render();
      return;
    }

    setProgress(70, 'Atualizando status...');
    state.items.forEach((item, idx) => applyResult(item, results[idx] || { online: false, ms: null }));
    setProgress(100, 'Concluído');
    setTimeout(() => setProgress(null), 900);

    saveState(); render();
    state.checking = false;
    $('#btnVerificar').disabled = false;
  }

  /* -------------------------- Adicionar / editar --------------------- */
  let clearArmed = false, clearTimer = null;

  function openAddForm(id) {
    const item = id ? state.items.find(i => i.id === id) : null;
    state.editingId = item ? item.id : null;
    $('#addFormTitle').textContent = item ? 'Editar IP' : 'Adicionar IP';
    $('#addName').value = item ? item.name : '';
    $('#addIp').value = item ? item.ip : '';
    $('#addPort').value = item ? item.port : 80;
    $('#addCat').value = item ? item.category : 'ubs';
    $('#btnSaveAdd').textContent = item ? 'Salvar alterações' : 'Adicionar';
    $('#addForm').hidden = false;
    $('#btnAdicionar').hidden = true;
    setTimeout(() => $('#addIp').focus(), 40);
  }

  function closeAddForm() {
    state.editingId = null;
    $('#addForm').hidden = true;
    $('#btnAdicionar').hidden = false;
    $('#addPort').value = 80;
    $('#addName').value = '';
    $('#addIp').value = '';
  }

  function saveManual(e) {
    e.preventDefault();
    const name = $('#addName').value.trim();
    const parsed = extractIp($('#addIp').value.trim());
    const ipOk = parsed && (
      (/^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.ip) && parsed.ip.split('.').every(p => Number(p) <= 255)) ||
      /^[a-z0-9][a-z0-9.-]*$/i.test(parsed.ip)
    );
    if (!name) { toast('Informe o nome da unidade.', 'warn'); $('#addName').focus(); return; }
    if (!ipOk) { toast('Informe um IP válido. Ex.: 10.10.0.11', 'warn'); $('#addIp').focus(); return; }

    let portVal = Number($('#addPort').value) || 0;
    if (parsed.port && (!portVal || portVal === 80)) portVal = parsed.port;
    const port = Math.min(65535, Math.max(1, portVal || 80));
    const category = CAT_LABEL[$('#addCat').value] ? $('#addCat').value : 'ubs';
    const dup = state.items.find(i => i.id !== state.editingId && i.ip === parsed.ip && i.category === category);
    if (dup) { toast(`Este IP já está em ${CAT_LABEL[category]}: "${dup.name}".`, 'warn'); return; }

    let created = null;
    if (state.editingId) {
      const item = state.items.find(i => i.id === state.editingId);
      if (item) Object.assign(item, { name, ip: parsed.ip, port, category, status: 'unknown', ms: null, lastCheck: null });
      toast('IP atualizado.', 'ok');
    } else {
      created = { id: uid(), name, ip: parsed.ip, port, category, note: '', status: 'unknown', ms: null, lastCheck: null };
      state.items.push(created);
      toast(`"${name}" adicionado em ${CAT_LABEL[category]}.`, 'ok');
    }
    saveState();
    closeAddForm();
    render();
    if (created) checkOne(created);
  }

  function deleteItem(id) {
    const idx = state.items.findIndex(i => i.id === id);
    if (idx < 0) return;
    const [item] = state.items.splice(idx, 1);
    saveState(); render();
    toast(`"${item.name}" (${item.ip}) excluído.`, 'ok', {
      label: 'Desfazer',
      onClick: () => {
        if (!state.items.some(i => i.id === item.id)) {
          state.items.splice(Math.min(idx, state.items.length), 0, item);
          saveState(); render();
        }
      },
    });
  }

  function clearAll() {
    const btn = $('#btnLimpar');
    if (!state.items.length) { toast('A lista já está vazia.', 'warn'); return; }
    if (!clearArmed) {
      clearArmed = true;
      btn.classList.add('armed');
      btn.textContent = 'ok?';
      btn.title = 'Clique de novo para apagar todos os IPs';
      clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        clearArmed = false;
        btn.classList.remove('armed');
        btn.textContent = '🗑';
        btn.title = 'Remover todos os IPs do painel';
      }, 3000);
      toast(`${state.items.length} IP(s) serão apagados. Clique em "ok?" para confirmar.`, 'warn');
      return;
    }
    clearTimeout(clearTimer);
    clearArmed = false;
    btn.classList.remove('armed');
    btn.textContent = '🗑';
    const backup = state.items.slice();
    state.items = [];
    saveState(); render();
    toast('Lista limpa.', 'warn', {
      label: 'Desfazer',
      onClick: () => { state.items = backup; saveState(); render(); },
    });
  }

  async function checkOne(item) {
    item.status = 'checking'; render();
    if (!state.serverOk) {
      item.status = 'unknown';
      render();
      toast('Servidor offline: não é possível verificar agora.', 'warn');
      return;
    }
    try {
      const arr = await serverPing([item]);
      if (!arr[0]) throw new Error('resposta vazia');
      applyResult(item, arr[0]);
    } catch (_) {
      item.status = 'unknown';
      toast('Servidor não respondeu à verificação.', 'warn');
    }
    saveState(); render();
  }

  /* ----------------------------- Render ----------------------------- */
  function render() {
    const total = state.items.length;
    const on = state.items.filter(i => i.status === 'online').length;
    const off = state.items.filter(i => i.status === 'offline').length;
    $('#statTotal').textContent = total;
    $('#statOnline').textContent = on;
    $('#statOffline').textContent = off;

    $('#groups').innerHTML = CATEGORIES.map(cat => {
      const all = state.items.filter(i => i.category === cat.key);
      const q = norm(state.search);
      const list = q ? all.filter(i => norm(i.name).includes(q) || norm(i.ip).includes(q)) : all;
      const rows = list.length ? list.map(i => {
        const st = i.status;
        const meta = st === 'online' ? `<b>${i.ms ?? 0} ms</b>` : (st === 'offline' ? '<b>falhou</b>' : '...');
        return `<div class="row ${st}" data-id="${i.id}">
          <span class="dot"></span>
          <div class="info"><div class="nm" title="${esc(i.name)}">${esc(i.name)}</div><div class="ip">${esc(i.ip)}:${esc(i.port)}</div></div>
          <div class="meta">${meta}</div>
          <div class="acts">
            <button class="mini" data-action="test" data-id="${i.id}" title="Testar agora">▶</button>
            <button class="mini" data-action="edit" data-id="${i.id}" title="Editar">✎</button>
            <button class="mini danger" data-action="remove" data-id="${i.id}" title="Excluir">✕</button>
          </div>
        </div>`;
      }).join('') : `<div class="empty">${q ? 'Nenhum resultado' : 'Nenhum IP'}</div>`;
      return `<section class="group">
        <div class="group-head">
          <span>${cat.icon}</span><h2>${cat.label}</h2><span class="count">${list.length}</span>
          <button class="mini" data-action="import" data-cat="${cat.key}" title="Importar IPs para ${cat.label}">⬆</button>
          <button class="mini" data-action="export" data-cat="${cat.key}" title="Exportar ${cat.label}">⬇</button>
        </div>
        <div class="group-list">${rows}</div>
      </section>`;
    }).join('');

    $('#hint').hidden = total > 0;
  }

  /* ------------------------------ Init ------------------------------ */
  function bind() {
    $('#btnImportar').addEventListener('click', () => importFromSheet());
    $('#btnVerificar').addEventListener('click', checkAll);
    $('#btnExportar').addEventListener('click', () => exportToSheet());
    $('#btnAdicionar').addEventListener('click', () => openAddForm());
    $('#addForm').addEventListener('submit', saveManual);
    $('#btnCancelAdd').addEventListener('click', closeAddForm);
    $('#addIp').addEventListener('input', () => {
      const p = extractIp($('#addIp').value);
      if (p && p.port) $('#addPort').value = p.port;
    });
    $('#chkReplace').addEventListener('change', e => {
      state.replaceOnImport = e.target.checked;
      saveState();
    });
    $('#btnLimpar').addEventListener('click', clearAll);
    $('#txtBusca').addEventListener('input', e => { state.search = e.target.value; render(); });
    $('#cfgTimeout').addEventListener('change', e => {
      state.timeout = Math.max(200, Number(e.target.value) || 1200);
      saveState();
    });
    $('#groups').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const { action, cat, id } = btn.dataset;
      if (action === 'import') importFromSheet(cat);
      else if (action === 'export') exportToSheet(cat);
      else if (action === 'edit') openAddForm(id);
      else if (action === 'remove') deleteItem(id);
      else if (action === 'test') {
        const item = state.items.find(i => i.id === id);
        if (item) checkOne(item);
      }
    });
  }

  async function runActionFromQuery() {
    const action = new URLSearchParams(location.search).get('action');
    if (!action) return;
    if (action === 'importar') await importFromSheet();
    else if (action === 'verificar') await checkAll();
    else if (action === 'exportar') await exportToSheet();
  }

  Office.onReady(async (info) => {
    loadState();
    $('#cfgTimeout').value = state.timeout;
    $('#chkReplace').checked = state.replaceOnImport;
    $('#addCat').innerHTML = CATEGORIES.map(c => `<option value="${c.key}">${c.label}</option>`).join('');
    bind();
    render();
    detectServer().then(runActionFromQuery);
  });
})();
