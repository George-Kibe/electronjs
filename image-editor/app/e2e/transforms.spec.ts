import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { canvasPixel, docCanvas, launch, paintLine, target, zoomField } from './app';

async function newDocument(win: Page, width: number, height: number): Promise<void> {
  await win.getByRole('spinbutton').nth(0).fill(String(width));
  await win.getByRole('spinbutton').nth(1).fill(String(height));
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
}

/** Page coordinates of the centre of document pixel (x, y) for a w×h document fitted at 100 %. */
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

/** Clicks a native menu item by its label path (Playwright cannot open native menus). */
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

const footer = (win: Page) => win.locator('footer');
const history = (win: Page) => win.getByRole('list', { name: 'History' });
const black = (win: Page, p: [number, number]) =>
  expect.poll(() => canvasPixel(win, ...p)).toEqual([0, 0, 0]);
const white = (win: Page, p: [number, number]) =>
  expect.poll(() => canvasPixel(win, ...p)).toEqual([255, 255, 255]);

test(`[${target}] transforms: image size, canvas size, rotate, crop and straighten (FR-TRF-01..03)`, async () => {
  const { app, win, close } = await launch();
  await newDocument(win, 300, 200);
  let at = await docToPage(win, 300, 200);

  // A thick black mark near the top-left.
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  await win.getByRole('toolbar', { name: 'Tool options' }).getByRole('slider', { name: 'Size' }).fill('20');
  await paintLine(win, at(40, 50), at(100, 50));
  await black(win, at(70, 50));

  // Image Size (Ctrl+Alt+I): halving the width halves the height (constrained).
  await win.keyboard.press('ControlOrMeta+Alt+i');
  const sizeDialog = win.getByRole('dialog', { name: 'Image Size' });
  await sizeDialog.getByRole('spinbutton').first().fill('150');
  await expect(sizeDialog.getByRole('spinbutton').nth(1)).toHaveValue('100');
  const linearLight = sizeDialog.getByRole('checkbox', { name: 'Linear light' });
  await linearLight.check();
  await sizeDialog.getByRole('button', { name: 'OK' }).click();
  at = await docToPage(win, 150, 100);
  await expect(history(win)).toContainText('Image Size');
  // The choice is kept, and does not apply until the size is smaller.
  await win.keyboard.press('ControlOrMeta+Alt+i');
  await expect(linearLight).toBeChecked();
  await expect(linearLight).toBeDisabled();
  await sizeDialog.getByRole('button', { name: 'Cancel' }).click();
  await black(win, at(35, 25));
  await win.keyboard.press('ControlOrMeta+z');
  await docToPage(win, 300, 200);

  // Canvas Size (Ctrl+Alt+C), anchored bottom right: the image moves right and down.
  await win.keyboard.press('ControlOrMeta+Alt+c');
  const canvasDialog = win.getByRole('dialog', { name: 'Canvas Size' });
  await canvasDialog.getByRole('spinbutton').first().fill('400');
  await canvasDialog.getByRole('spinbutton').nth(1).fill('250');
  await canvasDialog.getByRole('radio', { name: 'Bottom right' }).click();
  await canvasDialog.getByRole('button', { name: 'OK' }).click();
  at = await docToPage(win, 400, 250);
  await black(win, at(170, 100));
  await win.keyboard.press('ControlOrMeta+z');
  await docToPage(win, 300, 200);

  // Image › Image Rotation › 90° Clockwise: (x, y) → (H − 1 − y, x).
  await menu(app, ['Image', 'Image Rotation', '90° Clockwise']);
  at = await docToPage(win, 200, 300);
  await black(win, at(149, 70));
  await win.keyboard.press('ControlOrMeta+z');
  await docToPage(win, 300, 200);

  // Crop tool (C): a 1:1 box centred on the canvas, committed with Enter.
  await win.keyboard.press('c');
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  await options.getByRole('combobox', { name: 'Ratio' }).selectOption('1:1');
  await expect(options.getByRole('spinbutton', { name: 'Crop X' })).toHaveValue('50');
  await expect(options.getByRole('spinbutton', { name: 'Crop width' })).toHaveValue('200');
  await win.keyboard.press('Enter');
  at = await docToPage(win, 200, 200);
  await expect(history(win)).toContainText('Crop');
  await black(win, at(20, 50)); // x 70 → 20
  await white(win, at(100, 150));

  // Dragging a handle resizes the box; Enter crops to it.
  await options.getByRole('combobox', { name: 'Ratio' }).selectOption('free');
  await win.mouse.move(...at(199, 100));
  await win.mouse.down();
  await win.mouse.move(...at(120, 100), { steps: 8 });
  await win.mouse.up();
  // The edge moves by the drag distance (79 px): 200 − 79.
  await expect(options.getByRole('spinbutton', { name: 'Crop width' })).toHaveValue('121');
  await win.keyboard.press('Enter');
  at = await docToPage(win, 121, 200);

  // Straighten: draw a tilted horizon; the image is rotated and cropped in one step.
  await options.getByRole('button', { name: /Straighten/ }).click();
  await win.mouse.move(...at(10, 100));
  await win.mouse.down();
  await win.mouse.move(...at(110, 108), { steps: 8 });
  await win.mouse.up();
  await expect(history(win)).toContainText('Straighten', { timeout: 30_000 });
  await expect(footer(win)).not.toContainText('121 × 200 px');
  await win.keyboard.press('ControlOrMeta+z');
  await expect(footer(win)).toContainText('121 × 200 px');
  await close();
});

test(`[${target}] Free Transform: rotate by number, drag to move, cancel, apply, flip (FR-TRF-04)`, async () => {
  const { app, win, close } = await launch();
  await newDocument(win, 300, 200);
  const at = await docToPage(win, 300, 200);
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  await options.getByRole('slider', { name: 'Size' }).fill('20');
  await paintLine(win, at(40, 50), at(100, 50)); // a horizontal bar, centre (70, 50)
  await black(win, at(45, 50));

  // Ctrl+T shows the box; a rotation typed in the options bar previews live about the centre.
  await win.keyboard.press('ControlOrMeta+t');
  await expect(options).toContainText('Free Transform');
  await expect(win.getByTestId('transform-box')).toBeVisible();
  await options.getByRole('spinbutton', { name: 'Rotation' }).fill('90');
  await black(win, at(70, 20)); // the bar now stands upright
  await white(win, at(45, 50));
  // Esc: nothing changes.
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('transform-box')).toHaveCount(0);
  await black(win, at(45, 50));
  await white(win, at(70, 20));

  // Drag inside the box to move it, rotate it, then Enter applies both as one step.
  await win.keyboard.press('ControlOrMeta+t');
  await win.mouse.move(...at(70, 50));
  await win.mouse.down();
  await win.mouse.move(...at(170, 120), { steps: 8 });
  await win.mouse.up();
  await expect(options.getByRole('spinbutton', { name: 'Centre X' })).toHaveValue(/^17\d/);
  await options.getByRole('spinbutton', { name: 'Rotation' }).fill('90');
  await win.keyboard.press('Enter'); // confirms the field
  await win.keyboard.press('Enter'); // applies
  await expect(history(win)).toContainText('Free Transform', { timeout: 30_000 });
  await expect(win.getByTestId('transform-box')).toHaveCount(0);
  await black(win, at(170, 95));
  await black(win, at(170, 145));
  await white(win, at(45, 50));
  await win.keyboard.press('ControlOrMeta+z');
  await black(win, at(45, 50));

  // Edit › Transform › Flip Horizontal applies at once about the layer's centre: the bar stays put.
  await paintLine(win, at(40, 120), at(41, 120)); // a dot below the bar's left end
  await menu(app, ['Edit', 'Transform', 'Flip Horizontal']);
  await expect(history(win)).toContainText('Flip Horizontal', { timeout: 30_000 });
  await black(win, at(45, 50));
  await black(win, at(100, 120)); // the dot moved to the right end
  await white(win, at(40, 120));

  // With a selection, only the selected pixels move, and the selection moves with them.
  await win.keyboard.press('m');
  await win.mouse.move(...at(20, 30));
  await win.mouse.down();
  await win.mouse.move(...at(60, 70), { steps: 8 });
  await win.mouse.up();
  await expect(docCanvas(win)).toHaveAccessibleName(/selection 40 by 40 at 2[01], 3[01]/);
  await win.keyboard.press('ControlOrMeta+t');
  await win.mouse.move(...at(45, 50));
  await win.mouse.down();
  await win.mouse.move(...at(45, 150), { steps: 8 });
  await win.mouse.up();
  await win.keyboard.press('Enter');
  await expect(history(win)).toContainText('Free Transform', { timeout: 30_000 });
  await black(win, at(45, 150)); // the bar's left end moved down
  await white(win, at(45, 50)); // and left a hole
  await black(win, at(90, 50)); // the rest of the bar stays
  await expect(docCanvas(win)).toHaveAccessibleName(/selection 40 by 40 at 2[01], 13[01]/);
  await close();
});

test(`[${target}] Distort and Perspective: drag the corners, apply as one step (FR-TRF-05)`, async () => {
  const { app, win, close } = await launch();
  await newDocument(win, 300, 200);
  const at = await docToPage(win, 300, 200);
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  await options.getByRole('slider', { name: 'Size' }).fill('40');
  await paintLine(win, at(60, 80), at(140, 80)); // a bar about (40, 60)–(160, 100) with round ends
  await black(win, at(140, 80));
  const handle = async (k: string): Promise<[number, number]> => {
    const b = (await win.getByTestId('transform-box').locator(`[data-handle="${k}"]`).boundingBox())!;
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const drag = async (from: [number, number], to: [number, number]) => {
    await win.mouse.move(...from);
    await win.mouse.down();
    await win.mouse.move(...to, { steps: 10 });
    await win.mouse.up();
  };

  // Distort: the bottom-right corner alone goes to (260, 180); the bar's right end follows it.
  await menu(app, ['Edit', 'Transform', 'Distort']);
  await expect(options).toContainText('Distort');
  await drag(await handle('se'), at(260, 180));
  await expect(options).toContainText('Distorted');
  await black(win, at(167, 133)); // where the right end's lower part went (white before)
  await win.keyboard.press('Enter');
  await expect(history(win)).toContainText('Distort', { timeout: 30_000 });
  await expect(win.getByTestId('transform-box')).toHaveCount(0);
  await black(win, at(167, 133));
  await black(win, at(126, 91));
  await win.keyboard.press('ControlOrMeta+z');
  await white(win, at(167, 133));
  await black(win, at(140, 80));

  // Perspective: the bottom-right corner down 30 px takes the top-right one up 30 px.
  await menu(app, ['Edit', 'Transform', 'Perspective']);
  await expect(options).toContainText('Perspective');
  const se = await handle('se');
  await drag(se, [se[0], se[1] + 30]); // at 100 %, one document pixel is one CSS pixel
  await win.keyboard.press('Enter');
  await expect(history(win)).toContainText('Perspective', { timeout: 30_000 });
  await black(win, at(120, 110)); // the right end, taller: below and above where the bar was
  await black(win, at(120, 50));
  await white(win, at(40, 110)); // the left end stays as it was
  await close();
});

test(`[${target}] Image › Trim and Reveal All (FR-TRF-06)`, async () => {
  const { app, win, close } = await launch();
  await newDocument(win, 300, 200);
  const at = await docToPage(win, 300, 200);
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  await win.getByRole('toolbar', { name: 'Tool options' }).getByRole('slider', { name: 'Size' }).fill('20');
  await paintLine(win, at(40, 50), at(100, 50));
  await black(win, at(45, 50));

  // Trim based on the top-left (white) colour: the canvas shrinks to the bar.
  await menu(app, ['Image', 'Trim…']);
  const dialog = win.getByRole('dialog', { name: 'Trim' });
  await dialog.getByRole('radio', { name: 'Top left pixel colour' }).check();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(history(win)).toContainText('Trim', { timeout: 30_000 });
  await expect(footer(win)).toContainText(/\b[7-9]\d × [12]\d px/);
  await win.keyboard.press('ControlOrMeta+z');
  await expect(footer(win)).toContainText('300 × 200 px');

  // Move the bar 60 px off the left edge, then Reveal All brings it back by widening the canvas.
  await win.keyboard.press('v');
  for (let i = 0; i < 6; i++) await win.keyboard.press('Shift+ArrowLeft');
  await menu(app, ['Image', 'Reveal All']);
  await expect(history(win)).toContainText('Reveal All');
  await expect(footer(win)).toContainText(/3[23]\d × 200 px/);
  await close();
});
