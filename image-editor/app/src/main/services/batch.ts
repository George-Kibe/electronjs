import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import {
  BATCH_INPUT_EXTENSIONS,
  BatchPreset,
  outputName,
  uniqueName,
  type BatchEvent,
  type BatchItem,
  type BatchProgress,
  type BatchRef,
  type BatchRun,
  type BatchSegmentRequest,
  type BatchSegmentResult,
  type BatchSpec,
} from '@shared/batch';
import { FORMAT_INFO, type ExportFormat } from '@shared/export-options';

/**
 * Batch runs on main's side (FR-BAT-01..03, docs/02 §7.3): the files and folders the Batch window may use
 * (registered from main's own dialogs, so the renderer only ever holds ids), the plan (output names from the
 * pattern, the overwrite policy), the run in codec-host, and presets in `<userData>/batch-presets.json`.
 */
export class BatchError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'VALIDATION_FAILED',
    message: string,
  ) {
    super(message);
  }
}

/** codec-host's side of a segment request (FR-BAT-05): without the batch id, which main adds. */
export type CodecSegmentRequest = Omit<BatchSegmentRequest, 'batchId'>;

export type BatchCodec = {
  batch(
    run: BatchRun,
    onEvent: (e: BatchEvent) => void,
    onSegment?: (req: CodecSegmentRequest) => Promise<Uint8Array>,
  ): { cancel(): void; done: Promise<void> };
};

/** Where Remove Background runs (FR-BAT-05): the Batch window that started the run. */
export type SegmentWindow = { id: number; send(req: BatchSegmentRequest): void };

const MAX_FILES = 10_000;
const MAX_DEPTH = 32;
const MAX_PRESETS = 100;

/** The format an input keeps when the chain does not convert it. */
function formatOf(path: string): ExportFormat {
  const ext = extname(path).slice(1).toLowerCase();
  return ext === 'jpg'
    ? 'jpeg'
    : ext === 'tif'
      ? 'tiff'
      : (FORMAT_INFO as Record<string, unknown>)[ext]
        ? (ext as ExportFormat)
        : 'png';
}

const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export class BatchService {
  private readonly refs = new Map<string, { path: string; kind: 'file' | 'folder' }>();
  private readonly runs = new Map<string, { cancel(): void }>();
  /** Segment requests waiting for the Batch window, by `<batchId>:<id>`. */
  private readonly segments = new Map<
    string,
    { batchId: string; window: number; size: number; resolve(m: Uint8Array): void; reject(e: Error): void }
  >();

  constructor(
    private readonly deps: {
      codec: BatchCodec;
      presetsPath: string;
      writeAtomic(path: string, data: Uint8Array): Promise<void>;
      /** Case-insensitive file systems (Windows, macOS): names that differ only in case collide. */
      caseInsensitive?: boolean;
      now?: () => Date;
    },
  ) {}

  private ref(path: string, kind: 'file' | 'folder'): BatchRef {
    const id = randomUUID();
    this.refs.set(id, { path, kind });
    return { id, name: basename(path), folder: basename(dirname(path)) };
  }

  /** Files from the open dialog. */
  addFiles(paths: string[]): BatchRef[] {
    return paths.slice(0, MAX_FILES).map((p) => this.ref(p, 'file'));
  }

  /** The images in a folder (and its subfolders if `recursive`), in name order; links are not followed. */
  async addFolder(dir: string, recursive: boolean): Promise<BatchRef[]> {
    const found: string[] = [];
    const walk = async (d: string, depth: number) => {
      const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const e of entries) {
        if (found.length >= MAX_FILES) return;
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const p = join(d, e.name);
        if (e.isDirectory()) {
          if (recursive && depth < MAX_DEPTH) await walk(p, depth + 1);
        } else if (e.isFile() && BATCH_INPUT_EXTENSIONS.includes(extname(e.name).slice(1).toLowerCase()))
          found.push(p);
      }
    };
    await walk(dir, 0);
    return found.map((p) => this.ref(p, 'file'));
  }

  /** The output folder, or a watermark image, from their dialogs. */
  register(path: string, kind: 'file' | 'folder'): BatchRef {
    return this.ref(path, kind);
  }

  private path(id: string, kind: 'file' | 'folder'): string {
    const r = this.refs.get(id);
    if (!r || r.kind !== kind)
      throw new BatchError('NOT_FOUND', 'Add the files again: this one is no longer available.');
    return r.path;
  }

  /**
   * Plans and starts a run. Progress goes to `onProgress` (items main skips first, then codec-host's), ending
   * with `finished`. Output names follow the pattern; existing files are skipped, replaced or kept with a
   * new name as the policy says, and two inputs never write the same output.
   */
  async run(
    spec: BatchSpec,
    onProgress: (p: BatchProgress) => void,
    window?: SegmentWindow,
  ): Promise<{ batchId: string }> {
    const inputs = spec.inputs.map((id) => this.path(id, 'file'));
    const folder = this.path(spec.output.folder, 'folder');
    const watermarks: Record<string, string> = {};
    for (const a of spec.actions)
      if (a.type === 'watermarkImage') watermarks[a.image] = this.path(a.image, 'file');
    const convert = spec.actions.findLast((a) => a.type === 'convert');
    // Remove Background (FR-BAT-05) needs a format with transparency: PNG unless the chain converts to
    // one that has it; converting to one without it is refused.
    const removesBackground = spec.actions.some((a) => a.type === 'removeBackground');
    if (removesBackground && convert && !FORMAT_INFO[convert.format].alpha)
      throw new BatchError(
        'VALIDATION_FAILED',
        `${FORMAT_INFO[convert.format].label} has no transparency: convert to PNG, WebP or AVIF to remove backgrounds.`,
      );
    if (removesBackground && !window)
      throw new BatchError('VALIDATION_FAILED', 'Remove Background runs from the Batch window.');
    const key = (n: string) => (this.deps.caseInsensitive ? n.toLowerCase() : n);
    const existing = new Set((await readdir(folder).catch(() => [])).map(key));
    const planned = new Set<string>();
    const date = localDate(this.deps.now?.() ?? new Date());
    const batchId = randomUUID();
    const items: BatchItem[] = [];
    const skipped: number[] = [];
    inputs.forEach((input, index) => {
      let format = convert?.format ?? formatOf(input);
      if (removesBackground && !FORMAT_INFO[format].alpha) format = 'png';
      const stem = basename(input, extname(input));
      let name = outputName(
        spec.output.pattern,
        { name: stem, n: index + 1, date },
        FORMAT_INFO[format].extensions[0]!,
      );
      if (spec.output.overwrite === 'skip' && existing.has(key(name))) return void skipped.push(index);
      const taken = (n: string) =>
        planned.has(key(n)) || (spec.output.overwrite === 'rename' && existing.has(key(n)));
      name = uniqueName(name, taken);
      planned.add(key(name));
      items.push({ index, input, output: join(folder, name), format });
    });
    for (const index of skipped)
      onProgress({ batchId, index, status: 'skipped', message: 'A file with this name is already there.' });
    const onSegment = window
      ? (req: CodecSegmentRequest) =>
          new Promise<Uint8Array>((resolve, reject) => {
            this.segments.set(`${batchId}:${req.id}`, {
              batchId,
              window: window.id,
              size: req.size,
              resolve,
              reject,
            });
            window.send({ ...req, batchId });
          })
      : undefined;
    const run = this.deps.codec.batch(
      { batchId, items, actions: spec.actions, folder, concurrency: spec.concurrency, watermarks },
      (e) => {
        if ('finished' in e) {
          this.runs.delete(batchId);
          this.dropSegments(batchId, 'The batch ended.');
          onProgress({ batchId, finished: { ...e.finished, skipped: e.finished.skipped + skipped.length } });
        } else onProgress({ batchId, ...e });
      },
      onSegment,
    );
    this.runs.set(batchId, run);
    return { batchId };
  }

  /**
   * The Batch window's answer to a segment request (FR-BAT-05). Only the window that started the run may
   * answer, and only with a mask of the size asked for.
   */
  segmented(result: BatchSegmentResult, windowId: number): void {
    const key = `${result.batchId}:${result.id}`;
    const pending = this.segments.get(key);
    if (!pending || pending.window !== windowId)
      throw new BatchError('NOT_FOUND', 'No image is waiting for this answer.');
    this.segments.delete(key);
    if (result.mask && result.mask.byteLength === pending.size * pending.size) pending.resolve(result.mask);
    else pending.reject(new Error(result.message ?? 'The background could not be removed.'));
  }

  private dropSegments(batchId: string, message: string): void {
    for (const [key, p] of this.segments)
      if (p.batchId === batchId) {
        this.segments.delete(key);
        p.reject(new Error(message));
      }
  }

  cancel(batchId: string): void {
    this.runs.get(batchId)?.cancel();
    this.dropSegments(batchId, 'Cancelled.');
  }

  /** Stops every run (the Batch window closed). */
  cancelAll(): void {
    for (const [id, r] of this.runs) {
      r.cancel();
      this.dropSegments(id, 'The Batch window closed.');
    }
  }

  async presets(): Promise<BatchPreset[]> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.deps.presetsPath, 'utf8'));
      return (Array.isArray(raw) ? raw : []).flatMap((p) => {
        const ok = BatchPreset.safeParse(p);
        return ok.success ? [ok.data] : []; // a damaged entry is dropped, not fatal
      });
    } catch {
      return [];
    }
  }

  async savePreset(preset: BatchPreset): Promise<void> {
    const list = (await this.presets()).filter((p) => p.id !== preset.id);
    if (list.length >= MAX_PRESETS)
      throw new BatchError('VALIDATION_FAILED', `At most ${MAX_PRESETS} presets.`);
    await this.write([...list, preset]);
  }

  async removePreset(id: string): Promise<void> {
    await this.write((await this.presets()).filter((p) => p.id !== id));
  }

  private write(list: BatchPreset[]): Promise<void> {
    return this.deps.writeAtomic(
      this.deps.presetsPath,
      new TextEncoder().encode(JSON.stringify(list, null, 2)),
    );
  }
}
