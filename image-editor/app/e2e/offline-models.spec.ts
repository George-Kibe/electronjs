import { expect, test } from '@playwright/test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODELS } from '../src/shared/models';
import { appRoot, launch, target } from './app';

// The offline installer (docs/01 Q3) carries the models in resources/models; E2E_BUNDLED_MODELS stands in for
// that folder. The file comes from the cache CI fills (`node test/fixtures/models/fetch.mjs u2netp`).
const cache = join(appRoot, 'test', 'fixtures', 'models', '.cache');
const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-offline-'));
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test(`[${target}] offline installer: the bundled model is installed on first start, no download (Q3, FR-AI-04)`, async () => {
  const m = MODELS.find((x) => x.id === 'u2netp')!;
  copyFileSync(join(cache, `${m.sha256}.onnx`), join(dir, `${m.id}-${m.sha256.slice(0, 16)}.onnx`));
  // No E2E_MODEL_DIR: a download would go to the network, which this test must never need.
  const { win, close } = await launch([], undefined, { E2E_BUNDLED_MODELS: dir });
  await win.keyboard.press('ControlOrMeta+,');
  const prefs = win.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByRole('tab', { name: 'AI models' }).click();
  await expect(prefs.getByRole('button', { name: `Remove ${m.name}` })).toBeVisible({ timeout: 30_000 });
  // The other model was not bundled here: it is still offered for download.
  const other = MODELS.find((x) => x.id !== m.id)!;
  await expect(prefs.getByRole('button', { name: `Download ${other.name}` })).toBeVisible();
  await close();
});
