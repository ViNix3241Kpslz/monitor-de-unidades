'use strict';
/* Hashes de senha.
   - Admin antigo: `salt:hash` (scrypt) — mantido para bancos existentes.
   - Usuários do painel: `scrypt$salt$hash`; hashes `sha256$salt$hash`
     herdados do login no navegador continuam aceitos e são regravados. */

const crypto = require('crypto');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(password), salt, 64);
  const known = Buffer.from(hash, 'hex');
  return known.length === test.length && crypto.timingSafeEqual(known, test);
}

function hashPanelPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function checkPanelPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3) return { ok: false, legacy: false };
  const [algo, salt, hash] = parts;
  try {
    if (algo === 'sha256') {
      const test = crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
      const known = Buffer.from(hash, 'hex');
      const got = Buffer.from(test, 'hex');
      return { ok: known.length === got.length && crypto.timingSafeEqual(known, got), legacy: true };
    }
    if (algo === 'scrypt') {
      const known = Buffer.from(hash, 'hex');
      const test = crypto.scryptSync(String(password), salt, known.length || 64);
      return { ok: known.length === test.length && crypto.timingSafeEqual(known, test), legacy: false };
    }
  } catch (_) { /* hash inválido */ }
  return { ok: false, legacy: false };
}

module.exports = {
  hashPassword,
  verifyPassword,
  hashPanelPassword,
  checkPanelPassword,
};
