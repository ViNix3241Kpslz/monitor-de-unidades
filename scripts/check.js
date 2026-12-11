'use strict';
/* Valida a sintaxe de todos os arquivos JavaScript do projeto, aplica o teto
   de 500 linhas (ADR 0009) e procura assets do painel sem referência.
   Roda sem dependências e funciona igual no Windows, Linux e CI. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['servidor', 'public/app', 'office-addin', 'test', 'scripts', 'docs', 'e2e'];
const ROOT_FILES = [
  'public/index.html', 'public/admin.html', 'public/relatorio.html',
  'README.md', 'SEGURANCA.md', 'DEPLOY-DOCKER.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
  'playwright.config.js',
];
const SKIP = new Set(['node_modules', '.git', 'backups', 'vendor', 'certs']);
const TEXT_EXT = new Set(['.js', '.css', '.html', '.md']);
const MAX_LINES = 500;

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (entry.isFile() && TEXT_EXT.has(path.extname(entry.name))) out.push(full);
  }
}

const files = [];
for (const dir of DIRS) {
  const full = path.join(ROOT, dir);
  if (fs.existsSync(full)) collect(full, files);
}
for (const name of ROOT_FILES) {
  const full = path.join(ROOT, name);
  if (fs.existsSync(full)) files.push(full);
}

const contents = new Map();
for (const file of files) contents.set(file, fs.readFileSync(file, 'utf8'));

function countLines(text) {
  if (!text) return 0;
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

let syntaxFailed = 0;

/* 1. Sintaxe de todos os JS. */
const jsFiles = files.filter(f => f.endsWith('.js'));
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    syntaxFailed++;
    console.error(`\n[check] Falha em ${path.relative(ROOT, file)}`);
    const detail = [err.stdout, err.stderr].filter(Boolean).map(b => b.toString()).join('\n');
    if (detail.trim()) console.error(detail.trim());
  }
}

/* 2. Teto de 500 linhas por arquivo de texto do projeto. */
let overLimit = 0;
for (const file of files) {
  const lines = countLines(contents.get(file));
  if (lines > MAX_LINES) {
    overLimit++;
    console.error(`[check] ${path.relative(ROOT, file)} tem ${lines} linhas (máximo ${MAX_LINES}).`);
  }
}

/* 3. Assets do painel precisam aparecer em algum HTML/JS/teste/doc. */
const appDir = path.join(ROOT, 'public', 'app');
const appAssets = fs.existsSync(appDir)
  ? fs.readdirSync(appDir).filter(n => /\.(js|css|svg)$/.test(n))
  : [];
const corpus = files
  .filter(f => path.dirname(f) !== appDir)
  .map(f => contents.get(f))
  .join('\n');
let orphans = 0;
for (const name of appAssets) {
  if (!corpus.includes(name)) {
    orphans++;
    console.error(`[check] public/app/${name} não é referenciado por nenhum HTML, JS, teste ou doc.`);
  }
}

/* 4. Integridade do SheetJS (versão 0.20.3). Atualizar o hash junto com a
   biblioteca; o objetivo é detectar troca silenciosa do vendor. */
const XLSX_SHA256 = 'cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41';
let vendorFailed = 0;
const vendorFile = path.join(ROOT, 'public', 'vendor', 'xlsx.full.min.js');
try {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(vendorFile)).digest('hex');
  if (hash !== XLSX_SHA256) {
    vendorFailed++;
    console.error(`[check] public/vendor/xlsx.full.min.js com hash inesperado (${hash}).`);
  }
} catch (_) {
  vendorFailed++;
  console.error('[check] public/vendor/xlsx.full.min.js não encontrado.');
}

console.log(
  `[check] ${jsFiles.length - syntaxFailed}/${jsFiles.length} JS válido(s); ` +
  `${files.length - overLimit}/${files.length} arquivo(s) de texto até ${MAX_LINES} linhas; ` +
  `${appAssets.length - orphans}/${appAssets.length} asset(s) do painel referenciado(s); ` +
  `SheetJS ${vendorFailed ? 'inválido' : 'OK'}.`
);
process.exit(syntaxFailed || overLimit || orphans || vendorFailed ? 1 : 0);
