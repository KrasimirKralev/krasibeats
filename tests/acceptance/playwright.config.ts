import { defineConfig } from '@playwright/test';

// Acceptance: the real Electron window, the real core and the real engine binary (virtual driver)
// in throwaway dirs. One worker: every test runs a real-time audio engine, and timing checks
// (onsets within a few ms) must not compete with a second engine for the CPU.
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 8000 },
  reporter: [['list']],
  outputDir: '../../test-results/acceptance',
  use: {
    trace: 'retain-on-failure',
    actionTimeout: 15_000,
  },
});
