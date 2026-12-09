'use strict';
/* Datas e durações usadas em relatórios, incidentes e resumos.
   Tudo em milissegundos, sempre no fuso local do servidor. */

const nowIso = () => new Date().toISOString();

function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}min`;
}

function startOfDay(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek(ts = Date.now()) {
  const d = new Date(ts);
  const wd = (d.getDay() + 6) % 7; // segunda = 0
  d.setDate(d.getDate() - wd);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dateKeyLocal(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Converte "AAAA-MM-DD" (data local) em milissegundos. `endOfDay` marca o
   fim do dia, para que o "até" inclua o dia inteiro. Retorna null quando
   o valor está vazio ou inválido. */
function parseReportDay(value, endOfDay = false) {
  const text = String(value == null ? '' : value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return endOfDay ? d.getTime() + 86399999 : d.getTime();
}

module.exports = {
  nowIso,
  fmtDur,
  startOfDay,
  startOfWeek,
  dateKeyLocal,
  parseReportDay,
};
