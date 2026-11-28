import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODELS } from '../src/shared/models';
import { appRoot, launch, target } from './app';

// The registry's files, downloaded by `node test/fixtures/models/fetch.mjs u2netp` (CI caches them); the app
// reads them instead of the network (E2E_MODEL_DIR) with exactly the same size and hash checks.
const cache = join(appRoot, 'test', 'fixtures', 'models', '.cache');
const small = MODELS.find((m) => m.id === 'u2netp')!;
const scratch = mkdtempSync(join(tmpdir(), 'ie-e2e-models-'));
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function aiModels(win: Page) {
  await win.keyboard.press('ControlOrMeta+,');
  const prefs = win.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByRole('tab', { name: 'AI models' }).click();
  return prefs;
}

test(`[${target}] AI models: download with progress, remove, cancel (FR-AI-04)`, async () => {
  const { win, close } = await launch([], undefined, { E2E_MODEL_DIR: cache });
  const prefs = await aiModels(win);
  // The size is shown before anything is downloaded.
  const download = prefs.getByRole('button', { name: `Download ${small.name}` });
  await expect(download).toHaveText('Download (4.6 MB)');
  await download.click();
  await expect(prefs.getByRole('progressbar', { name: `Downloading ${small.name}` })).toBeVisible();
  await expect(prefs.getByText('Installed (4.6 MB)')).toBeVisible({ timeout: 20_000 });

  // Remove, then download again and cancel half way: nothing is installed, and no error is shown.
  await prefs.getByRole('button', { name: `Remove ${small.name}` }).click();
  await expect(download).toBeVisible();
  await download.click();
  await expect(prefs.getByRole('progressbar', { name: `Downloading ${small.name}` })).toBeVisible();
  await prefs.getByRole('button', { name: 'Cancel' }).click();
  await expect(download).toBeVisible();
  await expect(prefs.getByRole('alert')).toHaveCount(0);
  await close();
});

test(`[${target}] AI models: a damaged download is rejected and deleted (FR-AI-04)`, async () => {
  const bad = join(scratch, 'bad');
  rmSync(bad, { recursive: true, force: true });
  mkdirSync(bad);
  writeFileSync(join(bad, `${small.sha256}.onnx`), new Uint8Array(small.bytes)); // right size, wrong bytes
  const { win, close } = await launch([], undefined, { E2E_MODEL_DIR: bad });
  const prefs = await aiModels(win);
  await prefs.getByRole('button', { name: `Download ${small.name}` }).click();
  await expect(prefs.getByRole('alert')).toContainText('checksum', { timeout: 20_000 });
  await expect(prefs.getByRole('button', { name: `Download ${small.name}` })).toBeVisible();
  await close();
});
