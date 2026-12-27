import { existsSync } from 'node:fs';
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
  test.skip(!existsSync(join(cache, `${model.sha256}.onnx`)), `${model.name} is not in ${cache}`);
  const picture = join(dir, 'mug-12mp.jpg');
  await sharp(join(appRoot, 'test', 'fixtures', 'ai', 'mug.jpg'))
    .resize(4000, 3000, { fit: 'cover' })
    .jpeg({ quality: 92 })
    .toFile(picture);
  const { app, win, close } = await launch([], undefined, { E2E_MODEL_DIR: cache });
  await maximize(app, win);
  await open(app, win, picture);
  await menu(app, 'Layer', 'Remove Background');
  await win.getByRole('button', { name: `Download ${model.name}` }).click();
  await expectHistory(win, 2, 120_000);
  await win.keyboard.press('ControlOrMeta+z');
  await menu(app, 'Layer', 'Remove Background');
  await expect.poll(async () => (await ai()).length, { timeout: 120_000 }).toBe(2);
  const runs = await ai();
  await close();

  /** What the app timed itself: `ai:<model>:<webgpu or wasm>`. */
  function ai() {
    return win.evaluate(() =>
      performance
        .getEntriesByType('measure')
        .filter((e) => e.name.startsWith('ai:'))
        .map((e) => ({ provider: e.name.split(':')[2]!, ms: e.duration })),
    );
  }
  record(
    runs[0]!.provider === 'webgpu' ? 'ai-webgpu' : 'ai-wasm',
    runs[0]!.ms,
    `${model.name}, loading it included; again: ${runs[1]!.ms.toFixed(0)}`,
  );
});
