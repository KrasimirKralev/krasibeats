import { defineConfig } from 'vitest/config';

// The core, the CLI, the window shell and the screen's pure modules. Playwright specs
// (tests/screen, tests/acceptance) are *.spec.ts and stay out; worktrees under .claude/
// keep their own runners.
export default defineConfig({
  test: {
    include: [
      'core/**/*.test.ts',
      'bin/**/*.test.ts',
      'app/**/*.test.ts',
      'scripts/**/*.test.ts',
      'screen/src/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '.claude/**'],
    // The tests that make and read whole takes run for ten seconds on a fast machine, and four
    // times that on a busy laptop.
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
