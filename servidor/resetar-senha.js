/* Redefine a senha do administrador para uma senha temporária aleatória.
   - Não apaga unidades, IPs nem histórico.
   - Respeita MONITOR_DB (útil no Docker/volume).
   - No próximo login, o painel admin abre Configurações e exige a troca. */
'use strict';
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const dbPath = process.env.MONITOR_DB
  ? path.resolve(process.env.MONITOR_DB)
  : path.join(__dirname, 'banco.db');

if (!fs.existsSync(dbPath)) {
  console.log(`Banco de dados não encontrado em: ${dbPath}`);
  console.log('Inicie o servidor uma vez e tente de novo (ou defina MONITOR_DB).');
  process.exit(1);
}

/* Senha temporária legível, sem caracteres ambíguos. */
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const bytes = crypto.randomBytes(14);
let tempPassword = '';
for (const b of bytes) tempPassword += alphabet[b % alphabet.length];

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 4000;');
const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync(tempPassword, salt, 64).toString('hex');
db.prepare("INSERT INTO settings (key, value) VALUES ('admin_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
  .run(`${salt}:${hash}`);
db.prepare("INSERT INTO settings (key, value) VALUES ('password_is_temp', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
  .run();
db.prepare("INSERT INTO audit (ts, actor, action, detail) VALUES (?, 'sistema', 'senha_resetada', 'Reset pelo script resetar-senha')")
  .run(new Date().toISOString());
db.close();

console.log('');
console.log('  Senha temporária do administrador: ' + tempPassword);
console.log('');
console.log('  Abra o painel admin, entre com essa senha e defina uma nova em Configurações > Segurança.');
console.log('  A senha temporária deixa de valer assim que você trocá-la.');
