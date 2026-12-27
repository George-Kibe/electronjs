import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  colour,
  flatTiff,
  imageCases,
  type Pixels,
  sharpImport,
  WIDE_RGB,
} from '../test/fixtures/images/make';
import { launch, stubSaveDialog, target } from './app';

/**
 * Opening images (FR-DOC-02, ADR-0013): Chromium decodes the common formats inside the renderer's sandbox,
 * codec-host only TIFF, CMYK JPEG and colour profiles. What was opened is read back from an exported PNG.
 */
const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-import-'));
const files: Record<string, Buffer> = {};
test.beforeAll(async () => {
  for (const [name, { file }] of Object.entries(await imageCases())) files[name] = file;
  files['tiff with ICC'] = flatTiff([200, 100, 50], 16, WIDE_RGB);
  files['tiff in tiles'] = await colour()
    .tiff({ compression: 'lzw', tile: true, tileWidth: 16, tileHeight: 16 })
    .toBuffer();
  files['cmyk jpeg'] = await colour().toColourspace('cmyk').jpeg().toBuffer();
  const whole = files['png rgb 8-bit']!;
  files['png cut short'] = whole.subarray(0, whole.length / 2);
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fileName = (name: string) => name.replace(/\W+/g, '-');

/** File › Open… with the dialog answered. The extension is always the wrong one: the content decides. */
async function open(app: ElectronApplication, win: Page, name: string): Promise<void> {
  const path = join(dir, `${fileName(name)}.png`);
  writeFileSync(path, files[name]!);
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [filePath],
    })) as typeof dialog.showOpenDialog;
  }, path);
  await win.keyboard.press('ControlOrMeta+o');
}

const openedTab = (win: Page, name: string) =>
  expect(win.getByRole('tab', { name: `${fileName(name)}.png` })).toHaveAttribute('aria-selected', 'true');

/** The open document's pixels, by Quick Export. */
async function pixels(
  app: ElectronApplication,
  win: Page,
  name: string,
  out = `${fileName(name)}-out`,
): Promise<Pixels> {
  await stubSaveDialog(app, join(dir, out));
  await win.keyboard.press('ControlOrMeta+Alt+Shift+Quote');
  await expect(win.getByRole('status').filter({ hasText: `Exported ${out}.png` })).toBeVisible();
  const { data, info } = await sharp(join(dir, `${out}.png`), { ignoreIcc: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: data };
}

/** The largest difference in any channel; -1 for another size. Transparent pixels have no colour. */
function difference(a: Pixels, b: Pixels): number {
  if (a.width !== b.width || a.height !== b.height) return -1;
  let max = 0;
  for (let p = 0; p < a.rgba.length; p += 4) {
    if (a.rgba[p + 3] === 0 && b.rgba[p + 3] === 0) continue;
    for (let k = 0; k < 4; k++) max = Math.max(max, Math.abs(a.rgba[p + k]! - b.rgba[p + k]!));
  }
  return max;
}

/** Counts the times main starts codec-host from here on; returns a function that gives the count. */
async function countCodecStarts(app: ElectronApplication): Promise<() => Promise<number>> {
  type Global = { codecStarts: number };
  await app.evaluate(({ utilityProcess }) => {
    const { fork } = utilityProcess;
    const g = globalThis as unknown as Global;
    g.codecStarts = 0;
    utilityProcess.fork = (...args) => {
      g.codecStarts++;
      return fork(...args);
    };
  });
  return () => app.evaluate(() => (globalThis as unknown as Global).codecStarts);
}

test(`[${target}] opens each format exactly, without starting codec-host (ADR-0013)`, async () => {
  const { app, win, close } = await launch();
  const codecStarts = await countCodecStarts(app);
  const names = [
    'png rgb + alpha 8-bit',
    'jpeg 4:2:0',
    'jpeg orientation 6',
    'webp lossless + alpha',
    'gif',
    'avif lossless',
  ];
  // A damaged file first: it is an error, not a reason to try another decoder.
  await open(app, win, 'png cut short');
  await expect(win.getByRole('alert')).toContainText('damaged');
  for (const name of names) {
    await open(app, win, name);
    await openedTab(win, name);
  }
  expect(await codecStarts()).toBe(0);

  const results: Record<string, number> = {};
  for (const name of names.reverse()) {
    results[name] = difference(await pixels(app, win, name), await sharpImport(files[name]!));
    await win.keyboard.press('ControlOrMeta+w');
  }
  expect(results).toEqual(Object.fromEntries(names.map((n) => [n, 0])));
  expect(await codecStarts()).toBeGreaterThan(0); // the exports do need it: the count works
  await close();
});

test(`[${target}] codec-host opens TIFF and CMYK JPEG, and converts colour profiles`, async () => {
  const { app, win, close } = await launch();
  const results: Record<string, number> = {};
  const names = ['tiff with ICC', 'cmyk jpeg', 'jpeg with ICC in pieces', 'png 16-bit with ICC'];
  for (const name of names) {
    await open(app, win, name);
    await openedTab(win, name);
    results[name] = difference(await pixels(app, win, name), await sharpImport(files[name]!));
  }
  expect(results).toEqual(Object.fromEntries(names.map((n) => [n, 0])));

  // Exporting over the file that was opened: codec-host must not still have it open, which locks it on Windows.
  const tiles = 'tiff in tiles';
  await open(app, win, tiles);
  await openedTab(win, tiles);
  const exported = await pixels(app, win, tiles, fileName(tiles));
  expect(difference(exported, await sharpImport(files[tiles]!))).toBe(0);
  await close();
});

test(`[${target}] a codec-host that keeps crashing neither hangs the app nor loses colours`, async () => {
  const { app, win, close } = await launch();
  await app.evaluate(({ app: a }) => {
    let stop = false;
    const timer = setInterval(() => {
      // Not from outside: evaluate() can interrupt Node while it is working on this very timer. Node then throws, and
      // Electron's error box holds the main process.
      if (stop) return clearInterval(timer);
      for (const m of a.getAppMetrics())
        if (m.name === 'Image codec')
          try {
            process.kill(m.pid, 'SIGKILL');
          } catch {
            // already gone
          }
    }, 5);
    Object.assign(globalThis, { stopKilling: () => (stop = true) });
  });
  await open(app, win, 'tiff with ICC');
  await expect(win.getByRole('alert')).toContainText('The image decoder stopped unexpectedly');
  // Chromium converts the colours instead.
  await open(app, win, 'png rgb + alpha with ICC');
  await openedTab(win, 'png rgb + alpha with ICC');
  await app.evaluate(() => (globalThis as unknown as { stopKilling: () => void }).stopKilling());
  const off = difference(
    await pixels(app, win, 'png rgb + alpha with ICC'),
    await sharpImport(files['png rgb + alpha with ICC']!),
  );
  expect(off).toBeGreaterThanOrEqual(0);
  expect(off).toBeLessThanOrEqual(3);
  await close();
});
