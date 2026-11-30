import { expect, test, type Page } from '@playwright/test';
import { canvasPixel, docCanvas, launch, target, zoomField } from './app';

const W = 400;
const H = 240;

async function drag(win: Page, from: [number, number], to: [number, number]): Promise<void> {
  await win.mouse.move(...from);
  await win.mouse.down();
  await win.mouse.move(...to, { steps: 10 });
  await win.mouse.up();
}

test(`[${target}] layer styles: a stroke and a drop shadow, live, one undo step (FR-LAY-07)`, async () => {
  const { win, close } = await launch();
  await win.getByRole('spinbutton').nth(0).fill(String(W));
  await win.getByRole('spinbutton').nth(1).fill(String(H));
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(zoomField(win)).toHaveValue('100');
  const box = (await docCanvas(win).boundingBox())!;
  const ox = box.x + Math.round((box.width - W) / 2);
  const oy = box.y + Math.round((box.height - H) / 2);
  const at = (x: number, y: number): [number, number] => [ox + x + 0.5, oy + y + 0.5];
  const layers = win.getByRole('treegrid', { name: 'Layers' });
  const history = win.getByRole('list', { name: 'History' });

  // A black rectangle on its own layer (the Shape tool), from (50, 50) to (150, 120).
  await win.keyboard.press('u');
  await drag(win, at(50, 50), at(150, 120));
  await expect(layers.getByRole('button', { name: 'Rectangle 1 shape' })).toBeVisible();
  await expect.poll(() => canvasPixel(win, ...at(100, 85))).toEqual([0, 0, 0]);
  await win.mouse.move(...at(300, 200));

  // The Layers panel's fx button opens Layer Style for it.
  await win.getByRole('button', { name: 'fx Layer style', exact: true }).click();
  const dialog = win.getByRole('dialog', { name: 'Layer Style — Rectangle 1' });
  await expect(dialog).toBeVisible();

  // A 6 px red stroke outside: the canvas shows it while the dialog is open.
  const stroke = dialog.getByRole('group', { name: 'Stroke' });
  await stroke.getByRole('checkbox', { name: 'Stroke' }).check();
  await stroke.getByRole('spinbutton', { name: 'Size' }).fill('6');
  await stroke.getByRole('button', { name: 'Stroke colour' }).click();
  const picker = win.getByRole('dialog', { name: 'Stroke colour' });
  await picker.getByRole('textbox', { name: 'Hex' }).fill('FF0000');
  await picker.getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => canvasPixel(win, ...at(46, 85))).toEqual([255, 0, 0]);
  expect(await canvasPixel(win, ...at(100, 85))).toEqual([0, 0, 0]);
  expect(await canvasPixel(win, ...at(40, 85))).toEqual([255, 255, 255]);

  // And a hard black shadow, light from above (90°), 30 px down: below the rectangle (and its stroke).
  const shadow = dialog.getByRole('group', { name: 'Drop Shadow' });
  await shadow.getByRole('checkbox', { name: 'Drop Shadow' }).check();
  await shadow.getByRole('spinbutton', { name: 'Opacity' }).fill('100');
  await shadow.getByRole('spinbutton', { name: 'Angle' }).fill('90');
  await shadow.getByRole('spinbutton', { name: 'Distance' }).fill('30');
  await shadow.getByRole('spinbutton', { name: 'Spread' }).fill('100');
  await expect.poll(() => canvasPixel(win, ...at(100, 140))).toEqual([0, 0, 0]);

  // OK: one undo step, and the layer shows fx.
  await dialog.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(history.getByText('Layer Style')).toHaveCount(1);
  await expect(layers.getByRole('button', { name: 'Edit Rectangle 1 layer style' })).toBeVisible();

  // Undo takes both effects away; redo brings them back.
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => canvasPixel(win, ...at(46, 85))).toEqual([255, 255, 255]);
  expect(await canvasPixel(win, ...at(100, 140))).toEqual([255, 255, 255]);
  await expect(layers.getByRole('button', { name: 'Edit Rectangle 1 layer style' })).toHaveCount(0);
  await win.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => canvasPixel(win, ...at(46, 85))).toEqual([255, 0, 0]);

  // Cancel leaves the layer as it was: no new step. (At y 60 the stroke is above the shadow's reach.)
  await layers.getByRole('button', { name: 'Edit Rectangle 1 layer style' }).click();
  await dialog.getByRole('group', { name: 'Stroke' }).getByRole('checkbox', { name: 'Stroke' }).uncheck();
  await expect.poll(() => canvasPixel(win, ...at(46, 60))).toEqual([255, 255, 255]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => canvasPixel(win, ...at(46, 60))).toEqual([255, 0, 0]);
  await expect(history.getByText('Layer Style')).toHaveCount(1);
  await close();
});
