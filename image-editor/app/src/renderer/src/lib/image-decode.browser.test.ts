import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import type { BrowserCase, littleCms } from '../../../../test/fixtures/images/browser';
import { decodeImage, type DecodedImage, type ProfileToSrgb } from './image-decode';

declare module 'vitest/browser' {
  interface BrowserCommands {
    imageCases: () => Promise<BrowserCase[]>;
    littleCms: typeof littleCms;
  }
}

/** ADR-0013: Chromium's decoders against sharp's import, exact to the pixel (AVIF within one level). */

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const base64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** codec-host's LittleCMS, reached through Node instead of a MessagePort. */
const converter: ProfileToSrgb = async (rgba, width, icc, components) =>
  rgba.set(bytes(await commands.littleCms(base64(rgba), width, base64(icc), components)));
const never: ProfileToSrgb = () => Promise.reject(new Error('No conversion expected.'));

/** The largest difference in any channel. The colour of a fully transparent pixel does not count. */
function difference(a: Uint8Array, b: Uint8Array): number {
  let max = 0;
  for (let p = 0; p < a.length; p += 4) {
    if (a[p + 3] === 0 && b[p + 3] === 0) continue;
    for (let k = 0; k < 4; k++) max = Math.max(max, Math.abs(a[p + k]! - b[p + k]!));
  }
  return max;
}

let cases: BrowserCase[];
const file = (name: string) => bytes(cases.find((c) => c.name === name)!.file);
const decoded = async (data: Uint8Array, toSrgb: ProfileToSrgb = never) =>
  (await decodeImage(data, toSrgb)) as DecodedImage;
beforeAll(async () => {
  cases = await commands.imageCases();
});
afterEach(() => vi.restoreAllMocks());

/** The first word of a case's name. */
const FORMATS = ['png', 'apng', 'jpeg', 'webp', 'gif', 'avif', 'bmp'];
const formatOf = (c: BrowserCase) => c.name.split(' ')[0]!;

describe('decodeImage (ADR-0013)', () => {
  it('is compared with sharp on more than 60 files, none of them of a format left out below', () => {
    const compared = cases.filter((c) => c.want);
    expect(compared.length).toBeGreaterThan(60);
    expect([...new Set(compared.map(formatOf))].sort()).toEqual([...FORMATS].sort());
  });

  // One test each: all of them together take 15 s on a slow CI machine.
  it.each(FORMATS)('gives the pixels sharp gives, for every kind of %s', async (format) => {
    const results: Record<string, unknown> = {};
    const wanted: Record<string, unknown> = {};
    for (const { name, want, tolerance } of cases.filter((c) => c.want && formatOf(c) === format)) {
      let stored: Uint8Array | null = null;
      const image = await decoded(file(name), (rgba, ...profile) => {
        stored = rgba.slice();
        return converter(rgba, ...profile);
      });
      const got = (tolerance > 0 && stored) || image.rgba;
      const off = got.length === bytes(want!.rgba).length ? difference(got, bytes(want!.rgba)) : -1;
      results[name] = [image.width, image.height, off >= 0 && off <= tolerance ? 'same' : off];
      wanted[name] = [want!.width, want!.height, 'same'];
    }
    expect(results).toEqual(wanted);
  });

  it('names the profile it converted from, and asks for no conversion without one', async () => {
    expect((await decoded(file('jpeg with ICC in pieces'), converter)).sourceProfile).toBe('Wide test RGB');
    for (const name of ['jpeg 4:2:0', 'jpeg grey with an RGB ICC (ignored)', 'bmp'])
      expect((await decoded(file(name))).sourceProfile, name).toBeNull();
  });

  it('leaves the area outside the first frame of a GIF transparent', async () => {
    const { width, height, rgba } = await decoded(file('gif with a partial first frame'));
    const px = (x: number, y: number) => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
    expect([width, height]).toEqual([20, 14]);
    expect(px(5, 4)).toEqual([255, 0, 0, 255]);
    expect(px(0, 0)[3]).toBe(0);
  });

  it('leaves TIFF and CMYK JPEG to codec-host, without decoding them here', async () => {
    const decode = vi.spyOn(globalThis, 'createImageBitmap');
    expect(await decodeImage(file('tiff'), never)).toBe('codec-host');
    expect(await decodeImage(file('cmyk jpeg'), never)).toBe('codec-host');
    expect(decode).not.toHaveBeenCalled();
  });

  it('reports a file cut short as damaged, and never sends it on', async () => {
    const names = ['png rgb 8-bit', 'jpeg 4:2:0', 'webp lossy', 'gif', 'avif', 'jpeg with ICC', 'bmp'];
    for (const name of names)
      for (const part of [0.5, 0.9]) {
        const whole = file(name);
        const cut = whole.slice(0, Math.floor(whole.length * part));
        await expect(decodeImage(cut, never), `${name}, ${part}`).rejects.toMatchObject({
          code: 'CORRUPT_IMAGE',
        });
      }
  });

  it('refuses unknown content, and a size over the limit before any decoder runs (T-SEC-01)', async () => {
    const decode = vi.spyOn(globalThis, 'createImageBitmap');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    await expect(decodeImage(svg, never)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
    const bomb = file('png rgb 8-bit');
    new DataView(bomb.buffer).setUint32(16, 100_000);
    new DataView(bomb.buffer).setUint32(20, 100_000);
    await expect(decodeImage(bomb, never)).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(decode).not.toHaveBeenCalled();
  });

  it('lets Chromium convert the colours when codec-host cannot, close to LittleCMS', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const names = ['png rgb + alpha with ICC', 'png 16-bit with ICC', 'jpeg with ICC', 'webp with ICC'];
    for (const name of [...names, 'jpeg grey with ICC']) {
      // Half converted when it failed: none of that may be left.
      const halfway: ProfileToSrgb = (rgba) => {
        rgba.fill(0, 0, rgba.length / 2);
        return Promise.reject(new Error('codec-host ended.'));
      };
      const image = await decoded(file(name), halfway);
      const want = bytes(cases.find((c) => c.name === name)!.want!.rgba);
      expect(difference(image.rgba, want), name).toBeLessThanOrEqual(3);
      expect(image.sourceProfile, name).toBeTruthy();
    }
    expect(warn).toHaveBeenCalledTimes(5);
  });

  it('survives a lost graphics context between images', async () => {
    const contexts: WebGL2RenderingContext[] = [];
    const real = OffscreenCanvas.prototype.getContext;
    await decoded(file('png rgb 8-bit'));
    vi.spyOn(WebGL2RenderingContext.prototype, 'isContextLost').mockReturnValueOnce(true);
    vi.spyOn(OffscreenCanvas.prototype, 'getContext').mockImplementation(function (
      this: OffscreenCanvas,
      ...args: unknown[]
    ) {
      const gl = (real as (...a: unknown[]) => unknown).apply(this, args);
      contexts.push(gl as WebGL2RenderingContext);
      return gl as never;
    });
    const want = cases.find((c) => c.name === 'png rgb 8-bit')!.want!;
    expect(difference((await decoded(file('png rgb 8-bit'))).rgba, bytes(want.rgba))).toBe(0);
    expect(contexts).toHaveLength(1); // a new one
    // Lost while reading: an error, not an empty picture.
    contexts[0]!.getExtension('WEBGL_lose_context')!.loseContext();
    vi.spyOn(WebGL2RenderingContext.prototype, 'isContextLost').mockReturnValueOnce(false);
    await expect(decodeImage(file('png rgb 8-bit'), never)).rejects.toThrow(/graphics card/);
  });
});
