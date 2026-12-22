import { unzlibSync } from 'fflate';
import { ascii, view } from './bytes';
import { corrupt } from './error';
import { exifOrientation } from './exif';
import type { ImageHeader } from './header';
import { MAX_ICC_BYTES } from './icc';

/** The chunks that make the picture. Everything else is metadata, a colour tag or animation. */
const PICTURE = new Set(['PLTE', 'tRNS', 'IDAT', 'IEND']);

/** The profile of an iCCP chunk's data: a name, a zero, the method (0) and a zlib stream. */
function inflateProfile(data: Uint8Array): Uint8Array | null {
  const nameEnd = data.indexOf(0);
  if (nameEnd < 1 || nameEnd > 79 || data[nameEnd + 1] !== 0) return null;
  try {
    // fflate stops (without an error) when `out` is full, so one byte of room shows a profile over the limit.
    const out = unzlibSync(data.subarray(nameEnd + 2), { out: new Uint8Array(MAX_ICC_BYTES + 1) });
    return out.length > MAX_ICC_BYTES ? null : out.slice();
  } catch {
    return null;
  }
}

export function readPng(b: Uint8Array): ImageHeader {
  const dv = view(b);
  if (dv.getUint32(8) !== 13 || ascii(b, 12, 4) !== 'IHDR') throw corrupt();
  const start = b.subarray(0, 33); // the signature and IHDR
  const picture: Uint8Array[] = [];
  let run = -1; // where the current run of picture chunks began
  let iccp: Uint8Array | null = null;
  let exif: Uint8Array | null = null;
  let at = 33;
  while (at < b.length) {
    const end = at + 12 + dv.getUint32(at);
    const type = ascii(b, at + 4, 4);
    if (PICTURE.has(type)) {
      if (run < 0) run = at;
    } else {
      if (run >= 0) picture.push(b.subarray(run, at));
      run = -1;
      if (type === 'iCCP') iccp ??= b.subarray(at, end);
      else if (type === 'eXIf') exif ??= b.subarray(at + 8, end - 4);
    }
    at = end;
    if (type === 'IEND') break;
  }
  if (run >= 0) picture.push(b.subarray(run, at)); // a file cut short is left for the decoder to refuse
  const colourType = dv.getUint8(25);
  return {
    kind: 'png',
    width: dv.getUint32(16),
    height: dv.getUint32(20),
    components: colourType === 0 || colourType === 4 ? 1 : 3,
    orientation: exifOrientation(exif),
    icc: iccp && inflateProfile(iccp.subarray(8, -4)),
    exif,
    file: (withProfile) => [start, ...(withProfile && iccp ? [iccp] : []), ...picture],
  };
}
