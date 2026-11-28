// Writes the synthetic PSD fixtures in this folder with ag-psd's own writer (docs/07 §5: no third-party
// artwork). Run from image-editor/app: `node test/fixtures/psd/make-fixtures.mjs`. The files are committed;
// regenerate only to add a case, and say so in the README.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';

const require = createRequire(import.meta.url);
const { initializeCanvas, writePsd } = require('ag-psd');

initializeCanvas(
  () => {
    throw new Error('no canvas needed');
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
);

const dir = import.meta.dirname;

/** A w × h image from f(x, y) → [r, g, b, a]. */
function image(w, h, f) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
}
const solid = (w, h, c) => image(w, h, () => c);
const px = (value) => ({ units: 'Pixels', value });

const W = 128;
const H = 96;

/** Composite: what the layers look like, roughly (readers here ignore it for layered files). */
const composite = image(W, H, (x, y) => [255 - x, 255 - y, 255, 255]);

const layered = {
  width: W,
  height: H,
  imageData: composite,
  imageResources: {
    resolutionInfo: {
      horizontalResolution: 300,
      horizontalResolutionUnit: 'PPI',
      widthUnit: 'Inches',
      verticalResolution: 300,
      verticalResolutionUnit: 'PPI',
      heightUnit: 'Inches',
    },
    globalAngle: 90,
    gridAndGuidesInformation: {
      guides: [
        { location: 32, direction: 'vertical' },
        { location: 48, direction: 'horizontal' },
      ],
    },
  },
  // ag-psd lists layers top → bottom.
  children: [
    {
      name: 'Rotated text',
      top: 70,
      left: 70,
      imageData: solid(20, 10, [0, 0, 0, 255]),
      text: {
        text: 'Tilted',
        transform: [0.866, 0.5, -0.5, 0.866, 70, 80],
        style: { font: { name: 'ArialMT' }, fontSize: 10, fillColor: { r: 0, g: 0, b: 0 } },
      },
    },
    {
      name: 'Box',
      top: 50,
      left: 60,
      imageData: solid(50, 20, [20, 20, 20, 255]),
      text: {
        text: 'Two\rlines',
        transform: [2, 0, 0, 2, 60, 50],
        shapeType: 'box',
        boxBounds: [0, 0, 30, 12],
        style: { font: { name: 'Georgia-Italic' }, fontSize: 8, fillColor: { r: 0, g: 0, b: 255 }, tracking: 50 },
        paragraphStyle: { justification: 'center' },
      },
    },
    {
      name: 'Hello',
      top: 6,
      left: 60,
      imageData: solid(60, 20, [0, 0, 0, 255]),
      text: {
        text: 'Hello world',
        transform: [1, 0, 0, 1, 60, 24],
        style: {
          font: { name: 'ArialMT' },
          fontSize: 20,
          fillColor: { r: 0, g: 0, b: 0 },
          autoLeading: false,
          leading: 30,
        },
        styleRuns: [
          { length: 6, style: {} },
          { length: 5, style: { font: { name: 'Arial-BoldMT' }, fillColor: { r: 255, g: 0, b: 0 }, underline: true } },
        ],
      },
    },
    { name: 'Gradient Map 1', adjustment: { type: 'gradient map', gradientType: 'solid', colorStops: [], opacityStops: [] } },
    {
      name: 'Curves 1',
      opacity: 0.5,
      adjustment: {
        type: 'curves',
        channels: [
          [
            { input: 0, output: 0 },
            { input: 128, output: 160 },
            { input: 255, output: 255 },
          ],
        ],
      },
    },
    {
      name: 'Levels 1',
      adjustment: {
        type: 'levels',
        channels: [{ shadowInput: 10, highlightInput: 240, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1.2 }],
      },
    },
    {
      name: 'Isolated',
      opacity: 0.75,
      blendMode: 'screen',
      opened: true,
      children: [
        {
          name: 'Green',
          top: 60,
          left: 10,
          protected: { position: true },
          imageData: solid(30, 20, [0, 200, 0, 255]),
          effects: {
            dropShadow: [
              {
                enabled: true,
                useGlobalLight: true,
                angle: 30,
                distance: px(6),
                size: px(4),
                choke: px(25),
                color: { r: 10, g: 0, b: 40 },
                opacity: 0.6,
                blendMode: 'multiply',
              },
            ],
            stroke: [
              { enabled: true, size: px(3), position: 'inside', fillType: 'color', color: { r: 255, g: 255, b: 0 }, opacity: 1, blendMode: 'normal' },
            ],
            innerShadow: [{ enabled: true, size: px(2), distance: px(2), angle: 90, color: { r: 0, g: 0, b: 0 }, opacity: 0.5, blendMode: 'multiply' }],
          },
        },
      ],
    },
    {
      name: 'Group',
      blendMode: 'pass through',
      opened: false,
      children: [
        { name: 'Clipped', top: 0, left: 0, clipping: true, blendMode: 'vivid light', imageData: solid(W, H, [0, 0, 255, 128]) },
        {
          name: 'Red',
          top: 10,
          left: 10,
          opacity: 0.5,
          fillOpacity: 0.8,
          blendMode: 'multiply',
          imageData: solid(40, 30, [255, 0, 0, 255]),
          mask: { top: 10, left: 10, defaultColor: 0, imageData: image(40, 30, (x) => [x * 6, x * 6, x * 6, 255]) },
        },
      ],
    },
    { name: 'Hidden', hidden: true, top: 0, left: 0, imageData: solid(8, 8, [255, 0, 255, 255]) },
    { name: 'Background', top: 0, left: 0, imageData: solid(W, H, [255, 255, 255, 255]) },
  ],
};

const flat = { width: 64, height: 48, imageData: image(64, 48, (x, y) => [x * 4, y * 5, 128, 255]) };

/** One point text in a CSS generic family (as this app writes its default text): editable on every OS. */
const text = {
  width: 200,
  height: 80,
  imageData: solid(200, 80, [255, 255, 255, 255]),
  children: [
    {
      name: 'Hello',
      top: 20,
      left: 20,
      imageData: solid(80, 30, [0, 0, 0, 255]),
      text: {
        text: 'Hello',
        transform: [1, 0, 0, 1, 20, 45],
        style: { font: { name: 'sans-serif' }, fontSize: 32, fillColor: { r: 0, g: 0, b: 0 } },
      },
    },
    { name: 'Background', top: 0, left: 0, imageData: solid(200, 80, [255, 255, 255, 255]) },
  ],
};

const files = { 'layered.psd': layered, 'flat.psd': flat, 'text.psd': text };
for (const [name, psd] of Object.entries(files)) {
  const bytes = writePsd(psd, { invalidateTextLayers: false });
  writeFileSync(join(dir, name), new Uint8Array(bytes));
  process.stdout.write(`${name}: ${bytes.byteLength} bytes\n`);
}
