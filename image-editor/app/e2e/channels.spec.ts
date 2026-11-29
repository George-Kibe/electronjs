import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docCanvas, launch, stubSaveDialog, target, zoomField } from './app';

const dir = mkdtempSync(join(tmpdir(), 'ie-e2e-channels-'));
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function menu(app: ElectronApplication, path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let item;
    for (const label of labels) {
      item = items.find((i) => i.label === label)!;
      items = item.submenu?.items ?? [];
    }
    item!.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  }, path);
}

/** Page coordinates of document pixel (x, y) for a w×h document fitted at 100 %. */
async function docToPage(
  win: Page,
  w: number,
  h: number,
): Promise<(x: number, y: number) => [number, number]> {
  await expect(win.locator('footer')).toContainText(`${w} × ${h} px`);
  await expect(zoomField(win)).toHaveValue('100');
  const box = (await docCanvas(win).boundingBox())!;
  const ox = box.x + Math.round((box.width - w) / 2);
  const oy = box.y + Math.round((box.height - h) / 2);
  return (x, y) => [ox + x + 0.5, oy + y + 0.5];
}

const selection = (win: Page) => docCanvas(win);

test(`[${target}] saved selections: save, load (inverted), follow a canvas turn, kept in the project (FR-SEL-07)`, async () => {
  const file = join(dir, 'channels');
  {
    const { app, win, close } = await launch();
    await win.getByRole('spinbutton').nth(0).fill('300');
    await win.getByRole('spinbutton').nth(1).fill('200');
    await win.getByRole('button', { name: 'Create' }).click();
    const at = await docToPage(win, 300, 200);
    const history = win.getByRole('list', { name: 'History' });

    // Nothing saved yet: Load Selection says so.
    await menu(app, ['Select', 'Load Selection…']);
    await expect(win.getByRole('status').filter({ hasText: 'no saved selections' })).toBeVisible();

    // A 40 × 40 marquee, saved as "Alpha 1".
    await win.keyboard.press('m');
    await win.mouse.move(...at(20, 30));
    await win.mouse.down();
    await win.mouse.move(...at(60, 70), { steps: 8 });
    await win.mouse.up();
    await expect(selection(win)).toHaveAccessibleName(/selection 40 by 40 at 2[01], 3[01]/);
    await menu(app, ['Select', 'Save Selection…']);
    const save = win.getByRole('dialog', { name: 'Save Selection' });
    await expect(save.getByRole('textbox', { name: 'Name' })).toHaveValue('Alpha 1');
    await save.getByRole('button', { name: 'OK' }).click();
    await expect(history).toContainText('Save Selection');

    // Deselect, then load it back; inverted it is everything else.
    await win.keyboard.press('ControlOrMeta+d');
    await expect(selection(win)).not.toHaveAccessibleName(/selection/);
    await menu(app, ['Select', 'Load Selection…']);
    const load = win.getByRole('dialog', { name: 'Load Selection' });
    await expect(load.getByRole('combobox', { name: 'Channel' })).toHaveValue(/.+/);
    await load.getByRole('button', { name: 'OK' }).click();
    await expect(selection(win)).toHaveAccessibleName(/selection 40 by 40 at 2[01], 3[01]/);
    await menu(app, ['Select', 'Load Selection…']);
    await load.getByRole('checkbox', { name: 'Invert' }).check();
    await load.getByRole('radio', { name: 'New selection' }).check();
    await load.getByRole('button', { name: 'OK' }).click();
    await expect(selection(win)).toHaveAccessibleName(/selection 300 by 200 at 0, 0/);

    // The saved selection turns with the canvas: 90° CW takes (x, y) to (H − y, x).
    await win.keyboard.press('ControlOrMeta+d');
    await menu(app, ['Image', 'Image Rotation', '90° Clockwise']);
    await expect(win.locator('footer')).toContainText('200 × 300 px', { timeout: 30_000 });
    await menu(app, ['Select', 'Load Selection…']);
    await load.getByRole('button', { name: 'OK' }).click();
    await expect(selection(win)).toHaveAccessibleName(/selection 40 by 40 at 1[23]\d, 2[01]/);

    await stubSaveDialog(app, file);
    await win.keyboard.press('ControlOrMeta+s');
    await expect(win.getByLabel('Document', { exact: true })).toHaveText('channels.iep');
    await close();
  }

  // Reopened: the saved selection is still there, and it can be deleted.
  const { app, win, close } = await launch([`${file}.iep`]);
  await expect(win.getByLabel('Document', { exact: true })).toHaveText('channels.iep');
  await expect(win.locator('footer')).toContainText('200 × 300 px');
  await menu(app, ['Select', 'Load Selection…']);
  const load = win.getByRole('dialog', { name: 'Load Selection' });
  await expect(load.getByRole('combobox', { name: 'Channel' }).locator('option')).toHaveText(['Alpha 1']);
  await load.getByRole('button', { name: 'OK' }).click();
  await expect(selection(win)).toHaveAccessibleName(/selection 40 by 40 at 1[23]\d, 2[01]/);
  await menu(app, ['Select', 'Load Selection…']);
  await load.getByRole('button', { name: 'Delete Alpha 1' }).click();
  await expect(win.getByRole('list', { name: 'History' })).toContainText('Delete Channel');
  await close();
});
