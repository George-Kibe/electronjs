/** Reads past the end throw a RangeError, which the header reader reports as a damaged file. */
export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export const ascii = (b: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...b.subarray(at, at + length));
