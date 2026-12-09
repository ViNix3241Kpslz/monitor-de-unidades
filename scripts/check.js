'use strict';
/* Valida a sintaxe de todos os arquivos JavaScript do projeto.
   Roda sem dependências e funciona igual no Windows, Linux e CI. */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['servidor', 'app', 'office-addin', 'test', 'scripts'];
const SKIP = new Set(['node_modules', '.git', 'backups', 'vendor']);

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
}

const files = [];
for (const dir of DIRS) {
  const full = path.join(ROOT, dir);
  if (fs.existsSync(full)) collect(full, files);
}

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed++;
    console.error(`\n[check] Falha em ${path.relative(ROOT, file)}`);
    const detail = [err.stdout, err.stderr].filter(Boolean).map(b => b.toString()).join('\n');
    if (detail.trim()) console.error(detail.trim());
  }
}

console.log(`[check] ${files.length - failed}/${files.length} arquivo(s) validado(s).`);
process.exit(failed ? 1 : 0);
