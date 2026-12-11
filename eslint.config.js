'use strict';
/* ESLint mínimo (ADR 0001: sem dependências de runtime; ferramentas de
   desenvolvimento ficam em devDependencies). Foco em erros que os testes
   não pegam: variável não definida, chave duplicada, código inalcançável. */

const NODE_GLOBALS = {
  require: 'readonly', module: 'readonly', exports: 'readonly', __dirname: 'readonly',
  __filename: 'readonly', process: 'readonly', console: 'readonly', Buffer: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly',
  clearInterval: 'readonly', fetch: 'readonly', AbortSignal: 'readonly', URL: 'readonly',
  URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
  crypto: 'readonly', structuredClone: 'readonly', globalThis: 'readonly',
  window: 'readonly',
};

const BROWSER_GLOBALS = {
  ...NODE_GLOBALS,
  window: 'readonly', document: 'readonly', location: 'readonly', navigator: 'readonly',
  localStorage: 'readonly', sessionStorage: 'readonly', history: 'readonly',
  screen: 'readonly', performance: 'readonly', getComputedStyle: 'readonly',
  alert: 'readonly', confirm: 'readonly', prompt: 'readonly',
  requestAnimationFrame: 'readonly', MutationObserver: 'readonly',
  CustomEvent: 'readonly', Event: 'readonly', FormData: 'readonly',
  FileReader: 'readonly', Blob: 'readonly', Image: 'readonly', Option: 'readonly',
  XLSX: 'readonly',
  MonitorAppData: 'readonly', MonitorAppView: 'readonly', MonitorAuth: 'readonly',
  MonitorBase: 'readonly', MonitorCheck: 'readonly', MonitorEvents: 'readonly',
  MonitorHealth: 'readonly', MonitorOutages: 'readonly', MonitorServerControl: 'readonly',
  MonitorSpreadsheet: 'readonly', MonitorSpreadsheetExport: 'readonly',
  MonitorSpreadsheetImport: 'readonly', MonitorTooltip: 'readonly', MonitorUI: 'readonly',
  MonitorUnitEditor: 'readonly', MonitorUtil: 'readonly',
};

const RULES = {
  'no-undef': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-unreachable': 'error',
  'no-redeclare': 'error',
  'no-const-assign': 'error',
  'no-obj-calls': 'error',
  'valid-typeof': 'error',
  'use-isnan': 'error',
};

module.exports = [
  {
    ignores: ['public/vendor/**', 'node_modules/**', 'backups/**', 'office-addin/certs/**'],
  },
  {
    files: ['servidor/**/*.js', 'test/**/*.js', 'scripts/**/*.js', 'office-addin/**/*.js', 'e2e/**/*.js', 'playwright.config.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: NODE_GLOBALS,
    },
    rules: RULES,
  },
  {
    files: ['app/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: BROWSER_GLOBALS,
    },
    rules: RULES,
  },
  {
    /* Scripts clássicos compartilham escopo entre arquivos (ordem definida no
       HTML); no-undef não se aplica. As demais regras continuam valendo. */
    files: ['app/**/*.js', 'office-addin/**/*.js'],
    languageOptions: {
      globals: { ...BROWSER_GLOBALS, Office: 'readonly', Excel: 'readonly' },
    },
    rules: { 'no-undef': 'off' },
  },
];
