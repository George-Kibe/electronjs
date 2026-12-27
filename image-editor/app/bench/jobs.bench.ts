import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { MODELS } from '../src/shared/models';
import { appRoot, launch } from '../e2e/app';
import {
  expectHistory,
  gpuOf,
  maximize,
  median,
  menu,
  open,
  photo,
  record,
  timed,
  workFolder,
} from './support';

const dir = workFolder();

test('Gaussian blur, radius 50, on 24 MP (NFR-PERF-05)', async () => {
  const picture = join(dir, '24mp.jpg');
  await photo(picture, 6000, 4000);
  const { app, win, close } = await launch();
  await maximize(app, win);
  await open(app, win, picture);
  for (let run = 1; run <= 3; run++) {
    await menu(app, 'Filter', 'Blur', 'Gaussian Blur…');
    const dialog = win.getByRole('dialog', { name: 'Gaussian Blur' });
    await dialog.getByRole('checkbox', { name: 'Preview' }).uncheck(); // or its work would be timed too
    await win.waitForTimeout(700); // one that has started already is done by then
    await dialog.getByRole('spinbutton', { name: 'Radius' }).fill('50');
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expectHistory(win, 1 + run);
  }
  const times = await timed(win, 'job:Gaussian Blur');
  record(
    'blur',
    median(times),
    `the median of ${times.map((t) => t.toFixed(0)).join(', ')}, on ${navigator.hardwareConcurrency} threads, ${await gpuOf(win)}`,
  );
  await close();
});

test('remove the background of a 12 MP photo (NFR-PERF-06)', async () => {
  // The registry's large model, fetched once by `node test/fixtures/models/fetch.mjs isnet`.
  const model = MODELS.find((m) => m.id === 'isnet')!;
  const cache = join(appRoot, 'test', 'fixtures', 'models', '.cache');
  if (!existsSync(join(cache, `${model.sha256}.onnx`)))
    throw new Error('Run `node test/fixtures/models/fetch.mjs isnet` first.');
  const picture = join(dir, 'mug-12mp.jpg');
  await sharp(join(appRoot, 'test', 'fixtures', 'ai', 'mug.jpg'))
    .resize(4000, 3000, { fit: 'cover' })
    .jpeg({ quality: 92 })
    .toFile(picture);
  // Installed at the first start, as by the offline installer.
  const models = join(dir, 'models');
  mkdirSync(models);
  symlinkSync(
    join(cache, `${model.sha256}.onnx`),
    join(models, `${model.id}-${model.sha256.slice(0, 16)}.onnx`),
  );
  const { app, win, close } = await launch([], undefined, { E2E_BUNDLED_MODELS: models });
  await maximize(app, win);
  await win.keyboard.press('ControlOrMeta+,');
  const prefs = win.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByRole('tab', { name: 'AI models' }).click();
  await expect(prefs.getByRole('button', { name: `Remove ${model.name}` })).toBeVisible({ timeout: 30_000 });
  await win.keyboard.press('Escape');
  await open(app, win, picture);
  for (let run = 1; run <= 2; run++) {
    await menu(app, 'Layer', 'Remove Background');
    await expectHistory(win, 1 + run, 120_000);
  }
  const [first, second] = await timed(win, 'job:Remove Background');
  // What the AI worker notes for each run: `ai:<model>:<webgpu or wasm>`.
  const runs = await win.evaluate(() =>
    performance
      .getEntriesByType('measure')
      .map((e) => e.name.split(':'))
      .filter(([kind]) => kind === 'ai'),
  );
  await close();
  expect(runs.map(([, id]) => id)).toEqual([model.id, model.id]);
  record(
    runs[0]![2] === 'webgpu' ? 'ai-webgpu' : 'ai-wasm',
    first!,
    `${model.name}, loading it included; again: ${second!.toFixed(0)}`,
  );
});
