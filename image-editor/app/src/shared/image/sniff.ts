import { ascii } from './bytes';

/** The raster formats the app opens. */
export type ImageKind = 'png' | 'jpeg' | 'webp' | 'avif' | 'gif' | 'bmp' | 'tiff';

/** Enough of a file to recognise it (AVIF lists its brands in the first box). */
export const SNIFF_BYTES = 512;

const startsWith = (b: Uint8Array, bytes: number[]) => bytes.every((v, i) => b[i] === v);

/** The AVIF brand, as the major brand or among the compatible ones of the `ftyp` box. */
function isAvif(b: Uint8Array): boolean {
  if (ascii(b, 4, 4) !== 'ftyp') return false;
  const end = Math.min(b.length, SNIFF_BYTES, ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0);
  for (let at = 8; at + 4 <= end; at += 4) {
    if (at === 12) continue; // the minor version
    const brand = ascii(b, at, 4);
    if (brand === 'avif' || brand === 'avis') return true;
  }
  return false;
}

/**
 * The format, from the first bytes of the file: an allow-list, because Chromium and libvips both go by the
 * content and know more formats than this app opens (ADR-0013). File names are never trusted for this.
 */
export function sniffImage(head: Uint8Array): ImageKind | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP') return 'webp';
  if (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a') return 'gif';
  if (startsWith(head, [0x42, 0x4d])) return 'bmp';
  // Classic and BigTIFF, little- and big-endian.
  if (
    [
      [0x49, 0x49, 42, 0],
      [0x4d, 0x4d, 0, 42],
      [0x49, 0x49, 43, 0],
      [0x4d, 0x4d, 0, 43],
    ].some((m) => startsWith(head, m))
  )
    return 'tiff';
  return isAvif(head) ? 'avif' : null;
}
