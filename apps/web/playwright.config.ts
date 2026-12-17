import { defineConfig, devices } from '@playwright/test';

import { E2E } from './e2e/stack';

/**
 * End-to-end tests of the deal flow against a stack the global setup starts on its own ports
 * (e2e/stack.ts). Run them with `pnpm test:e2e` from the repository root.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 240_000,
  expect: { timeout: 30_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: E2E.webOrigin,
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
