import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { canvasPixel, docCanvas, launch, newProfile, paintLine, target } from './app';

const tab = (win: Page, name: string) => win.getByRole('tab', { name: new RegExp(`^${name}`) });
const footer = (win: Page) => win.locator('footer');

async function newDocument(win: Page, width: number, height: number): Promise<void> {
  const dialog = win.getByRole('dialog', { name: 'New document' });
  const form = (await dialog.count()) ? dialog : win.getByRole('form', { name: 'New document' });
  await form.getByRole('spinbutton', { name: 'Width' }).fill(String(width));
  await form.getByRole('spinbutton', { name: 'Height' }).fill(String(height));
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(footer(win)).toContainText(`${width} × ${height} px`);
  await expect(footer(win)).toContainText(/strokes RGBA/, { timeout: 15_000 });
}

test(`[${target}] tabs: several documents, switching, closing, and the unsaved-changes prompt per tab (FR-DOC-03)`, async () => {
  const { app, win, close } = await launch();
  await newDocument(win, 300, 200);
  const box = (await docCanvas(win).boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await paintLine(win, [cx - 60, cy], [cx + 60, cy]);
  await expect(tab(win, 'Untitled-1')).toHaveAccessibleName('Untitled-1, unsaved changes');

  // A second document opens in its own tab; the first keeps its pixels and history.
  await win.keyboard.press('ControlOrMeta+n');
  await newDocument(win, 200, 100);
  await expect(tab(win, 'Untitled-2')).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByRole('list', { name: 'History' }).getByRole('listitem')).toHaveCount(1); // just "New"
  await tab(win, 'Untitled-1').click();
  await expect(footer(win)).toContainText('300 × 200 px');
  await expect.poll(() => canvasPixel(win, cx, cy)).toEqual([0, 0, 0]);
  await expect(win.getByRole('list', { name: 'History' })).toContainText('Brush');

  // Ctrl+Tab cycles; Ctrl+W closes a clean tab without asking.
  await win.keyboard.press('Control+Tab');
  await expect(tab(win, 'Untitled-2')).toHaveAttribute('aria-selected', 'true');
  await win.keyboard.press('ControlOrMeta+w');
  await expect(win.getByRole('tab')).toHaveCount(1);
  await expect(footer(win)).toContainText('300 × 200 px');

  // Closing a tab with unsaved changes asks; Cancel keeps it.
  await win.getByTitle('Close Untitled-1 (Ctrl+W)').click();
  const prompt = win.getByRole('dialog', { name: 'Save changes?' });
  await prompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(win.getByRole('tab')).toHaveCount(1);

  // Closing the window asks about each tab with unsaved changes in turn.
  await win.keyboard.press('ControlOrMeta+n');
  await newDocument(win, 120, 90);
  await paintLine(win, [cx - 20, cy], [cx + 20, cy]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect(prompt).toContainText('Untitled-1');
  await prompt.getByRole('button', { name: 'Don’t Save' }).click();
  await expect(prompt).toContainText('Untitled-3');
  await prompt
    .getByRole('button', { name: 'Don’t Save' })
    .click()
    .catch(() => undefined); // the window may close before the click is acknowledged
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0))
    .toBe(0);
  await close();
});

/** Save dialogs stay open until the returned function chooses a file. */
async function slowSaveDialog(app: ElectronApplication): Promise<(path: string) => Promise<void>> {
  type Dialog = { choose?: ((path: string) => void) | undefined };
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = (() =>
      new Promise((resolve) => {
        (globalThis as Dialog).choose = (filePath) => resolve({ canceled: false, filePath });
      })) as typeof dialog.showSaveDialog;
  });
  return async (path) => {
    await expect.poll(() => app.evaluate(() => Boolean((globalThis as Dialog).choose))).toBe(true);
    await app.evaluate((_electron, filePath) => {
      const open = globalThis as Dialog;
      open.choose!(filePath);
      open.choose = undefined;
    }, path);
  };
}

test(`[${target}] tabs: saving and closing keep to their document while another tab is shown (FR-DOC-03/04/11)`, async () => {
  const { app, win, close } = await launch();
  const dir = newProfile(); // any empty folder
  const sizeIn = (name: string) => {
    const manifest = unzipSync(readFileSync(join(dir, name)))['manifest.json']!;
    const { width, height } = (JSON.parse(strFromU8(manifest)) as { document: Record<string, number> })
      .document;
    return [width, height];
  };
  await newDocument(win, 300, 200);
  await win.keyboard.press('ControlOrMeta+i');
  await expect(tab(win, 'Untitled-1')).toHaveAccessibleName('Untitled-1, unsaved changes');
  await win.keyboard.press('ControlOrMeta+n');
  await newDocument(win, 200, 100);
  await win.keyboard.press('ControlOrMeta+i');
  await expect(tab(win, 'Untitled-2')).toHaveAccessibleName('Untitled-2, unsaved changes');

  // Save the first one, and go to the second before the file is written.
  const choose = await slowSaveDialog(app);
  await tab(win, 'Untitled-1').click();
  await win.keyboard.press('ControlOrMeta+s');
  await tab(win, 'Untitled-2').click();
  await choose(join(dir, 'First.iep'));
  await expect(tab(win, 'First.iep')).toHaveAccessibleName('First.iep');
  await expect(tab(win, 'Untitled-2')).toHaveAccessibleName('Untitled-2, unsaved changes');
  await expect(tab(win, 'Untitled-2')).toHaveAttribute('aria-selected', 'true');
  expect(sizeIn('First.iep')).toEqual([300, 200]);

  // Close the second one with Save, and go to the first meanwhile: the second closes.
  await win.getByTitle('Close Untitled-2').click();
  await win
    .getByRole('dialog', { name: 'Save changes?' })
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await tab(win, 'First.iep').click();
  await choose(join(dir, 'Second.iep'));
  await expect(win.getByRole('tab')).toHaveCount(1);
  await expect(tab(win, 'First.iep')).toBeVisible();
  expect(sizeIn('Second.iep')).toEqual([200, 100]);
  expect(sizeIn('First.iep')).toEqual([300, 200]);
  await close();
});
