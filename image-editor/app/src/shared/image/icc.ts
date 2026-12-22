import { ascii, view } from './bytes';

/** Larger profiles are ignored (docs/06 §3). RGB profiles with lookup tables reach 1 to 3 MB. */
export const MAX_ICC_BYTES = 8 * 1024 * 1024;

/** Whether a profile describes pixels of this many colour components; decoders ignore it otherwise. */
export function profileFits(icc: Uint8Array, components: number): boolean {
  if (icc.length < 132 || icc.length > MAX_ICC_BYTES || ascii(icc, 36, 4) !== 'acsp') return false;
  return ascii(icc, 16, 4) === { 1: 'GRAY', 3: 'RGB ', 4: 'CMYK' }[components];
}

/** What is read of a profile to name it: a crafted one could claim any number of tags, or megabytes of text. */
const MAX_TAGS = 200;
const MAX_NAME_BYTES = 512;

/** The profile's name for display, e.g. "Display P3", from its 'desc' tag (v2 'desc' or v4 'mluc'). */
export function iccDescription(icc: Uint8Array): string {
  const dv = view(icc);
  const text = (encoding: string, from: number, bytes: number) =>
    new TextDecoder(encoding)
      .decode(icc.subarray(from, from + Math.min(bytes, MAX_NAME_BYTES)))
      .replace(/\0+$/, '');
  let name = '';
  try {
    for (let i = Math.min(dv.getUint32(128), MAX_TAGS), at = 132; i > 0 && !name; i--, at += 12) {
      if (ascii(icc, at, 4) !== 'desc') continue;
      const tag = dv.getUint32(at + 4);
      const type = ascii(icc, tag, 4);
      if (type === 'desc') name = text('latin1', tag + 12, dv.getUint32(tag + 8));
      else if (type === 'mluc') name = text('utf-16be', tag + dv.getUint32(tag + 24), dv.getUint32(tag + 20));
    }
  } catch {
    // Not readable: the generic name.
  }
  return name || 'Embedded ICC profile';
}
