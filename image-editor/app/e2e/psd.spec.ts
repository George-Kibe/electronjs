import { expect, test } from '@playwright/test';
import { initializeCanvas, readPsd, writePsd } from 'ag-psd';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WIDE_RGB } from '../test/fixtures/images/make';
import { convertToSrgb } from '../src/codec-host/convert';
import { appRoot, canvasPixel, docCanvas, launch, stubSaveDialog, target, zoomField } from './app';

const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-psd-'));
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test(`[${target}] opens a layered PSD: groups, adjustments, styles, a notice; saves it as a project (FR-DOC-07)`, async () => {
  const psd = join(appRoot, 'test', 'fixtures', 'psd', 'layered.psd');
  const { app, win, close } = await launch([psd]);
  await expect(win.getByLabel('Document', { exact: true })).toHaveText('layered.psd');
  await expect(win.locator('footer')).toContainText('128 × 96 px');

  // The layer tree: groups (one collapsed), adjustment layers, a styled layer inside the open group.
  const layers = win.getByRole('treegrid', { name: 'Layers' });
  for (const name of ['Group', 'Isolated', 'Levels 1', 'Curves 1', 'Hello', 'Background'])
    await expect(layers.getByRole('row', { name: new RegExp(`\\b${name}\\b`) }).first()).toBeAttached();
  await expect(layers.getByRole('button', { name: 'Edit Green layer style' })).toBeAttached();

  // What was changed or left out is listed, without blocking.
  const notice = win.getByRole('status').filter({ hasText: 'Opened layered.psd with changes' });
  await expect(notice).toContainText('Gradient Map');
  await expect(notice).toContainText('Vivid Light');

  // Pixels: white where only the background shows; the red layer (multiplied, masked) where it is.
  await zoomField(win).fill('100');
  await zoomField(win).press('Enter');
  const box = (await docCanvas(win).boundingBox())!;
  const ox = box.x + Math.round((box.width - 128) / 2);
  const oy = box.y + Math.round((box.height - 96) / 2);
  await win.mouse.move(box.x + 5, box.y + 5);
  await expect.poll(() => canvasPixel(win, ox + 124.5, oy + 2.5)).toEqual([255, 255, 255]);
  await expect.poll(() => canvasPixel(win, ox + 45.5, oy + 25.5)).not.toEqual([255, 255, 255]);

  // Not a project: Save asks where, and writes .iep.
  const saved = join(dir, 'from-psd');
  await stubSaveDialog(app, saved);
  await win.keyboard.press('ControlOrMeta+s');
  await expect(win.getByLabel('Document', { exact: true })).toHaveText('from-psd.iep');
  expect(existsSync(`${saved}.iep`)).toBe(true);
  await close();
});

test(`[${target}] a PSD in another colour space opens in sRGB, and is exported with an sRGB profile (FR-DOC-07/08, NFR-QUAL-03)`, async () => {
  const [W, H] = [300, 200];
  const colour = [40, 160, 90, 255];
  const data = new Uint8ClampedArray(W * H * 4).map((_, i) => colour[i % 4]!);
  const imageData = { width: W, height: H, data };
  const file = join(dir, 'wide.psd');
  writeFileSync(
    file,
    Buffer.from(
      writePsd({
        width: W,
        height: H,
        imageData,
        children: [{ name: 'Green', left: 0, top: 0, imageData }],
        imageResources: { iccProfile: new Uint8Array(WIDE_RGB) },
      }),
    ),
  );
  const [r, g, b] = await convertToSrgb(Uint8Array.from(colour), 1, WIDE_RGB, 3);
  expect(Math.abs(r! - colour[0]!)).toBeGreaterThan(10); // the profile matters

  const { app, win, close } = await launch([file]);
  await expect(win.locator('footer')).toContainText('converted from Wide test RGB');
  await expect(win.getByRole('status').filter({ hasText: 'Opened wide.psd with changes' })).toHaveCount(0);
  const out = join(dir, 'exported.psd');
  await stubSaveDialog(app, out);
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const file = Menu.getApplicationMenu()!.items.find((i) => i.label === 'File')!;
    const item = file.submenu!.items.find((i) => i.label.startsWith('Export as PSD'))!;
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  });
  await expect.poll(() => existsSync(out)).toBe(true);
  const noCanvas = () => {
    throw new Error('no canvas here');
  };
  initializeCanvas(noCanvas, (width, height) => {
    return { width, height, data: new Uint8ClampedArray(width * height * 4) } as ImageData;
  });
  const psd = readPsd(readFileSync(out), { useImageData: true });
  expect([...psd.children![0]!.imageData!.data.slice(0, 4)]).toEqual([r, g, b, 255]);
  expect(Buffer.from(psd.imageResources!.iccProfile!).toString('latin1')).toContain('sRGB IEC61966-2.1');
  await close();
});
