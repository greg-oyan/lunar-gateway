import { defineConfig } from '@playwright/test';

const port = Number(process.env.PW_PORT || 4073);

export default defineConfig({
  testDir: './tests',
  testIgnore: '**/*.test.mjs',
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'on-first-retry',
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: `PORT=${port} node server.mjs`,
    url: `http://127.0.0.1:${port}/overview/`,
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
  },
});
