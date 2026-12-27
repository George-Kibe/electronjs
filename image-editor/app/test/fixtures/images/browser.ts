import sharp from 'sharp';
import { convertToSrgb } from '../../../src/codec-host/convert';
import { encodeBmp } from '../../../src/shared/image/bmp';
import { colour, flatTiff, gif, H, imageCases, sharpImport, W } from './make';

/**
 * Runs in Node for the browser tests (Vitest browser commands, see vitest.config.ts): image files with
 * sharp's import of each, and codec-host's colour conversion. Bytes travel as base64.
 */
export type BrowserCase = {
  name: string;
  file: string;
  tolerance: number;
  /** sharp's import (its values before a profile is converted if `tolerance` is not 0); null: not compared. */
  want: { width: number; height: number; rgba: string } | null;
};

const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

export async function browserCases(): Promise<BrowserCase[]> {
  const cases: BrowserCase[] = [];
  for (const [name, { file, tolerance }] of Object.entries(await imageCases())) {
    const { width, height, rgba } = await sharpImport(file, tolerance > 0);
    cases.push({ name, file: base64(file), tolerance, want: { width, height, rgba: base64(rgba) } });
  }
  const pixels = await colour().ensureAlpha().raw().toBuffer();
  const bmp = { width: W, height: H, rgba: base64(pixels) };
  cases.push({ name: 'bmp', file: base64(encodeBmp(pixels, W, H, 32)), tolerance: 0, want: bmp });
  const partial = gif(20, 14, [
    { x: 4, y: 3, width: 8, height: 6, colour: 1 },
    { x: 0, y: 0, width: 20, height: 14, colour: 2 },
  ]);
  const extra = {
    'gif with a partial first frame': partial,
    tiff: flatTiff([1, 2, 3], 8),
    'cmyk jpeg': await sharp(pixels, { raw: { width: W, height: H, channels: 4 } })
      .removeAlpha()
      .toColourspace('cmyk')
      .jpeg()
      .toBuffer(),
  };
  for (const [name, file] of Object.entries(extra))
    cases.push({ name, file: base64(file), tolerance: 0, want: null });
  return cases;
}

/** codec-host's conversion of straight RGBA8 to sRGB. */
export async function littleCms(
  rgba: string,
  width: number,
  icc: string,
  components: 1 | 3,
): Promise<string> {
  const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
  return base64(await convertToSrgb(bytes(rgba), width, bytes(icc), components));
}
