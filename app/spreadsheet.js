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
