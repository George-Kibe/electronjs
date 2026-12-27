import { defineConfig } from '@playwright/test';

// Always the packaged app (`pnpm pack:dir` builds it), also from a terminal inside an Electron app.
process.env['E2E_TARGET'] = 'packaged';
delete process.env['ELECTRON_RUN_AS_NODE'];

/** `pnpm bench [file]`: the performance requirements, measured in the packaged app (docs/07 §6). */
export default defineConfig({
  testDir: 'bench',
  testMatch: '*.bench.ts',
  globalSetup: './e2e/temp.ts',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  workers: 1, // one at a time: nothing else may use the GPU or the processor
  retries: 0,
  reporter: [['list'], ['./bench/reporter.ts']],
  outputDir: 'test-results/bench',
});
