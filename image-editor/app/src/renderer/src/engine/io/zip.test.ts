import { deflateSync, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { crc32 } from './crc32';
import { ZipFrame } from './zip';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('zip files from front to back (ADR-0007)', () => {
  it('holds stored and deflated files, with their sizes, checksums and dates', () => {
    const zip = new ZipFrame(new Date(2026, 11, 27, 15, 42, 36));
    const plain = bytes('as it is');
    const long = bytes('again and '.repeat(100));
    const packed = deflateSync(long);
    const file = Buffer.concat([
      zip.header('plain', plain.length, crc32(plain)),
      plain,
      zip.header('ordner/lang.txt', packed.length, crc32(long), long.length),
      packed,
      zip.header('empty', 0, 0),
      zip.end(),
    ]);
    const seen: unknown[] = [];
    const files = unzipSync(new Uint8Array(file), {
      filter: ({ name, size, originalSize, compression }) => {
        seen.push([name, size, originalSize, compression]);
        return true;
      },
    });
    expect(seen).toEqual([
      ['plain', 8, 8, 0],
      ['ordner/lang.txt', packed.length, 1000, 8],
      ['empty', 0, 0, 0],
    ]);
    expect(Object.entries(files).map(([name, data]) => [name, Buffer.from(data).toString()])).toEqual([
      ['plain', 'as it is'],
      ['ordner/lang.txt', 'again and '.repeat(100)],
      ['empty', ''],
    ]);
    // The header of the first file: its checksum, and the date as DOS counts it (two seconds at a time).
    expect(file.readUInt32LE(14)).toBe(crc32(plain));
    expect(file.readUInt16LE(10)).toBe((15 << 11) | (42 << 5) | 18);
    expect(file.readUInt16LE(12)).toBe((46 << 9) | (12 << 5) | 27);
  });

  it('refuses what its numbers cannot say, rather than write a broken file', () => {
    const zip = new ZipFrame();
    zip.header('big', 0xffffff00, 0);
    expect(() => zip.header('more', 300, 0)).toThrow(RangeError);
    const many = new ZipFrame();
    for (let i = 0; i < 0xffff; i++) many.header('x', 0, 0);
    expect(() => many.header('x', 0, 0)).toThrow(RangeError);
  });
});
