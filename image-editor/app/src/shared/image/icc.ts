import { ascii, view } from './bytes';

/** Larger profiles are ignored (docs/06 §3). RGB profiles with lookup tables reach 1 to 3 MB. */
export const MAX_ICC_BYTES = 8 * 1024 * 1024;

/** Whether a profile describes pixels of this many colour components; decoders ignore it otherwise. */
export function profileFits(icc: Uint8Array, components: number): boolean {
  if (icc.length < 132 || icc.length > MAX_ICC_BYTES || ascii(icc, 36, 4) !== 'acsp') return false;
  return ascii(icc, 16, 4) === { 1: 'GRAY', 3: 'RGB ', 4: 'CMYK' }[components];
}

/** The profile's name for display, e.g. "Display P3", from its 'desc' tag (v2 'desc' or v4 'mluc'). */
export function iccDescription(icc: Uint8Array): string {
  try {
    const dv = view(icc);
    const count = dv.getUint32(128);
    for (let i = 0; i < count; i++) {
      const at = 132 + i * 12;
      dv.getUint32(at); // past the end: a RangeError, so a false count cannot loop for long
      if (ascii(icc, at, 4) !== 'desc') continue;
      const offset = dv.getUint32(at + 4);
      const type = ascii(icc, offset, 4);
      if (type === 'desc') {
        const text = icc.subarray(offset + 12, offset + 12 + dv.getUint32(offset + 8));
        return new TextDecoder('latin1').decode(text).replace(/\0+$/, '') || 'Embedded ICC profile';
      }
      if (type === 'mluc') {
        const from = offset + dv.getUint32(offset + 24);
        const text = icc.subarray(from, from + dv.getUint32(offset + 20));
        return new TextDecoder('utf-16be').decode(text).replace(/\0+$/, '') || 'Embedded ICC profile';
      }
    }
  } catch {
    // Not readable: the generic name below.
  }
  return 'Embedded ICC profile';
}
