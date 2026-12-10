/* ===== app/units-export.js ===== */
/* ============================================================
   Monitor de Unidades — Exportação de planilhas
   ------------------------------------------------------------
   Extraído de units.js para manter cada arquivo abaixo de 500 linhas.
   O objeto MonitorSpreadsheet combina importação + exportação para
   que app.js continue usando uma única fábrica.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorSpreadsheetExport = Object.freeze({
    create(deps) {
      const {
        state, $, esc, toast, showModal, hideModal, allowEdit, canEdit,
        fmtDate, PROBE_LABEL, getCategories, getLabel,
      } = deps;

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
        exportAll, openExport, doExport, downloadTemplate,
        itemsToRows, unitsToRows, dateStamp,
      };
    },
  });

  window.MonitorSpreadsheet = Object.freeze({
    create(deps) {
      return {
        ...window.MonitorSpreadsheetImport.create(deps),
        ...window.MonitorSpreadsheetExport.create(deps),
      };
    },
  });
})();
