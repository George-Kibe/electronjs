import type { ImageEditorApi, ImageEditorEvents, IpcResult } from '@shared/ipc-contract';
import { ApiError } from '@shared/ipc-errors';

const bridge = window.api;

async function unwrap<T>(pending: Promise<IpcResult<T>>): Promise<T> {
  const result = await pending;
  if (result.ok) return result.data;
  throw new ApiError(result.error);
}

export const api: ImageEditorApi = {
  app: {
    getInfo: () => unwrap(bridge.app.getInfo()),
    getLaunchFiles: () => unwrap(bridge.app.getLaunchFiles()),
    setDocumentEdited: (edited) => unwrap(bridge.app.setDocumentEdited(edited)),
    closeWindow: () => unwrap(bridge.app.closeWindow()),
    takeHandover: () => unwrap(bridge.app.takeHandover()),
  },
  window: {
    moveDocument: (req) => unwrap(bridge.window.moveDocument(req)),
  },
  dialog: {
    openImage: () => unwrap(bridge.dialog.openImage()),
    saveAs: (req) => unwrap(bridge.dialog.saveAs(req)),
  },
  files: { registerDropped: (files) => unwrap(bridge.files.registerDropped(files)) },
  file: {
    readBytes: (ref, head) => unwrap(bridge.file.readBytes(ref, head)),
    writeAtomic: (ref, data) => unwrap(bridge.file.writeAtomic(ref, data)),
  },
  write: {
    begin: (to) => unwrap(bridge.write.begin(to)),
    end: (id) => unwrap(bridge.write.end(id)),
    cancel: (id) => unwrap(bridge.write.cancel(id)),
  },
  codec: {
    decode: (ref) => unwrap(bridge.codec.decode(ref)),
    encode: () => unwrap(bridge.codec.encode()),
    convert: () => unwrap(bridge.codec.convert()),
  },
  recent: {
    list: () => unwrap(bridge.recent.list()),
    add: (ref, thumbnail) => unwrap(bridge.recent.add(ref, thumbnail)),
    open: (id) => unwrap(bridge.recent.open(id)),
    remove: (id) => unwrap(bridge.recent.remove(id)),
    clear: () => unwrap(bridge.recent.clear()),
  },
  recovery: {
    write: (req) => unwrap(bridge.recovery.write(req)),
    list: () => unwrap(bridge.recovery.list()),
    read: (id) => unwrap(bridge.recovery.read(id)),
    discard: (id) => unwrap(bridge.recovery.discard(id)),
  },
  settings: {
    get: () => unwrap(bridge.settings.get()),
    update: (patch) => unwrap(bridge.settings.update(patch)),
  },
  update: {
    getStatus: () => unwrap(bridge.update.getStatus()),
    check: () => unwrap(bridge.update.check()),
    install: () => unwrap(bridge.update.install()),
  },
  crash: { report: (report) => unwrap(bridge.crash.report(report)) },
  batch: {
    openWindow: () => unwrap(bridge.batch.openWindow()),
    addFiles: () => unwrap(bridge.batch.addFiles()),
    addFolder: (recursive) => unwrap(bridge.batch.addFolder(recursive)),
    chooseFolder: () => unwrap(bridge.batch.chooseFolder()),
    chooseWatermark: () => unwrap(bridge.batch.chooseWatermark()),
    run: (spec) => unwrap(bridge.batch.run(spec)),
    cancel: (batchId) => unwrap(bridge.batch.cancel(batchId)),
    segmented: (result) => unwrap(bridge.batch.segmented(result)),
    presets: () => unwrap(bridge.batch.presets()),
    savePreset: (preset) => unwrap(bridge.batch.savePreset(preset)),
    removePreset: (id) => unwrap(bridge.batch.removePreset(id)),
  },
  models: {
    status: () => unwrap(bridge.models.status()),
    download: (id) => unwrap(bridge.models.download(id)),
    cancel: (id) => unwrap(bridge.models.cancel(id)),
    remove: (id) => unwrap(bridge.models.remove(id)),
    read: (id) => unwrap(bridge.models.read(id)),
  },
};

export const events: ImageEditorEvents = bridge.events;

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.error.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}
