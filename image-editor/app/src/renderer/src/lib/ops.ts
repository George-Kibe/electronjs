import type { PackedTiles } from '../engine/io/iep';
import { filterReach } from '../engine/ops/filters';
import { runSegment } from './ai';
import type { LayerTiles, OpsJob } from '../engine/ops/jobs';
import { freeBuffers } from '../engine/tiles/free';
import { parseTileKey, TILE_SIZE, tileKeysInRect, type TileKey } from '../engine/tiles/tile';
import type { OpsRequest, OpsResponse, PackedBatch, PackRequest } from '../workers/ops.worker';

/**
 * Client for the ops workers of this window, each started on first use. The first runs every kind of job; those
 * that split well into bands of tile rows use the others too (NFR-PERF-05).
 */
const workers: Array<Worker | undefined> = [];
// Four: more workers than physical cores did not help on a 4-core / 8-thread laptop.
const POOL_SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
let seq = 0;
const pending = new Map<
  number,
  { worker: Worker; resolve(v: unknown): void; reject(e: Error): void; onProgress?(p: number): void }
>();

function ops(i = 0): Worker {
  return (workers[i] ??= start(i));
}

function start(i: number): Worker {
  const worker = new Worker(new URL('../workers/ops.worker.ts', import.meta.url), {
    type: 'module',
    name: `ops-${i}`,
  });
  worker.onmessage = (event: MessageEvent<OpsResponse>) => {
    const msg = event.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if ('progress' in msg) return p.onProgress?.(msg.progress);
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.message));
  };
  worker.onerror = (e) => {
    console.error(`[ops worker ${i}] crashed`, e.message);
    workers[i] = undefined;
    for (const [id, p] of pending) {
      if (p.worker !== worker) continue;
      pending.delete(id);
      p.reject(new Error('The image worker stopped unexpectedly. Try again.'));
    }
  };
  return worker;
}

/** Runs a pixel job in the ops worker (the editor's `runOps`). Filters, adjustments and gradients are shared out. */
export function runOps(job: OpsJob, onProgress?: (p: number) => void): Promise<LayerTiles[]> {
  if (job.op === 'filter') return inBands(job, Math.ceil(filterReach(job.filter) / TILE_SIZE), onProgress);
  if (job.op === 'gradient' || job.op === 'adjust') return inBands(job, 0, onProgress);
  if (job.op === 'segment' || job.op === 'segmentRgb') return runSegment(job, onProgress);
  return post(ops(), job, onProgress);
}

function post(
  worker: Worker,
  job: OpsJob,
  onProgress?: (p: number) => void,
  transfer: Transferable[] = [],
): Promise<LayerTiles[]> {
  return request(worker, { job }, transfer, onProgress);
}

function request<T>(
  worker: Worker,
  what: { job: OpsJob } | { pack: PackRequest },
  transfer: Transferable[],
  onProgress?: (p: number) => void,
): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { worker, resolve: resolve as (v: unknown) => void, reject, onProgress });
    worker.postMessage({ id, ...what } satisfies OpsRequest, transfer);
  });
}

/**
 * The tiles copied into one buffer, as views on it: one memcpy and a transfer instead of cloning many small
 * arrays (the live tiles themselves must never be transferred away).
 */
function packed(
  tiles: LayerTiles['tiles'],
  into?: ArrayBuffer,
): { tiles: LayerTiles['tiles']; buffer: ArrayBuffer } {
  const bytes = tiles.reduce((n, [, t]) => n + t.byteLength, 0);
  const buffer = into && into.byteLength >= bytes ? into : new ArrayBuffer(bytes);
  let at = 0;
  const out = tiles.map(([k, t]): [TileKey, Uint8Array] => {
    const view = new Uint8Array(buffer, at, t.byteLength);
    view.set(t);
    at += t.byteLength;
    return [k, view];
  });
  return { tiles: out, buffer };
}

/** Batches of tiles that wait to be compressed, and how many each worker has. */
const waiting: Array<PackRequest & { resolve(v: PackedTiles): void; reject(e: Error): void }> = [];
const packing = new Array<number>(POOL_SIZE).fill(0);
/** Buffers that came back from the workers, for the next batches. */
const spare: ArrayBuffer[] = [];

/**
 * Compresses tiles for a project file in all the workers. A worker gets the next batch while it is busy with one, and no
 * more: then it is never idle, other jobs soon get their turn, and few pixels are copied ahead of time.
 */
export function packTiles(tiles: PackRequest['tiles'], channels: 1 | 4): Promise<PackedTiles> {
  return new Promise((resolve, reject) => {
    waiting.push({ tiles, channels, resolve, reject });
    packNext();
  });
}

function packNext(): void {
  while (waiting.length > 0) {
    const worker = packing.indexOf(Math.min(...packing));
    if (packing[worker]! >= 2) return;
    const { tiles, channels, resolve, reject } = waiting.shift()!;
    const copy = packed(tiles, spare.pop());
    packing[worker]!++;
    request<PackedBatch>(ops(worker), { pack: { tiles: copy.tiles, channels } }, [copy.buffer])
      .then(({ bytes, crc, used }) => {
        spare.push(used);
        resolve({ bytes, crc });
      }, reject)
      .finally(() => {
        packing[worker]!--;
        packNext();
      });
  }
  if (packing.every((batches) => batches === 0)) freeBuffers(spare.splice(0));
}

/** Starts the workers ahead of use (module load and start-up take a while), when the page is idle. */
export function warmUpOps(): void {
  for (let i = 0; i < POOL_SIZE; i++) ops(i);
}

/**
 * A job in bands of tile rows, one per worker. Each band gets only the tiles it reads: its own rows and
 * `margin` tile rows above and below (a filter's reach; the others read none).
 */
async function inBands(
  job: Extract<OpsJob, { op: 'filter' | 'gradient' | 'adjust' }>,
  margin: number,
  onProgress?: (p: number) => void,
): Promise<LayerTiles[]> {
  const keys =
    job.op === 'adjust'
      ? job.layer.tiles.map(([k]) => k)
      : (job.keys ?? tileKeysInRect(0, 0, job.size.width, job.size.height));
  const rows = [...new Set(keys.map((k) => parseTileKey(k)[1]))].sort((a, b) => a - b);
  if (rows.length === 0) return [{ id: job.layer.id, tiles: [] }];
  const bands = Math.min(POOL_SIZE, rows.length);
  const from = (b: number) => Math.floor((b * rows.length) / bands);
  const progress = new Array<number>(bands).fill(0);
  let over = false;
  const parts = await Promise.all(
    Array.from({ length: bands }, (_, b) => {
      const mine = new Set(rows.slice(from(b), from(b + 1)));
      const lo = Math.min(...mine) - margin;
      const hi = Math.max(...mine) + margin;
      const near = (k: TileKey) => {
        const ty = parseTileKey(k)[1];
        return ty >= lo && ty <= hi;
      };
      const layer = packed(job.layer.tiles.filter(([k]) => near(k)));
      const selection = job.selection
        ? packed(job.selection.filter(([k]) => mine.has(parseTileKey(k)[1])))
        : null;
      const input = {
        layer: { id: job.layer.id, tiles: layer.tiles },
        selection: selection?.tiles ?? null,
      };
      const band: OpsJob =
        job.op === 'adjust'
          ? { ...job, ...input }
          : { ...job, ...input, keys: keys.filter((k) => mine.has(parseTileKey(k)[1])) };
      const transfer = selection ? [layer.buffer, selection.buffer] : [layer.buffer];
      return post(
        ops(b),
        band,
        (p) => {
          progress[b] = p;
          // When a band fails, so does the job, but the other bands work on: whoever waited must not hear of them.
          if (!over) onProgress?.(progress.reduce((x, y) => x + y, 0) / bands);
        },
        transfer,
      );
    }),
  ).finally(() => (over = true));
  return [{ id: job.layer.id, tiles: parts.flatMap((p) => p[0]?.tiles ?? []) }];
}
