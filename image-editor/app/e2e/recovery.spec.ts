import { expect, test } from '@playwright/test';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canvasPixel, docCanvas, launch, newProfile, paintLine, stubSaveDialog, target } from './app';

const recoveryFiles = (profile: string) => {
  const dir = join(profile, 'recovery');
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
};

test(`[${target}] recovery: a crash leaves a snapshot that the next launch restores; saving removes it (FR-DOC-10, T-REC-01)`, async () => {
  const profile = newProfile();
  const first = await launch([], profile, { E2E_AUTOSAVE_SECONDS: '1' });
  let win = first.win;
  await win.getByRole('spinbutton', { name: 'Width' }).fill('300');
  await win.getByRole('spinbutton', { name: 'Height' }).fill('200');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
  let box = (await docCanvas(win).boundingBox())!;
  let [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await paintLine(win, [cx - 60, cy], [cx + 60, cy]);
  await expect.poll(() => recoveryFiles(profile), { timeout: 15_000 }).toHaveLength(1);

  // Crash: no chance to clean up.
  first.app.process().kill('SIGKILL');
  await first.close().catch(() => undefined);

  const second = await launch([], profile);
  win = second.win;
  await expect(win.getByRole('heading', { name: 'Recover an unsaved document' })).toBeVisible();
  await win.getByRole('button', { name: 'Recover Untitled-1' }).click();
  await expect(win.locator('footer')).toContainText('300 × 200 px');
  await expect(win.getByLabel('unsaved changes', { exact: true })).toBeVisible();
  box = (await docCanvas(win).boundingBox())!;
  [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await expect.poll(() => canvasPixel(win, cx, cy)).toEqual([0, 0, 0]);

  // Saving the recovered document makes the snapshot unnecessary.
  const dir = mkdtempSync(join(tmpdir(), 'ie-recovered-'));
  await stubSaveDialog(second.app, join(dir, 'Recovered.iep'));
  await win.keyboard.press('ControlOrMeta+s');
  await expect(win.getByLabel('Document', { exact: true })).toHaveText('Recovered.iep');
  await expect.poll(() => recoveryFiles(profile)).toHaveLength(0);
  await second.close();

  // Closing normally with Don't Save leaves nothing to recover.
  const third = await launch([], profile, { E2E_AUTOSAVE_SECONDS: '1' });
  win = third.win;
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
  box = (await docCanvas(win).boundingBox())!;
  await paintLine(win, [box.x + 100, box.y + 100], [box.x + 200, box.y + 120]);
  await expect.poll(() => recoveryFiles(profile), { timeout: 15_000 }).toHaveLength(1);
  await third.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await win
    .getByRole('dialog', { name: 'Save changes?' })
    .getByRole('button', { name: 'Don’t Save' })
    .click()
    .catch(() => undefined); // the window may close before the click is acknowledged
  await expect.poll(() => recoveryFiles(profile)).toHaveLength(0);
  await third.close().catch(() => undefined);
});

test(`[${target}] recovery: a window whose page crashed offers to reload, and the document comes back (ADR-0013)`, async () => {
  const profile = newProfile();
  const { app, win, close } = await launch([], profile, { E2E_AUTOSAVE_SECONDS: '1' });
  await win.getByRole('spinbutton', { name: 'Width' }).fill('300');
  await win.getByRole('spinbutton', { name: 'Height' }).fill('200');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
  const box = (await docCanvas(win).boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await paintLine(win, [cx - 60, cy], [cx + 60, cy]);
  await expect.poll(() => recoveryFiles(profile), { timeout: 15_000 }).toHaveLength(1);

  // Playwright cannot follow a crashed page, so from here on main looks into it. A page that is going away
  // never answers: give up after a while and ask again.
  const page = (code: string) =>
    app
      .evaluate(({ BrowserWindow }, js) => {
        const answer = BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(js);
        return Promise.race([answer, new Promise((resolve) => setTimeout(resolve, 2_000, null))]);
      }, code)
      .catch(() => null);
  /** Crashes the page and answers the question that follows with button `response`. */
  const crash = (response: number) =>
    app.evaluate(({ BrowserWindow, dialog }, button) => {
      const g = globalThis as unknown as { asked: string[] };
      g.asked = [];
      dialog.showMessageBox = (async (_win: unknown, options: Electron.MessageBoxOptions) => {
        g.asked.push(`${options.message} ${options.buttons?.join('/')}`);
        return { response: button, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer();
    }, response);

  await crash(0);
  await expect.poll(() => page('document.body.innerText')).toContain('Recover an unsaved document');
  expect(await app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual([
    'This window stopped working. Reload/Close Window',
  ]);
  await page(`document.querySelector('[aria-label="Recover Untitled-1"]').click()`);
  await expect.poll(() => page(`document.querySelector('footer').innerText`)).toContain('300 × 200 px');

  // Unsaved again: closing must not wait for an answer from the dead page.
  await expect.poll(() => page('document.title')).toMatch(/ • /);
  await crash(1);
  // The last window: on Windows and Linux the app then quits, so evaluate may fail. That counts as closed.
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0))
    .toBe(0);
  await close().catch(() => undefined);
});

test(`[${target}] NFR-REL-02: while the graphics are gone the document can be saved, and then it comes back`, async () => {
  const { app, win, close } = await launch();
  await win.getByRole('button', { name: 'Create' }).click();
  const footer = win.locator('footer');
  await expect(footer).toContainText(/strokes RGBA/, { timeout: 15_000 });
  await win.keyboard.press('ControlOrMeta+i');
  const box = (await docCanvas(win).boundingBox())!;
  const pixel = () => canvasPixel(win, box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(pixel).toEqual([0, 0, 0]);

  // As after a crash for lack of GPU memory: the context is gone, and every new one is refused.
  await win.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    const gl = document.querySelector<HTMLCanvasElement>('canvas[role="img"]')!.getContext('webgl2')!;
    let refused = 0;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
      if (type !== 'webgl2') return real.call(this, type);
      document.documentElement.dataset['refused'] = String(++refused);
      return null;
    } as typeof real;
    addEventListener('webgl-works-again', () => (HTMLCanvasElement.prototype.getContext = real));
    gl.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await expect(win.locator('html')).toHaveAttribute('data-refused', '2', { timeout: 15_000 });
  await expect(footer).toContainText('Graphics context lost');
  await stubSaveDialog(app, join(newProfile(), 'Rescued.iep')); // any empty folder
  await win.keyboard.press('ControlOrMeta+s');
  await expect(win.getByLabel('Document', { exact: true })).toHaveText('Rescued.iep');

  await win.evaluate(() => dispatchEvent(new Event('webgl-works-again')));
  await expect(footer).toContainText(/strokes RGBA/, { timeout: 15_000 });
  await expect.poll(pixel).toEqual([0, 0, 0]);
  await win.keyboard.press('ControlOrMeta+z'); // with its history
  await expect.poll(pixel).toEqual([255, 255, 255]);
  await close();
});

test(`[${target}] NFR-REL-02: the document is safe while its new canvas cannot be used either`, async () => {
  const profile = newProfile();
  const { app, win, close } = await launch([], profile, { E2E_AUTOSAVE_SECONDS: '1' });
  await win.getByRole('button', { name: 'Create' }).click();
  const footer = win.locator('footer');
  await expect(footer).toContainText(/strokes RGBA/, { timeout: 15_000 });
  await win.keyboard.press('ControlOrMeta+i');
  const box = (await docCanvas(win).boundingBox())!;
  const pixel = () => canvasPixel(win, box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(pixel).toEqual([0, 0, 0]);
  await expect.poll(() => recoveryFiles(profile), { timeout: 15_000 }).toHaveLength(1);

  // The canvas that is only tried out gets a context, but those in the window are refused one.
  await win.evaluate(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    const gl = document.querySelector<HTMLCanvasElement>('canvas[role="img"]')!.getContext('webgl2')!;
    let refused = 0;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
      if (type !== 'webgl2' || !this.isConnected) return real.call(this, type);
      document.documentElement.dataset['refused'] = String(++refused);
      return null;
    } as typeof real;
    addEventListener('webgl-works-again', () => (HTMLCanvasElement.prototype.getContext = real));
    gl.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await expect(win.locator('html')).toHaveAttribute('data-refused', '2', { timeout: 15_000 });
  await expect(footer).toContainText('Graphics context lost');
  expect(recoveryFiles(profile)).toHaveLength(1);
  // Closing the window still asks.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await win.getByRole('dialog', { name: 'Save changes?' }).getByRole('button', { name: 'Cancel' }).click();

  await win.evaluate(() => dispatchEvent(new Event('webgl-works-again')));
  await expect(footer).toContainText(/strokes RGBA/, { timeout: 15_000 });
  await expect.poll(pixel).toEqual([0, 0, 0]);
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(pixel).toEqual([255, 255, 255]);
  await close();
});
