import { z } from 'zod';
import {
  BatchPreset,
  BatchRef,
  BatchSegmentResult,
  BatchSpec,
  type BatchProgress,
  type BatchSegmentRequest,
} from './batch';
import { MAX_PIECES } from './constants';
import { ModelId, ModelStatus } from './models';
import { ExportFormat } from './export-options';
import type { MenuCommandId } from './menu';
import { AppInfo, FileRef, type IpcError } from './schemas';
import { Settings, SettingsPatch } from './settings';
import { CrashReportInput, UpdateStatus } from './update';

/** Largest project or export the app reads or writes in one piece (bytes). */
export const MAX_FILE_BYTES = 2 * 1024 ** 3;

const Bytes = z.custom<Uint8Array>(
  (b) => b instanceof Uint8Array && b.byteLength <= MAX_FILE_BYTES,
  'Expected file bytes',
);

/** At most this much of a file in one message. */
const MAX_PIECES_BYTES = 64 * 1024 ** 2;
/** What a window sends over the port of a write (`write.begin`): the next pieces of the file. The answer is an `IpcResult`. */
export const FilePieces = z.object({
  pieces: z
    .array(Bytes)
    .max(MAX_PIECES)
    .refine((pieces) => pieces.reduce((n, b) => n + b.byteLength, 0) <= MAX_PIECES_BYTES, 'Too much at once'),
});
export type FilePieces = z.infer<typeof FilePieces>;

const RefId = FileRef.pick({ id: true });

/** Recent-file entry ids are opaque hashes (main keeps the paths). */
const RecentId = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) });
/** A 256 px PNG thumbnail from the file worker; main only checks size and signature. */
const Thumbnail = z.custom<Uint8Array>((b) => b instanceof Uint8Array && b.byteLength <= 512 * 1024);
export const RecentItem = z.object({
  id: z.string(),
  displayName: z.string(),
  displayDir: z.string(),
  openedAt: z.number(),
  exists: z.boolean(),
  thumbnail: Thumbnail.nullable(),
});
export type RecentItem = z.infer<typeof RecentItem>;

const RecoveryId = z.object({ id: z.uuid() });
const WriteId = z.object({ id: z.uuid() });

/** A document moving to another window (FR-DOC-03): its identity, file and save state. */
export const MovedDocument = z.object({
  id: z.uuid(),
  name: z.string().max(255),
  file: FileRef.nullable(),
  isProject: z.boolean(),
  dirty: z.boolean(),
  readOnlyReason: z.string().max(500).nullable(),
});
export type MovedDocument = z.infer<typeof MovedDocument>;
const Handover = z.object({ project: Bytes, document: MovedDocument });
export const RecoveryItem = z.object({
  id: z.uuid(),
  name: z.string(),
  savedAt: z.number(),
  thumbnail: Thumbnail.nullable(),
});
export type RecoveryItem = z.infer<typeof RecoveryItem>;

/** Renderer ↔ main request/response channels (docs/04 §1). Validated on the main side. */
export const ipcContract = {
  'app.getInfo': { request: z.void(), response: AppInfo },
  'app.getLaunchFiles': { request: z.void(), response: z.array(FileRef) },
  /** Unsaved-changes state: macOS close-button dot and the close/quit guard (FR-DOC-11). */
  'app.setDocumentEdited': { request: z.boolean(), response: z.void() },
  /** Closes the window after the renderer has dealt with unsaved changes. */
  'app.closeWindow': { request: z.void(), response: z.void() },
  /** Images and `.iep` projects. */
  'dialog.openImage': { request: z.void(), response: FileRef.nullable() },
  /** Returns a writable ref for a new file; the extension is added if the user left it out. */
  'dialog.saveAs': {
    request: z.object({
      suggestedName: z.string().min(1).max(255),
      kind: z.union([z.literal('project'), z.literal('psd'), ExportFormat]),
    }),
    response: FileRef.nullable(),
  },
  'files.registerDropped': {
    request: z.array(z.string().min(1).max(32_768)).max(100),
    response: z.array(FileRef),
  },
  /** Raw bytes of a user-chosen file, parsed in a worker (projects, images). Main never parses them. */
  'file.readBytes': {
    /** `head`: only this many bytes from the start, enough to recognise the format. */
    request: RefId.extend({ head: z.int().min(1).max(4096).optional() }),
    response: Bytes,
  },
  /** Temp file + fsync + rename (NFR-REL-01). Only refs from a save dialog or an opened project. */
  'file.writeAtomic': { request: z.object({ ref: RefId, data: Bytes }), response: z.void() },
  /**
   * The same in pieces, for projects: `begin` with a writable ref or the id of a recovery snapshot. The pieces go over the
   * MessagePort delivered via the 'write.port' event (`FilePieces`, in order, each answered). Then `end` puts the file in
   * its place, or `cancel` leaves everything as it was. Only the window that began a write can go on with it; if the
   * window goes, so does the write.
   */
  'write.begin': {
    request: z.union([z.object({ ref: RefId }), z.object({ recovery: z.uuid() })]),
    response: WriteId,
  },
  'write.end': { request: WriteId, response: z.void() },
  'write.cancel': { request: WriteId, response: z.void() },
  /**
   * Starts decoding a TIFF or CMYK JPEG (ADR-0013: the renderer decodes the other formats); the pixel stream
   * arrives on a MessagePort delivered via the 'codec.port' event.
   */
  'codec.decode': { request: RefId, response: z.object({ requestId: z.uuid() }) },
  /** Opens an encode session; pixels go to the codec host over the MessagePort from 'codec.port'. */
  'codec.encode': { request: z.void(), response: z.object({ requestId: z.uuid() }) },
  /** Opens a colour conversion session: pixels and their ICC profile go over the port, sRGB comes back. */
  'codec.convert': { request: z.void(), response: z.object({ requestId: z.uuid() }) },
  /** Recent files, newest first (FR-DOC-02, FR-GEN-08). */
  'recent.list': { request: z.void(), response: z.array(RecentItem) },
  /** Records an opened or saved file (by ref), with an optional thumbnail. */
  'recent.add': { request: z.object({ ref: RefId, thumbnail: Thumbnail.optional() }), response: z.void() },
  /** A ref for a recent entry; NOT_FOUND (and the entry is removed) if the file is gone. */
  'recent.open': { request: RecentId, response: FileRef },
  'recent.remove': { request: RecentId, response: z.void() },
  'recent.clear': { request: z.void(), response: z.void() },
  /**
   * Autosave recovery (FR-DOC-10): the snapshot of a document with unsaved changes is written (`write.begin` with its
   * id) and may be offered from now on.
   */
  'recovery.write': {
    request: z.object({
      id: z.uuid(),
      name: z.string().max(255),
      thumbnail: Thumbnail.optional(),
    }),
    response: z.void(),
  },
  /** Documents left from a session that did not close cleanly, newest first. */
  'recovery.list': { request: z.void(), response: z.array(RecoveryItem) },
  'recovery.read': { request: RecoveryId, response: Bytes },
  'recovery.discard': { request: RecoveryId, response: z.void() },
  /** Opens a new window for a document dragged out of a tab (FR-DOC-03), near the screen point. */
  'window.moveDocument': {
    request: z.object({
      project: Bytes,
      document: MovedDocument,
      at: z.object({ x: z.number(), y: z.number() }).nullable(),
    }),
    response: z.void(),
  },
  /** In a window opened by window.moveDocument: the document it should show (once). */
  'app.takeHandover': { request: z.void(), response: Handover.nullable() },
  /** User settings (FR-GEN-04, docs/05 §3). */
  'settings.get': { request: z.void(), response: Settings },
  /** Validated patch; the saved settings come back and every window gets 'settings.changed'. */
  'settings.update': { request: SettingsPatch, response: Settings },
  /** Auto-update (FR-GEN-05): the current status; changes arrive as 'update.status'. */
  'update.getStatus': { request: z.void(), response: UpdateStatus },
  /** Checks now (Help › Check for Updates); a found update downloads in the background. */
  'update.check': { request: z.void(), response: z.void() },
  /** Quits and installs a downloaded update. FORBIDDEN while any window has unsaved changes. */
  'update.install': { request: z.void(), response: z.void() },
  /** AI models (FR-AI-04, ADR-0006): main downloads only the registry's pinned files; changes arrive as 'models.status'. */
  'models.status': { request: z.void(), response: z.array(ModelStatus) },
  /** Resolves when the model is installed; DOWNLOAD_FAILED or CANCELLED otherwise. */
  'models.download': { request: z.object({ id: ModelId }), response: z.void() },
  'models.cancel': { request: z.object({ id: ModelId }), response: z.void() },
  'models.remove': { request: z.object({ id: ModelId }), response: z.void() },
  /** The installed model file, for the renderer's AI worker. */
  'models.read': { request: z.object({ id: ModelId }), response: Bytes },
  /**
   * Batch processing (FR-BAT-01..03, docs/02 §7.3): main's dialogs register inputs, the output folder and
   * watermark images and return ids; `batch.run` plans names and runs the chain in codec-host, with
   * progress as 'batch.progress' events to the window that started it.
   */
  'batch.openWindow': { request: z.void(), response: z.void() },
  'batch.addFiles': { request: z.void(), response: z.array(BatchRef) },
  'batch.addFolder': { request: z.object({ recursive: z.boolean() }), response: z.array(BatchRef) },
  'batch.chooseFolder': { request: z.void(), response: BatchRef.nullable() },
  'batch.chooseWatermark': { request: z.void(), response: BatchRef.nullable() },
  'batch.run': { request: BatchSpec, response: z.object({ batchId: z.string() }) },
  'batch.cancel': { request: z.object({ batchId: z.string().uuid() }), response: z.void() },
  /** The Batch window's answer to a 'batch.segment' event (FR-BAT-05); only that window may send it. */
  'batch.segmented': { request: BatchSegmentResult, response: z.void() },
  'batch.presets': { request: z.void(), response: z.array(BatchPreset) },
  'batch.savePreset': { request: BatchPreset, response: z.void() },
  'batch.removePreset': { request: z.object({ id: z.string().uuid() }), response: z.void() },
  /** An uncaught renderer error for an opt-in crash report (FR-GEN-07); dropped when reports are off. */
  'crash.report': { request: CrashReportInput, response: z.void() },
} as const;

export type IpcContract = typeof ipcContract;
export type Channel = keyof IpcContract;
export type RequestOf<C extends Channel> = z.input<IpcContract[C]['request']>;
export type ResponseOf<C extends Channel> = z.output<IpcContract[C]['response']>;
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };

/** main → renderer notifications (ipcRenderer.on), exposed by the preload as subscriptions. */
export interface ImageEditorEvents {
  /** The user tried to close the window with unsaved changes. Call app.closeWindow() to proceed. */
  onCloseRequested(cb: () => void): () => void;
  onMenuCommand(cb: (id: MenuCommandId) => void): () => void;
  /** The recent-files list changed. */
  onRecentChanged(cb: () => void): () => void;
  /** File › Open Recent › an entry was chosen in the native menu. */
  onOpenRecent(cb: (id: string) => void): () => void;
  /** Settings changed (from this or another window). */
  onSettingsChanged(cb: (settings: Settings) => void): () => void;
  /** The auto-updater's status changed (FR-GEN-05). */
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void;
  /** An AI model's download progressed or ended, or it was removed (FR-AI-04). */
  onModelStatus(cb: (status: ModelStatus) => void): () => void;
  /** A batch run started from this window progressed or finished (FR-BAT-02). */
  onBatchProgress(cb: (progress: BatchProgress) => void): () => void;
  /** Remove Background in a batch (FR-BAT-05): run the model on this image, answer with batch.segmented. */
  onBatchSegment(cb: (request: BatchSegmentRequest) => void): () => void;
}

/** Unwrapped API used by renderer code (renderer/src/lib/api.ts). */
export interface ImageEditorApi {
  app: {
    getInfo(): Promise<ResponseOf<'app.getInfo'>>;
    getLaunchFiles(): Promise<ResponseOf<'app.getLaunchFiles'>>;
    setDocumentEdited(edited: boolean): Promise<void>;
    closeWindow(): Promise<void>;
    takeHandover(): Promise<ResponseOf<'app.takeHandover'>>;
  };
  window: {
    moveDocument(req: RequestOf<'window.moveDocument'>): Promise<void>;
  };
  dialog: {
    openImage(): Promise<ResponseOf<'dialog.openImage'>>;
    saveAs(req: RequestOf<'dialog.saveAs'>): Promise<ResponseOf<'dialog.saveAs'>>;
  };
  files: { registerDropped(files: File[]): Promise<ResponseOf<'files.registerDropped'>> };
  file: {
    readBytes(ref: Pick<FileRef, 'id'>, head?: number): Promise<Uint8Array>;
    writeAtomic(ref: Pick<FileRef, 'id'>, data: Uint8Array): Promise<void>;
  };
  write: {
    begin(to: RequestOf<'write.begin'>): Promise<ResponseOf<'write.begin'>>;
    end(id: string): Promise<void>;
    cancel(id: string): Promise<void>;
  };
  codec: {
    decode(ref: Pick<FileRef, 'id'>): Promise<ResponseOf<'codec.decode'>>;
    encode(): Promise<ResponseOf<'codec.encode'>>;
    convert(): Promise<ResponseOf<'codec.convert'>>;
  };
  recent: {
    list(): Promise<RecentItem[]>;
    add(ref: Pick<FileRef, 'id'>, thumbnail?: Uint8Array): Promise<void>;
    open(id: string): Promise<FileRef>;
    remove(id: string): Promise<void>;
    clear(): Promise<void>;
  };
  recovery: {
    write(req: RequestOf<'recovery.write'>): Promise<void>;
    list(): Promise<RecoveryItem[]>;
    read(id: string): Promise<Uint8Array>;
    discard(id: string): Promise<void>;
  };
  settings: {
    get(): Promise<Settings>;
    update(patch: RequestOf<'settings.update'>): Promise<Settings>;
  };
  update: {
    getStatus(): Promise<UpdateStatus>;
    check(): Promise<void>;
    install(): Promise<void>;
  };
  crash: { report(report: CrashReportInput): Promise<void> };
  batch: {
    openWindow(): Promise<void>;
    addFiles(): Promise<BatchRef[]>;
    addFolder(recursive: boolean): Promise<BatchRef[]>;
    chooseFolder(): Promise<BatchRef | null>;
    chooseWatermark(): Promise<BatchRef | null>;
    run(spec: BatchSpec): Promise<{ batchId: string }>;
    cancel(batchId: string): Promise<void>;
    segmented(result: BatchSegmentResult): Promise<void>;
    presets(): Promise<BatchPreset[]>;
    savePreset(preset: BatchPreset): Promise<void>;
    removePreset(id: string): Promise<void>;
  };
  models: {
    status(): Promise<ModelStatus[]>;
    download(id: ModelId): Promise<void>;
    cancel(id: ModelId): Promise<void>;
    remove(id: ModelId): Promise<void>;
    read(id: ModelId): Promise<Uint8Array>;
  };
}

/**
 * `window.api` as exposed by the preload: methods resolve with the `{ ok, data | error }` envelope,
 * because contextBridge only copies `message` from thrown errors (lesson from WinrarClone M0).
 */
export type ImageEditorBridge = {
  [G in keyof ImageEditorApi]: {
    [M in keyof ImageEditorApi[G]]: ImageEditorApi[G][M] extends (...args: infer A) => Promise<infer R>
      ? (...args: A) => Promise<IpcResult<R>>
      : never;
  };
} & { events: ImageEditorEvents };
