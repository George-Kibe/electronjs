import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { GREY, H, iccp, png, sharpImport, translucent, W, WIDE_RGB } from '../../test/fixtures/images/make';
import { convertToSrgb } from './convert';

describe('convertToSrgb (LittleCMS, ADR-0004)', () => {
  it('gives what sharp gives for a file with the same pixels and profile, alpha kept', async () => {
    const pixels = await translucent().raw().toBuffer();
    const file = png(8, 6, { pixels, extra: [iccp(WIDE_RGB)] });
    const converted = await convertToSrgb(pixels, W, WIDE_RGB, 3);
    expect(Buffer.from(converted).equals((await sharpImport(file)).rgba)).toBe(true);
    expect(converted.every((v, i) => i % 4 !== 3 || v === pixels[i])).toBe(true);
  });

  it('converts grey pixels with a grey profile', async () => {
    const file = png(8, 4, { extra: [iccp(GREY)] });
    const values = await sharp(file, { ignoreIcc: true }).toColourspace('srgb').raw().toBuffer();
    const converted = await convertToSrgb(values, W, GREY, 1);
    expect(Buffer.from(converted).equals((await sharpImport(file)).rgba)).toBe(true);
  });

  it('gives the same in bands as in one piece', async () => {
    const pixels = await translucent().raw().toBuffer();
    const cut = 17 * W * 4;
    const bands = [pixels.subarray(0, cut), pixels.subarray(cut)];
    const parts = await Promise.all(bands.map((b) => convertToSrgb(b, W, WIDE_RGB, 3)));
    expect(parts.map((p) => p.length / (W * 4))).toEqual([17, H - 17]);
    expect(Buffer.concat(parts).equals(Buffer.from(await convertToSrgb(pixels, W, WIDE_RGB, 3)))).toBe(true);
  });
});
