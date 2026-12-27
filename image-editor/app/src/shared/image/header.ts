import { MAX_DOCUMENT_SIDE, MAX_INPUT_PIXELS } from '../constants';
import { readAvif } from './avif';
import { corrupt, ImageError } from './error';
import { readGif } from './gif';
import { profileFits } from './icc';
import { readJpeg } from './jpeg';
import { readPng } from './png';
import type { ImageKind } from './sniff';
import { readWebp } from './webp';

/**
 * What a file says about its picture, read before any decoder sees it (ADR-0013). Plain JavaScript with
 * bounds-checked reads, so a crafted file can at worst be refused.
 */
export type ImageHeader = {
  kind: Exclude<ImageKind, 'bmp' | 'tiff'>;
  /** As stored, before `orientation` is applied. */
  width: number;
  height: number;
  /** Colour components, alpha not counted: 1 grey, 3 colour, 4 CMYK. */
  components: number;
  /** EXIF orientation the app still has to apply, 1 to 8. */
  orientation: number;
  /** The embedded ICC profile, if it fits the pixels. */
  icc: Uint8Array | null;
  /** Carried for export (FR-DOC-09). */
  exif: Uint8Array | null;
  /** The file for the decoder: only the parts that hold the picture, plus the profile when asked for. */
  file: (withProfile: boolean) => Uint8Array[];
};

const READERS: Record<ImageHeader['kind'], (b: Uint8Array) => ImageHeader> = {
  png: readPng,
  jpeg: readJpeg,
  webp: readWebp,
  gif: readGif,
  avif: readAvif,
};

/** An EXIF block larger than one JPEG segment is dropped: it could not be embedded again. */
const MAX_EXIF_BYTES = 65_533;

export function readImageHeader(kind: ImageHeader['kind'], bytes: Uint8Array): ImageHeader {
  let h: ImageHeader;
  try {
    h = READERS[kind](bytes);
  } catch (err) {
    throw err instanceof RangeError ? corrupt() : err; // a read past the end of the file
  }
  return {
    ...h,
    icc: h.icc && profileFits(h.icc, h.components) ? h.icc : null,
    exif: h.exif && h.exif.length <= MAX_EXIF_BYTES ? h.exif : null,
  };
}

/** The decompression-bomb guard (docs/06 §3), used before decoding and again on what was decoded. */
export function checkSize(width: number, height: number): void {
  if (width < 1 || height < 1) throw corrupt();
  if (width > MAX_DOCUMENT_SIDE || height > MAX_DOCUMENT_SIDE)
    throw new ImageError(
      'TOO_LARGE',
      `Images larger than ${MAX_DOCUMENT_SIDE} pixels per side are not supported.`,
    );
  if (width * height > MAX_INPUT_PIXELS)
    throw new ImageError('TOO_LARGE', 'This image is too large to open.');
}
