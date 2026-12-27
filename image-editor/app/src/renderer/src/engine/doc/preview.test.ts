import { describe, expect, it } from 'vitest';
import { defaultAdjustment } from '../ops/adjust';
import { DEFAULT_EFFECTS } from '../ops/effects';
import type { LayerSnapshot } from '../io/snapshot';
import { createTile, TILE_BYTES, TileGrid } from '../tiles/tile';
import {
  createAdjustmentLayer,
  createGroupLayer,
  createRasterLayer,
  Document,
  type Layer,
  type LayerMask,
  type RasterLayer,
} from './document';
import { layerEffects } from './effects-cache';
import { compositePixel, liveLayers, type FlatLayer } from './flatten';
import { drawPreview, flattenPreview, previewSource, samplePreview } from './preview';

const W = 530;
const H = 300;

/** Every pixel different, with see-through and empty parts. */
function noise(seed: number, alpha = 255): TileGrid {
  let v = seed;
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    v = (Math.imul(v, 1103515245) + 12345) >>> 0;
    rgba[i] = v >>> 24;
    rgba[i + 1] = v >>> 16;
    rgba[i + 2] = v >>> 8;
    rgba[i + 3] = (v >>> 3) % 5 === 0 ? 0 : Math.min(alpha, 60 + ((v >>> 11) % 196));
  }
  return TileGrid.fromRgba(W, H, rgba);
}

/** A disc on an empty layer. */
function disc(x: number, y: number, radius: number, color: [number, number, number]): TileGrid {
  const rgba = new Uint8Array(W * H * 4);
  for (let py = 0; py < H; py++)
    for (let px = 0; px < W; px++)
      if (Math.hypot(px - x, py - y) < radius) rgba.set([...color, 255], (py * W + px) * 4);
  return TileGrid.fromRgba(W, H, rgba);
}

const mask = (seed: number): LayerMask => ({
  grid: noise(seed),
  background: 255,
  enabled: true,
  linked: true,
});

/** A document with everything the compositor knows: masks, groups, clipping, adjustments, styles, Dissolve. */
function sampleDoc(): Document {
  const styled = createRasterLayer('Styled', disc(250, 150, 90, [200, 60, 40]), {
    styles: {
      dropShadow: { ...DEFAULT_EFFECTS.dropShadow, distance: 20, size: 12 },
      stroke: { ...DEFAULT_EFFECTS.stroke, size: 6 },
    },
    opacity: 0.9,
  });
  const layers: Layer[] = [
    createRasterLayer('Background', noise(1)),
    createRasterLayer('Dissolved', noise(2, 180), { blendMode: 'dissolve', opacity: 0.6 }),
    styled,
    createRasterLayer('Clipped', noise(3), { clipped: true, blendMode: 'multiply', fillOpacity: 0.7 }),
    createGroupLayer('Group', [
      createRasterLayer('Inside', noise(4), { mask: mask(5), blendMode: 'screen' }),
      createAdjustmentLayer('Invert', defaultAdjustment('invert'), { mask: mask(6), opacity: 0.5 }),
    ]),
    createRasterLayer('Hidden', noise(7), { visible: false }),
    createAdjustmentLayer('Levels', { ...defaultAdjustment('brightness-contrast'), brightness: 20 } as never),
  ];
  const doc = new Document(W, H, layers);
  layerEffects(styled);
  return doc;
}

/** What a preview is by definition: the mean of 2×2 points in each of its pixels, weighted by their alpha. */
function byDefinition(layers: readonly FlatLayer[], maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(W, H));
  const width = Math.max(1, Math.round(W * scale));
  const height = Math.max(1, Math.round(H * scale));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0, 0];
      for (const oy of [0.25, 0.75])
        for (const ox of [0.25, 0.75]) {
          const sx = Math.min(W - 1, Math.floor((x + ox) / scale));
          const sy = Math.min(H - 1, Math.floor((y + oy) / scale));
          const [r, g, b, a] = compositePixel(layers, sx, sy);
          [r, g, b].forEach((v, k) => (sum[k]! += v * a));
          sum[3]! += a;
        }
      const a = sum[3]!;
      if (a > 0)
        rgba.set([...sum.slice(0, 3).map((v) => Math.round(v / a)), Math.round(a / 4)], (y * width + x) * 4);
    }
  return { width, height, rgba };
}

const equal = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Buffer.compare(Buffer.from(a as Uint8Array), Buffer.from(b as Uint8Array)) === 0;

describe('small pictures of a document (docs/05 §2, FR-GEN-08, FR-LAY-06, FR-NAV-05)', () => {
  const doc = sampleDoc();

  it.each([1024, 187, 48, 1])('at most %i px wide: exactly the mean of 2×2 points', (maxSide) => {
    const layers = liveLayers(doc.layers);
    const expected = byDefinition(layers, maxSide);
    const picture = flattenPreview(layers, W, H, maxSide);
    expect([picture.width, picture.height]).toEqual([expected.width, expected.height]);
    expect(equal(picture.rgba, expected.rgba)).toBe(true);
  });

  it.each([1024, 187, 33])('a worker draws the same from a sample (%i px)', async (maxSide) => {
    const { sample, buffers } = await samplePreview(previewSource(doc), maxSide);
    // Handed over as to a worker. The document keeps its own pixels.
    const picture = drawPreview(structuredClone(sample, { transfer: buffers }));
    const expected = flattenPreview(liveLayers(doc.layers), W, H, maxSide);
    expect([picture.width, picture.height]).toEqual([expected.width, expected.height]);
    expect(equal(picture.rgba, expected.rgba)).toBe(true);
  });

  it('a sample is small, and what is hidden is not in it', async () => {
    const { layers } = (await samplePreview(previewSource(doc), 64)).sample;
    const bytes = (l: LayerSnapshot) =>
      l.type === 'raster' ? l.tiles.reduce((n, [, t]) => n + t.byteLength, 0) : NaN;
    expect(bytes(layers[0]!)).toBe(128 * 72 * 4); // 2×2 points for each of 64×36 pixels
    expect(bytes(layers[5]!)).toBe(0);
  });

  it('shows the document as it was when it began, whatever happens during the pauses', async () => {
    const changing = sampleDoc();
    const expected = flattenPreview(liveLayers(changing.layers), W, H, 100);
    const source = previewSource(changing);
    let pauses = 0;
    const { sample } = await samplePreview(source, 100, async () => {
      pauses++;
      (changing.layers[0] as RasterLayer).tiles.set(
        '0,0',
        createTile(new Uint8ClampedArray(TILE_BYTES).fill(9)),
      );
      (changing.layers[2] as RasterLayer).tiles.clear();
      await Promise.resolve();
    });
    expect(pauses).toBe(6); // 3 × 2 tiles
    expect(equal(drawPreview(sample).rgba, expected.rgba)).toBe(true);
  });
});
