import { describe, expect, it } from 'vitest';
import { TILE_SIZE, TileGrid } from '../tiles/tile';
import { affineGrid, homographyFromQuads } from './affine';

describe('perspective resampling (FR-TRF-05)', () => {
  it('maps a square onto a trapezoid: inside is filled, outside stays empty, colours keep their place', () => {
    // 100 × 100: the left half red, the right half blue.
    const rgba = new Uint8Array(100 * 100 * 4);
    for (let y = 0; y < 100; y++)
      for (let x = 0; x < 100; x++) rgba.set(x < 50 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 100 + x) * 4);
    const grid = TileGrid.fromRgba(100, 100, rgba);
    // The top edge shrinks to the middle third: a trapezoid narrowing upwards.
    const H = homographyFromQuads(
      [
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
      ],
      [
        [33, 0],
        [67, 0],
        [100, 100],
        [0, 100],
      ],
    );
    const out = affineGrid(grid, H, { tx0: 0, ty0: 0, tx1: 1, ty1: 1 });
    const px = (x: number, y: number) => [
      ...out.get('0,0')!.data.subarray((y * TILE_SIZE + x) * 4, (y * TILE_SIZE + x) * 4 + 4),
    ];
    expect(px(5, 2)[3]).toBe(0); // outside the trapezoid's top
    expect(px(95, 2)[3]).toBe(0);
    expect(px(40, 3)).toEqual([255, 0, 0, 255]); // inside, left of the middle: red
    expect(px(60, 3)).toEqual([0, 0, 255, 255]); // right: blue
    expect(px(5, 97)).toEqual([255, 0, 0, 255]); // the bottom edge is as it was
    expect(px(95, 97)).toEqual([0, 0, 255, 255]);
  });

  it('a quad whose horizon crosses the output stays quick: the filter stops widening near it', () => {
    const grid = TileGrid.filled(220, 180, [10, 200, 30, 255]);
    // A strong perspective: the vanishing line runs close past the far edge.
    const H = homographyFromQuads(
      [
        [0, 0],
        [220, 0],
        [220, 180],
        [0, 180],
      ],
      [
        [100, 0],
        [104, 0],
        [220, 180],
        [0, 180],
      ],
    );
    const started = performance.now();
    const out = affineGrid(grid, H, { tx0: 0, ty0: 0, tx1: 1, ty1: 1 });
    expect(performance.now() - started).toBeLessThan(3000);
    const px = (x: number, y: number) => [
      ...out.get('0,0')!.data.subarray((y * TILE_SIZE + x) * 4, (y * TILE_SIZE + x) * 4 + 4),
    ];
    expect(px(110, 60)).toEqual([10, 200, 30, 255]); // well inside (near the bottom edge the source is magnified)
    expect(px(10, 10)[3]).toBe(0);
  });
});
