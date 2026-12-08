'use strict';
/* =========================================================================
   LDAP — funções puras de filtro e leitura de LDIF
   -------------------------------------------------------------------------
   Usado pelo servidor quando MONITOR_LDAP_URL e MONITOR_LDAP_BASE estão
   definidos. Fica separado para poder ser testado sem um servidor LDAP.
   ========================================================================= */

/* Escapa um valor para dentro de um filtro LDAP (RFC 4515). */
function escapeFilter(value) {
  return String(value ?? '').replace(/[\0()*\\]/g, ch => {
    const code = ch.charCodeAt(0).toString(16).padStart(2, '0');
    return '\\' + code;
  });
}

/* Lê a saída do `ldapsearch` (LDIF). Suporta valores em base64 (attr::) e
   linhas de continuação (começam com um espaço). */
function parseLdif(text) {
  const entries = [];
  let current = null;
  let last = null;

  const flush = () => {
    if (current) entries.push(current);
    current = null;
    last = null;
  };

  for (const raw of String(text || '').split(/\r?\n/)) {
    if (raw === '') { flush(); continue; }
    if (raw.startsWith('#')) continue;

    if (raw.startsWith(' ')) {
      if (current && last) {
        current.attrs[last.key][last.index] += raw.slice(1);
      }
      continue;
    }

    const colon = raw.indexOf(':');
    if (colon < 0) continue;

    const key = raw.slice(0, colon).trim();
    let rest = raw.slice(colon + 1);
    let base64 = false;
    if (rest.startsWith(':')) { base64 = true; rest = rest.slice(1); }
    if (rest.startsWith(' ')) rest = rest.slice(1);

    if (!current) current = { dn: '', attrs: {} };

    if (key.toLowerCase() === 'dn') {
      current.dn = base64 ? Buffer.from(rest, 'base64').toString('utf8') : rest;
      continue;
    }

    current.attrs[key] = current.attrs[key] || [];
    current.attrs[key].push(base64 ? Buffer.from(rest, 'base64').toString('utf8') : rest);
    last = { key, index: current.attrs[key].length - 1 };
  }

  flush();
  return entries;
}

function first(entry, name) {
  const attrs = entry && entry.attrs ? entry.attrs : {};
  const key = Object.keys(attrs).find(k => k.toLowerCase() === name.toLowerCase());
  return key && attrs[key].length ? String(attrs[key][0]) : '';
}

function isDisabled(userAccountControl) {
  const n = Number(userAccountControl);
  return Number.isFinite(n) && (n & 0x2) !== 0; // ACCOUNTDISABLE
}

/* Converte uma entrada LDAP em um usuário do painel. */
function userFromEntry(entry) {
  const account = first(entry, 'sAMAccountName') || first(entry, 'uid');
  const cn = first(entry, 'cn');
  const displayName = first(entry, 'displayName') || cn || account;
  const mail = first(entry, 'mail');
  const upn = first(entry, 'userPrincipalName');
  return {
    sam: account || upn.split('@')[0] || '',
    displayName,
    mail,
    upn,
    disabled: isDisabled(first(entry, 'userAccountControl')),
  };
}

/* Entradas que realmente têm um login (ignora objetos que não são usuário). */
function usersFromLdif(text) {
  return parseLdif(text)
    .map(userFromEntry)
    .filter(u => !!u.sam);
}

module.exports = { escapeFilter, parseLdif, userFromEntry, usersFromLdif, isDisabled };
