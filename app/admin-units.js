/* =========================================================================
   Painel administrativo — unidades, IPs e importação de planilhas.
   ========================================================================= */
'use strict';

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
