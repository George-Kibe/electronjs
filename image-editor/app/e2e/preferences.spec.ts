import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canvasPixel, docCanvas, launch, newProfile, target } from './app';

async function newDocument(win: Page): Promise<void> {
  await win.getByRole('spinbutton').nth(0).fill('300');
  await win.getByRole('spinbutton').nth(1).fill('200');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
}

const theme = (win: Page) => win.evaluate(() => document.documentElement.dataset['theme']);

test(`[${target}] preferences: theme, canvas surround and history steps apply at once and persist (FR-GEN-02/04)`, async () => {
  const profile = newProfile();
  const first = await launch([], profile);
  const { app, win } = first;
  expect(await app.evaluate(({ app: a }) => a.getPath('userData'))).toBe(profile);
  await newDocument(win);
  expect(await theme(win)).toBe('dark');
  // What Chromium draws follows the theme, too (scrollbars, checkboxes).
  await expect(win.locator('html')).toHaveCSS('color-scheme', 'dark');

  await win.keyboard.press('ControlOrMeta+,');
  const prefs = win.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByRole('combobox', { name: 'Theme' }).selectOption('light');
  await expect.poll(() => theme(win)).toBe('light');
  await expect(win.locator('html')).toHaveCSS('color-scheme', 'light');

  // The surround around the canvas (top-left corner of the view is outside a small document).
  await prefs.getByRole('combobox', { name: 'Canvas surround' }).selectOption('#808080');
  await prefs.getByRole('button', { name: 'Done' }).click();
  const box = (await docCanvas(win).boundingBox())!;
  // ±2: the clear colour goes through 8-bit rounding on its way to the screenshot.
  await expect
    .poll(async () => (await canvasPixel(win, box.x + 5, box.y + 5)).every((c) => Math.abs(c - 128) <= 2))
    .toBe(true);

  // History steps: only the last 20 steps are kept.
  await win.keyboard.press('ControlOrMeta+,');
  await prefs.getByRole('tab', { name: 'Performance' }).click();
  const steps = prefs.getByRole('spinbutton', { name: 'History steps' });
  await steps.fill('20');
  await steps.blur();
  await prefs.getByRole('combobox', { name: 'History on disk' }).selectOption('5 GB');
  await prefs.getByRole('button', { name: 'Done' }).click();
  for (let i = 0; i < 25; i++) await win.keyboard.press('ControlOrMeta+Shift+n');
  await expect(win.getByRole('row', { name: /Layer 25/ })).toBeVisible();
  // 20 steps plus the "New" row.
  await expect(win.getByRole('list', { name: 'History' }).getByRole('listitem')).toHaveCount(21);
  await first.close();

  const saved = JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8'));
  expect(saved).toMatchObject({
    general: { theme: 'light', canvasColor: '#808080' },
    performance: { historySteps: 20, scratchLimitGB: 5 },
  });

  // A new session starts with the saved preferences.
  const second = await launch([], profile);
  await expect.poll(() => theme(second.win)).toBe('light');
  await second.close();
  expect(existsSync(join(newProfile(), 'settings.json'))).toBe(false); // fresh profiles stay empty
});

if (process.platform === 'darwin') {
  // Chromium has no software WebGL on macOS: without the graphics card nothing could be drawn.
  test(`[${target}] on a Mac graphics acceleration cannot be turned off (FR-GEN-04, NFR-COMP-01)`, async () => {
    const profile = newProfile();
    writeFileSync(join(profile, 'settings.json'), JSON.stringify({ performance: { gpu: 'off' } }));
    const { win, close } = await launch([], profile);
    await newDocument(win);
    await win.keyboard.press('Meta+,');
    const dialog = win.getByRole('dialog', { name: 'Preferences' });
    await dialog.getByRole('tab', { name: 'Performance' }).click();
    await expect(dialog.getByLabel('History on disk')).toBeVisible();
    await expect(dialog.getByLabel('Graphics acceleration')).toHaveCount(0);
    await close();
  });
} else {
  test(`[${target}] without a graphics card the app says that it is slower, unless that was the user's choice (NFR-COMP-01)`, async () => {
    const note = (win: Page) => win.getByText('Graphics acceleration is not available');
    const slower = 'No graphics acceleration: slower';
    // Chromium's software renderer, as on a computer whose graphics card it does not trust.
    const forced = await launch(['--use-angle=swiftshader']);
    await expect(note(forced.win)).toBeVisible();
    await newDocument(forced.win);
    await expect(note(forced.win)).toBeHidden(); // only on the welcome screen; the status bar goes on saying it
    await expect(forced.win.locator('footer')).toContainText(slower);
    await forced.close();

    const profile = newProfile();
    const saved = { general: { theme: 'light' }, performance: { gpu: 'off' } };
    writeFileSync(join(profile, 'settings.json'), JSON.stringify(saved));
    const chosen = await launch([], profile);
    await expect.poll(() => theme(chosen.win)).toBe('light'); // the saved settings have arrived
    await expect(note(chosen.win)).toBeHidden();
    await newDocument(chosen.win);
    await expect(chosen.win.locator('footer')).toContainText(slower);
    await chosen.close();
  });

  test(`[${target}] graphics acceleration turned off on a computer that draws nothing without it can be turned on again (NFR-COMP-01)`, async () => {
    const profile = newProfile();
    const settings = join(profile, 'settings.json');
    writeFileSync(settings, JSON.stringify({ performance: { gpu: 'off' } }));
    const without = await launch(['--disable-gpu', '--disable-software-rasterizer'], profile);
    const screen = without.win.getByRole('alert');
    await expect(screen).toContainText('Hardware acceleration is unavailable');
    // A folder in place of the file: the setting cannot be saved, and the screen must not say that it was.
    rmSync(settings);
    mkdirSync(settings);
    await screen.getByRole('button', { name: 'Turn It On' }).click();
    await expect(screen).toContainText('The setting could not be saved');
    rmdirSync(settings);
    await screen.getByRole('button', { name: 'Turn It On' }).click();
    await expect(screen).toContainText('Graphics acceleration is on again');
    await expect.poll(() => readFileSync(settings, 'utf8')).toMatch(/"gpu":\s*"auto"/);
    await without.close();

    const again = await launch([], profile);
    await newDocument(again.win);
    await again.close();
  });
}
