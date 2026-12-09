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
