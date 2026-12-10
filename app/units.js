/* ===== app/spreadsheet.js ===== */
/* ============================================================
   Monitor de Unidades — Planilhas (importação e exportação)
   ------------------------------------------------------------
   Extraído de app.js. As abas são lidas por getter para refletir
   mudanças feitas no painel administrativo sem recarregar a página.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorSpreadsheet = Object.freeze({
    create(deps) {
      const {
        state, norm, $, $$, esc, toast, showModal, hideModal,
        allowEdit, canEdit, apiJson, loadFromServer, render, restartTimer,
        uid, flattenUnits, save, checkAll, fallbackCategoryKey, fmtDate,
        PROBE_LABEL, getCategories, getLabel,
      } = deps;

  /* ------------------------ Importação de Excel ------------------------ */
  const HEADER_RULES = [
    { type: 'ip',       re: /^(ip|ips|endereco|endereco ip|host|hostname|address|ip address|ipaddress|ip_address|ip unidade|ip equipamento)$/i },
    { type: 'ip',       re: /\bip\b|\bips\b/i },
    { type: 'category', re: /categoria|grupo|setor|tipo|classificacao|group|category|localidade/i },
    { type: 'name',     re: /nome|unidade|descricao|local|estabelecimento|escola|ubs|identificacao|name|titulo/i },
    { type: 'port',     re: /porta|port/i },
    { type: 'note',     re: /obs|observacao|nota|detalhe/i },
  ];

  function guessType(header) {
    const s = norm(header);
    for (const rule of HEADER_RULES) if (rule.re.test(s)) return rule.type;
    return '';
  }

  function mapCategory(raw) {
    const s = norm(raw);
    if (!s) return '';
    for (const c of getCategories()) {
      const key = norm(c.key);
      const label = norm(c.label);
      if (s === key || s === label || (label && s.includes(label))) return c.key;
    }
    if (/ubs|unidade basica|posto de saude|posto|saude|clinica|hospital|policlinica|consultorio/.test(s)) return 'ubs';
    if (/escola|col egio|educacional|educacao|creche|emei|emef|escolar|liceu/.test(s)) return 'escolas';
    if (/social|cras|creas|assistencia|beneficio|acolhimento/.test(s)) return 'social';
    if (/switch/.test(s) && getLabel('switches')) return 'switches';
    if (/sistema|servidor|server|ti|infra|database|banco|rede|roteador|switch/.test(s)) return 'sistemas';
    return '';
  }

  function extractIp(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return null;
    const m = s.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
    if (m) {
      const parts = m[1].split('.').map(Number);
      if (parts.length === 4 && parts.every(p => p >= 0 && p <= 255)) {
        const portMatch = s.match(/:(\d{1,5})/);
        return { ip: m[1], port: portMatch ? Number(portMatch[1]) : null };
      }
    }
    const host = s.match(/\b([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\b/i);
    if (host) return { ip: host[1], port: null };
    return { ip: s.replace(/\s+/g, ''), port: null };
  }

  /* ---------- Detecção automática (nome + IP na mesma célula) ---------- */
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
      if (parts.length !== 4 || parts.some(p => p > 255)) continue;
      hits.push({ ip: m[1], port: m[2] ? Number(m[2]) : null, start: m.index, end: m.index + m[0].length });
    }
    return hits;
  }

  function autoDetectRows(d, fallback) {
    const matrix = (d.rawRows && d.rawRows.length) ? d.rawRows : [d.headers, ...d.dataRows];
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
        hits.slice().reverse().forEach(h => {
          leftover = leftover.slice(0, h.start) + ' ' + leftover.slice(h.end);
        });
        leftover = cleanLabel(leftover);
        let others = '';
        cells.forEach((c, i) => {
          if (i === ci || !c || hitsPerCell[i].length) return;
          if (/^\d{1,5}$/.test(c)) return; // ignora portas e números soltos
          others += ' ' + c;
        });
        others = cleanLabel(others);
        const base = leftover.length > 1 ? leftover : (others.length > 1 ? others : '');
        hits.forEach((h, k) => {
          const name = base ? (hits.length > 1 ? `${base} #${k + 1}` : base) : h.ip;
          const category = mapCategory(base) || mapCategory(cell) || fallback || fallbackCategoryKey();
          candidates.push({ name, ip: h.ip, port: h.port, category });
        });
      });
      // Se o mesmo IP aparece repetido na linha, mantém a versão com nome de verdade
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

  /* Converte a planilha lida em linhas prontas para importação */
  function importRows() {
    const d = state.importData;
    if (!d) return [];
    const fallback = $('#importTarget').value || state.importForcedCat || '';
    const auto = $('#chkAuto').checked;
    if (auto) return autoDetectRows(d, fallback);

    const iIp = Number($('#mapIp').value);
    const iName = Number($('#mapName').value);
    const iCat = Number($('#mapCategory').value);
    const iPort = Number($('#mapPort').value);
    const iNote = Number($('#mapNote').value);
    if (iIp < 0) return [];

    const rows = [];
    d.dataRows.forEach(row => {
      const rawIp = row[iIp];
      const parsed = extractIp(rawIp);
      if (!parsed || !parsed.ip) return;
      let cat = (iCat >= 0 ? mapCategory(row[iCat]) : '') || mapCategory(row[iName]) || fallback || fallbackCategoryKey();
      if (!getLabel(cat)) cat = fallbackCategoryKey();
      const port = (iPort >= 0 && Number(row[iPort])) ? Number(row[iPort]) : (parsed.port || state.settings.port);
      let name = iName >= 0 && String(row[iName] ?? '').trim() ? String(row[iName]).trim() : '';
      if (!name) {
        const rest = cleanLabel(String(rawIp ?? '').replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, ' '));
        if (rest.length > 1) name = rest;
      }
      const note = iNote >= 0 ? String(row[iNote] ?? '').trim() : '';
      rows.push({ name: name || parsed.ip, ip: parsed.ip, port, category: cat, note });
    });
    return rows;
  }

  function readSheet(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const isZip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;   // .xlsx / .ods
    const isOle = bytes.length > 3 && bytes[0] === 0xd0 && bytes[1] === 0xcf;  // .xls antigo
    let wb;
    if (!isZip && !isOle && typeof TextDecoder === 'function') {
      // CSV/TXT: decodifica em UTF-8 para não quebrar acentos (ç, ã, é...)
      const text = new TextDecoder('utf-8').decode(bytes);
      wb = text.includes('\ufffd')
        ? XLSX.read(bytes, { type: 'array', cellDates: false }) // fallback p/ arquivos em ANSI
        : XLSX.read(text, { type: 'string', cellDates: false });
    } else {
      wb = XLSX.read(bytes, { type: 'array', cellDates: false });
    }
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false })
      .filter(r => r.some(c => String(c ?? '').trim() !== ''));
    if (!rows.length) throw new Error('A planilha está vazia.');

    let headerIdx = 0, best = 0;
    rows.slice(0, 12).forEach((row, idx) => {
      const score = row.filter(c => guessType(c)).length;
      if (score > best) { best = score; headerIdx = idx; }
    });

    const headers = rows[headerIdx].map((h, i) => String(h ?? '').trim() || `Coluna_${i + 1}`);
    const dataRows = rows.slice(headerIdx + 1);
    const guessed = {
      ip: headers.findIndex(h => guessType(h) === 'ip'),
      name: headers.findIndex(h => guessType(h) === 'name'),
      category: headers.findIndex(h => guessType(h) === 'category'),
      port: headers.findIndex(h => guessType(h) === 'port'),
      note: headers.findIndex(h => guessType(h) === 'note'),
    };
    const foundIpHeader = guessed.ip >= 0;
    if (guessed.ip < 0) guessed.ip = 0;
    return { headers, dataRows, rawRows: rows, foundIpHeader, guessed, sheetName: wb.SheetNames[0] };
  }

  /* Vale usar a varredura automática? (IP e nome na mesma célula / sem coluna de IP) */
  function shouldAutoDetect(parsed) {
    const ipRe = /\d{1,3}(?:\.\d{1,3}){3}/;
    if (!parsed.foundIpHeader) return true;
    const cells = parsed.dataRows.map(r => String(r[parsed.guessed.ip] ?? '')).filter(s => s.trim());
    if (!cells.some(s => ipRe.test(s))) return true; // a coluna detectada não tem IPs
    return cells.some(s => ipRe.test(s) && /[a-z\u00c0-\u00fa]/i.test(s.replace(/\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?/g, '')));
  }

  function fillSelect(sel, headers, selected) {
    sel.innerHTML = '<option value="-1">(nenhuma)</option>' + headers.map((h, i) =>
      `<option value="${i}" ${i === selected ? 'selected' : ''}>${esc(h)}</option>`).join('');
  }

  function openImport(cat = null) {
    if (!allowEdit('importar planilhas')) return;
    state.importData = null;
    state.importForcedCat = cat;
    const ctx = $('#importContext');
    if (cat) {
      ctx.hidden = false;
      ctx.textContent = `📥 Importando para: ${getLabel(cat)} — você pode mudar a unidade de cada IP na tabela abaixo.`;
      $('#importTarget').value = cat;
    } else {
      ctx.hidden = true;
      $('#importTarget').value = '';
    }
    $('#applyAllCat').value = '';
    $('#chkAuto').checked = false;
    $('#manualMap').hidden = false;
    $('#autoHint').hidden = true;
    $('#dropzone').hidden = false;
    $('#importMapping').hidden = true;
    $('#btnConfirmImport').disabled = true;
    $('#previewTable').innerHTML = '';
    $('#previewCount').textContent = '';
    $('#fileInput').value = '';
    showModal('modalImport');
  }

  function handleFile(file) {
    if (!canEdit()) return;
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = readSheet(new Uint8Array(e.target.result));
        state.importData = { ...parsed, fileName: file.name };
        fillSelect($('#mapIp'), parsed.headers, parsed.guessed.ip);
        fillSelect($('#mapName'), parsed.headers, parsed.guessed.name);
        fillSelect($('#mapCategory'), parsed.headers, parsed.guessed.category);
        fillSelect($('#mapPort'), parsed.headers, parsed.guessed.port);
        fillSelect($('#mapNote'), parsed.headers, parsed.guessed.note);
        const auto = shouldAutoDetect(parsed);
        $('#chkAuto').checked = auto;
        $('#manualMap').hidden = auto;
        $('#autoHint').hidden = !auto;
        $('#dropzone').hidden = true;
        $('#importMapping').hidden = false;
        $('#btnConfirmImport').disabled = false;
        renderPreview();
        const found = auto ? importRows().length : parsed.dataRows.length;
        toast(`Planilha "${file.name}" lida: ${found} ${auto ? 'IP(s) encontrado(s)' : 'linha(s)'}.`, 'ok');
      } catch (err) {
        toast('Erro ao ler planilha: ' + err.message, 'err', 5000);
      }
    };
    reader.onerror = () => toast('Não foi possível ler o arquivo.', 'err');
    reader.readAsArrayBuffer(file);
  }

  function renderPreview() {
    const d = state.importData;
    if (!d) return;
    const rows = importRows();
    $('#previewCount').textContent = rows.length ? `${rows.length} IP(s)` : '';
    $('#btnRestoreRows').hidden = true;
    if (!rows.length) {
      $('#previewTable').innerHTML = `<div class="empty-preview">Nenhum IP encontrado. Ajuste o mapeamento ou marque <b>Detectar IPs automaticamente</b>.</div>`;
      return;
    }
    $('#previewTable').innerHTML = `
      <div class="pv-head">
        <span>Unidade</span><span>Nome</span><span>IP</span><span>Porta</span><span>Observação</span><span></span>
      </div>
      ${rows.map((r, idx) => `
        <div class="pv-row" data-row="${idx}">
          <select class="row-cat" aria-label="Unidade">
            ${getCategories().map(c => `<option value="${esc(c.key)}" ${c.key === r.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
          </select>
          <input class="row-name" value="${esc(r.name)}" placeholder="Nome da unidade" aria-label="Nome">
          <input class="row-ip" value="${esc(r.ip)}" placeholder="10.0.0.1" aria-label="IP">
          <input class="row-port" type="number" min="1" max="65535" value="${esc(r.port ?? '')}" aria-label="Porta">
          <input class="row-note" value="${esc(r.note ?? '')}" placeholder="—" aria-label="Observação">
          <button type="button" class="pv-del" title="Remover esta linha" aria-label="Remover">✕</button>
        </div>`).join('')}`;
  }

  function visiblePreviewRows() {
    return $$('#previewTable .pv-row').filter(el => !el.hidden);
  }
  function refreshPreviewCount() {
    const total = $$('#previewTable .pv-row').length;
    const left = visiblePreviewRows().length;
    $('#previewCount').textContent = total ? `${left} de ${total} IP(s)` : '';
    $('#btnConfirmImport').disabled = left === 0;
    $('#btnRestoreRows').hidden = left === total;
  }

  async function confirmImport() {
    if (!allowEdit('importar planilhas')) return;
    const d = state.importData;
    if (!d) return;

    // Usa o que está na tela (o usuário pode ter ajustado qualquer campo)
    const domRows = $$('#previewTable .pv-row').filter(el => !el.hidden);
    const rows = domRows.length ? domRows.map(el => ({
      category: el.querySelector('.row-cat')?.value || '',
      name: (el.querySelector('.row-name')?.value || '').trim(),
      ip: (el.querySelector('.row-ip')?.value || '').trim(),
      port: Number(el.querySelector('.row-port')?.value),
      note: (el.querySelector('.row-note')?.value || '').trim(),
    })) : importRows();

    if (!rows.length) { toast('Nenhum IP válido encontrado na planilha.', 'err'); return; }

    const fallbackCat = $('#importTarget').value || state.importForcedCat || fallbackCategoryKey();
    const items = rows.map(r => {
      let category = getLabel(r.category) ? r.category : fallbackCat;
      if (!getLabel(category)) category = fallbackCategoryKey();
      const ip = String(r.ip || '').trim();
      if (!ip) return null;
      return {
        name: String(r.name || '').trim() || ip,
        ip,
        port: Number(r.port) || state.settings.port,
        category,
        note: String(r.note || '').trim(),
        phone: '', address: '', label: '',
      };
    }).filter(Boolean);
    if (!items.length) { toast('Nenhum IP válido encontrado na planilha.', 'err'); return; }

    const replace = $('#chkReplace').checked;
    const btn = $('#btnConfirmImport');
    btn.disabled = true;

    try {
      if (state.serverMode) {
        const r = await apiJson('/api/ips/import', {
          method: 'POST',
          body: JSON.stringify({ items, mode: replace ? 'replace-ips' : 'merge' }),
        }, 30000);
        await loadFromServer();
        render(); restartTimer();
        hideModal('modalImport');
        toast(`Importação concluída: ${r.unitsAdded || 0} unidade(s) nova(s), ${r.ipsAdded || 0} IP(s) novo(s)${r.skipped ? ` · ${r.skipped} ignorado(s)` : ''}.`, 'ok', 5000);
      } else {
        if (replace) {
          const cats = new Set(items.map(i => i.category));
          state.units = state.units.filter(u => !cats.has(u.category));
        }
        let added = 0;
        items.forEach(i => {
          let unit = state.units.find(u => u.category === i.category && norm(u.name) === norm(i.name));
          if (!unit) {
            unit = { id: uid(), name: i.name, category: i.category, note: i.note || '', phone: '', address: '', ips: [] };
            state.units.push(unit);
          }
          if (!unit.ips.some(t => t.ip === i.ip)) {
            unit.ips.push({
              id: uid(), ip: i.ip, port: i.port, label: '',
              status: 'unknown', ms: null, loss: null, via: null, lastCheck: null, lastChange: null,
            });
            added++;
          }
        });
        flattenUnits(); save(); render(); restartTimer();
        hideModal('modalImport');
        toast(`${added} IP(s) importado(s).`, 'ok', 4500);
      }
      if (state.settings.monitor) setTimeout(() => { if (!state.checking) checkAll(); }, 500);
    } catch (e) {
      toast('Falha na importação: ' + e.message, 'err', 6000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ----------------------------- Exportação ---------------------------- */
  function statusLabel(i) {
    return { online: 'Online', offline: 'Offline', checking: 'Verificando', unknown: 'Não verificado' }[i.status] || '—';
  }
  function itemsToRows(items, catKey) {
    return items.map(i => ({
      Unidade: i.name,
      IP: i.ip,
      Porta: i.port,
      Protocolo: PROBE_LABEL[i.probe] || 'Automático',
      Rotulo: i.label || '',
      Categoria: getLabel(catKey || i.category) || i.category,
      Status: statusLabel(i),
      Latencia_ms: i.ms ?? '',
      Ultima_Verificacao: i.lastCheck ? fmtDate(i.lastCheck) : '',
      Telefone: i.phone || '',
      Endereco: i.address || '',
      Observacao: i.note || '',
    }));
  }
  function unitsToRows(units) {
    return units.map(u => ({
      Unidade: u.name,
      Qtd_IPs: u.ips.length,
      IPs: u.ips.map(t => `${t.ip}${t.port && t.port !== 80 ? `:${t.port}` : ''}`).join(' · '),
      Categoria: getLabel(u.category) || u.category,
      Telefone: u.phone || '',
      Endereco: u.address || '',
      Observacao: u.note || '',
    }));
  }
  function writeWorkbook(sheets, fileName) {
    const wb = XLSX.utils.book_new();
    sheets.forEach(({ name, rows }) => {
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Unidade: '', IP: '', Porta: '', Categoria: '', Status: '' }]);
      XLSX.utils.book_append_sheet(wb, ws, name.substring(0, 31));
    });
    XLSX.writeFile(wb, fileName);
    toast(`Planilha "${fileName}" exportada.`, 'ok');
  }
  function exportCategory(catKey) {
    if (!canEdit()) return;
    const units = state.units.filter(u => u.category === catKey);
    const items = units.flatMap(u => u.ips);
    if (!units.length) { toast('Não há unidades nesta categoria para exportar.', 'warn'); return; }
    writeWorkbook([
      { name: getLabel(catKey), rows: itemsToRows(items, catKey) },
      { name: 'Unidades', rows: unitsToRows(units) },
    ], `unidades_${catKey}_${dateStamp()}.xlsx`);
  }
  function exportAll() {
    if (!canEdit()) return;
    if (!state.units.length) { toast('Não há unidades para exportar.', 'warn'); return; }
    const sheets = [
      { name: 'Unidades', rows: unitsToRows(state.units) },
      { name: 'Todos os IPs', rows: itemsToRows(state.items) },
    ];
    getCategories().forEach(c => {
      const units = state.units.filter(u => u.category === c.key);
      if (!units.length) return;
      sheets.push({ name: c.label, rows: itemsToRows(units.flatMap(u => u.ips), c.key) });
    });
    writeWorkbook(sheets, `unidades_ips_${dateStamp()}.xlsx`);
  }
  function openExport(cat) {
    if (!allowEdit('exportar listas')) return;
    state.exportCat = cat;
    const units = state.units.filter(u => u.category === cat);
    const ips = units.reduce((n, u) => n + u.ips.length, 0);
    $('#exportUnitName').textContent = `${getLabel(cat)} · ${units.length} unidade(s) · ${ips} IP(s)`;
    const radio = document.querySelector('input[name="exportMode"][value="unit"]');
    if (radio) radio.checked = true;
    showModal('modalExport');
  }
  function doExport() {
    if (!allowEdit('exportar listas')) return;
    const mode = document.querySelector('input[name="exportMode"]:checked')?.value || 'unit';
    hideModal('modalExport');
    if (mode === 'all') exportAll();
    else exportCategory(state.exportCat);
  }
  function downloadTemplate() {
    if (!allowEdit('baixar o modelo de planilha')) return;
    const rows = [
      { Unidade: 'UBS Centro', IP: '10.10.0.11', Porta: 80, Categoria: 'UBS', Observacao: 'Roteador principal' },
      { Unidade: 'EMEF Municipal', IP: '10.10.1.20', Porta: 80, Categoria: 'Escolas', Observacao: 'Portaria' },
      { Unidade: 'CRAS Centro', IP: '10.10.2.10', Porta: 80, Categoria: 'Social', Observacao: 'Recepção' },
      { Unidade: 'Servidor de Banco', IP: '10.10.9.5', Porta: 80, Categoria: 'Sistemas', Observacao: 'TI' },
    ];
    writeWorkbook([{ name: 'Modelo', rows }], 'modelo_ips.xlsx');
  }
  function dateStamp() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}`;
  }

      return {
        mapCategory, extractIp, openImport, handleFile, renderPreview,
        refreshPreviewCount, confirmImport, exportAll, openExport, doExport,
        downloadTemplate, itemsToRows, unitsToRows, dateStamp,
      };
    },
  });
})();

/* ===== app/base-panel.js ===== */
/* ============================================================
   Monitor de Unidades — Base de Caieiras
   ------------------------------------------------------------
   Extraído de app.js. Aplica, completa contatos e mostra a lista
   da base inicial. A categoria é consultada por getter para
   acompanhar as abas criadas no painel administrativo.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorBase = Object.freeze({
    create(deps) {
      const {
        state, STORAGE_KEY, norm, esc, $, toast, showModal, hideModal,
        allowEdit, canEdit, apiJson, loadFromServer, render,
        flattenUnits, save, fallbackCategoryKey, uid, getLabel,
      } = deps;

  /* ----------------------- Base de Caieiras ---------------------------- */
  function baseEntries() {
    const raw = (typeof window !== 'undefined' && Array.isArray(window.CAIEIRAS_BASE))
      ? window.CAIEIRAS_BASE
      : [];
    const out = [];
    const seen = new Set();
    raw.forEach((entry) => {
      if (!entry || !entry.name) return;
      const category = getLabel(entry.category) ? entry.category : fallbackCategoryKey();
      const name = String(entry.name).trim();
      const key = `${category}|${norm(name)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        name,
        category,
        address: String(entry.address || '').trim(),
        phone: String(entry.phone || '').trim(),
        note: String(entry.note || '').trim(),
      });
    });
    return out;
  }

  function baseStatsHtml() {
    const base = baseEntries();
    const contactCount = base.filter(e => e.phone || e.address).length;
    return [
      { n: base.length, label: 'unidades' },
      { n: contactCount, label: 'com contato' },
      { n: base.length - contactCount, label: 'sem contato' },
    ].map(s => `<div class="base-stat"><b>${s.n}</b><span>${esc(s.label)}</span></div>`).join('');
  }

  function renderBaseList() {
    const list = $('#baseList');
    if (!list) return;
    list.innerHTML = baseEntries().map(e => {
      const contact = [e.phone ? `📞 ${e.phone}` : '', e.address ? `📍 ${e.address}` : '']
        .filter(Boolean).join(' · ');
      return `<div class="base-row">
        <b title="${esc(e.name)}">${esc(e.name)}</b>
        <small class="${contact ? 'ok' : 'sem'}">${contact ? esc(contact) : 'Contato ainda não confirmado'}</small>
      </div>`;
    }).join('');
  }

  function openBaseModal() {
    if (!allowEdit('usar a base de Caieiras')) return;
    if (!baseEntries().length) {
      toast('A base de Caieiras não está disponível nesta cópia.', 'warn', 4500);
      return;
    }
    const base = baseEntries();
    $('#baseStats').innerHTML = baseStatsHtml();
    const summary = $('#baseListSummary');
    if (summary) summary.textContent = `Ver as ${base.length} unidades da base`;
    const merge = document.querySelector('input[name="baseMode"][value="merge"]');
    if (merge) merge.checked = true;
    renderBaseList();
    showModal('modalBase');
  }

  function refreshBaseBanner() {
    const el = $('#baseBanner');
    if (!el) return;
    if (!canEdit()) { el.hidden = true; return; }
    let dismissed = false;
    try { dismissed = localStorage.getItem('monitor-base-banner') === '1'; } catch (_) {}
    el.hidden = dismissed || !baseEntries().length || state.units.length > 0;
  }

  async function applyCaieirasBase(mode = 'merge', allowUndo = true) {
    if (!canEdit()) return;
    const base = baseEntries();
    if (!base.length) { toast('A base de Caieiras não está disponível.', 'warn'); return; }

    if (state.serverMode) {
      try {
        const r = await apiJson('/api/ips/import', {
          method: 'POST',
          body: JSON.stringify({ items: base, mode: 'merge' }),
        }, 20000);
        await loadFromServer();
        render();
        hideModal('modalBase');
        toast(`Base de Caieiras: ${r.unitsAdded || 0} unidade(s) nova(s), ${r.unitsUpdated || 0} atualizada(s).`, 'ok', 5500);
      } catch (e) {
        toast('Falha ao aplicar a base: ' + e.message, 'err', 6000);
      }
      return;
    }

    let added = 0, filled = 0;
    base.forEach(entry => {
      const unit = state.units.find(u => u.category === entry.category && norm(u.name) === norm(entry.name));
      if (unit) {
        let changed = false;
        if (!unit.phone && entry.phone) { unit.phone = entry.phone; changed = true; }
        if (!unit.address && entry.address) { unit.address = entry.address; changed = true; }
        if (!unit.note && entry.note) { unit.note = entry.note; changed = true; }
        if (changed) filled++;
        return;
      }
      if (mode === 'contacts') return;
      state.units.push({
        id: uid(), name: entry.name, category: entry.category,
        note: entry.note, phone: entry.phone, address: entry.address, ips: [],
      });
      added++;
    });

    if (!added && !filled) {
      toast(mode === 'contacts'
        ? 'Nenhum contato vazio para completar.'
        : 'A base já está aplicada — nada foi alterado.', 'warn', 4200);
      return;
    }

    flattenUnits(); save(); render();
    hideModal('modalBase');
    const parts = [];
    if (added) parts.push(`${added} unidade${added === 1 ? '' : 's'} adicionada${added === 1 ? '' : 's'}`);
    if (filled) parts.push(`${filled} contato${filled === 1 ? '' : 's'} completado${filled === 1 ? '' : 's'}`);
    toast(`Base de Caieiras: ${parts.join(' · ')}.`, 'ok', 5500);
  }

  function autoSeedBase() {
    if (!canEdit()) return false;
    try {
      if (localStorage.getItem(STORAGE_KEY)) return false;
      if (!baseEntries().length) return false;
      applyCaieirasBase('merge', false);
      return true;
    } catch (_) { return false; }
  }

      return {
        baseEntries, baseStatsHtml, renderBaseList, openBaseModal,
        refreshBaseBanner, applyCaieirasBase, autoSeedBase,
      };
    },
  });
})();

/* ===== app/unit-editor.js ===== */
/* ============================================================
   Monitor de Unidades — Editor de unidade
   ------------------------------------------------------------
   Extraído de app.js. Cuida do modal de cadastro/edição, da lista
   de IPs da unidade e das exclusões. As abas são lidas por getter.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorUnitEditor = Object.freeze({
    create(deps) {
      const {
        state, PROBE_LABEL, extractIp, defaultPortForProbe, allowEdit,
        unitById, targetById, refreshCategorySelects, getCategories, getLabel,
        $, $$, esc, toast, showModal, hideModal, apiJson, loadFromServer,
        flattenUnits, save, uid, render, restartTimer, fallbackCategoryKey, checkAll,
      } = deps;

  /* ------------------------ Unidade: adicionar / editar ---------------- */
  function isValidTarget(value) {
    const s = String(value || '').trim();
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) return s.split('.').every(p => Number(p) <= 255);
    if (/^[\d.]+$/.test(s)) return false;
    return /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i.test(s);
  }

  function unitIpRowHtml(t = {}) {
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

  function renderUnitIpsMain(ips) {
    const list = Array.isArray(ips) ? ips : [];
    $('#unitIpListMain').innerHTML = list.length
      ? list.map(unitIpRowHtml).join('')
      : '<div class="unit-ip-empty">Nenhum IP cadastrado. A unidade pode ficar assim e receber IPs depois.</div>';
  }

  function addUnitIpRowMain() {
    const empty = $('#unitIpListMain .unit-ip-empty');
    if (empty) empty.remove();
    $('#unitIpListMain').insertAdjacentHTML('beforeend', unitIpRowHtml({}));
    const rows = $$('#unitIpListMain .unit-ip-row');
    const last = rows[rows.length - 1];
    if (last) last.querySelector('.uip-ip').focus();
  }

  function collectUnitIpsMain() {
    const rows = $$('#unitIpListMain .unit-ip-row');
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const raw = row.querySelector('.uip-ip').value.trim();
      if (!raw) continue;
      const parsed = extractIp(raw);
      const ip = parsed && parsed.ip ? parsed.ip : raw;
      if (!isValidTarget(ip)) return { error: `IP/host inválido: ${raw}` };
      if (seen.has(ip)) return { error: `O IP ${ip} foi informado mais de uma vez.` };
      seen.add(ip);
      const probe = row.querySelector('.uip-probe')?.value || '';
      const keptPort = Number(row.dataset.port) || 0;
      const port = parsed?.port || keptPort || defaultPortForProbe(probe);
      if (port < 1 || port > 65535) return { error: 'A porta deve estar entre 1 e 65535.' };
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

  function openAdd(id, presetCat) {
    if (!allowEdit(id ? 'editar unidades' : 'cadastrar unidades')) return;
    const unit = id ? unitById(id) : null;
    refreshCategorySelects();
    const cat = unit
      ? unit.category
      : (getLabel(presetCat) ? presetCat : (getLabel(state.lastCategory) ? state.lastCategory : (getCategories()[0] ? getCategories()[0].key : 'ubs')));
    $('#editId').value = unit ? unit.id : '';
    $('#addTitle').textContent = unit ? 'Editar unidade' : 'Cadastrar unidade';
    $('#addSub').textContent = unit
      ? 'Altere os contatos e gerencie os IPs desta unidade.'
      : 'Cadastre nome, endereço e telefone. Os IPs são opcionais e podem ser adicionados depois.';
    $('#fldName').value = unit ? unit.name : '';
    $('#fldCategory').value = cat;
    $('#fldPhone').value = unit ? (unit.phone || '') : '';
    $('#fldAddress').value = unit ? (unit.address || '') : '';
    $('#fldNote').value = unit ? (unit.note || '') : '';
    renderUnitIpsMain(unit ? unit.ips : []);
    $('#btnDeleteFromModal').hidden = !unit;
    $('#btnDeleteFromModal').textContent = 'Excluir unidade';
    $('#btnSaveIp').textContent = unit ? 'Salvar alterações' : 'Cadastrar unidade';
    showModal('modalAdd');
    setTimeout(() => $('#fldName').focus(), 50);
  }

  async function saveIp() {
    if (!allowEdit('salvar unidades')) return;
    const id = $('#editId').value;
    const name = $('#fldName').value.trim();
    if (!name) { toast('Informe o nome da unidade.', 'warn'); $('#fldName').focus(); return; }
    const category = getLabel($('#fldCategory').value) ? $('#fldCategory').value : fallbackCategoryKey();
    const collected = collectUnitIpsMain();
    if (collected.error) { toast(collected.error, 'warn'); return; }
    const ips = collected.ips;
    const body = {
      name,
      category,
      phone: $('#fldPhone').value.trim(),
      address: $('#fldAddress').value.trim(),
      note: $('#fldNote').value.trim(),
      ips,
    };

    const btn = $('#btnSaveIp');
    btn.disabled = true;
    try {
      if (state.serverMode) {
        await apiJson(id ? `/api/ips/${encodeURIComponent(id)}` : '/api/ips', {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(body),
        });
        await loadFromServer();
      } else {
        for (const t of ips) {
          const owner = state.units.find(u => u.id !== id && u.ips.some(x => x.ip === t.ip));
          if (owner) throw new Error(`O IP ${t.ip} já está cadastrado na unidade "${owner.name}".`);
        }
        const unit = id ? unitById(id) : null;
        if (unit) {
          const old = new Map(unit.ips.map(t => [t.id, t]));
          Object.assign(unit, { name, category, phone: body.phone, address: body.address, note: body.note });
          unit.ips = ips.map(t => {
            const prev = t.id ? old.get(t.id) : null;
            return {
              id: prev ? prev.id : uid(),
              ip: t.ip, port: t.port, label: t.label, probe: t.probe || '',
              status: prev ? prev.status : 'unknown',
              ms: prev ? prev.ms : null,
              loss: prev ? prev.loss : null,
              via: prev ? prev.via : null,
              lastCheck: prev ? prev.lastCheck : null,
              lastChange: prev ? prev.lastChange : null,
            };
          });
        } else {
          state.units.push({
            id: uid(), name, category, phone: body.phone, address: body.address, note: body.note,
            ips: ips.map(t => ({
              id: uid(), ip: t.ip, port: t.port, label: t.label, probe: t.probe || '',
              status: 'unknown', ms: null, loss: null, via: null, lastCheck: null, lastChange: null,
            })),
          });
        }
        flattenUnits();
        save();
      }
      state.lastCategory = category;
      render(); restartTimer(); hideModal('modalAdd');
      toast(id ? 'Unidade atualizada.' : `Unidade cadastrada em ${getLabel(category)}.`, 'ok');
      if (ips.length && state.settings.monitor) setTimeout(() => { if (!state.checking) checkAll(); }, 400);
    } catch (e) {
      toast(e.message, 'err', 6000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------------ Excluir ------------------------------ */
  async function deleteUnit(id) {
    if (!allowEdit('excluir unidades')) return;
    const unit = unitById(id);
    if (!unit) return;
    const count = unit.ips.length;
    if (!confirm(`Excluir "${unit.name}"${count ? ` e seus ${count} IP(s)` : ''}?`)) return;
    try {
      if (state.serverMode) {
        await apiJson(`/api/ips/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await loadFromServer();
      } else {
        state.units = state.units.filter(u => u.id !== id);
        flattenUnits(); save();
      }
      render();
      toast('Unidade excluída.', 'ok');
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  }

  async function deleteTarget(unitId, targetId) {
    if (!allowEdit('excluir IPs')) return;
    const unit = unitById(unitId);
    const target = targetById(targetId);
    if (!unit || !target) return;
    if (!confirm(`Excluir o IP ${target.ip} da unidade "${unit.name}"?`)) return;
    try {
      if (state.serverMode) {
        await apiJson(`/api/units/${encodeURIComponent(unitId)}/ips/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
        await loadFromServer();
      } else {
        unit.ips = unit.ips.filter(t => t.id !== targetId);
        flattenUnits(); save();
      }
      render();
      toast('IP excluído.', 'ok');
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  }

      return {
        isValidTarget, unitIpRowHtml, renderUnitIpsMain, addUnitIpRowMain,
        collectUnitIpsMain, openAdd, saveIp, deleteUnit, deleteTarget,
      };
    },
  });
})();
