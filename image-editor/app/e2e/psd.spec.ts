import { expect, test } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
