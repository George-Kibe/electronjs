import { describe, expect, it, vi } from 'vitest';
import {
  accumulateDabs,
  applyMaskStroke,
  applySelectionStroke,
  applyStroke,
  DabGenerator,
  DEFAULT_BRUSH,
  type BrushSettings,
  type Dab,
} from '../brush/brush';
import { IMPLEMENTED_BLEND_MODES } from '../doc/blend';
import {
  createAdjustmentLayer,
  createGroupLayer,
  createRasterLayer,
  Document,
  type Layer,
} from '../doc/document';
import { defaultAdjustment, type Adjustment } from '../ops/adjust';
import { compositePixel, liveLayers } from '../doc/flatten';
import { layerEffects } from '../doc/effects-cache';
import { ellipseMask, maskTile, rectMask, type Mask } from '../doc/selection';
import { translateLayer } from '../doc/translate';
import { Editor } from '../editor';
import { Viewport } from '../render/viewport';
import { reduceTile } from '../tiles/reduce';
import { createTile, TILE_SIZE, TileGrid, tileKey, type Tile } from '../tiles/tile';
import { tileRange } from '@shared/iep-schema';
import { affineGrid, homographyFromQuads, sourceOver, type Transform2D } from '../ops/affine';
import { floatingPreview, liftedId, splitBySelection } from '../doc/float';
import { contentBounds } from '../ops/canvas';
import { runOpsJob } from '../ops/jobs';
import { Compositor, type TransformPreview } from './compositor';
import { StrokeBuffer } from './stroke-buffer';
import { textureBytes, TextureCache } from './texture-cache';

function context(width: number, height: number): WebGL2RenderingContext {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
  });
  if (!gl) throw new Error('WebGL2 unavailable');
  return gl;
}

function editorCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:400px;height:300px;display:block';
  document.body.append(canvas);
  return canvas;
}

const dabs: Dab[] = [
  { x: 100.3, y: 90.7, radius: 40, alpha: 0.6 },
  { x: 130, y: 110, radius: 25.5, alpha: 0.9 },
  { x: 250, y: 250, radius: 12, alpha: 1 }, // crosses into neighbouring tiles
];

describe('GPU conformance (shader vs CPU reference, docs/07 §1)', () => {
  it.each([
    ['rgba16f', 0],
    ['rgba16f', 0.5],
    ['rgba16f', 1],
    ['rgba8', 0.5],
  ] as const)('dab shader (%s) matches accumulateDabs at hardness %s', (format, hardness) => {
    const gl = context(4, 4);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad, format);
    expect(stroke.format).toBe(format);
    stroke.hardness = hardness;
    const keys = stroke.addDabs(dabs, 600, 600);
    expect(keys.sort()).toEqual(['0,0', '0,1', '1,0', '1,1']);
    for (const key of keys) {
      const [tx, ty] = key.split(',').map(Number) as [number, number];
      const cpu = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cpu, tx, ty, dabs, hardness);
      const gpu = stroke.readCoverage(key);
      let maxErr = 0;
      for (let i = 0; i < cpu.length; i++) maxErr = Math.max(maxErr, Math.abs(cpu[i]! - gpu[i]!));
      expect(maxErr, `tile ${key}`).toBeLessThan(format === 'rgba8' ? 2.5 / 255 : 2e-3);
    }
  });

  it.each([
    'normal',
    'multiply',
    'screen',
    'overlay',
    'difference',
    'color-dodge',
    'hue',
    'luminosity',
    'dissolve',
  ] as const)(
    'live preview composite matches the CPU commit + composite within ±2/255 (%s brush, FR-PNT-10)',
    (blendMode) => {
      const size = 300;
      const gl = context(size, size);
      const compositor = new Compositor(gl);
      const stroke = new StrokeBuffer(gl, compositor.quad);
      const settings: BrushSettings = {
        ...DEFAULT_BRUSH,
        color: [200, 30, 60],
        opacity: 0.7,
        hardness: 0.6,
        mode: 'paint',
        blendMode,
      };
      stroke.hardness = settings.hardness;

      // White background + a semi-transparent layer with a gradient, painted with the preview on top.
      const doc = new Document(
        size,
        size,
        createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      );
      const rgba = new Uint8ClampedArray(size * size * 4);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
          rgba.set([x % 256, y % 256, 128, 40 + ((x + y) % 200)], (y * size + x) * 4);
      const layer = createRasterLayer('paint', TileGrid.fromRgba(size, size, rgba));
      layer.opacity = 0.8;
      doc.layers.push(layer);
      stroke.addDabs(dabs, size, size);

      const viewport = new Viewport(); // zoom 1, pan 0 → 1 document px = 1 device px
      compositor.render(
        doc,
        viewport,
        { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
        {
          buffer: stroke,
          layerId: layer.id,
          settings,
          preserveAlpha: false,
        },
      );
      const pixels = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

      // CPU: commit the same stroke, then composite.
      for (const key of stroke.keys()) {
        const [tileX, tileY] = key.split(',').map(Number) as [number, number];
        const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
        accumulateDabs(cov, tileX, tileY, dabs, settings.hardness);
        layer.tiles.set(
          key,
          applyStroke(layer.tiles.get(key), cov, settings, { tileX, tileY, docWidth: size, docHeight: size }),
        );
      }
      let maxErr = 0;
      for (let y = 0; y < size; y += 3) {
        for (let x = 0; x < size; x += 3) {
          const expected = compositePixel(liveLayers(doc.layers), x, y);
          const i = ((size - 1 - y) * size + x) * 4; // readPixels rows are bottom-up
          for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pixels[i + c]! - expected[c]!));
        }
      }
      expect(maxErr).toBeLessThanOrEqual(2);
    },
  );
});

/**
 * Renders `doc` at zoom 1 and returns the largest per-channel difference from the CPU compositor, split into
 * opaque pixels (T-BLD-01: ±2/255) and translucent ones, which the canvas shows over the checkerboard: there
 * the 8-bit straight rounding of the CPU reference adds up to ~1/255 more.
 */
function maxCompositeError(
  doc: Document,
  format?: 'rgba16f' | 'rgba8',
): { opaque: number; translucent: number; p99: number } {
  const { width: w, height: h } = doc;
  const gl = context(w, h);
  const compositor = new Compositor(gl);
  const stroke = new StrokeBuffer(gl, compositor.quad);
  compositor.targetFormat = format ?? stroke.format;
  // Twice: the second frame draws into the buffers that the first one read from.
  for (let frame = 0; frame < 2; frame++)
    compositor.render(
      doc,
      new Viewport(),
      { cssWidth: w, cssHeight: h, width: w, height: h, dpr: 1 },
      undefined,
      undefined,
      { effects: layerEffects }, // layer styles as the CPU reference computes them (FR-LAY-07)
    );
  expect(gl.getError()).toBe(gl.NO_ERROR); // WebGL leaves out a draw it finds fault with
  const pixels = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const err = { opaque: 0, translucent: 0 };
  const all: number[] = [];
  for (let y = 1; y < h; y += 5) {
    for (let x = 2; x < w; x += 5) {
      const [r, g, b, a] = compositePixel(liveLayers(doc.layers), x, y);
      const row = h - 1 - y; // readPixels rows are bottom-up
      // The canvas shows the composite over the checkerboard (checker.frag: 8 px cells, 0.8 / 1.0 grey).
      const light = (Math.floor((x + 0.5) / 8) + Math.floor((row + 0.5) / 8)) % 2 === 1;
      const under = (light ? 1 : 0.8) * 255 * (1 - a / 255);
      const shown = [r, g, b].map((v) => (v * a) / 255 + under);
      const i = (row * w + x) * 4;
      const key = a === 255 ? 'opaque' : 'translucent';
      for (let c = 0; c < 3; c++) {
        const e = Math.abs(pixels[i + c]! - shown[c]!);
        err[key] = Math.max(err[key], e);
        all.push(e);
      }
    }
  }
  all.sort((p, q) => p - q);
  return { ...err, p99: all[Math.floor(all.length * 0.99)] ?? 0 };
}

function expectClose(doc: Document): void {
  const { opaque, translucent } = maxCompositeError(doc);
  expect(opaque).toBeLessThanOrEqual(2);
  expect(translucent).toBeLessThanOrEqual(3);
}

/** Opaque colourful backdrop and a semi-transparent gradient to blend onto it. */
function gradients(size: number): { backdrop: Uint8ClampedArray; source: Uint8ClampedArray } {
  const backdrop = new Uint8ClampedArray(size * size * 4);
  const source = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      backdrop.set([(x * 255) / size, (y * 255) / size, 128, y < size / 6 ? 90 : 255], i);
      source.set([255 - (y * 255) / size, 60, (x * 255) / size, 40 + ((x * 3 + y) % 215)], i);
    }
  }
  return { backdrop, source };
}

describe('blend modes and groups: GPU vs CPU (T-BLD-01, all 18 modes)', () => {
  const size = 120;
  const { backdrop, source } = gradients(size);

  /**
   * Modes that amplify small input differences: the GPU's 8-bit premultiplied tiles (a pixel of alpha α carries
   * its colour to about ±0.5/α levels) and its RGBA16F backdrop (±0.0005 near 1). Dissolve shows translucent
   * pixels at full strength, Color Burn and Dodge divide by Cs or 1 − Cs, and Hue and Saturation stretch a
   * near-grey colour. For them T-BLD-01 holds for 99 % of the samples (±2/255 with opaque sources, within the
   * 8-bit premultiplied quantization with translucent ones), and no sample is more than 16 levels off.
   */
  const AMPLIFYING = ['dissolve', 'color-burn', 'color-dodge', 'hue', 'saturation'] as const;

  it.each(IMPLEMENTED_BLEND_MODES.flatMap((mode) => [0.3, 1].map((opacity) => [mode, opacity] as const)))(
    '%s at opacity %s',
    (mode, opacity) => {
      const doc = new Document(size, size, [
        createRasterLayer('bg', TileGrid.fromRgba(size, size, backdrop)),
        createRasterLayer('top', TileGrid.fromRgba(size, size, source), { blendMode: mode, opacity }),
      ]);
      if (!(AMPLIFYING as readonly string[]).includes(mode)) return expectClose(doc);
      // The source's alpha goes down to 40/255: its colour is only known to 0.5 / (40/255) ≈ 3.2 levels.
      const { opaque, translucent, p99 } = maxCompositeError(doc);
      expect(p99).toBeLessThanOrEqual(4);
      expect(Math.max(opaque, translucent)).toBeLessThanOrEqual(16);
    },
  );

  it.each(AMPLIFYING.flatMap((mode) => [0.3, 1].map((opacity) => [mode, opacity] as const)))(
    '%s at opacity %s, opaque source',
    (mode, opacity) => {
      const opaque = source.map((v, i) => (i % 4 === 3 ? 255 : v));
      const doc = new Document(size, size, [
        createRasterLayer('bg', TileGrid.fromRgba(size, size, backdrop)),
        createRasterLayer('top', TileGrid.fromRgba(size, size, opaque), { blendMode: mode, opacity }),
      ]);
      const { opaque: o, translucent, p99 } = maxCompositeError(doc);
      expect(p99).toBeLessThanOrEqual(2);
      expect(Math.max(o, translucent)).toBeLessThanOrEqual(16);
    },
  );

  it.each(IMPLEMENTED_BLEND_MODES)('%s through a layer mask', (mode) => {
    const ramp = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) ramp[(y * 256 + x) * 4 + 3] = x * 2;
    const grid = new TileGrid();
    grid.set('0,0', createTile(ramp));
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.fromRgba(size, size, backdrop)),
      createRasterLayer('top', TileGrid.fromRgba(size, size, source), {
        blendMode: mode,
        mask: { grid, background: 255, enabled: true, linked: true },
      }),
    ]);
    if (!(AMPLIFYING as readonly string[]).includes(mode)) return expectClose(doc);
    const { opaque, translucent, p99 } = maxCompositeError(doc);
    expect(p99).toBeLessThanOrEqual(4);
    expect(Math.max(opaque, translucent)).toBeLessThanOrEqual(16);
  });

  it.each([
    ['pass-through', true, 'normal', 1],
    ['isolated multiply group at 60 %', false, 'multiply', 0.6],
    ['pass-through group at 50 % (composited isolated)', true, 'normal', 0.5],
  ] as const)('%s', (_name, passThrough, mode, opacity) => {
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.fromRgba(size, size, backdrop)),
      createGroupLayer(
        'g',
        [
          createRasterLayer('a', TileGrid.fromRgba(size, size, source), { blendMode: 'screen' }),
          createRasterLayer('b', TileGrid.filled(size, size, [200, 40, 40, 160]), { blendMode: 'overlay' }),
        ],
        { passThrough, blendMode: mode, opacity },
      ),
    ]);
    expectClose(doc);
  });

  it('a group after a blended layer shows its layers', () => {
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.fromRgba(size, size, backdrop)),
      createRasterLayer('m', TileGrid.fromRgba(size, size, source), { blendMode: 'multiply' }),
      createGroupLayer('g', [createRasterLayer('n', TileGrid.fromRgba(size, size, source))], {
        passThrough: false,
      }),
    ]);
    expectClose(doc);
  });

  it('a stroke on an empty layer shows while it is painted', () => {
    const doc = new Document(size, size, [createRasterLayer('empty', new TileGrid())]);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const buffer = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = buffer.format;
    const settings: BrushSettings = { ...DEFAULT_BRUSH, color: [200, 0, 0], opacity: 1, hardness: 1 };
    buffer.hardness = 1;
    const pixel = new Uint8Array(4);
    for (const x of [30, 60, 90]) {
      buffer.addDabs([{ x, y: 60, radius: 20, alpha: 1 }], size, size);
      compositor.render(
        doc,
        new Viewport(),
        { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
        { buffer, layerId: doc.layers[0]!.id, settings, preserveAlpha: false },
      );
      gl.readPixels(x, size - 1 - 60, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      expect([...pixel]).toEqual([200, 0, 0, 255]);
    }
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it('transparency-lock preview keeps alpha exactly like the CPU commit', () => {
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      createRasterLayer('p', TileGrid.fromRgba(size, size, source)),
    ]);
    const layer = doc.raster(doc.layers[1]!.id);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    const settings: BrushSettings = {
      ...DEFAULT_BRUSH,
      color: [0, 200, 0],
      opacity: 0.8,
      hardness: 1,
      mode: 'paint',
    };
    stroke.hardness = 1;
    const lockDabs: Dab[] = [{ x: 60, y: 60, radius: 40, alpha: 1 }];
    stroke.addDabs(lockDabs, size, size);
    compositor.render(
      doc,
      new Viewport(),
      { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
      {
        buffer: stroke,
        layerId: layer.id,
        settings,
        preserveAlpha: true,
      },
    );
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    for (const key of stroke.keys()) {
      const [tileX, tileY] = key.split(',').map(Number) as [number, number];
      const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cov, tileX, tileY, lockDabs, 1);
      const before = layer.tiles.get(key);
      const after = applyStroke(
        before,
        cov,
        settings,
        { tileX, tileY, docWidth: size, docHeight: size },
        true,
      );
      for (let i = 3; i < 256 * 256 * 4; i += 4) expect(after?.data[i]).toBe(before?.data[i]); // alpha kept
      layer.tiles.set(key, after);
    }
    let maxErr = 0;
    for (let y = 30; y < 90; y += 3) {
      for (let x = 30; x < 90; x += 3) {
        const expected = compositePixel(liveLayers(doc.layers), x, y);
        const i = ((size - 1 - y) * size + x) * 4;
        for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pixels[i + c]! - expected[c]!));
      }
    }
    expect(maxErr).toBeLessThanOrEqual(2);
  });
});

describe('selection clips painting: GPU preview vs CPU commit (FR-SEL-06)', () => {
  it('a stroke across a soft-edged selection previews exactly as it commits', () => {
    const size = 300; // two tiles across: one full, one partial, one outside the selection
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      createRasterLayer('p'),
    ]);
    const layer = doc.raster(doc.layers[1]!.id);
    const selection = ellipseMask({ x0: 20.5, y0: 20.5, x1: 240.5, y1: 200.5 }, size, size);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    const settings: BrushSettings = {
      ...DEFAULT_BRUSH,
      color: [200, 0, 40],
      opacity: 1,
      hardness: 1,
      mode: 'paint',
    };
    stroke.hardness = 1;
    const strokeDabs: Dab[] = [10, 70, 130, 190, 250, 290].map((x) => ({ x, y: 110, radius: 30, alpha: 1 }));
    stroke.addDabs(strokeDabs, size, size);
    compositor.render(
      doc,
      new Viewport(),
      { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
      { buffer: stroke, layerId: layer.id, settings, preserveAlpha: false, selection },
    );
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    // The CPU commit, as Editor.commitStroke does it.
    for (const key of stroke.keys()) {
      const mask = selection.tile(key);
      if (!mask) continue;
      const [tileX, tileY] = key.split(',').map(Number) as [number, number];
      const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cov, tileX, tileY, strokeDabs, 1);
      if (!mask.full) for (let i = 0; i < cov.length; i++) cov[i]! *= mask.data[i]! / 255;
      layer.tiles.set(
        key,
        applyStroke(layer.tiles.get(key), cov, settings, { tileX, tileY, docWidth: size, docHeight: size }),
      );
    }
    let maxErr = 0;
    let painted = 0;
    for (let x = 0; x < size; x += 2) {
      const y = 110;
      const expected = compositePixel(liveLayers(doc.layers), x, y);
      const i = ((size - 1 - y) * size + x) * 4;
      for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pixels[i + c]! - expected[c]!));
      if (expected[1]! < 128) painted++;
    }
    expect(maxErr).toBeLessThanOrEqual(2);
    // Painted inside the ellipse only: nothing at x < 20 or x > 241.
    expect(painted).toBeGreaterThan(80);
    expect(compositePixel(liveLayers(doc.layers), 5, 110)).toEqual([255, 255, 255, 255]);
    expect(compositePixel(liveLayers(doc.layers), 280, 110)).toEqual([255, 255, 255, 255]);
  });
});

describe('layer masks: GPU vs CPU (FR-LAY-04)', () => {
  const size = 300;
  const render = (
    doc: Document,
    gl: WebGL2RenderingContext,
    compositor: Compositor,
    preview?: Parameters<Compositor['render']>[3],
  ) => {
    compositor.render(
      doc,
      new Viewport(),
      { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
      preview,
    );
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const maxDiff = (doc: Document, pixels: Uint8Array) => {
    let err = 0;
    for (let y = 2; y < size; y += 7)
      for (let x = 2; x < size; x += 7) {
        const expected = compositePixel(liveLayers(doc.layers), x, y);
        const i = ((size - 1 - y) * size + x) * 4;
        for (let c = 0; c < 3; c++) err = Math.max(err, Math.abs(pixels[i + c]! - expected[c]!));
      }
    return err;
  };
  /** Mask tile 0,0: a horizontal ramp of coverage; elsewhere the background. */
  const rampMask = (background: 0 | 255) => {
    const data = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) data[(y * 256 + x) * 4 + 3] = x;
    const grid = new TileGrid();
    grid.set('0,0', createTile(data));
    return { grid, background, enabled: true, linked: true };
  };

  it('a masked layer composites like the CPU reference (partial, revealed and hidden tiles)', () => {
    for (const background of [0, 255] as const) {
      const doc = new Document(size, size, [
        createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
        createRasterLayer('ink', TileGrid.filled(size, size, [20, 60, 200, 230]), {
          mask: rampMask(background),
        }),
      ]);
      const gl = context(size, size);
      const compositor = new Compositor(gl);
      expect(maxDiff(doc, render(doc, gl, compositor)), `background ${background}`).toBeLessThanOrEqual(2);
    }
  });

  it('painting the mask previews exactly as it commits', () => {
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      createRasterLayer('ink', TileGrid.filled(size, size, [200, 20, 20, 255]), { mask: rampMask(255) }),
    ]);
    const layer = doc.raster(doc.layers[1]!.id);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    const settings: BrushSettings = {
      ...DEFAULT_BRUSH,
      color: [0, 0, 0],
      opacity: 0.8,
      hardness: 1,
      mode: 'paint',
    };
    stroke.hardness = 1;
    const strokeDabs: Dab[] = [60, 140, 220, 280].map((x) => ({ x, y: 128, radius: 35, alpha: 1 }));
    stroke.addDabs(strokeDabs, size, size);
    const pixels = render(doc, gl, compositor, {
      buffer: stroke,
      layerId: layer.id,
      settings,
      preserveAlpha: false,
      onMask: { target: 0 }, // painting black hides
    });
    for (const key of stroke.keys()) {
      const [tileX, tileY] = key.split(',').map(Number) as [number, number];
      const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cov, tileX, tileY, strokeDabs, 1);
      const grid = layer.mask!.grid;
      grid.set(key, applyMaskStroke(grid.get(key), layer.mask!.background, cov, 0, settings));
    }
    expect(maxDiff(doc, pixels)).toBeLessThanOrEqual(2);
    // The stroke hid the ink where it passed: white shows through at its centre.
    const centre = compositePixel(liveLayers(doc.layers), 220, 128);
    expect(centre[1]).toBeGreaterThan(150);
  });
});

describe('adjustment layers: GPU vs CPU (FR-ADJ-01, docs/07 §1)', () => {
  const size = 300;
  /** Every hue across, dark to light down, half-transparent at the bottom, on white. */
  function photo(): Layer[] {
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const h = x / size;
        const l = 0.1 + (0.8 * y) / size;
        const f = (n: number) => {
          const k = (n + h * 12) % 12;
          return l - 0.9 * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        };
        rgba.set([f(0) * 255, f(8) * 255, f(4) * 255, y > 240 ? 128 : 255], (y * size + x) * 4);
      }
    return [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      createRasterLayer('photo', TileGrid.fromRgba(size, size, rgba)),
    ];
  }
  const render = (doc: Document) => {
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    compositor.render(doc, new Viewport(), {
      cssWidth: size,
      cssHeight: size,
      width: size,
      height: size,
      dpr: 1,
    });
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  /** Channel differences at a grid of samples: the worst after dropping 1 % (threshold edges may flip). */
  const errors = (doc: Document) => {
    const pixels = render(doc);
    const flat = liveLayers(doc.layers);
    const diffs: number[] = [];
    for (let y = 1; y < size; y += 5)
      for (let x = 1; x < size; x += 5) {
        const expected = compositePixel(flat, x, y);
        const i = ((size - 1 - y) * size + x) * 4;
        diffs.push(Math.max(...[0, 1, 2].map((c) => Math.abs(pixels[i + c]! - expected[c]!))));
      }
    diffs.sort((a, b) => a - b);
    return { p99: diffs[Math.floor(diffs.length * 0.99)]!, median: diffs[diffs.length >> 1]! };
  };
  const curves = defaultAdjustment('curves');
  curves.channels.rgb = [
    [0, 20],
    [90, 140],
    [255, 235],
  ];
  curves.channels.g = [
    [0, 0],
    [128, 100],
    [255, 255],
  ];
  const levels = defaultAdjustment('levels');
  levels.channels.rgb = { inBlack: 20, inWhite: 230, gamma: 1.4, outBlack: 10, outWhite: 245 };
  levels.channels.b = { inBlack: 0, inWhite: 200, gamma: 0.8, outBlack: 0, outWhite: 255 };
  const cases: Adjustment[] = [
    { kind: 'brightness-contrast', brightness: 40, contrast: 30, legacy: false },
    levels,
    curves,
    { kind: 'exposure', exposure: 0.8, offset: 0.02, gamma: 1.2 },
    { kind: 'vibrance', vibrance: 60, saturation: -20 },
    { kind: 'hue-saturation', hue: 45, saturation: 30, lightness: -10, colorize: false },
    { kind: 'hue-saturation', hue: 200, saturation: 40, lightness: 10, colorize: true },
    {
      kind: 'color-balance',
      shadows: [30, 0, -20],
      midtones: [-40, 20, 10],
      highlights: [0, -30, 40],
      preserveLuminosity: true,
    },
    { kind: 'black-white', weights: { r: 40, y: 60, g: 40, c: 60, b: 20, m: 80 }, tint: [225, 211, 179] },
    { kind: 'photo-filter', color: [236, 138, 0], density: 40, preserveLuminosity: true },
    { kind: 'invert' },
    { kind: 'posterize', levels: 5 },
    { kind: 'threshold', level: 120 },
  ];

  it.each(cases.map((a) => [a.kind, a] as const))('%s matches the CPU reference', (_kind, adjustment) => {
    const doc = new Document(size, size, [
      ...photo(),
      createAdjustmentLayer('adj', adjustment, { mask: null }),
    ]);
    const { p99, median } = errors(doc);
    expect(median).toBeLessThanOrEqual(1);
    expect(p99).toBeLessThanOrEqual(2);
  });

  it('mask, opacity, blend mode and clipping work as on the CPU', () => {
    const mask = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) mask[(y * 256 + x) * 4 + 3] = x;
    const grid = new TileGrid();
    grid.set('0,0', createTile(mask));
    const base = createRasterLayer(
      'base',
      TileGrid.fromRgba(
        size,
        size,
        new Uint8ClampedArray(size * size * 4).map((_, i) =>
          (i >> 2) % size < 150 ? (i % 4 === 3 ? 200 : 90) : 0,
        ),
      ),
    );
    const doc = new Document(size, size, [
      ...photo(),
      base,
      createAdjustmentLayer(
        'hue',
        { kind: 'hue-saturation', hue: 120, saturation: 0, lightness: 0, colorize: false },
        {
          opacity: 0.7,
          blendMode: 'multiply',
          clipped: true,
          mask: { grid, background: 0, enabled: true, linked: true },
        },
      ),
    ]);
    const { p99, median } = errors(doc);
    expect(median).toBeLessThanOrEqual(1);
    expect(p99).toBeLessThanOrEqual(2);
  });

  it('painting an adjustment layer’s mask previews exactly as it commits', () => {
    const adj = createAdjustmentLayer('inv', { kind: 'invert' });
    const doc = new Document(size, size, [...photo(), adj]);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    const settings: BrushSettings = {
      ...DEFAULT_BRUSH,
      color: [0, 0, 0],
      opacity: 0.7,
      hardness: 1,
      mode: 'paint',
    };
    stroke.hardness = 1;
    const strokeDabs: Dab[] = [40, 120, 200, 270].map((x) => ({ x, y: 150, radius: 30, alpha: 1 }));
    stroke.addDabs(strokeDabs, size, size);
    compositor.render(
      doc,
      new Viewport(),
      { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
      { buffer: stroke, layerId: adj.id, settings, preserveAlpha: false, onMask: { target: 0 } },
    );
    const live = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, live);
    for (const key of stroke.keys()) {
      const [tileX, tileY] = key.split(',').map(Number) as [number, number];
      const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cov, tileX, tileY, strokeDabs, 1);
      adj.mask!.grid.set(key, applyMaskStroke(adj.mask!.grid.get(key), 255, cov, 0, settings));
    }
    const committed = render(doc);
    let max = 0;
    for (let i = 0; i < live.length; i++) max = Math.max(max, Math.abs(live[i]! - committed[i]!));
    expect(max).toBeLessThanOrEqual(1);
    // Where the stroke passed, the inversion is mostly hidden (70 %): white stays light.
    const flat = liveLayers(doc.layers);
    expect(compositePixel(flat, 120, 150)).not.toEqual(compositePixel(flat, 120, 60));
  });
});

describe('Image › Adjustments: destructive, previewed (FR-ADJ-01)', () => {
  it('keeps the result of a running job when a setting changes meanwhile (FR-GEN-02)', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const onNotice = vi.fn();
    const editor = new Editor(editorCanvas(), {
      runOps: async (job) => {
        await gate;
        return runOpsJob(job);
      },
      onNotice,
    });
    editor.newDocument(64, 64);
    editor.applyAdjustmentNow({ kind: 'invert' });
    // The app does this after every settings change, also when a panel has been moved.
    editor.setHistoryLimit(60);
    editor.setMemoryBudget(1024 ** 3);
    expect(editor.getSnapshot().history.maxSteps).toBe(60);
    finish();
    await vi.waitFor(() => expect(editor.getSnapshot().job).toBeNull());
    expect(editor.getSnapshot().history.entries.map((e) => e.label)).toEqual(['Invert']);
    expect(onNotice).not.toHaveBeenCalled();
    editor.dispose();
  });

  const previewOf = (editor: Editor) =>
    (editor as unknown as { adjustPreview: Document | null }).adjustPreview;

  it('previews exactly what OK applies, within a soft selection, as one undo step', async () => {
    const notices: string[] = [];
    const editor = new Editor(editorCanvas(), { onNotice: (m) => notices.push(m) });
    editor.newDocument(200, 100);
    const rgba = new Uint8Array(80 * 60 * 4);
    for (let y = 0; y < 60; y++)
      for (let x = 0; x < 80; x++) rgba.set([x * 3, 200 - y * 2, 90, 255], (y * 80 + x) * 4);
    editor.pasteAsLayer(80, 60, rgba);
    const doc = () => editor.exportState().doc!;
    const id = doc().activeLayerId;
    editor.setLayerProps(id, { opacity: 0.6, blendMode: 'multiply' });
    doc().selection = ellipseMask({ x0: 70, y0: 25, x1: 130, y1: 75 }, 200, 100);
    const before = doc().raster(id).tiles;

    editor.beginAdjustment('hue-saturation');
    editor.addLayer(); // refused while the dialog is open
    expect(editor.getSnapshot().layers).toHaveLength(2);
    const hue: Adjustment = {
      kind: 'hue-saturation',
      hue: 90,
      saturation: 20,
      lightness: 0,
      colorize: false,
    };
    editor.setAdjusting(hue);
    const shown = previewOf(editor)!;
    const samples = [
      [100, 50],
      [72, 50],
      [85, 30],
      [60, 45],
      [125, 70],
    ] as const;
    const previewed = samples.map(([x, y]) => compositePixel(liveLayers(shown.layers), x, y));
    editor.setAdjustingPreview(false);
    expect(previewOf(editor)).toBeNull();
    editor.setAdjustingPreview(true);
    await editor.commitAdjustment();
    expect(editor.getSnapshot().history.entries.at(-1)!.label).toBe('Hue/Saturation');
    expect(previewOf(editor)).toBeNull();
    samples.forEach(([x, y], i) => {
      const committed = compositePixel(liveLayers(doc().layers), x, y);
      committed.forEach((v, c) =>
        expect(Math.abs(v - previewed[i]![c]!), `${x},${y}`).toBeLessThanOrEqual(1),
      );
    });
    expect(doc().raster(id).tiles.pixel(62, 45)).toEqual(before.pixel(62, 45)); // outside the selection
    editor.undo();
    expect(doc().raster(id).tiles).toBe(before);

    // Cancel and Undo close the dialog without changes; Invert applies at once.
    editor.beginAdjustment('levels');
    editor.cancelAdjustment();
    editor.beginAdjustment('posterize');
    editor.undo();
    expect(editor.getSnapshot().adjusting).toBeNull();
    expect(doc().raster(id).tiles).toBe(before);
    doc().selection = null;
    editor.applyAdjustmentNow({ kind: 'invert' });
    await vi.waitFor(() => expect(editor.getSnapshot().job).toBeNull());
    const [r, g, b, a] = before.pixel(100, 50);
    expect(doc().raster(id).tiles.pixel(100, 50)).toEqual([255 - r!, 255 - g!, 255 - b!, a]);

    // Groups and adjustment layers have no pixels to adjust.
    editor.addAdjustmentLayer('levels');
    editor.beginAdjustment('levels');
    expect(editor.getSnapshot().adjusting).toBeNull();
    expect(notices.at(-1)).toMatch(/Properties/);
    editor.dispose();
  });

  it('tiles outside the selection stay the very same ones, so they cost no history and no new textures', async () => {
    const editor = new Editor(editorCanvas());
    editor.newDocument(600, 300);
    const doc = () => editor.exportState().doc!;
    const tiles = () => new Map(doc().raster(doc().activeLayerId).tiles.entries());
    const before = tiles();
    doc().selection = rectMask({ x0: 300, y0: 10, x1: 400, y1: 100 }, 600, 300);
    editor.applyAdjustmentNow({ kind: 'invert' });
    await vi.waitFor(() => expect(editor.getSnapshot().history.entries).toHaveLength(1));
    const after = tiles();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    expect([...after].filter(([key, tile]) => tile !== before.get(key)).map(([key]) => key)).toEqual(['1,0']);
    expect(doc().raster(doc().activeLayerId).tiles.pixel(350, 50)).toEqual([0, 0, 0, 255]);
    editor.dispose();
  });
});

describe('Edit › Fade (FR-FLT-02)', () => {
  const previewOf = (editor: Editor) =>
    (editor as unknown as { fadePreview(): Document | null }).fadePreview();
  const samples = [
    [100, 50],
    [72, 50],
    [85, 30],
    [60, 45],
    [125, 70],
  ] as const;

  /** Invert, then Fade to 40 % Multiply: the preview (the worker's `fade` job) is what OK applies. */
  async function fadeMatchesCommit(setup: (editor: Editor, id: string) => void): Promise<void> {
    const editor = new Editor(editorCanvas(), {});
    editor.newDocument(200, 100);
    const rgba = new Uint8Array(80 * 60 * 4);
    for (let y = 0; y < 60; y++)
      for (let x = 0; x < 80; x++) rgba.set([x * 3, 200 - y * 2, 90, 255], (y * 80 + x) * 4);
    editor.pasteAsLayer(80, 60, rgba);
    const doc = () => editor.exportState().doc!;
    const id = doc().activeLayerId;
    editor.setLayerProps(id, { opacity: 0.8, blendMode: 'screen' });
    setup(editor, id);
    editor.applyAdjustmentNow({ kind: 'invert' });
    await vi.waitFor(() => expect(editor.getSnapshot().job).toBeNull());
    const inverted = doc().raster(id).tiles;
    // Opening a filter and cancelling it changes nothing: Fade is still offered.
    editor.beginFilter('gaussian-blur');
    editor.cancelFilter();
    editor.beginFade();
    expect(editor.getSnapshot().fading).toMatchObject({ label: 'Invert', opacity: 1, mode: 'normal' });
    editor.setFade(0.4, 'multiply');
    await vi.waitFor(() => expect(previewOf(editor)).not.toBeNull());
    const shown = previewOf(editor)!;
    const previewed = samples.map(([x, y]) => compositePixel(liveLayers(shown.layers), x, y));
    await editor.commitFade();
    expect(editor.getSnapshot().history.entries.at(-1)!.label).toBe('Fade Invert');
    expect(editor.getSnapshot().fading).toBeNull();
    samples.forEach(([x, y], i) => {
      const committed = compositePixel(liveLayers(doc().layers), x, y);
      committed.forEach((v, c) =>
        expect(Math.abs(v - previewed[i]![c]!), `${x},${y}`).toBeLessThanOrEqual(1),
      );
    });
    editor.undo();
    expect(doc().raster(id).tiles).toBe(inverted);
    // Undo while Fade is open: what it fades is gone, so it closes (and can open again after a redo).
    editor.beginFade();
    expect(editor.getSnapshot().fading).not.toBeNull();
    editor.undo();
    expect(editor.getSnapshot().fading).toBeNull();
    editor.redo();
    editor.beginFade();
    expect(editor.getSnapshot().fading).toMatchObject({ opacity: 1, mode: 'normal' });
    editor.cancelFade();
    // Anything else done after the adjustment ends the offer.
    editor.addLayer();
    editor.beginFade();
    expect(editor.getSnapshot().fading).toBeNull();
    editor.dispose();
  }

  it('a plain layer: the preview is what OK applies, as one more undo step', async () => {
    await fadeMatchesCommit(() => undefined);
  });

  it('a masked layer with locked transparency: the preview is what OK applies', async () => {
    await fadeMatchesCommit((editor, id) => {
      const doc = editor.exportState().doc!;
      doc.selection = ellipseMask({ x0: 70, y0: 25, x1: 130, y1: 75 }, 200, 100);
      editor.addLayerMask('revealSelection');
      editor.editLayerMask(false); // back to the pixels (adding a mask targets it)
      doc.selection = null;
      editor.setLayerProps(id, { locks: { ...doc.layer(id).locks, transparency: true } });
    });
  });
});

describe('Filter › … (FR-FLT-01)', () => {
  const previewOf = (editor: Editor) =>
    (editor as unknown as { filterPreview: Document | null }).filterPreview;

  it('previews exactly what OK applies, inside the selection only, as one undo step', async () => {
    const notices: string[] = [];
    const editor = new Editor(editorCanvas(), { onNotice: (m) => notices.push(m) });
    editor.newDocument(300, 200);
    const rgba = new Uint8Array(300 * 200 * 4);
    for (let y = 0; y < 200; y++)
      for (let x = 0; x < 300; x++)
        rgba.set(x % 20 < 10 ? [0, 0, 0, 255] : [255, 255, 255, 255], (y * 300 + x) * 4);
    editor.pasteAsLayer(300, 200, rgba);
    const doc = () => editor.exportState().doc!;
    const id = doc().activeLayerId;
    doc().selection = rectMask({ x0: 50, y0: 40, x1: 200, y1: 160 }, 300, 200);
    const before = doc().raster(id).tiles;

    editor.beginFilter('gaussian-blur');
    expect(editor.getSnapshot().filtering).toMatchObject({
      filter: { kind: 'gaussian-blur', radius: 2 },
      preview: true,
    });
    editor.addLayer(); // refused while the dialog is open
    expect(editor.getSnapshot().layers).toHaveLength(2);
    editor.setFilter({ kind: 'gaussian-blur', radius: 6 });
    await vi.waitFor(() => expect(editor.getSnapshot().filtering?.updating).toBe(false), { timeout: 5000 });
    const shown = previewOf(editor)!.raster(id).tiles;
    await editor.commitFilter();
    expect(editor.getSnapshot().history.entries.at(-1)!.label).toBe('Gaussian Blur');
    const after = doc().raster(id).tiles;
    for (const [x, y] of [
      [100, 100],
      [55, 45],
      [195, 150],
      [20, 20],
      [250, 180],
    ] as const)
      expect(after.pixel(x, y), `${x},${y}`).toEqual(shown.pixel(x, y));
    expect(after.pixel(105, 100)[0]).toBeGreaterThan(40); // blurred stripes inside
    expect(after.pixel(105, 100)[0]).toBeLessThan(215);
    expect(after.pixel(25, 20)).toEqual(before.pixel(25, 20)); // outside the selection: untouched
    editor.undo();
    expect(doc().raster(id).tiles).toBe(before);

    // Cancel and Undo close the dialog; Sharpen and Last Filter apply at once.
    editor.beginFilter('box-blur');
    editor.cancelFilter();
    editor.beginFilter('unsharp-mask');
    editor.undo();
    expect(editor.getSnapshot().filtering).toBeNull();
    await editor.applyFilterNow({ kind: 'sharpen' });
    expect(editor.getSnapshot().history.entries.at(-1)!.label).toBe('Sharpen');
    editor.repeatLastFilter();
    await vi.waitFor(() =>
      expect(
        editor
          .getSnapshot()
          .history.entries.map((e) => e.label)
          .filter((l) => l === 'Sharpen'),
      ).toHaveLength(2),
    );
    expect(editor.getSnapshot().canRepeatFilter).toBe(true);
    editor.dispose();
  });
});

describe('layer styles: GPU vs CPU (FR-LAY-07)', () => {
  it('shadow, glow and stroke composite like the CPU reference (blend modes, opacity, fill, mask, clipping)', () => {
    const size = 300;
    const rgba = new Uint8Array(size * size * 4);
    // A soft-edged disc and a hard square, so the effects follow anti-aliased and straight edges.
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x - 90, y - 90);
        const a = Math.max(0, Math.min(1, 50 - d)) * 255;
        if (a > 0) rgba.set([240, 180, 20, Math.round(a)], (y * size + x) * 4);
        if (x >= 170 && x < 240 && y >= 160 && y < 230) rgba.set([30, 120, 220, 255], (y * size + x) * 4);
      }
    const maskData = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let i = 0; i < 256 * 256; i++) maskData[i * 4 + 3] = i % 256 < 200 ? 255 : 60;
    const maskGrid = new TileGrid();
    maskGrid.set('0,0', createTile(maskData));
    const fx = { enabled: true, opacity: 0.8 };
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [200, 220, 240, 255])),
      createRasterLayer('styled', TileGrid.fromRgba(size, size, rgba), {
        opacity: 0.9,
        fillOpacity: 0.6,
        mask: { grid: maskGrid, background: 255, enabled: true, linked: true },
        styles: {
          dropShadow: {
            ...fx,
            color: [20, 10, 40],
            blendMode: 'multiply',
            angle: 135,
            distance: 12,
            spread: 0.2,
            size: 10,
          },
          outerGlow: { ...fx, color: [255, 250, 160], blendMode: 'screen', spread: 0.3, size: 14 },
          stroke: { ...fx, color: [200, 0, 60], blendMode: 'normal', size: 4, position: 'center' },
        },
      }),
      createRasterLayer('clipped', TileGrid.filled(size, size, [0, 200, 90, 120]), { clipped: true }),
    ]);
    expectClose(doc);
  });
});

describe('clipping masks: GPU vs CPU (FR-LAY-05)', () => {
  it('clipped layers composite like the CPU reference (masked, faded base; blend modes)', () => {
    const size = 300;
    const stripe = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let y = 0; y < 256; y++)
      for (let x = 40; x < 200; x++) stripe.set([20, 40, 230, 200], (y * 256 + x) * 4);
    const baseTiles = new TileGrid();
    baseTiles.set('0,0', createTile(stripe));
    const maskData = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let i = 0; i < 256 * 256; i++) maskData[i * 4 + 3] = (i % 256) ^ 0x55;
    const maskGrid = new TileGrid();
    maskGrid.set('0,0', createTile(maskData));
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      createRasterLayer('base', baseTiles, {
        opacity: 0.7,
        mask: { grid: maskGrid, background: 255, enabled: true, linked: true },
      }),
      createRasterLayer('clipped', TileGrid.filled(size, size, [230, 30, 30, 255]), { clipped: true }),
      createRasterLayer('multiply', TileGrid.filled(size, size, [120, 220, 90, 180]), {
        clipped: true,
        blendMode: 'multiply',
      }),
    ]);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    compositor.render(doc, new Viewport(), {
      cssWidth: size,
      cssHeight: size,
      width: size,
      height: size,
      dpr: 1,
    });
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let maxErr = 0;
    for (let y = 3; y < size; y += 7)
      for (let x = 3; x < size; x += 7) {
        const expected = compositePixel(liveLayers(doc.layers), x, y);
        const i = ((size - 1 - y) * size + x) * 4;
        for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pixels[i + c]! - expected[c]!));
      }
    expect(maxErr).toBeLessThanOrEqual(2);
    expect(compositePixel(liveLayers(doc.layers), 250, 10)).toEqual([255, 255, 255, 255]); // no base: nothing
  });
});

describe('Quick Mask overlay: GPU vs CPU (FR-SEL-06)', () => {
  it('tints unselected pixels red and previews a stroke exactly as it commits', () => {
    const size = 300;
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [40, 160, 220, 255])),
    ]);
    const selection = ellipseMask({ x0: 30.5, y0: 30.5, x1: 230.5, y1: 200.5 }, size, size);
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    const settings: BrushSettings = { ...DEFAULT_BRUSH, opacity: 0.7, hardness: 1, mode: 'paint' };
    stroke.hardness = 1;
    const strokeDabs: Dab[] = [40, 120, 200, 280].map((x) => ({ x, y: 110, radius: 30, alpha: 1 }));
    stroke.addDabs(strokeDabs, size, size);
    const target = 0; // black: deselect
    compositor.render(
      doc,
      new Viewport(),
      { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
      undefined,
      undefined,
      {
        quickMask: { selection, stroke: { buffer: stroke, settings, target: target / 255 } },
      },
    );
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    // CPU: the committed selection, then red at 0.5 × (1 − coverage) over the composite.
    const updates = new Map<string, ReturnType<typeof maskTile>>();
    for (const key of stroke.keys()) {
      const [tileX, tileY] = key.split(',').map(Number) as [number, number];
      const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cov, tileX, tileY, strokeDabs, 1);
      const old = selection.tile(key);
      updates.set(
        key,
        maskTile(
          applySelectionStroke(old && !old.full ? old.data : null, old ? 255 : 0, cov, target, settings),
        ),
      );
    }
    const after = selection.withTiles(updates);
    let maxErr = 0;
    for (let y = 2; y < size; y += 7)
      for (let x = 2; x < size; x += 7) {
        const comp = compositePixel(liveLayers(doc.layers), x, y);
        const a = 0.5 * (1 - after.value(x, y) / 255);
        const expected = [comp[0]! * (1 - a) + 255 * a, comp[1]! * (1 - a), comp[2]! * (1 - a)];
        const i = ((size - 1 - y) * size + x) * 4;
        for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pixels[i + c]! - expected[c]!));
      }
    expect(maxErr).toBeLessThanOrEqual(3);
  });
});

describe('WebGL context loss (NFR-REL-02)', () => {
  it('asks the host to move the document when the context is not restored', async () => {
    const onUnrecoverableContextLoss = vi.fn();
    const canvas = editorCanvas();
    const editor = new Editor(canvas, { onUnrecoverableContextLoss, restoreTimeoutMs: 50 });
    editor.newDocument(64, 64);
    editor.addLayer();
    canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
    await vi.waitFor(() => expect(onUnrecoverableContextLoss).toHaveBeenCalledOnce());
    expect(editor.getSnapshot().gpu).toMatch(/lost/);

    // A fresh canvas adopts the document and its history; nothing is lost.
    const state = editor.exportState();
    editor.dispose();
    const next = new Editor(editorCanvas());
    next.adopt(state);
    expect(next.getSnapshot().layers.map((l) => l.name)).toEqual(['Layer 1', 'Background']);
    expect(next.getSnapshot().history.entries.map((e) => e.label)).toEqual(['New Layer']);
    next.undo();
    expect(next.getSnapshot().layers).toHaveLength(1);
    next.dispose();
  });

  it('drops what the old editor was still computing when the document moves', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const onNotice = vi.fn();
    const editor = new Editor(editorCanvas(), {
      runOps: async (job) => {
        await gate;
        const { runOpsJob } = await import('../ops/jobs');
        return runOpsJob(job);
      },
      onNotice,
    });
    editor.newDocument(64, 64);
    editor.applyAdjustmentNow({ kind: 'invert' });
    expect(editor.getSnapshot().job?.label).toBe('Invert');

    const next = new Editor(editorCanvas());
    next.adopt(editor.exportState());
    editor.dispose();
    const last = editor.getSnapshot();
    const onChange = vi.fn();
    editor.subscribe(onChange);
    next.addLayer();
    finish();
    await vi.waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith('Invert was cancelled because the document changed.'),
    );
    await new Promise((r) => setTimeout(r)); // the old editor's clean-up after the job
    expect(next.getSnapshot().history.entries.map((e) => e.label)).toEqual(['New Layer']);
    expect(onChange).not.toHaveBeenCalled();
    expect(editor.getSnapshot()).toBe(last);
    next.dispose();
  });

  it('keeps the document while no new context can be made, and moves it as soon as one can', async () => {
    const onUnrecoverableContextLoss = vi.fn();
    const canvas = editorCanvas();
    const editor = new Editor(canvas, { onUnrecoverableContextLoss, restoreTimeoutMs: 20 });
    editor.newDocument(64, 64);
    // As after a crash for lack of memory: the context is gone, and every new one is refused.
    const refuse = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    try {
      (editor as unknown as { gl: WebGL2RenderingContext }).gl
        .getExtension('WEBGL_lose_context')!
        .loseContext();
      await vi.waitFor(() => expect(refuse.mock.calls.length).toBeGreaterThan(2));
      expect(onUnrecoverableContextLoss).not.toHaveBeenCalled();
      editor.addLayer(); // still there, and still working
      expect(editor.getSnapshot().layers.map((l) => l.name)).toEqual(['Layer 1', 'Background']);
    } finally {
      refuse.mockRestore();
    }
    await vi.waitFor(() => expect(onUnrecoverableContextLoss).toHaveBeenCalledOnce());
    editor.dispose();
  });

  it('says why it does not paint without a context, and paints when it is restored', async () => {
    const onUnrecoverableContextLoss = vi.fn();
    const onNotice = vi.fn();
    const canvas = editorCanvas();
    canvas.setPointerCapture = () => undefined; // refuses pointers that are not real
    const editor = new Editor(canvas, { onUnrecoverableContextLoss, onNotice, restoreTimeoutMs: 5000 });
    editor.newDocument(64, 64);
    editor.setTool('brush');
    const rect = canvas.getBoundingClientRect();
    const paint = () => {
      const at = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      for (const type of ['pointerdown', 'pointerup'])
        canvas.dispatchEvent(new PointerEvent(type, { ...at, pointerId: 1, pointerType: 'mouse' }));
      return editor.getSnapshot().history.entries.map((e) => e.label);
    };
    const ext = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    ext.loseContext();
    await vi.waitFor(() => expect(editor.getSnapshot().gpu).toMatch(/lost/));
    expect(paint()).toEqual([]);
    expect(onNotice).toHaveBeenCalledExactlyOnceWith('The graphics are restarting. Paint again in a moment.');
    ext.restoreContext();
    await vi.waitFor(() => expect(editor.getSnapshot().gpu).toMatch(/strokes RGBA/));
    expect(paint()).toEqual(['Brush']);
    expect(onNotice).toHaveBeenCalledOnce();
    expect(onUnrecoverableContextLoss).not.toHaveBeenCalled();
    editor.dispose();
  });
});

describe('painting and moving: GPU vs CPU (FR-PNT-01/02, FR-TRF-07)', () => {
  it('pencil dabs are whole pixels and match pencilCoverage exactly', () => {
    const gl = context(4, 4);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    stroke.aliased = true;
    const gen = new DabGenerator({ ...DEFAULT_BRUSH, aliased: true, pressureSize: true, size: 6, flow: 0.5 });
    const pencilDabs = [
      ...gen.begin({ x: 20.2, y: 30.7, pressure: 1 }),
      ...gen.moveTo({ x: 270.9, y: 60.1, pressure: 0.3 }), // crosses into the next tile, tapering
    ];
    for (const key of stroke.addDabs(pencilDabs, 600, 600)) {
      const [tx, ty] = key.split(',').map(Number) as [number, number];
      const cpu = new Float32Array(TILE_SIZE * TILE_SIZE);
      accumulateDabs(cpu, tx, ty, pencilDabs, 1, true);
      const gpu = stroke.readCoverage(key);
      let maxErr = 0;
      for (let i = 0; i < cpu.length; i++) maxErr = Math.max(maxErr, Math.abs(cpu[i]! - gpu[i]!));
      expect(maxErr, `tile ${key}`).toBeLessThan(stroke.format === 'rgba8' ? 2.5 / 255 : 2e-3);
    }
  });

  it.each(['chalk', 'charcoal', 'sponge'] as const)(
    'textured tip (%s): live preview matches the CPU commit within ±2/255',
    (tip) => {
      const size = 300;
      const gl = context(size, size);
      const compositor = new Compositor(gl);
      const stroke = new StrokeBuffer(gl, compositor.quad);
      const settings: BrushSettings = { ...DEFAULT_BRUSH, color: [20, 90, 200], hardness: 0.9, tip };
      stroke.hardness = settings.hardness;
      const layer = createRasterLayer('paint');
      const doc = new Document(size, size, [
        createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
        layer,
      ]);
      stroke.addDabs(dabs, size, size);
      compositor.render(
        doc,
        new Viewport(),
        { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
        { buffer: stroke, layerId: layer.id, settings, preserveAlpha: false },
      );
      const pixels = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      for (const key of stroke.keys()) {
        const [tileX, tileY] = key.split(',').map(Number) as [number, number];
        const cov = new Float32Array(TILE_SIZE * TILE_SIZE);
        accumulateDabs(cov, tileX, tileY, dabs, settings.hardness);
        layer.tiles.set(
          key,
          applyStroke(undefined, cov, settings, { tileX, tileY, docWidth: size, docHeight: size }),
        );
      }
      let maxErr = 0;
      let textured = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const expected = compositePixel(liveLayers(doc.layers), x, y);
          const i = ((size - 1 - y) * size + x) * 4;
          for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pixels[i + c]! - expected[c]!));
          if (expected[0] === 255 && Math.hypot(x - 100.3, y - 90.7) < 30) textured++; // holes inside the dab
        }
      }
      expect(maxErr).toBeLessThanOrEqual(2);
      expect(textured).toBeGreaterThan(50);
    },
  );

  it('move preview matches the committed move, and pixels outside the canvas never show', () => {
    const size = 300; // 2×2 tiles: the second column/row of tiles is mostly outside the canvas
    const viewW = 400;
    const gl = context(viewW, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if ((x * 7 + y * 3) % 11 < 6) rgba.set([x % 256, y % 256, 90, 255], (y * size + x) * 4);
    const layer = createRasterLayer('top', TileGrid.fromRgba(size, size, rgba));
    // Red pixels kept off the canvas, in the same edge tile as visible ones (x 300..320).
    const edge = new Uint8ClampedArray(layer.tiles.get('1,0')!.data);
    for (let y = 0; y < 50; y++) for (let x = 44; x < 64; x++) edge.set([255, 0, 0, 255], (y * 256 + x) * 4);
    layer.tiles.set('1,0', createTile(edge));
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      layer,
    ]);
    const render = (move?: { dx: number; dy: number }) => {
      compositor.render(
        doc,
        new Viewport(),
        { cssWidth: viewW, cssHeight: size, width: viewW, height: size, dpr: 1 },
        undefined,
        move && { layerIds: new Set([layer.id]), ...move },
      );
      const px = new Uint8Array(viewW * size * 4);
      gl.readPixels(0, 0, viewW, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const at = (px: Uint8Array, x: number, y: number) => [
      ...px.subarray(((size - 1 - y) * viewW + x) * 4, ((size - 1 - y) * viewW + x) * 4 + 3),
    ];

    // Off-canvas red stays hidden: the area right of the canvas shows the surround, not the layer.
    const still = render();
    for (let y = 0; y < 50; y += 7) expect(at(still, 310, y)).toEqual([0x3a, 0x3a, 0x3a]);

    // Dragging left brings the red pixels onto the canvas; the preview equals the committed move.
    const preview = render({ dx: -37, dy: 21 });
    translateLayer(doc, layer.id, -37, 21)!.do(doc);
    const committed = render();
    let maxErr = 0;
    for (let i = 0; i < preview.length; i++) maxErr = Math.max(maxErr, Math.abs(preview[i]! - committed[i]!));
    expect(maxErr).toBe(0);
    expect(at(committed, 300 - 37 + 10, 30)).toEqual([255, 0, 0]);
    expect(compositePixel(liveLayers(doc.layers), 300 - 37 + 10, 30)).toEqual([255, 0, 0, 255]);
  });
});

describe('editor canvas geometry (FR-TRF-01..03)', () => {
  it('Image Size runs as a job, blocks edits meanwhile, and is one undo step', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const editor = new Editor(editorCanvas(), {
      runOps: async (job, onProgress) => {
        onProgress(0.5);
        await gate;
        return runOpsJob(job);
      },
    });
    editor.newDocument(120, 80);
    const pending = editor.resizeImage(60, 40, 'bicubic');
    expect(editor.getSnapshot().job).toEqual({ label: 'Image Size', progress: 0.5 });
    editor.addLayer(); // refused while the job runs
    expect(editor.getSnapshot().layers).toHaveLength(1);
    release();
    await pending;
    const snap = editor.getSnapshot();
    expect(snap.job).toBeNull();
    expect(snap.doc).toMatchObject({ width: 60, height: 40 });
    expect(snap.history.entries.map((e) => e.label)).toEqual(['Image Size']);
    editor.undo();
    expect(editor.getSnapshot().doc).toMatchObject({ width: 120, height: 80 });
    editor.dispose();
  });

  it('crop, rotate and straighten change the canvas size and undo exactly', async () => {
    const editor = new Editor(editorCanvas());
    editor.newDocument(200, 100);
    editor.setTool('crop');
    expect(editor.getSnapshot().crop?.rect).toEqual({ x: 0, y: 0, width: 200, height: 100 });
    editor.setCropRatio('1:1');
    expect(editor.getSnapshot().crop?.rect).toEqual({ x: 50, y: 0, width: 100, height: 100 });
    editor.commitCrop();
    expect(editor.getSnapshot().doc).toMatchObject({ width: 100, height: 100 });
    editor.rotateCanvas(1);
    await editor.straighten(10, true);
    const size = editor.getSnapshot().doc!;
    expect(size.width).toBeLessThan(100);
    expect(editor.getSnapshot().history.entries.map((e) => e.label)).toEqual([
      'Crop',
      'Rotate 90° Clockwise',
      'Straighten',
    ]);
    editor.goToHistory(-1);
    expect(editor.getSnapshot().doc).toMatchObject({ width: 200, height: 100 });
    editor.dispose();
  });

  it('Reveal All grows the canvas to every pixel; Trim crops to the content (FR-TRF-06)', async () => {
    const notices: string[] = [];
    const editor = new Editor(editorCanvas(), { onNotice: (m) => notices.push(m) });
    editor.newDocument(200, 100);
    await editor.trim('topLeft', { top: true, bottom: true, left: true, right: true });
    expect(notices.at(-1)).toMatch(/whole image/); // all white
    editor.revealAll();
    expect(notices.at(-1)).toMatch(/already on the canvas/);

    editor.pasteAsLayer(
      40,
      20,
      new Uint8Array(40 * 20 * 4).fill(255).map((v, i) => (i % 4 === 1 ? 0 : v)),
    );
    const box = contentBounds([editor.exportState().doc!.raster(editor.getSnapshot().activeLayerId!).tiles])!;
    // Against the white background, only the magenta rectangle is kept; only the chosen sides move.
    await editor.trim('bottomRight', { top: true, bottom: false, left: true, right: true });
    expect(editor.getSnapshot().doc).toMatchObject({ width: 40, height: 100 - box.y0 });
    await editor.trim('transparent', { top: true, bottom: true, left: true, right: true });
    expect(notices.at(-1)).toBe('Nothing to trim.'); // the background is opaque
    editor.undo();
    expect(editor.getSnapshot().doc).toMatchObject({ width: 200, height: 100 });

    editor.setTool('move');
    editor.nudge(-(box.x0 + 15), 0); // 15 px off the left edge
    editor.revealAll();
    expect(editor.getSnapshot().doc).toMatchObject({ width: 215, height: 100 });
    expect(editor.getSnapshot().history.entries.map((e) => e.label)).toEqual([
      'Paste',
      'Nudge',
      'Reveal All',
    ]);
    editor.undo();
    expect(editor.getSnapshot().doc).toMatchObject({ width: 200, height: 100 });
    editor.dispose();
  });
});

describe('Free Transform (FR-TRF-04, T-TRF-01)', () => {
  /** Live preview vs the committed result; with a selection, only the selected pixels float (3b). */
  function preview(matrix: Transform2D, selection?: (size: number) => Mask, size = 300) {
    const gl = context(size, size);
    const compositor = new Compositor(gl);
    const stroke = new StrokeBuffer(gl, compositor.quad);
    compositor.targetFormat = stroke.format;
    // A smooth, opaque image well inside the canvas, on white.
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 60; y < 240; y++)
      for (let x = 40; x < 260; x++)
        rgba.set([x % 256, y % 256, Math.round(128 + 100 * Math.sin(x / 20)), 255], (y * size + x) * 4);
    const layer = createRasterLayer('top', TileGrid.fromRgba(size, size, rgba));
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.filled(size, size, [255, 255, 255, 255])),
      layer,
    ]);
    const render = (transform?: TransformPreview, d = doc) => {
      compositor.render(
        d,
        new Viewport(),
        { cssWidth: size, cssHeight: size, width: size, height: size, dpr: 1 },
        undefined,
        undefined,
        { transform },
      );
      const px = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const range = tileRange(size, size);
    let live: Uint8Array;
    let result: TileGrid;
    if (selection) {
      const part = splitBySelection(layer.tiles, selection(size));
      const floating = floatingPreview(doc, new Map([[layer.id, part]]));
      live = render({ layerIds: new Set([liftedId(layer.id)]), matrix }, floating);
      result = sourceOver(affineGrid(part.lifted, matrix, range), part.rest);
    } else {
      live = render({ layerIds: new Set([layer.id]), matrix });
      result = affineGrid(layer.tiles, matrix, range);
    }
    const committed = render(
      undefined,
      new Document(size, size, [doc.layers[0]!, createRasterLayer('top', result)]),
    );
    let sum = 0;
    let max = 0;
    for (let i = 0; i < live.length; i++) {
      const e = Math.abs(live[i]! - committed[i]!);
      sum += e;
      max = Math.max(max, e);
    }
    return { mean: sum / live.length, max };
  }

  it('a quarter turn previews exactly as it commits', () => {
    expect(preview([0, 1, -1, 0, 300, 0])).toEqual({ mean: 0, max: 0 });
  });

  it('selected pixels float: a hard-edged selection turned a quarter previews as it commits', () => {
    const rect = (size: number) => rectMask({ x0: 60, y0: 80, x1: 180, y1: 200 }, size, size);
    const { max } = preview([0, 1, -1, 0, 300, 0], rect);
    expect(max).toBeLessThanOrEqual(1); // the floating group renders through an intermediate buffer
  });

  it('a rotation with scaling previews close to the bicubic commit', () => {
    const a = 0.4;
    const s = 0.8;
    const c = Math.cos(a) * s;
    const n = Math.sin(a) * s;
    // About the canvas centre (150, 150).
    const { mean } = preview([c, n, -n, c, 150 - c * 150 + n * 150, 150 - n * 150 - c * 150]);
    expect(mean).toBeLessThan(1.5); // bilinear preview vs bicubic commit: edges differ slightly
  });

  it('a perspective (Distort, FR-TRF-05) previews close to the commit', () => {
    // The image's box (40, 60)–(260, 240) onto a trapezoid narrowing upwards, one corner pulled out.
    const H = homographyFromQuads(
      [
        [40, 60],
        [260, 60],
        [260, 240],
        [40, 240],
      ],
      [
        [90, 40],
        [210, 70],
        [280, 250],
        [20, 230],
      ],
    );
    const { mean } = preview(H);
    expect(mean).toBeLessThan(1.5); // bilinear, perspective-correct preview vs the commit's resampling
  });

  it('a strong perspective whose horizon cuts the tiles previews like the commit (no division at w = 0)', () => {
    // The top edge shrinks from 220 to 40 px: w reaches 0 at source y = 280, inside the tiles (to 512).
    const H = homographyFromQuads(
      [
        [40, 60],
        [260, 60],
        [260, 240],
        [40, 240],
      ],
      [
        [130, 60],
        [170, 60],
        [260, 240],
        [40, 240],
      ],
    );
    const { mean } = preview(H);
    expect(mean).toBeLessThan(2.5); // the far edge is reduced 5×: bilinear preview vs the filtered commit
  });

  it('Ctrl+T: drag-free numeric entry, apply as one undo step, cancel and undo leave pixels alone', async () => {
    const notices: string[] = [];
    const editor = new Editor(editorCanvas(), { onNotice: (m) => notices.push(m) });
    editor.newDocument(200, 100);
    const rgba = new Uint8Array(40 * 20 * 4);
    for (let y = 0; y < 20; y++)
      for (let x = 0; x < 40; x++) rgba.set(x < 20 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 40 + x) * 4);
    editor.pasteAsLayer(40, 20, rgba);
    const doc = () => editor.exportState().doc!;
    const pixels = () => doc().raster(doc().activeLayerId).tiles;
    const before = pixels();
    const box = contentBounds([before])!;
    expect(box.x1 - box.x0).toBe(40);

    editor.beginTransform();
    const t = editor.getSnapshot().transform!;
    expect(t.box).toEqual(box);
    expect(t.handles.nw).toEqual([box.x0, box.y0]);
    editor.addLayer(); // refused while the box is open
    expect(editor.getSnapshot().layers).toHaveLength(2);
    editor.setTransformParams({ sx: -1 }); // flip: red and blue swap sides
    editor.cancelTransform();
    expect(pixels()).toBe(before);
    expect(editor.getSnapshot().transform).toBeNull();

    editor.beginTransform();
    editor.setTransformParams({ sx: -1, tx: 10 });
    editor.nudge(0, 3); // arrows move the box
    expect(editor.getSnapshot().transform!.params).toMatchObject({ tx: 10, ty: 3 });
    await editor.commitTransform();
    expect(editor.getSnapshot().history.entries.map((e) => e.label)).toEqual(['Paste', 'Free Transform']);
    const flipped = pixels();
    expect(flipped.pixel(box.x0 + 10 + 2, box.y0 + 3 + 5)).toEqual([0, 0, 255, 255]); // exact: no resampling
    expect(flipped.pixel(box.x1 + 10 - 2, box.y0 + 3 + 5)).toEqual([255, 0, 0, 255]);
    editor.undo();
    expect(pixels()).toBe(before);

    // Edit › Transform › Rotate 90° applies at once, about the content's centre, exactly.
    editor.transformStep('rotate90cw');
    await vi.waitFor(() => expect(editor.getSnapshot().job).toBeNull());
    const turned = contentBounds([pixels()])!;
    expect([turned.x1 - turned.x0, turned.y1 - turned.y0]).toEqual([20, 40]);
    expect(pixels().pixel(turned.x0 + 5, turned.y0 + 2)).toEqual([255, 0, 0, 255]); // left half → top
    expect(editor.getSnapshot().history.entries.at(-1)!.label).toBe('Rotate 90° Clockwise');

    // Undo while the box is open closes it; a selection is not transformed yet.
    editor.beginTransform();
    editor.undo();
    expect(editor.getSnapshot().transform).toBeNull();
    expect(editor.getSnapshot().history.entries.at(-1)!.label).toBe('Rotate 90° Clockwise');
    expect(notices).toEqual([]);
    editor.dispose();
  });

  it('with a selection only the selected pixels move, and the selection moves with them', async () => {
    const editor = new Editor(editorCanvas());
    editor.newDocument(200, 100);
    const rgba = new Uint8Array(40 * 20 * 4);
    for (let y = 0; y < 20; y++)
      for (let x = 0; x < 40; x++) rgba.set(x < 20 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 40 + x) * 4);
    editor.pasteAsLayer(40, 20, rgba);
    const doc = () => editor.exportState().doc!;
    const pixels = () => doc().raster(doc().activeLayerId).tiles;
    const before = pixels();
    const box = contentBounds([before])!;
    // Select the red half (and some empty canvas above it).
    doc().selection = rectMask({ x0: box.x0, y0: 0, x1: box.x0 + 20, y1: box.y1 }, 200, 100);
    editor.beginTransform();
    expect(editor.getSnapshot().transform!.box).toEqual({ ...box, x1: box.x0 + 20 }); // hugs the pixels
    expect(editor.getSnapshot().selection).toBeNull(); // the box stands in for the ants
    editor.setTransformParams({ ty: 30 });
    await editor.commitTransform();
    const after = pixels();
    expect(after.pixel(box.x0 + 5, box.y0 + 5)[3]).toBe(0); // a hole where the red was
    expect(after.pixel(box.x0 + 5, box.y0 + 35)).toEqual([255, 0, 0, 255]);
    expect(after.pixel(box.x0 + 25, box.y0 + 5)).toEqual([0, 0, 255, 255]); // the blue half stays
    const moved = doc().selection!;
    expect(moved.value(box.x0 + 5, box.y0 + 35)).toBe(255);
    expect(moved.value(box.x0 + 5, 10)).toBe(0);
    expect(moved.value(box.x0 + 5, 40)).toBe(255); // the whole selection moved, not just the pixels
    expect(editor.getSnapshot().selection).not.toBeNull();
    editor.undo();
    expect(pixels()).toBe(before);
    expect(doc().selection!.value(box.x0 + 5, 10)).toBe(255);
    editor.dispose();
  });

  it('a linked reveal-all mask transforms with its layer; missing tiles stay revealed', async () => {
    const editor = new Editor(editorCanvas());
    editor.newDocument(600, 300);
    const rgba = new Uint8Array(300 * 100 * 4).fill(255);
    editor.pasteAsLayer(300, 100, rgba);
    editor.addLayerMask('reveal');
    const doc = () => editor.exportState().doc!;
    const layer = () => doc().raster(doc().activeLayerId);
    const box = contentBounds([layer().tiles])!;
    // Hide a 10 × 10 patch near the layer's left edge.
    const hidden = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4).fill(255);
    const [tx, ty] = [Math.floor(box.x0 / TILE_SIZE), Math.floor(box.y0 / TILE_SIZE)];
    const [lx, ly] = [box.x0 - tx * TILE_SIZE + 5, box.y0 - ty * TILE_SIZE + 5];
    for (let y = ly; y < ly + 10; y++)
      for (let x = lx; x < lx + 10; x++) hidden[(y * TILE_SIZE + x) * 4 + 3] = 0;
    layer().mask!.grid.set(`${tx},${ty}`, createTile(hidden));

    editor.beginTransform();
    editor.setTransformParams({ angle: Math.PI / 2 });
    await editor.commitTransform();
    const mask = layer().mask!;
    const cx = (box.x0 + box.x1) / 2;
    const cy = (box.y0 + box.y1) / 2;
    // The patch's centre (x0 + 10, y0 + 10) turns 90° clockwise about the box centre.
    const [px, py] = [Math.floor(cx - (box.y0 + 10 - cy)), Math.floor(cy + (box.x0 + 10 - cx))];
    const maskAlpha = (x: number, y: number) => {
      const tile = mask.grid.get(`${Math.floor(x / TILE_SIZE)},${Math.floor(y / TILE_SIZE)}`);
      return tile ? tile.data[((y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)) * 4 + 3] : mask.background;
    };
    expect(maskAlpha(px, py)).toBeLessThan(10);
    // Elsewhere inside and right next to the turned layer, the mask still reveals.
    expect(maskAlpha(Math.floor(cx), Math.floor(cy))).toBe(255);
    expect(maskAlpha(Math.floor(cx) + 60, Math.floor(cy))).toBe(255);
    editor.dispose();
  });
});

describe('Rotate View (FR-NAV-03)', () => {
  /** A 40 × 30 gradient on a 100 × 100 canvas at 100 %, the view turned by `radians`. */
  function render(radians: number, pixelGrid = false, zoom = 1) {
    const w = 100;
    const gl = context(w, w);
    const compositor = new Compositor(gl);
    const rgba = new Uint8ClampedArray(40 * 30 * 4);
    for (let y = 0; y < 30; y++)
      for (let x = 0; x < 40; x++) rgba.set([x * 6, y * 8, 100, 255], (y * 40 + x) * 4);
    const doc = new Document(40, 30, createRasterLayer('bg', TileGrid.fromRgba(40, 30, rgba)));
    const viewport = new Viewport();
    viewport.resize(w, w);
    viewport.zoom = zoom;
    viewport.panX = 30;
    viewport.panY = 35;
    viewport.rotateTo(radians);
    compositor.render(
      doc,
      viewport,
      { cssWidth: w, cssHeight: w, width: w, height: w, dpr: 1 },
      undefined,
      undefined,
      { pixelGrid },
    );
    const px = new Uint8Array(w * w * 4);
    gl.readPixels(0, 0, w, w, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const at = (x: number, y: number) => [
      ...px.subarray(((w - 1 - y) * w + x) * 4, ((w - 1 - y) * w + x) * 4 + 3),
    ];
    return { at, viewport, doc };
  }

  it('a quarter turn shows exactly the turned pixels; the pixels themselves do not change', () => {
    const { at, viewport, doc } = render(Math.PI / 2);
    let checked = 0;
    for (let sy = 0; sy < 100; sy += 3)
      for (let sx = 0; sx < 100; sx += 3) {
        const [dx, dy] = viewport.screenToDoc(sx + 0.5, sy + 0.5);
        if (dx < 0 || dy < 0 || dx >= 40 || dy >= 30) continue;
        expect(at(sx, sy), `${sx},${sy}`).toEqual([Math.floor(dx) * 6, Math.floor(dy) * 8, 100]);
        checked++;
      }
    expect(checked).toBeGreaterThan(50);
    expect(doc.raster(doc.layers[0]!.id).tiles.pixel(5, 7)).toEqual([30, 56, 100, 255]);
  });

  it('an isolated Dissolve group turned a quarter shows the same noise on the same pixels', () => {
    const size = 120;
    const { backdrop, source } = gradients(size);
    const doc = new Document(size, size, [
      createRasterLayer('bg', TileGrid.fromRgba(size, size, backdrop)),
      createGroupLayer('g', [createRasterLayer('a', TileGrid.fromRgba(size, size, source))], {
        passThrough: false,
        blendMode: 'dissolve',
        opacity: 0.6,
      }),
    ]);
    const render = (radians: number) => {
      const gl = context(size, size);
      const compositor = new Compositor(gl);
      compositor.targetFormat = new StrokeBuffer(gl, compositor.quad).format;
      const viewport = new Viewport();
      viewport.resize(size, size);
      viewport.rotateTo(radians);
      compositor.render(doc, viewport, {
        cssWidth: size,
        cssHeight: size,
        width: size,
        height: size,
        dpr: 1,
      });
      const px = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const at = (x: number, y: number) => [
        ...px.subarray(((size - 1 - y) * size + x) * 4, ((size - 1 - y) * size + x) * 4 + 4),
      ];
      return { at, viewport };
    };
    const upright = render(0);
    const turned = render(Math.PI / 2);
    // The CPU reference's Dissolve, from document pixel coordinates (flatten.ts), as a sanity bound.
    const offCpu = (r: typeof upright) => {
      let off = 0;
      let n = 0;
      for (let sy = 1; sy < size; sy += 4)
        for (let sx = 2; sx < size; sx += 4) {
          const [dx, dy] = r.viewport.screenToDoc(sx + 0.5, sy + 0.5);
          const [cr, cg, cb, ca] = compositePixel(liveLayers(doc.layers), Math.floor(dx), Math.floor(dy));
          const [r0, g0, b0, a0] = r.at(sx, sy);
          // Premultiplied, so translucent pixels are not amplified.
          const pre = (c: number) => (c * ca!) / 255;
          if (
            Math.abs(r0! - pre(cr!)) > 4 ||
            Math.abs(g0! - pre(cg!)) > 4 ||
            Math.abs(b0! - pre(cb!)) > 4 ||
            Math.abs(a0! - ca!) > 4
          )
            off++;
          n++;
        }
      return off / n;
    };
    let compared = 0;
    for (let sy = 0; sy < size; sy += 3)
      for (let sx = 0; sx < size; sx += 3) {
        const [dx, dy] = turned.viewport.screenToDoc(sx + 0.5, sy + 0.5);
        // Each turned pixel is the upright one at the same document pixel: the noise turned with it.
        expect(turned.at(sx, sy), `${sx},${sy}`).toEqual(upright.at(Math.floor(dx), Math.floor(dy)));
        compared++;
      }
    expect(compared).toBeGreaterThan(1000);
    // As close to the CPU as upright (other pixels are sampled, so the share differs a little).
    expect(Math.abs(offCpu(turned) - offCpu(upright))).toBeLessThan(0.03);
  });

  it('upright, the view is as before; the pixel grid turns with the pixels', () => {
    const upright = render(0);
    expect(upright.at(30 + 5, 35 + 7)).toEqual([30, 56, 100]);
    // At 800 %, turned 90°: grid lines along the document's pixel edges, interiors untouched.
    const { at, viewport } = render(Math.PI / 2, true, 8);
    const [ex, ey] = viewport.docToScreen(2, 1.5); // on the vertical edge x = 2, inside row 1
    const [ix, iy] = viewport.docToScreen(2.5, 1.5); // the middle of pixel (2, 1)
    const edge = at(Math.round(ex), Math.round(ey));
    const inside = at(Math.floor(ix), Math.floor(iy));
    expect(inside).toEqual([12, 8, 100]);
    expect(edge[2]).not.toBe(100); // the grey line
  });
});

describe('pixel grid (FR-NAV-01)', () => {
  function renderWhite(zoom: number, pixelGrid: boolean): Uint8Array {
    const w = 64;
    const gl = context(w, w);
    const compositor = new Compositor(gl);
    const doc = new Document(16, 16, createRasterLayer('bg', TileGrid.filled(16, 16, [255, 255, 255, 255])));
    const viewport = new Viewport();
    viewport.zoom = zoom;
    compositor.render(
      doc,
      viewport,
      { cssWidth: w, cssHeight: w, width: w, height: w, dpr: 1 },
      undefined,
      undefined,
      {
        pixelGrid,
      },
    );
    const px = new Uint8Array(w * w * 4);
    gl.readPixels(0, 0, w, w, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  }
  const red = (px: Uint8Array, x: number, y: number) => px[((64 - 1 - y) * 64 + x) * 4]!;

  it('draws a line on every pixel boundary at 800 %, and leaves pixel interiors alone', () => {
    const px = renderWhite(8, true);
    for (const x of [0, 8, 16, 40]) expect(red(px, x, 3), `x ${x}`).toBeLessThan(220);
    for (const x of [1, 4, 7, 12, 45]) expect(red(px, x, 3), `x ${x}`).toBe(255);
    expect(red(px, 3, 24)).toBeLessThan(220); // horizontal line at y = 3 doc px
  });

  it('is hidden below 800 % and when turned off', () => {
    for (const px of [renderWhite(4, true), renderWhite(8, false)])
      for (const x of [0, 8, 16]) expect(red(px, x, 3)).toBe(255);
  });
});

describe('document tabs (FR-DOC-03)', () => {
  it('keeps each document with its own history and view; closing shows a neighbour', () => {
    const editor = new Editor(editorCanvas());
    editor.newDocument(100, 80);
    editor.addLayer();
    const first = editor.getSnapshot().doc!.id;
    editor.zoomTo(3);
    editor.newDocument(50, 40);
    const second = editor.getSnapshot().doc!.id;
    let snap = editor.getSnapshot();
    expect(snap.tabs.map((t) => [t.id, t.active, t.dirty])).toEqual([
      [first, false, true],
      [second, true, false],
    ]);
    expect(snap.history.entries).toEqual([]);

    editor.activateDocument(first);
    snap = editor.getSnapshot();
    expect(snap.doc).toMatchObject({ width: 100, height: 80 });
    expect(snap.zoom).toBe(3); // the view comes back with the document
    expect(snap.history.entries.map((e) => e.label)).toEqual(['New Layer']);
    editor.undo();
    expect(editor.getSnapshot().tabs[0]!.dirty).toBe(false);

    editor.cycleDocument(1);
    expect(editor.getSnapshot().doc!.id).toBe(second);
    editor.closeDocument();
    expect(editor.getSnapshot().doc!.id).toBe(first);
    editor.closeDocument();
    expect(editor.getSnapshot().doc).toBeNull();
    expect(editor.getSnapshot().tabs).toEqual([]);
    editor.dispose();
  });

  it('a new canvas after context loss keeps every tab', () => {
    const editor = new Editor(editorCanvas());
    editor.newDocument(10, 10);
    editor.newDocument(20, 20);
    const version = editor.documentVersion;
    const state = editor.exportState();
    editor.dispose();
    const next = new Editor(editorCanvas());
    next.adopt(state);
    // Exports and autosaves tell states apart by their version, so none may come twice.
    expect(next.documentVersion).toBeGreaterThan(version);
    expect(next.getSnapshot().tabs).toHaveLength(2);
    next.cycleDocument(1);
    expect(next.getSnapshot().doc).toMatchObject({ width: 10, height: 10 });
    next.dispose();
  });

  describe('a file that is ready when another tab is shown', () => {
    const file = (displayName: string) => ({ id: displayName, displayName, displayDir: '/' });
    /** Two documents with unsaved changes; the second is shown. */
    function twoTabs() {
      const editor = new Editor(editorCanvas());
      const open = (size: number) => {
        editor.newDocument(size, size);
        editor.addLayer();
        return editor.getSnapshot().doc!.id;
      };
      return { editor, first: open(10), second: open(20) };
    }
    const tabs = (editor: Editor) => editor.getSnapshot().tabs.map((t) => [t.name, t.active, t.dirty]);

    it('saved: the document that was saved has the file and is clean', () => {
      const { editor, first, second } = twoTabs();
      const token = editor.saveToken(first);
      expect(editor.getDocSnapshot(first)!.width).toBe(10);
      editor.markSaved(file('First.iep'), token);
      expect(tabs(editor)).toEqual([
        ['First.iep', false, false],
        ['Untitled-2', true, true],
      ]);
      expect(editor.describeDocument(first)).toMatchObject({
        file: { displayName: 'First.iep' },
        isProject: true,
      });
      expect(editor.describeDocument(second)).toMatchObject({ file: null, isProject: false });
      editor.activateDocument(first);
      expect(editor.getSnapshot().file).toMatchObject({ dirty: false, isProject: true });

      // Changed while it was written: still unsaved. Closed meanwhile: nobody gets its file.
      const older = editor.saveToken();
      editor.addLayer();
      editor.markSaved(file('First.iep'), older);
      expect(editor.getSnapshot().file.dirty).toBe(true);
      editor.closeDocument();
      editor.markSaved(file('First.iep'), older);
      expect(tabs(editor)).toEqual([['Untitled-2', true, true]]);
      editor.dispose();
    });

    it('reloaded (Revert): it comes into its own tab, or nowhere if that was closed', () => {
      const { editor, first, second } = twoTabs();
      const saved = editor.getDocSnapshot(first)!;
      const reloaded = editor.openProject(saved, file('First.iep'), null, first)!;
      expect(editor.getSnapshot().tabs.map((t) => t.id)).toEqual([reloaded, second]);
      expect(tabs(editor)).toEqual([
        ['First.iep', true, false],
        ['Untitled-2', false, true],
      ]);
      expect(editor.openProject(saved, file('First.iep'), null, first)).toBeNull();
      expect(editor.getSnapshot().tabs.map((t) => t.id)).toEqual([reloaded, second]);
      editor.activateDocument(second);
      expect(editor.getSnapshot().doc).toMatchObject({ width: 20 });
      expect(editor.getSnapshot().history.entries.map((e) => e.label)).toEqual(['New Layer']);
      editor.dispose();
    });
  });
});

describe('texture cache (ADR-0003, docs/02 §5.2)', () => {
  const FULL = textureBytes(0);
  /** A tile unlike its mirror image or any other seed's, at every size: ramps, and noise in blue. */
  function pattern(seed: number): Tile {
    const data = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let y = 0, n = seed; y < TILE_SIZE; y++)
      for (let x = 0; x < TILE_SIZE; x++) {
        n = Math.imul(n ^ (n >>> 13), 1540483477) + x;
        data.set([x, (y + seed * 40) % 256, n & 255, 255 - ((x * y) >> 9)], (y * TILE_SIZE + x) * 4);
      }
    return createTile(data);
  }
  function grid(columns: number, rows: number, seed: number): TileGrid {
    const out = new TileGrid();
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < columns; x++) out.set(tileKey(x, y), pattern(seed + y * columns + x));
    return out;
  }
  /** What a texture holds: premultiplied, the top row first. */
  function read(gl: WebGL2RenderingContext, texture: WebGLTexture, level: number): Uint8Array {
    const size = TILE_SIZE >> level;
    const px = new Uint8Array(size * size * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return px;
  }
  function difference(a: ArrayLike<number>, b: ArrayLike<number>): { max: number; mean: number } {
    expect(a.length).toBe(b.length);
    let max = 0;
    let sum = 0;
    for (let i = 0; i < a.length; i++) {
      const d = Math.abs(a[i]! - b[i]!);
      max = Math.max(max, d);
      sum += d;
    }
    return { max, mean: sum / a.length };
  }
  /** Draws documents on one canvas; with `full`, from full-size textures whatever the zoom. */
  function screen(width: number, height: number, full = false) {
    const gl = context(width, height);
    const compositor = new Compositor(gl);
    const { textures } = compositor;
    if (full) textures.beginFrame = () => TextureCache.prototype.beginFrame.call(textures, { scale: 1 });
    const draw = (doc: Document, zoom: number, transform?: TransformPreview) => {
      const viewport = new Viewport();
      viewport.resize(width, height);
      viewport.zoom = zoom;
      const size = { cssWidth: width, cssHeight: height, width, height, dpr: 1 };
      compositor.render(doc, viewport, size, undefined, undefined, { transform });
      const px = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    return { draw, textures };
  }

  it.each([1, 2, 3, 4, 5])('reduce.frag matches reduceTile, %i times halved', (level) => {
    const gl = context(4, 4);
    const cache = new TextureCache(gl);
    const tile = pattern(level);
    cache.beginFrame({ scale: 1 / 2 ** level });
    const texture = cache.get(tile);
    expect(difference(read(gl, texture, level), reduceTile(tile, level)).max).toBeLessThanOrEqual(1);
    expect(cache.bytes).toBe(textureBytes(level));
    cache.dispose();
    expect([cache.bytes, cache.size, gl.isTexture(texture)]).toEqual([0, 0, false]);
  });

  it.each([0.5, 0.42, 0.3, 0.25, 0.13, 0.07])('at zoom %f the view is as from full-size textures', (zoom) => {
    const mask = { grid: grid(3, 2, 30), background: 255 as const, enabled: true, linked: true };
    const top = createRasterLayer('top', grid(3, 2, 10));
    const clipped = createRasterLayer('clipped', grid(3, 2, 20));
    const doc = new Document(700, 500, [
      createRasterLayer('bg', TileGrid.filled(700, 500, [250, 240, 230, 255])),
      { ...top, mask, opacity: 0.8 },
      { ...clipped, clipped: true, blendMode: 'multiply' },
    ]);
    const small = screen(360, 260);
    const full = screen(360, 260, true);
    const { max, mean } = difference(small.draw(doc, zoom), full.draw(doc, zoom));
    // Mipmaps are rounded to 8 bits at every halving, a reduced tile once: a little noise, but nothing shifts.
    expect(max).toBeLessThanOrEqual(5);
    expect(mean).toBeLessThan(0.5);
    expect(small.textures.bytes).toBeLessThan(full.textures.bytes / 3.9);
  });

  it('reduces many tiles in one frame, each into its own texture', () => {
    const gl = context(4, 4);
    const cache = new TextureCache(gl);
    const tiles = Array.from({ length: 40 }, (_, i) => pattern(i)); // more than there are upload textures
    cache.beginFrame({ scale: 1 / 8 });
    const textures = tiles.map((t) => cache.get(t));
    for (const [i, t] of tiles.entries())
      expect(difference(read(gl, textures[i]!, 3), reduceTile(t, 3)).max, `tile ${i}`).toBeLessThanOrEqual(1);
    cache.dispose();
  });

  it('keeps the textures of all open tiles, but only the newest of those that edits replaced', () => {
    const gl = context(4, 4);
    const cache = new TextureCache(gl, undefined, undefined, 4);
    const outOfView = Array.from({ length: 10 }, (_, i) => pattern(i));
    let layer: Tile[] = [];
    cache.openTiles = () => [...outOfView, ...layer];
    const frame = (tiles: Tile[]) => {
      cache.beginFrame({ scale: 1 / 32 });
      const drawn = tiles.map((t) => cache.get(t));
      cache.endFrame();
      return drawn;
    };
    const kept = frame(outOfView);
    const states = Array.from({ length: 8 }, (_, edit) => {
      layer = [0, 1, 2].map((i) => pattern(100 + edit * 3 + i));
      return frame(layer);
    });
    expect(kept.every((t) => gl.isTexture(t))).toBe(true);
    const alive = states.map((s) => s.filter((t) => gl.isTexture(t)).length);
    expect(alive.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(alive.slice(6)).toEqual([3, 3]); // what is drawn, and one undo
    expect(cache.size).toBeLessThanOrEqual(10 + 3 + 4 + 2);
    cache.dispose();
  });

  it('the editor counts the tiles of every tab as open', () => {
    const editor = new Editor(editorCanvas());
    const { textures } = (editor as unknown as { compositor: Compositor }).compositor;
    editor.newDocument(2 * TILE_SIZE, TILE_SIZE);
    editor.addLayer();
    const first = editor.exportState().doc!;
    first.layers.push(createRasterLayer('painted', grid(2, 1, 40)));
    editor.newDocument(TILE_SIZE, TILE_SIZE);
    const second = editor.exportState().doc!;
    const ids = (doc: Document) =>
      doc.layers.flatMap((l) => (l.type === 'raster' ? [...l.tiles.entries()].map(([, t]) => t.id) : []));
    expect(new Set([...textures.openTiles()].map((t) => t.id))).toEqual(
      new Set([...ids(first), ...ids(second)]),
    );
    editor.dispose();
  });

  it('zooming in draws the textures there are and sharpens them over the next frames', () => {
    const cache = new TextureCache(context(4, 4));
    const tiles = Array.from({ length: 40 }, (_, i) => pattern(i));
    const frame = (options: Parameters<TextureCache['beginFrame']>[0]) => {
      cache.beginFrame(options);
      const drawn = tiles.map((t) => cache.get(t));
      cache.endFrame();
      return drawn;
    };
    const small = frame({ scale: 0.1 });
    expect([cache.bytes, cache.refining]).toEqual([40 * textureBytes(3), false]);
    const moving = frame({ scale: 1, moving: true });
    expect(moving.filter((t, i) => t !== small[i])).toHaveLength(32);
    expect(cache.refining).toBe(true);
    const sharp = frame({ scale: 1 });
    expect([cache.bytes, cache.refining]).toEqual([40 * FULL, false]);
    // Zooming out needs nothing new: a texture holds every smaller one as its mipmaps.
    expect(frame({ scale: 0.1 })).toEqual(sharp);
    // A tile that has no texture yet is never left out, however many there are.
    cache.beginFrame({ scale: 1, moving: true });
    const more = Array.from({ length: 40 }, (_, i) => cache.get(pattern(50 + i)));
    expect(new Set(more).size).toBe(40);
    expect(cache.refining).toBe(false);
  });

  it('once sharpened, the picture is the same as drawn from scratch', () => {
    const doc = new Document(8 * TILE_SIZE, 5 * TILE_SIZE, createRasterLayer('bg', grid(8, 5, 1)));
    const { draw, textures } = screen(1050, 660);
    draw(doc, 0.1);
    draw(doc, 0.51);
    expect(textures.refining).toBe(true);
    const last = draw(doc, 0.51);
    expect(textures.refining).toBe(false);
    expect(difference(last, screen(1050, 660).draw(doc, 0.51)).max).toBe(0);
  });

  it('the editor draws on until every tile is sharp', async () => {
    const editor = new Editor(editorCanvas());
    const { textures } = (editor as unknown as { compositor: Compositor }).compositor;
    const frames = async (n: number) => {
      for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(done));
    };
    editor.newDocument(4 * TILE_SIZE, 3 * TILE_SIZE);
    const { layers } = editor.exportState().doc!;
    for (let i = 0; i < 10; i++) layers.push(createRasterLayer(`${i}`, grid(4, 3, i * 12)));
    editor.zoomTo(0.1);
    await frames(2);
    expect(textures.bytes).toBeLessThan(11 * 12 * textureBytes(2));
    editor.zoomTo(1);
    await frames(1);
    expect(textures.refining).toBe(true);
    await vi.waitFor(() => expect(textures.refining).toBe(false)); // without any further input
    expect(textures.bytes).toBeGreaterThan(40 * FULL);
    editor.dispose();
  });

  it('a layer that Free Transform enlarges shows its own pixels, not the reduced ones', () => {
    const doc = new Document(4 * TILE_SIZE, 3 * TILE_SIZE, [
      createRasterLayer('bg', grid(4, 3, 1)),
      createRasterLayer('top', grid(1, 1, 20)),
    ]);
    const small = screen(256, 192);
    const enlarged = { layerIds: new Set([doc.layers[1]!.id]), matrix: [4, 0, 0, 4, 0, 0] as const };
    const shown = small.draw(doc, 0.25, enlarged);
    expect(small.textures.bytes).toBe(12 * textureBytes(2) + FULL);
    expect(difference(shown, screen(256, 192, true).draw(doc, 0.25, enlarged)).max).toBeLessThanOrEqual(3);
  });

  it('a frame that would need too much memory is drawn from smaller textures', () => {
    const cache = new TextureCache(context(4, 4), undefined, 10 * FULL);
    const bytesFor = (tiles: number) => {
      cache.beginFrame({ scale: 1, tiles });
      const before = cache.bytes;
      cache.get(pattern(tiles));
      return cache.bytes - before;
    };
    expect([10, 11, 40, 41, 1e9].map(bytesFor)).toEqual([0, 1, 1, 2, 5].map(textureBytes));
  });

  it('so is a transform that would, all tiles of its layers counted', () => {
    // 64 tiles, a quarter of them in view: with a perspective they are all drawn, from full-size textures if possible.
    const doc = new Document(8 * TILE_SIZE, 8 * TILE_SIZE, [createRasterLayer('top', grid(8, 8, 1))]);
    const perspective = { layerIds: new Set([doc.layers[0]!.id]), matrix: [1, 0, 0, 0, 1, 0, 1e-4, 0, 1] };
    const bytesWith = (frameBytes: number) => {
      const { draw, textures } = screen(256, 256);
      Object.assign(textures, { frameBytes });
      draw(doc, 0.25, perspective);
      return [textures.size, textures.bytes];
    };
    expect(bytesWith(100 * FULL)).toEqual([64, 64 * FULL]);
    expect(bytesWith(20 * FULL)).toEqual([64, 64 * textureBytes(1)]);
  });

  it('short of memory, shrinks what a frame did not draw, and then drops it, the oldest first', () => {
    const gl = context(4, 4);
    const [a, b, c, d] = [1, 2, 3, 4].map(pattern) as [Tile, Tile, Tile, Tile];
    const roomy = new TextureCache(gl, 2.5 * FULL);
    const frame = (cache: TextureCache, tiles: Tile[], scale = 1) => {
      cache.beginFrame({ scale });
      const drawn = tiles.map((t) => cache.get(t));
      cache.endFrame();
      return drawn;
    };
    frame(roomy, [a, b, c]);
    expect([roomy.size, roomy.bytes]).toEqual([3, 3 * FULL]); // all were drawn: kept, even over the limit
    frame(roomy, [c, d]);
    expect([roomy.size, roomy.bytes]).toEqual([4, 2 * FULL + 2 * textureBytes(2)]);
    // The small ones come from the big ones' mipmaps, and are drawn as they are when that is enough.
    const [again] = frame(roomy, [a], 0.25);
    expect(difference(read(gl, again!, 2), reduceTile(a, 2)).max).toBeLessThanOrEqual(2);
    expect(roomy.size).toBe(4);
    roomy.dispose();

    const tight = new TextureCache(gl, FULL);
    const [first] = frame(tight, [a]);
    frame(tight, [b]);
    frame(tight, [c]);
    expect([tight.size, tight.bytes, gl.isTexture(first!)]).toEqual([1, FULL, false]);
    // After zooming out, what is in view is finer than it needs to be.
    frame(tight, [a, b, c], 0.25);
    expect([tight.size, tight.bytes]).toEqual([3, 3 * textureBytes(2)]);
    tight.dispose();
  });
});
