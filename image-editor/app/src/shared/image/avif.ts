import { ascii, view } from './bytes';
import { corrupt } from './error';
import type { ImageHeader } from './header';

type Box = { type: string; start: number; end: number };

/** The boxes in a range, with their content's start and end. */
function* boxes(b: Uint8Array, from: number, to: number): Generator<Box> {
  const dv = view(b);
  for (let at = from; at + 8 <= to;) {
    let size = dv.getUint32(at);
    let head = 8;
    if (size === 1) {
      size = dv.getUint32(at + 8) * 2 ** 32 + dv.getUint32(at + 12);
      head = 16;
    } else if (size === 0) size = to - at; // to the end
    if (size < head || at + size > to) throw corrupt();
    yield { type: ascii(b, at + 4, 4), start: at + head, end: at + size };
    at += size;
  }
}

/** An unsigned integer of 0, 2, 4 or 8 bytes, as the item tables size their fields. */
function uint(dv: DataView, at: number, bytes: number): number {
  if (bytes === 0) return 0;
  if (bytes === 2) return dv.getUint16(at);
  if (bytes === 4) return dv.getUint32(at);
  return dv.getUint32(at) * 2 ** 32 + dv.getUint32(at + 4);
}

/** The property boxes that belong to an item, in the order they apply. */
function propertiesOf(b: Uint8Array, iprp: Box, item: number): Box[] {
  const dv = view(b);
  const inside = [...boxes(b, iprp.start, iprp.end)];
  const all = inside.filter((x) => x.type === 'ipco').flatMap((x) => [...boxes(b, x.start, x.end)]);
  const found: Box[] = [];
  for (const map of inside.filter((x) => x.type === 'ipma')) {
    const idBytes = dv.getUint8(map.start) < 1 ? 2 : 4;
    const wide = (dv.getUint8(map.start + 3) & 1) === 1;
    let at = map.start + 8;
    for (let left = dv.getUint32(map.start + 4); left > 0; left--) {
      const mine = uint(dv, at, idBytes) === item;
      const count = dv.getUint8(at + idBytes);
      at += idBytes + 1;
      for (let i = 0; i < count; i++, at += wide ? 2 : 1) {
        const index = wide ? dv.getUint16(at) & 0x7fff : dv.getUint8(at) & 0x7f;
        const box = all[index - 1];
        if (mine && box) found.push(box);
      }
    }
  }
  return found;
}

/** The EXIF item's data, without the 4-byte offset in front of it. */
function readExif(b: Uint8Array, meta: Box[]): Uint8Array | null {
  const dv = view(b);
  const box = (type: string) => meta.find((x) => x.type === type);
  const iinf = box('iinf');
  const iloc = box('iloc');
  if (!iinf || !iloc) return null;
  let item = -1;
  const entries = iinf.start + 4 + (dv.getUint8(iinf.start) === 0 ? 2 : 4);
  for (const e of boxes(b, entries, iinf.end)) {
    const idBytes = dv.getUint8(e.start) >= 3 ? 4 : 2;
    if (e.type === 'infe' && ascii(b, e.start + 4 + idBytes + 2, 4) === 'Exif')
      item = uint(dv, e.start + 4, idBytes);
  }
  const version = dv.getUint8(iloc.start);
  const sizes = dv.getUint16(iloc.start + 4);
  const [offsetBytes, lengthBytes, baseBytes] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15];
  const indexBytes = version > 0 ? sizes & 15 : 0;
  const idBytes = version < 2 ? 2 : 4;
  let at = iloc.start + 6 + idBytes;
  for (let left = uint(dv, iloc.start + 6, idBytes); left > 0; left--) {
    const id = uint(dv, at, idBytes);
    at += idBytes;
    const inData = version > 0 && (dv.getUint16(at) & 15) === 1; // stored in this meta box's `idat`
    at += (version > 0 ? 2 : 0) + 2;
    const base = uint(dv, at, baseBytes);
    at += baseBytes;
    const extents = dv.getUint16(at);
    at += 2;
    if (id === item && extents === 1) {
      const from = base + uint(dv, at + indexBytes, offsetBytes) + (inData ? (box('idat')?.start ?? 0) : 0);
      const length = uint(dv, at + indexBytes + offsetBytes, lengthBytes);
      return length > 4 && from + length <= b.length ? b.subarray(from + 4, from + length) : null;
    }
    at += extents * (indexBytes + offsetBytes + lengthBytes);
  }
  return null;
}

/**
 * The size, profile and EXIF of the main picture. Rotation and mirroring are properties of the container
 * that Chromium applies, so the size here is the upright one and no orientation is left to apply.
 */
export function readAvif(b: Uint8Array): ImageHeader {
  const dv = view(b);
  let meta: Box[] | null = null;
  for (const box of boxes(b, 0, b.length))
    if (box.type === 'meta') {
      meta = [...boxes(b, box.start + 4, box.end)];
      break;
    }
  const pitm = meta?.find((x) => x.type === 'pitm');
  const iprp = meta?.find((x) => x.type === 'iprp');
  if (!meta || !pitm || !iprp) throw corrupt();
  const main = uint(dv, pitm.start + 4, dv.getUint8(pitm.start) === 0 ? 2 : 4);
  let size: [number, number] | null = null;
  let icc: Uint8Array | null = null;
  let turned = false;
  for (const p of propertiesOf(b, iprp, main)) {
    if (p.type === 'ispe') size ??= [dv.getUint32(p.start + 4), dv.getUint32(p.start + 8)];
    else if (p.type === 'irot') turned = (dv.getUint8(p.start) & 1) === 1;
    else if (p.type === 'colr' && ['prof', 'rICC'].includes(ascii(b, p.start, 4)))
      icc ??= b.subarray(p.start + 4, p.end);
  }
  if (!size) throw corrupt();
  let exif: Uint8Array | null = null;
  try {
    exif = readExif(b, meta);
  } catch {
    // Damaged tables lose the camera data, not the picture.
  }
  const [width, height] = turned ? [size[1], size[0]] : size;
  return { kind: 'avif', width, height, components: 3, orientation: 1, icc, exif, file: () => [b] };
}
