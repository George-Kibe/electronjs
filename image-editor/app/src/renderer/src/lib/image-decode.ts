import { MAX_DOCUMENT_SIDE, MAX_INPUT_PIXELS } from '@shared/constants';
import { decodeBmp } from '@shared/image/bmp';
import { corrupt, ImageError, unsupported } from '@shared/image/error';
import { checkSize, type ImageHeader, readImageHeader } from '@shared/image/header';
import { iccDescription } from '@shared/image/icc';
import { sniffImage } from '@shared/image/sniff';

type Picture = { width: number; height: number; /** Straight RGBA8, upright. */ rgba: Uint8Array };

export type DecodedImage = Picture & {
  /** Name of the ICC profile the colours were converted from, if any. */
  sourceProfile: string | null;
  /** Raw EXIF block, carried opaquely so export can apply the metadata policy (FR-DOC-09). */
  exif: Uint8Array | null;
};

/** Converts straight RGBA8 to sRGB in place, from the image's ICC profile. */
export type ProfileToSrgb = (
  rgba: Uint8Array,
  width: number,
  icc: Uint8Array,
  components: 1 | 3,
) => Promise<void>;

/** Every WebGL2 device supports textures this large. */
const TILE = 2048;
let context: WebGL2RenderingContext | null = null;

/** A WebGL2 context with one tile-sized texture, bound for uploading and for reading back. */
function tileContext(): WebGL2RenderingContext {
  if (context && !context.isContextLost()) return context;
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  if (!gl) throw new Error('WebGL2 is not available on this system.');
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, TILE, TILE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    gl.getParameter(gl.TEXTURE_BINDING_2D),
    0,
  );
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  return (context = gl);
}

/**
 * Where the stored pixel (x, y) of a w × h picture goes for an EXIF orientation: the index of the first pixel
 * and the steps for the next one across and down. 5 to 8 swap the sides.
 */
export function orientedSteps(
  orientation: number,
  w: number,
  h: number,
): [first: number, x: number, y: number] {
  switch (orientation) {
    case 2:
      return [w - 1, -1, w];
    case 3:
      return [w * h - 1, -1, -w];
    case 4:
      return [w * (h - 1), 1, -w];
    case 5:
      return [0, h, 1];
    case 6:
      return [h - 1, h, -1];
    case 7:
      return [w * h - 1, -h, -1];
    case 8:
      return [(w - 1) * h, -h, 1];
    default:
      return [0, 1, w];
  }
}

/**
 * The exact pixels of a bitmap, turned upright. Through WebGL, because the simpler ways change them: a 2D
 * canvas and VideoFrame lose colour where alpha is low (ADR-0013). In tiles, so any size fits a texture.
 */
function readBitmap(bitmap: ImageBitmap, orientation: number): Picture {
  const { width: w, height: h } = bitmap;
  let rgba: Uint8Array;
  try {
    rgba = new Uint8Array(w * h * 4);
  } catch {
    throw new ImageError('OUT_OF_MEMORY', 'Not enough memory to open this image.');
  }
  const gl = tileContext();
  const tile = orientation === 1 ? null : new Uint8Array(Math.min(TILE, w) * Math.min(TILE, h) * 4);
  const from = tile && new Uint32Array(tile.buffer);
  const to = new Uint32Array(rgba.buffer);
  const [first, stepX, stepY] = orientedSteps(orientation, w, h);
  gl.pixelStorei(gl.PACK_ROW_LENGTH, tile ? 0 : w);
  for (let y = 0; y < h; y += TILE)
    for (let x = 0; x < w; x += TILE) {
      const tw = Math.min(TILE, w - x);
      const th = Math.min(TILE, h - y);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      if (!from) {
        gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, rgba, (y * w + x) * 4);
        continue;
      }
      gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, tile!);
      for (let row = 0, i = 0; row < th; row++) {
        let at = first + x * stepX + (y + row) * stepY;
        for (let col = 0; col < tw; col++, at += stepX) to[at] = from[i++]!;
      }
    }
  // A lost context reads back zeros without an error, which would open as an empty picture.
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
    throw new Error('The graphics card stopped responding. Try to open the image again.');
  return orientation >= 5 ? { width: h, height: w, rgba } : { width: w, height: h, rgba };
}

/** Decodes with Chromium: the file's own colour values, or converted to sRGB by Chromium itself. */
async function decode(header: ImageHeader, browserConverts: boolean): Promise<Picture> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob(header.file(browserConverts) as BlobPart[]), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: browserConverts ? 'default' : 'none',
    });
  } catch {
    throw corrupt();
  }
  try {
    checkSize(bitmap.width, bitmap.height); // the header may lie: what was decoded counts
    return readBitmap(bitmap, header.orientation);
  } finally {
    bitmap.close();
  }
}

/**
 * Decodes an image file to straight RGBA8 in sRGB, inside the renderer's sandbox (ADR-0013). The header is
 * read and its size checked before any decoder runs. Returns 'codec-host' for the two formats Chromium cannot
 * decode as we need (TIFF, CMYK JPEG); a file it refuses is an error and never goes there.
 */
export async function decodeImage(
  bytes: Uint8Array,
  toSrgb: ProfileToSrgb,
): Promise<DecodedImage | 'codec-host'> {
  const kind = sniffImage(bytes);
  if (!kind) throw unsupported();
  if (kind === 'tiff') return 'codec-host';
  if (kind === 'bmp') {
    const picture = decodeBmp(bytes, { maxSide: MAX_DOCUMENT_SIDE, maxPixels: MAX_INPUT_PIXELS });
    return { ...picture, sourceProfile: null, exif: null };
  }
  const header = readImageHeader(kind, bytes);
  if (header.components === 4) return 'codec-host';
  checkSize(header.width, header.height);
  let picture = await decode(header, false);
  if (header.icc) {
    try {
      await toSrgb(picture.rgba, picture.width, header.icc, header.components === 1 ? 1 : 3);
    } catch (err) {
      // codec-host is gone. Chromium's converter is close to LittleCMS, and better than not opening the file.
      console.warn('[decode worker] codec-host did not convert the colours; Chromium will', err);
      picture = await decode(header, true);
    }
  }
  return { ...picture, sourceProfile: header.icc && iccDescription(header.icc), exif: header.exif };
}
