import { describe, expect, it } from 'vitest';
import { reduceTile } from './reduce';
import { createTile, TILE_BYTES, TILE_SIZE } from './tile';

/** A tile whose pixel at (x, y) is `at(x, y)`, straight RGBA. */
function tileOf(at: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(TILE_BYTES);
  for (let y = 0; y < TILE_SIZE; y++)
    for (let x = 0; x < TILE_SIZE; x++) data.set(at(x, y), (y * TILE_SIZE + x) * 4);
  return createTile(data);
}
const pixel = (data: Uint8ClampedArray, size: number, x: number, y: number) => [
  ...data.subarray((y * size + x) * 4, (y * size + x) * 4 + 4),
];

/** The reference that the GPU tests hold reduce.frag to (docs/02 §5.2). */
describe('reduceTile', () => {
  it.each([1, 2, 3, 4, 5])('keeps one colour as it is, %i times halved', (level) => {
    const size = TILE_SIZE >> level;
    const out = reduceTile(
      tileOf(() => [200, 100, 50, 255]),
      level,
    );
    expect(out.length).toBe(size * size * 4);
    expect(pixel(out, size, 0, 0)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, size, size - 1, size - 1)).toEqual([200, 100, 50, 255]);
  });

  it('averages the square of pixels under each one', () => {
    // Columns 0 | 100 | 0 | 100 …, and 40 more in every other row: 2 × 2 of them average to 70.
    const out = reduceTile(
      tileOf((x, y) => [(x % 2) * 100 + (y % 2) * 40, 2 * (x % 100), 2 * (y % 100), 255]),
      1,
    );
    expect(pixel(out, 128, 3, 5)).toEqual([70, 6 + 7, 10 + 11, 255]);
  });

  it('is premultiplied: the colour of transparent pixels does not show', () => {
    const out = reduceTile(
      tileOf((x) => (x % 2 ? [0, 255, 0, 0] : [255, 0, 0, 255])),
      1,
    );
    expect(pixel(out, 128, 0, 0)).toEqual([128, 0, 0, 128]); // half of red, no green
  });
});
