import { ascii, view } from './bytes';
import { corrupt } from './error';
import { exifOrientation } from './exif';
import type { ImageHeader } from './header';

const APP2 = 0xe2;
const APP14 = 0xee;

/** Start-of-frame markers: C0 to CF without DHT (C4), JPG (C8) and DAC (CC). */
const isFrame = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
/** Metadata: APP1 to APP15 and comments, except APP14 (Adobe), which says how the colours are stored. */
const isMetadata = (m: number) => m === 0xfe || (m >= 0xe1 && m <= 0xef && m !== APP14);

/** The profile from its APP2 pieces, or null unless every numbered piece is there exactly once. */
function joinProfile(pieces: Uint8Array[]): Uint8Array | null {
  if (!pieces.length || pieces.some((p) => p[13] !== pieces.length)) return null;
  const sorted = [...pieces].sort((a, b) => a[12]! - b[12]!);
  if (sorted.some((p, i) => p[12] !== i + 1)) return null;
  const out = new Uint8Array(sorted.reduce((n, p) => n + p.length - 14, 0));
  let at = 0;
  for (const p of sorted) {
    out.set(p.subarray(14), at);
    at += p.length - 14;
  }
  return out;
}

/** Reads the segments up to the first scan. The picture data after that is left to the decoder. */
export function readJpeg(b: Uint8Array): ImageHeader {
  const dv = view(b);
  const picture: Uint8Array[] = [];
  const profile: { segment: Uint8Array; body: Uint8Array }[] = [];
  let exif: Uint8Array | null = null;
  let frame: { width: number; height: number; components: number } | null = null;
  let at = 2;
  for (;;) {
    // Stray bytes and fill bytes before a marker are skipped, as decoders do.
    while (dv.getUint8(at) !== 0xff) at++;
    while (dv.getUint8(at) === 0xff) at++;
    const start = at - 1;
    const marker = b[at++]!;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // no body
    if (marker === 0xd9) throw corrupt(); // the end, before any picture
    if (marker === 0xda) {
      picture.push(b.subarray(start));
      break;
    }
    const length = dv.getUint16(at);
    const end = at + length;
    if (length < 2 || end > b.length) throw corrupt();
    const body = b.subarray(at + 2, end);
    if (!isMetadata(marker)) picture.push(b.subarray(start, end));
    if (isFrame(marker)) {
      if (frame) throw corrupt();
      frame = { height: dv.getUint16(at + 3), width: dv.getUint16(at + 5), components: dv.getUint8(at + 7) };
    } else if (marker === 0xe1 && !exif && ascii(body, 0, 6) === 'Exif\0\0') exif = body;
    else if (marker === APP2 && ascii(body, 0, 12) === 'ICC_PROFILE\0')
      profile.push({ segment: b.subarray(start, end), body });
    at = end;
  }
  if (!frame) throw corrupt();
  const soi = b.subarray(0, 2);
  return {
    kind: 'jpeg',
    ...frame,
    orientation: exifOrientation(exif),
    icc: joinProfile(profile.map((p) => p.body)),
    exif,
    file: (withProfile) => [soi, ...(withProfile ? profile.map((p) => p.segment) : []), ...picture],
  };
}
