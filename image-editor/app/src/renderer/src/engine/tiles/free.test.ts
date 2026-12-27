import { expect, it } from 'vitest';
import { freeBuffers } from './free';

it('frees every buffer in a message, through views, arrays and objects', () => {
  const tiles = new ArrayBuffer(64); // two tiles on one buffer, as a packed job has them
  const message = {
    id: 7,
    job: {
      layer: {
        id: 'a',
        tiles: [
          ['0,0', new Uint8Array(tiles, 0, 32)],
          ['1,0', new Uint8Array(tiles, 32)],
        ] as const,
      },
      selection: null,
      icc: new Uint8ClampedArray(8),
      raw: new ArrayBuffer(4),
    },
  };
  freeBuffers(message);
  expect(message.job.layer.tiles.map(([, t]) => t.byteLength)).toEqual([0, 0]);
  expect([tiles.byteLength, message.job.icc.byteLength, message.job.raw.byteLength]).toEqual([0, 0, 0]);
});

it('leaves alone what was sent away already, what threads share, and what is not plain data', () => {
  const sent = new Uint8Array(16);
  structuredClone(sent.buffer, { transfer: [sent.buffer] });
  const shared = new Uint8Array(new SharedArrayBuffer(16));
  const own = new Uint8Array(4);
  class Port {
    readonly buffer = own.buffer;
  }
  freeBuffers([sent, shared, new Port(), null, undefined, 'text', 3]);
  expect([shared.byteLength, own.byteLength]).toEqual([16, 4]);
});
