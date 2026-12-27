import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

type LittleCmsArgs = Parameters<typeof import('./test/fixtures/images/browser').littleCms>;

const alias = { '@shared': resolve(import.meta.dirname, 'src/shared') };
// Use a preinstalled Chromium when present (e.g. sandboxed dev containers); CI runs `playwright install`.
const localChromium = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          environment: 'node',
          // Coverage instrumentation (the CI check runs it) slows the large-image tests several times over.
          testTimeout: 30_000,
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.gpu.test.ts', 'src/**/*.browser.test.ts'],
        },
      },
      {
        resolve: { alias },
        test: {
          // Golden images (docs/07 §2): `pnpm test:golden --update` rewrites the baselines after a reviewed change.
          name: 'golden',
          environment: 'node',
          testTimeout: 60_000,
          include: ['test/golden/**/*.test.ts'],
          env: { GOLDEN_UPDATE: process.argv.includes('--update') || process.argv.includes('-u') ? '1' : '' },
        },
      },
      {
        resolve: { alias },
        // Pre-bundled, so a cold cache does not reload the page mid-run (the scratch worker imports it).
        optimizeDeps: { include: ['fflate'] },
        test: {
          // Headless Chromium: WebGL2 conformance, and browser APIs such as OPFS (`*.browser.test.ts`).
          name: 'gpu',
          include: ['src/**/*.gpu.test.ts', 'src/**/*.browser.test.ts'],
          // After the unit tests, one of which measures time, when both run together (test:coverage).
          sequence: { groupOrder: 1 },
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({
              launchOptions: existsSync(localChromium) ? { executablePath: localChromium } : {},
            }),
            instances: [{ browser: 'chromium' }],
            // sharp cannot run in the browser: the image import tests ask Node for files and references.
            commands: {
              imageCases: async () => (await import('./test/fixtures/images/browser')).browserCases(),
              littleCms: async (_context, ...args: LittleCmsArgs) =>
                (await import('./test/fixtures/images/browser')).littleCms(...args),
            },
          },
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: [
        'src/renderer/src/engine/**/*.ts',
        'src/main/**/*.ts',
        'src/codec-host/**/*.ts',
        'src/shared/**/*.ts',
      ],
      exclude: ['src/**/*.test.ts', 'src/main/index.ts', 'src/codec-host/index.ts'],
      // docs/07 §7 (NFR-MAINT-01). The UI is left out: E2E tests cover it, and they run without instrumentation.
      thresholds: {
        'src/renderer/src/engine/**': { lines: 70 },
        'src/renderer/src/engine/tiles/**': { lines: 90 },
        'src/renderer/src/engine/history/**': { lines: 90 },
        'src/renderer/src/engine/doc/**': { lines: 90 },
        // The CPU references that the shaders are compared with.
        'src/renderer/src/engine/ops/**': { lines: 95 },
        'src/renderer/src/engine/brush/**': { lines: 95 },
        'src/main/**': { lines: 70 },
        'src/codec-host/**': { lines: 80 },
      },
    },
  },
});
