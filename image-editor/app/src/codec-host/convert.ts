import sharp, { type Metadata, type Sharp, type SharpOptions } from 'sharp';

type Pixels = {
  data: Uint8Array;
  width: number;
  height: number;
  /** 2 = grey + alpha, 4 = RGB + alpha; 8 bits each, alpha straight. */
  channels: 2 | 4;
  icc: Uint8Array;
  /** EXIF orientation, 1 to 8. */
  orientation?: number;
};

/**
 * Pixels and their ICC profile as an uncompressed TIFF, the simplest file that carries both: sharp cannot
 * take a source profile with raw pixels.
 */
function wrapInTiff({ data, width, height, channels, icc, orientation = 1 }: Pixels): Buffer {
  const SHORT = 3;
  const LONG = 4;
  const UNDEFINED = 7;
  const rgb = channels === 4;
  const tagCount = 14;
  const bitsAt = 8 + 2 + tagCount * 12 + 4;
  const iccAt = bitsAt + 8;
  const dataAt = iccAt + icc.length + (icc.length & 1);
  const tags: Array<[tag: number, type: number, count: number, value: number]> = [
    [256, LONG, 1, width],
    [257, LONG, 1, height],
    // Two 16-bit values fit in the entry itself; four do not.
    [258, SHORT, channels, rgb ? bitsAt : 8 | (8 << 16)],
    [259, SHORT, 1, 1], // not compressed
    [262, SHORT, 1, rgb ? 2 : 1], // RGB, or grey with 0 as black
    [273, LONG, 1, dataAt],
    [274, SHORT, 1, orientation],
    [277, SHORT, 1, channels],
    [278, LONG, 1, height], // all rows in one strip
    [279, LONG, 1, data.length],
    [284, SHORT, 1, 1], // interleaved
    [338, SHORT, 1, 2], // the extra channel is straight alpha
    [339, SHORT, 1, 1], // unsigned
    [34675, UNDEFINED, icc.length, iccAt],
  ];
  const head = Buffer.alloc(dataAt);
  head.write('II', 0, 'latin1');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tagCount, 8);
  tags.forEach(([tag, type, count, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(type, at + 2);
    head.writeUInt32LE(count, at + 4);
    head.writeUInt32LE(value, at + 8); // little-endian, so a SHORT sits in the first two bytes
  });
  for (let i = 0; i < channels; i++) head.writeUInt16LE(8, bitsAt + i * 2);
  head.set(icc, iccAt);
  return Buffer.concat([head, data]);
}

/**
 * Converts whole rows of straight RGBA8 from their ICC profile to sRGB with LittleCMS (ADR-0004), exactly as
 * sharp does for a file with that profile. `components` is 1 for a grey image (its R, G and B are equal).
 */
export async function convertToSrgb(
  rgba: Uint8Array,
  width: number,
  icc: Uint8Array,
  components: 1 | 3,
): Promise<Uint8Array> {
  let data = rgba;
  if (components === 1) {
    data = new Uint8Array(rgba.length / 2);
    for (let i = 0, o = 0; i < rgba.length; i += 4) {
      data[o++] = rgba[i]!;
      data[o++] = rgba[i + 3]!;
    }
  }
  const height = rgba.length / (width * 4);
  const tiff = wrapInTiff({ data, width, height, channels: components === 1 ? 2 : 4, icc });
  const out = await sharp(tiff).toColourspace('srgb').ensureAlpha().raw({ depth: 'uchar' }).toBuffer();
  if (out.length !== rgba.length) throw new Error('The converted pixels have the wrong size.');
  return out;
}

/**
 * Opens an image, working around sharp for 16-bit ones with an ICC profile: it converts RGB to Display P3
 * instead of sRGB, and does not convert grey at all. Taken to 8 bits first, both convert correctly.
 */
export async function openImage(
  input: string | Buffer,
  meta: Metadata,
  options: SharpOptions,
): Promise<Sharp> {
  const grey = meta.space === 'grey16';
  if (!meta.icc || !(grey || meta.space === 'rgb16')) return sharp(input, options);
  const { data, info } = await sharp(input, { ...options, ignoreIcc: true })
    .toColourspace(grey ? 'b-w' : 'srgb')
    .ensureAlpha()
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  return sharp(
    wrapInTiff({
      data,
      width: info.width,
      height: info.height,
      channels: info.channels as 2 | 4,
      icc: meta.icc,
      orientation: meta.orientation,
    }),
    options,
  );
}
