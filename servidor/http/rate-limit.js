'use strict';
/* Limites de tentativas e de requisições por IP, em memória. */

function createFailLimiter(options = {}) {
  const max = options.max || 5;
  const windowMs = options.windowMs || 60 * 1000;
  const map = new Map(); // chave -> { count, until }

  function blocked(key) {
    const a = map.get(key);
    if (!a) return false;
    if (a.until < Date.now()) { map.delete(key); return false; }
    return a.count >= max;
  }

  function fail(key) {
    const a = map.get(key) || { count: 0, until: Date.now() + windowMs };
    a.count++;
    a.until = Date.now() + windowMs;
    map.set(key, a);
  }

  function reset(key) {
    map.delete(key);
  }

  function sweep(now = Date.now()) {
    for (const [k, v] of map) if (!v || v.until < now) map.delete(k);
  }

  return { blocked, fail, reset, sweep, map };
}

/* Conta todas as chamadas (não só falhas). Devolve true quando ainda pode. */
function createBurstLimiter(options = {}) {
  const max = options.max || 60;
  const windowMs = options.windowMs || 60 * 1000;
  const map = new Map(); // chave -> { count, until }

  function allow(key) {
    const now = Date.now();
    const entry = map.get(key);
    if (!entry || entry.until < now) {
      map.set(key, { count: 1, until: now + windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= max;
  }

  function sweep(now = Date.now()) {
    for (const [k, v] of map) if (!v || v.until < now) map.delete(k);
  }

  return { allow, sweep, map };
}

module.exports = { createFailLimiter, createBurstLimiter };
