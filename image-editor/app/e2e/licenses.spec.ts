import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { launch, target } from './app';

test(`[${target}] Help › Third-Party Licenses: what the app contains, with the license texts (docs/08 §2)`, async () => {
  const { app, win, close } = await launch();
  try {
    const openDialog = () =>
      app.evaluate(({ Menu, BrowserWindow }) => {
        const all = (items: Electron.MenuItem[]): Electron.MenuItem[] =>
          items.flatMap((i) => [i, ...(i.submenu ? all(i.submenu.items) : [])]);
        const item = all(Menu.getApplicationMenu()!.items).find((i) => i.label === 'Third-Party Licenses…')!;
        item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
      });
    await openDialog();
    const dialog = win.getByRole('dialog', { name: 'Third-Party Licenses' });
    const component = (name: string | RegExp) => dialog.getByRole('listitem').filter({ hasText: name });

    // From the bundles, from the production dependencies, from inside sharp, and the runtime.
    for (const name of [/^react \d/, /^electron-updater \d/, /^libvips \d.*LGPL.*in sharp/, /^Electron \d/])
      await expect(component(name)).toHaveCount(1);

    // With the keyboard, from Close: around to the button, then the first component; Enter opens it, Tab goes on
    // into its text.
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
    await win.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Show in Folder' })).toBeFocused();
    await win.keyboard.press('Tab');
    await win.keyboard.press('Enter');
    await expect(dialog.getByLabel(/^License text/)).toHaveCount(1);
    await win.keyboard.press('Tab');
    await expect(dialog.getByLabel(/^License text/)).toBeFocused();

    const libvips = component(/^libvips \d/);
    await libvips.getByText('libvips').click();
    await expect(libvips).toContainText('GNU LESSER GENERAL PUBLIC LICENSE');
    await expect(libvips).toContainText(/Source code: https:\/\/github\.com\/libvips\/libvips\/releases/);

    // Chromium's list is a file; the button shows it in the file manager (which the test does not open).
    await app.evaluate(({ shell }) => {
      shell.showItemInFolder = (path) => void ((globalThis as { shown?: string }).shown = path);
    });
    await dialog.getByRole('button', { name: 'Show in Folder' }).click();
    const shown = () => app.evaluate(() => (globalThis as { shown?: string }).shown ?? '');
    await expect.poll(shown).toMatch(/LICENSES\.chromium\.html$/);
    expect(existsSync(await shown())).toBe(true);
    expect(readFileSync(await shown(), 'utf8')).toContain('Node.js');
    await expect(dialog.getByRole('alert')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await close();
  }
});
