/// <reference lib="webworker" />
import type { EncodeReply, RendererToCodec } from '@shared/codec-protocol';
import { CODEC_CHUNK_BYTES } from '@shared/constants';
import type { ExportOptions } from '@shared/export-options';
import { flatten } from '../engine/doc/flatten';
import { drawPreview, type PreviewSample } from '../engine/doc/preview';
import { clipToSelection, type SelectionClip } from '../engine/doc/selection';
import { IepError, readIep } from '../engine/io/iep';
import { PsdError, readPsdFile } from '../engine/io/psd';
import { writePsdFile } from '../engine/io/psd-write';
import { snapshotLayers, type DocSnapshot, type LayerSnapshot } from '../engine/io/snapshot';
import { freeBuffers } from '../engine/tiles/free';

/**
 * File worker (docs/02 §2): reading `.iep`, PSD import and export, flattening for export, and previews. Keeps full-canvas
 * buffers and untrusted project parsing off the UI thread. Export pixels stream from here straight to the
 * codec host over a MessagePort the page transfers in.
 */
export type FilesRequest =
  | { op: 'readIep'; bytes: Uint8Array; maxTileBytes: number }
  /** PSD import (FR-DOC-07): parsed here, never on the page (docs/06 §2). */
  | { op: 'readPsd'; bytes: Uint8Array; maxBytes: number }
  /** PSD export (FR-DOC-08). */
  | { op: 'writePsd'; doc: DocSnapshot }
  /** The picture of a sample (doc/preview.ts) as PNG, and the same again at most `smaller` pixels wide and high. */
  | { op: 'pictures'; sample: PreviewSample; smaller: number }
  /** Clipboard copy (FR-DOC-12): the snapshot's composite as PNG, transparency kept; only the selection, if any. */
  | { op: 'encodePng'; doc: DocSnapshot; selection?: SelectionClip | null }
  | {
      op: 'export';
      doc: DocSnapshot;
      /** Documents with the same version flatten to the same pixels; the last flatten is reused. */
      version: number;
      options: ExportOptions;
      port: MessagePort;
    };

export type FilesResponse =
  | { id: number; ok: true; result: unknown }
  | {
      id: number;
      ok: false;
      message: string;
      code: 'INVALID_PROJECT' | 'INVALID_PSD' | 'CODEC' | 'INTERNAL';
    }
  | { id: number; progress: number };

/** Two PNGs of a document. */
export type Pictures = { picture: Uint8Array; small: Uint8Array };

declare const self: DedicatedWorkerGlobalScope;

const layersOf = (doc: DocSnapshot) => snapshotLayers(doc.layers);

/** Every tile buffer in the tree (transferred back to the page instead of copied). */
function tileBuffers(layers: LayerSnapshot[], out: ArrayBuffer[] = []): ArrayBuffer[] {
  for (const l of layers) {
    if (l.type === 'group') tileBuffers(l.children, out);
    else if (l.type === 'raster' || l.type === 'text' || l.type === 'shape')
      for (const [, t] of l.tiles) out.push(t.buffer as ArrayBuffer);
  }
  return out;
}

async function pictures(sample: PreviewSample, smaller: number): Promise<Pictures> {
  const { width, height, rgba } = drawPreview(sample);
  const whole = new OffscreenCanvas(width, height);
  whole
    .getContext('2d')!
    .putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const png = async (canvas: OffscreenCanvas) =>
    new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  const scale = Math.min(1, smaller / Math.max(width, height));
  const small = new OffscreenCanvas(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  );
  const context = small.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(whole, 0, 0, small.width, small.height);
  return { picture: await png(whole), small: await png(small) };
}

async function encodePng(doc: DocSnapshot, selection?: SelectionClip | null): Promise<Uint8Array> {
  const full = flatten(layersOf(doc), doc.width, doc.height);
  // The selection's coverage applies to the composite, not to each layer (soft edges stay exact).
  const { rgba, width, height } = selection
    ? clipToSelection(full, doc.width, selection)
    : { rgba: full, width: doc.width, height: doc.height };
  const canvas = new OffscreenCanvas(width, height);
  // Both buffers are plain ArrayBuffers (never shared), so the cast is safe.
  canvas
    .getContext('2d')!
    .putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

let cache: { version: number; width: number; height: number; rgba: Uint8ClampedArray } | null = null;

function flattened(doc: DocSnapshot, version: number, progress: (p: number) => void): Uint8ClampedArray {
  if (cache && cache.version === version && cache.width === doc.width && cache.height === doc.height)
    return cache.rgba;
  cache = null; // release the old buffer before allocating a new one
  const rgba = flatten(layersOf(doc), doc.width, doc.height, (done, total) => progress((done / total) * 0.5));
  cache = { version, width: doc.width, height: doc.height, rgba };
  return rgba;
}

/** Streams pixels to the codec host and waits for the encoded file bytes. */
function encodeOverPort(
  port: MessagePort,
  rgba: Uint8ClampedArray,
  doc: DocSnapshot,
  options: ExportOptions,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    port.onmessage = (event: MessageEvent<EncodeReply>) => {
      port.close();
      if (event.data.type === 'encoded') resolve(event.data.bytes);
      else reject(Object.assign(new Error(event.data.message), { codec: true }));
    };
    port.addEventListener('close', () =>
      reject(Object.assign(new Error('The image encoder stopped unexpectedly. Try again.'), { codec: true })),
    );
    const send = (m: RendererToCodec) => port.postMessage(m);
    send({ type: 'encode-start', width: doc.width, height: doc.height, options, exif: doc.exif });
    for (let offset = 0; offset < rgba.byteLength; offset += CODEC_CHUNK_BYTES) {
      // Structured-cloned, not transferred: Electron's MessagePortMain (the codec host's end) cannot
      // receive transferred ArrayBuffers. The chunk is copied out first, because cloning a view clones the
      // whole buffer behind it.
      const data = new Uint8Array(rgba.slice(offset, offset + CODEC_CHUNK_BYTES).buffer);
      send({ type: 'chunk', offset, data });
    }
    send({ type: 'encode-end' });
    port.start();
  });
}

self.onmessage = async (event: MessageEvent<{ id: number } & FilesRequest>) => {
  const { id, ...req } = event.data;
  const reply = (m: FilesResponse, transfer: Transferable[] = []) => self.postMessage(m, transfer);
  const progress = (p: number) => reply({ id, progress: p });
  try {
    if (req.op === 'readIep') {
      const result = readIep(req.bytes, { maxTileBytes: req.maxTileBytes });
      reply({ id, ok: true, result }, [...new Set(tileBuffers(result.doc.layers))]);
    } else if (req.op === 'readPsd') {
      const result = readPsdFile(req.bytes, { maxBytes: req.maxBytes });
      reply({ id, ok: true, result }, [...new Set(tileBuffers(result.doc.layers))]);
    } else if (req.op === 'writePsd') {
      const result = writePsdFile(req.doc);
      reply({ id, ok: true, result }, [result.bytes.buffer as ArrayBuffer]);
    } else if (req.op === 'encodePng') {
      const png = await encodePng(req.doc, req.selection);
      reply({ id, ok: true, result: png }, [png.buffer as ArrayBuffer]);
    } else if (req.op === 'pictures') {
      const result = await pictures(req.sample, req.smaller);
      reply({ id, ok: true, result }, [
        result.picture.buffer as ArrayBuffer,
        result.small.buffer as ArrayBuffer,
      ]);
    } else if (req.op === 'export') {
      const rgba = flattened(req.doc, req.version, progress);
      progress(0.5);
      const bytes = await encodeOverPort(req.port, rgba, req.doc, req.options);
      reply({ id, ok: true, result: bytes }, [bytes.buffer as ArrayBuffer]);
    }
  } catch (err) {
    if (err instanceof IepError) reply({ id, ok: false, code: 'INVALID_PROJECT', message: err.message });
    else if (err instanceof PsdError) reply({ id, ok: false, code: 'INVALID_PSD', message: err.message });
    else if (err instanceof Error && 'codec' in err)
      reply({ id, ok: false, code: 'CODEC', message: err.message });
    else {
      console.error('[files worker]', err);
      reply({ id, ok: false, code: 'INTERNAL', message: 'Something went wrong while processing the file.' });
    }
  } finally {
    freeBuffers(req); // this worker's copy of the document, or the file's bytes
  }
};
