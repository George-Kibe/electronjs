import { TILE_SIZE, type Tile } from './tile';

/**
 * CPU reference of reduce.frag: a tile at 1/2^level of its size, premultiplied, each pixel the average of a square
 * of 2^level × 2^level.
 */
export function reduceTile(tile: Tile, level: number): Uint8ClampedArray {
  const step = 1 << level;
  const size = TILE_SIZE >> level;
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let dy = 0; dy < step; dy++)
        for (let dx = 0; dx < step; dx++) {
          const i = ((y * step + dy) * TILE_SIZE + x * step + dx) * 4;
          const alpha = tile.data[i + 3]! / 255;
          for (let c = 0; c < 3; c++) sum[c]! += tile.data[i + c]! * alpha;
          sum[3]! += tile.data[i + 3]!;
        }
      out.set(
        sum.map((v) => v / (step * step)),
        (y * size + x) * 4,
      );
    }
  return out;
}
