import { describe, expect, it } from 'vitest';
import { TILE_SIZE } from '../tiles/tile';
import { runOpsJob, type LayerTiles } from './jobs';

const tile = (rgba: [number, number, number, number]) => {
  const t = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  for (let i = 0; i < t.length; i += 4) t.set(rgba, i);
  return t;
};
const layer = (id: string, rgba: [number, number, number, number] | null): LayerTiles => ({
  id,
  tiles: rgba ? [['0,0', tile(rgba)]] : [],
});
const fade = (
  before: LayerTiles,
  after: LayerTiles,
  opacity: number,
  mode: 'normal' | 'multiply',
  preserveAlpha = false,
) => {
  const [out] = runOpsJob({ op: 'fade', layerId: 'L', before, after, opacity, mode, preserveAlpha });
  return out!;
};
const first = (l: LayerTiles) => [...(new Map(l.tiles).get('0,0') ?? new Uint8Array(4)).subarray(0, 4)];

describe('Edit › Fade (FR-FLT-02)', () => {
  it('blends the result back over the pixels before it by opacity', () => {
    const out = fade(layer('b', [0, 0, 0, 255]), layer('a', [255, 255, 255, 255]), 0.5, 'normal');
    expect(out.id).toBe('L');
    const [r, g, b, a] = first(out);
    expect(r).toBeGreaterThanOrEqual(127);
    expect(r).toBeLessThanOrEqual(128);
    expect([g, b, a]).toEqual([r, r, 255]);
    // Full opacity, Normal: the result as it was.
    expect(first(fade(layer('b', [0, 0, 0, 255]), layer('a', [10, 20, 30, 255]), 1, 'normal'))).toEqual([
      10, 20, 30, 255,
    ]);
  });

  it('blends with the chosen mode (Multiply of white over a colour keeps the colour)', () => {
    expect(
      first(fade(layer('b', [200, 100, 50, 255]), layer('a', [255, 255, 255, 255]), 1, 'multiply')),
    ).toEqual([200, 100, 50, 255]);
  });

  it('keeps the alpha it had when transparency is locked; empty tiles stay out', () => {
    const out = fade(layer('b', [100, 100, 100, 128]), layer('a', [0, 0, 0, 255]), 1, 'normal', true);
    expect(first(out)[3]).toBe(128);
    expect(fade(layer('b', null), layer('a', null), 0.5, 'normal').tiles).toEqual([]);
  });

  it('a pixel the filter left as it was stays exactly as it was; Normal at 100 % is the result', () => {
    // Semi-transparent and identical before and after (outside a selection, say): unchanged at any opacity.
    const same = layer('b', [90, 60, 30, 128]);
    for (const o of [0.25, 0.5, 0.9])
      expect(first(fade(same, layer('a', [90, 60, 30, 128]), o, 'normal'))).toEqual([90, 60, 30, 128]);
    // A mix, not a stack: half-way between a half-transparent and an opaque pixel is three-quarters opaque.
    const [, , , a] = first(fade(layer('b', [255, 0, 0, 128]), layer('a', [255, 0, 0, 255]), 0.5, 'normal'));
    expect(a).toBeGreaterThanOrEqual(191);
    expect(a).toBeLessThanOrEqual(192);
    expect(first(fade(layer('b', [0, 0, 0, 64]), layer('a', [10, 20, 30, 200]), 1, 'normal'))).toEqual([
      10, 20, 30, 200,
    ]);
    // Fading back to nothing at 0 % gives the pixels before.
    expect(first(fade(layer('b', [0, 0, 0, 64]), layer('a', [10, 20, 30, 200]), 0, 'normal'))).toEqual([
      0, 0, 0, 64,
    ]);
  });
});
