/* ============================================================
   Utilitários compartilhados pelas telas do painel.
   Carregado antes de auth/users/app/admin/tv/report.
   ============================================================ */
(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  /* fetch com prazo: evita requisições penduradas quando o servidor some. */
  function fetchWithTimeout(url, options = {}, timeout = 1000) {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), timeout);
    return fetch(url, { ...options, signal: ctrl.signal })
      .finally(() => clearTimeout(id));
  }

  /* IP roteável na internet? Reservados, privados e documentação não são. */
  function isPublicIp(ip) {
    const s = String(ip ?? '').trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return false;
    const p = s.split('.').map(Number);
    if (p.some(n => n > 255)) return false;
    const [a, b, c] = p;
    if (a === 0 || a === 10 || a === 127) return false;            // reservados / loopback
    if (a === 100 && b >= 64 && b <= 127) return false;            // CGNAT
    if (a === 169 && b === 254) return false;                      // link-local
    if (a === 172 && b >= 16 && b <= 31) return false;             // faixa privada
    if (a === 192 && b === 168) return false;                      // faixa privada
    if (a === 192 && b === 0 && c === 0) return false;             // IETF
    if (a === 192 && b === 0 && c === 2) return false;             // documentação TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return false;         // benchmark
    if (a === 198 && b === 51 && c === 100) return false;          // documentação TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return false;           // documentação TEST-NET-3
    if (a >= 224) return false;                                    // multicast / reservado
    return true;
  }

  window.MonitorUtil = Object.freeze({ esc, fetchWithTimeout, isPublicIp });
})();
