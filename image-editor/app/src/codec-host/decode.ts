import { open, readFile } from 'node:fs/promises';
import sharp, { type SharpOptions } from 'sharp';
import type { DecodedHeader } from '@shared/codec-protocol';
import { corrupt, ImageError, unsupported } from '@shared/image/error';
import { checkSize, readImageHeader } from '@shared/image/header';
import { iccDescription } from '@shared/image/icc';
import { type ImageKind, sniffImage, SNIFF_BYTES } from '@shared/image/sniff';
import type { CodecErrorCode } from '@shared/schemas';
import { openImage } from './convert';

// libvips keeps its last operations for reuse, by file name, and some keep their file open (a tiled TIFF's).
// A file that another program had replaced then opened with its old picture, and on Windows it was locked.
sharp.cache(false);

export class CodecError extends Error {
  constructor(
    public readonly code: CodecErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CodecError';
  }
}

/** EXIF blocks larger than one JPEG APP1 segment are not carried through (they could not be re-embedded). */
const MAX_EXIF_BYTES = 65_533;

/**
 * The format of a file from its content, or an error if this app does not open it. libvips would otherwise
 * pick one of its many loaders (SVG among them) for whatever the file turns out to be.
 */
export async function knownFormat(path: string): Promise<ImageKind> {
  const file = await open(path, 'r');
  try {
    const head = new Uint8Array(SNIFF_BYTES);
    const { bytesRead } = await file.read(head, 0, SNIFF_BYTES, 0);
    const kind = sniffImage(head.subarray(0, bytesRead));
    if (!kind) throw unsupported();
    return kind;
  } finally {
    await file.close();
  }
}

/**
 * sharp opens only what Chromium cannot decode as we need: TIFF and CMYK JPEG (ADR-0013). Anything else is
 * refused here, before libvips sees it, whatever the renderer asked for.
 */
async function allowedInput(path: string): Promise<string | Buffer> {
  const kind = await knownFormat(path);
  if (kind === 'tiff') return path;
  if (kind === 'jpeg') {
    const bytes = await readFile(path);
    if (readImageHeader('jpeg', bytes).components === 4) return bytes;
  }
  throw unsupported();
}

/**
 * Decodes a TIFF or CMYK JPEG to straight RGBA8 in sRGB (docs/09 §2): orientation applied, embedded ICC
 * profile converted to sRGB, first page only. The pixel limit is checked from the header before decoding
 * (decompression-bomb guard, docs/06 §3).
 */
export async function decodeToRgba(
  path: string,
  limitInputPixels: number,
): Promise<{ header: DecodedHeader; data: Buffer }> {
  const input = await allowedInput(path).catch((err: unknown) => {
    throw toCodecError(err);
  });
  try {
    const options: SharpOptions = { limitInputPixels, failOn: 'error', sequentialRead: true, pages: 1 };
    const meta = await sharp(input, options).metadata();
    checkSize(meta.width, meta.height);
    const { data, info } = await (
      await openImage(input, meta, options)
    )
      .rotate()
      .toColourspace('srgb')
      .ensureAlpha()
      .raw({ depth: 'uchar' })
      .toBuffer({ resolveWithObject: true });
    return {
      header: {
        type: 'decoded-header',
        width: info.width,
        height: info.height,
        byteLength: data.byteLength,
        sourceProfile: meta.icc ? iccDescription(meta.icc) : null,
        exif: meta.exif && meta.exif.byteLength <= MAX_EXIF_BYTES ? new Uint8Array(meta.exif) : null,
      },
      data,
    };
  } catch (err) {
    const e = toCodecError(err);
    // libvips says "unsupported" when it cannot make sense of a file that does start as a TIFF or JPEG.
    throw e.code === 'UNSUPPORTED_FORMAT' ? toCodecError(corrupt()) : e;
  }
}

export function toCodecError(err: unknown): CodecError {
  if (err instanceof CodecError) return err;
  if (err instanceof ImageError) return new CodecError(err.code, err.message);
  const message = err instanceof Error ? err.message : String(err);
  if (/exceeds pixel limit/i.test(message))
    return new CodecError('TOO_LARGE', 'This image is too large to open.');
  if (/unsupported image format|Input file is missing|ENOENT/i.test(message)) {
    return new CodecError('UNSUPPORTED_FORMAT', 'This file is not a supported image.');
  }
  if (/memory/i.test(message))
    return new CodecError('OUT_OF_MEMORY', 'Not enough memory to open this image.');
  return new CodecError('CORRUPT_IMAGE', 'The image appears to be damaged and could not be read.');
}
