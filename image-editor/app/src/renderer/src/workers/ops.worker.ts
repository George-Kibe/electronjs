/// <reference lib="webworker" />
import { packTiles, type PackedTiles } from '../engine/io/iep';
import { runOpsJob, type LayerTiles, type OpsJob } from '../engine/ops/jobs';
import { freeBuffers } from '../engine/tiles/free';
import type { TileKey } from '../engine/tiles/tile';

/** Tiles to compress for a project file (docs/05 §2.2). */
export type PackRequest = { tiles: Array<[TileKey, Uint8Array]>; channels: 1 | 4 };
/** `used` is the buffer the tiles came in, to be used again: for the next ones that is much faster than fresh memory. */
export type PackedBatch = PackedTiles & { used: ArrayBuffer };
export type OpsRequest = { id: number } & ({ job: OpsJob } | { pack: PackRequest });

/**
 * CPU ops worker (docs/02 §2): filters, resampling, rotation and the like, and the compression of projects, off the UI
 * thread. Results are transferred back, not copied.
 */
export type OpsResponse =
  | { id: number; ok: true; result: LayerTiles[] | PackedBatch }
  | { id: number; ok: false; message: string }
  | { id: number; progress: number };

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (event: MessageEvent<OpsRequest>) => {
  const { id, ...request } = event.data;
  try {
    if ('pack' in request) {
      const { tiles, channels } = request.pack;
      const packed = packTiles(tiles, channels);
      const used = tiles[0]![1].buffer as ArrayBuffer;
      self.postMessage({ id, ok: true, result: { ...packed, used } } satisfies OpsResponse, [
        packed.bytes.buffer as ArrayBuffer,
        used,
      ]);
      return;
    }
    let last = 0;
    const result = runOpsJob(request.job, (p) => {
      // At most ~50 progress messages per job.
      if (p - last >= 0.02 || p >= 1) {
        last = p;
        self.postMessage({ id, progress: p } satisfies OpsResponse);
      }
    });
    const buffers = new Set(result.flatMap((l) => l.tiles.map(([, b]) => b.buffer as ArrayBuffer)));
    self.postMessage({ id, ok: true, result } satisfies OpsResponse, [...buffers]);
  } catch (err) {
    console.error('[ops worker]', err);
    self.postMessage({
      id,
      ok: false,
      message: 'Something went wrong while processing the image.',
    } satisfies OpsResponse);
  } finally {
    freeBuffers(request); // this worker's copy of the pixels
  }
};
