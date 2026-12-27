import { inflateRawSync } from 'node:zlib';
import fc from 'fast-check';
import { deflateSync, inflateSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { TILE_BYTES, TILE_SIZE } from '../tiles/tile';
import { deflateBound, deflatePixels } from './deflate';

function compress(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(3 + deflateBound(data.byteLength)).fill(7);
  const end = deflatePixels(data, out, 3);
  expect([...out.subarray(0, 3)]).toEqual([7, 7, 7]); // nothing before its place
  return out.slice(3, end);
}

/** Two inflaters that know nothing of each other must both give the pixels back. */
function comesBack(data: Uint8Array): Uint8Array {
  const compressed = compress(data);
  expect(compressed.byteLength).toBeLessThanOrEqual(deflateBound(data.byteLength));
  expect(Buffer.compare(inflateRawSync(compressed), data)).toBe(0);
  expect(Buffer.compare(inflateSync(compressed), data)).toBe(0);
  return compressed;
}

const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 2 ** 32;
};
const tile = (pixel: (x: number, y: number) => readonly number[]): Uint8Array => {
  const data = new Uint8Array(TILE_BYTES);
  for (let y = 0; y < TILE_SIZE; y++)
    for (let x = 0; x < TILE_SIZE; x++) data.set(pixel(x, y), (y * TILE_SIZE + x) * 4);
  return data;
};

/** Soft shapes, with or without the grain of a photo. */
const photo = (grain: number, seed = 1) => {
  const next = random(seed);
  const v = (x: number, y: number, k: number) =>
    128 + 90 * Math.sin(x / 40 + k) * Math.cos(y / 55 - k) + grain * (next() - 0.5);
  return tile((x, y) => [v(x, y, 0), v(x, y, 1), v(x, y, 2), 255]);
};
const next = random(3);
const TILES: Array<[string, Uint8Array]> = [
  ['a photo with grain', photo(20)],
  ['a smooth photo', photo(0)],
  ['noise', tile(() => [next() * 256, next() * 256, next() * 256, next() * 256])],
  ['one colour', tile(() => [10, 20, 30, 255])],
  ['nothing', new Uint8Array(TILE_BYTES)],
  ['one pixel on nothing', tile((x, y) => (x === 200 && y === 100 ? [1, 2, 3, 4] : [0, 0, 0, 0]))],
  ['the last pixel on nothing', tile((x, y) => (x === 255 && y === 255 ? [1, 2, 3, 4] : [0, 0, 0, 0]))],
  ['a disc', tile((x, y) => (Math.hypot(x - 128, y - 128) < 90 ? [200, 30, 40, 255] : [0, 0, 0, 0]))],
  ['checks', tile((x, y) => ((x + y) % 2 ? [0, 0, 0, 255] : [255, 255, 255, 255]))],
  ['a ramp', tile((x) => [x, x, x, 255])],
  // Repeats exactly as far back as deflate can point, and a row further.
  ['every 32 rows the same', tile((x, y) => [x, y % 32, (x * 7) ^ (y % 32), 255])],
  ['every 33 rows the same', tile((x, y) => [x, y % 33, (x * 7) ^ (y % 33), 255])],
];

describe('tiles as raw deflate (docs/05 §2.2)', () => {
  it.each(TILES)('%s comes back exactly', (_, data) => void comesBack(data));

  it('masks, of one byte a pixel, too', () => {
    const soft = new Uint8Array(TILE_SIZE * TILE_SIZE);
    for (let i = 0; i < soft.length; i++) soft[i] = 2 * Math.hypot((i % 256) - 128, (i >> 8) - 128);
    expect(comesBack(soft).byteLength).toBeLessThan(soft.byteLength * 0.6);
  });

  it('whatever the pixels are', () => {
    // Pixels from a small set of colours, in runs, so that there are repeats of all lengths and distances.
    const runs = fc.array(fc.tuple(fc.nat(11), fc.oneof(fc.integer({ min: 1, max: 9 }), fc.nat(400))), {
      minLength: 1,
      maxLength: 400,
    });
    const colors = fc.uint8Array({ minLength: 48, maxLength: 48 });
    fc.assert(
      fc.property(colors, runs, fc.integer({ min: 1, max: 5 }), (palette, list, times) => {
        const pixels = list.flatMap(([color, length]) => new Array<number>(length).fill(color));
        const all = Array.from({ length: times }, () => pixels).flat();
        const data = new Uint8Array(Math.min(all.length, TILE_SIZE * TILE_SIZE) * 4);
        for (let i = 0; i < data.length / 4; i++)
          data.set(palette.subarray(all[i]! * 4, all[i]! * 4 + 4), i * 4);
        if (data.length) comesBack(data);
      }),
      { numRuns: 200 },
    );
  });

  it('also when some values are so rare that their codes would be too long', () => {
    // Fibonacci's numbers as counts give the longest codes there are: 25 bits here, and only 12 are allowed.
    const counts = [1, 1];
    while (counts.reduce((a, b) => a + b) + counts.at(-1)! + counts.at(-2)! <= TILE_BYTES)
      counts.push(counts.at(-1)! + counts.at(-2)!);
    const values = counts.flatMap((n, value) => new Array<number>(n).fill(value * 9));
    const shuffle = random(5);
    const data = new Uint8Array(TILE_BYTES);
    for (let i = 0; i < values.length; i++) {
      const j = Math.floor(shuffle() * (i + 1));
      data[i] = data[j]!;
      data[j] = values[i]!;
    }
    expect(comesBack(data).byteLength).toBeLessThan(TILE_BYTES / 2.5);
  });

  it('takes little more room than fflate at its fastest, and noise hardly more than it is', () => {
    const over = (data: Uint8Array) => compress(data).byteLength / deflateSync(data, { level: 1 }).byteLength;
    expect(over(photo(20))).toBeLessThan(1.03);
    expect(over(photo(0))).toBeLessThan(1.16);
    const [, noise] = TILES.find(([name]) => name === 'noise')!;
    expect(compress(noise).byteLength).toBe(TILE_BYTES + 5 * 5); // stored, in five blocks
  });
});
