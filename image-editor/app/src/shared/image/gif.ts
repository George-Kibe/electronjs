import { view } from './bytes';
import { corrupt } from './error';
import type { ImageHeader } from './header';

/** Reads up to the first frame, the only one opened. */
export function readGif(b: Uint8Array): ImageHeader {
  const dv = view(b);
  let width = dv.getUint16(6, true);
  let height = dv.getUint16(8, true);
  const packed = dv.getUint8(10);
  let at = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  for (;;) {
    const block = dv.getUint8(at);
    if (block === 0x2c) {
      // Decoders grow the picture when the first frame reaches past the screen.
      width = Math.max(width, dv.getUint16(at + 1, true) + dv.getUint16(at + 5, true));
      height = Math.max(height, dv.getUint16(at + 3, true) + dv.getUint16(at + 7, true));
      break;
    }
    if (block !== 0x21) throw corrupt(); // the end, before any picture
    at += 2; // an extension: its label, then blocks of data until an empty one
    for (let size; (size = dv.getUint8(at)) !== 0;) at += 1 + size;
    at++;
  }
  const file = () => [b];
  return { kind: 'gif', width, height, components: 3, orientation: 1, icc: null, exif: null, file };
}
