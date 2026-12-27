import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runOpsJob, type OpsJob } from '../engine/ops/jobs';
import { TILE_BYTES, type TileKey } from '../engine/tiles/tile';
import type { OpsResponse } from '../workers/ops.worker';

vi.mock('./ai', () => ({ runSegment: vi.fn() }));

/** A worker that waits for the test to answer or to crash it. */
class StandIn {
  static made: StandIn[] = [];
  onmessage: ((event: { data: OpsResponse }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  readonly posted: Array<{ id: number; job: OpsJob }> = [];
  constructor() {
    StandIn.made.push(this);
  }
  postMessage(message: { id: number; job: OpsJob }): void {
    this.posted.push(message);
  }
  answer(): void {
    for (const { id, job } of this.posted.splice(0))
      this.onmessage!({ data: { id, ok: true, result: runOpsJob(job) } });
  }
  report(progress: number): void {
    for (const { id } of this.posted) this.onmessage!({ data: { id, progress } });
  }
}

beforeEach(() => {
  StandIn.made = [];
  vi.resetModules();
  vi.stubGlobal('Worker', StandIn);
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tiles = ['0,-1', '0,0', '1,0', '0,1', '0,2', '0,3'].map((key, n): [TileKey, Uint8Array] => [
  key,
  new Uint8Array(TILE_BYTES).fill(n + 1),
]);
const invert: OpsJob = {
  op: 'adjust',
  layer: { id: 'photo', tiles },
  adjustment: { kind: 'invert' },
  selection: null,
};

it('an adjustment is shared out by rows of tiles, those off the canvas included', async () => {
  const { runOps } = await import('./ops');
  const result = runOps(invert);
  const sent = StandIn.made.map((w) =>
    w.posted.map(({ job }) => (job as typeof invert).layer.tiles.map(([k]) => k)),
  );
  expect(sent).toEqual([[['0,-1']], [['0,0', '1,0']], [['0,1']], [['0,2', '0,3']]]);
  for (const w of StandIn.made) w.answer();
  const [layer] = await result;
  expect(layer!.tiles.map(([k, data]) => [k, data[0], data[3]])).toEqual(
    tiles.map(([k], n) => [k, 255 - (n + 1), n + 1]),
  );
  expect(tiles[0]![1][0]).toBe(1); // the layer's own tiles were copied, not changed
});

it('nothing to adjust: no work, and a layer without changes', async () => {
  const { runOps } = await import('./ops');
  expect(await runOps({ ...invert, layer: { id: 'photo', tiles: [] } })).toEqual([
    { id: 'photo', tiles: [] },
  ]);
  expect(StandIn.made).toEqual([]);
});

it('a worker that crashes fails its job instead of leaving it to wait, and is replaced', async () => {
  const { runOps } = await import('./ops');
  const progress: number[] = [];
  const result = runOps(invert, (p) => progress.push(p));
  const [first, second, ...others] = StandIn.made;
  first!.report(0.4);
  expect(progress).toEqual([0.1]); // of four bands
  second!.onerror!({ message: 'out of memory' });
  await expect(result).rejects.toThrow(/stopped unexpectedly/);
  first!.report(0.8); // too late: the editor would show the job as running again, for good
  expect(progress).toEqual([0.1]);
  first!.answer(); // nobody waits for this either
  for (const w of others) w.answer();

  const again = runOps(invert);
  expect(StandIn.made).toHaveLength(5); // a new one in the second's place, the others are kept
  expect(second!.posted).toHaveLength(1);
  for (const w of StandIn.made) if (w !== second) w.answer();
  expect((await again)[0]!.tiles).toHaveLength(tiles.length);
});
