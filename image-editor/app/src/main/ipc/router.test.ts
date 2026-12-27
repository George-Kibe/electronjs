import type { IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { FilePieces, type IpcResult } from '@shared/ipc-contract';
import { HandlerError, registerIpc, servePort, type Handlers } from './router';

function setup(overrides: Partial<Handlers> = {}, trusted = true) {
  const listeners = new Map<string, (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown>();
  const handlers = {
    'app.getInfo': vi.fn(() => ({ productName: 'X', version: '1', platform: 'linux', arch: 'x64' })),
    'app.getLaunchFiles': vi.fn(() => []),
    'dialog.openImage': vi.fn(() => null),
    'files.registerDropped': vi.fn(() => []),
    'codec.decode': vi.fn(() => ({ requestId: crypto.randomUUID() })),
    'file.readBytes': vi.fn(() => new Uint8Array(3)),
    'write.begin': vi.fn(() => ({ id: crypto.randomUUID() })),
    ...overrides,
  } as unknown as Handlers;
  const onError = vi.fn();
  registerIpc({ handle: (c, l) => listeners.set(c, l) }, handlers, () => trusted, onError);
  const call = (channel: string, arg?: unknown) =>
    listeners.get(channel)!({} as IpcMainInvokeEvent, arg) as Promise<IpcResult<unknown>>;
  return { call, handlers, onError, listeners };
}

describe('registerIpc', () => {
  it('registers every channel', () => {
    expect([...setup().listeners.keys()].sort()).toEqual([
      'app.closeWindow',
      'app.getInfo',
      'app.getLaunchFiles',
      'app.setDocumentEdited',
      'app.takeHandover',
      'batch.addFiles',
      'batch.addFolder',
      'batch.cancel',
      'batch.chooseFolder',
      'batch.chooseWatermark',
      'batch.openWindow',
      'batch.presets',
      'batch.removePreset',
      'batch.run',
      'batch.savePreset',
      'batch.segmented',
      'codec.convert',
      'codec.decode',
      'codec.encode',
      'crash.report',
      'dialog.openImage',
      'dialog.saveAs',
      'file.readBytes',
      'file.writeAtomic',
      'files.registerDropped',
      'models.cancel',
      'models.download',
      'models.read',
      'models.remove',
      'models.status',
      'recent.add',
      'recent.clear',
      'recent.list',
      'recent.open',
      'recent.remove',
      'recovery.discard',
      'recovery.list',
      'recovery.read',
      'recovery.write',
      'settings.get',
      'settings.update',
      'update.check',
      'update.getStatus',
      'update.install',
      'window.moveDocument',
      'write.begin',
      'write.cancel',
      'write.end',
    ]);
  });

  it('rejects untrusted senders', async () => {
    const { call, handlers } = setup({}, false);
    expect(await call('app.getInfo')).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(handlers['app.getInfo']).not.toHaveBeenCalled();
  });

  it('validates requests and responses', async () => {
    const { call, handlers } = setup({ 'dialog.openImage': (() => ({ bogus: 1 })) as never });
    expect(await call('codec.decode', { id: 'not-a-uuid' })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(handlers['codec.decode']).not.toHaveBeenCalled();
    const id = crypto.randomUUID();
    for (const head of [0, 1.5, 4097, '512'])
      expect(await call('file.readBytes', { id, head })).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    expect(handlers['file.readBytes']).not.toHaveBeenCalled();
    expect(await call('file.readBytes', { id, head: 512 })).toMatchObject({ ok: true });
    expect(await call('dialog.openImage')).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    for (const to of [{}, { ref: { id: '/etc/passwd' } }, { recovery: '../../evil' }, { path: '/tmp/x' }])
      expect(await call('write.begin', to)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED' },
      });
    expect(handlers['write.begin']).not.toHaveBeenCalled();
  });

  it('passes handler errors through and hides unexpected ones', async () => {
    const notFound = setup({
      'codec.decode': () => {
        throw new HandlerError('NOT_FOUND', 'gone');
      },
    });
    expect(await notFound.call('codec.decode', { id: crypto.randomUUID() })).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'gone' },
    });
    const boom = setup({
      'app.getInfo': () => {
        throw new Error('/home/user/secret stack');
      },
    });
    expect(await boom.call('app.getInfo')).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong.' },
    });
    expect(boom.onError).toHaveBeenCalled();
  });
});

describe('servePort', () => {
  /** A port as main sees it. `send` is the window's side of it, and gets the answer. */
  function port() {
    let listener: (event: { data: unknown }) => void = () => undefined;
    const answers: Array<(answer: unknown) => void> = [];
    return {
      on: vi.fn((_: string, l: typeof listener) => (listener = l)),
      start: vi.fn(),
      postMessage: vi.fn((answer: unknown) => answers.shift()?.(answer)),
      send: (data: unknown) =>
        new Promise((resolve) => {
          answers.push(resolve);
          listener({ data });
        }),
    };
  }

  it('answers every message like a request, and hands on only valid ones', async () => {
    const [p, handler, onError] = [port(), vi.fn(async () => undefined), vi.fn()];
    servePort('write.port', p as never, FilePieces, handler, onError);
    expect(p.start).toHaveBeenCalledOnce();
    const large = new Uint8Array(33 * 1024 ** 2);
    const bad = [
      null,
      'text',
      new Uint8Array(4),
      {},
      ...['text', [[1, 2]], new Uint8Array(4), [large, large]].map((pieces) => ({ pieces })),
    ];
    for (const data of bad)
      expect(await p.send(data)).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    expect(handler).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(bad.length);
    expect(await p.send({ pieces: [large, new Uint8Array(4)] })).toEqual({ ok: true, data: undefined });

    handler.mockRejectedValueOnce(new HandlerError('TOO_LARGE', 'too much'));
    expect(await p.send({ pieces: [] })).toEqual({
      ok: false,
      error: { code: 'TOO_LARGE', message: 'too much' },
    });
    handler.mockRejectedValueOnce(new Error('/home/someone/secret'));
    expect(await p.send({ pieces: [] })).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'Something went wrong.' },
    });
  });
});
