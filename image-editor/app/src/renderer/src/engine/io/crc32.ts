/** The CRC-32 that zip files carry, over eight bytes at a time: 256 entries for each of their places, the last first. */
const POLYNOMIAL = 0xedb88320;
const table = new Int32Array(8 * 256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? (c >>> 1) ^ POLYNOMIAL : c >>> 1;
  table[n] = c;
}
for (let n = 256; n < table.length; n++) table[n] = (table[n - 256]! >>> 8) ^ table[table[n - 256]! & 255]!;

export function crc32(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let c = -1;
  let i = 0;
  for (const end = data.length - 7; i < end; i += 8) {
    const a = c ^ view.getInt32(i, true);
    const b = view.getInt32(i + 4, true);
    c =
      table[1792 + (a & 255)]! ^
      table[1536 + ((a >>> 8) & 255)]! ^
      table[1280 + ((a >>> 16) & 255)]! ^
      table[1024 + (a >>> 24)]! ^
      table[768 + (b & 255)]! ^
      table[512 + ((b >>> 8) & 255)]! ^
      table[256 + ((b >>> 16) & 255)]! ^
      table[b >>> 24]!;
  }
  for (; i < data.length; i++) c = (c >>> 8) ^ table[(c ^ data[i]!) & 255]!;
  return ~c >>> 0;
}

/** Product of two polynomials over GF(2), modulo the CRC's. The highest bit is x⁰, the next one x¹, and so on. */
function times(a: number, b: number): number {
  let product = 0;
  for (let bit = 1 << 31; bit !== 0; bit >>>= 1) {
    if (a & bit) product ^= b;
    b = b & 1 ? (b >>> 1) ^ POLYNOMIAL : b >>> 1;
  }
  return product;
}

/**
 * The CRC-32 of two pieces in a row, from that of each, so that several workers can each check their own. Every bit
 * that follows multiplies the first one by x (zlib's `crc32_combine`).
 */
export function joinCrc32(first: number, second: number, secondBytes: number): number {
  let power = 1 << 23; // x⁸, one byte
  for (let n = secondBytes; n > 0; n = Math.floor(n / 2)) {
    if (n % 2 === 1) first = times(first, power);
    power = times(power, power);
  }
  return (first ^ second) >>> 0;
}
