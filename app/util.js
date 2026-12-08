/* ============================================================
   Utilitários compartilhados pelas telas do painel.
   Carregado antes de auth/users/app/admin/tv/report.
   ============================================================ */
(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  window.MonitorUtil = Object.freeze({ esc });
})();
