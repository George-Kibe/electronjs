import { EventEmitter } from 'node:events';
import { MessageChannel, type MessagePort as NodePort } from 'node:worker_threads';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CodecToRenderer } from '@shared/codec-protocol';
import { CODEC_CHUNK_BYTES } from '@shared/constants';
import { GREY, W, WIDE_RGB } from '../../../../test/fixtures/images/make';
import { convertToSrgb } from '../../../codec-host/convert';
import { convertOverPort } from './profile-convert';

/** Both ends of a colour conversion (docs/04 §1.1): the renderer's code and codec-host's, over a real port. */

/** Electron's MessagePortMain over Node's MessagePort: its events carry the message in `data`. */
function portMain(port: NodePort) {
  const main = Object.assign(new EventEmitter(), {
    postMessage: (m: unknown) => port.postMessage(m),
    start: () => port.on('message', (data) => main.emit('message', { data })),
    close: () => port.close(),
  });
  return main;
}

const parentPort = new EventEmitter();
beforeAll(async () => {
  Object.assign(process, { parentPort });
  await import('../../../codec-host/index');
});
afterEach(() => vi.restoreAllMocks());

/** Starts a conversion session in codec-host and returns the renderer's end. */
function session(): MessagePort {
  const { port1, port2 } = new MessageChannel();
  parentPort.emit('message', { data: { type: 'convert', requestId: 'r' }, ports: [portMain(port2)] });
  return port1 as unknown as MessagePort;
}

const noise = (length: number) => Uint8Array.from({ length }, (_, i) => Math.imul(i + 7, 2654435761) >>> 24);

describe('colour conversion over a port (ADR-0013)', () => {
  it('converts an image of several bands in place', async () => {
    const width = 2500;
    const pixels = noise(width * 4 * 6000);
    expect(pixels.length).toBeGreaterThan(3 * CODEC_CHUNK_BYTES);
    const want = Buffer.from(await convertToSrgb(pixels, width, WIDE_RGB, 3));
    await convertOverPort(session(), [pixels], width, WIDE_RGB, 3);
    expect(want.equals(pixels)).toBe(true);
  });

  it('converts many separate tiles, each in its place', async () => {
    const bytes = 256 * 256 * 4;
    const tiles = Array.from({ length: 150 }, (_, i) => noise(bytes).map((v) => v ^ i));
    expect(tiles.length * bytes).toBeGreaterThan(2 * CODEC_CHUNK_BYTES);
    const want = await Promise.all(tiles.map((t) => convertToSrgb(t.slice(), 256, WIDE_RGB, 3)));
    await convertOverPort(session(), tiles, 256, WIDE_RGB, 3);
    tiles.forEach((t, i) => expect(Buffer.from(want[i]!).equals(t), `tile ${i}`).toBe(true));
    await convertOverPort(session(), [], 256, WIDE_RGB, 3); // nothing to do
  });

  it('converts grey, and an image smaller than a band', async () => {
    const pixels = noise(W * 4 * 3).map((v, i, all) => (i % 4 === 3 ? v : all[i - (i % 4)]!));
    const want = await convertToSrgb(pixels, W, GREY, 1);
    await convertOverPort(session(), [pixels], W, GREY, 1);
    expect(Buffer.from(want).equals(pixels)).toBe(true);
  });

  it('refuses a request that makes no sense, and says so', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const start = { type: 'convert-start', width: 4, components: 3, icc: WIDE_RGB };
    const row = new Uint8Array(16);
    const requests: Record<string, unknown[]> = {
      'no start': [{ type: 'chunk', offset: 0, data: row }],
      'an unknown message': [{ type: 'encode-end' }],
      'an impossible width': [{ ...start, width: 0 }],
      'a grey profile for colour': [{ ...start, icc: GREY }],
      'four components': [{ ...start, components: 4 }],
      'no profile': [{ ...start, icc: null }],
      'half a row': [start, { type: 'chunk', offset: 0, data: row.slice(0, 8) }],
      'no pixels': [start, { type: 'chunk', offset: 0, data: new Uint8Array() }],
      'something else than bytes': [start, { type: 'chunk', offset: 0, data: 'pixels' }],
    };
    for (const [name, messages] of Object.entries(requests)) {
      const port = session();
      const answer = new Promise<CodecToRenderer>((resolve) => {
        port.onmessage = (e: MessageEvent<CodecToRenderer>) => resolve(e.data);
      });
      for (const m of messages) port.postMessage(m);
      expect(await answer, name).toMatchObject({ type: 'error', code: 'INTERNAL' });
    }
    expect(log).toHaveBeenCalledTimes(Object.keys(requests).length);
  });

  it('leaves the colours alone when the profile holds nothing usable, as sharp does for a file', async () => {
    const broken = Buffer.from(WIDE_RGB);
    broken.fill(0, 128); // still says it is an RGB profile
    const pixels = noise(W * 4 * 3);
    const before = pixels.slice();
    await convertOverPort(session(), [pixels], W, broken, 3);
    expect(pixels).toEqual(before);
  });
});
