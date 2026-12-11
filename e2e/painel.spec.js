'use strict';
const { test, expect } = require('@playwright/test');

const NOVA_SENHA = 'Playwright#2026';

/* A tela de login tem animações de entrada; desligá-las deixa o teste
   determinístico e evita esperar o cartão ficar estável. */
async function open(page, path = '/') {
  await page.goto(path);
  await page.addStyleTag({
    content: '*,*::before,*::after{animation-duration:.001s!important;animation-delay:0s!important;transition-duration:.001s!important}',
  });
}

async function submitLogin(page, password) {
  await page.locator('#authUser').fill('admin');
  await page.locator('#authPass').fill(password);
  await page.locator('#authSubmit').click();
}

test('login, troca obrigatória de senha e logout', async ({ page }) => {
  await open(page);

  await expect(page.locator('#authGate')).toBeVisible();
  await expect(page.locator('.auth-ui')).toHaveText('UI 3.12');

  await submitLogin(page, 'senha-incorreta');
  await expect(page.locator('#authError')).toBeVisible();
  await expect(page.locator('#authError')).toContainText('incorretos');

  await submitLogin(page, 'C00l3r@');
  const gate = page.locator('#pwGate');
  const chip = page.locator('#userChip');
  try {
    await expect(gate.or(chip)).toBeVisible({ timeout: 6000 });
  } catch (_) {
    /* Em uma repetição do teste a senha pode já ter sido trocada. */
    const erro = (await page.locator('#authError').textContent().catch(() => '')) || '';
    if (!/incorretos/i.test(erro)) throw new Error(`Login não avançou: ${erro}`);
    await submitLogin(page, NOVA_SENHA);
    await expect(gate.or(chip)).toBeVisible({ timeout: 20 * 1000 });
  }

  if (await gate.isVisible()) {
    await page.locator('#pwCurrent').fill('C00l3r@');
    await page.locator('#pwNext').fill(NOVA_SENHA);
    await page.locator('#pwConfirm').fill(NOVA_SENHA);
    await page.locator('#pwSubmit').click();
    await expect(gate).toHaveCount(0, { timeout: 20 * 1000 });
  }

  await expect(page.locator('#board')).toBeVisible();
  await expect(chip).toBeVisible({ timeout: 20 * 1000 });

  await chip.click();
  await page.locator('#userDrop [data-auth="logout"]').click();
  await expect(page.locator('#authForm')).toBeVisible();
});

test('API de leitura sem sessão responde 401', async ({ request }) => {
  const r = await request.get('/api/units');
  expect(r.status()).toBe(401);
  expect((await r.json()).ok).toBe(false);
});

test('admin.html aceita a conta admin e esconde o login', async ({ page }) => {
  await open(page, '/admin.html');
  await expect(page.locator('#loginView')).toBeVisible();

  for (const senha of [NOVA_SENHA, 'C00l3r@', 'admin123']) {
    await page.locator('#loginPass').fill(senha);
    await page.locator('#btnLogin').click();
    try {
      await expect(page.locator('#loginView')).toBeHidden({ timeout: 3000 });
      break;
    } catch (_) { /* tenta a próxima senha possível */ }
  }
  await expect(page.locator('#loginView')).toBeHidden({ timeout: 20 * 1000 });
});
