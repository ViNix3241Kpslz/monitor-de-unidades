'use strict';
/* =========================================================================
   Gera segredos de produção no .env (não versionado).
   -------------------------------------------------------------------------
   - MONITOR_ADDIN_TOKEN: token do add-in/serviço.
   - MONITOR_METRICS_TOKEN: token do /api/metrics no Prometheus.
   - Completa as chaves de SMTP/HTTPS com placeholders, se faltarem.

   Uso:
     npm run segredos
     npm run segredos -- --rotacionar   (troca tokens já existentes)
   ========================================================================= */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const ENV = path.join(ROOT, '.env');
const EXAMPLE = path.join(ROOT, '.env.example');
const rotate = process.argv.includes('--rotacionar');

const source = fs.existsSync(ENV) ? ENV : EXAMPLE;
if (!fs.existsSync(source)) {
  console.error('Não encontrei .env nem .env.example.');
  process.exit(1);
}
let text = fs.readFileSync(source, 'utf8');

function valueOf(key) {
  const m = text.match(new RegExp(`^${key}=(.*)$`, 'm'));
  return m ? m[1].trim() : null;
}

function setValue(key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(text)) text = text.replace(re, line);
  else text = `${text.replace(/\s*$/, '')}\n${line}\n`;
}

function token() {
  return crypto.randomBytes(32).toString('base64url');
}

function ensureSecret(key) {
  const current = valueOf(key);
  if (current && !rotate) {
    console.log(`${key}: já configurado (use --rotacionar para trocar).`);
    return false;
  }
  setValue(key, token());
  return true;
}

const addin = ensureSecret('MONITOR_ADDIN_TOKEN');
const metrics = ensureSecret('MONITOR_METRICS_TOKEN');

/* Chaves operacionais que não são segredo, mas precisam existir para os
   perfis de HTTPS/SMTP do Compose. */
const extras = [
  ['MONITOR_SMTP_HOST', ''],
  ['MONITOR_SMTP_PORT', '587'],
  ['MONITOR_SMTP_SECURE', '0'],
  ['MONITOR_SMTP_USER', ''],
  ['MONITOR_SMTP_PASS', ''],
  ['MONITOR_SMTP_FROM', ''],
  ['MONITOR_SMTP_TO', ''],
  ['MONITOR_SMTP_REQUIRE_TLS', '1'],
  ['MONITOR_DOMAIN', 'localhost'],
];
for (const [key, fallback] of extras) {
  if (valueOf(key) === null) setValue(key, fallback);
}

fs.writeFileSync(ENV, text, { mode: 0o600 });
try { fs.chmodSync(ENV, 0o600); } catch (_) { /* Windows pode ignorar */ }

console.log('');
console.log('Segredos gravados em .env (fora do Git). Reinicie o servidor.');
if (addin) console.log('MONITOR_ADDIN_TOKEN: novo valor no .env.');
if (metrics) console.log('MONITOR_METRICS_TOKEN: novo valor no .env.');
console.log('');
console.log('Abra o .env e guarde os valores em um cofre de senhas. Para SMTP, preencha');
console.log('MONITOR_SMTP_HOST/USER/PASS/FROM/TO; para HTTPS, use o perfil');
console.log('docker-compose.https.yml e ajuste MONITOR_DOMAIN.');
