import { deflateSync } from 'node:zlib';
import fc from 'fast-check';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  apng,
  colour,
  description,
  flatTiff,
  gif,
  GREY,
  iccp,
  iccProfile,
  type ImageCase,
  imageCases,
  png,
  pngChunk,
  translucent,
  WIDE_RGB,
  withJpegProfile,
} from '../../../test/fixtures/images/make';
import { ImageError } from './error';
import { exifOrientation } from './exif';
import { checkSize, type ImageHeader, readImageHeader } from './header';
import { iccDescription, MAX_ICC_BYTES, profileFits } from './icc';
import { sniffImage } from './sniff';

let cases: Record<string, ImageCase>;
beforeAll(async () => {
  cases = await imageCases();
});

const read = (file: Uint8Array) => readImageHeader(sniffImage(file) as ImageHeader['kind'], file);
const rebuilt = (h: ImageHeader, withProfile = false) => Buffer.concat(h.file(withProfile));
/** The file's own colour values, unturned. */
const values = (file: Buffer) => sharp(file, { ignoreIcc: true }).raw().toBuffer();

describe('image headers (ADR-0013)', () => {
  it('read the size, orientation, profile and EXIF that libvips reads', async () => {
    for (const [name, { file }] of Object.entries(cases)) {
      const h = read(file);
      const meta = await sharp(file).metadata();
      const size = { width: h.width, height: h.height, orientation: h.orientation };
      expect(size, name).toEqual({
        width: meta.width,
        height: meta.height,
        orientation: h.kind === 'avif' ? 1 : (meta.orientation ?? 1),
      });
      // libvips lists a profile that does not fit the pixels, then ignores it.
      if (!name.includes('ignored')) expect(h.icc && Buffer.from(h.icc), name).toEqual(meta.icc ?? null);
      else expect(h.icc, name).toBeNull();
      expect(!!h.exif, name).toBe(!!meta.exif);
      if (h.exif && h.kind !== 'avif') expect(Buffer.from(h.exif), name).toEqual(meta.exif);
    }
  });

  it('rebuild a file with the same picture and no metadata, profile or animation', async () => {
    for (const [name, { file }] of Object.entries(cases)) {
      const before = Buffer.from(file);
      const h = read(file);
      const plain = rebuilt(h);
      expect((await values(plain)).equals(await values(file)), name).toBe(true);
      expect(file.equals(before), `${name} is left alone`).toBe(true);
      if (h.kind === 'avif' || h.kind === 'gif') continue; // passed on whole
      const meta = await sharp(plain).metadata();
      expect([meta.icc, meta.exif, meta.xmp, meta.orientation], name).toEqual(Array(4).fill(undefined));
      expect(plain.includes('acTL') || plain.includes('fdAT'), name).toBe(false);
      if (h.icc) expect((await sharp(rebuilt(h, true)).metadata()).icc, name).toEqual(Buffer.from(h.icc));
    }
  });

  it('read a JPEG with fill bytes, a comment and its profile in the wrong order', async () => {
    const jpeg = withJpegProfile(await colour().jpeg().toBuffer(), WIDE_RGB, 2);
    const second = jpeg.indexOf(Buffer.from([0xff, 0xe2]), 4);
    const third = second + 2 + jpeg.readUInt16BE(second + 2);
    const comment = Buffer.from([0xff, 0xff, 0xff, 0xfe, 0, 5, 1, 2, 3]);
    const swapped = Buffer.concat([
      jpeg.subarray(0, 2),
      comment,
      jpeg.subarray(second, third),
      jpeg.subarray(2, second),
      jpeg.subarray(third),
    ]);
    expect(Buffer.from(read(swapped).icc!)).toEqual(WIDE_RGB);
    expect((await values(rebuilt(read(swapped)))).equals(await values(jpeg))).toBe(true);
    // A missing piece: no profile, but the picture still opens.
    expect(read(Buffer.concat([jpeg.subarray(0, 2), jpeg.subarray(second)])).icc).toBeNull();
  });

  it('take only the main picture’s EXIF from an AVIF, as libvips does', async () => {
    const file = await translucent()
      .withExif({ IFD0: { Make: 'Acme' } })
      .avif()
      .toBuffer();
    const libvips = async () => !!(await sharp(file).metadata()).exif;
    expect([!!read(file).exif, await libvips()]).toEqual([true, true]);
    file.writeUInt16BE(2, file.indexOf('cdsc') + 8); // the EXIF now describes the alpha, picture 2
    expect([!!read(file).exif, await libvips()]).toEqual([false, false]);
  });

  it('accept a grey profile for a grey AVIF, and only there', () => {
    const file = Buffer.from(cases['avif with ICC']!.file);
    const channels = file.indexOf('pixi') + 8;
    const space = file.indexOf('colr') + 8 + 16;
    const kept = (count: number, profile: string) => {
      file[channels] = count;
      file.write(profile, space, 'latin1');
      const { components, icc } = read(file);
      return icc && components;
    };
    expect([kept(3, 'RGB '), kept(3, 'GRAY')]).toEqual([3, null]);
    expect([kept(1, 'RGB '), kept(1, 'GRAY')]).toEqual([3, 1]);
  });

  it('count the first frame of a GIF that reaches past its screen', () => {
    const file = gif(20, 14, [{ x: 15, y: 10, width: 8, height: 6, colour: 1 }]);
    expect(read(file)).toMatchObject({ width: 23, height: 16 });
  });

  it('refuse a decompression bomb by its header (T-SEC-01)', () => {
    const header = png(8, 2, { width: 1, height: 1 });
    header.writeUInt32BE(100_000, 16);
    header.writeUInt32BE(100_000, 20);
    const h = read(header);
    expect(() => checkSize(h.width, h.height)).toThrow(expect.objectContaining({ code: 'TOO_LARGE' }));
    expect(() => checkSize(0, 5)).toThrow(expect.objectContaining({ code: 'CORRUPT_IMAGE' }));
    expect(() => checkSize(20_000, 20_000)).not.toThrow();
  });

  it('ignore a profile that inflates past the limit', () => {
    const bomb = Buffer.concat([WIDE_RGB, Buffer.alloc(MAX_ICC_BYTES)]);
    const data = Buffer.concat([Buffer.from('x\0\0', 'latin1'), deflateSync(bomb)]);
    expect(data.length).toBeLessThan(20_000);
    expect(read(png(8, 2, { extra: [pngChunk('iCCP', data)] })).icc).toBeNull();
  });

  it('refuse a file cut short anywhere, or leave it to the decoder, but never fail otherwise', () => {
    for (const [name, { file }] of Object.entries(cases))
      for (let length = 0; length < file.length; length += Math.max(1, file.length >> 6)) {
        const kind = sniffImage(file.subarray(0, length));
        if (!kind) continue;
        try {
          readImageHeader(kind as ImageHeader['kind'], file.subarray(0, length));
        } catch (err) {
          expect(err, `${name} at ${length}`).toBeInstanceOf(ImageError);
        }
      }
  });

  it('never throw anything but ImageError on random corruption (fuzz)', () => {
    const files = Object.values(cases).map((c) => c.file);
    const edit = fc.tuple(fc.nat(400), fc.integer({ min: 0, max: 255 }));
    fc.assert(
      fc.property(fc.nat(files.length - 1), fc.array(edit, { minLength: 1, maxLength: 12 }), (i, edits) => {
        const file = Buffer.from(files[i]!);
        const kind = sniffImage(file) as ImageHeader['kind'];
        for (const [at, value] of edits) file[12 + (at % (file.length - 12))] = value;
        try {
          const h = readImageHeader(kind, file);
          h.file(true);
          h.file(false);
          if (h.icc) iccDescription(h.icc);
        } catch (err) {
          expect(err).toBeInstanceOf(ImageError);
        }
      }),
      { numRuns: 3000 },
    );
  });
});

describe('format recognition', () => {
  it('goes by the content, from an allow-list', async () => {
    for (const [name, { file }] of Object.entries(cases))
      expect(name.startsWith(sniffImage(file)!) || name.startsWith('apng'), name).toBe(true);
    expect(sniffImage(flatTiff([1, 2, 3], 8))).toBe('tiff');
    for (const start of ['MM\0*', 'II+\0', 'MM\0+']) expect(sniffImage(Buffer.from(start))).toBe('tiff');
    const refused = {
      svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      pdf: '%PDF-1.7',
      ico: '\0\0\x01\0\x01\0',
      heic: '\0\0\0\x18ftypheic\0\0\0\0mif1heic',
      video: '\0\0\0\x18ftypmp42\0\0\0\0mp42isom',
      'other RIFF': 'RIFF\0\0\0\0WAVEfmt ',
      text: 'not an image',
      empty: '',
    };
    for (const [name, data] of Object.entries(refused))
      expect(sniffImage(Buffer.from(data, 'latin1')), name).toBeNull();
    // AVIF as a compatible brand; and a length that points past the file is not followed.
    expect(sniffImage(Buffer.from('\0\0\0\x18ftypmif1\0\0\0\0miafavif', 'latin1'))).toBe('avif');
    expect(sniffImage(Buffer.from('\xff\xff\xff\xffftypmif1\0\0\0\0', 'latin1'))).toBeNull();
  });

  it('is not fooled by an animated PNG', () => {
    expect(read(apng(true))).toMatchObject({ kind: 'png', width: 12, height: 9 });
  });
});

describe('ICC profiles', () => {
  it('must fit the pixels', () => {
    expect([1, 3, 4].map((n) => profileFits(WIDE_RGB, n))).toEqual([false, true, false]);
    expect([1, 3, 4].map((n) => profileFits(GREY, n))).toEqual([true, false, false]);
    expect(profileFits(Buffer.alloc(600), 3)).toBe(false);
    expect(profileFits(new Uint8Array(), 3)).toBe(false);
  });

  it('are named from their description, v2 or v4, or generically', async () => {
    expect(iccDescription(WIDE_RGB)).toBe('Wide test RGB');
    const p3 = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000' } })
      .withIccProfile('p3', { attach: true })
      .png()
      .toBuffer();
    expect(iccDescription(read(p3).icc!)).toMatch(/P3/);
    for (const broken of [Buffer.alloc(10), Buffer.alloc(300, 0xff), WIDE_RGB.subarray(0, 140)])
      expect(iccDescription(broken)).toBe('Embedded ICC profile');
    expect(iccp(WIDE_RGB).length).toBeGreaterThan(20);
  });

  it('are named quickly, whatever they hold', () => {
    const named = (name: string) => iccProfile('RGB ', { desc: description(name) });
    const manyTags = Buffer.alloc(MAX_ICC_BYTES);
    manyTags.writeUInt32BE(0xffffffff, 128);
    const start = performance.now();
    expect(iccDescription(named('\0'.repeat(MAX_ICC_BYTES / 2) + 'x'))).toBe('Embedded ICC profile');
    expect(iccDescription(named('x'.repeat(MAX_ICC_BYTES / 2)))).toBe('x'.repeat(512));
    expect(iccDescription(manyTags)).toBe('Embedded ICC profile');
    expect(performance.now() - start).toBeLessThan(2000); // took hours
  });
});

describe('EXIF orientation', () => {
  /** Little-endian TIFF: an orientation, and a GPS directory that points at `gpsAt`. */
  const block = (orientation: number, gpsAt: number) => {
    const b = Buffer.alloc(8 + 2 + 24 + 4);
    b.write('II*\0', 0, 'latin1');
    b.writeUInt32LE(8, 4);
    b.writeUInt16LE(2, 8);
    [
      [0x0112, 3, 1, orientation],
      [0x8825, 4, 1, gpsAt],
    ].forEach(([tag, type, count, value], i) => {
      b.writeUInt16LE(tag!, 10 + i * 12);
      b.writeUInt16LE(type!, 12 + i * 12);
      b.writeUInt32LE(count!, 14 + i * 12);
      b.writeUInt32LE(value!, 18 + i * 12);
    });
    return b;
  };

  it('survives damage elsewhere in the block', () => {
    expect(exifOrientation(block(6, 60_000))).toBe(6);
    expect(exifOrientation(Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), block(8, 0)]))).toBe(8);
  });

  it('is 1 when missing or not a valid value', () => {
    for (const raw of [null, new Uint8Array(), Buffer.from('Exif\0\0II'), block(0, 0), block(9, 0)])
      expect(exifOrientation(raw)).toBe(1);
  });
});
