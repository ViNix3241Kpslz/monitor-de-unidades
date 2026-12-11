'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { validTarget, cleanText, validateUnitIp } = require('../servidor/lib');
const { parseReportDay, fmtDur, startOfDay, startOfWeek, dateKeyLocal } = require('../servidor/lib');
const { categorySlug } = require('../servidor/models');
const { validWebhookUrl } = require('../servidor/services');
const {
  hashPassword, verifyPassword, hashPanelPassword, checkPanelPassword, passwordProblem,
} = require('../servidor/lib');
const { mapLimit } = require('../servidor/lib');

test('validTarget aceita IPv4/host e recusa faixas inválidas', () => {
  assert.equal(validTarget('10.0.0.1'), true);
  assert.equal(validTarget('servidor.exemplo.local'), true);
  assert.equal(validTarget('999.1.1.1'), false);
  assert.equal(validTarget('10.0.0'), false);
  assert.equal(validTarget(''), false);
});

test('cleanText remove espaços e limita o tamanho', () => {
  assert.equal(cleanText('  abc  '), 'abc');
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText(null), '');
});

test('validateUnitIp normaliza porta, rótulo e protocolo', () => {
  const ok = validateUnitIp({ ip: ' 10.1.2.3 ', port: '8080', label: ' web ', probe: 'SMTP' });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.target, { id: '', ip: '10.1.2.3', port: 8080, label: 'web', probe: 'smtp' });

  assert.match(validateUnitIp({ ip: '999.1.1.1' }).error, /inválido/);
  assert.match(validateUnitIp({ ip: '10.1.2.3', port: 70000 }).error, /Porta/);
});

test('parseReportDay converte data local e fim do dia', () => {
  const start = parseReportDay('2026-12-09');
  const end = parseReportDay('2026-12-09', true);
  assert.equal(new Date(start).getDate(), 9);
  assert.equal(end - start, 86399999);
  assert.equal(parseReportDay('09/12/2026'), null);
  assert.equal(parseReportDay(''), null);
});

test('fmtDur resume segundos, minutos e horas', () => {
  assert.equal(fmtDur(5_000), '5s');
  assert.equal(fmtDur(90_000), '1min');
  assert.equal(fmtDur(3_600_000 + 120_000), '1h 2min');
});

test('startOfDay e startOfWeek apontam para a meia-noite', () => {
  const ts = new Date(2026, 11, 9, 15, 30).getTime(); // quarta-feira
  const day = new Date(startOfDay(ts));
  const week = new Date(startOfWeek(ts));
  assert.deepEqual([day.getHours(), day.getMinutes(), day.getSeconds()], [0, 0, 0]);
  assert.equal(week.getDay(), 1, 'semana começa na segunda');
  assert.equal(dateKeyLocal(ts), '2026-12-09');
});

test('categorySlug gera chaves estáveis sem acentos', () => {
  assert.equal(categorySlug('UBS Centro'), 'ubs-centro');
  assert.equal(categorySlug('Saúde & Bem-estar'), 'saude-bem-estar');
  assert.equal(categorySlug(''), 'aba');
});

test('validWebhookUrl bloqueia rede interna e aceita URL pública', () => {
  assert.equal(validWebhookUrl('http://127.0.0.1/hook'), '');
  assert.equal(validWebhookUrl('http://localhost:9999/x'), '');
  assert.equal(validWebhookUrl('http://169.254.169.254/latest'), '');
  assert.equal(validWebhookUrl('http://10.0.0.2/hook'), '');
  assert.equal(validWebhookUrl('ftp://exemplo.com/hook'), '');
  assert.equal(validWebhookUrl('https://hooks.slack.com/services/abc'), 'https://hooks.slack.com/services/abc');
  assert.equal(validWebhookUrl('http://127.0.0.1/hook', { allowPrivate: true }), 'http://127.0.0.1/hook');
});

test('hashes de senha do admin e do painel verificam corretamente', () => {
  const stored = hashPassword('segredo123');
  assert.equal(verifyPassword('segredo123', stored), true);
  assert.equal(verifyPassword('errado', stored), false);

  const panel = hashPanelPassword('senha123');
  assert.equal(checkPanelPassword('senha123', panel).ok, true);
  assert.equal(checkPanelPassword('senha123', panel).legacy, false);
  assert.equal(checkPanelPassword('outra', panel).ok, false);
});

test('hash sha256 antigo do painel continua válido e é marcado como legado', () => {
  const stored = 'sha256$salt123$' + require('node:crypto')
    .createHash('sha256').update('salt123:senha').digest('hex');
  const result = checkPanelPassword('senha', stored);
  assert.equal(result.ok, true);
  assert.equal(result.legacy, true);
});

test('mapLimit preserva a ordem e respeita o limite de concorrência', async () => {
  let active = 0;
  let peak = 0;
  const input = [1, 2, 3, 4, 5, 6, 7, 8];
  const out = await mapLimit(input, 3, async n => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 5));
    active--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14, 16]);
  assert.ok(peak <= 3, `concorrência máxima ${peak}`);
});

test('política de senha recusa curta, comum e com o nome de usuário (A5)', () => {
  assert.match(passwordProblem('1234'), /10 caracteres/);
  assert.match(passwordProblem('1234567890'), /comum/);
  assert.match(passwordProblem('adminForte#2026', 'admin'), /nome de usuário/);
  assert.equal(passwordProblem('SenhaForte#2026'), '');
});
