'use strict';
/* Limites compartilhados. A varredura periódica impede crescimento infinito. */

const { createFailLimiter, createBurstLimiter } = require('./rate-limit');

function createLimits() {
  const adminLogin = createFailLimiter({ max: 8, windowMs: 10 * 60 * 1000 });
  const panelLogin = createFailLimiter({ max: 5, windowMs: 60 * 1000 });
  const domain = createBurstLimiter({ max: 40, windowMs: 60 * 1000 });
  const ping = createBurstLimiter({ max: 80, windowMs: 60 * 1000 });

  function sweep(now = Date.now()) {
    adminLogin.sweep(now);
    panelLogin.sweep(now);
    domain.sweep(now);
    ping.sweep(now);
  }

  return { adminLogin, panelLogin, domain, ping, sweep };
}

module.exports = { createLimits };
