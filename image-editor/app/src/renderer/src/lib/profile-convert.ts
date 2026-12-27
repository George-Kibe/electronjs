import type { CodecToRenderer, RendererToCodec } from '@shared/codec-protocol';
import { CODEC_CHUNK_BYTES } from '@shared/constants';

/** Bands sent before the first comes back: codec-host converts them in parallel. */
const IN_FLIGHT = 4;

/** Consecutive rows, at most one message long: a piece of one buffer, or several small buffers. */
function bandsOf(parts: readonly Uint8Array[], rowBytes: number): Uint8Array[][] {
  const max = Math.max(1, Math.floor(CODEC_CHUNK_BYTES / rowBytes)) * rowBytes;
  const bands: Uint8Array[][] = [];
  let room = 0;
  for (const part of parts)
    for (let at = 0; at < part.length;) {
      if (room === 0) {
        bands.push([]);
        room = max;
      }
      const piece = part.subarray(at, at + room);
      bands.at(-1)!.push(piece);
      at += piece.length;
      room -= piece.length;
    }
  return bands;
}

/**
 * Converts straight RGBA8 from an ICC profile to sRGB in place, in codec-host (LittleCMS, ADR-0004). `parts` are
 * buffers of whole rows of this width: an image, or the tiles of a document. codec-host gets bands of rows, so
 * neither side holds a second copy of the image. Rejects if codec-host fails or ends.
 */
export function convertOverPort(
  port: MessagePort,
  parts: readonly Uint8Array[],
  width: number,
  icc: Uint8Array,
  components: 1 | 3,
): Promise<void> {
  const bands = bandsOf(parts, width * 4);
  /** What was sent and is not back yet, by its offset. */
  const waiting = new Map<number, Uint8Array[]>();
  return new Promise<void>((resolve, reject) => {
    let next = 0;
    let offset = 0;
    const post = (m: RendererToCodec) => port.postMessage(m);
    const sendBand = () => {
      const band = bands[next++];
      if (!band) return;
      // A copy: a view would be cloned with the whole image behind it.
      const data = new Uint8Array(band.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const piece of band) {
        data.set(piece, at);
        at += piece.length;
      }
      waiting.set(offset, band);
      post({ type: 'chunk', offset, data });
      offset += data.length;
    };
    const fail = (message: string) => {
      port.close();
      reject(new Error(message));
    };
    const finish = () => {
      port.close();
      resolve();
    };
    port.onmessage = ({ data: msg }: MessageEvent<CodecToRenderer>) => {
      if (msg.type === 'error') return fail(msg.message);
      const band = msg.type === 'chunk' && waiting.get(msg.offset);
      if (!band || msg.data.length !== band.reduce((n, p) => n + p.length, 0))
        return fail('The converted pixels are not the ones asked for.');
      waiting.delete(msg.offset);
      let at = 0;
      for (const piece of band) {
        piece.set(msg.data.subarray(at, at + piece.length));
        at += piece.length;
      }
      sendBand();
      if (waiting.size === 0) finish();
    };
    port.addEventListener('close', () => reject(new Error('codec-host ended.')));
    if (bands.length === 0) return finish();
    post({ type: 'convert-start', width, components, icc: icc.slice() });
    for (let i = 0; i < IN_FLIGHT; i++) sendBand();
  });
}
