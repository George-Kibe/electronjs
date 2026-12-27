import { MAX_PIECES } from '@shared/constants';
import type { ExportOptions } from '@shared/export-options';
import type { RequestOf } from '@shared/ipc-contract';
import { ApiError } from '@shared/ipc-errors';
import { samplePreview, type PreviewSource } from '../engine/doc/preview';
import type { SelectionClip } from '../engine/doc/selection';
import type { DocSnapshot } from '../engine/io/snapshot';
import { writeIep, type IepReadResult } from '../engine/io/iep';
import type { PsdImport } from '../engine/io/psd';
import type { PsdExport } from '../engine/io/psd-write';
import type { FilesRequest, FilesResponse, Pictures } from '../workers/files.worker';
import type { WriteRequest, WriteResponse } from '../workers/write.worker';
import { api } from './api';
import { codecPort } from './codec';
import { packTiles } from './ops';
import { portFor } from './ports';

/** Client for the file worker (one per window, created on first use). */
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<
  number,
  { resolve(v: unknown): void; reject(e: Error): void; onProgress?(p: number): void }
>();

function files(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/files.worker.ts', import.meta.url), {
    type: 'module',
    name: 'files',
  });
  worker.onmessage = (event: MessageEvent<FilesResponse>) => {
    const msg = event.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if ('progress' in msg) return p.onProgress?.(msg.progress);
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.message));
  };
  worker.onerror = (e) => {
    console.error('[files worker] crashed', e.message);
    for (const p of pending.values()) p.reject(new Error('The file worker stopped unexpectedly. Try again.'));
    pending.clear();
    worker = null; // a fresh worker is created on the next request
  };
  return worker;
}

function request<T>(
  req: FilesRequest,
  transfer: Transferable[] = [],
  onProgress?: (p: number) => void,
): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    files().postMessage({ id, ...req }, transfer);
  });
}

/** Memory budget for opening projects: tile bytes after inflating (docs/05 §2.4). */
const MAX_PROJECT_TILE_BYTES = 4 * 1024 ** 3;

export function readProject(bytes: Uint8Array): Promise<IepReadResult> {
  return request({ op: 'readIep', bytes, maxTileBytes: MAX_PROJECT_TILE_BYTES }, [
    bytes.buffer as ArrayBuffer,
  ]);
}

/**
 * Opens a PSD in the file worker (FR-DOC-07). A parse that runs past 60 s ends the worker (docs/06 §3): a
 * crafted file cannot hang the window, and the next request starts a fresh worker.
 */
export function readPsdBytes(bytes: Uint8Array, timeoutMs = 60_000): Promise<PsdImport> {
  const parse = request<PsdImport>({ op: 'readPsd', bytes, maxBytes: MAX_PROJECT_TILE_BYTES }, [
    bytes.buffer as ArrayBuffer,
  ]);
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      const w = worker;
      worker = null;
      w?.terminate();
      for (const p of pending.values())
        p.reject(new Error('Opening the PSD took too long, so it was stopped.'));
      pending.clear();
      reject(new Error('Opening the PSD took too long, so it was stopped.'));
    }, timeoutMs);
  });
  return Promise.race([parse, timeout]).finally(() => window.clearTimeout(timer));
}

/** The document as a PSD (FR-DOC-08), written in the file worker; `notices` lists what became pixels. */
export function writePsdBytes(doc: DocSnapshot): Promise<PsdExport> {
  return request({ op: 'writePsd', doc });
}

/** The longest side of the preview in a project file, and of the pictures in lists. */
const PREVIEW_SIDE = 1024;
const THUMBNAIL_SIDE = 256;

/** Has the worker draw a document small. The page copies what that takes, a few milliseconds at a time. */
async function pictures(source: PreviewSource, maxSide: number): Promise<Pictures> {
  let since = performance.now();
  const { sample, buffers } = await samplePreview(source, maxSide, async () => {
    if (performance.now() - since < 4) return;
    // Not `yield()`: that would go on before the messages of the workers that compress meanwhile.
    await scheduler.postTask(() => undefined);
    since = performance.now();
  });
  return request({ op: 'pictures', sample, smaller: THUMBNAIL_SIDE }, buffers);
}

/** A 256 px PNG of the composite for the recent-files list (FR-GEN-08). */
export async function thumbnailPng(source: PreviewSource): Promise<Uint8Array> {
  return (await pictures(source, THUMBNAIL_SIDE)).picture;
}

/**
 * Saves a document as a project, to a file of the user's or as a recovery snapshot. The ops workers compress it, and what
 * is ready goes on to the disk (docs/02 §7.2). Returns a thumbnail, or null if there is none.
 */
export async function saveProject(
  doc: DocSnapshot,
  source: PreviewSource,
  to: RequestOf<'write.begin'>,
  appVersion: string,
): Promise<Uint8Array | null> {
  const { id } = await api.write.begin(to);
  const drawn = pictures(source, PREVIEW_SIDE).catch((err: unknown) => {
    console.warn('[files] saved without a preview', err);
    return null;
  });
  let file: FileWriter | undefined;
  try {
    const writer = (file = new FileWriter(
      await portFor(id, 'Could not save. Your document is unchanged. Try again.'),
    ));
    await writeIep(doc, {
      appVersion,
      pack: packTiles,
      write: (piece) => writer.add(piece),
      preview: drawn.then((d) => d?.picture ?? null),
    });
    await writer.end();
    await api.write.end(id);
  } catch (err) {
    await api.write.cancel(id).catch(() => undefined);
    throw err;
  } finally {
    file?.close();
  }
  return (await drawn)?.small ?? null;
}

/** A document as the bytes of a project, for another window (FR-DOC-03). */
export async function projectBytes(doc: DocSnapshot, appVersion: string): Promise<Uint8Array> {
  const pieces: Uint8Array[] = [];
  await writeIep(doc, { appVersion, pack: packTiles, write: (piece) => void pieces.push(piece) });
  const out = new Uint8Array(pieces.reduce((n, piece) => n + piece.byteLength, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.byteLength;
  }
  return out;
}

const MESSAGE_BYTES = 4 * 1024 ** 2;
/** Messages on their way: while one is written, the next one is copied. */
const MOST_ON_THEIR_WAY = 3;

/** The pieces of a file, handed to main by a worker of their own (docs/04 §1): some 4 MB in a message, or many small ones. */
class FileWriter {
  private readonly worker = new Worker(new URL('../workers/write.worker.ts', import.meta.url), {
    type: 'module',
    name: 'write',
  });
  private pieces: Uint8Array[] = [];
  private bytes = 0;
  private onTheirWay = 0;
  private failure: Error | null = null;
  private wake = () => {};

  constructor(port: MessagePort) {
    this.worker.postMessage({ port } satisfies WriteRequest, [port]);
    this.worker.onmessage = ({ data }: MessageEvent<WriteResponse>) => {
      this.onTheirWay--;
      if (!data.ok) this.failure ??= new ApiError(data.error);
      this.wake();
    };
    this.worker.onerror = (e) => {
      console.error('[write worker] crashed', e.message);
      this.failure ??= new Error('Could not save. Your document is unchanged. Try again.');
      this.wake();
    };
  }

  /** Takes a piece, which must not be used after that. Resolves when the next one may come. */
  async add(piece: Uint8Array): Promise<void> {
    this.pieces.push(piece);
    this.bytes += piece.byteLength;
    if (this.bytes >= MESSAGE_BYTES || this.pieces.length >= MAX_PIECES) this.send();
    await this.fewerThan(MOST_ON_THEIR_WAY);
  }

  /** Resolves when main has written everything. */
  async end(): Promise<void> {
    this.send();
    await this.fewerThan(1);
  }

  close(): void {
    this.worker.terminate();
  }

  private send(): void {
    const { pieces } = this;
    this.pieces = [];
    this.bytes = 0;
    this.onTheirWay++;
    const buffers = new Set(pieces.map((piece) => piece.buffer as ArrayBuffer));
    this.worker.postMessage({ pieces } satisfies WriteRequest, [...buffers]);
  }

  /** Waits until main has answered all but so many messages. Rejects as soon as one has failed. */
  private async fewerThan(messages: number): Promise<void> {
    while (this.onTheirWay >= messages && !this.failure)
      await new Promise<void>((resolve) => (this.wake = resolve));
    if (this.failure) throw this.failure;
  }
}

/** PNG of a snapshot's composite, for Copy / Copy Merged (FR-DOC-12). */
export function encodeClipboardPng(doc: DocSnapshot, selection?: SelectionClip | null): Promise<Uint8Array> {
  return request({ op: 'encodePng', doc, selection });
}

/** Flattens and encodes in the worker + codec host; returns the file bytes (not yet written). */
export async function encodeExport(
  doc: DocSnapshot,
  version: number,
  options: ExportOptions,
  onProgress?: (p: number) => void,
): Promise<Uint8Array> {
  const { requestId } = await api.codec.encode();
  const port = await codecPort(requestId);
  return request({ op: 'export', doc, version, options, port }, [port], onProgress);
}
