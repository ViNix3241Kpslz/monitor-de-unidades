'use strict';
/* =========================================================================
   Copia os backups do monitor para outra máquina/compartilhamento e confere
   o SHA-256 de cada arquivo. Roda no Windows, Linux ou macOS.
   -------------------------------------------------------------------------
   Uso:
     npm run backup:externo -- --destino "\\\\nas\\backups\\monitor"
     npm run backup:externo -- --destino /mnt/nas/monitor --dias 30
   ========================================================================= */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback = '') {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const origem = path.resolve(arg('--origem', path.join(ROOT, 'servidor', 'backups')));
const destinoRaw = arg('--destino', process.env.MONITOR_BACKUP_EXTERNO || '');
const dias = Math.max(1, Number(arg('--dias', '30')) || 30);
const logPath = path.resolve(arg('--log', path.join(ROOT, 'backup-externo.log')));

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try { fs.appendFileSync(logPath, line + '\n'); } catch (_) { /* log opcional */ }
}

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function main() {
  if (!destinoRaw) {
    console.error('Informe --destino (pasta local, UNC ou ponto de montagem).');
    process.exit(2);
  }
  const destino = path.resolve(destinoRaw);
  if (!fs.existsSync(origem)) {
    throw new Error(`Pasta de origem não existe: ${origem}. Configure MONITOR_BACKUP_DIR e aguarde o backup diário.`);
  }
  fs.mkdirSync(destino, { recursive: true });

  const files = fs.readdirSync(origem)
    .filter(name => name.toLowerCase().endsWith('.db'))
    .map(name => path.join(origem, name))
    .filter(file => fs.statSync(file).isFile())
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);

  if (!files.length) {
    throw new Error(`Nenhum backup .db encontrado em ${origem}.`);
  }

  let copied = 0;
  for (const file of files) {
    const name = path.basename(file);
    const target = path.join(destino, name);
    const tmp = `${target}.tmp`;
    const stat = fs.statSync(file);
    const hash = sha256(file);
    fs.copyFileSync(file, tmp);
    fs.renameSync(tmp, target);
    if (sha256(target) !== hash) throw new Error(`Falha de verificação em ${name}.`);
    fs.writeFileSync(`${target}.sha256`, `${hash} *${name}\n`, 'utf8');
    /* Mantém a data do backup original; a retenção usa o mtime do destino. */
    fs.utimesSync(target, stat.atime, stat.mtime);
    fs.utimesSync(`${target}.sha256`, stat.atime, stat.mtime);
    copied++;
    log(`copiado ${name} (${stat.size} bytes, sha256 ${hash.slice(0, 12)}…)`);
  }

  const cutoff = Date.now() - dias * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of fs.readdirSync(destino)) {
    const file = path.join(destino, name);
    if (!fs.statSync(file).isFile()) continue;
    if (!/\.(db|sha256)$/i.test(name)) continue;
    if (fs.statSync(file).mtimeMs >= cutoff) continue;
    fs.unlinkSync(file);
    removed++;
  }

  log(`concluído: ${copied} arquivo(s) copiado(s), ${removed} antigo(s) removido(s), retenção ${dias} dia(s).`);
}

try {
  main();
} catch (err) {
  log(`ERRO: ${err.message}`);
  process.exit(1);
}
