import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['out/**', 'dist/**', 'coverage/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: [
      'src/main/**/*.ts',
      'src/preload/**/*.ts',
      'src/codec-host/**/*.ts',
      'scripts/**/*.{ts,mjs}',
      '*.config.ts',
      'test/**/*.ts',
      'e2e/**/*.ts',
      'bench/**/*.ts',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.worker } },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-imports': [
        'error',
        {
          paths: ['child_process', 'node:child_process'].map((name) => ({
            name,
            message: 'This app starts no child processes except the codec utilityProcess.',
          })),
        },
      ],
    },
  },
  {
    // Build scripts may run tools directly. T-IO-04 kills a separate process in the middle of a save, and the
    // benchmarks start the packaged app themselves to time its start.
    files: ['scripts/**/*.{ts,mjs}', 'bench/**/*.ts', 'src/main/services/atomic-write.test.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // The renderer must never reach Node or Electron APIs directly.
    files: ['src/renderer/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*', 'electron', 'fs', 'path', 'child_process'],
              message: 'Renderer has no Node access. Use window.api.',
            },
          ],
        },
      ],
    },
  },
  {
    // Renderer unit tests run in Node (Vitest) and may read fixtures from disk; GPU tests run in Chromium.
    files: ['src/renderer/**/*.test.ts'],
    ignores: ['src/renderer/**/*.gpu.test.ts'],
    languageOptions: { globals: globals.node },
    rules: { 'no-restricted-imports': 'off' },
  },
);
