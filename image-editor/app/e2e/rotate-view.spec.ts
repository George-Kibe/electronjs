import { expect, test, type Page } from '@playwright/test';
import { canvasPixel, docCanvas, launch, paintLine, target, zoomField } from './app';

const black = (win: Page, p: [number, number]) =>
  expect.poll(() => canvasPixel(win, ...p)).toEqual([0, 0, 0]);
const white = (win: Page, p: [number, number]) =>
  expect.poll(() => canvasPixel(win, ...p)).toEqual([255, 255, 255]);

test(`[${target}] Rotate View (R): turn by number or drag, paint while turned, Esc is upright (FR-NAV-03)`, async () => {
  const { win, close } = await launch();
  await win.getByRole('spinbutton').nth(0).fill('300');
  await win.getByRole('spinbutton').nth(1).fill('200');
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(zoomField(win)).toHaveValue('100');
  const box = (await docCanvas(win).boundingBox())!;
  // The view turns about its centre, where the fitted document's centre (150, 100) is.
  const c: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  const off = (dx: number, dy: number): [number, number] => [c[0] + dx, c[1] + dy];
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  const history = win.getByRole('list', { name: 'History' });

  // A thick black bar around document (70, 50): 80 px left of the centre and 50 px above it.
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  await options.getByRole('slider', { name: 'Size' }).fill('20');
  await paintLine(win, off(-110, -50), off(-50, -50));
  await black(win, off(-80, -50));

  // R, then 90° typed: a quarter turn clockwise. (x, y) from the centre goes to (−y, x).
  await win.keyboard.press('r');
  await expect(options).toContainText('Rotate View');
  await options.getByRole('spinbutton', { name: 'View rotation' }).fill('90');
  await win.keyboard.press('Enter');
  await black(win, off(50, -80));
  await white(win, off(-80, -50));
  await expect(history).not.toContainText('Rotate');

  // Painting while turned paints where the pointer is on the document: 60 px below the centre on screen
  // is 60 px right of it on the document.
  await win.keyboard.press('b');
  await paintLine(win, off(-5, 60), off(5, 60));
  await win.keyboard.press('r');
  await win.keyboard.press('Escape');
  await expect(options.getByRole('spinbutton', { name: 'View rotation' })).toHaveValue('0');
  await black(win, off(-80, -50)); // upright again: the bar is back where it was
  await black(win, off(60, 0)); // and the stroke went to document (210, 100)

  // Dragging turns the view; Shift steps by 15°: from right of the centre to below it is +90°.
  await win.mouse.move(...off(120, 0));
  await win.mouse.down();
  await win.keyboard.down('Shift');
  await win.mouse.move(...off(85, 85), { steps: 5 });
  await win.mouse.move(...off(2, 120), { steps: 5 });
  await win.mouse.up();
  await win.keyboard.up('Shift');
  await expect(options.getByRole('spinbutton', { name: 'View rotation' })).toHaveValue('90');
  await black(win, off(50, -80));
  await options.getByRole('button', { name: 'Reset View' }).click();
  await black(win, off(-80, -50));
  await close();
});
