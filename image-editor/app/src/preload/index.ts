import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { BatchProgress, BatchSegmentRequest } from '@shared/batch';
import type { ModelStatus } from '@shared/models';
import { PORT_MESSAGE } from '../shared/constants';
import type { Channel, ImageEditorBridge, IpcResult, RequestOf, ResponseOf } from '../shared/ipc-contract';
import { isMenuCommand, type MenuCommandId } from '../shared/menu';
import type { Settings } from '../shared/settings';
import type { UpdateStatus } from '../shared/update';

/** Returns the `{ ok, data | error }` envelope as-is (thrown errors lose their code across contextBridge). */
function call<C extends Channel>(channel: C, request?: RequestOf<C>): Promise<IpcResult<ResponseOf<C>>> {
  return ipcRenderer.invoke(channel, request) as Promise<IpcResult<ResponseOf<C>>>;
}

/** Subscribes to a main → renderer event; returns the unsubscribe function. */
function on(channel: string, listener: (event: IpcRendererEvent, ...args: unknown[]) => void): () => void {
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: ImageEditorBridge = {
  app: {
    getInfo: () => call('app.getInfo'),
    getLaunchFiles: () => call('app.getLaunchFiles'),
    setDocumentEdited: (edited) => call('app.setDocumentEdited', edited),
    closeWindow: () => call('app.closeWindow'),
    takeHandover: () => call('app.takeHandover'),
  },
  window: {
    moveDocument: (req) => call('window.moveDocument', req),
  },
  dialog: {
    openImage: () => call('dialog.openImage'),
    saveAs: (req) => call('dialog.saveAs', req),
  },
  files: {
    registerDropped: (files) =>
      call(
        'files.registerDropped',
        files.map((f) => webUtils.getPathForFile(f)),
      ),
  },
  file: {
    readBytes: (ref, head) => call('file.readBytes', { id: ref.id, head }),
    writeAtomic: (ref, data) => call('file.writeAtomic', { ref: { id: ref.id }, data }),
  },
  write: {
    begin: (to) => call('write.begin', to),
    end: (id) => call('write.end', { id }),
    cancel: (id) => call('write.cancel', { id }),
  },
  codec: {
    decode: (ref) => call('codec.decode', { id: ref.id }),
    encode: () => call('codec.encode'),
    convert: () => call('codec.convert'),
  },
  recent: {
    list: () => call('recent.list'),
    add: (ref, thumbnail) => call('recent.add', { ref: { id: ref.id }, thumbnail }),
    open: (id) => call('recent.open', { id }),
    remove: (id) => call('recent.remove', { id }),
    clear: () => call('recent.clear'),
  },
  recovery: {
    write: (req) => call('recovery.write', req),
    list: () => call('recovery.list'),
    read: (id) => call('recovery.read', { id }),
    discard: (id) => call('recovery.discard', { id }),
  },
  settings: {
    get: () => call('settings.get'),
    update: (patch) => call('settings.update', patch),
  },
  update: {
    getStatus: () => call('update.getStatus'),
    check: () => call('update.check'),
    install: () => call('update.install'),
  },
  crash: {
    report: (report) => call('crash.report', report),
  },
  batch: {
    openWindow: () => call('batch.openWindow'),
    addFiles: () => call('batch.addFiles'),
    addFolder: (recursive) => call('batch.addFolder', { recursive }),
    chooseFolder: () => call('batch.chooseFolder'),
    chooseWatermark: () => call('batch.chooseWatermark'),
    run: (spec) => call('batch.run', spec),
    cancel: (batchId) => call('batch.cancel', { batchId }),
    segmented: (result) => call('batch.segmented', result),
    presets: () => call('batch.presets'),
    savePreset: (preset) => call('batch.savePreset', preset),
    removePreset: (id) => call('batch.removePreset', { id }),
  },
  models: {
    status: () => call('models.status'),
    download: (id) => call('models.download', { id }),
    cancel: (id) => call('models.cancel', { id }),
    remove: (id) => call('models.remove', { id }),
    read: (id) => call('models.read', { id }),
  },
  events: {
    onCloseRequested: (cb) => on('app.closeRequested', () => cb()),
    onMenuCommand: (cb) =>
      on('menu.command', (_e, id) => {
        if (isMenuCommand(id)) cb(id as MenuCommandId);
      }),
    onRecentChanged: (cb) => on('recent.changed', () => cb()),
    onOpenRecent: (cb) =>
      on('menu.openRecent', (_e, id) => {
        if (typeof id === 'string') cb(id);
      }),
    // Main validated these settings before sending; the renderer re-validates in lib/settings.ts.
    onSettingsChanged: (cb) => on('settings.changed', (_e, settings) => cb(settings as Settings)),
    // Built by main from the UpdateStatus schema; the renderer re-validates it in useUpdates.
    onUpdateStatus: (cb) => on('update.status', (_e, status) => cb(status as UpdateStatus)),
    // Built by main from the ModelStatus schema.
    onModelStatus: (cb) => on('models.status', (_e, status) => cb(status as ModelStatus)),
    // Built by main from the BatchProgress schema.
    onBatchProgress: (cb) => on('batch.progress', (_e, progress) => cb(progress as BatchProgress)),
    // Built by main from codec-host's request (FR-BAT-05); the AI worker checks the sizes again.
    onBatchSegment: (cb) => on('batch.segment', (_e, req) => cb(req as BatchSegmentRequest)),
  },
};

contextBridge.exposeInMainWorld('api', api);

// MessagePorts cannot cross contextBridge; hand them to the page with a same-origin postMessage.
for (const channel of ['codec.port', 'write.port'])
  ipcRenderer.on(channel, (event, { requestId }: { requestId: string }) => {
    window.postMessage({ type: PORT_MESSAGE, requestId }, window.location.origin, event.ports);
  });
