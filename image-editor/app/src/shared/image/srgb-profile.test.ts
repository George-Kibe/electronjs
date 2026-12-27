import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { iccDescription, profileFits } from './icc';
import { srgbProfile } from './srgb-profile';

it('is an RGB profile named sRGB, about 1 KB in size', () => {
  const icc = srgbProfile();
  expect(profileFits(icc, 3)).toBe(true);
  expect(iccDescription(icc)).toBe('sRGB IEC61966-2.1');
  expect(icc.length).toBeLessThan(1200);
});

it('describes sRGB: converting to it leaves every colour as it is', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ie-icc-')), 'srgb.icc');
  writeFileSync(file, srgbProfile());
  // 17 × 17 × 17 colours from the whole cube, and all greys.
  const levels = Array.from({ length: 17 }, (_, i) => Math.round((i * 255) / 16));
  const colours = levels.flatMap((r) => levels.flatMap((g) => levels.map((b) => [r, g, b])));
  for (let v = 0; v < 256; v++) colours.push([v, v, v]);
  const pixels = Uint8Array.from(colours.flat());
  const converted = await sharp(pixels, { raw: { width: colours.length, height: 1, channels: 3 } })
    .withIccProfile(file)
    .png()
    .toBuffer();
  const { data } = await sharp(converted, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
  expect(data.length).toBe(pixels.length);
  let worst = 0;
  data.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - pixels[i]!))));
  expect(worst).toBeLessThanOrEqual(1);
});
