/* ============================================================
   Monitor de Unidades — Base de Caieiras
   ------------------------------------------------------------
   Extraído de app.js. Aplica, completa contatos e mostra a lista
   da base inicial. A categoria é consultada por getter para
   acompanhar as abas criadas no painel administrativo.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorBase = Object.freeze({
    create(deps) {
      const {
        state, STORAGE_KEY, norm, esc, $, toast, showModal, hideModal,
        allowEdit, canEdit, apiJson, loadFromServer, render,
        flattenUnits, save, fallbackCategoryKey, uid, getLabel,
      } = deps;

  /* ----------------------- Base de Caieiras ---------------------------- */
  function baseEntries() {
    const raw = (typeof window !== 'undefined' && Array.isArray(window.CAIEIRAS_BASE))
      ? window.CAIEIRAS_BASE
      : [];
    const out = [];
    const seen = new Set();
    raw.forEach((entry) => {
      if (!entry || !entry.name) return;
      const category = getLabel(entry.category) ? entry.category : fallbackCategoryKey();
      const name = String(entry.name).trim();
      const key = `${category}|${norm(name)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        name,
        category,
        address: String(entry.address || '').trim(),
        phone: String(entry.phone || '').trim(),
        note: String(entry.note || '').trim(),
      });
    });
    return out;
  }

  function baseStatsHtml() {
    const base = baseEntries();
    const contactCount = base.filter(e => e.phone || e.address).length;
    return [
      { n: base.length, label: 'unidades' },
      { n: contactCount, label: 'com contato' },
      { n: base.length - contactCount, label: 'sem contato' },
    ].map(s => `<div class="base-stat"><b>${s.n}</b><span>${esc(s.label)}</span></div>`).join('');
  }

  function renderBaseList() {
    const list = $('#baseList');
    if (!list) return;
    list.innerHTML = baseEntries().map(e => {
      const contact = [e.phone ? `📞 ${e.phone}` : '', e.address ? `📍 ${e.address}` : '']
        .filter(Boolean).join(' · ');
      return `<div class="base-row">
        <b title="${esc(e.name)}">${esc(e.name)}</b>
        <small class="${contact ? 'ok' : 'sem'}">${contact ? esc(contact) : 'Contato ainda não confirmado'}</small>
      </div>`;
    }).join('');
  }

  function openBaseModal() {
    if (!allowEdit('usar a base de Caieiras')) return;
    if (!baseEntries().length) {
      toast('A base de Caieiras não está disponível nesta cópia.', 'warn', 4500);
      return;
    }
    const base = baseEntries();
    $('#baseStats').innerHTML = baseStatsHtml();
    const summary = $('#baseListSummary');
    if (summary) summary.textContent = `Ver as ${base.length} unidades da base`;
    const merge = document.querySelector('input[name="baseMode"][value="merge"]');
    if (merge) merge.checked = true;
    renderBaseList();
    showModal('modalBase');
  }

  function refreshBaseBanner() {
    const el = $('#baseBanner');
    if (!el) return;
    if (!canEdit()) { el.hidden = true; return; }
    let dismissed = false;
    try { dismissed = localStorage.getItem('monitor-base-banner') === '1'; } catch (_) {}
    el.hidden = dismissed || !baseEntries().length || state.units.length > 0;
  }

  async function applyCaieirasBase(mode = 'merge', allowUndo = true) {
    if (!canEdit()) return;
    const base = baseEntries();
    if (!base.length) { toast('A base de Caieiras não está disponível.', 'warn'); return; }

    if (state.serverMode) {
      try {
        const r = await apiJson('/api/ips/import', {
          method: 'POST',
          body: JSON.stringify({ items: base, mode: 'merge' }),
        }, 20000);
        await loadFromServer();
        render();
        hideModal('modalBase');
        toast(`Base de Caieiras: ${r.unitsAdded || 0} unidade(s) nova(s), ${r.unitsUpdated || 0} atualizada(s).`, 'ok', 5500);
      } catch (e) {
        toast('Falha ao aplicar a base: ' + e.message, 'err', 6000);
      }
      return;
    }

    let added = 0, filled = 0;
    base.forEach(entry => {
      const unit = state.units.find(u => u.category === entry.category && norm(u.name) === norm(entry.name));
      if (unit) {
        let changed = false;
        if (!unit.phone && entry.phone) { unit.phone = entry.phone; changed = true; }
        if (!unit.address && entry.address) { unit.address = entry.address; changed = true; }
        if (!unit.note && entry.note) { unit.note = entry.note; changed = true; }
        if (changed) filled++;
        return;
      }
      if (mode === 'contacts') return;
      state.units.push({
        id: uid(), name: entry.name, category: entry.category,
        note: entry.note, phone: entry.phone, address: entry.address, ips: [],
      });
      added++;
    });

    if (!added && !filled) {
      toast(mode === 'contacts'
        ? 'Nenhum contato vazio para completar.'
        : 'A base já está aplicada — nada foi alterado.', 'warn', 4200);
      return;
    }

    flattenUnits(); save(); render();
    hideModal('modalBase');
    const parts = [];
    if (added) parts.push(`${added} unidade${added === 1 ? '' : 's'} adicionada${added === 1 ? '' : 's'}`);
    if (filled) parts.push(`${filled} contato${filled === 1 ? '' : 's'} completado${filled === 1 ? '' : 's'}`);
    toast(`Base de Caieiras: ${parts.join(' · ')}.`, 'ok', 5500);
  }

  function autoSeedBase() {
    if (!canEdit()) return false;
    try {
      if (localStorage.getItem(STORAGE_KEY)) return false;
      if (!baseEntries().length) return false;
      applyCaieirasBase('merge', false);
      return true;
    } catch (_) { return false; }
  }

      return {
        baseEntries, baseStatsHtml, renderBaseList, openBaseModal,
        refreshBaseBanner, applyCaieirasBase, autoSeedBase,
      };
    },
  });
})();
