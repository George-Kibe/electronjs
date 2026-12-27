import { expect, it, vi } from 'vitest';
import { defaultAdjustment } from '../engine/ops/adjust';
import { runOpsJob, type OpsJob } from '../engine/ops/jobs';
import { TILE_BYTES, TILE_SIZE, tileKeysInRect, type TileKey } from '../engine/tiles/tile';
import { runOps } from './ops';

vi.mock('./ai', () => ({ runSegment: vi.fn() })); // it needs the preload bridge

/** The ops workers for real, in headless Chromium: jobs shared out over them. */

const size = { width: 900, height: 1500 }; // 4 × 6 tiles: a band for every worker
const tiles = tileKeysInRect(0, 0, size.width, size.height).map((key, n): [TileKey, Uint8Array] => {
  const data = new Uint8Array(TILE_BYTES);
  for (let i = 0; i < data.length; i++) data[i] = (i * (n + 3) + (i >> 10)) & 255;
  return [key, data];
});
// Part of the picture, unevenly: a column of tiles is not selected at all.
const selection = tiles
  .filter(([key]) => !key.startsWith('1,'))
  .map(([key]): [TileKey, Uint8Array] => [
    key,
    Uint8Array.from({ length: TILE_SIZE * TILE_SIZE }, (_, i) => (i % 3 ? 255 : i & 255)),
  ]);
const layer = { id: 'photo', tiles };

const jobs: Array<[string, OpsJob]> = [
  ['a table', { op: 'adjust', layer, adjustment: { kind: 'invert' }, selection: null }],
  ['a colour', { op: 'adjust', layer, adjustment: defaultAdjustment('black-white'), selection }],
  [
    'a filter that reads its neighbours',
    {
      op: 'filter',
      layer,
      filter: { kind: 'gaussian-blur', radius: 40 },
      size,
      selection,
      keys: null,
      preserveAlpha: false,
    },
  ],
];

it.each(jobs)(
  '%s shared out over the workers gives what one piece does (NFR-PERF-05)',
  async (_name, job) => {
    const progress: number[] = [];
    const shared = await runOps(job, (p) => progress.push(p));
    const whole = runOpsJob(job);
    const sorted = (r: typeof whole) => [...r[0]!.tiles].sort(([a], [b]) => (a < b ? -1 : 1));
    expect(shared).toHaveLength(1);
    expect(shared[0]!.id).toBe('photo');
    expect(sorted(shared).map(([key]) => key)).toEqual(sorted(whole).map(([key]) => key));
    const expected = new Map(whole[0]!.tiles);
    const different = shared[0]!.tiles.filter(([key, data]) => {
      const other = expected.get(key)!;
      return data.length !== other.length || data.some((v, i) => v !== other[i]);
    });
    expect(different.map(([key]) => key)).toEqual([]);
    expect(progress.at(-1)).toBeCloseTo(1);
    expect(tiles.every(([, data]) => data.byteLength === TILE_BYTES)).toBe(true); // the layer's own stay here
  },
);
