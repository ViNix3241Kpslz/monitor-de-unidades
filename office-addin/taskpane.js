/* ============================================================
   Monitor de Unidades — Add-in do Excel (Office.js)
   ============================================================ */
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
