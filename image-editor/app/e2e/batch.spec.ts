import { expect, test, type ElectronApplication } from '@playwright/test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { allVisible, appRoot, launch, target } from './app';

const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-batch-'));
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function menu(app: ElectronApplication, path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let item;
    for (const label of labels) {
      item = items.find((i) => i.label === label)!;
      items = item.submenu?.items ?? [];
    }
    item!.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  }, path);
}

/** The next native open dialogs return these paths, in order (Playwright cannot drive OS dialogs). */
async function stubOpenDialogs(app: ElectronApplication, answers: string[][]): Promise<void> {
  await app.evaluate(({ dialog }, queue) => {
    dialog.showOpenDialog = (async () => {
      const filePaths = queue.shift() ?? [];
      return { canceled: filePaths.length === 0, filePaths };
    }) as typeof dialog.showOpenDialog;
  }, answers);
}

test(`[${target}] batch: a folder with one broken file, resized into another folder, a report, a preset (FR-BAT-01..03, T-BAT-01)`, async () => {
  const inputs = join(dir, 'photos');
  const outputs = join(dir, 'small');
  mkdirSync(inputs);
  mkdirSync(outputs);
  for (let i = 0; i < 5; i++)
    await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 40 * i, g: 120, b: 200 } },
    })
      .png()
      .toFile(join(inputs, `photo-${i + 1}.png`));
  writeFileSync(join(inputs, 'broken.png'), Buffer.from('not really a png'));

  const { app, close, pages } = await launch();
  await stubOpenDialogs(app, [[inputs], [outputs]]);
  await menu(app, ['File', 'Automate', 'Batch…']);
  await expect.poll(() => pages().length, { timeout: 20_000 }).toBe(2);
  const batch = pages().find((p) => p.url().includes('window=batch'))!;
  await expect(batch.getByRole('heading', { name: 'Batch' })).toBeVisible();
  await expect.poll(() => allVisible(app)).toBe(true);

  // 1. Inputs: the folder (6 files with the broken one).
  await batch.getByRole('button', { name: 'Add Folder…' }).click();
  await expect(batch.getByRole('region', { name: '1. Inputs' })).toContainText('6 images');

  // 2. Actions: after Auto-Orient (there by default), fit within 100 × 100.
  await batch.getByRole('combobox', { name: 'Add action' }).selectOption('resize');
  const resize = batch.getByRole('listitem', { name: '2. Resize' });
  await resize.getByRole('spinbutton', { name: 'Width' }).fill('100');
  await resize.getByRole('spinbutton', { name: 'Height' }).fill('100');

  // 3. Output: the folder and a name pattern.
  await batch.getByRole('button', { name: 'Choose Folder…' }).click();
  await expect(batch.getByLabel('Output folder')).toHaveText('small');
  await batch.getByRole('textbox', { name: 'File name pattern' }).fill('{name}-small');

  await batch.getByRole('button', { name: 'Run' }).click();
  await expect(batch.getByRole('status', { name: 'Batch summary' })).toContainText(
    '5 done, 1 failed, 0 skipped',
    {
      timeout: 60_000,
    },
  );
  await expect(batch.getByRole('list', { name: 'Images' })).toContainText('broken.png');
  await expect(batch.getByRole('list', { name: 'Images' })).toContainText('Failed');
  await expect(batch.getByRole('button', { name: 'Copy Report' })).toBeVisible();
  const files = readdirSync(outputs).sort();
  expect(files).toEqual([
    'photo-1-small.png',
    'photo-2-small.png',
    'photo-3-small.png',
    'photo-4-small.png',
    'photo-5-small.png',
  ]);
  const meta = await sharp(join(outputs, files[0]!)).metadata();
  expect([meta.width, meta.height]).toEqual([100, 75]);

  // A preset keeps the actions and output settings.
  await batch.getByRole('textbox', { name: 'Preset name' }).fill('Small PNGs');
  await batch.getByRole('button', { name: 'Save Preset' }).click();
  await expect(
    batch.getByRole('combobox', { name: 'Load preset' }).getByRole('option', { name: 'Small PNGs' }),
  ).toBeAttached();
  await close();
});

// The registry's u2netp, cached in CI (`node test/fixtures/models/fetch.mjs u2netp`) and served instead of
// the network through E2E_MODEL_DIR, with the same checks (as in ai.spec.ts).
const models = join(appRoot, 'test', 'fixtures', 'models', '.cache');

test(`[${target}] batch Remove Background: the model downloaded first, transparent PNGs out (FR-BAT-05)`, async () => {
  test.setTimeout(180_000); // the first run of a model on a CI runner (WebAssembly)
  const inputs = join(dir, 'products');
  const outputs = join(dir, 'cutouts');
  mkdirSync(inputs);
  mkdirSync(outputs);
  // The mug photo (CC0, test/fixtures/ai), as a JPEG: no transparency of its own.
  await sharp(join(appRoot, 'test', 'fixtures', 'ai', 'mug.jpg'))
    .jpeg()
    .toFile(join(inputs, 'mug.jpg'));

  const { app, close, pages } = await launch([], undefined, { E2E_MODEL_DIR: models });
  await stubOpenDialogs(app, [[inputs], [outputs]]);
  await menu(app, ['File', 'Automate', 'Batch…']);
  await expect.poll(() => pages().length, { timeout: 20_000 }).toBe(2);
  const batch = pages().find((p) => p.url().includes('window=batch'))!;
  await batch.getByRole('button', { name: 'Add Folder…' }).click();
  await expect(batch.getByRole('region', { name: '1. Inputs' })).toContainText('1 image');

  await batch.getByRole('combobox', { name: 'Add action' }).selectOption('removeBackground');
  const action = batch.getByRole('listitem', { name: /Remove Background/ });
  await action.getByRole('combobox', { name: 'Model' }).selectOption('u2netp');
  await batch.getByRole('button', { name: 'Choose Folder…' }).click();
  await expect(batch.getByLabel('Output folder')).toHaveText('cutouts');
  // The model is not on this computer yet: the run waits for its download.
  const prompt = batch.getByRole('status').filter({ hasText: 'Remove Background needs U²-Net small' });
  await expect(prompt).toBeVisible();
  await expect(batch.getByRole('button', { name: 'Run' })).toBeDisabled();
  await prompt.getByRole('button', { name: 'Download' }).click();
  await expect(prompt).toHaveCount(0, { timeout: 60_000 });

  await batch.getByRole('button', { name: 'Run' }).click();
  await expect(batch.getByRole('status', { name: 'Batch summary' })).toContainText('1 done, 0 failed', {
    timeout: 120_000,
  });
  expect(readdirSync(outputs)).toEqual(['mug.png']); // a JPEG in, a PNG with transparency out
  const { data, info } = await sharp(join(outputs, 'mug.png')).raw().toBuffer({ resolveWithObject: true });
  expect(info.channels).toBe(4);
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 32) clear++;
  const share = clear / (info.width * info.height);
  expect(share).toBeGreaterThan(0.2); // the background went
  expect(share).toBeLessThan(0.95); // the mug stayed
  expect(data[3]).toBeLessThan(32); // a corner is background
  await close();
});
