import { crc32 as reference } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { crc32, joinCrc32 } from './crc32';

describe('CRC-32 of zip files', () => {
  it('is the usual one', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), fc.nat(9), (data, from) => {
        // Any start in the buffer and any length: eight bytes at a time must not leave some out.
        expect(crc32(data.subarray(from))).toBe(reference(data.subarray(from)));
      }),
    );
  });

  it('of two pieces is known from theirs', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), fc.uint8Array({ maxLength: 300 }), (a, b) => {
        expect(joinCrc32(crc32(a), crc32(b), b.length)).toBe(reference(Buffer.concat([a, b])));
      }),
    );
    const [a, b] = [new Uint8Array(1000).fill(3), new Uint8Array(5_000_000).fill(4)];
    expect(joinCrc32(crc32(a), crc32(b), b.length)).toBe(reference(Buffer.concat([a, b])));
  });
});
