import { view } from './bytes';

/** sRGB's red, green and blue as CIE XYZ, adapted to D50 (Bradford), and D50 itself: IEC 61966-2-1, ICC.1:2001-04. */
const PRIMARIES = {
  rXYZ: [0.4360747, 0.2225045, 0.0139322],
  gXYZ: [0.3850649, 0.7168786, 0.0971045],
  bXYZ: [0.1430804, 0.0606169, 0.7141733],
} as const;
const D50 = [0.9642, 1, 0.8249] as const;

/** Light for a level (both 0..1). */
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

let profile: Uint8Array | null = null;

/**
 * An sRGB ICC profile (version 2, about 1 KB) for files that are written without sharp, which embeds its own: a PSD
 * (docs/09 §3). The tone curve has a point for every 8-bit level, so those convert exactly.
 */
export function srgbProfile(): Uint8Array {
  return (profile ??= build());
}

function build(): Uint8Array {
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (v: number) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const fixed = (v: number) => u32(Math.round(v * 65536));
  const data = (type: string, body: readonly number[]) => [...ascii(type), 0, 0, 0, 0, ...body];
  const xyz = (v: readonly number[]) => data('XYZ ', v.flatMap(fixed));
  const name = [...ascii('sRGB IEC61966-2.1'), 0];
  const curve = Array.from({ length: 256 }, (_, i) => Math.round(linear(i / 255) * 65535));

  // The same data serves all three curves.
  const contents: Array<[tags: string[], data: number[]]> = [
    [['desc'], data('desc', [...u32(name.length), ...name, ...Array<number>(4 + 4 + 2 + 1 + 67).fill(0)])],
    [['cprt'], data('text', [...ascii('No copyright, use freely'), 0])],
    [['wtpt'], xyz(D50)],
    ...Object.entries(PRIMARIES).map(([tag, v]): [string[], number[]] => [[tag], xyz(v)]),
    [['rTRC', 'gTRC', 'bTRC'], data('curv', [...u32(256), ...curve.flatMap((v) => [v >> 8, v & 255])])],
  ];
  const entries: number[] = [];
  const body: number[] = [];
  const count = contents.reduce((n, [tags]) => n + tags.length, 0);
  const start = 128 + 4 + 12 * count;
  for (const [tags, bytes] of contents) {
    for (const tag of tags) entries.push(...ascii(tag), ...u32(start + body.length), ...u32(bytes.length));
    body.push(...bytes);
    while (body.length % 4) body.push(0);
  }
  const out = new Uint8Array(start + body.length);
  const header = view(out);
  header.setUint32(0, out.length);
  header.setUint32(8, 0x02100000);
  out.set(ascii('mntrRGB XYZ '), 12);
  [2026, 1, 1].forEach((v, i) => header.setUint16(24 + i * 2, v));
  out.set(ascii('acsp'), 36);
  out.set(D50.flatMap(fixed), 68);
  out.set([...u32(count), ...entries, ...body], 128);
  return out;
}
