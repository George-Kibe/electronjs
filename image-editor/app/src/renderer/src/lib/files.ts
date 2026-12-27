import type { ExportOptions } from '@shared/export-options';
import type { SelectionClip } from '../engine/doc/selection';
import type { DocSnapshot } from '../engine/io/snapshot';
import type { IepReadResult } from '../engine/io/iep';
import type { PsdImport } from '../engine/io/psd';
import type { PsdExport } from '../engine/io/psd-write';
import type { FilesRequest, FilesResponse } from '../workers/files.worker';
import { api } from './api';
import { codecPort } from './codec';
import { conversionPort } from './conversion-port';

/** Client for the file worker (one per window, created on first use). */
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<
  number,
  { resolve(v: unknown): void; reject(e: Error): void; onProgress?(p: number): void; onPort?(): void }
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
    if ('needsPort' in msg) {
      p.onPort?.();
      const from = worker!;
      void conversionPort().then((port) =>
        from.postMessage({ id: msg.id, op: 'port', port }, port ? [port] : []),
      );
      return;
    }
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
  onPort?: () => void,
): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress, onPort });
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
 * crafted file cannot hang the window, and the next request starts a fresh worker. Converting its colours to
 * sRGB may take as long again.
 */
export function readPsdBytes(bytes: Uint8Array, timeoutMs = 60_000): Promise<PsdImport> {
  let timer = 0;
  let restart = () => undefined as void;
  const parse = request<PsdImport>(
    { op: 'readPsd', bytes, maxBytes: MAX_PROJECT_TILE_BYTES },
    [bytes.buffer as ArrayBuffer],
    undefined,
    () => restart(),
  );
  const timeout = new Promise<never>((_, reject) => {
    const stop = () => {
      const w = worker;
      worker = null;
      w?.terminate();
      for (const p of pending.values())
        p.reject(new Error('Opening the PSD took too long, so it was stopped.'));
      pending.clear();
      reject(new Error('Opening the PSD took too long, so it was stopped.'));
    };
    restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(stop, timeoutMs);
    };
    restart();
  });
  return Promise.race([parse, timeout]).finally(() => window.clearTimeout(timer));
}

/** The document as a PSD (FR-DOC-08), written in the file worker; `notices` lists what became pixels. */
export function writePsdBytes(doc: DocSnapshot): Promise<PsdExport> {
  return request({ op: 'writePsd', doc });
}

export function writeProject(doc: DocSnapshot, appVersion: string): Promise<Uint8Array> {
  return request({ op: 'writeIep', doc, appVersion });
}

/** PNG of a snapshot's composite, for Copy / Copy Merged (FR-DOC-12). */
export function encodeClipboardPng(doc: DocSnapshot, selection?: SelectionClip | null): Promise<Uint8Array> {
  return request({ op: 'encodePng', doc, selection });
}

/** A 256 px PNG of the composite for the recent-files list, or null if it cannot be made here. */
export function thumbnailPng(doc: DocSnapshot): Promise<Uint8Array | null> {
  return request({ op: 'thumbnail', doc, maxSide: 256 });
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
