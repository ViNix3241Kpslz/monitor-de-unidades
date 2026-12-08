'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { escapeFilter, parseLdif, userFromEntry, usersFromLdif, isDisabled } = require('../servidor/lib/ldap-parse');

test('escapa caracteres especiais do filtro LDAP', () => {
  assert.equal(escapeFilter('a*b(c)\\d'), 'a\\2ab\\28c\\29\\5cd');
  assert.equal(escapeFilter('nome\0x'), 'nome\\00x');
});

test('lê entradas LDIF simples', () => {
  const ldif = [
    'dn: CN=Maria Souza,OU=Usuarios,DC=prefeitura,DC=local',
    'sAMAccountName: maria.souza',
    'displayName: Maria Souza',
    'mail: maria@prefeitura.local',
    'userPrincipalName: maria.souza@prefeitura.local',
    'userAccountControl: 512',
    '',
    'dn: CN=Joao,OU=Usuarios,DC=prefeitura,DC=local',
    'sAMAccountName: joao',
    'displayName: Joao',
    'userAccountControl: 514',
    '',
  ].join('\n');
  const entries = parseLdif(ldif);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].dn, 'CN=Maria Souza,OU=Usuarios,DC=prefeitura,DC=local');
  const users = usersFromLdif(ldif);
  assert.equal(users.length, 2);
  assert.equal(users[0].sam, 'maria.souza');
  assert.equal(users[0].mail, 'maria@prefeitura.local');
  assert.equal(users[0].disabled, false);
  assert.equal(users[1].disabled, true);
});

test('lê valor base64 e linha de continuação', () => {
  const ldif = [
    'dn: CN=José,DC=x',
    'sAMAccountName: jose',
    'displayName:: Sm9zw6kgU2lsdmE=',
    'description: linha longa',
    '  continuada',
    '',
  ].join('\n');
  const [entry] = parseLdif(ldif);
  assert.equal(entry.attrs.displayName[0], 'José Silva');
  assert.equal(entry.attrs.description[0], 'linha longa continuada');
});

test('bit ACCOUNTDISABLE é interpretado', () => {
  assert.equal(isDisabled(512), false);
  assert.equal(isDisabled(514), true);
  assert.equal(isDisabled(66050), true);
  assert.equal(isDisabled(''), false);
});

test('entrada sem sAMAccountName é ignorada', () => {
  const ldif = [
    'dn: CN=Grupo,DC=x',
    'cn: Grupo',
    'objectClass: group',
    '',
  ].join('\n');
  assert.deepEqual(usersFromLdif(ldif), []);
  assert.equal(userFromEntry(parseLdif(ldif)[0]).sam, '');
});
