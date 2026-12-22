import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_INPUT_PIXELS } from '@shared/constants';
import { encodeBmp } from '@shared/image/bmp';
import { colour, flatTiff, GREY, imageCases, translucent, WIDE_RGB } from '../../test/fixtures/images/make';
import { CodecError, decodeToRgba } from './decode';

const dir = mkdtempSync(join(tmpdir(), 'ie-codec-'));
const f = (name: string) => join(dir, name);
const decode = (name: string, limit = MAX_INPUT_PIXELS) => decodeToRgba(f(name), limit);
const px = (data: Buffer, width: number, x: number, y: number) => [
  ...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
];

beforeAll(async () => {
  // 4×2 image, left half red, right half blue, stored with orientation 6 (rotate 90° CW to display).
  const raw = Buffer.alloc(4 * 2 * 3);
  for (let y = 0; y < 2; y++)
    for (let x = 0; x < 4; x++) raw.set(x < 2 ? [255, 0, 0] : [0, 0, 255], (y * 4 + x) * 3);
  await sharp(raw, { raw: { width: 4, height: 2, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .tiff({ compression: 'lzw' })
    .toFile(f('rotated.tif'));
  await translucent().tiff({ compression: 'lzw' }).toFile(f('alpha.tif'));
  await sharp({ create: { width: 20_001, height: 2, channels: 3, background: '#fff' } })
    .tiff()
    .toFile(f('too-wide.tif'));
  await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 120, g: 140, b: 100 } } })
    .toColourspace('cmyk')
    .jpeg({ quality: 95 })
    .toFile(f('cmyk.jpg'));
  await colour()
    .withExif({ IFD0: { Make: 'Acme' } })
    .toColourspace('cmyk')
    .jpeg()
    .toFile(f('cmyk-exif.jpg'));
  const tiff = await colour().tiff({ compression: 'lzw' }).toBuffer();
  writeFileSync(f('truncated.tif'), tiff.subarray(0, tiff.length / 2));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('decodeToRgba: TIFF and CMYK JPEG (real sharp/libvips)', () => {
  it('applies the orientation', async () => {
    const { header, data } = await decode('rotated.tif');
    expect(header).toMatchObject({ width: 2, height: 4, byteLength: 2 * 4 * 4 });
    expect(px(data, 2, 0, 0)).toEqual([255, 0, 0, 255]); // top after rotation = former left
    expect(px(data, 2, 0, 3)).toEqual([0, 0, 255, 255]);
  });

  it('keeps straight (unpremultiplied) alpha', async () => {
    const { data } = await decode('alpha.tif');
    expect(data.equals(await translucent().raw().toBuffer())).toBe(true);
  });

  it('converts an ICC profile to sRGB, in 8 and 16 bits, colour and grey', async () => {
    // By hand from the profile: gamma 2.2 and its primaries to sRGB; and gamma 1.8 to sRGB's curve.
    // sharp alone gives 212, 108, 58 for 16-bit colour (Display P3 values) and 100 for 16-bit grey.
    for (const depth of [8, 16] as const) {
      writeFileSync(f(`rgb${depth}.tif`), flatTiff([200, 100, 50], depth, WIDE_RGB));
      writeFileSync(f(`grey${depth}.tif`), flatTiff([100], depth, GREY));
      writeFileSync(f(`plain${depth}.tif`), flatTiff([200, 100, 50], depth));
      const rgb = await decode(`rgb${depth}.tif`);
      expect(px(rgb.data, 6, 5, 3), `${depth}-bit`).toEqual([227, 100, 42, 255]);
      expect(rgb.header.sourceProfile).toBe('Wide test RGB');
      expect(px((await decode(`grey${depth}.tif`)).data, 6, 0, 0)).toEqual([119, 119, 119, 255]);
      const plain = await decode(`plain${depth}.tif`);
      expect(px(plain.data, 6, 0, 0)).toEqual([200, 100, 50, 255]);
      expect(plain.header.sourceProfile).toBeNull();
    }
  });

  it('converts CMYK JPEG to sRGB', async () => {
    const { header, data } = await decode('cmyk.jpg');
    expect(header).toMatchObject({ width: 8, height: 8 });
    // A muted colour, which CMYK can hold. The round trip through ink is close (8 off), not exact.
    const [r, g, b, a] = px(data, 8, 3, 3);
    expect(Math.max(...[r! - 120, g! - 140, b! - 100].map(Math.abs))).toBeLessThanOrEqual(10);
    expect(a).toBe(255);
  });

  it('refuses every other format before libvips opens it (ADR-0013)', async () => {
    for (const [name, { file }] of Object.entries(await imageCases())) {
      writeFileSync(f('other'), file);
      await expect(decode('other'), name).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
    }
    writeFileSync(f('image.bmp'), encodeBmp(new Uint8Array(4), 1, 1, 32));
    writeFileSync(f('drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    writeFileSync(f('junk.tif'), 'definitely not an image');
    for (const name of ['image.bmp', 'drawing.svg', 'junk.tif', 'missing.tif'])
      await expect(decode(name), name).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
  });

  it('rejects documents beyond the maximum side, and the pixel budget before decoding', async () => {
    await expect(decode('too-wide.tif')).rejects.toMatchObject({ code: 'TOO_LARGE' });
    await expect(decode('alpha.tif', 3)).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('carries the source EXIF block for export (FR-DOC-09)', async () => {
    const { header } = await decode('cmyk-exif.jpg');
    expect(Buffer.from(header.exif!).toString('latin1')).toContain('Acme');
  });

  it('neither keeps a file open, which locks it on Windows, nor remembers its picture', async () => {
    const tiles = { compression: 'lzw', tile: true, tileWidth: 16, tileHeight: 16 } as const;
    await colour().tiff(tiles).toFile(f('tiled.tif'));
    await decode('tiled.tif');
    expect(sharp.cache().files.current).toBe(0);
    await translucent().tiff(tiles).toFile(f('new.tif'));
    renameSync(f('new.tif'), f('tiled.tif'));
    const { data } = await decode('tiled.tif');
    expect(data.equals(await translucent().raw().toBuffer())).toBe(true);
  });

  it('reports a damaged file as damaged', async () => {
    await expect(decode('truncated.tif')).rejects.toMatchObject({ code: 'CORRUPT_IMAGE' });
  });

  it('opens or refuses damaged TIFFs, and does not crash (fuzz, docs/06 §8)', async () => {
    const files = [
      flatTiff([200, 100, 50], 16, WIDE_RGB),
      flatTiff([100], 8, GREY),
      await colour().tiff({ compression: 'lzw' }).toBuffer(),
      await translucent().tiff({ compression: 'deflate', predictor: 'horizontal' }).toBuffer(),
      await colour().tiff({ compression: 'jpeg' }).toBuffer(),
      await colour().tiff({ compression: 'lzw', tile: true, tileWidth: 16, tileHeight: 16 }).toBuffer(),
    ];
    const edit = fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 }));
    const outcomes = { opened: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.nat(files.length - 1),
        fc.array(edit, { minLength: 1, maxLength: 8 }),
        async (i, e) => {
          const file = Buffer.from(files[i]!);
          // Half of the edits go to the end, where libvips writes the directory.
          e.forEach(([at, value], k) => {
            const tail = Math.min(300, file.length - 4);
            file[k % 2 ? file.length - 1 - (at % tail) : 4 + (at % (file.length - 4))] = value;
          });
          writeFileSync(f('fuzz.tif'), file);
          try {
            const { header, data } = await decode('fuzz.tif', 1_000_000);
            expect(data.length).toBe(header.width * header.height * 4);
            outcomes.opened++;
          } catch (err) {
            expect(err).toBeInstanceOf(CodecError);
            outcomes.refused++;
          }
        },
      ),
      { numRuns: 400, seed: 13 }, // the same files on every run: this is native code
    );
    expect(Math.min(outcomes.opened, outcomes.refused)).toBeGreaterThan(20); // both happen
  });
});
