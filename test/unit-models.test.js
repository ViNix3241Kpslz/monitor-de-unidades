'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryApp, createUnit } = require('./unit-helpers');

test('configurações: valor padrão, gravação e sobrescrita', () => {
  const app = createMemoryApp();
  try {
    assert.equal(app.store.settings.get('inexistente', 'padrao'), 'padrao');
    app.store.settings.set('chave', 'um');
    assert.equal(app.store.settings.get('chave'), 'um');
    app.store.settings.set('chave', 'dois');
    assert.equal(app.store.settings.get('chave'), 'dois');
    assert.equal(app.store.settings.get('app_name'), 'Monitor de Unidades');
  } finally { app.close(); }
});

test('abas: sementes, criação com slug único, edição e exclusão', () => {
  const app = createMemoryApp();
  try {
    const { categories } = app.store;
    assert.equal(categories.list().length, 5);
    assert.equal(categories.valid('sistemas'), true);
    assert.equal(categories.fallback(), 'sistemas');
    assert.equal(categories.label('ubs'), 'UBS');

    const a = categories.create({ label: 'Aba Nova', icon: '🧪' });
    assert.equal(a.key, 'aba-nova');
    const b = categories.create({ label: 'Aba Nova' });
    assert.equal(b.key, 'aba-nova-2');

    const edited = categories.update(a.key, { label: 'Aba Editada', sort: 5 });
    assert.equal(edited.label, 'Aba Editada');
    assert.equal(categories.label(a.key), 'Aba Editada');

    categories.remove(b.key);
    assert.equal(categories.valid(b.key), false);
  } finally { app.close(); }
});

test('abas: não remove aba em uso nem a última aba', () => {
  const app = createMemoryApp();
  try {
    const { categories, units } = app.store;
    const cat = categories.create({ label: 'Aba Ocupada' });
    const { unit } = units.validate({ name: 'Unidade da Aba', category: cat.key });
    units.upsert(unit, null, []);

    assert.throws(() => categories.remove(cat.key), err => err.code === 'IN_USE');

    const rest = categories.list().map(c => c.key);
    rest.slice(0, rest.length - 1).forEach(key => categories.remove(key));
    assert.equal(categories.list().length, 1);
    assert.throws(() => categories.remove(rest[rest.length - 1]), /pelo menos uma aba/);
  } finally { app.close(); }
});

test('usuários: admin padrão autentica e o hash antigo vira scrypt', () => {
  const app = createMemoryApp();
  try {
    const { users, settings } = app.store;
    assert.equal(users.findByUsername('admin').role, 'admin');
    assert.match(users.findByUsername('admin').password_hash, /^sha256\$/);

    const auth = users.authenticate('admin', 'C00l3r@');
    assert.equal(auth.ok, true);
    assert.match(users.findByUsername('admin').password_hash, /^scrypt\$/);

    assert.equal(users.authenticate('admin', 'errada').ok, false);
    assert.equal(users.mustChangeAdminPassword(), true);
    assert.equal(users.mustChangePassword('admin'), true);
    assert.equal(users.mustChangePassword('teste'), false);
    settings.set('admin_hash', require('../servidor/lib').hashPassword('outra-senha'));
    assert.equal(users.mustChangeAdminPassword(), true, 'a conta admin do painel ainda usa a senha de fábrica');
    users.update('admin', { password: 'SenhaForte#2026' }, 'admin');
    assert.equal(users.mustChangeAdminPassword(), false);
  } finally { app.close(); }
});

test('usuários: cria, atualiza senha/perfil e protege os padrões', () => {
  const app = createMemoryApp();
  try {
    const { users } = app.store;
    const created = users.create({
      name: 'Fulano de Tal', username: 'fulano.tal', role: 'viewer', password: 'SenhaForte#2026',
    });
    assert.equal(created.username, 'fulano.tal');
    assert.equal(created.role, 'viewer');
    assert.equal(users.authenticate('fulano.tal', 'SenhaForte#2026').ok, true);

    assert.throws(() => users.create({
      name: 'Outro Fulano', username: 'fulano.tal', role: 'viewer', password: 'SenhaForte#2026',
    }), /já existe/);

    const updated = users.update('fulano.tal', { role: 'admin', password: 'OutraForte#2026' }, 'admin');
    assert.equal(updated.role, 'admin');
    assert.equal(users.authenticate('fulano.tal', 'SenhaForte#2026').ok, false);
    assert.equal(users.authenticate('fulano.tal', 'OutraForte#2026').ok, true);

    assert.throws(() => users.remove('admin', 'fulano.tal'), /padrão/);
    assert.throws(() => users.remove('fulano.tal', 'fulano.tal'), /conectado/);
    users.remove('fulano.tal', 'admin');
    assert.equal(users.findByUsername('fulano.tal'), null);
  } finally { app.close(); }
});

test('usuários: domínio normalizado e exportação/importação', () => {
  const app = createMemoryApp();
  try {
    const { users } = app.store;
    assert.equal(users.normalizePanelDomain('CORP\\Maria.Silva'), 'maria.silva');
    assert.equal(users.normalizePanelDomain('maria@corp.local'), 'maria');
    assert.throws(() => users.cleanPanelDomain('nome com espaço'), /Conta do domínio inválida/);

    users.create({ name: 'Maria Silva', username: 'maria.silva', password: 'MariaForte#2026', domain: 'CORP\\maria.silva' });
    const exported = users.exportRows();
    const maria = exported.find(u => u.username === 'maria.silva');
    assert.ok(maria.passwordHash.startsWith('scrypt$'));

    const stats = users.importMany(exported, { overwrite: true, self: 'admin' });
    assert.equal(stats.added, 0);
    assert.equal(stats.updated, exported.length);
  } finally { app.close(); }
});

test('unidades: validação, criação com IPs e conflitos', () => {
  const app = createMemoryApp();
  try {
    const { units } = app.store;
    assert.match(units.validate({ name: '' }).error, /nome da unidade/);

    const created = createUnit(app, 'UBS Teste', [
      { ip: '10.20.30.40', port: 8080, label: 'web', probe: 'tcp' },
      { ip: '10.20.30.41', port: 443, probe: 'tcp' },
    ]);
    assert.equal(created.created, true);
    assert.equal(created.item.ips.length, 2);
    assert.equal(created.item.ips[0].ip, '10.20.30.40');
    assert.equal(created.item.ips[0].port, 8080);

    assert.throws(() => units.upsert(created.unit, null, [
      { ip: '10.20.30.40' }, { ip: '10.20.30.40' },
    ]), /mais de uma vez/);

    assert.throws(() => units.upsert({
      name: 'Outra Unidade', category: 'sistemas', note: '', phone: '', address: '',
    }, null, [{ ip: '10.20.30.40' }]), /já está cadastrado/);

    assert.equal(units.countUnits(), 1);
    assert.equal(units.countTargets(), 2);
    assert.ok(units.listTargets().some(t => t.ip === '10.20.30.40'));
    assert.ok(units.listProbeTargets().some(t => t.ip === '10.20.30.41'));
    assert.equal(units.ownerOf('10.20.30.40').unit_id, created.id);
  } finally { app.close(); }
});

test('unidades: edição preserva IPs e exclusão limpa histórico', () => {
  const app = createMemoryApp();
  try {
    const { units, checks } = { units: app.store.units, checks: app.checks };
    const created = createUnit(app, 'Unidade Editada', [{ ip: '10.30.0.1' }]);
    const ipId = created.item.ips[0].id;

    const updated = units.upsert({
      name: 'Unidade Editada 2', category: 'ubs', note: 'nota', phone: '', address: '',
    }, created.id, undefined);
    assert.equal(updated.created, false);
    assert.equal(units.get(created.id).name, 'Unidade Editada 2');
    assert.equal(units.get(created.id).ips[0].ip, '10.30.0.1');

    checks.record({ id: ipId, ip: '10.30.0.1', port: 80, name: 'Unidade Editada 2' }, true, 5, Date.now(), 0, 'tcp');
    assert.ok(app.db.prepare('SELECT COUNT(*) AS c FROM checks').get().c > 0);

    const removed = units.remove(created.id);
    assert.deepEqual(removed.removedIpIds, [ipId]);
    assert.equal(units.get(created.id), null);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS c FROM checks').get().c, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS c FROM incidents').get().c, 0);
  } finally { app.close(); }
});

test('unidades: adiciona, edita e remove IP individual', () => {
  const app = createMemoryApp();
  try {
    const { units } = app.store;
    const created = createUnit(app, 'Unidade IP');
    const id = units.insertTarget(created.id, { ip: '10.40.0.9', port: 80, label: '', probe: '' });
    assert.ok(id);

    units.updateTarget(id, { ip: '10.40.0.10', port: 443, label: 'https', probe: 'tcp' });
    const item = units.get(created.id);
    assert.equal(item.ips[0].ip, '10.40.0.10');
    assert.equal(item.ips[0].port, 443);

    units.deleteTarget(id);
    assert.equal(units.get(created.id).ips.length, 0);
  } finally { app.close(); }
});

test('unidades: importação merge agrupa IPs e modo replace limpa tudo', () => {
  const app = createMemoryApp();
  try {
    const { units, settings } = app.store;
    settings.set('default_port', '8080');
    const merged = units.importMany({
      mode: 'merge',
      items: [
        { name: 'Escola Import', category: 'escolas', ip: '10.50.0.1' },
        { name: 'Escola Import', category: 'escolas', ip: '10.50.0.2', port: 443 },
      ],
    });
    assert.equal(merged.unitsAdded, 1);
    assert.equal(merged.ipsAdded, 2);
    assert.equal(units.list().find(u => u.name === 'Escola Import').ips[0].port, 8080);

    const replaced = units.importMany({ mode: 'replace', items: [] });
    assert.equal(replaced.clearedAll, true);
    assert.equal(units.countUnits(), 0);
    assert.equal(units.countTargets(), 0);
  } finally { app.close(); }
});

test('unidades: base inicial entra uma única vez', () => {
  const app = createMemoryApp();
  try {
    const { units } = app.store;
    const base = [
      { name: 'UBS Base 1', category: 'ubs' },
      { name: 'Escola Base 2', category: 'escolas' },
      { name: 'Sem Nome' },
    ];
    assert.equal(units.seedBase(base), 3);
    assert.equal(units.countUnits(), 3);
    assert.equal(units.seedBase(base), 0);
  } finally { app.close(); }
});
