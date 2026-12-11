'use strict';
/* =========================================================================
   Modelo de usuários do painel.
   -------------------------------------------------------------------------
   Extraído de models.js para manter cada arquivo abaixo de 500 linhas.
   Reexportado por models.js.
   ========================================================================= */

const {
  cleanText, nowIso, verifyPassword, hashPanelPassword, checkPanelPassword,
  passwordProblem,
} = require('./lib');

/* ---- users.js ---- */
const PANEL_USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function panelSlug(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/[._-]{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 32);
}

function cleanPanelDomain(value) {
  let s = String(value ?? '').trim().replace(/\s+/g, '');
  if (!s) return '';
  if (!/^[A-Za-z0-9._-]{1,80}(?:\\[A-Za-z0-9._$-]{1,40}|@[A-Za-z0-9.-]{2,80})?$/.test(s)) {
    throw new Error('Conta do domínio inválida. Use o formato DOMÍNIO\\usuario ou usuario@dominio.');
  }
  return s;
}

function normalizePanelDomain(value) {
  let s = String(value ?? '').trim().toLowerCase();
  if (!s) return '';
  const slash = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (slash >= 0) s = s.slice(slash + 1);
  const at = s.indexOf('@');
  if (at > 0) s = s.slice(0, at);
  return s.replace(/[^a-z0-9._-]/g, '');
}

function createUsersModel(db, options = {}) {
  const settings = options.settings;
  const nowIso = options.nowIso || (() => new Date().toISOString());
  /* Senhas de fábrica conhecidas. Continuam aceitas para o primeiro login,
     mas o painel exige a troca antes de liberar o restante da API. */
  const DEFAULT_ADMIN_PASSWORDS = ['C00l3r@', 'admin123'];
  const weakPasswordCache = { legacyHash: '', legacy: false, panelHash: '', panel: false };

  function findByUsername(username) {
    return db.prepare('SELECT * FROM panel_users WHERE username = ?').get(String(username || '')) || null;
  }

  function findByLogin(login) {
    const key = String(login ?? '').trim().toLowerCase();
    if (!key) return null;
    let row = db.prepare('SELECT * FROM panel_users WHERE username = ?').get(key);
    if (row) return row;
    const dom = normalizePanelDomain(login);
    if (!dom) return null;
    row = db.prepare("SELECT * FROM panel_users WHERE domain <> ''").all()
      .find(r => normalizePanelDomain(r.domain) === dom);
    return row || null;
  }

  function countAdmins(excludeUsername = '') {
    return db.prepare("SELECT COUNT(*) AS c FROM panel_users WHERE role = 'admin' AND disabled = 0 AND username <> ?")
      .get(excludeUsername).c;
  }

  function count() {
    return db.prepare('SELECT COUNT(*) AS c FROM panel_users').get().c;
  }

  function sanitize(row, self = '') {
    if (!row) return null;
    return {
      username: row.username,
      name: row.name,
      role: row.role,
      icon: row.icon || (row.role === 'admin' ? '🛡️' : '👁️'),
      domain: row.domain || '',
      domainName: row.domain_name || '',
      disabled: !!row.disabled,
      builtin: !!row.builtin,
      createdAt: row.created_at || '',
      updatedAt: row.updated_at || '',
      lastLoginAt: row.last_login_at || '',
      isSelf: row.username === self,
    };
  }

  function list(self = '') {
    const order = { admin: 0, viewer: 1 };
    return db.prepare('SELECT * FROM panel_users').all()
      .sort((a, b) => (Number(b.builtin) - Number(a.builtin))
        || ((order[a.role] ?? 9) - (order[b.role] ?? 9))
        || String(a.name).localeCompare(String(b.name), 'pt-BR'))
      .map(row => sanitize(row, self));
  }

  /* Senha padrão ou redefinida pelo script: precisa ser trocada no primeiro
     acesso. A checagem cobre o hash legado do admin.html e o hash da conta
     admin do painel; o resultado do scrypt fica em cache por hash para não
     pesar em cada requisição. */
  function mustChangeAdminPassword() {
    if (!settings) return false;
    if (settings.get('password_is_temp', '0') === '1') return true;
    const legacyHash = settings.get('admin_hash', '');
    if (weakPasswordCache.legacyHash !== legacyHash) {
      weakPasswordCache.legacyHash = legacyHash;
      weakPasswordCache.legacy = DEFAULT_ADMIN_PASSWORDS.some(pw => verifyPassword(pw, legacyHash));
    }
    if (weakPasswordCache.legacy) return true;
    const row = findByUsername('admin');
    const panelHash = row ? row.password_hash : '';
    if (weakPasswordCache.panelHash !== panelHash) {
      weakPasswordCache.panelHash = panelHash;
      weakPasswordCache.panel = DEFAULT_ADMIN_PASSWORDS.some(pw => checkPanelPassword(pw, panelHash).ok);
    }
    return weakPasswordCache.panel;
  }

  /* Hoje só a conta admin nasce com senha de fábrica. A função fica genérica
     para permitir exigir troca de outros usuários no futuro. */
  function mustChangePassword(username) {
    return String(username || '').toLowerCase() === 'admin' && mustChangeAdminPassword();
  }

  function assertDomainFree(domain, exceptUsername = '') {
    if (!domain) return;
    const norm = normalizePanelDomain(domain);
    const clash = db.prepare("SELECT username, domain FROM panel_users WHERE domain <> ''").all()
      .find(r => r.username !== exceptUsername && normalizePanelDomain(r.domain) === norm);
    if (clash) throw new Error('Esta conta do domínio já está vinculada a outro usuário do painel.');
  }

  function create(data = {}) {
    const name = cleanText(data.name, 60).replace(/\s+/g, ' ');
    if (name.length < 2) throw new Error('Informe o nome completo (mínimo 2 letras).');
    const username = panelSlug(data.username || name);
    if (!PANEL_USERNAME_RE.test(username)) {
      throw new Error('Usuário de acesso inválido. Use de 3 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.');
    }
    const role = data.role === 'admin' ? 'admin' : 'viewer';
    const password = String(data.password ?? '');
    const problem = passwordProblem(password, username);
    if (problem) throw new Error(problem);
    if (findByUsername(username)) throw new Error(`O usuário "${username}" já existe.`);
    const domain = cleanPanelDomain(data.domain);
    assertDomainFree(domain);
    const now = nowIso();
    db.prepare(`
      INSERT INTO panel_users
        (username, name, role, icon, domain, domain_name, password_hash,
         disabled, builtin, created_at, updated_at, last_login_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, '')
    `).run(
      username, name, role,
      role === 'admin' ? '🛡️' : '👁️',
      domain, cleanText(data.domainName, 80),
      hashPanelPassword(password), now, now,
    );
    return sanitize(findByUsername(username));
  }

  function update(key, data = {}, actor = '') {
    const target = findByUsername(key);
    if (!target) throw new Error('Usuário não encontrado.');
    const changes = {};
    if (data.name !== undefined) {
      const name = cleanText(data.name, 60).replace(/\s+/g, ' ');
      if (name.length < 2) throw new Error('Informe o nome completo (mínimo 2 letras).');
      changes.name = name;
    }
    if (data.role !== undefined) {
      const role = data.role === 'admin' ? 'admin' : 'viewer';
      if (role !== target.role) {
        if (key === actor) throw new Error('Você não pode alterar o seu próprio perfil.');
        if (target.role === 'admin' && countAdmins(key) === 0) {
          throw new Error('É preciso manter pelo menos um administrador ativo.');
        }
        changes.role = role;
        changes.icon = role === 'admin' ? '🛡️' : '👁️';
      }
    }
    if (data.disabled !== undefined) {
      const disabled = data.disabled ? 1 : 0;
      if (disabled && key === actor) throw new Error('Você não pode bloquear o seu próprio acesso.');
      if (disabled && target.role === 'admin' && countAdmins(key) === 0) {
        throw new Error('É preciso manter pelo menos um administrador ativo.');
      }
      changes.disabled = disabled;
    }
    if (data.domain !== undefined) {
      const domain = cleanPanelDomain(data.domain);
      assertDomainFree(domain, key);
      changes.domain = domain;
    }
    if (data.domainName !== undefined) changes.domain_name = cleanText(data.domainName, 80);
    if (data.password !== undefined) {
      const password = String(data.password ?? '');
      const problem = passwordProblem(password, key);
      if (problem) throw new Error(problem);
      changes.password_hash = hashPanelPassword(password);
    }
    const fields = Object.keys(changes);
    if (fields.length) {
      fields.push('updated_at');
      changes.updated_at = nowIso();
      const sets = fields.map(f => `${f} = ?`).join(', ');
      db.prepare(`UPDATE panel_users SET ${sets} WHERE username = ?`)
        .run(...fields.map(f => changes[f]), key);
    }
    return sanitize(findByUsername(key), actor);
  }

  function remove(key, actor = '') {
    const target = findByUsername(key);
    if (!target) throw new Error('Usuário não encontrado.');
    if (target.builtin) throw new Error('Os usuários padrão não podem ser excluídos. Edite ou bloqueie o acesso.');
    if (key === actor) throw new Error('Você não pode excluir o usuário que está conectado.');
    if (target.role === 'admin' && countAdmins(key) === 0) {
      throw new Error('É preciso manter pelo menos um administrador ativo.');
    }
    db.prepare('DELETE FROM panel_users WHERE username = ?').run(key);
    return { username: key };
  }

  /* Valida a senha e devolve o usuário atualizado. A rota cria a sessão. */
  function authenticate(login, password) {
    const row = findByLogin(login);
    const check = row ? checkPanelPassword(password, row.password_hash) : { ok: false, legacy: false };
    if (!row || row.disabled || !check.ok) return { ok: false, row };
    /* Reforça a senha antiga (sha256) para scrypt sem pedir nada ao usuário. */
    if (check.legacy) {
      db.prepare('UPDATE panel_users SET password_hash = ?, updated_at = ? WHERE username = ?')
        .run(hashPanelPassword(password), nowIso(), row.username);
    }
    db.prepare('UPDATE panel_users SET last_login_at = ? WHERE username = ?').run(nowIso(), row.username);
    return { ok: true, row: findByUsername(row.username) };
  }

  function exportRows() {
    return db.prepare('SELECT * FROM panel_users WHERE builtin = 0').all().map(row => {
      const parts = String(row.password_hash || '').split('$');
      return {
        username: row.username, name: row.name, role: row.role,
        domain: row.domain || '', domainName: row.domain_name || '',
        salt: parts[1] || '', hash: parts[2] || '',
        passwordHash: row.password_hash,
        disabled: !!row.disabled,
        createdAt: row.created_at || '', updatedAt: row.updated_at || '',
      };
    });
  }

  function importMany(incoming, opts = {}) {
    const overwrite = !!opts.overwrite;
    const self = opts.self || '';
    const existing = db.prepare('SELECT username, domain, role, builtin FROM panel_users').all();
    const byName = new Map(existing.map(r => [r.username, r]));
    let added = 0, updated = 0, skipped = 0;
    for (const raw of incoming.slice(0, 500)) {
      try {
        const username = panelSlug(raw && raw.username);
        const name = cleanText((raw && raw.name) || username, 60);
        let passwordHash = String((raw && raw.passwordHash) || '');
        if (!passwordHash) {
          const salt = String((raw && raw.salt) || '');
          const hash = String((raw && raw.hash) || '');
          if (/^[0-9a-f]{16,64}$/i.test(salt) && /^[0-9a-f]{64}$/i.test(hash)) {
            passwordHash = `sha256$${salt}$${hash}`;
          }
        }
        if (!PANEL_USERNAME_RE.test(username) || name.length < 2 || !/^(?:scrypt|sha256)\$[0-9a-f]{8,64}\$[0-9a-f]{64,128}$/i.test(passwordHash)) {
          skipped++; continue;
        }
        const current = byName.get(username);
        if (current && !overwrite) { skipped++; continue; }
        if (username === self) { skipped++; continue; }
        const role = raw.role === 'admin' ? 'admin' : 'viewer';
        if (role !== 'admin' && current && current.role === 'admin' && countAdmins(username) === 0) {
          skipped++; continue;
        }
        let domain = '';
        try { domain = cleanPanelDomain(raw.domain); } catch (_) { domain = ''; }
        if (domain) {
          const norm = normalizePanelDomain(domain);
          const clash = existing.some(r => r.username !== username && r.domain && normalizePanelDomain(r.domain) === norm);
          if (clash) { skipped++; continue; }
        }
        const now = nowIso();
        const base = current || { created_at: now };
        db.prepare(`
          INSERT INTO panel_users
            (username, name, role, icon, domain, domain_name, password_hash,
             disabled, builtin, created_at, updated_at, last_login_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
          ON CONFLICT(username) DO UPDATE SET
            name = excluded.name, role = excluded.role, icon = excluded.icon,
            domain = excluded.domain, domain_name = excluded.domain_name,
            password_hash = excluded.password_hash, disabled = excluded.disabled,
            updated_at = excluded.updated_at
        `).run(
          username, name, role,
          role === 'admin' ? '🛡️' : '👁️',
          domain, cleanText(raw.domainName, 80),
          passwordHash, raw.disabled ? 1 : 0,
          current ? (current.builtin ? 1 : 0) : 0,
          base.created_at || now, now,
        );
        if (current) {
          updated++;
          current.role = role; current.domain = domain;
        } else {
          added++;
          const rec = { username, role, domain, builtin: 0 };
          existing.push(rec);
          byName.set(username, rec);
        }
      } catch (_) { skipped++; }
    }
    return { added, updated, skipped };
  }

  return {
    PANEL_USERNAME_RE,
    panelSlug,
    cleanPanelDomain,
    normalizePanelDomain,
    findByUsername,
    findByLogin,
    countAdmins,
    count,
    sanitize,
    list,
    create,
    update,
    remove,
    authenticate,
    exportRows,
    importMany,
    mustChangeAdminPassword,
    mustChangePassword,
  };
}


module.exports = {
  PANEL_USERNAME_RE, panelSlug, cleanPanelDomain, normalizePanelDomain,
  createUsersModel,
};
