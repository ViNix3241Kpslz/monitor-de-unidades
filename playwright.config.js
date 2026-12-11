'use strict';
const { defineConfig } = require('@playwright/test');

const PORT = process.env.E2E_PORT || '8799';
const BASE = process.env.E2E_BASE_URL || `http://127.0.0.1:${PORT}`;

module.exports = defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.js',
  timeout: 45 * 1000,
  expect: { timeout: 10 * 1000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL: BASE,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    command: 'node e2e/start-server.js',
    url: `${BASE}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    env: { ...process.env, E2E_PORT: PORT },
  },
});
