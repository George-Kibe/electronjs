import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import type { CodecToRenderer, RendererToCodec } from '@shared/codec-protocol';
import type { BrowserCase } from '../../../../test/fixtures/images/browser';
import { openImage, openPastedImage } from './open-image';

/**
 * Opening a file from end to end, with the real decode worker. Only main and codec-host are stand-ins: a
 * `file.readBytes` over the test's files, and a port whose other end converts the colours in Node.
 */
const files = vi.hoisted(() => new Map<string, Uint8Array>());
const codec = vi.hoisted(() => ({
  /** What the other end of a conversion port does with a message. */
  answer: null as null | ((port: MessagePort, message: unknown) => void),
  decode: vi.fn(() => Promise.resolve('from codec-host')),
  convert: vi.fn(() => Promise.resolve({ requestId: 'r' })),
}));
vi.mock('./api', () => ({
  api: {
    file: {
      readBytes: (ref: { id: string }, head?: number) =>
        Promise.resolve(files.get(ref.id)!.slice(0, head ?? undefined)),
    },
    codec: { convert: codec.convert },
  },
}));
vi.mock('./codec', () => ({
  decodeInCodecHost: codec.decode,
  codecPort: () => {
    const { port1, port2 } = new MessageChannel();
    const answer = codec.answer!;
    port2.onmessage = ({ data }) => answer(port2, data);
    return Promise.resolve(port1);
  },
}));

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const base64 = (b: Uint8Array) => btoa(Array.from(b, (v) => String.fromCharCode(v)).join(''));
const send = (port: MessagePort, m: CodecToRenderer) => port.postMessage(m);

let cases: BrowserCase[];
const wanted = (name: string) => bytes(cases.find((c) => c.name === name)!.want!.rgba);
const open = (name: string) => openImage({ id: name, displayName: name, displayDir: '' });
beforeAll(async () => {
  cases = await commands.imageCases();
  for (const c of cases) files.set(c.name, bytes(c.file));
  files.set('text', new TextEncoder().encode('not an image'));
  files.set('empty', new Uint8Array());
});

/** codec-host's side of a conversion, as in codec-host/index.ts. */
function littleCms(): (port: MessagePort, message: unknown) => void {
  let start: Extract<RendererToCodec, { type: 'convert-start' }>;
  return (port, message) => {
    const m = message as RendererToCodec;
    if (m.type === 'convert-start') start = m;
    else if (m.type === 'chunk')
      void commands
        .littleCms(base64(m.data), start.width, base64(start.icc), start.components)
        .then((rgba) => send(port, { type: 'chunk', offset: m.offset, data: bytes(rgba) }));
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  codec.answer = littleCms();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('opening an image file (FR-DOC-02, ADR-0013)', () => {
  it('decodes it in the worker, with codec-host only for the colours of a profile', async () => {
    const plain = await open('png rgb + alpha 8-bit');
    expect(plain).toMatchObject({ width: 61, height: 43, sourceProfile: null, exif: null });
    expect(plain.rgba).toEqual(wanted('png rgb + alpha 8-bit'));
    expect(codec.convert).not.toHaveBeenCalled();

    const wide = await open('jpeg with ICC in pieces');
    expect(wide.sourceProfile).toBe('Wide test RGB');
    expect(wide.rgba).toEqual(wanted('jpeg with ICC in pieces'));
    expect(codec.convert).toHaveBeenCalledOnce();
    expect(codec.decode).not.toHaveBeenCalled();
    expect((await open('jpeg orientation 6')).exif).toBeInstanceOf(Uint8Array);
  });

  it('hands TIFF and CMYK JPEG to codec-host', async () => {
    expect(await open('tiff')).toBe('from codec-host');
    expect(await open('cmyk jpeg')).toBe('from codec-host');
    expect(codec.decode).toHaveBeenCalledTimes(2);
  });

  it('says what is wrong with a file, and never tries codec-host instead', async () => {
    for (const name of ['text', 'empty'])
      await expect(open(name)).rejects.toMatchObject({ error: { code: 'UNSUPPORTED_FORMAT' } });
    const whole = files.get('jpeg 4:2:0')!;
    files.set('cut', whole.slice(0, whole.length / 2));
    await expect(open('cut')).rejects.toMatchObject({
      error: { code: 'CORRUPT_IMAGE', message: expect.stringMatching(/damaged/) },
    });
    expect(codec.decode).not.toHaveBeenCalled();
  });

  // A codec-host that dies is in e2e/import.spec.ts: this Chromium's ports have no `close` event yet.
  it('opens a file with a profile when codec-host does not convert it', async () => {
    const answers: Record<string, () => void> = {
      'reports an error': () =>
        (codec.answer = (port, m) => {
          if ((m as RendererToCodec).type === 'chunk')
            send(port, { type: 'error', code: 'INTERNAL', message: 'x' });
        }),
      'answers with something else': () => (codec.answer = (port) => send(port, { type: 'done' })),
      'sends too much': () =>
        (codec.answer = (port) =>
          send(port, { type: 'chunk', offset: 8, data: new Uint8Array(61 * 43 * 4) })),
      'cannot be started': () => codec.convert.mockRejectedValueOnce(new Error('gone')),
    };
    const want = wanted('png rgb + alpha with ICC');
    for (const [name, fail] of Object.entries(answers)) {
      fail();
      const image = await open('png rgb + alpha with ICC');
      expect(image.sourceProfile, name).toBe('Wide test RGB');
      // Chromium's own conversion: close, and the alpha untouched.
      expect(Math.max(...image.rgba.map((v, i) => Math.abs(v - want[i]!))), name).toBeLessThanOrEqual(3);
    }
  });

  it('stops an image that takes too long, opened or pasted, and says so', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const name = 'png rgb with ICC';
    const paste = () => openPastedImage(new Blob([files.get(name)! as BlobPart]));
    for (const start of [() => open(name), paste]) {
      const asked = new Promise<void>((resolve) => (codec.answer = () => resolve())); // and never answers
      const opening = expect(start()).rejects.toThrow(/took too long/);
      await asked;
      vi.advanceTimersByTime(120_000);
      await opening;
    }
    expect(terminate).toHaveBeenCalledTimes(2);
  });
});

describe('pasting an image (FR-DOC-12)', () => {
  it('decodes it the same way', async () => {
    const image = await openPastedImage(new Blob([files.get('png rgb + alpha 8-bit')! as BlobPart]));
    expect(image.rgba).toEqual(wanted('png rgb + alpha 8-bit'));
  });

  it('explains what cannot be pasted: other formats, damaged data, and an image that is too large', async () => {
    const large = files.get('png rgb 8-bit')!.slice();
    new DataView(large.buffer).setUint32(16, 100_000);
    for (const [name, message] of [
      ['tiff', /cannot be pasted/],
      ['text', /cannot be pasted/],
      ['cut', /damaged/],
      ['large', /larger than 20000 pixels/],
    ] as const) {
      const data =
        name === 'large' ? large : name === 'cut' ? files.get('gif')!.slice(0, 40) : files.get(name)!;
      await expect(openPastedImage(new Blob([data as BlobPart])), name).rejects.toThrow(message);
    }
    expect(codec.decode).not.toHaveBeenCalled();
  });
});
