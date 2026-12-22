import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { openImage } from '../../../src/codec-host/convert';

/**
 * Image files for the import tests (ADR-0013), made here so that no opaque binary is committed: the unit
 * tests read their headers, the browser tests and E2E decode them, and sharp's import is the reference.
 * PNG chunks, GIFs, TIFFs and ICC profiles are written by hand, for the cases sharp cannot write.
 */
export type ImageCase = {
  file: Buffer;
  /**
   * Largest difference from sharp in any channel: 0, unless the two decoders round differently. Then it
   * holds before a colour profile is converted, which can turn 1 into 16 near the edge of sRGB.
   */
  tolerance: number;
};

/** Odd sizes, so chroma edges and partly filled bytes are covered. */
export const W = 61;
export const H = 43;

/** Deterministic noise. */
function noise(length: number, seed = 7): Buffer {
  const out = Buffer.alloc(length);
  for (let i = 0, s = seed; i < length; i++) out[i] = (s = (s * 1103515245 + 12345) & 0x7fffffff) >>> 16;
  return out;
}

// ---- PNG ---------------------------------------------------------------------------------------------------

export function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ihdr(width: number, height: number, depth: number, colourType: number): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = depth;
  data[9] = colourType;
  return pngChunk('IHDR', data);
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Compressed scanlines, all with filter 0. */
function scanlines(width: number, height: number, bitsPerPixel: number, pixels: Buffer): Buffer {
  const row = Math.ceil((width * bitsPerPixel) / 8);
  const rows = Array.from({ length: height }, (_, y) => [
    Buffer.from([0]),
    pixels.subarray(y * row, (y + 1) * row),
  ]);
  return deflateSync(Buffer.concat(rows.flat()));
}

type PngOptions = { width?: number; height?: number; pixels?: Buffer; extra?: Buffer[] };

export function png(depth: number, colourType: number, options: PngOptions = {}): Buffer {
  const { width = W, height = H, extra = [] } = options;
  const bits = depth * CHANNELS[colourType]!;
  const pixels = options.pixels ?? noise(Math.ceil((width * bits) / 8) * height);
  return Buffer.concat([
    PNG_SIGNATURE,
    ihdr(width, height, depth, colourType),
    ...extra,
    pngChunk('IDAT', scanlines(width, height, bits, pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const u32 = (...values: number[]) => {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => out.writeUInt32BE(v, i * 4));
  return out;
};

export const iccp = (profile: Uint8Array) =>
  pngChunk('iCCP', Buffer.concat([Buffer.from('test\0\0', 'latin1'), deflateSync(profile)]));

/** An animated PNG: IDAT is red; the animation shows it first, or leaves it out and shows only blue. */
export function apng(idatIsAFrame: boolean): Buffer {
  const [w, h] = [12, 9];
  const flat = (rgb: number[]) =>
    scanlines(w, h, 24, Buffer.from(Array.from({ length: w * h }, () => rgb).flat()));
  let sequence = 0;
  const frame = () => {
    const data = Buffer.alloc(26);
    [sequence++, w, h, 0, 0].forEach((v, i) => data.writeUInt32BE(v, i * 4));
    data.writeUInt16BE(1, 20);
    data.writeUInt16BE(10, 22);
    return pngChunk('fcTL', data);
  };
  return Buffer.concat([
    PNG_SIGNATURE,
    ihdr(w, h, 8, 2),
    pngChunk('acTL', u32(idatIsAFrame ? 2 : 1, 0)),
    ...(idatIsAFrame ? [frame()] : []),
    pngChunk('IDAT', flat([255, 0, 0])),
    frame(),
    pngChunk('fdAT', Buffer.concat([u32(sequence++), flat([0, 0, 255])])),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- ICC ---------------------------------------------------------------------------------------------------

const s15 = (v: number) => {
  const out = Buffer.alloc(4);
  out.writeInt32BE(Math.round(v * 65536));
  return out;
};
const tag = (type: string, ...data: Uint8Array[]) => {
  const body = Buffer.concat([Buffer.from(`${type}\0\0\0\0`, 'latin1'), ...data]);
  return Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4)]);
};
const xyz = (x: number, y: number, z: number) => tag('XYZ ', s15(x), s15(y), s15(z));
const gamma = (g: number) => tag('curv', u32(1), Buffer.from([Math.floor(g), Math.round((g % 1) * 256)]));
export const description = (name: string) =>
  tag('desc', u32(name.length + 1), Buffer.from(`${name}\0`, 'latin1'), Buffer.alloc(78));

export function iccProfile(space: 'RGB ' | 'GRAY', tags: Record<string, Buffer>): Buffer {
  const entries = Object.entries(tags);
  const table = Buffer.alloc(4 + entries.length * 12);
  table.writeUInt32BE(entries.length, 0);
  let at = 128 + table.length;
  entries.forEach(([name, data], i) => {
    table.write(name, 4 + i * 12, 'latin1');
    table.writeUInt32BE(at, 8 + i * 12);
    table.writeUInt32BE(data.length, 12 + i * 12);
    at += data.length;
  });
  const head = Buffer.alloc(128);
  head.writeUInt32BE(at, 0);
  head.writeUInt32BE(0x02400000, 8);
  head.write(`mntr${space}XYZ `, 12, 'latin1');
  head.write('acsp', 36, 'latin1');
  Buffer.concat([s15(0.9642), s15(1), s15(0.8249)]).copy(head, 68);
  return Buffer.concat([head, table, ...entries.map(([, data]) => data)]);
}

/** A wide-gamut RGB profile (Adobe RGB's primaries, gamma 2.2) and a grey one (gamma 1.8). */
export const WIDE_RGB = iccProfile('RGB ', {
  desc: description('Wide test RGB'),
  wtpt: xyz(0.9505, 1, 1.0891),
  rXYZ: xyz(0.60974, 0.31111, 0.01947),
  gXYZ: xyz(0.20528, 0.62567, 0.06087),
  bXYZ: xyz(0.14919, 0.06322, 0.74457),
  rTRC: gamma(2.2),
  gTRC: gamma(2.2),
  bTRC: gamma(2.2),
});
export const GREY = iccProfile('GRAY', {
  desc: description('Grey gamma 1.8'),
  wtpt: xyz(0.9505, 1, 1.0891),
  kTRC: gamma(1.8),
});

// ---- JPEG, WebP, GIF, TIFF ----------------------------------------------------------------------------------------

/** Adds the profile right after the start marker, split over `pieces` segments. */
export function withJpegProfile(jpeg: Buffer, profile: Uint8Array, pieces = 1): Buffer {
  const size = Math.ceil(profile.length / pieces);
  const segments = Array.from({ length: pieces }, (_, i) => {
    const part = profile.subarray(i * size, (i + 1) * size);
    const head = Buffer.from([0xff, 0xe2, 0, 0, ...Buffer.from('ICC_PROFILE\0', 'latin1'), i + 1, pieces]);
    head.writeUInt16BE(head.length - 2 + part.length, 2);
    return Buffer.concat([head, part]);
  });
  return Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
}

/** Adds an EXIF segment that holds the orientation and nothing else. */
function withJpegOrientation(jpeg: Buffer, orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write('II*\0', 0, 'latin1');
  [8, 1, 0x0112, 3, 1, orientation].reduce((at, v, i) => {
    const long = i === 0 || i === 4; // the directory's offset, and the count
    return long ? tiff.writeUInt32LE(v, at) : tiff.writeUInt16LE(v, at);
  }, 4);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, body.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

const u24 = (v: number) => [v & 255, (v >> 8) & 255, v >> 16];

function riffChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
}

/** A two-frame WebP: a red patch that leaves part of the canvas uncovered, then blue all over. */
export async function animatedWebp(): Promise<Buffer> {
  const [w, h] = [20, 14];
  const frame = async (x: number, y: number, width: number, height: number, background: string) => {
    const still = await sharp({ create: { width, height, channels: 3, background } })
      .webp({ lossless: true })
      .toBuffer();
    // A still file is a 12-byte RIFF header and the picture chunk.
    const place = [...u24(x / 2), ...u24(y / 2), ...u24(width - 1), ...u24(height - 1), ...u24(100), 0];
    return riffChunk('ANMF', Buffer.concat([Buffer.from(place), still.subarray(12)]));
  };
  const chunks = Buffer.concat([
    riffChunk('VP8X', Buffer.from([0x12, 0, 0, 0, ...u24(w - 1), ...u24(h - 1)])),
    riffChunk('ANIM', Buffer.from([255, 0, 255, 255, 0, 0])), // a magenta background, which decoders ignore
    await frame(4, 2, 8, 6, '#f00'),
    await frame(0, 0, w, h, '#00f'),
  ]);
  return riffChunk('RIFF', Buffer.concat([Buffer.from('WEBP', 'latin1'), chunks]));
}

type GifFrame = { x: number; y: number; width: number; height: number; /** 1 red, 2 blue */ colour: number };

/** A GIF whose frames can sit anywhere on (or beyond) its screen. */
export function gif(width: number, height: number, frames: GifFrame[]): Buffer {
  const u16 = (v: number) => [v & 255, v >> 8];
  const blocks = frames.flatMap((f) => {
    // LZW with 3-bit codes only: a clear code before every pixel keeps the table from growing.
    const codes = Array.from({ length: f.width * f.height }, () => [4, f.colour]).flat();
    const bits = [...codes, 5].map((c) => [c & 1, (c >> 1) & 1, c >> 2]).flat();
    const data = Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) =>
      bits.slice(i * 8, i * 8 + 8).reduce((v, bit, k) => v | (bit << k), 0),
    );
    const chunks: number[] = [];
    for (let i = 0; i < data.length; i += 255) {
      const part = data.slice(i, i + 255);
      chunks.push(part.length, ...part);
    }
    return [0x2c, ...u16(f.x), ...u16(f.y), ...u16(f.width), ...u16(f.height), 0, 2, ...chunks, 0];
  });
  const palette = [10, 20, 30, 255, 0, 0, 0, 0, 255, 0, 0, 0];
  return Buffer.from([...Buffer.from('GIF89a'), ...u16(width), ...u16(height), 0x91, 0, 0, ...palette, ...blocks, 0x3b]);
}

/** An uncompressed little-endian TIFF filled with one colour (8-bit values, also when stored as 16-bit). */
export function flatTiff(colour: number[], depth: 8 | 16, icc?: Uint8Array): Buffer {
  const n = colour.length;
  const [w, h] = [6, 4];
  const row = Array.from({ length: w }, () => colour.flatMap((v) => (depth === 16 ? [v, v] : [v]))).flat();
  const pixels = Buffer.from(Array.from({ length: h }, () => row).flat());
  const tags: Array<[number, number, number, number]> = [
    [256, 4, 1, w],
    [257, 4, 1, h],
    [258, 3, 1, depth],
    [259, 3, 1, 1],
    [262, 3, 1, n === 1 ? 1 : 2],
    [273, 4, 1, 0],
    [277, 3, 1, n],
    [278, 4, 1, h],
    [279, 4, 1, pixels.length],
    [284, 3, 1, 1],
  ];
  if (icc) tags.push([34675, 7, icc.length, 0]);
  const bitsAt = 10 + tags.length * 12 + 4;
  const iccAt = bitsAt + 8;
  const dataAt = iccAt + (icc ? icc.length + (icc.length & 1) : 0);
  const head = Buffer.alloc(dataAt);
  head.write('II*\0', 0, 'latin1');
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tags.length, 8);
  tags.forEach(([id, type, count, value], i) => {
    const at = 10 + i * 12;
    const bits = id === 258 && n === 3;
    head.writeUInt16LE(id, at);
    head.writeUInt16LE(type, at + 2);
    head.writeUInt32LE(bits ? 3 : count, at + 4);
    head.writeUInt32LE(bits ? bitsAt : id === 273 ? dataAt : id === 34675 ? iccAt : value, at + 8);
  });
  for (let i = 0; i < 3; i++) head.writeUInt16LE(depth, bitsAt + i * 2);
  if (icc) head.set(icc, iccAt);
  return Buffer.concat([head, pixels]);
}

// ---- the cases ----------------------------------------------------------------------------------------------

const gradient = Buffer.alloc(W * H * 3);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++)
    gradient.set([(x * 255) / W, (y * 255) / H, 128 + 100 * Math.sin(x / 5)], (y * W + x) * 3);

/** A colour picture, and noise with alpha from 0 to 255. */
export const colour = () => sharp(gradient, { raw: { width: W, height: H, channels: 3 } });
export const translucent = () => sharp(noise(W * H * 4), { raw: { width: W, height: H, channels: 4 } });
const grey = () =>
  sharp(noise(W * H), { raw: { width: W, height: H, channels: 1 } }).toColourspace('b-w');

/** Everything Chromium decodes for us, by name. */
export async function imageCases(): Promise<Record<string, ImageCase>> {
  const cases: Record<string, ImageCase> = {};
  const add = (name: string, file: Buffer, tolerance = 0) => (cases[name] = { file, tolerance });

  for (const depth of [1, 2, 4, 8, 16]) add(`png grey ${depth}-bit`, png(depth, 0));
  for (const depth of [8, 16]) {
    add(`png grey + alpha ${depth}-bit`, png(depth, 4));
    add(`png rgb ${depth}-bit`, png(depth, 2));
    add(`png rgb + alpha ${depth}-bit`, png(depth, 6));
  }
  const palette = pngChunk('PLTE', noise(768, 3));
  add('png palette', png(8, 3, { extra: [palette] }));
  add('png palette + alpha', png(8, 3, { extra: [palette, pngChunk('tRNS', noise(256, 5))] }));
  const keyed = noise(W * H * 3).map((v) => (v < 128 ? 9 : 200)) as Buffer;
  const key = pngChunk('tRNS', Buffer.from([0, 9, 0, 9, 0, 9]));
  add('png rgb with a transparent colour', png(8, 2, { pixels: Buffer.from(keyed), extra: [key] }));
  add('png interlaced', await translucent().png({ progressive: true }).toBuffer());
  // Colour tags other than ICC are ignored, as sharp ignores them (docs/09 §2).
  add('png gAMA 1.0', png(8, 2, { extra: [pngChunk('gAMA', u32(100_000))] }));
  add('png cICP Display P3', png(8, 2, { extra: [pngChunk('cICP', Buffer.from([12, 13, 0, 1]))] }));
  add('png wider than a tile', png(8, 6, { width: 2055, height: 5 }));
  add('png taller than a tile', png(8, 6, { width: 5, height: 2055 }));
  add('apng starting with its default image', apng(true));
  add('apng without its default image', apng(false));

  add('jpeg 4:4:4', await colour().jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer());
  add('jpeg 4:2:0', await colour().jpeg({ quality: 80, chromaSubsampling: '4:2:0' }).toBuffer());
  add('jpeg progressive', await colour().jpeg({ quality: 80, progressive: true }).toBuffer());
  add('jpeg mozjpeg', await colour().jpeg({ quality: 75, mozjpeg: true }).toBuffer());
  add('jpeg grey', await grey().jpeg({ quality: 90 }).toBuffer());

  add('webp lossless + alpha', await translucent().webp({ lossless: true, exact: true }).toBuffer());
  add('webp lossy', await colour().webp({ quality: 85 }).toBuffer());
  add('webp lossy + alpha', await translucent().webp({ quality: 80 }).toBuffer());
  add('webp animated', await animatedWebp());
  add('gif', await colour().gif().toBuffer());
  add('gif larger than its screen', gif(10, 8, [{ x: 0, y: 0, width: 20, height: 14, colour: 1 }]));
  add('gif without a screen size', gif(0, 0, [{ x: 0, y: 0, width: 12, height: 9, colour: 2 }]));
  // YUV to RGB rounds differently in libheif and Chromium.
  add('avif', await colour().avif({ quality: 70 }).toBuffer(), 1);
  add('avif + alpha', await translucent().avif({ quality: 80, chromaSubsampling: '4:4:4' }).toBuffer(), 1);
  add('avif lossless', await colour().avif({ lossless: true }).toBuffer());

  for (let orientation = 2; orientation <= 8; orientation++)
    add(`jpeg orientation ${orientation}`, withJpegOrientation(await colour().jpeg().toBuffer(), orientation));
  // sharp's withMetadata adds an sRGB profile too, so these are converted and turned.
  for (const orientation of [3, 5, 6, 8]) {
    const turned = () => translucent().withMetadata({ orientation });
    add(`png orientation ${orientation}`, await turned().png().toBuffer());
    add(`webp orientation ${orientation}`, await turned().webp({ lossless: true, exact: true }).toBuffer());
    add(`avif orientation ${orientation}`, await colour().withMetadata({ orientation }).avif().toBuffer(), 1);
  }

  const p3 = () => colour().withIccProfile('p3', { attach: true });
  add('png rgb with ICC', png(8, 2, { extra: [iccp(WIDE_RGB)] }));
  add('png rgb + alpha with ICC', png(8, 6, { extra: [iccp(WIDE_RGB)] }));
  add('png palette with ICC', png(8, 3, { extra: [iccp(WIDE_RGB), palette] }));
  add('png grey with ICC', png(8, 0, { extra: [iccp(GREY)] }));
  add('png grey + alpha with ICC', png(8, 4, { extra: [iccp(GREY)] }));
  add('png 16-bit with ICC', png(16, 2, { extra: [iccp(WIDE_RGB)] }));
  add('png grey with an RGB ICC (ignored)', png(8, 0, { extra: [iccp(WIDE_RGB)] }));
  add('png rgb with a grey ICC (ignored)', png(8, 2, { extra: [iccp(GREY)] }));
  add('jpeg with ICC', await p3().jpeg({ quality: 92 }).toBuffer());
  add('jpeg with ICC in pieces', withJpegProfile(await colour().jpeg().toBuffer(), WIDE_RGB, 3));
  add('jpeg grey with ICC', withJpegProfile(await grey().jpeg().toBuffer(), GREY));
  add('jpeg grey with an RGB ICC (ignored)', withJpegProfile(await grey().jpeg().toBuffer(), WIDE_RGB));
  add('jpeg with a broken ICC (ignored)', withJpegProfile(await colour().jpeg().toBuffer(), noise(600)));
  add('webp with ICC', await p3().webp({ lossless: true }).toBuffer());
  add('avif with ICC', await p3().avif({ quality: 80 }).toBuffer(), 1);
  return cases;
}

export type Pixels = { width: number; height: number; rgba: Buffer };

/**
 * The reference: the file imported by sharp, as codec-host does for the formats it still decodes; or, with
 * `ignoreIcc`, the file's own colour values.
 */
export async function sharpImport(file: Buffer, ignoreIcc = false): Promise<Pixels> {
  const image = ignoreIcc
    ? sharp(file, { ignoreIcc })
    : await openImage(file, await sharp(file).metadata(), {});
  const { data, info } = await image
    .rotate()
    .toColourspace('srgb')
    .ensureAlpha()
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: data };
}
