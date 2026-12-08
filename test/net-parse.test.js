'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { foldText, parseNetUser, parseNetUserList } = require('../servidor/lib/net-parse');

test('lê a ficha do usuário em português', () => {
  const text = [
    'Nome do usuário                 maria.souza',
    'Nome completo                   Maria Souza',
    'Comentário do usuário',
    'Nome principal do usuário        maria.souza@prefeitura.local',
    'Conta ativa                     Sim',
    'A conta expira                  Nunca',
    'O comando foi concluído com êxito.',
  ].join('\r\n');
  const u = parseNetUser(text);
  assert.equal(u.found, true);
  assert.equal(u.user, 'maria.souza');
  assert.equal(u.full, 'Maria Souza');
  assert.equal(u.upn, 'maria.souza@prefeitura.local');
  assert.equal(u.disabled, false);
});

test('lê a ficha do usuário em inglês e detecta conta desativada', () => {
  const text = [
    'User name                    joao',
    'Full Name                    Joao Silva',
    'Account active               No',
    'User principal name          joao@prefeitura.local',
  ].join('\n');
  const u = parseNetUser(text);
  assert.equal(u.found, true);
  assert.equal(u.user, 'joao');
  assert.equal(u.full, 'Joao Silva');
  assert.equal(u.disabled, true);
});

test('ficha inexistente não é marcada como encontrada', () => {
  const u = parseNetUser('O nome de usuário não foi encontrado.');
  assert.equal(u.found, false);
  assert.equal(u.disabled, false);
});

test('extrai a lista de contas entre as linhas de traço', () => {
  const text = [
    'As entradas do usuário para \\\\SERVER',
    '',
    '-------------------------------------------------------------------------------',
    'admin                    maria.souza              joao',
    'teste                    suporte$',
    '-------------------------------------------------------------------------------',
    'O comando foi concluído com êxito.',
  ].join('\r\n');
  assert.deepEqual(parseNetUserList(text), ['admin', 'maria.souza', 'joao', 'teste', 'suporte$']);
});

test('a lista ignora conteúdo fora do bloco', () => {
  const text = [
    'Cabeçalho qualquer',
    '-------------------------------------------------------------------------------',
    'maria',
    '-------------------------------------------------------------------------------',
    'rodapé',
  ].join('\n');
  assert.deepEqual(parseNetUserList(text), ['maria']);
});

test('foldText remove acentos e normaliza espaços', () => {
  assert.equal(foldText('  Nome do Usuário  '), 'nome do usuario');
  assert.equal(foldText('AÇÃO'), 'acao');
  assert.equal(foldText(null), '');
});
