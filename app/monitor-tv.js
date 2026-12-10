/* ===== app/tv.js ===== */
/* =========================================================================
   Modo TV — lógica
   ========================================================================= */
(() => {
  'use strict';

  /* Só inicializa no modo TV (o arquivo também é carregado no painel). */
  if (typeof document === 'undefined' || !document.querySelector('#tvBoard')) return;

  let CATS = [
    { key: 'ubs', label: 'UBS', icon: '🏥' },
    { key: 'escolas', label: 'Escolas', icon: '🎓' },
    { key: 'social', label: 'Social', icon: '🤝' },
    { key: 'sistemas', label: 'Sistemas', icon: '🖥️' },
    { key: 'switches', label: 'Switchs Gerenciáveis', icon: '🔀' },
  ];

  const $ = (s) => document.querySelector(s);
  const esc = window.MonitorUtil.esc;
  const pct = (v) => (v == null ? '—' : v.toFixed(1).replace('.', ',') + '%');
  const upClass = (v) => (v == null ? '' : v >= 99 ? 'good' : v >= 90 ? 'warn' : 'bad');

  let data = { items: [], report: null, overall: null, overallMs: null };
  let failCount = 0;

  function spark(buckets) {
    if (!Array.isArray(buckets)) return '';
    return buckets.map(v => {
      if (v == null) return '<i class="empty"></i>';
      const cls = v >= 90 ? '' : v >= 50 ? 'warn' : 'bad';
      return `<i class="${cls}" style="opacity:${(0.35 + (v / 100) * 0.65).toFixed(2)}"></i>`;
    }).join('');
  }

  function card(it) {
    const st = it.lastOnline === true ? 'online' : it.lastOnline === false ? 'offline' : 'unknown';
    const lat = st === 'online' ? (it.lastMs != null ? `${it.lastMs} ms` : 'ok') : st === 'offline' ? 'sem resposta' : 'aguardando';
    const loss = st === 'online' && it.lastLoss > 0 ? ` · ${String(it.lastLoss).replace('.', ',')}% perda` : '';
    return `
      <article class="tv-card ${st}">
        <div class="tv-card-top">
          <span class="tv-dot"></span>
          <h3 title="${esc(it.name)}">${esc(it.name)}</h3>
        </div>
        <div class="tv-ip">${esc(it.ip)}${it.port ? ':' + esc(it.port) : ''}</div>
        <div class="tv-meta">
          <span class="lat">${lat}${loss}</span>
          <span class="up ${upClass(it.uptime)}">${pct(it.uptime)}</span>
        </div>
        <div class="tv-spark">${spark(it.buckets)}</div>
      </article>`;
  }

  function render() {
    const items = data.items || [];
    const total = items.length;
    const online = items.filter(i => i.lastOnline === true).length;
    const offline = items.filter(i => i.lastOnline === false).length;
    const unknown = total - online - offline;

    $('#tvStats').innerHTML = `
      <div class="tv-stat online"><span>Online</span><strong>${online}</strong></div>
      <div class="tv-stat offline"><span>Offline</span><strong>${offline}</strong></div>
      <div class="tv-stat"><span>Disponibilidade 24h</span><strong>${data.overall != null ? pct(data.overall) : '—'}</strong></div>
      <div class="tv-stat"><span>Latência média</span><strong>${data.overallMs != null ? data.overallMs + ' ms' : '—'}</strong></div>
      <div class="tv-stat warn"><span>Quedas hoje</span><strong>${data.report ? data.report.today.count : '—'}</strong></div>
    `;

    const board = $('#tvBoard');
    if (!total) {
      board.innerHTML = `<div class="tv-col"><h2>Sem IPs</h2><p style="color:var(--text-2)">Cadastre unidades no painel principal.</p></div>`;
      return;
    }

    board.innerHTML = CATS.map(cat => {
      const list = items.filter(i => i.category === cat.key);
      if (!list.length) return '';
      list.sort((a, b) => (a.lastOnline === false ? 0 : 1) - (b.lastOnline === false ? 0 : 1) || a.name.localeCompare(b.name, 'pt-BR'));
      return `
        <section class="tv-col">
          <h2>${cat.icon} ${cat.label} <b>${list.length}</b></h2>
          ${list.map(card).join('')}
        </section>`;
    }).join('');

    if (unknown) {
      board.insertAdjacentHTML('beforeend', `<div class="tv-col"><h2>⏳ Aguardando <b>${unknown}</b></h2></div>`);
    }
  }

  async function load() {
    try {
      const [hist, rep, status, cats] = await Promise.all([
        fetch('/api/history?hours=24&buckets=32', { cache: 'no-store' }).then(r => r.json()),
        fetch('/api/report/daily', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
        fetch('/api/status', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
        fetch('/api/categories', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
      ]);
      if (cats && Array.isArray(cats.items) && cats.items.length) {
        CATS = cats.items.map(c => ({ key: c.key, label: c.label, icon: c.icon || '📁' }));
      }
      data.items = hist.items || [];
      data.overall = hist.overall;
      data.overallMs = hist.overallMs;
      data.unitsTotal = hist.unitsTotal;
      data.targetsTotal = hist.targetsTotal;
      data.report = rep;
      if (status && status.app) $('#tvApp').textContent = status.app;

      failCount = 0;
      $('#tvFoot').classList.remove('warn');
      const units = data.unitsTotal != null ? data.unitsTotal : new Set(data.items.map(i => i.unitId)).size;
      $('#tvFoot').textContent = `Última atualização ${new Date().toLocaleTimeString('pt-BR')} · ${units} unidade(s) · ${data.items.length} IP(s)`;
      render();
    } catch (_) {
      failCount++;
      $('#tvFoot').classList.add('warn');
      $('#tvFoot').textContent = `Sem conexão com o servidor (tentativa ${failCount}) — exibindo os últimos dados`;
    }
  }

  function tickClock() {
    const now = new Date();
    $('#tvClock').textContent = now.toLocaleTimeString('pt-BR');
    $('#tvDate').textContent = now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  }

  function toggleFs() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'f') toggleFs();
  });
  $('#tvFs').addEventListener('click', toggleFs);

  tickClock();
  setInterval(tickClock, 1000);
  load();
  setInterval(load, 10000);
})();
