import { defineConfig } from '@playwright/test';

// Screen tests: the built screen against tests/screen/mock-core.ts, in the installed Chrome.
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  workers: 4,
  timeout: 30_000,
  expect: { timeout: 4000 },
  reporter: [['list']],
  outputDir: '../../test-results/screen',
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
  },
});
