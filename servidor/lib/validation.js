'use strict';
/* Validação de entradas compartilhada pelo painel, add-in e importação. */

const PROBE_MODES = ['tcp', 'icmp', 'smtp'];
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})*$/i;

function validTarget(value) {
  const s = String(value ?? '').trim();
  if (IPV4.test(s)) return s.split('.').every(p => Number(p) <= 255);
  if (/^[\d.]+$/.test(s)) return false; // parece IP, mas está fora da faixa
  return HOSTNAME.test(s);
}

function cleanText(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}

/* Normaliza um IP/host de unidade. Devolve { target } ou { error }. */
function validateUnitIp(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'IP inválido' };
  const ip = cleanText(raw.ip, 120);
  if (!validTarget(ip)) return { error: `IP/host inválido: ${ip || '(vazio)'}` };
  const port = Number(raw.port) || 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Porta inválida.' };
  const label = cleanText(raw.label, 60);
  const rawProbe = cleanText(raw.probe, 12).toLowerCase();
  const probe = PROBE_MODES.includes(rawProbe) ? rawProbe : '';
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : '';
  return { target: { id, ip, port, label, probe } };
}

module.exports = {
  PROBE_MODES,
  validTarget,
  cleanText,
  validateUnitIp,
};
