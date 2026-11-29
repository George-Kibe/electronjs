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
    const out = affineGrid(grid, H, { tx0: 0, ty0: 0, tx1: 1, ty1: 1 });
    // Without the cap this takes minutes, past the test's timeout.
    const px = (x: number, y: number) => [
      ...out.get('0,0')!.data.subarray((y * TILE_SIZE + x) * 4, (y * TILE_SIZE + x) * 4 + 4),
    ];
    expect(px(110, 60)).toEqual([10, 200, 30, 255]); // well inside (near the bottom edge the source is magnified)
    expect(px(10, 10)[3]).toBe(0);
  });

  it('any convex quad works: w is positive over the source, also where the last coefficient would be 0', () => {
    const cases: Array<[number[], Array<[number, number]>]> = [
      // From (0,100)–(200,200): no representative with h8 = 1 (h8 = 0 when anchored at the origin).
      [
        [0, 100, 200, 200],
        [
          [0, 100],
          [200, 100],
          [150, 200],
          [50, 200],
        ],
      ],
      // From (100,50)–(300,150): anchored at the origin, w would be negative throughout.
      [
        [100, 50, 300, 150],
        [
          [100, 50],
          [300, 50],
          [220, 150],
          [180, 150],
        ],
      ],
    ];
    for (const [[x0, y0, x1, y1], quad] of cases) {
      const box: Array<[number, number]> = [
        [x0!, y0!],
        [x1!, y0!],
        [x1!, y1!],
        [x0!, y1!],
      ];
      const H = homographyFromQuads(box, quad);
      box.forEach(([x, y], i) => {
        const w = H[6] * x + H[7] * y + H[8];
        expect(w).toBeGreaterThan(0);
        expect((H[0] * x + H[1] * y + H[2]) / w).toBeCloseTo(quad[i]![0], 6);
        expect((H[3] * x + H[4] * y + H[5]) / w).toBeCloseTo(quad[i]![1], 6);
      });
      // And the resampling fills it.
      const grid = TileGrid.filled(x1!, y1!, [200, 0, 0, 255]);
      const out = affineGrid(grid, H, { tx0: 0, ty0: 0, tx1: 2, ty1: 2 });
      const mid = [(quad[0]![0] + quad[2]![0]) / 2, (quad[0]![1] + quad[2]![1]) / 2];
      const t = out.get('0,0')!;
      const i = (Math.round(mid[1]!) * TILE_SIZE + Math.round(mid[0]!)) * 4;
      expect([...t.data.subarray(i, i + 4)]).toEqual([200, 0, 0, 255]);
    }
  });
});
