/* ===== app/util.js ===== */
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

/* ===== app/ui.js ===== */
/* ============================================================
   Monitor de Unidades — Interface
   ------------------------------------------------------------
   Extraído de app.js. Reúne avisos, som, notificação do navegador,
   cópia para a área de transferência e abertura/fechamento de modais.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorUI = Object.freeze({
    create(deps) {
      const { state, $, $$, esc } = deps;

      function toast(msg, type = '', ms = 3200, action = null) {
        const stack = $('#toastStack');
        if (!stack) return;
        const el = document.createElement('div');
        el.className = 'toast' + (type ? ' ' + type : '');
        const icons = { ok: '✅', err: '⛔', warn: '⚠️' };
        el.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span class="toast-msg">${esc(msg)}</span>`;
        let done = false;
        const dismiss = () => {
          if (done) return;
          done = true;
          el.classList.add('out');
          setTimeout(() => el.remove(), 260);
        };
        if (action && action.label) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'toast-action';
          b.textContent = action.label;
          b.addEventListener('click', () => { dismiss(); if (typeof action.onClick === 'function') action.onClick(); });
          el.appendChild(b);
        }
        stack.appendChild(el);
        setTimeout(dismiss, ms);
      }

      function beep(kind = 'ok') {
        if (!state.settings.sound) return;
        try {
          const ctx = new (window.AudioContext || window.webkitAudioContext)();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = kind === 'fail' ? 220 : 880;
          gain.gain.setValueAtTime(0.0001, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
          osc.connect(gain).connect(ctx.destination);
          osc.start(); osc.stop(ctx.currentTime + 0.18);
          setTimeout(() => ctx.close(), 400);
        } catch (_) { /* áudio indisponível */ }
      }

      function notify(title, body) {
        if (!state.settings.notify) return;
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        try { new Notification(title, { body, icon: '' }); } catch (_) {}
      }

      async function copyToClipboard(text) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch (_) {
          try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
          } catch (_) { return false; }
        }
      }

      function showModal(id) { $('#' + id).hidden = false; document.body.style.overflow = 'hidden'; }
      function hideModal(id) {
        $('#' + id).hidden = true;
        if (!$$('.modal-backdrop:not([hidden])').length) document.body.style.overflow = '';
      }

      return { toast, beep, notify, copyToClipboard, showModal, hideModal };
    },
  });
})();

/* ===== app/tooltip.js ===== */
/* ============================================================
   Monitor de Unidades — Tooltip da unidade
   ------------------------------------------------------------
   Extraído de app.js. Mostra telefone, endereço e IPs ao passar
   o mouse ou focar o nome da unidade. As abas são lidas por
   getter para acompanhar mudanças feitas no admin.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorTooltip = Object.freeze({
    create(deps) {
      const {
        unitById, targetById, openAdd, canEdit, esc, norm,
        isPublicIp, addrText, getCategories,
      } = deps;

  /* ---------------------- Tooltip flutuante do nome --------------------- */
  let unitTipEl = null;
  let unitTipTimer = null;
  let unitTipId = null;

  function ensureUnitTip() {
    if (unitTipEl) return unitTipEl;
    unitTipEl = document.createElement('div');
    unitTipEl.className = 'unit-tip';
    unitTipEl.hidden = true;
    unitTipEl.setAttribute('role', 'tooltip');
    unitTipEl.addEventListener('mouseenter', () => clearTimeout(unitTipTimer));
    unitTipEl.addEventListener('mouseleave', () => hideUnitTip(140));
    unitTipEl.addEventListener('click', (e) => {
      const edit = e.target.closest('[data-tip-edit]');
      if (!edit) return;
      const id = edit.dataset.tipEdit;
      hideUnitTip();
      openAdd(id);
    });
    document.body.appendChild(unitTipEl);
    return unitTipEl;
  }

  function hideUnitTip(delay = 0) {
    clearTimeout(unitTipTimer);
    const run = () => {
      if (!unitTipEl) return;
      unitTipEl.hidden = true;
      unitTipId = null;
    };
    if (delay) unitTipTimer = setTimeout(run, delay);
    else run();
  }

  function phoneHref(phone) {
    const m = String(phone || '').match(/(?:\+?55\s*)?\(?\d{2}\)?\s*\d{4,5}[-\s]?\d{4}/);
    return m ? m[0].replace(/\D/g, '') : '';
  }

  function showUnitTip(nameEl) {
    const id = nameEl?.dataset?.tipId;
    if (!id) return;
    let unit = unitById(id);
    if (!unit) {
      const t = targetById(id);
      if (t) unit = unitById(t.unitId);
    }
    if (!unit) { hideUnitTip(); return; }
    if (unitTipId === id && unitTipEl && !unitTipEl.hidden) return;

    clearTimeout(unitTipTimer);
    const el = ensureUnitTip();
    const cat = getCategories().find(c => c.key === unit.category);
    const tel = phoneHref(unit.phone);
    const mapsQuery = unit.address || `${unit.name} Caieiras SP`;
    const rows = [];

    if (unit.phone) {
      rows.push(`<div class="unit-tip-row"><span class="ico">📞</span><span>${tel ? `<a href="tel:${esc(tel)}">${esc(unit.phone)}</a>` : esc(unit.phone)}</span></div>`);
    }
    if (unit.address) {
      rows.push(`<div class="unit-tip-row"><span class="ico">📍</span><span class="addr">${esc(unit.address)}</span></div>`);
    }
    const missing = [];
    if (!unit.phone) missing.push('telefone');
    if (!unit.address) missing.push('endereço');
    if (missing.length) {
      rows.push(`<div class="unit-tip-empty">Sem ${missing.join(' e ')} cadastrado${missing.length > 1 ? 's' : ''} — use “Editar unidade”.</div>`);
    }

    const ipRows = unit.ips.length
      ? unit.ips.map(t => {
        const pub = isPublicIp(t.ip);
        return `<div class="unit-tip-row"><span class="ico">🖧</span><span>${esc(addrText(t))} ${pub ? '<span class="ip-pub" title="IP público" aria-label="IP público">🌐</span>' : '<span class="ip-private" title="IP privado">🔒</span>'}${t.label ? `<small class="ip-label">${esc(t.label)}</small>` : ''}</span></div>`;
      }).join('')
      : '<div class="unit-tip-empty">Nenhum IP cadastrado nesta unidade.</div>';

    el.innerHTML = `
      <div class="unit-tip-head">
        <span class="unit-tip-ico">${cat ? cat.icon : '📍'}</span>
        <strong>${esc(unit.name)}</strong>
      </div>
      ${ipRows}
      ${rows.join('')}
      ${unit.note && norm(unit.note) !== norm(unit.name) ? `<div class="unit-tip-note">${esc(unit.note)}</div>` : ''}
      <div class="unit-tip-actions">
        <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery)}" target="_blank" rel="noopener">🗺️ Ver no mapa</a>
        ${canEdit() ? `<button type="button" data-tip-edit="${esc(unit.id)}">✎ Editar unidade</button>` : ''}
      </div>
      <i class="unit-tip-arrow"></i>`;

    el.hidden = false;
    el.classList.remove('above', 'below');
    el.style.visibility = 'hidden';
    el.style.left = '0px';
    el.style.top = '0px';

    const rect = nameEl.getBoundingClientRect();
    const tipRect = el.getBoundingClientRect();
    const margin = 10;
    const above = rect.top > tipRect.height + 18;
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - tipRect.width / 2),
      window.innerWidth - tipRect.width - 8
    );
    const top = Math.min(
      Math.max(8, above ? rect.top - tipRect.height - margin : rect.bottom + margin),
      Math.max(8, window.innerHeight - tipRect.height - 8)
    );
    const arrowX = Math.min(Math.max(14, rect.left + rect.width / 2 - left), Math.max(14, tipRect.width - 14));

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
    el.classList.add(above ? 'above' : 'below');
    el.style.visibility = '';
    unitTipId = id;
  }

      return { showUnitTip, hideUnitTip };
    },
  });
})();
