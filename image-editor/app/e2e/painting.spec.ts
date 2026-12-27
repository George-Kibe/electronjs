import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { canvasPixel, docCanvas, launch, newProfile, paintLine, target, zoomField } from './app';

const W = 300;
const H = 200;

async function newDocument(win: Page): Promise<void> {
  await win.getByRole('spinbutton').nth(0).fill(String(W));
  await win.getByRole('spinbutton').nth(1).fill(String(H));
  await win.getByRole('button', { name: 'Create' }).click();
  await expect(win.locator('footer')).toContainText(/strokes RGBA/, { timeout: 15_000 });
  await expect(zoomField(win)).toHaveValue('100'); // a small document fits at 100 %
}

/** Page coordinates of the centre of document pixel (x, y). The document is centred at 100 % zoom. */
async function docToPage(win: Page): Promise<(x: number, y: number) => [number, number]> {
  const box = (await docCanvas(win).boundingBox())!;
  const ox = box.x + Math.round((box.width - W) / 2);
  const oy = box.y + Math.round((box.height - H) / 2);
  return (x, y) => [ox + x + 0.5, oy + y + 0.5];
}

/**
 * Page coordinates of document pixel centres after zooming from the fitted 100 % view to `zoom` around the
 * view centre (Ctrl+=). At zoom × devicePixelRatio ≥ 2 the canvas samples pixels unfiltered, so single
 * pixels can be checked exactly even on fractionally scaled displays.
 */
async function zoomedDocToPage(win: Page, zoom: number): Promise<(x: number, y: number) => [number, number]> {
  const box = (await docCanvas(win).boundingBox())!;
  const cx = box.width / 2 - Math.round((box.width - W) / 2); // document point at the view centre
  const cy = box.height / 2 - Math.round((box.height - H) / 2);
  return (x, y) => [
    box.x + box.width / 2 + (x + 0.5 - cx) * zoom,
    box.y + box.height / 2 + (y + 0.5 - cy) * zoom,
  ];
}

/** Counts light (holes in a textured stroke) and dark pixels in a page rectangle, from a real screenshot. */
async function tones(win: Page, x: number, y: number, width: number, height: number) {
  const png = await win.screenshot({ clip: { x, y, width, height }, scale: 'css' });
  const { data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let light = 0;
  let dark = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200) light++;
    if (data[i]! < 60 && data[i + 1]! < 60 && data[i + 2]! < 60) dark++;
  }
  return { light, dark };
}

async function drag(win: Page, from: [number, number], to: [number, number]): Promise<void> {
  await win.mouse.move(...from);
  await win.mouse.down();
  await win.mouse.move(...to, { steps: 12 });
  await win.mouse.up();
}

const fg = (win: Page, hex: string) => win.getByRole('button', { name: `Foreground colour ${hex}` });
const history = (win: Page) => win.getByRole('list', { name: 'History' });

test(`[${target}] painting: colour picker, swap/default, eyedropper, pencil and textured tips (FR-PNT-01/02/06/07)`, async () => {
  const { win, close } = await launch();
  await newDocument(win);
  const at = await docToPage(win);
  await win.getByRole('button', { name: 'New layer', exact: true }).click();

  // Choose red in the colour picker and paint with it.
  await win.getByRole('button', { name: /^Foreground colour/ }).click();
  const picker = win.getByRole('dialog', { name: 'Foreground colour' });
  const square = picker.getByRole('slider', { name: 'Saturation and brightness' });
  await square.press('Shift+ArrowUp');
  await square.press('ArrowRight');
  await expect(square).toHaveAttribute('aria-valuetext', 'Saturation 1 percent, brightness 10 percent');
  await picker.getByRole('textbox', { name: 'Hex' }).fill('FF0000');
  await expect(picker.getByRole('spinbutton', { name: 'Red' })).toHaveValue('255');
  await picker.getByRole('button', { name: 'OK' }).click();
  await expect(fg(win, '#FF0000')).toBeVisible();
  await paintLine(win, at(40, 50), at(260, 50));
  await expect.poll(() => canvasPixel(win, ...at(150, 50))).toEqual([255, 0, 0]);
  await expect(
    win.getByRole('group', { name: 'Recent colours' }).getByRole('button', { name: /#FF0000/ }),
  ).toBeVisible();

  // X swaps foreground and background; D restores black on white.
  await win.keyboard.press('x');
  await expect(fg(win, '#FFFFFF')).toBeVisible();
  await expect(win.getByRole('button', { name: 'Background colour #FF0000' })).toBeVisible();
  await win.keyboard.press('d');
  await expect(fg(win, '#000000')).toBeVisible();

  // Eyedropper (I) samples the stroke; Alt+click with the brush does the same.
  await win.keyboard.press('i');
  await win.mouse.click(...at(150, 50));
  await expect(fg(win, '#FF0000')).toBeVisible();
  await win.keyboard.press('d');
  await win.keyboard.press('b');
  await win.keyboard.down('Alt');
  await win.mouse.click(...at(150, 50));
  await win.keyboard.up('Alt');
  await expect(fg(win, '#FF0000')).toBeVisible();
  await expect(history(win)).not.toContainText(/Brush[\s\S]*Brush/); // sampling never painted

  // Pencil (Shift+B): a 1-px line with no anti-aliasing.
  await win.keyboard.press('d');
  await win.keyboard.press('Shift+B');
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  await expect(options).toContainText('Pencil');
  await paintLine(win, at(40, 120), at(260, 120));
  await expect(history(win)).toContainText('Pencil');
  // Type the zoom into the status bar (FR-NAV-01); it zooms around the view centre like Ctrl+=.
  await zoomField(win).fill('400');
  await zoomField(win).press('Enter');
  await expect(zoomField(win)).toHaveValue('400');
  const zoomed = await zoomedDocToPage(win, 4);
  for (const x of [100, 150, 200]) {
    await expect.poll(() => canvasPixel(win, ...zoomed(x, 120))).toEqual([0, 0, 0]);
    expect(await canvasPixel(win, ...zoomed(x, 119))).toEqual([255, 255, 255]);
    expect(await canvasPixel(win, ...zoomed(x, 121))).toEqual([255, 255, 255]);
  }
  await win.keyboard.press('ControlOrMeta+0');
  await expect(zoomField(win)).toHaveValue('100');

  // B keeps the group's current tool (the pencil); Shift+B switches back to the brush.
  await win.keyboard.press('b');
  await expect(options).toContainText('Pencil');
  await win.keyboard.press('Shift+B');
  await expect(options).toContainText('Brush');

  // Brush with the Chalk tip leaves paper texture showing inside the stroke.
  await options.getByRole('combobox', { name: 'Tip' }).selectOption('chalk');
  await options.getByRole('slider', { name: 'Size' }).fill('40');
  await paintLine(win, at(40, 165), at(260, 165));
  await win.mouse.move(5, 5); // keep the brush outline out of the measured area
  const [x0, y0] = at(80, 158);
  await expect.poll(async () => (await tones(win, x0, y0, 140, 14)).light).toBeGreaterThan(40);
  expect((await tones(win, x0, y0, 140, 14)).dark).toBeGreaterThan(300);
  await close();
});

test(`[${target}] move tool: drag, keep off-canvas pixels, nudge, align, lock and auto-select (FR-TRF-07)`, async () => {
  const { win, close } = await launch();
  await newDocument(win);
  const at = await docToPage(win);
  const black = (x: number, y: number) => expect.poll(() => canvasPixel(win, ...at(x, y))).toEqual([0, 0, 0]);
  const white = (x: number, y: number) =>
    expect.poll(() => canvasPixel(win, ...at(x, y))).toEqual([255, 255, 255]);

  // A crisp 20-px bar from x ≈ 90 to 210 on its own layer.
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  await win.keyboard.press('Shift+B');
  await win.getByRole('toolbar', { name: 'Tool options' }).getByRole('slider', { name: 'Size' }).fill('20');
  await paintLine(win, at(100, 100), at(200, 100));
  await black(150, 100);

  // Drag with the Move tool (V); undo puts it back.
  await win.keyboard.press('v');
  await drag(win, at(150, 100), at(190, 130));
  await expect(history(win)).toContainText('Move');
  await white(150, 100);
  await black(190, 130);
  await win.keyboard.press('ControlOrMeta+z');
  await black(150, 100);

  // Pixels dragged off the canvas are kept: dragging back restores them.
  await drag(win, at(150, 100), at(0, 100));
  await white(150, 100);
  await drag(win, at(30, 100), at(180, 100));
  await black(100, 100);
  await black(200, 100);

  // Arrow keys nudge (Shift = 10 px); quick nudges are one undo step.
  await win.keyboard.press('Shift+ArrowRight');
  await win.keyboard.press('Shift+ArrowRight');
  await win.keyboard.press('ArrowRight');
  await expect(history(win).getByText('Nudge')).toHaveCount(1);
  await black(225, 100);

  // Align to the canvas's left edge.
  await win.getByRole('button', { name: 'Align left edges' }).click();
  await expect(history(win)).toContainText('Align');
  await black(2, 100);
  await white(130, 100);

  // A position-locked layer refuses to move, with an explanation.
  await win.getByRole('button', { name: 'Lock position' }).click();
  await drag(win, at(30, 100), at(60, 100));
  await expect(win.getByRole('status').filter({ hasText: 'This layer is locked.' })).toBeVisible();
  await win.getByRole('button', { name: 'Lock position' }).click();

  // Auto-select picks the layer under the pointer.
  await win.getByRole('button', { name: 'New layer', exact: true }).click();
  await expect(win.getByRole('row', { name: /Layer 2/ })).toHaveAttribute('aria-selected', 'true');
  await win.getByRole('checkbox', { name: 'Auto-select' }).check();
  await drag(win, at(30, 100), at(30, 150));
  await expect(win.getByRole('row', { name: /Layer 1/ })).toHaveAttribute('aria-selected', 'true');
  await black(30, 150);
  await close();
});

test(`[${target}] paint bucket: fills the area of similar colour, inside the selection, as one step (FR-PNT-03)`, async () => {
  const { win, close } = await launch();
  await newDocument(win);
  const at = await docToPage(win);
  // A black wall from top to bottom of the white background.
  await win.getByRole('toolbar', { name: 'Tool options' }).getByRole('slider', { name: 'Size' }).fill('12');
  await paintLine(win, at(150, 0), at(150, 199));
  await expect.poll(() => canvasPixel(win, ...at(150, 100))).toEqual([0, 0, 0]);

  await win.getByRole('button', { name: /^Foreground colour/ }).click();
  const picker = win.getByRole('dialog', { name: 'Foreground colour' });
  await picker.getByRole('textbox', { name: 'Hex' }).fill('FF0000');
  await picker.getByRole('button', { name: 'OK' }).click();

  // G, then a click left of the wall: the left side fills, the wall stops it.
  await win.keyboard.press('g');
  await expect(win.getByRole('toolbar', { name: 'Tool options' })).toContainText('Paint Bucket');
  await win.mouse.click(...at(40, 100));
  await expect(history(win)).toContainText('Paint Bucket', { timeout: 15_000 });
  await expect.poll(() => canvasPixel(win, ...at(40, 100))).toEqual([255, 0, 0]);
  await expect.poll(() => canvasPixel(win, ...at(5, 195))).toEqual([255, 0, 0]);
  expect(await canvasPixel(win, ...at(250, 100))).toEqual([255, 255, 255]);
  expect(await canvasPixel(win, ...at(150, 100))).toEqual([0, 0, 0]);
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => canvasPixel(win, ...at(40, 100))).toEqual([255, 255, 255]);

  // With a selection, only the selected part of the area fills.
  await win.keyboard.press('m');
  await win.mouse.move(...at(200, 50));
  await win.mouse.down();
  await win.mouse.move(...at(260, 150), { steps: 8 });
  await win.mouse.up();
  await win.keyboard.press('g');
  await win.mouse.click(...at(230, 100));
  await expect(history(win).getByRole('button', { name: 'Paint Bucket' })).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect.poll(() => canvasPixel(win, ...at(230, 100))).toEqual([255, 0, 0]);
  expect(await canvasPixel(win, ...at(285, 100))).toEqual([255, 255, 255]);
  expect(await canvasPixel(win, ...at(230, 170))).toEqual([255, 255, 255]);
  await close();
});

test(`[${target}] gradient: drag a linear or radial gradient onto the layer, one undo step (FR-PNT-04)`, async () => {
  const { win, close } = await launch();
  await newDocument(win);
  const at = await docToPage(win);
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  // G is the Paint Bucket at first; Shift+G switches to the Gradient.
  await win.keyboard.press('g');
  await win.keyboard.press('Shift+g');
  await expect(options).toContainText('Gradient');
  await options.getByRole('button', { name: 'Smooth the banding of slow gradients' }).click(); // dither off

  // Foreground (black) to background (white), left to right.
  await drag(win, at(0, 100), at(299, 100));
  await expect(history(win)).toContainText('Gradient', { timeout: 15_000 });
  // The screenshot is colour-managed to the display (ADR-0004), which bends levels between black, mid-grey
  // and white on some systems: check the ends, the middle and that it rises across.
  await expect.poll(async () => (await canvasPixel(win, ...at(5, 50)))[0]).toBeLessThan(25);
  const row = await Promise.all(
    [5, 75, 150, 225, 295].map(async (x) => (await canvasPixel(win, ...at(x, 50)))[0]),
  );
  for (let i = 1; i < row.length; i++) expect(row[i]).toBeGreaterThan(row[i - 1]!);
  expect(Math.abs(row[2]! - 128)).toBeLessThanOrEqual(4);
  expect(row[4]).toBeGreaterThan(235);
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => canvasPixel(win, ...at(2, 50))).toEqual([255, 255, 255]);

  // Radial from the centre: black there, white from the radius out.
  await options.getByRole('button', { name: 'Radial gradient' }).click();
  await drag(win, at(150, 100), at(150, 180));
  await expect
    .poll(async () => (await canvasPixel(win, ...at(150, 100)))[0], { timeout: 15_000 })
    .toBeLessThan(25);
  expect((await canvasPixel(win, ...at(150, 140)))[0]).toBeGreaterThan(100); // half way out
  expect(await canvasPixel(win, ...at(10, 10))).toEqual([255, 255, 255]);
  await close();
});

test(`[${target}] gradient editor: add a colour, save the gradient, paint with it, find it again after a restart (FR-PNT-04)`, async () => {
  const profile = newProfile();
  let { win, close } = await launch([], profile);
  await newDocument(win);
  const at = await docToPage(win);
  const chooseGradientTool = async () => {
    await win.keyboard.press('g');
    await win.keyboard.press('Shift+g');
  };
  const options = () => win.getByRole('toolbar', { name: 'Tool options' });
  const colours = () => options().getByRole('combobox', { name: 'Colours' });
  const editor = () => win.getByRole('dialog', { name: 'Edit Gradient' });
  const stops = () => editor().getByRole('slider', { name: /^Colour stop/ });
  await chooseGradientTool();
  await options().getByRole('button', { name: 'Edit Gradient…' }).click();

  // Starts from the gradient in use: black to white. A stop between them, half way, made red.
  await expect(stops()).toHaveCount(2);
  await editor().getByRole('button', { name: 'Add Stop' }).click();
  await expect(stops()).toHaveCount(3);
  await expect(stops().nth(1)).toHaveAttribute('aria-valuenow', '50');
  await editor().getByLabel('Stop colour').fill('#ff0000');
  await expect(stops().nth(1)).toHaveAttribute('aria-valuetext', '50 %, #FF0000, opacity 100 %');
  // The keyboard moves a stop, and removes it; the pointer adds one where the bar is clicked.
  await stops().nth(1).press('Shift+ArrowRight');
  await expect(stops().nth(1)).toHaveAttribute('aria-valuenow', '60');
  await stops().nth(1).press('Shift+ArrowLeft');
  await expect(stops().nth(1)).toHaveAttribute('aria-valuenow', '50');
  const bar = (await editor().getByTitle('Click to add a colour').boundingBox())!;
  await win.mouse.click(bar.x + bar.width * 0.25, bar.y + bar.height / 2);
  await expect(stops()).toHaveCount(4);
  await expect(stops().nth(1)).toHaveAttribute('aria-valuenow', '25');
  await stops().nth(1).press('Delete');
  await expect(stops()).toHaveCount(3);

  // It needs a name; saving chooses it for the tool.
  const save = editor().getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled();
  await editor().getByLabel('Gradient name').fill('Sunset');
  await save.click();
  await expect(editor()).toHaveCount(0);
  await expect(colours().locator('option:checked')).toHaveText('Sunset');
  await drag(win, at(0, 100), at(299, 100));
  await expect(history(win)).toContainText('Gradient', { timeout: 15_000 });
  await expect
    .poll(async () => {
      const [r, g, b] = await canvasPixel(win, ...at(150, 50));
      return r! > 200 && g! < 60 && b! < 60;
    })
    .toBe(true);
  await close();

  // The next start still has it; deleting it goes back to the colours of the preset.
  ({ win, close } = await launch([], profile));
  await newDocument(win);
  await chooseGradientTool();
  await colours().selectOption({ label: 'Sunset' });
  await options().getByRole('button', { name: 'Edit Gradient…' }).click();
  await expect(editor().getByLabel('Gradient name')).toHaveValue('Sunset');
  await expect(stops()).toHaveCount(3);
  await editor().getByRole('button', { name: 'Delete Gradient' }).click();
  await expect(editor()).toHaveCount(0);
  await expect(colours().locator('option', { hasText: 'Sunset' })).toHaveCount(0);
  await close();
});

test(`[${target}] clone stamp: Alt-click a source, paint a copy of it elsewhere, aligned (FR-PNT-05)`, async () => {
  const { win, close } = await launch();
  await newDocument(win);
  const at = await docToPage(win);
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  // A red line to clone.
  await win.getByRole('button', { name: /^Foreground colour/ }).click();
  const picker = win.getByRole('dialog', { name: 'Foreground colour' });
  await picker.getByRole('textbox', { name: 'Hex' }).fill('FF0000');
  await picker.getByRole('button', { name: 'OK' }).click();
  await options.getByRole('slider', { name: 'Size' }).fill('12');
  await paintLine(win, at(30, 50), at(70, 50));
  await expect.poll(() => canvasPixel(win, ...at(50, 50))).toEqual([255, 0, 0]);

  await win.keyboard.press('s');
  await expect(options).toContainText('Clone Stamp');
  await options.getByRole('slider', { name: 'Size' }).fill('12');
  await win.mouse.click(...at(200, 150));
  await expect(
    win.getByRole('status').filter({ hasText: 'Alt-click where to clone from first.' }),
  ).toBeVisible();

  // Alt-click the line's middle, then paint 100 px down and 150 px right: the line's right half appears.
  await win.keyboard.down('Alt');
  await win.mouse.click(...at(50, 50));
  await win.keyboard.up('Alt');
  await paintLine(win, at(200, 150), at(240, 150));
  await win.mouse.move(...at(10, 190)); // the brush outline follows the pointer: keep it off the pixels read
  await expect(history(win)).toContainText('Clone Stamp');
  await expect.poll(() => canvasPixel(win, ...at(210, 150))).toEqual([255, 0, 0]); // from (60, 50)
  expect(await canvasPixel(win, ...at(235, 150))).toEqual([255, 255, 255]); // from (85, 50): white
  expect(await canvasPixel(win, ...at(210, 120))).toEqual([255, 255, 255]); // outside the brush
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => canvasPixel(win, ...at(210, 150))).toEqual([255, 255, 255]);
  await close();
});

test(`[${target}] brush blend modes: Multiply and Screen blend the colour with the pixels painted on (FR-PNT-10)`, async () => {
  const { win, close } = await launch();
  await newDocument(win);
  const at = await docToPage(win);
  const options = win.getByRole('toolbar', { name: 'Tool options' });
  const colour = async (hex: string) => {
    await win.getByRole('button', { name: /^Foreground colour/ }).click();
    const picker = win.getByRole('dialog', { name: 'Foreground colour' });
    await picker.getByRole('textbox', { name: 'Hex' }).fill(hex);
    await picker.getByRole('button', { name: 'OK' }).click();
  };
  await options.getByRole('slider', { name: 'Size' }).fill('20');
  await colour('FF0000');
  await paintLine(win, at(20, 100), at(280, 100));

  // Blue in Multiply across the red: red × blue is black; on white it stays blue.
  await colour('0000FF');
  await options.getByRole('combobox', { name: 'Mode' }).selectOption('multiply');
  await paintLine(win, at(100, 20), at(100, 180));
  // Screen: red and blue make magenta; blue screened on white is white.
  await options.getByRole('combobox', { name: 'Mode' }).selectOption('screen');
  await paintLine(win, at(200, 20), at(200, 180));
  await win.mouse.move(...at(10, 190)); // keep the brush outline off the pixels read

  await expect(history(win).getByRole('button', { name: 'Brush' })).toHaveCount(3);
  await expect.poll(() => canvasPixel(win, ...at(100, 100))).toEqual([0, 0, 0]);
  expect(await canvasPixel(win, ...at(100, 40))).toEqual([0, 0, 255]);
  expect(await canvasPixel(win, ...at(200, 100))).toEqual([255, 0, 255]);
  expect(await canvasPixel(win, ...at(200, 40))).toEqual([255, 255, 255]);
  await close();
});
