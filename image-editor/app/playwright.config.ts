import { defineConfig } from '@playwright/test';

// More time for everything where the app is slow through no fault of its own: the build for Intel Macs, translated
// by Rosetta on an Apple one (image-editor-release.yml).
const slower = Number(process.env.E2E_SLOWER || 1);

/** Electron E2E (docs/07 §4). E2E_TARGET=packaged runs the electron-builder --dir output. */
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/temp.ts',
  timeout: 90_000 * slower,
  expect: { timeout: 20_000 * slower },
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
