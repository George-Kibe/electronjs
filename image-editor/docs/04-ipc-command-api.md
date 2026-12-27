# 04 — IPC & Command API: ImageEditor

| | |
| --- | --- |
| Status | Draft v0.1 |
| Last updated | 2026-09-27 |
| Source of truth | `app/src/shared/ipc-contract.ts`, `schemas.ts` (zod); `app/src/renderer/src/engine/doc/commands/*`. If this doc disagrees with them, the code wins. |

This project has two interface layers:

1. **Process IPC:** renderer ↔ main ↔ codec-host (security boundary, zod-validated).
2. **Engine Command API:** in-renderer, how tools, UI, importers and (later) scripting mutate documents.

## 1. Renderer ↔ main IPC

Same principles as the other projects: `invoke`/`handle` per `domain.action` channel, sender-frame check,
zod on both request and response, and **file refs** instead of arbitrary paths.

```ts
interface Api {
  app: {
    getInfo(): Promise<{ version: string; platform: string; arch: string; gpu: GpuInfo }>;
    getLaunchFiles(): Promise<FileRef[]>;                           // file associations / argv
    onOpenFiles(cb: (refs: FileRef[]) => void): Unsubscribe;       // second-instance, macOS open-file
    setDocumentEdited(docId: string, edited: boolean): void;       // macOS close-button dot, quit guard
  };
  file: {
    showOpenDialog(): Promise<FileRef[]>;
    showSaveDialog(opts: { suggestedName: string; formats: ExportFormat[] }): Promise<FileRef | null>;
    registerDropped(paths: string[]): Promise<FileRef[]>;          // preload only (webUtils.getPathForFile)
    readBytes(ref: FileRef, head?: number): Promise<ArrayBuffer>;  // images, .iep, .psd → workers (main doesn't parse)
    writeAtomic(ref: FileRef, data: ArrayBuffer): Promise<void>;   // tmp + fsync + rename
    recent: { list(): Promise<RecentItem[]>; add(ref: FileRef, thumbPng?: ArrayBuffer): Promise<void>; clear(): Promise<void> };
    reveal(ref: FileRef): Promise<void>;
  };
  write: {
    // The same for projects, in pieces: they go over a MessagePort that arrives on the 'write.port' event
    begin(to: { ref: FileRef } | { recovery: string }): Promise<{ id: string }>;
    end(id: string): Promise<void>;                                // fsync + rename
    cancel(id: string): Promise<void>;
  };
  codec: {
    // Returns a MessagePort (transferred via ipcRenderer.postMessage) to codec-host
    decode(ref: FileRef): Promise<{ requestId: string }>;           // TIFF, CMYK JPEG; port arrives on 'codec.port' event
    encode(req: EncodeRequest): Promise<{ requestId: string }>;    // pixels sent over the port; bytes returned
    convert(): Promise<{ requestId: string }>;                     // pixels + ICC profile over the port; sRGB returned
    cancel(requestId: string): Promise<void>;
  };
  recovery: {
    write(docId: string, meta: RecoveryMeta): Promise<void>;       // after write.begin({ recovery: docId }) … end
    list(): Promise<RecoveryItem[]>;
    read(id: string): Promise<ArrayBuffer>;
    discard(id: string): Promise<void>;
  };
  models: {
    status(name: ModelName): Promise<{ installed: boolean; sizeBytes: number; version: string }>;
    download(name: ModelName): Promise<void>;                       // progress via 'models.progress' event
    remove(name: ModelName): Promise<void>;
    // renderer loads installed models from app://models/<name>.onnx (read-only protocol route)
  };
  batch: {
    run(spec: BatchSpec): Promise<{ batchId: string }>;
    cancel(batchId: string): Promise<void>;
    onProgress(cb: (p: BatchProgress) => void): Unsubscribe;
    presets: { list(): Promise<BatchPreset[]>; save(p: BatchPreset): Promise<void>; remove(id: string): Promise<void> };
  };
  settings: { get(): Promise<Settings>; update(patch: DeepPartial<Settings>): Promise<Settings> };
  // fonts: no IPC. The renderer calls queryLocalFonts() directly; main grants 'local-fonts' to the app:// origin only.
  menu: { onCommand(cb: (commandId: string) => void): Unsubscribe; setState(state: MenuState): void }; // native menu ↔ command registry
}
```

**As built (M1 slice 1)** — `app/src/shared/ipc-contract.ts` is the source of truth:

| Channel | Purpose |
| --- | --- |
| `app.getInfo`, `app.getLaunchFiles` | App info; files from argv/file associations (handed out once) |
| `app.setDocumentEdited(boolean)` | Unsaved-changes state for the close/quit guard and the macOS close-button dot |
| `app.closeWindow()` | Close after the renderer resolved Save / Don't Save (main event `app.closeRequested` asks first) |
| `dialog.openImage()` | Images and `.iep` projects |
| `dialog.saveAs({ suggestedName, kind })` | `kind` = `'project'` or an export format; adds the extension; returns a **writable** ref |
| `file.readBytes(ref, head?)` | Bytes of a chosen file (≤ 2 GiB), parsed in a renderer worker (images, `.iep`, PSD). `head` (1 to 4096) reads only that many bytes from the start, to recognise the format |
| `file.writeAtomic(ref, bytes)` | Temp + fsync + rename; only save-dialog refs or an opened `.iep` (else `FORBIDDEN`) |
| `write.begin({ ref })` or `write.begin({ recovery })`, `write.end({ id })`, `write.cancel({ id })` | The same for projects, piece by piece (M5 slice 3c). `ref` must be writable as above; `recovery` is the id of a snapshot. `begin` creates the temporary file, and the event `write.port` brings the window a MessagePort with the same id. The window posts `FilePieces` on it (`{ pieces }`: up to 1000 `Uint8Array`s, 64 MB in all). Main validates each message like a request, writes it, and answers `{ ok: true }` or `{ ok: false, error }`. `end` puts the file in its place. After an error, `cancel`, or the end of the window, the old file is as it was. A file over 2 GB is refused (`TOO_LARGE`), because it could not be opened again. Only the window that began a write can go on with it (else `NOT_FOUND`) |
| `codec.decode(ref)`, `codec.encode()`, `codec.convert()` | Open a session with codec-host; the MessagePort arrives via `codec.port`. `decode` is for TIFF and CMYK JPEG only ([ADR-0013](adr/0013-browser-native-decoding.md)): codec-host refuses other formats |
| `recent.list()`, `recent.add({ ref, thumbnail? })`, `recent.open({ id })`, `recent.remove`, `recent.clear` | Recent files kept by main (`recent.json` + 256 px thumbnails); ids are opaque hashes, the renderer never sees paths; `recent.open` returns a fresh ref or `NOT_FOUND` (and drops the entry) if the file is gone. Events `recent.changed`, `menu.openRecent` |
| `recovery.write({ id, name, thumbnail? })`, `recovery.list()`, `recovery.read({ id })`, `recovery.discard({ id })` | Autosave recovery in `<userData>/recovery/` (FR-DOC-10). Ids are UUIDs (validated, so never a path); the project is written first (`write.begin({ recovery: id })`), and with its metadata it is offered. Its bytes are parsed only by the file worker, on recovery |
| `window.moveDocument({ project, document, at })`, `app.takeHandover()` | A tab moved out (FR-DOC-03): main opens a window near `at` and hands the new renderer the project once. The document's file ref is kept only if main issued it, so a renderer cannot grant itself write access |
| `settings.get()`, `settings.update(patch)` | User settings (docs/05 §3). The patch is validated field by field; every window then gets `settings.changed` |
| `update.getStatus()`, `update.check()`, `update.install()` | Auto-update (FR-GEN-05, docs/08 §3). Main owns the `UpdateStatus` (`unavailable` / `idle` / `checking` / `downloading` / `ready` / `error`) and sends every change to all windows as `update.status`. `update.install` is `FORBIDDEN` while any window has unsaved changes and `NOT_FOUND` before a download finishes |
| `models.status()`, `models.download({ id })`, `models.cancel({ id })`, `models.remove({ id })`, `models.read({ id })` | AI models (FR-AI-04, ADR-0006). The renderer names a model id from `shared/models.ts`, never a URL: main downloads only that model's pinned URL into `<userData>/models/`, with its size and SHA-256 checked before the file is renamed into place (`DOWNLOAD_FAILED` otherwise, `CANCELLED` on cancel). Progress and changes go to every window as `models.status`. `models.read` returns the installed file for the AI worker (`NOT_FOUND` before it is downloaded) |
| `batch.openWindow()`, `batch.addFiles()`, `batch.addFolder({ recursive })`, `batch.chooseFolder()`, `batch.chooseWatermark()`, `batch.run(spec)`, `batch.cancel({ batchId })`, `batch.presets()`, `batch.savePreset(preset)`, `batch.removePreset({ id })` | Batch processing (FR-BAT-01..03). The dialogs run in main and return `BatchRef`s (an id and display names); `batch.run` takes ids only (`NOT_FOUND` for one main did not issue, or of the wrong kind), plans the output names and starts the chain in codec-host; progress goes to the window that started it as `batch.progress` (per file, then `finished`). Presets live in `<userData>/batch-presets.json`; damaged entries are dropped |
| `crash.report({ kind, name, message, stack })` | An uncaught window error for an opt-in crash report (FR-GEN-07, ADR-0009). Fire and forget: main scrubs it, and drops it unless the user opted in and the build has a DSN |

Main also sends `menu.command` (a `MenuCommandId` from `shared/menu.ts`) for native menu clicks.
The clipboard needs no IPC: Edit › Copy / Paste keep their native roles (so text fields work), which fire DOM
`copy`/`paste` events that the renderer handles on the canvas; pasted images are decoded like opened files,
copied ones are encoded by Chromium in the file worker and written with the async Clipboard API
(`clipboard-sanitized-write`, docs/06 §4). Menu accelerators are displayed but not registered; the renderer's keymap handles keys.

### 1.1 codec-host messages (over the brokered MessagePort)

**Encode as built:** the file worker (not the UI thread) flattens the document and posts `encode-start`
(`width`, `height`, zod-validated `ExportOptions`, source EXIF), then 16 MB `chunk`s, then `encode-end`; the
reply is `encoded { bytes }` or `error`. Chunks are structured-cloned, not transferred: Electron's
`MessagePortMain` cannot receive transferred `ArrayBuffer`s (found by E2E). A chunk is copied out of the image
first, in both directions: cloning a view clones the whole buffer behind it, once per chunk.

**Colour conversion as built (ADR-0013):** the decode worker posts `convert-start` (`width`, `components` 1 or
3, the ICC profile), then `chunk`s of whole RGBA8 rows (up to 16 MB, four at a time). Each comes back as a
`chunk` in sRGB at the same `offset`, in any order. The renderer closes the port when it has them all; an
invalid message is answered with `error`. If codec-host dies, the port's `close` event ends the wait, here and
for `decode` and `encode`.

```ts
// renderer → codec-host (`shared/codec-protocol.ts`)
type RendererToCodec =
  | { type: 'encode-start'; width: number; height: number; options: ExportOptions; exif: Uint8Array | null }
  | { type: 'convert-start'; width: number; components: 1 | 3; icc: Uint8Array }
  | { type: 'chunk'; offset: number; data: Uint8Array }     // RGBA8, after either start
  | { type: 'encode-end' };

// codec-host → renderer
type CodecToRenderer =
  | { type: 'decoded-header'; width: number; height: number; byteLength: number;
      sourceProfile: string | null; exif: Uint8Array | null }
  | { type: 'chunk'; offset: number; data: Uint8Array }     // straight RGBA8 sRGB, row-major
  | { type: 'done' }                                        // after a decode's last chunk
  | { type: 'encoded'; bytes: Uint8Array }
  | { type: 'error'; code: CodecErrorCode; message: string };

type CodecErrorCode = 'UNSUPPORTED_FORMAT' | 'CORRUPT_IMAGE' | 'TOO_LARGE' | 'OUT_OF_MEMORY' | 'CANCELLED' | 'INTERNAL';
```

Main binds the file path to the request when it creates the port pair, so the renderer never passes a path
to codec-host. For encode, codec-host returns bytes and main performs `writeAtomic`. Codec-host never
writes to user files except in **batch** mode, where main passes it a validated output directory.

## 2. Engine Command API

### 2.1 Command interface

```ts
interface Command {
  readonly id: string;                         // for coalescing
  readonly label: string;                      // i18n key shown in History panel
  do(doc: Document): CommandResult;            // must be deterministic given doc state
  undo(doc: Document): CommandResult;
  sizeBytes(): number;                         // memory accounting (tile refs owned exclusively by history)
  mergeWith?(next: Command): Command | null;   // coalescing (slider drags, nudges)
}
interface CommandResult { dirty: DirtySet }   // { layerIds, rect } → compositor invalidation
```

The only entry point is `doc.execute(cmd)`. It runs `do`, pushes to history (or merges), emits
`doc.changed { dirty }`, and marks the document edited.

### 2.2 Command catalogue (v1)

| Area | Commands |
| --- | --- |
| Layers | `AddLayer`, `DeleteLayers`, `DuplicateLayers`, `ReorderLayer`, `SetLayerProps` (name, visible, opacity, fill, blendMode, locks, clipped), `GroupLayers`, `UngroupLayer`, `MergeDown`, `MergeVisible`, `Flatten`, `RasterizeLayer` |
| Pixels | `PaintTiles` (brush, eraser, clone, fill, gradient: carries before/after tile refs), `FilterLayer`, `ApplyAdjustment` (destructive), `ClearSelection`, `FillSelection` |
| Masks | `AddMask`, `DeleteMask`, `ApplyMask`, `SetMaskProps` (enabled, linked, inverted), `PaintTiles` targeting the mask |
| Selection | `SetSelection` (holds before/after mask tile refs), `TransformSelection` |
| Transform | `TranslateLayer` (Move tool drag, nudge and align: whole-pixel offset of a layer or every raster layer in a group; consecutive nudges coalesce; pixels outside the canvas are kept), `TransformLayers` (matrix, resampling), `CropDocument`, `ResizeImage`, `ResizeCanvas`, `RotateCanvas`, `FlipCanvas`, `Trim` (canvas-level commands change the document size and guides along with every layer's tiles, as one tree swap; resampled pixels are computed in the ops worker first) |
| Adjustment layers | `AddAdjustmentLayer`, `SetAdjustmentParams` (coalescing). *As built (M2 4a):* `AddLayerCommand` with an adjustment layer, and `SetAdjustmentCommand`, which replaces the layer's `adjustment` object; consecutive changes to one layer while a control is dragged merge into one step. Mask painting on adjustment layers is `PaintTiles` targeting the mask. |
| Text/shape | `AddTextLayer`, `EditText` (runs diff), `SetTextStyle`, `AddShapeLayer`, `EditShape` |
| Document | `SetGuides`, `SetDocumentProps` (ppi) |
| Composite | `Batch` (a macro wrapping several commands as one undo step, e.g. Remove background = AddMask + PaintTiles) |

### 2.3 Tool interface

```ts
interface Tool {
  readonly id: ToolId;                         // 'brush' | 'marquee-rect' | ...
  options: ToolOptions;                        // zod-validated, persisted per tool
  activate(ctx: ToolContext): void;
  deactivate(): void;
  onPointerDown(e: CanvasPointerEvent): void;  // document-space coordinates, pressure, tilt, buttons, modifiers
  onPointerMove(e: CanvasPointerEvent): void;
  onPointerUp(e: CanvasPointerEvent): void;
  onKeyDown?(e: KeyboardEvent): boolean;       // return true if handled
  cursor(state: CursorState): CursorSpec;
  overlay?(r: OverlayRenderer): void;          // handles, previews
}
```

Tools never mutate the document directly. They build previews (a stroke buffer, a transform preview) and
emit a Command on commit.

### 2.4 Engine events → UI

`doc.changed`, `doc.selectionChanged`, `doc.activeLayerChanged`, `history.changed`, `view.changed`
(zoom/pan), `tool.changed`, `tool.optionsChanged`, `gpu.contextLost|Restored`, `memory.pressure`,
`task.progress` (filters, AI, export). Zustand stores subscribe and throttle updates to the next animation
frame. Stroke events never trigger React renders.

### 2.5 Command registry (menus, shortcuts, palette)

Every user-invokable action is registered once:

```ts
registerCommand({ id: 'image.adjustments.levels', title: 'Levels…', keybinding: 'mod+l',
                  when: 'doc.hasRasterTarget', run: (ctx) => openDialog('levels') });
```

The native menu, the keymap, the command palette and the toolbar all read from the registry. Main builds
the native menu from the renderer's `menu.setState` (labels, enabled, checked) and forwards clicks back as
`menu.onCommand(id)`.

*As built (keymap, M4 slice 4a, FR-GEN-03):* `shared/keymap.ts` is the one keymap: every menu command
(`MENU_COMMANDS`) and every tool (`tool.*`, `color.*`) with its group, label and default shortcuts. A
shortcut is a chord, `Mod+Alt+Shift+K` in that order (Mod is Ctrl, or ⌘ on macOS); letters follow the
keyboard layout, digits and punctuation the physical key. The user's changes live in settings
`keyboard.shortcuts` (command id → its shortcuts, only where they differ; `[]` = none), and
`effectiveKeymap` applies them, dropping invalid and reserved chords (Enter, Esc, Tab, Space, arrows,
[ ], 0–9, Ctrl+Tab and the native clipboard and quit keys). Main gives `menuTemplate` the keymap, so
each item's accelerator is its command's first shortcut, and rebuilds the menu when the shortcuts change.
In the renderer `useShortcuts` sends a key to what is in progress first (Free Transform, a polygonal
lasso, the crop box, Rotate View take Enter and Esc), then to the keymap, which runs menu commands
through the same route table as menu clicks (a few follow the context from the keyboard: Ctrl+I inverts
the mask being painted, Ctrl+Alt+G toggles the clipping mask, Delete clears only a selection), then to
the fixed keys. Shift with a tool's shortcut switches within its group. Preferences › Keyboard lists
every command, records a new shortcut, refuses reserved ones and offers to move one another command
has (Reassign).
