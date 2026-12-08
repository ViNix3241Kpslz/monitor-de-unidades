'use strict';
/* =========================================================================
   Saída do `net user` (Windows) — funções puras
   -------------------------------------------------------------------------
   Separadas do servidor para serem testadas sem Windows nem domínio.
   ========================================================================= */

function foldText(v) {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

const NET_LABEL_KEYS = {
  user: ['nome do usuario', 'nome de usuario', 'user name', 'nombre de usuario', "nom d'utilisateur", 'benutzername'],
  full: ['nome completo', 'full name', 'nombre completo', 'nom complet', 'vollstandiger name'],
  active: ['conta ativa', 'account active', 'cuenta activa', 'compte actif', 'konto aktiv'],
  upn: ['nome principal de usuario', 'nome principal do usuario', 'user principal name', 'nombre principal de usuario', "nom d'utilisateur principal"],
  comment: ['comentario do usuario', 'user comment', 'comentario del usuario', 'benutzerkommentar'],
};

/* Lê a ficha de um usuário (`net user fulano`), em português ou inglês. */
function parseNetUser(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([^:]{2,52}?)\s{2,}(.+)$/) || line.match(/^([^:]{2,52}?):\s*(.+)$/);
    if (!m) continue;
    const key = foldText(m[1]);
    const value = m[2].trim();
    for (const [field, labels] of Object.entries(NET_LABEL_KEYS)) {
      if (labels.includes(key)) out[field] = value;
    }
  }
  out.found = !!(out.user || out.full || out.active);
  out.disabled = /^(nao|no|non|nein|nicht)\b/.test(foldText(out.active || ''));
  return out;
}

/* Lê a lista de contas (`net user` / `net user /domain`). */
function parseNetUserList(text) {
  const users = [];
  let inList = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^-{10,}$/.test(line)) { inList = !inList; continue; }
    if (!inList) continue;
    if (/^(o comando|the command|el comando|der befehl|le commande)/i.test(line)) break;
    for (const token of line.split(/\s+/)) {
      if (/^[\p{L}\p{N}._$-]{1,60}$/u.test(token)) users.push(token);
    }
  }
  return [...new Set(users)];
}

module.exports = { foldText, parseNetUser, parseNetUserList, NET_LABEL_KEYS };
