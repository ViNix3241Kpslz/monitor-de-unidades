/* ===== app/base-panel.js ===== */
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

/* ===== app/unit-editor.js ===== */
/* ============================================================
   Monitor de Unidades — Editor de unidade
   ------------------------------------------------------------
   Extraído de app.js. Cuida do modal de cadastro/edição, da lista
   de IPs da unidade e das exclusões. As abas são lidas por getter.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorUnitEditor = Object.freeze({
    create(deps) {
      const {
        state, PROBE_LABEL, extractIp, defaultPortForProbe, allowEdit,
        unitById, targetById, refreshCategorySelects, getCategories, getLabel,
        $, $$, esc, toast, showModal, hideModal, apiJson, loadFromServer,
        flattenUnits, save, uid, render, restartTimer, fallbackCategoryKey, checkAll,
      } = deps;

  /* ------------------------ Unidade: adicionar / editar ---------------- */
  function isValidTarget(value) {
    const s = String(value || '').trim();
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) return s.split('.').every(p => Number(p) <= 255);
    if (/^[\d.]+$/.test(s)) return false;
    return /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i.test(s);
  }

  function unitIpRowHtml(t = {}) {
    const probe = PROBE_LABEL[t.probe] ? t.probe : '';
    const opts = Object.entries(PROBE_LABEL).map(([v, label]) =>
      `<option value="${v}"${v === probe ? ' selected' : ''}>${label}</option>`).join('');
    return `
      <div class="unit-ip-row" data-ip-id="${esc(t.id || '')}" data-port="${esc(t.port || '')}">
        <input class="uip-ip" value="${esc(t.ip || '')}" placeholder="10.10.0.15" aria-label="Endereço IP" autocomplete="off" title="Aceita IP ou IP:porta (ex.: 203.0.113.10:9000)">
        <select class="uip-probe" aria-label="Protocolo de verificação" title="Protocolo usado para verificar este IP">${opts}</select>
        <input class="uip-label" value="${esc(t.label || '')}" placeholder="Rótulo (opcional)" aria-label="Rótulo" autocomplete="off">
        <button type="button" class="mini-btn del" data-remove-ip title="Remover IP" aria-label="Remover IP">✕</button>
      </div>`;
  }

  function renderUnitIpsMain(ips) {
    const list = Array.isArray(ips) ? ips : [];
    $('#unitIpListMain').innerHTML = list.length
      ? list.map(unitIpRowHtml).join('')
      : '<div class="unit-ip-empty">Nenhum IP cadastrado. A unidade pode ficar assim e receber IPs depois.</div>';
  }

  function addUnitIpRowMain() {
    const empty = $('#unitIpListMain .unit-ip-empty');
    if (empty) empty.remove();
    $('#unitIpListMain').insertAdjacentHTML('beforeend', unitIpRowHtml({}));
    const rows = $$('#unitIpListMain .unit-ip-row');
    const last = rows[rows.length - 1];
    if (last) last.querySelector('.uip-ip').focus();
  }

  function collectUnitIpsMain() {
    const rows = $$('#unitIpListMain .unit-ip-row');
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const raw = row.querySelector('.uip-ip').value.trim();
      if (!raw) continue;
      const parsed = extractIp(raw);
      const ip = parsed && parsed.ip ? parsed.ip : raw;
      if (!isValidTarget(ip)) return { error: `IP/host inválido: ${raw}` };
      if (seen.has(ip)) return { error: `O IP ${ip} foi informado mais de uma vez.` };
      seen.add(ip);
      const probe = row.querySelector('.uip-probe')?.value || '';
      const keptPort = Number(row.dataset.port) || 0;
      const port = parsed?.port || keptPort || defaultPortForProbe(probe);
      if (port < 1 || port > 65535) return { error: 'A porta deve estar entre 1 e 65535.' };
      out.push({
        id: row.dataset.ipId || undefined,
        ip,
        port,
        label: row.querySelector('.uip-label').value.trim(),
        probe,
      });
    }
    return { ips: out };
  }

  function openAdd(id, presetCat) {
    if (!allowEdit(id ? 'editar unidades' : 'cadastrar unidades')) return;
    const unit = id ? unitById(id) : null;
    refreshCategorySelects();
    const cat = unit
      ? unit.category
      : (getLabel(presetCat) ? presetCat : (getLabel(state.lastCategory) ? state.lastCategory : (getCategories()[0] ? getCategories()[0].key : 'ubs')));
    $('#editId').value = unit ? unit.id : '';
    $('#addTitle').textContent = unit ? 'Editar unidade' : 'Cadastrar unidade';
    $('#addSub').textContent = unit
      ? 'Altere os contatos e gerencie os IPs desta unidade.'
      : 'Cadastre nome, endereço e telefone. Os IPs são opcionais e podem ser adicionados depois.';
    $('#fldName').value = unit ? unit.name : '';
    $('#fldCategory').value = cat;
    $('#fldPhone').value = unit ? (unit.phone || '') : '';
    $('#fldAddress').value = unit ? (unit.address || '') : '';
    $('#fldNote').value = unit ? (unit.note || '') : '';
    renderUnitIpsMain(unit ? unit.ips : []);
    $('#btnDeleteFromModal').hidden = !unit;
    $('#btnDeleteFromModal').textContent = 'Excluir unidade';
    $('#btnSaveIp').textContent = unit ? 'Salvar alterações' : 'Cadastrar unidade';
    showModal('modalAdd');
    setTimeout(() => $('#fldName').focus(), 50);
  }

  async function saveIp() {
    if (!allowEdit('salvar unidades')) return;
    const id = $('#editId').value;
    const name = $('#fldName').value.trim();
    if (!name) { toast('Informe o nome da unidade.', 'warn'); $('#fldName').focus(); return; }
    const category = getLabel($('#fldCategory').value) ? $('#fldCategory').value : fallbackCategoryKey();
    const collected = collectUnitIpsMain();
    if (collected.error) { toast(collected.error, 'warn'); return; }
    const ips = collected.ips;
    const body = {
      name,
      category,
      phone: $('#fldPhone').value.trim(),
      address: $('#fldAddress').value.trim(),
      note: $('#fldNote').value.trim(),
      ips,
    };

    const btn = $('#btnSaveIp');
    btn.disabled = true;
    try {
      if (state.serverMode) {
        await apiJson(id ? `/api/ips/${encodeURIComponent(id)}` : '/api/ips', {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(body),
        });
        await loadFromServer();
      } else {
        for (const t of ips) {
          const owner = state.units.find(u => u.id !== id && u.ips.some(x => x.ip === t.ip));
          if (owner) throw new Error(`O IP ${t.ip} já está cadastrado na unidade "${owner.name}".`);
        }
        const unit = id ? unitById(id) : null;
        if (unit) {
          const old = new Map(unit.ips.map(t => [t.id, t]));
          Object.assign(unit, { name, category, phone: body.phone, address: body.address, note: body.note });
          unit.ips = ips.map(t => {
            const prev = t.id ? old.get(t.id) : null;
            return {
              id: prev ? prev.id : uid(),
              ip: t.ip, port: t.port, label: t.label, probe: t.probe || '',
              status: prev ? prev.status : 'unknown',
              ms: prev ? prev.ms : null,
              loss: prev ? prev.loss : null,
              via: prev ? prev.via : null,
              lastCheck: prev ? prev.lastCheck : null,
              lastChange: prev ? prev.lastChange : null,
            };
          });
        } else {
          state.units.push({
            id: uid(), name, category, phone: body.phone, address: body.address, note: body.note,
            ips: ips.map(t => ({
              id: uid(), ip: t.ip, port: t.port, label: t.label, probe: t.probe || '',
              status: 'unknown', ms: null, loss: null, via: null, lastCheck: null, lastChange: null,
            })),
          });
        }
        flattenUnits();
        save();
      }
      state.lastCategory = category;
      render(); restartTimer(); hideModal('modalAdd');
      toast(id ? 'Unidade atualizada.' : `Unidade cadastrada em ${getLabel(category)}.`, 'ok');
      if (ips.length && state.settings.monitor) setTimeout(() => { if (!state.checking) checkAll(); }, 400);
    } catch (e) {
      toast(e.message, 'err', 6000);
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------------ Excluir ------------------------------ */
  async function deleteUnit(id) {
    if (!allowEdit('excluir unidades')) return;
    const unit = unitById(id);
    if (!unit) return;
    const count = unit.ips.length;
    if (!confirm(`Excluir "${unit.name}"${count ? ` e seus ${count} IP(s)` : ''}?`)) return;
    try {
      if (state.serverMode) {
        await apiJson(`/api/ips/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await loadFromServer();
      } else {
        state.units = state.units.filter(u => u.id !== id);
        flattenUnits(); save();
      }
      render();
      toast('Unidade excluída.', 'ok');
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  }

  async function deleteTarget(unitId, targetId) {
    if (!allowEdit('excluir IPs')) return;
    const unit = unitById(unitId);
    const target = targetById(targetId);
    if (!unit || !target) return;
    if (!confirm(`Excluir o IP ${target.ip} da unidade "${unit.name}"?`)) return;
    try {
      if (state.serverMode) {
        await apiJson(`/api/units/${encodeURIComponent(unitId)}/ips/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
        await loadFromServer();
      } else {
        unit.ips = unit.ips.filter(t => t.id !== targetId);
        flattenUnits(); save();
      }
      render();
      toast('IP excluído.', 'ok');
    } catch (e) {
      toast(e.message, 'err', 6000);
    }
  }

      return {
        isValidTarget, unitIpRowHtml, renderUnitIpsMain, addUnitIpRowMain,
        collectUnitIpsMain, openAdd, saveIp, deleteUnit, deleteTarget,
      };
    },
  });
})();
