import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { writeAtomic } from '../services/atomic-write';
import { FileRefRegistry } from '../services/file-refs';
import { RecentFiles } from '../services/recent-files';
import { RecoveryStore } from '../services/recovery';
import { SettingsStore } from '../services/settings-store';
import { UpdateBlockedError } from '../services/updater';
import { ModelError } from '../services/models';
import { BatchError } from '../services/batch';
import { createHandlers, type HandlerDeps } from './handlers';

const dir = mkdtempSync(join(tmpdir(), 'ie-handlers-'));
const image = join(dir, 'photo.jpg');
const project = join(dir, 'art.iep');
writeFileSync(image, 'x');
writeFileSync(project, 'project-bytes');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function setup(over: Partial<HandlerDeps> = {}, launchPaths: string[] = []) {
  const refs = new FileRefRegistry();
  const codec = {
    decode: vi.fn(() => 'req-1'),
    encode: vi.fn(() => 'req-2'),
    convert: vi.fn(() => 'req-3'),
  };
  const dialog = {
    showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [image] })),
    showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: join(dir, 'out') })),
  };
  const deps: HandlerDeps = {
    refs,
    dialog,
    window: () => null,
    codec,
    writeAtomic,
    appInfo: {
      productName: 'ImageEditor',
      version: '0.1.0',
      platform: 'linux',
      arch: 'x64',
      totalMemoryBytes: 16 * 1024 ** 3,
      autosaveSecondsOverride: null,
      crashReportsAvailable: false,
    },
    recovery: new RecoveryStore({ dir: join(mkdtempSync(join(dir, 'rec-')), 'recovery'), writeAtomic }),
    settings: new SettingsStore({ path: join(dir, `settings-${crypto.randomUUID()}.json`), writeAtomic }),
    recent: new RecentFiles({ dir: mkdtempSync(join(dir, 'recent-')), writeAtomic }),
    addOsRecent: vi.fn(),
    openDocumentWindow: vi.fn(),
    takeHandover: vi.fn(() => null),
    launchPaths,
    defaultDir: dir,
    setDocumentEdited: vi.fn(),
    closeWindow: vi.fn(),
    chromiumLicenses: join(dir, 'LICENSES.chromium.html'),
    showInFolder: vi.fn(),
    updates: {
      getStatus: vi.fn(() => ({ state: 'idle' as const, checkedAt: null })),
      check: vi.fn(async () => undefined),
      install: vi.fn(async () => undefined),
    },
    crash: { rendererError: vi.fn(async () => undefined) },
    models: {
      status: vi.fn(async () => []),
      download: vi.fn(async () => undefined),
      cancel: vi.fn(),
      remove: vi.fn(async () => undefined),
      read: vi.fn(async () => new Uint8Array([1, 2, 3])),
    },
    batch: {
      segmented: vi.fn(),
      addFiles: vi.fn(() => []),
      addFolder: vi.fn(async () => []),
      register: vi.fn((path: string) => ({
        id: '00000000-0000-4000-8000-000000000009',
        name: path,
        folder: '',
      })),
      run: vi.fn(async () => ({ batchId: 'b1' })),
      cancel: vi.fn(),
      presets: vi.fn(async () => []),
      savePreset: vi.fn(async () => undefined),
      removePreset: vi.fn(async () => undefined),
    },
    openBatchWindow: vi.fn(),
    ...over,
  };
  return { refs, codec, dialog, deps, handlers: createHandlers(deps), event: { sender: { id: 1 } } as never };
}

describe('IPC handlers', () => {
  it('app.showChromiumLicenses shows that one file, or says that it is not there', async () => {
    const { handlers, deps, event } = setup();
    await expect(handlers['app.showChromiumLicenses'](undefined, event)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(deps.showInFolder).not.toHaveBeenCalled();
    writeFileSync(deps.chromiumLicenses, '<html>');
    await handlers['app.showChromiumLicenses'](undefined, event);
    expect(deps.showInFolder).toHaveBeenCalledWith(deps.chromiumLicenses);
  });

  it('records recent files by ref and reopens them by id, dropping files that are gone', async () => {
    const { handlers, deps, event } = setup();
    const ref = (await handlers['dialog.openImage'](undefined, event))!;
    await handlers['recent.add']({ ref: { id: ref.id } }, event);
    expect(deps.addOsRecent).toHaveBeenCalledWith(image);
    const [item] = await handlers['recent.list'](undefined, event);
    expect(item).toMatchObject({ displayName: 'photo.jpg', exists: true, thumbnail: null });
    expect((await handlers['recent.open']({ id: item!.id }, event)).displayName).toBe('photo.jpg');
    await expect(handlers['recent.open']({ id: '0123456789abcdef' }, event)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const gone = join(dir, 'gone.png');
    writeFileSync(gone, 'x');
    const goneRef = deps.refs.register(gone);
    await handlers['recent.add']({ ref: { id: goneRef.id } }, event);
    rmSync(gone);
    const goneId = (await handlers['recent.list'](undefined, event))[0]!.id;
    await expect(handlers['recent.open']({ id: goneId }, event)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await handlers['recent.list'](undefined, event)).map((i) => i.displayName)).toEqual([
      'photo.jpg',
    ]);
  });

  it('stores recovery snapshots by UUID only, and reports missing ones', async () => {
    const { handlers, event } = setup();
    const id = crypto.randomUUID();
    await handlers['recovery.write']({ id, name: 'Doc', project: new Uint8Array([7]) }, event);
    expect((await handlers['recovery.list'](undefined, event)).map((i) => i.name)).toEqual(['Doc']);
    expect(await handlers['recovery.read']({ id }, event)).toEqual(new Uint8Array([7]));
    await handlers['recovery.discard']({ id }, event);
    await expect(handlers['recovery.read']({ id }, event)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('moves a document to a new window, keeping only file refs main issued', async () => {
    const { handlers, deps, event } = setup();
    const ref = (await handlers['dialog.openImage'](undefined, event))!;
    const document = {
      id: crypto.randomUUID(),
      name: 'Doc',
      file: ref,
      isProject: true,
      dirty: true,
      readOnlyReason: null,
    };
    await handlers['window.moveDocument'](
      { project: new Uint8Array([1]), document, at: { x: 5, y: 6 } },
      event,
    );
    expect(deps.openDocumentWindow).toHaveBeenLastCalledWith(
      { project: new Uint8Array([1]), document },
      { x: 5, y: 6 },
    );
    const forged = { ...ref, id: crypto.randomUUID() };
    await handlers['window.moveDocument'](
      { project: new Uint8Array([1]), document: { ...document, file: forged }, at: null },
      event,
    );
    expect(deps.openDocumentWindow).toHaveBeenLastCalledWith(
      { project: new Uint8Array([1]), document: { ...document, file: null, isProject: false } },
      null,
    );
  });

  it('reads and updates settings; a failed save is reported, invalid values are rejected', async () => {
    const { handlers, event } = setup();
    expect((await handlers['settings.get'](undefined, event)).general.theme).toBe('dark');
    expect((await handlers['settings.update']({ general: { theme: 'light' } }, event)).general.theme).toBe(
      'light',
    );
    const failing = setup({
      settings: { get: vi.fn(), update: vi.fn(async () => Promise.reject(new Error('EACCES'))) },
    });
    await expect(failing.handlers['settings.update']({}, event)).rejects.toMatchObject({
      code: 'WRITE_FAILED',
    });
  });

  it('hands out command-line files once and skips directories', async () => {
    const { handlers, event } = setup({}, [image, dir]);
    expect((await handlers['app.getLaunchFiles'](undefined, event)).map((r) => r.displayName)).toEqual([
      'photo.jpg',
    ]);
    expect(await handlers['app.getLaunchFiles'](undefined, event)).toEqual([]);
  });

  it('decodes only files the user chose, via their ref', async () => {
    const { handlers, codec, event } = setup();
    const ref = (await handlers['dialog.openImage'](undefined, event))!;
    expect(await handlers['codec.decode']({ id: ref.id }, event)).toEqual({ requestId: 'req-1' });
    expect(codec.decode).toHaveBeenCalledWith(image, (event as { sender: unknown }).sender);
    expect(() => handlers['codec.decode']({ id: crypto.randomUUID() }, event)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('adds the right extension in save dialogs and remembers the folder', async () => {
    const { handlers, dialog, event } = setup();
    const png = (await handlers['dialog.saveAs']({ suggestedName: 'Holiday.png', kind: 'png' }, event))!;
    expect(png.displayName).toBe('out.png');
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: join(dir, 'Holiday.png'),
        filters: [{ name: 'PNG', extensions: ['png'] }],
      }),
    );
    const iep = (await handlers['dialog.saveAs']({ suggestedName: 'a/b', kind: 'project' }, event))!;
    expect(iep.displayName).toBe('out.iep');
    expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultPath: join(dir, 'a_b.iep') }),
    );
    const psd = (await handlers['dialog.saveAs']({ suggestedName: 'Poster', kind: 'psd' }, event))!;
    expect(psd.displayName).toBe('out.psd');
    expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters: [{ name: 'Photoshop document', extensions: ['psd'] }] }),
    );
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await handlers['dialog.saveAs']({ suggestedName: 'x', kind: 'jpeg' }, event)).toBeNull();
  });

  it('batch: dialogs register refs, progress goes to the sender only, errors keep their codes (FR-BAT-01/02)', async () => {
    const { handlers, deps, dialog, event } = setup();
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await handlers['batch.addFolder']({ recursive: true }, event)).toEqual([]);
    expect(deps.batch.addFolder).not.toHaveBeenCalled();
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/pics'] });
    await handlers['batch.addFolder']({ recursive: true }, event);
    expect(deps.batch.addFolder).toHaveBeenCalledWith('/pics', true);
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/out'] });
    expect(await handlers['batch.chooseFolder'](undefined, event)).toMatchObject({ name: '/out' });
    expect(deps.batch.register).toHaveBeenCalledWith('/out', 'folder');

    const send = vi.fn();
    const sender = { id: 1, send, isDestroyed: () => false };
    const run = vi.fn(async (_spec: unknown, onProgress: (p: unknown) => void) => {
      onProgress({ batchId: 'b1', index: 0, status: 'done' });
      return { batchId: 'b1' };
    });
    deps.batch.run = run as never;
    const spec = {
      inputs: ['00000000-0000-4000-8000-000000000001'],
      actions: [],
      output: {
        folder: '00000000-0000-4000-8000-000000000002',
        pattern: '{name}',
        overwrite: 'skip' as const,
      },
      concurrency: 2,
    };
    expect(await handlers['batch.run'](spec, { sender } as never)).toEqual({ batchId: 'b1' });
    expect(send).toHaveBeenCalledWith('batch.progress', { batchId: 'b1', index: 0, status: 'done' });
    deps.batch.run = vi.fn(async () => {
      throw new BatchError('NOT_FOUND', 'Add the files again.');
    }) as never;
    await expect(handlers['batch.run'](spec, event)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('AI models: passes model ids through and turns model errors into their codes (FR-AI-04)', async () => {
    const download = vi.fn(async () => {
      throw new ModelError(
        'DOWNLOAD_FAILED',
        'The downloaded model was damaged (its checksum did not match).',
      );
    });
    const { handlers, deps, event } = setup({
      models: { ...setup().deps.models, download, read: vi.fn(async () => new Uint8Array([7])) },
    });
    await expect(handlers['models.download']({ id: 'u2netp' }, event)).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      message: expect.stringContaining('checksum'),
    });
    expect(download).toHaveBeenCalledWith('u2netp');
    expect(await handlers['models.read']({ id: 'isnet' }, event)).toEqual(new Uint8Array([7]));
    await handlers['models.cancel']({ id: 'u2netp' }, event);
    expect(deps.models.cancel).toHaveBeenCalledWith('u2netp');
    // Anything else stays an internal error (not shown to the user as is).
    download.mockRejectedValueOnce(new Error('disk exploded'));
    await expect(handlers['models.download']({ id: 'u2netp' }, event)).rejects.toThrow('disk exploded');
  });

  it('writes only to refs from a save dialog or an opened project (docs/06 §4)', async () => {
    const { handlers, refs, event } = setup();
    const opened = refs.register(image); // an opened JPEG is not writable
    await expect(
      handlers['file.writeAtomic']({ ref: opened, data: new Uint8Array([1]) }, event),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(readFileSync(image, 'utf8')).toBe('x');

    const target = (await handlers['dialog.saveAs']({ suggestedName: 'x', kind: 'project' }, event))!;
    await handlers['file.writeAtomic']({ ref: target, data: new TextEncoder().encode('saved') }, event);
    expect(readFileSync(join(dir, 'out.iep'), 'utf8')).toBe('saved');

    const openedProject = refs.register(project); // "Save" overwrites the project it came from
    await handlers['file.writeAtomic']({ ref: openedProject, data: new TextEncoder().encode('v2') }, event);
    expect(readFileSync(project, 'utf8')).toBe('v2');
  });

  it('reports write failures without touching the original', async () => {
    const failing = vi.fn(async () => {
      throw Object.assign(new Error('nope'), { code: 'ENOSPC' });
    });
    const { handlers, refs, event } = setup({ writeAtomic: failing });
    const ref = refs.register(project);
    await expect(handlers['file.writeAtomic']({ ref, data: new Uint8Array(1) }, event)).rejects.toMatchObject(
      {
        code: 'WRITE_FAILED',
        message: expect.stringMatching(/disk is full/),
      },
    );
  });

  it('reads the bytes of chosen files only', async () => {
    const { handlers, refs, event } = setup();
    const file = join(dir, 'bytes.iep');
    writeFileSync(file, 'project-bytes');
    const ref = refs.register(file);
    // With `head`, only the first bytes, to recognise the format; a shorter file gives what it has.
    for (const [head, text] of [
      [undefined, 'project-bytes'],
      [7, 'project'],
      [4096, 'project-bytes'],
    ] as const)
      expect(new TextDecoder().decode(await handlers['file.readBytes']({ ...ref, head }, event))).toBe(text);
    await expect(handlers['file.readBytes']({ id: crypto.randomUUID() }, event)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('opens encode and colour conversion sessions for the calling window', async () => {
    const { handlers, codec, event } = setup();
    expect(await handlers['codec.encode'](undefined, event)).toEqual({ requestId: 'req-2' });
    expect(codec.encode).toHaveBeenCalledWith((event as { sender: unknown }).sender);
    expect(await handlers['codec.convert'](undefined, event)).toEqual({ requestId: 'req-3' });
    expect(codec.convert).toHaveBeenCalledWith((event as { sender: unknown }).sender);
  });

  it('forwards the unsaved-changes state and close confirmation to main', async () => {
    const { handlers, deps, event } = setup();
    await handlers['app.setDocumentEdited'](true, event);
    await handlers['app.closeWindow'](undefined, event);
    // The sender identifies which window's guard to update (several windows, FR-DOC-03).
    const sender = (event as { sender: unknown }).sender;
    expect(deps.setDocumentEdited).toHaveBeenCalledWith(true, sender);
    expect(deps.closeWindow).toHaveBeenCalledWith(sender);
  });

  it('installs an update only through the service, mapping refusals to IPC errors (FR-GEN-05)', async () => {
    const install = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new UpdateBlockedError('unsaved-work'))
      .mockRejectedValueOnce(new UpdateBlockedError('not-ready'))
      .mockResolvedValueOnce(undefined);
    const { handlers, event } = setup({
      updates: { getStatus: vi.fn(), check: vi.fn(async () => undefined), install },
    });
    await expect(handlers['update.install'](undefined, event)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Save your work to restart. The update will install when you quit.',
    });
    await expect(handlers['update.install'](undefined, event)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await handlers['update.install'](undefined, event);
    expect(install).toHaveBeenCalledTimes(3);
  });

  it('hands renderer errors to the crash reporter without waiting for it (FR-GEN-07)', async () => {
    const { handlers, deps, event } = setup();
    const report = { kind: 'error' as const, name: 'Error', message: 'boom', stack: null };
    expect(handlers['crash.report'](report, event)).toBeUndefined();
    expect(deps.crash.rendererError).toHaveBeenCalledWith(report);
  });
});
