import type { CodecToRenderer, RendererToCodec } from '@shared/codec-protocol';
import { CODEC_CHUNK_BYTES } from '@shared/constants';

/** Bands sent before the first comes back: codec-host converts them in parallel. */
const IN_FLIGHT = 4;

/**
 * Converts straight RGBA8 from an ICC profile to sRGB in place, in codec-host (LittleCMS, ADR-0004). It gets
 * bands of whole rows, so neither side holds a second copy of the image. Rejects if codec-host fails or ends.
 */
export function convertOverPort(
  port: MessagePort,
  rgba: Uint8Array,
  width: number,
  icc: Uint8Array,
  components: 1 | 3,
): Promise<void> {
  const rowBytes = width * 4;
  const band = Math.max(1, Math.floor(CODEC_CHUNK_BYTES / rowBytes)) * rowBytes;
  return new Promise<void>((resolve, reject) => {
    let sent = 0;
    let done = 0;
    const post = (m: RendererToCodec) => port.postMessage(m);
    const sendBand = () => {
      if (sent >= rgba.length) return;
      // A copy: a view would be cloned with the whole image behind it.
      const data = rgba.slice(sent, sent + band);
      post({ type: 'chunk', offset: sent, data });
      sent += data.length;
    };
    const fail = (message: string) => {
      port.close();
      reject(new Error(message));
    };
    port.onmessage = ({ data: msg }: MessageEvent<CodecToRenderer>) => {
      if (msg.type === 'error') return fail(msg.message);
      if (msg.type !== 'chunk' || msg.offset + msg.data.length > rgba.length)
        return fail('The converted pixels are not the ones asked for.');
      rgba.set(msg.data, msg.offset);
      done += msg.data.length;
      if (done < rgba.length) return sendBand();
      port.close();
      resolve();
    };
    port.addEventListener('close', () => reject(new Error('codec-host ended.')));
    post({ type: 'convert-start', width, components, icc: icc.slice() });
    for (let i = 0; i < IN_FLIGHT; i++) sendBand();
  });
}
