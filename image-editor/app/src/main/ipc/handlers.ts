import type { BrowserWindow, Dialog, OpenDialogOptions, WebContents } from 'electron';
import { BATCH_INPUT_EXTENSIONS } from '@shared/batch';
import { BatchError, type BatchService } from '../services/batch';
import { ModelError, type ModelStore } from '../services/models';
import type { MovedDocument } from '@shared/ipc-contract';
import { open, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { FORMAT_INFO } from '@shared/export-options';
import { MAX_FILE_BYTES } from '@shared/ipc-contract';
import type { CrashReporter } from '../services/crash-reports';
import type { FileRefRegistry } from '../services/file-refs';
import type { RecentFiles } from '../services/recent-files';
import type { RecoveryStore } from '../services/recovery';
import type { SettingsStore } from '../services/settings-store';
import { UpdateBlockedError, type UpdateService } from '../services/updater';
import { HandlerError, type Handlers } from './router';

export type HandlerDeps = {
  refs: FileRefRegistry;
  dialog: Pick<Dialog, 'showOpenDialog' | 'showSaveDialog'>;
  /** The window a request came from (dialogs are attached to it). */
  window: (sender: WebContents) => BrowserWindow | null;
  codec: {
    decode(path: string, target: WebContents): string;
    encode(target: WebContents): string;
    convert(target: WebContents): string;
  };
  writeAtomic(path: string, data: Uint8Array): Promise<void>;
  appInfo: {
    productName: string;
    version: string;
    platform: string;
    arch: string;
    totalMemoryBytes: number;
    autosaveSecondsOverride: number | null;
    crashReportsAvailable: boolean;
  };
  recovery: Pick<RecoveryStore, 'write' | 'list' | 'read' | 'discard'>;
  settings: Pick<SettingsStore, 'get' | 'update'>;
  recent: Pick<RecentFiles, 'list' | 'add' | 'resolve' | 'remove' | 'clear'>;
  /** OS recent documents (macOS Dock menu, Windows jump list). */
  addOsRecent(path: string): void;
  launchPaths: string[];
  /** Folder shown by the first save dialog (Pictures); later dialogs reuse the last folder. */
  defaultDir: string;
  /** The renderer reported unsaved changes (drives the close guard and the macOS dot). */
  setDocumentEdited(edited: boolean, sender: WebContents): void;
  /** Close the window now: the renderer has already handled unsaved changes. */
  closeWindow(sender: WebContents): void;
  /** The file with the licenses of Chromium and what is in it. */
  chromiumLicenses: string;
  showInFolder(path: string): void;
  /** Opens a window that will show `handover` (FR-DOC-03). */
  openDocumentWindow(
    handover: { project: Uint8Array; document: MovedDocument },
    at: { x: number; y: number } | null,
  ): void;
  /** The handover waiting for this window, if any (handed out once). */
  takeHandover(sender: WebContents): { project: Uint8Array; document: MovedDocument } | null;
  updates: Pick<UpdateService, 'getStatus' | 'check' | 'install'>;
  crash: Pick<CrashReporter, 'rendererError'>;
  models: Pick<ModelStore, 'status' | 'download' | 'cancel' | 'remove' | 'read'>;
  batch: Pick<
    BatchService,
    | 'addFiles'
    | 'addFolder'
    | 'register'
    | 'run'
    | 'cancel'
    | 'presets'
    | 'savePreset'
    | 'removePreset'
    | 'segmented'
  >;
  /** Opens the Batch window (or brings it to the front). */
  openBatchWindow(): void;
};

const OPEN_FILTERS = [
  {
    name: 'Images and projects',
    extensions: ['iep', 'psd', 'psb', 'png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'tif', 'tiff'],
  },
  { name: 'All files', extensions: ['*'] },
];

const PROJECT = { label: 'ImageEditor project', extensions: ['iep'] };
/** PSD export (FR-DOC-08): written by the renderer's file worker, saved by main like any other file. */
const PSD = { label: 'Photoshop document', extensions: ['psd'] };

function withExtension(path: string, extensions: string[]): string {
  const ext = extname(path).slice(1).toLowerCase();
  return extensions.includes(ext) ? path : `${path}.${extensions[0]}`;
}

export function createHandlers(deps: HandlerDeps): Handlers {
  let pendingLaunchPaths = [...deps.launchPaths];
  let lastDir = deps.defaultDir;

  const registerAll = (paths: string[]) =>
    paths.flatMap((p) => {
      try {
        return [deps.refs.register(p)];
      } catch {
        return [];
      }
    });

  const resolveOrThrow = (ref: { id: string }) => {
    const path = deps.refs.resolve(ref);
    if (!path) throw new HandlerError('NOT_FOUND', 'That file is no longer available. Open it again.');
    return path;
  };

  /** Paths from an open dialog on the sender's window (none if cancelled). */
  const pick = async (sender: WebContents, options: OpenDialogOptions): Promise<string[]> => {
    const win = deps.window(sender);
    const result = win
      ? await deps.dialog.showOpenDialog(win, options)
      : await deps.dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  };
  return {
    'app.getInfo': () => deps.appInfo,

    'app.getLaunchFiles': () => {
      const paths = pendingLaunchPaths;
      pendingLaunchPaths = [];
      return registerAll(paths);
    },

    'app.setDocumentEdited': (edited, event) => deps.setDocumentEdited(edited, event.sender),

    'app.closeWindow': (_req, event) => deps.closeWindow(event.sender),

    'app.showChromiumLicenses': async () => {
      const found = await stat(deps.chromiumLicenses).catch(() => null);
      if (!found) throw new HandlerError('NOT_FOUND', `The file is not there: ${deps.chromiumLicenses}`);
      deps.showInFolder(deps.chromiumLicenses);
    },

    'app.takeHandover': (_req, event) => deps.takeHandover(event.sender),

    'window.moveDocument': ({ project, document, at }) => {
      // Only refs main handed out keep their file (and write access); anything else arrives unsaved.
      const known = document.file && deps.refs.resolve(document.file) ? document.file : null;
      deps.openDocumentWindow(
        {
          project,
          document: { ...document, file: known, isProject: known ? document.isProject : false },
        },
        at,
      );
    },

    'dialog.openImage': async (_req, event) => {
      const win = deps.window(event.sender);
      const options = { title: 'Open', properties: ['openFile' as const], filters: OPEN_FILTERS };
      const result = win
        ? await deps.dialog.showOpenDialog(win, options)
        : await deps.dialog.showOpenDialog(options);
      const path = result.canceled ? undefined : result.filePaths[0];
      return path ? deps.refs.register(path) : null;
    },

    'dialog.saveAs': async ({ suggestedName, kind }, event) => {
      const info = kind === 'project' ? PROJECT : kind === 'psd' ? PSD : FORMAT_INFO[kind];
      const win = deps.window(event.sender);
      const options = {
        title: kind === 'project' ? 'Save' : 'Export',
        defaultPath: join(lastDir, withExtension(suggestedName.replace(/[\\/]/g, '_'), info.extensions)),
        filters: [{ name: info.label, extensions: info.extensions }],
        properties: ['createDirectory' as const, 'showOverwriteConfirmation' as const],
      };
      const result = win
        ? await deps.dialog.showSaveDialog(win, options)
        : await deps.dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return null;
      const ref = deps.refs.registerSaveTarget(withExtension(result.filePath, info.extensions));
      lastDir = ref.displayDir;
      return ref;
    },

    'files.registerDropped': (paths) => registerAll(paths),

    'file.readBytes': async ({ head, ...ref }) => {
      const path = resolveOrThrow(ref);
      if (head) {
        const file = await open(path, 'r');
        try {
          const { buffer, bytesRead } = await file.read(new Uint8Array(head), 0, head, 0);
          return buffer.slice(0, bytesRead);
        } finally {
          await file.close();
        }
      }
      if ((await stat(path)).size > MAX_FILE_BYTES)
        throw new HandlerError('TOO_LARGE', 'This file is too large to open.');
      return new Uint8Array(await readFile(path));
    },

    'file.writeAtomic': async ({ ref, data }) => {
      const path = deps.refs.resolveWritable(ref);
      if (!path) throw new HandlerError('FORBIDDEN', 'Choose where to save the file first.');
      try {
        await deps.writeAtomic(path, data);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const reason =
          code === 'ENOSPC'
            ? 'the disk is full'
            : code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
              ? 'you do not have permission to write there'
              : 'the file could not be written';
        throw new HandlerError('WRITE_FAILED', `Could not save — ${reason}. Your document is unchanged.`);
      }
    },

    'codec.decode': (ref, event) => ({ requestId: deps.codec.decode(resolveOrThrow(ref), event.sender) }),

    'codec.encode': (_req, event) => ({ requestId: deps.codec.encode(event.sender) }),

    'codec.convert': (_req, event) => ({ requestId: deps.codec.convert(event.sender) }),

    'recent.list': () => deps.recent.list(),

    'recent.add': async ({ ref, thumbnail }) => {
      const path = resolveOrThrow(ref);
      await deps.recent.add(path, thumbnail);
      deps.addOsRecent(path);
    },

    'recent.open': async ({ id }) => {
      const path = deps.recent.resolve(id);
      if (!path) throw new HandlerError('NOT_FOUND', 'That file is no longer in the recent list.');
      try {
        return deps.refs.register(path);
      } catch {
        await deps.recent.remove(id);
        throw new HandlerError('NOT_FOUND', 'That file was moved or deleted. It was removed from the list.');
      }
    },

    'recent.remove': ({ id }) => deps.recent.remove(id),

    'recent.clear': () => deps.recent.clear(),

    'recovery.write': async ({ id, name, project, thumbnail }) => {
      try {
        await deps.recovery.write(id, name, project, thumbnail);
      } catch {
        throw new HandlerError('WRITE_FAILED', 'Could not write a recovery snapshot.');
      }
    },

    'recovery.list': () => deps.recovery.list(),

    'recovery.read': async ({ id }) => {
      try {
        return await deps.recovery.read(id);
      } catch {
        throw new HandlerError('NOT_FOUND', 'That recovered document is no longer available.');
      }
    },

    'recovery.discard': ({ id }) => deps.recovery.discard(id),

    'settings.get': () => deps.settings.get(),

    'settings.update': async (patch) => {
      try {
        return await deps.settings.update(patch);
      } catch (err) {
        if (err instanceof Error && err.name === 'ZodError') throw err; // → VALIDATION_FAILED
        throw new HandlerError('WRITE_FAILED', 'Could not save your preferences. They apply until you quit.');
      }
    },

    'update.getStatus': () => deps.updates.getStatus(),

    'update.check': () => deps.updates.check(),

    'update.install': async () => {
      try {
        await deps.updates.install();
      } catch (err) {
        if (err instanceof UpdateBlockedError)
          throw new HandlerError(err.reason === 'unsaved-work' ? 'FORBIDDEN' : 'NOT_FOUND', err.message);
        throw err;
      }
    },

    // Fire and forget: the window must not wait on the network, and a failed send is only logged.
    'crash.report': (report) => void deps.crash.rendererError(report),

    'batch.openWindow': () => deps.openBatchWindow(),
    'batch.addFiles': async (_req, event) => {
      const paths = await pick(event.sender, {
        title: 'Add Images',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images', extensions: BATCH_INPUT_EXTENSIONS }],
      });
      return deps.batch.addFiles(paths);
    },
    'batch.addFolder': async ({ recursive }, event) => {
      const [dir] = await pick(event.sender, { title: 'Add Folder', properties: ['openDirectory'] });
      return dir ? deps.batch.addFolder(dir, recursive) : [];
    },
    'batch.chooseFolder': async (_req, event) => {
      const [dir] = await pick(event.sender, {
        title: 'Output Folder',
        properties: ['openDirectory', 'createDirectory'],
      });
      return dir ? deps.batch.register(dir, 'folder') : null;
    },
    'batch.chooseWatermark': async (_req, event) => {
      const [file] = await pick(event.sender, {
        title: 'Watermark Image',
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: BATCH_INPUT_EXTENSIONS }],
      });
      return file ? deps.batch.register(file, 'file') : null;
    },
    'batch.run': (spec, event) =>
      batchCall(() =>
        deps.batch.run(
          spec,
          (p) => {
            if (!event.sender.isDestroyed()) event.sender.send('batch.progress', p);
          },
          // Remove Background (FR-BAT-05) runs in the AI worker of the window that started the run.
          {
            id: event.sender.id,
            send: (req) => {
              if (!event.sender.isDestroyed()) event.sender.send('batch.segment', req);
            },
          },
        ),
      ),
    'batch.segmented': (result, event) =>
      batchCall(async () => deps.batch.segmented(result, event.sender.id)),
    'batch.cancel': ({ batchId }) => deps.batch.cancel(batchId),
    'batch.presets': () => deps.batch.presets(),
    'batch.savePreset': (preset) => batchCall(() => deps.batch.savePreset(preset)),
    'batch.removePreset': ({ id }) => batchCall(() => deps.batch.removePreset(id)),

    'models.status': () => deps.models.status(),
    'models.download': ({ id }) => modelCall(() => deps.models.download(id)),
    'models.cancel': ({ id }) => deps.models.cancel(id),
    'models.remove': ({ id }) => modelCall(() => deps.models.remove(id)),
    'models.read': ({ id }) => modelCall(() => deps.models.read(id)),
  };
}

/** Batch errors as the renderer's error codes; their messages are written for the user. */
async function batchCall<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (err) {
    if (err instanceof BatchError) throw new HandlerError(err.code, err.message);
    throw err;
  }
}

/** Model errors as the renderer's error codes; their messages are written for the user. */
async function modelCall<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (err) {
    if (err instanceof ModelError) throw new HandlerError(err.code, err.message);
    throw err;
  }
}
