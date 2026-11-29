import { expect, test, type ElectronApplication } from '@playwright/test';
import { canvasPixel, docCanvas, launch, target, zoomField } from './app';

async function menu(app: ElectronApplication, path: string[]): Promise<void> {
  await app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let item;
    for (const label of labels) {
      item = items.find((i) => i.label === label)!;
      items = item.submenu?.items ?? [];
    }
    item!.click(
      undefined,
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0],
      undefined as never,
    );
  }, path);
}

test(`[${target}] Edit › Fade: the last adjustment blended back, previewed, one undo step (FR-FLT-02)`, async () => {
  const { app, win, close } = await launch();
  await win.getByRole('spinbutton').nth(0).fill('200');
  await win.getByRole('spinbutton').nth(1).fill('150');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(zoomField(win)).toHaveValue('100');
  const box = (await docCanvas(win).boundingBox())!;
  const centre = () => canvasPixel(win, box.x + box.width / 2, box.y + box.height / 2);
  const history = win.getByRole('list', { name: 'History' });

  // Nothing to fade yet.
  await menu(app, ['Edit', 'Fade…']);
  await expect(
    win.getByRole('status').filter({ hasText: 'Fade works right after a filter or an adjustment.' }),
  ).toBeVisible();

  // Invert the white background: black. Fade it to half: grey, on the canvas as the slider moves.
  await menu(app, ['Image', 'Adjustments', 'Invert']);
  await expect(history).toContainText('Invert');
  await expect.poll(centre).toEqual([0, 0, 0]);
  await menu(app, ['Edit', 'Fade…']);
  const dialog = win.getByRole('dialog', { name: 'Fade Invert' });
  await dialog.getByRole('spinbutton', { name: 'Opacity' }).fill('50');
  await expect.poll(async () => (await centre())[0]).toBeGreaterThan(100);
  const grey = await centre();
  expect(grey[0]).toBeLessThan(200);
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(history).toContainText('Fade Invert');
  await expect.poll(centre).toEqual(grey);

  // Undo takes the Fade away; the Invert stays.
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(centre).toEqual([0, 0, 0]);
  await close();
});
