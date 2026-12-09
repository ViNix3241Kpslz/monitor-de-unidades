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
