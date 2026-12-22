import { ApiError } from '@shared/ipc-errors';
import { sniffImage, SNIFF_BYTES } from '@shared/image/sniff';
import type { FileRef } from '@shared/schemas';
import type { DecodeRequest, DecodeResponse } from '../workers/decode.worker';
import { api } from './api';
import { codecPort, decodeInCodecHost } from './codec';
import type { DecodedImage } from './image-decode';

/** Long enough for the largest image allowed on a slow machine; a crafted file cannot hang longer. */
const TIMEOUT_MS = 120_000;

/** A port to a codec-host colour conversion, or null if it cannot be had. */
async function conversionPort(): Promise<MessagePort | null> {
  try {
    const { requestId } = await api.codec.convert();
    return await codecPort(requestId);
  } catch {
    return null;
  }
}

/** Decodes in a worker of its own (docs/06 §2). 'codec-host' means a format that is decoded there. */
function decodeInWorker(bytes: Uint8Array): Promise<DecodedImage | 'codec-host'> {
  const worker = new Worker(new URL('../workers/decode.worker.ts', import.meta.url), {
    type: 'module',
    name: 'decode',
  });
  const post = (m: DecodeRequest, transfer: Transferable[]) => worker.postMessage(m, transfer);
  let timer = 0;
  return new Promise<DecodedImage | 'codec-host'>((resolve, reject) => {
    timer = window.setTimeout(
      () => reject(new Error('Opening the image took too long, so it was stopped.')),
      TIMEOUT_MS,
    );
    worker.onerror = () => reject(new Error('Something went wrong while opening the image.'));
    worker.onmessage = async ({ data }: MessageEvent<DecodeResponse>) => {
      if (data.type === 'image') resolve(data.image);
      else if (data.type === 'codec-host') resolve('codec-host');
      else if (data.type === 'error') reject(new ApiError({ code: data.code, message: data.message }));
      else {
        const port = await conversionPort();
        post({ port }, port ? [port] : []);
      }
    };
    post({ bytes }, [bytes.buffer]);
  }).finally(() => {
    window.clearTimeout(timer);
    worker.terminate();
  });
}

/** Opens an image file (FR-DOC-02): decoded in this renderer's sandbox; TIFF and CMYK JPEG in codec-host. */
export async function openImage(ref: FileRef): Promise<DecodedImage> {
  // The first bytes decide, so a large TIFF is not read here for nothing.
  const kind = sniffImage(await api.file.readBytes(ref, SNIFF_BYTES));
  if (!kind)
    throw new ApiError({ code: 'UNSUPPORTED_FORMAT', message: 'This file is not a supported image.' });
  const image = kind === 'tiff' ? 'codec-host' : await decodeInWorker(await api.file.readBytes(ref));
  return image === 'codec-host' ? decodeInCodecHost(ref) : image;
}

/** Decodes a pasted image (FR-DOC-02/12) the same way. There is no file codec-host could open. */
export async function openPastedImage(blob: Blob): Promise<DecodedImage> {
  const image = await decodeInWorker(new Uint8Array(await blob.arrayBuffer())).catch((err: unknown) => {
    if (err instanceof ApiError && err.error.code === 'UNSUPPORTED_FORMAT') return 'codec-host' as const;
    throw err;
  });
  if (image === 'codec-host')
    throw new Error('The clipboard holds an image in a format that cannot be pasted.');
  return image;
}
