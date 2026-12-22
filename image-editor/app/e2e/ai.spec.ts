import { expect, test, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { appRoot, canvasPixel, docCanvas, launch, target, zoomField } from './app';

// The registry's u2netp, fetched by `node test/fixtures/models/fetch.mjs u2netp` (cached in CI) and served
// instead of the network through E2E_MODEL_DIR, with the same checks.
const cache = join(appRoot, 'test', 'fixtures', 'models', '.cache');
const { initializeCanvas, writePsd } = createRequire(import.meta.url)('ag-psd') as typeof import('ag-psd');
initializeCanvas(
  () => {
    throw new Error('no canvas');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
);
const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-ai-'));
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function menu(app: ElectronApplication, path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let item;
    for (const label of labels) {
      item = items.find((i) => i.label === label)!;
      items = item.submenu?.items ?? [];
    }
    item!.click(
      undefined,
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0],
      undefined as never,
    );
  }, path);
}

test(`[${target}] Remove Background and Select Subject: first-use download, a layer mask, undo (FR-AI-01/02/04)`, async () => {
  // The mug photo (CC0, test/fixtures/ai) as a flat PSD: opened by the file worker, not the codec host.
  const photo = join(dir, 'mug.psd');
  const { data, info } = await sharp(join(appRoot, 'test', 'fixtures', 'ai', 'mug.jpg'))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const image = { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
  writeFileSync(
    photo,
    new Uint8Array(writePsd({ width: info.width, height: info.height, imageData: image })),
  );
  const { app, win, close } = await launch([photo], undefined, { E2E_MODEL_DIR: cache });
  await expect(win.getByLabel('Document', { exact: true })).toHaveText('mug.psd');
  await zoomField(win).fill('100');
  await zoomField(win).press('Enter');
  const box = (await docCanvas(win).boundingBox())!;
  const ox = box.x + Math.round((box.width - 640) / 2);
  const oy = box.y + Math.round((box.height - 360) / 2);
  const at = (x: number, y: number) => canvasPixel(win, ox + x + 0.5, oy + y + 0.5);
  await win.mouse.move(box.x + 5, box.y + 5);
  const wall = await at(60, 60); // the wooden wall behind the mug
  const mug = await at(372, 222); // the mug's white body

  // No model yet: the prompt shows the sizes; downloading U²-Net small runs Remove Background.
  await menu(app, ['Layer', 'Remove Background']);
  const prompt = win.getByRole('dialog', { name: 'Remove Background needs an AI model' });
  await expect(prompt.getByRole('button', { name: 'Download U²-Net small' })).toHaveText('Download (4.6 MB)');
  await prompt.getByRole('button', { name: 'Download U²-Net small' }).click();
  await expect(prompt).toHaveCount(0, { timeout: 30_000 });
  const history = win.getByRole('list', { name: 'History' });
  await expect(history).toContainText('Remove Background', { timeout: 60_000 });
  const layers = win.getByRole('treegrid', { name: 'Layers' });
  await expect(layers.getByRole('button', { name: 'Edit Background mask' })).toBeVisible();
  // The wall is hidden now (the checkerboard shows through); the mug stays.
  await expect.poll(() => at(60, 60)).not.toEqual(wall);
  // Polled too: the wall's tiles can be on screen a frame before the mug's (it flaked on Ubuntu CI).
  await expect.poll(() => at(372, 222)).toEqual(mug);

  // Undo takes the mask away.
  await win.keyboard.press('ControlOrMeta+z');
  await expect(layers.getByRole('button', { name: 'Edit Background mask' })).toHaveCount(0);
  await expect.poll(() => at(60, 60)).toEqual(wall);

  // Select › Subject: the model is installed now, so it just runs.
  await menu(app, ['Select', 'Subject']);
  await expect(history).toContainText('Select Subject', { timeout: 60_000 });
  await expect(win.getByRole('dialog')).toHaveCount(0);
  await close();
});
