import { ascii, view } from './bytes';
import { corrupt } from './error';
import { exifOrientation } from './exif';
import type { ImageHeader } from './header';

const PICTURE = new Set(['ALPH', 'VP8 ', 'VP8L', 'ANIM', 'ANMF']);
const ALPHA_AND_ANIMATION = 0x12;
const HAS_PROFILE = 0x20;

export function readWebp(b: Uint8Array): ImageHeader {
  const dv = view(b);
  const end = Math.min(b.length, 8 + dv.getUint32(4, true));
  const first = ascii(b, 12, 4);
  const u24 = (at: number) => dv.getUint16(at, true) | (dv.getUint8(at + 2) << 16);
  if (first === 'VP8 ' || first === 'VP8L') {
    // A simple file: one picture chunk and nothing else.
    const bits = dv.getUint32(21, true);
    const [width, height] =
      first === 'VP8L'
        ? [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]
        : [dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff];
    const file = () => [b.subarray(0, end)];
    return { kind: 'webp', width, height, components: 3, orientation: 1, icc: null, exif: null, file };
  }
  if (first !== 'VP8X') throw corrupt();
  const flags = dv.getUint8(20);
  const picture: Uint8Array[] = [];
  let profile: Uint8Array | null = null;
  let exif: Uint8Array | null = null;
  for (let at = 30; at + 8 <= end;) {
    const type = ascii(b, at, 4);
    const size = dv.getUint32(at + 4, true);
    const next = at + 8 + size + (size & 1);
    if (PICTURE.has(type)) picture.push(b.subarray(at, Math.min(next, end)));
    else if (type === 'ICCP') profile ??= b.subarray(at, Math.min(next, end));
    else if (type === 'EXIF') exif ??= b.subarray(at + 8, Math.min(at + 8 + size, end));
    at = next;
  }
  return {
    kind: 'webp',
    width: u24(24) + 1,
    height: u24(27) + 1,
    components: 3,
    orientation: exifOrientation(exif),
    icc: profile && profile.subarray(8, 8 + view(profile).getUint32(4, true)),
    exif,
    file: (withProfile) => {
      const chunks = [...(withProfile && profile ? [profile] : []), ...picture];
      const start = new Uint8Array(b.subarray(0, 30)); // a copy of RIFF, size, WEBP and the VP8X chunk
      view(start).setUint32(4, 22 + chunks.reduce((n, c) => n + c.length, 0), true);
      start[20] = (flags & ALPHA_AND_ANIMATION) | (withProfile && profile ? HAS_PROFILE : 0);
      return [start, ...chunks];
    },
  };
}
