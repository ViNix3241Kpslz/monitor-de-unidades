'use strict';
const { test, expect } = require('@playwright/test');

/* A tela de login tem animações de entrada; desligá-las deixa o teste
   determinístico e evita esperar o cartão ficar estável. */
async function open(page, path = '/') {
  await page.goto(path);
  await page.addStyleTag({
    content: '*,*::before,*::after{animation-duration:.001s!important;animation-delay:0s!important;transition-duration:.001s!important}',
  });
}

test('login, painel e logout', async ({ page }) => {
  await open(page);

  await expect(page.locator('#authGate')).toBeVisible();
  await expect(page.locator('.auth-ui')).toHaveText('UI 3.11');

  await page.locator('#authUser').fill('admin');
  await page.locator('#authPass').fill('senha-incorreta');
  await page.locator('#authSubmit').click();
  await expect(page.locator('#authError')).toBeVisible();
  await expect(page.locator('#authError')).toContainText('incorretos');

  await page.locator('#authPass').fill('C00l3r@');
  await page.locator('#authSubmit').click();
  await expect(page.locator('#authGate')).toHaveCount(0, { timeout: 20 * 1000 });
  await expect(page.locator('#board')).toBeVisible();

  await page.locator('#userChip').click();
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

  await page.locator('#loginPass').fill('admin123');
  await page.locator('#btnLogin').click();
  await expect(page.locator('#loginView')).toBeHidden({ timeout: 20 * 1000 });
});
