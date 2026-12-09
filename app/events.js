/* ============================================================
   Monitor de Unidades — Eventos do painel
   ------------------------------------------------------------
   Extraído de app.js. Liga os cliques, teclado, arrastar-e-soltar,
   busca, configurações, modais e atalhos aos handlers do painel.
   ============================================================ */
(() => {
  'use strict';

  window.MonitorEvents = Object.freeze({
    create(deps) {
      const {
        state, $, $$, toast, copyToClipboard, hideModal, showModal,
        allowEdit, canEdit, openImport, openExport, exportAll, doExport,
        handleFile, renderPreview, refreshPreviewCount, confirmImport, downloadTemplate,
        checkOne, checkAll, restartTimer, render, save,
        openOutages, loadOutages, toIsoDate, downloadOutagesTxt,
        openAdd, saveIp, addUnitIpRowMain, renderUnitIpsMain, deleteTarget, deleteUnit,
        openBaseModal, refreshBaseBanner, applyCaieirasBase,
        showUnitTip, hideUnitTip, openDigest, openServerModal,
        startServerFromPanel, stopServerFromPanel, restartServerFromPanel,
        setTheme, setDensity,
      } = deps;

      /* ----------------------------- Eventos ------------------------------- */
      function bindEvents() {
        // Board (delegação)
        $('#board').addEventListener('click', async (e) => {
          // Clique no endereço copia IP:porta
          const addrEl = e.target.closest('.ip-addr');
          if (addrEl && !e.target.closest('button')) {
            const text = addrEl.dataset.copy || addrEl.textContent.trim();
            const ok = await copyToClipboard(text);
            toast(ok ? `Endereço copiado: ${text}` : `Não foi possível copiar ${text}.`, ok ? 'ok' : 'warn', 2200);
            return;
          }

          const btn = e.target.closest('button[data-action]');
          if (!btn) return;
          const { action, cat, id } = btn.dataset;
          if (action === 'import') openImport(cat);
          else if (action === 'export') openExport(cat);
          else if (action === 'test') checkOne(id);
          else if (action === 'unit-report') openOutages(id, btn.dataset.name || '');
          else if (action === 'category-report') openOutages(null, '', cat, btn.dataset.label || '');
          else if (action === 'edit') openAdd(id);
          else if (action === 'delete-ip') deleteTarget(btn.dataset.unit, id);
          else if (action === 'delete-unit') deleteUnit(id);
          else if (action === 'add') openAdd(null, cat);
        });

        // Fechar modais
        $$('[data-close]').forEach(b => b.addEventListener('click', () => hideModal(b.dataset.close)));
        $$('.modal-backdrop').forEach(bd => bd.addEventListener('click', (e) => { if (e.target === bd) hideModal(bd.id); }));
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') $$('.modal-backdrop:not([hidden])').forEach(m => hideModal(m.id));
        });

        // Importação
        $('#btnGlobalImport').addEventListener('click', () => openImport());
        $('#btnGlobalExport').addEventListener('click', exportAll);
        $('#btnDoExport').addEventListener('click', doExport);
        $('#btnOutages').addEventListener('click', () => openOutages());
        $('#btnOutageAll').addEventListener('click', () => openOutages());
        $('#selOutagePeriod').addEventListener('change', e => {
          const v = e.target.value;
          if (v === 'custom') {
            $('#outageDates').hidden = false;
            if (!$('#inpOutageFrom').value) $('#inpOutageFrom').value = toIsoDate(new Date(Date.now() - 29 * 86400000));
            if (!$('#inpOutageTo').value) $('#inpOutageTo').value = toIsoDate(new Date());
            return; // espera o "Aplicar"
          }
          $('#outageDates').hidden = true;
          loadOutages(Number(v));
        });
        $('#btnOutageApply').addEventListener('click', () => {
          const from = $('#inpOutageFrom').value;
          const to = $('#inpOutageTo').value;
          if (!from && !to) { toast('Escolha a data inicial e/ou final.', 'warn'); return; }
          if (from && to && from > to) { toast('A data inicial precisa ser anterior à final.', 'warn'); return; }
          loadOutages(0, from, to);
        });
        $('#btnDownloadOutages').addEventListener('click', downloadOutagesTxt);
        const dz = $('#dropzone'), fi = $('#fileInput');
        dz.addEventListener('click', () => fi.click());
        fi.addEventListener('change', () => handleFile(fi.files[0]));
        ['dragenter','dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
        ['dragleave','drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
        dz.addEventListener('drop', e => handleFile(e.dataTransfer.files[0]));
        ['mapIp','mapName','mapCategory','mapPort','mapNote'].forEach(id => $('#' + id).addEventListener('change', renderPreview));
        $('#importTarget').addEventListener('change', renderPreview);
        $('#chkAuto').addEventListener('change', (e) => {
          $('#manualMap').hidden = e.target.checked;
          $('#autoHint').hidden = !e.target.checked;
          renderPreview();
        });
        $('#applyAllCat').addEventListener('change', (e) => {
          const val = e.target.value;
          if (!val) return;
          document.querySelectorAll('.pv-row:not([hidden]) .row-cat').forEach(sel => { sel.value = val; });
          e.target.value = '';
        });
        // Remover uma linha da prévia (antes de importar)
        $('#previewTable').addEventListener('click', (e) => {
          const del = e.target.closest('.pv-del');
          if (!del) return;
          const row = del.closest('.pv-row');
          if (!row || row.hidden) return;
          row.hidden = true;
          refreshPreviewCount();
          const name = row.querySelector('.row-name')?.value || row.querySelector('.row-ip')?.value || 'linha';
          toast(`"${name}" removido da importação.`, 'ok', 6000, {
            label: 'Desfazer',
            onClick: () => { row.hidden = false; refreshPreviewCount(); },
          });
        });
        $('#btnRestoreRows').addEventListener('click', () => {
          $$('#previewTable .pv-row').forEach(r => { r.hidden = false; });
          $('#btnRestoreRows').hidden = true;
          refreshPreviewCount();
        });
        $('#btnConfirmImport').addEventListener('click', confirmImport);
        $('#btnTemplate').addEventListener('click', downloadTemplate);
        $('#btnChangeFile').addEventListener('click', () => $('#fileInput').click());

        // Adicionar / editar / excluir unidade
        $('#btnAdd').addEventListener('click', () => openAdd());
        $('#btnSaveIp').addEventListener('click', saveIp);
        $('#btnAddIpMain').addEventListener('click', addUnitIpRowMain);
        $('#unitIpListMain').addEventListener('click', (e) => {
          const btn = e.target.closest('[data-remove-ip]');
          if (!btn) return;
          const row = btn.closest('.unit-ip-row');
          if (row) row.remove();
          if (!$('#unitIpListMain .unit-ip-row')) renderUnitIpsMain([]);
        });
        $('#btnDeleteFromModal').addEventListener('click', () => {
          const id = $('#editId').value;
          if (!id) return;
          hideModal('modalAdd');
          deleteUnit(id);
        });

        // Verificação
        $('#btnCheckAll').addEventListener('click', checkAll);

        // Controles
        $('#chkMonitor').addEventListener('change', e => {
          state.settings.monitor = e.target.checked;
          $('#monitorState').textContent = e.target.checked ? 'ATIVO' : 'PAUSADO';
          restartTimer(); save();
          toast(e.target.checked ? 'Monitoramento ativado.' : 'Monitoramento pausado.', e.target.checked ? 'ok' : 'warn');
        });
        $('#selInterval').addEventListener('change', e => { state.settings.interval = Number(e.target.value); restartTimer(); save(); });
        $('#selMode').addEventListener('change', e => { state.settings.mode = e.target.value; save(); toast('Método de verificação alterado.', 'ok'); });
        const clearSearch = (focus = true) => {
          const input = $('#txtSearch');
          if (input) { input.value = ''; if (focus) input.focus(); }
          state.search = '';
          render();
        };
        $('#txtSearch').addEventListener('input', e => { state.search = e.target.value; render(); });
        $('#txtSearch').addEventListener('keydown', e => {
          if (e.key === 'Escape' && e.target.value) { e.preventDefault(); clearSearch(); }
        });
        const clearSearchBtn1 = $('#btnClearSearch');
        if (clearSearchBtn1) clearSearchBtn1.addEventListener('click', () => clearSearch());
        const clearSearchBtn2 = $('#btnClearSearch2');
        if (clearSearchBtn2) clearSearchBtn2.addEventListener('click', () => clearSearch());

        // Filtro “só públicos” e base de Caieiras
        const publicFilter = $('#btnPublicFilter');
        if (publicFilter) publicFilter.addEventListener('click', () => {
          state.publicOnly = !state.publicOnly;
          render();
          toast(state.publicOnly ? 'Mostrando somente IPs públicos.' : 'Mostrando todos os IPs.', 'ok', 2400);
        });
        const btnBase = $('#btnBase');
        if (btnBase) btnBase.addEventListener('click', openBaseModal);
        const btnBannerBase = $('#btnBannerBase');
        if (btnBannerBase) btnBannerBase.addEventListener('click', openBaseModal);
        const btnDismissBase = $('#btnDismissBase');
        if (btnDismissBase) btnDismissBase.addEventListener('click', () => {
          try { localStorage.setItem('monitor-base-banner', '1'); } catch (_) {}
          refreshBaseBanner();
        });
        const btnApplyBase = $('#btnApplyBase');
        if (btnApplyBase) btnApplyBase.addEventListener('click', () => {
          const mode = document.querySelector('input[name="baseMode"]:checked')?.value || 'merge';
          applyCaieirasBase(mode);
        });
        const btnSettingsBase = $('#btnSettingsBase');
        if (btnSettingsBase) btnSettingsBase.addEventListener('click', () => {
          hideModal('modalSettings');
          openBaseModal();
        });

        // Tooltip do nome da unidade (mouse e teclado, sem sair do quadro)
        const boardEl = $('#board');
        boardEl.addEventListener('mouseover', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl) showUnitTip(nameEl);
        });
        boardEl.addEventListener('mouseout', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl && !nameEl.contains(e.relatedTarget)) hideUnitTip(130);
        });
        boardEl.addEventListener('focusin', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl) showUnitTip(nameEl);
        });
        boardEl.addEventListener('focusout', (e) => {
          const nameEl = e.target.closest('.unit-name');
          if (nameEl && !nameEl.contains(e.relatedTarget)) hideUnitTip(130);
        });
        window.addEventListener('resize', () => hideUnitTip());
        window.addEventListener('scroll', () => hideUnitTip(), true);
        document.addEventListener('pointerdown', (e) => {
          if (e.target.closest('.unit-name') || e.target.closest('.unit-tip')) return;
          hideUnitTip();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideUnitTip(); });

        // Configurações
        $('#btnSettings').addEventListener('click', () => {
          $('#cfgTimeout').value = state.settings.timeout;
          $('#cfgPort').value = state.settings.port;
          $('#cfgNotify').checked = state.settings.notify;
          $('#cfgSound').checked = state.settings.sound;
          showModal('modalSettings');
        });
        $('#btnSaveSettings').addEventListener('click', async () => {
          if (!allowEdit('alterar as configurações')) return;
          state.settings.timeout = Math.max(200, Number($('#cfgTimeout').value) || 1200);
          state.settings.port = Math.max(1, Number($('#cfgPort').value) || 80);
          state.settings.notify = $('#cfgNotify').checked;
          state.settings.sound = $('#cfgSound').checked;
          if (state.settings.notify && 'Notification' in window && Notification.permission === 'default') {
            await Notification.requestPermission();
          }
          save(); hideModal('modalSettings'); toast('Configurações salvas.', 'ok');
        });
        $('#btnClearAll').addEventListener('click', () => {
          if (!allowEdit('limpar os dados')) return;
          if (state.serverMode) {
            toast('No modo banco, use o painel administrativo para apagar os IPs.', 'warn', 6000);
            return;
          }
          if (!confirm('Tem certeza? Todas as unidades e o histórico local serão removidos.')) return;
          state.units = []; state.items = []; state.lastScan = null; save(); render();
          hideModal('modalSettings'); toast('Dados locais removidos.', 'warn');
        });

        // Tema / densidade / ajuda / agente
        $('#btnTheme').addEventListener('click', () => {
          setTheme(state.settings.theme === 'dark' ? 'light' : 'dark');
          save();
        });
        $('#btnDensity').addEventListener('click', () => {
          const compact = state.settings.density !== 'compact';
          setDensity(compact ? 'compact' : 'comfort');
          save();
          toast(compact ? 'Modo compacto — mais IPs visíveis por coluna.' : 'Modo confortável — observações e horários visíveis.', 'ok', 2200);
        });
        $('#btnHelp').addEventListener('click', () => showModal('modalHelp'));
        $('#btnAgentHelp').addEventListener('click', () => showModal('modalHelp'));
        const downBadge = $('#downBadge');
        if (downBadge) downBadge.addEventListener('click', openDigest);
        // Servidor (liga/desliga)
        $('#btnServer').addEventListener('click', openServerModal);
        $('#btnSrvStart').addEventListener('click', startServerFromPanel);
        $('#btnSrvStop').addEventListener('click', stopServerFromPanel);
        $('#btnSrvRestart').addEventListener('click', restartServerFromPanel);

        // Arrastar planilha para qualquer lugar
        document.addEventListener('dragover', e => { e.preventDefault(); });
        document.addEventListener('drop', e => {
          e.preventDefault();
          if (!canEdit()) return;
          const f = e.dataTransfer?.files?.[0];
          if (f && /\.(xlsx|xls|csv|ods|txt)$/i.test(f.name)) { openImport(); setTimeout(() => handleFile(f), 30); }
        });

        // Atalhos
        document.addEventListener('keydown', e => {
          const key = (e.key || '').toLowerCase();
          if (e.key === 'F5') { e.preventDefault(); checkAll(); return; }
          if ((e.ctrlKey || e.metaKey) && key === 'k') { e.preventDefault(); $('#txtSearch').focus(); return; }
          if (key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const tag = (document.activeElement && document.activeElement.tagName) || '';
            if (!/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) { e.preventDefault(); $('#txtSearch').focus(); return; }
          }
        });
      }

      return { bindEvents };
    },
  });
})();
