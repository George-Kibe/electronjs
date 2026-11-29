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

export type BatchCodec = {
  batch(run: BatchRun, onEvent: (e: BatchEvent) => void): { cancel(): void; done: Promise<void> };
};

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
  async run(spec: BatchSpec, onProgress: (p: BatchProgress) => void): Promise<{ batchId: string }> {
    const inputs = spec.inputs.map((id) => this.path(id, 'file'));
    const folder = this.path(spec.output.folder, 'folder');
    const watermarks: Record<string, string> = {};
    for (const a of spec.actions)
      if (a.type === 'watermarkImage') watermarks[a.image] = this.path(a.image, 'file');
    const convert = spec.actions.findLast((a) => a.type === 'convert');
    const key = (n: string) => (this.deps.caseInsensitive ? n.toLowerCase() : n);
    const existing = new Set((await readdir(folder).catch(() => [])).map(key));
    const planned = new Set<string>();
    const date = localDate(this.deps.now?.() ?? new Date());
    const batchId = randomUUID();
    const items: BatchItem[] = [];
    const skipped: number[] = [];
    inputs.forEach((input, index) => {
      const format = convert?.format ?? formatOf(input);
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
    const run = this.deps.codec.batch(
      { batchId, items, actions: spec.actions, folder, concurrency: spec.concurrency, watermarks },
      (e) => {
        if ('finished' in e) {
          this.runs.delete(batchId);
          onProgress({ batchId, finished: { ...e.finished, skipped: e.finished.skipped + skipped.length } });
        } else onProgress({ batchId, ...e });
      },
    );
    this.runs.set(batchId, run);
    return { batchId };
  }

  cancel(batchId: string): void {
    this.runs.get(batchId)?.cancel();
  }

  /** Stops every run (the Batch window closed). */
  cancelAll(): void {
    for (const r of this.runs.values()) r.cancel();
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
