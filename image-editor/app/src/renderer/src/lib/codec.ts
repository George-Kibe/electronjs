import type { CodecToRenderer, DecodedHeader } from '@shared/codec-protocol';
import type { FileRef } from '@shared/schemas';
import { ApiError } from '@shared/ipc-errors';
import { api } from './api';
import type { DecodedImage } from './image-decode';
import { portFor } from './ports';

/** The MessagePort main delivered for a codec request (decode, encode or convert). */
export const codecPort = (requestId: string): Promise<MessagePort> =>
  portFor(requestId, 'The image codec did not respond.');

/** Decodes a TIFF or CMYK JPEG in codec-host; pixels stream over a direct MessagePort (docs/04 §1.1). */
export async function decodeInCodecHost(ref: FileRef): Promise<DecodedImage> {
  const { requestId } = await api.codec.decode(ref);
  const port = await codecPort(requestId);
  return new Promise((resolve, reject) => {
    let header: DecodedHeader | null = null;
    let rgba: Uint8Array | null = null;
    port.onmessage = (event: MessageEvent<CodecToRenderer>) => {
      const msg = event.data;
      if (msg.type === 'decoded-header') {
        header = msg;
        rgba = new Uint8Array(msg.byteLength);
      } else if (msg.type === 'chunk') {
        rgba?.set(msg.data, msg.offset);
      } else if (msg.type === 'done') {
        port.close();
        if (header && rgba) resolve({ ...header, rgba });
        else reject(new Error('The image decoder returned no data.'));
      } else if (msg.type === 'error') {
        port.close();
        reject(new ApiError({ code: msg.code, message: msg.message }));
      }
    };
    port.addEventListener('close', () =>
      reject(new Error('The image decoder stopped unexpectedly, so this image could not be opened.')),
    );
    port.start();
  });
}
