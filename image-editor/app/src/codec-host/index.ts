import type { MessagePortMain } from 'electron';
import { CODEC_CHUNK_BYTES, MAX_DOCUMENT_SIDE, MAX_INPUT_PIXELS } from '@shared/constants';
import type { CodecJob, CodecToRenderer, EncodeReply, RendererToCodec } from '@shared/codec-protocol';
import { ExportOptions } from '@shared/export-options';
import { profileFits } from '@shared/image/icc';
import { convertToSrgb } from './convert';
import { CodecError, decodeToRgba, toCodecError } from './decode';
import { encodeRgba } from './encode';
import { runBatch, type Segment } from './batch';

/**
 * Codec host utilityProcess (ADR-0008). Parses untrusted image bytes away from main and the renderer, and
 * encodes exports. It never writes user files: results go back over the provided MessagePort.
 */
function send(port: MessagePortMain, message: CodecToRenderer | EncodeReply): void {
  port.postMessage(message);
}

async function decode(job: Extract<CodecJob, { type: 'decode' }>, port: MessagePortMain): Promise<void> {
  try {
    const { header, data } = await decodeToRgba(job.path, job.limitInputPixels);
    send(port, header);
    for (let offset = 0; offset < data.byteLength; offset += CODEC_CHUNK_BYTES) {
      // A copy of the chunk: a view would be cloned with the whole image behind it.
      const chunk = new Uint8Array(data.subarray(offset, offset + CODEC_CHUNK_BYTES));
      send(port, { type: 'chunk', offset, data: chunk });
    }
    send(port, { type: 'done' });
  } catch (err) {
    const e = toCodecError(err);
    send(port, { type: 'error', code: e.code, message: e.message });
  } finally {
    port.close();
  }
}

/** Receives pixels from the renderer, then encodes. The port closes after one reply. */
function encode(port: MessagePortMain): void {
  let pixels: Uint8Array | null = null;
  let start: Extract<RendererToCodec, { type: 'encode-start' }> | null = null;
  let received = 0;

  const fail = (err: unknown) => {
    const e =
      err instanceof CodecError ? err : new CodecError('INTERNAL', 'The image could not be exported.');
    send(port, { type: 'error', code: e.code, message: e.message });
    port.close();
  };

  port.on('message', (event) => {
    const msg = event.data as RendererToCodec;
    try {
      if (msg?.type === 'encode-start' && !start) {
        const { width, height } = msg;
        const sideOk = (n: unknown) =>
          Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_DOCUMENT_SIDE;
        if (!sideOk(width) || !sideOk(height) || width * height > MAX_INPUT_PIXELS)
          throw new CodecError('TOO_LARGE', 'This image is too large to export.');
        const options = ExportOptions.parse(msg.options);
        const exif = msg.exif instanceof Uint8Array && msg.exif.byteLength <= 65_533 ? msg.exif : null;
        start = { ...msg, options, exif };
        pixels = new Uint8Array(width * height * 4);
      } else if (msg?.type === 'chunk' && pixels) {
        const data = msg.data;
        if (
          !(data instanceof Uint8Array) ||
          !Number.isInteger(msg.offset) ||
          msg.offset < 0 ||
          msg.offset + data.byteLength > pixels.byteLength
        )
          throw new CodecError('INTERNAL', 'Invalid pixel data.');
        pixels.set(data, msg.offset);
        received += data.byteLength;
      } else if (msg?.type === 'encode-end' && start && pixels) {
        if (received !== pixels.byteLength) throw new CodecError('INTERNAL', 'Incomplete pixel data.');
        const { width, height, options, exif } = start;
        const px = pixels;
        pixels = null;
        encodeRgba(px, width, height, options, exif).then((bytes) => {
          send(port, { type: 'encoded', bytes });
          port.close();
        }, fail);
      } else {
        throw new CodecError('INTERNAL', 'Unexpected message.');
      }
    } catch (err) {
      pixels = null;
      fail(err);
    }
  });
  port.start();
}

/** Converts the rows it is sent from an ICC profile to sRGB, until the renderer closes the port (ADR-0013). */
function convert(port: MessagePortMain): void {
  let start: Extract<RendererToCodec, { type: 'convert-start' }> | null = null;
  const fail = (err: unknown) => {
    console.error('[codec-host] colour conversion failed', err);
    send(port, { type: 'error', code: 'INTERNAL', message: 'The colours could not be converted.' });
    port.close();
  };
  port.on('message', (event) => {
    const msg = event.data as RendererToCodec;
    if (msg?.type === 'convert-start' && !start) {
      const { width, components, icc } = msg;
      const widthOk = Number.isInteger(width) && width >= 1 && width <= MAX_DOCUMENT_SIDE;
      const fits = (components === 1 || components === 3) && icc instanceof Uint8Array;
      if (!widthOk || !fits || !profileFits(icc, components)) return fail(new Error('Invalid request.'));
      start = msg;
    } else if (msg?.type === 'chunk' && start) {
      const { offset, data } = msg;
      const rows = data instanceof Uint8Array ? data.byteLength / (start.width * 4) : 0;
      if (
        !Number.isInteger(rows) ||
        rows < 1 ||
        rows > MAX_DOCUMENT_SIDE ||
        data.byteLength > CODEC_CHUNK_BYTES
      )
        return fail(new Error('Invalid pixel data.'));
      convertToSrgb(data, start.width, start.icc, start.components).then(
        (rgba) => send(port, { type: 'chunk', offset, data: new Uint8Array(rgba) }),
        fail,
      );
    } else fail(new Error('Unexpected message.'));
  });
  port.start();
}

/** A batch run: events go back over the port until `finished`; `{ type: 'cancel' }` on it stops it. */
function batch(job: Extract<CodecJob, { type: 'batch' }>, port: MessagePortMain): void {
  let cancelled = false;
  // Remove Background (FR-BAT-05): requests go to main over this port, answers come back on it.
  let seq = 0;
  const waiting = new Map<number, { resolve(m: Uint8Array): void; reject(e: Error): void }>();
  port.on('message', (event) => {
    const data = event.data as { type?: string; id?: number; mask?: unknown; message?: string };
    if (data?.type === 'cancel') {
      cancelled = true;
      for (const w of waiting.values()) w.reject(new Error('Cancelled.'));
      waiting.clear();
    } else if (data?.type === 'segmented' && typeof data.id === 'number') {
      const w = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.mask instanceof Uint8Array) w?.resolve(data.mask);
      else w?.reject(new Error(data.message ?? 'The background could not be removed.'));
    }
  });
  port.start();
  const segment: Segment = (model, size, rgb) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      port.postMessage({ segment: { id, model, size, rgb } });
    });
  runBatch(
    job.run,
    (e) => port.postMessage(e),
    () => cancelled,
    segment,
  )
    .catch((err: unknown) => {
      console.error('[codec-host] batch failed', err);
      port.postMessage({
        finished: { done: 0, failed: job.run.items.length, skipped: 0, cancelled: 0, ms: 0 },
      });
    })
    .finally(() => port.close());
}

process.parentPort.on('message', (event) => {
  const job = event.data as CodecJob;
  const port = event.ports[0];
  if (!port) return;
  if (job?.type === 'decode') void decode(job, port);
  else if (job?.type === 'encode') encode(port);
  else if (job?.type === 'convert') convert(port);
  else if (job?.type === 'batch') batch(job, port);
});
