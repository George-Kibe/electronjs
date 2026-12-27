/// <reference lib="webworker" />
import { ImageError } from '@shared/image/error';
import type { CodecErrorCode } from '@shared/schemas';
import { decodeImage, type DecodedImage } from '../lib/image-decode';
import { convertOverPort } from '../lib/profile-convert';

/**
 * Decodes one image file (ADR-0013): Chromium's decoders, in the renderer's sandbox and off the UI thread.
 * Each file gets its own worker, so ending one that takes too long touches nothing else and frees its memory.
 */
export type DecodeRequest = { bytes: Uint8Array } | { /** The answer to 'port'. */ port: MessagePort | null };
export type DecodeResponse =
  | { type: 'port' } // the image has a colour profile: a codec-host conversion port, please
  | { type: 'image'; image: DecodedImage }
  | { type: 'codec-host' } // a format codec-host decodes
  | { type: 'error'; code: CodecErrorCode; message: string };

declare const self: DedicatedWorkerGlobalScope;

const reply = (m: DecodeResponse, transfer: Transferable[] = []) => self.postMessage(m, transfer);
let gotPort: (port: MessagePort | null) => void = () => undefined;

async function open(bytes: Uint8Array): Promise<void> {
  try {
    const image = await decodeImage(bytes, async (rgba, width, icc, components) => {
      const port = await new Promise<MessagePort | null>((resolve) => {
        gotPort = resolve;
        reply({ type: 'port' });
      });
      if (!port) throw new Error('codec-host could not be started.');
      await convertOverPort(port, [rgba], width, icc, components);
    });
    if (image === 'codec-host') return reply({ type: 'codec-host' });
    reply({ type: 'image', image }, [image.rgba.buffer as ArrayBuffer]);
  } catch (err) {
    if (err instanceof ImageError) return reply({ type: 'error', code: err.code, message: err.message });
    console.error('[decode worker]', err);
    reply({ type: 'error', code: 'INTERNAL', message: 'Something went wrong while opening the image.' });
  }
}

self.onmessage = ({ data }: MessageEvent<DecodeRequest>) => {
  if ('port' in data) gotPort(data.port);
  else void open(data.bytes);
};
