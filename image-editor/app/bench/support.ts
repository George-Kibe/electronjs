import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { docCanvas } from '../e2e/app';
import type { BudgetId } from './budgets';

/**
 * Hands a measurement to the reporter (bench/reporter.ts). `counts` is false for one that cannot be compared with the
 * budget; the detail says why.
 */
export function record(id: BudgetId, value: number, detail: string, counts = true): void {
  test.info().annotations.push({
    type: `bench:${id}`,
    description: JSON.stringify({ value, detail, counts }),
  });
}

export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? NaN;
}

export const median = (values: readonly number[]) => percentile(values, 0.5);

/**
 * A folder for this file's test images, removed at the end, also of a failed run. Playwright also loads the file just
 * to list its tests, so the folder is made when they start.
 */
export function workFolder(parent = tmpdir()): string {
  const dir = join(parent, `ie-bench-${randomUUID().slice(0, 8)}`);
  test.beforeAll(() => mkdirSync(dir, { recursive: true }));
  test.afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** Something like a photo: soft shapes with fine grain, so that it compresses like one. */
export async function photo(path: string, width: number, height: number): Promise<void> {
  const small = { width: Math.round(width / 40), height: Math.round(height / 40) };
  const shapes = await sharp({
    create: {
      ...small,
      channels: 3,
      background: '#808080',
      noise: { type: 'gaussian', mean: 128, sigma: 60 },
    },
  })
    .resize(width, height, { kernel: 'cubic' })
    .raw()
    .toBuffer();
  const grain = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#808080',
      noise: { type: 'gaussian', mean: 128, sigma: 8 },
    },
  })
    .raw()
    .toBuffer();
  for (let i = 0; i < shapes.length; i++)
    shapes[i] = Math.max(0, Math.min(255, shapes[i]! + grain[i]! - 128));
  await sharp(shapes, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toFile(path);
}

/** Clicks an item of the application menu. */
export async function menu(app: ElectronApplication, ...path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let item;
    for (const label of labels) {
      item = items.find((i) => i.label === label);
      if (!item) throw new Error(`No menu item ${label}`);
      items = item.submenu?.items ?? [];
    }
    item!.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  }, path);
}

/** Opens a file through File › Open. Returns how long it took until the canvas showed it. */
export async function open(app: ElectronApplication, win: Page, path: string): Promise<number> {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [file],
    })) as typeof dialog.showOpenDialog;
  }, path);
  // The canvas is read after each frame the app has drawn, in the same frame: a resize observer runs between the
  // animation callbacks and the paint. Reading a pixel waits for the GPU, so uploads count too.
  await win.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[role=img][aria-label^=Canvas]')!;
    const gl = canvas.getContext('webgl2')!;
    const centre = () => {
      const px = new Uint8Array(4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(canvas.width >> 1, canvas.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px.join();
    };
    const w = window as unknown as { shown: Promise<number> };
    w.shown = new Promise((resolve) => {
      const start = performance.now();
      // What it reads as before the picture is there: the surround, or nothing drawn in this frame.
      const empty = ['58,58,58,255', '0,0,0,255', '0,0,0,0'];
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.cssText = 'position:fixed;width:1px;height:0';
      const observer = new ResizeObserver(() => {
        if (empty.includes(centre())) return;
        observer.disconnect();
        probe.remove();
        resolve(performance.now() - start);
      });
      observer.observe(probe);
      const tick = () => {
        if (!probe.isConnected) return;
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px';
        requestAnimationFrame(tick);
      };
      tick();
    });
  });
  await menu(app, 'File', 'Open…');
  return win.evaluate(() => (window as unknown as { shown: Promise<number> }).shown);
}

/** The biggest window the screen has room for, as people edit images. Returns the canvas size for the record. */
export async function maximize(app: ElectronApplication, win: Page): Promise<string> {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    w.maximize();
    w.focus();
  });
  await win.waitForTimeout(500);
  return docCanvas(win).evaluate((c: HTMLCanvasElement) => `${c.width}×${c.height}`);
}

/**
 * Moves the view in every frame for `ms`: 'pan' in a circle, 'sweep' across the document and back, so that new parts
 * of it keep coming in. Returns the time between frames: longer than the screen's is too slow.
 */
export async function framesOf(win: Page, gesture: 'pan' | 'sweep' | 'zoom', ms: number): Promise<number[]> {
  return docCanvas(win).evaluate(
    (canvas, { gesture, ms }) =>
      new Promise<number[]>((resolve) => {
        const box = canvas.getBoundingClientRect();
        const at = {
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
          bubbles: true,
          cancelable: true,
        };
        const times: number[] = [];
        const tick = (now: number) => {
          times.push(now);
          const t = (now - times[0]!) / 1000;
          if (t * 1000 > ms) return resolve(times.slice(1).map((time, i) => time - times[i]!));
          const back = (t * 1000) % 4000 < 2000 ? 1 : -1;
          const move = {
            pan: { deltaX: 15 * Math.cos(t * 5), deltaY: 15 * Math.sin(t * 5) },
            sweep: { deltaX: 30 * back, deltaY: 12 * back },
            zoom: { deltaY: Math.sin(t * 3) > 0 ? -20 : 20, ctrlKey: true },
          }[gesture];
          canvas.dispatchEvent(new WheelEvent('wheel', { ...at, ...move }));
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { gesture, ms },
  );
}

/** Moves a slider in every frame for `ms`, as a drag does. Returns the time between frames. */
export const framesOfSlider = (slider: Locator, ms: number): Promise<number[]> =>
  slider.evaluate(
    (element, ms) =>
      new Promise<number[]>((resolve) => {
        const input = element as HTMLInputElement;
        // React listens to the real setter, so this has to go past its own.
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        const [min, max] = [Number(input.min), Number(input.max)];
        const times: number[] = [];
        const tick = (now: number) => {
          times.push(now);
          const t = now - times[0]!;
          if (t > ms) return resolve(times.slice(1).map((time, i) => time - times[i]!));
          set.call(input, String(min + (max - min) * (0.5 + 0.4 * Math.sin(t / 300))));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );

/** What the app itself timed under `name`. */
export const timed = (win: Page, name: string) =>
  win.evaluate((n) => performance.getEntriesByName(n).map((e) => e.duration), name);

export const clearTimed = (win: Page, name: string) =>
  win.evaluate((n) => performance.clearMeasures(n), name);

/** The GPU as the status bar names it. */
export async function gpuOf(win: Page): Promise<string> {
  const text = await win.locator('footer').innerText();
  return /[^\n·]*· strokes \S+/.exec(text)?.[0].trim() ?? 'unknown GPU';
}

/** Without a GPU the processor draws, which takes a hundred times as long (CI). */
export const drawnInSoftware = async (win: Page) => /swiftshader|llvmpipe/i.test(await gpuOf(win));

export const expectHistory = (win: Page, count: number, timeout = 15_000) =>
  expect(win.getByRole('list', { name: 'History' }).getByRole('listitem')).toHaveCount(count, { timeout });
