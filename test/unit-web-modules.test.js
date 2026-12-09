'use strict';
/* Testes das funções puras extraídas do painel para app/outages.js e
   app/spreadsheet.js. Elas recebem as dependências por injeção, então
   rodam no Node sem DOM, sem servidor e sem navegador. */

const { test } = require('node:test');
const assert = require('node:assert/strict');

global.window = global.window || {};
require('../app/outages.js');
require('../app/spreadsheet.js');
require('../app/base-panel.js');

const outages = window.MonitorOutages.create({
  state: {},
  API_BASE: '',
  $: () => null,
  esc: value => String(value ?? ''),
  fetchWithTimeout: async () => ({ ok: false }),
  showModal() {},
  toast() {},
  renderHealth() {},
});

const norm = value => String(value ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
const labels = { ubs: 'UBS', escolas: 'Escolas', social: 'Social', sistemas: 'Sistemas', switches: 'Switchs Gerenciáveis' };

const spreadsheet = window.MonitorSpreadsheet.create({
  state: {
    importData: null, importForcedCat: null, exportCat: null,
    settings: { port: 80, monitor: false }, units: [], items: [], serverMode: false,
  },
  norm,
  $: () => null,
  $$: () => [],
  esc: value => String(value ?? ''),
  toast() {},
  showModal() {},
  hideModal() {},
  allowEdit: () => true,
  canEdit: () => true,
  apiJson: async () => ({}),
  loadFromServer: async () => {},
  render() {},
  restartTimer() {},
  uid: () => 'id',
  flattenUnits() {},
  save() {},
  checkAll: async () => {},
  fallbackCategoryKey: () => 'sistemas',
  fmtDate: () => '09/12/2026',
  PROBE_LABEL: { '': 'Automático', tcp: 'TCP', icmp: 'ICMP', smtp: 'SMTP' },
  getCategories: () => Object.entries(labels).map(([key, label]) => ({ key, label })),
  getLabel: key => labels[key],
});

const basePanel = window.MonitorBase.create({
  state: { units: [] },
  STORAGE_KEY: 'monitor-unidades-v1',
  norm,
  esc: value => String(value ?? ''),
  $: () => null,
  toast() {},
  showModal() {},
  hideModal() {},
  allowEdit: () => true,
  canEdit: () => true,
  apiJson: async () => ({}),
  loadFromServer: async () => {},
  render() {},
  flattenUnits() {},
  save() {},
  fallbackCategoryKey: () => 'sistemas',
  uid: () => 'id',
  getLabel: key => labels[key],
});

test('outages: formatação de duração, percentual e período', () => {
  assert.equal(outages.fmtDur(5_000), '5s');
  assert.equal(outages.fmtDur(90_000), '1min');
  assert.equal(outages.fmtDur(3_600_000 + 120_000), '1h 2min');
  assert.equal(outages.fmtDur(25 * 3_600_000), '1d 1h');

  assert.equal(outages.fmtPct(null), '—');
  assert.equal(outages.fmtPct(87.34), '87,3%');
  assert.equal(outages.fmtPct(99.95), '99,95%');

  assert.equal(outages.outagePeriodLabel(null), 'Todo o período (até agora)');
  assert.equal(outages.outagePeriodLabel({ days: 1 }), 'Últimas 24 horas');
  assert.equal(outages.outagePeriodLabel({ days: 7 }), 'Últimos 7 dias');
  assert.equal(outages.outagePeriodLabel({ days: 90 }), 'Últimos 3 meses');
  assert.equal(
    outages.outagePeriodLabel({ custom: true, since: new Date(2026, 11, 1).getTime(), until: new Date(2026, 11, 9).getTime() }),
    '01/12/2026 até 09/12/2026',
  );
});

test('outages: data local e TXT do relatório', () => {
  const day = new Date(2026, 11, 9, 15, 30).getTime();
  assert.equal(outages.localDateKey(new Date(day)), '2026-12-09');

  const generatedMs = new Date(2026, 11, 9, 10, 0).getTime();
  const base = {
    generatedMs, days: 7, custom: false,
    unitName: 'Unidade Teste', categoryLabel: null,
    totals: {
      units: 2, unitsWithFalls: 1, incidents: 1, open: 0, downMs: 65_000,
      checks: 10, onlineChecks: 9, uptimePct: 90,
      quietUnits: 1, quietUptimePct: 100,
    },
    items: [{
      name: 'Unidade Teste', count: 1, open: 0, downMs: 65_000, uptimePct: 90,
      ips: [{ ip: '10.0.0.1', port: 80, label: '', count: 1, open: 0, downMs: 65_000, uptimePct: 90 }],
      events: [{ ip: '10.0.0.1', port: 80, label: '', startedMs: generatedMs - 65_000, endedMs: generatedMs, open: false, durationMs: 65_000 }],
      eventsTruncated: false,
    }],
  };
  const text = outages.buildOutagesTxt(base);
  assert.match(text, /RELATÓRIO DE QUEDAS E DISPONIBILIDADE/);
  assert.match(text, /Unidade: Unidade Teste/);
  assert.match(text, /Quedas registradas: 1/);
  assert.match(text, /Unidades sem quedas no período: 1/);
  assert.match(text, /10\.0\.0\.1:80/);

  const empty = outages.buildOutagesTxt({
    ...base, unitName: null, items: [],
    totals: { ...base.totals, incidents: 0, unitsWithFalls: 0, downMs: 0 },
  });
  assert.match(empty, /NENHUMA QUEDA REGISTRADA NO PERÍODO/);
});

test('spreadsheet: detecta categoria e extrai IP/porta', () => {
  assert.equal(spreadsheet.mapCategory('UBS Centro'), 'ubs');
  assert.equal(spreadsheet.mapCategory('Escola Municipal'), 'escolas');
  assert.equal(spreadsheet.mapCategory('CRAS'), 'social');
  assert.equal(spreadsheet.mapCategory('Servidor de banco'), 'sistemas');
  assert.equal(spreadsheet.mapCategory('Switch do prédio'), 'switches');
  assert.equal(spreadsheet.mapCategory(''), '');

  assert.deepEqual(spreadsheet.extractIp('10.1.2.3:8080'), { ip: '10.1.2.3', port: 8080 });
  assert.deepEqual(spreadsheet.extractIp('servidor.exemplo.local'), { ip: 'servidor.exemplo.local', port: null });
  assert.equal(spreadsheet.extractIp(''), null);
});

test('spreadsheet: converte unidades e IPs em linhas de planilha', () => {
  const items = [{
    name: 'UBS Teste', ip: '10.0.0.1', port: 80, probe: 'tcp', label: 'web',
    category: 'ubs', status: 'online', ms: 12, lastCheck: Date.now(),
    phone: '1234', address: 'Rua A', note: 'obs',
  }];
  const rows = spreadsheet.itemsToRows(items, 'ubs');
  assert.equal(rows[0].Unidade, 'UBS Teste');
  assert.equal(rows[0].Categoria, 'UBS');
  assert.equal(rows[0].Protocolo, 'TCP');
  assert.equal(rows[0].Status, 'Online');
  assert.equal(rows[0].Telefone, '1234');

  const units = spreadsheet.unitsToRows([{
    name: 'UBS Teste', category: 'ubs', phone: '', address: '', note: '',
    ips: [{ ip: '10.0.0.1', port: 80 }, { ip: '10.0.0.2', port: 443 }],
  }]);
  assert.equal(units[0].Qtd_IPs, 2);
  assert.equal(units[0].IPs, '10.0.0.1 · 10.0.0.2:443');

  assert.match(spreadsheet.dateStamp(), /^\d{8}_\d{4}$/);
});

test('base: remove duplicadas, ignora vazias e cai na aba padrão', () => {
  global.window.CAIEIRAS_BASE = [
    { name: 'UBS Centro', category: 'ubs', phone: '1234' },
    { name: 'UBS Centro', category: 'ubs', phone: '9999' },
    { name: 'Unidade Sem Aba', category: 'inexistente' },
    { name: '', category: 'ubs' },
  ];
  const entries = basePanel.baseEntries();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'UBS Centro');
  assert.equal(entries[0].category, 'ubs');
  assert.equal(entries[0].phone, '1234');
  assert.equal(entries[1].category, 'sistemas');
});
