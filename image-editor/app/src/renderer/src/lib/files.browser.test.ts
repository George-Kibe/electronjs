import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PORT_MESSAGE } from '@shared/constants';
import { IEP_LIMITS } from '@shared/iep-schema';
import { FilePieces, type IpcResult } from '@shared/ipc-contract';
import { createRasterLayer, Document } from '../engine/doc/document';
import { previewSource } from '../engine/doc/preview';
import { readIep, writeIep } from '../engine/io/iep';
import { toSnapshot } from '../engine/io/snapshot';
import { TILE_BYTES, TileGrid } from '../engine/tiles/tile';
import { saveProject } from './files';

/** Saving for real, in headless Chromium: the workers compress, draw and hand over. The test stands in for main. */

const write = vi.hoisted(() => ({
  begin: vi.fn(),
  end: vi.fn(async () => undefined),
  cancel: vi.fn(async () => undefined),
}));
vi.mock('./api', () => ({ api: { write } }));
vi.mock('./ai', () => ({ runSegment: vi.fn() })); // it needs the preload bridge

type Answer = IpcResult<void>;
const FINE: Answer = { ok: true, data: undefined };

/** Main's end of a write, which refuses what main would. `answer` says what it replies to message `n`, and how soon. */
function main(answer: (n: number) => Answer | Promise<Answer> = () => FINE) {
  const got = { pieces: [] as Uint8Array[], messages: 0, unanswered: 0, most: 0 };
  write.begin.mockImplementation(async () => {
    const id = crypto.randomUUID();
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = async ({ data }: MessageEvent<FilePieces>) => {
      got.pieces.push(...data.pieces);
      got.most = Math.max(got.most, ++got.unanswered);
      const refused = FilePieces.safeParse(data).error;
      const reply: Answer = refused
        ? { ok: false, error: { code: 'VALIDATION_FAILED', message: refused.message } }
        : await answer(got.messages++);
      got.unanswered--;
      port1.postMessage(reply);
    };
    // As the preload does it, a moment after the call has returned.
    setTimeout(() =>
      window.postMessage({ type: PORT_MESSAGE, requestId: id }, window.location.origin, [port2]),
    );
    return { id };
  });
  return got;
}

/** Noise, which does not get smaller: some 26 MB, so five messages. */
function document(): Document {
  const [width, height] = [1500, 1100];
  let seed = 1;
  const layers = Array.from({ length: 4 }, (_, n) => {
    const rgba = new Uint8Array(width * height * 4);
    const px = new Uint32Array(rgba.buffer);
    for (let i = 0; i < px.length; i++) px[i] = seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return createRasterLayer(`Layer ${n}`, TileGrid.fromRgba(width, height, rgba));
  });
  return new Document(width, height, layers, { name: 'Noise' });
}

const doc = document();
const to = { recovery: crypto.randomUUID() };
const save = () => saveProject(toSnapshot(doc), previewSource(doc), to, '1.2.3');

async function joined(pieces: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await new Blob(pieces as Uint8Array<ArrayBuffer>[]).arrayBuffer());
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(new Date(2026, 11, 27, 12)); // zip files hold the time
});
afterEach(() => vi.useRealTimers());
vi.setConfig({ testTimeout: 60_000 }); // the first one also starts the workers, which a busy machine takes long for

it('hands main the same file as one thread would write, with a preview at its end', async () => {
  const got = main();
  const thumbnail = await save();
  expect(write.begin).toHaveBeenCalledExactlyOnceWith(to);
  expect(write.end).toHaveBeenCalledOnce();
  expect(write.cancel).not.toHaveBeenCalled();
  expect(got.messages).toBeGreaterThan(3); // more than may be on their way at once
  const file = await joined(got.pieces);

  const alone: Uint8Array[] = [];
  await writeIep(toSnapshot(doc), { appVersion: '1.2.3', write: (piece) => void alone.push(piece) });
  // All but the list of files at its end, which here also names the preview.
  const layers = (await joined(alone)).subarray(0, -1000);
  expect(same(file.subarray(0, layers.length), layers)).toBe(true);
  const read = readIep(file, { maxTileBytes: 1e9 });
  expect(read.readOnlyReason).toBeNull();
  expect(read.doc.layers).toHaveLength(4);

  const pngs = [file.subarray(file.lastIndexOf(0x89)), thumbnail!].map((bytes) => bytes.slice(0, 4));
  expect(pngs[1]).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  // The document's own pixels never left.
  expect(
    doc.layers.every(
      (l) => l.type === 'raster' && [...l.tiles.entries()].every(([, t]) => t.data.byteLength === TILE_BYTES),
    ),
  ).toBe(true);
});

it('saves as many small layers as a document can have', async () => {
  const got = main();
  const layers = Array.from({ length: IEP_LIMITS.maxLayers }, (_, n) =>
    createRasterLayer(`Dot ${n}`, TileGrid.fromRgba(2, 1, new Uint8Array([n, n >> 8, 9, 255, 1, 2, 3, 255]))),
  );
  const dots = new Document(300, 200, layers, { name: 'Dots' });
  await saveProject(toSnapshot(dots), previewSource(dots), to, '1.2.3');
  expect(write.end).toHaveBeenCalledOnce();
  const read = readIep(await joined(got.pieces), { maxTileBytes: 1e9 });
  expect(read.doc.layers.map((l) => l.name)).toEqual(layers.map((l) => l.name));
});

it('waits for main: three messages are on their way, and no more', async () => {
  let go = () => {};
  const held = new Promise<Answer>((resolve) => (go = () => resolve(FINE)));
  const got = main(() => held);
  const saved = save();
  await vi.waitFor(() => expect(got.messages).toBe(3), { timeout: 10_000 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(got.messages).toBe(3);
  go();
  await saved;
  expect(got.most).toBe(3);
  expect(got.unanswered).toBe(0);
  expect(write.end).toHaveBeenCalledOnce();
});

it('stops as soon as main cannot write', async () => {
  const error = { code: 'WRITE_FAILED' as const, message: 'Could not save — the disk is full.' };
  const got = main((n) => (n < 2 ? FINE : { ok: false, error }));
  await expect(save()).rejects.toThrow(error.message);
  expect(got.messages).toBeLessThanOrEqual(5);
  expect(write.end).not.toHaveBeenCalled();
  expect(write.cancel).toHaveBeenCalledOnce();
});

it('cancels when main cannot put the file in its place', async () => {
  main();
  write.end.mockRejectedValueOnce(new Error('Could not save — no permission.'));
  await expect(save()).rejects.toThrow('no permission');
  expect(write.cancel).toHaveBeenCalledOnce();
});
