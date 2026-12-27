import { existsSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { launch, stubSaveDialog } from '../e2e/app';
import { expectHistory, maximize, open, photo, record, workFolder } from './support';

const { initializeCanvas, writePsdUint8Array } = createRequire(import.meta.url)(
  'ag-psd',
) as typeof import('ag-psd');
initializeCanvas(
  () => {
    throw new Error('no canvas');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
);

const dir = workFolder();
const picture = join(dir, '24mp.jpg');
test.beforeAll(() => photo(picture, 6000, 4000));

const megabytes = (path: string) => `${(statSync(path).size / 1e6).toFixed(0)} MB`;

/** 50 layers on 3840 × 2160: a picture, 9 more of its size, and 40 of a ninth of it, as cut-outs and retouching are. */
async function layeredPsd(path: string): Promise<void> {
  const layer = async (width: number, height: number) => {
    const data = await sharp(picture).resize(width, height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    for (let i = 3; i < data.length; i += 4) data[i] = (i >> 2) % width < width / 8 ? 0 : 255; // a transparent strip
    return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
  };
  const full = await layer(3840, 2160);
  const part = await layer(1280, 720);
  const children = Array.from({ length: 50 }, (_, i) => {
    const whole = i < 10;
    const left = whole ? 0 : (i * 397) % 2560;
    const top = whole ? 0 : (i * 211) % 1440;
    return { name: `Layer ${i + 1}`, left, top, imageData: whole ? full : part };
  });
  writeFileSync(path, writePsdUint8Array({ width: 3840, height: 2160, imageData: full, children }));
}

test('open a 24 MP JPEG (NFR-PERF-01)', async () => {
  const { app, win, close } = await launch();
  await maximize(app, win);
  const first = await open(app, win, picture);
  await close();
  record('open-jpeg', first, `the first file after the start, ${megabytes(picture)}`);
});

test('open a 4K PSD with 50 layers (NFR-PERF-01)', async () => {
  const psd = join(dir, '50-layers.psd');
  await layeredPsd(psd);
  const { app, win, close } = await launch();
  await maximize(app, win);
  const time = await open(app, win, psd);
  await expect(win.getByRole('treegrid', { name: 'Layers' })).toContainText('Layer 50');
  await close();
  record('open-psd', time, `10 full-size layers and 40 of 1280 × 720, ${megabytes(psd)}`);
});

test('save a 24 MP project with 10 layers', async () => {
  const project = join(dir, '10-layers.iep');
  const { app, win, close } = await launch();
  await maximize(app, win);
  await open(app, win, picture);
  for (let layers = 2; layers <= 10; layers++) {
    await win.keyboard.press('ControlOrMeta+j');
    await win.keyboard.press('ControlOrMeta+i');
    await expectHistory(win, 2 * layers - 1);
  }
  await stubSaveDialog(app, project);
  const start = performance.now();
  await win.keyboard.press('ControlOrMeta+s');
  // It is written under another name first, so once it is there it is complete.
  while (!existsSync(project)) await new Promise((done) => setTimeout(done, 5));
  const time = performance.now() - start;
  await close();
  record('save', time, megabytes(project));
});
