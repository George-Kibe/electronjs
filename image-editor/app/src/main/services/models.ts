import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { basename, join } from 'node:path';
import { MODELS, type ModelId, type ModelInfo, type ModelStatus } from '@shared/models';

/**
 * AI model files (FR-AI-04, ADR-0006): downloaded by main on request, only from the registry's pinned URLs,
 * into `<userData>/models`. A download streams into a `.part` file while its SHA-256 is computed; it must be
 * exactly the registry's size and hash, or it is deleted. Only then is it renamed into place, so a crash or a
 * cancel never leaves a model that looks installed. The renderer only ever names a model id.
 */
export type ModelErrorCode = 'DOWNLOAD_FAILED' | 'CANCELLED' | 'NOT_FOUND';

export class ModelError extends Error {
  constructor(
    readonly code: ModelErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The part of `fetch` this needs (main passes Electron's `net.fetch`, which honours the system proxy). */
export type FetchLike = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
}>;

type Active = { controller: AbortController; received: number; done: Promise<void> };

export class ModelStore {
  private readonly active = new Map<ModelId, Active>();
  private readonly models: readonly ModelInfo[];

  constructor(
    private readonly opts: {
      dir: string;
      fetch: FetchLike;
      /** Called as a download progresses (at most every 1 %) and when it ends. */
      onStatus?: (status: ModelStatus) => void;
      models?: readonly ModelInfo[];
    },
  ) {
    this.models = opts.models ?? MODELS;
  }

  private info(id: ModelId): ModelInfo {
    const m = this.models.find((x) => x.id === id);
    if (!m) throw new ModelError('NOT_FOUND', 'This model is not known.');
    return m;
  }

  /** The installed file: named by the model and its hash, so a new version never reuses an old file. */
  private path(m: ModelInfo): string {
    return join(this.opts.dir, `${m.id}-${m.sha256.slice(0, 16)}.onnx`);
  }

  private async installed(m: ModelInfo): Promise<boolean> {
    try {
      return (await stat(this.path(m))).size === m.bytes;
    } catch {
      return false;
    }
  }

  private statusOf(m: ModelInfo, installed: boolean): ModelStatus {
    const a = this.active.get(m.id);
    return { id: m.id, installed, downloading: a ? { received: a.received, total: m.bytes } : null };
  }

  async status(): Promise<ModelStatus[]> {
    return Promise.all(this.models.map(async (m) => this.statusOf(m, await this.installed(m))));
  }

  /** Downloads a model (a second call while it downloads waits for the same download). */
  download(id: ModelId): Promise<void> {
    const m = this.info(id);
    const running = this.active.get(id);
    if (running) return running.done;
    const controller = new AbortController();
    const a: Active = { controller, received: 0, done: Promise.resolve() };
    a.done = this.run(m, a).finally(() => {
      this.active.delete(id);
      void this.installed(m).then((ok) => this.opts.onStatus?.(this.statusOf(m, ok)));
    });
    this.active.set(id, a);
    return a.done;
  }

  private async run(m: ModelInfo, a: Active): Promise<void> {
    if (await this.installed(m)) return;
    await mkdir(this.opts.dir, { recursive: true });
    const part = `${this.path(m)}.part`;
    const fail = (message: string) => new ModelError('DOWNLOAD_FAILED', message);
    try {
      let res;
      try {
        res = await this.opts.fetch(m.url, { signal: a.controller.signal });
      } catch (err) {
        if (a.controller.signal.aborted) throw err;
        throw fail('The model could not be downloaded. Check your internet connection and try again.');
      }
      if (!res.ok || !res.body) throw fail(`The model could not be downloaded (HTTP ${res.status}).`);
      const declared = Number(res.headers.get('content-length'));
      if (declared && declared !== m.bytes) throw fail('The server sent a different file than expected.');
      const hash = createHash('sha256');
      const out = createWriteStream(part);
      const closed = new Promise<void>((resolve, reject) => {
        out.on('close', resolve);
        out.on('error', reject);
      });
      let reported = 0;
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          a.received += value.byteLength;
          if (a.received > m.bytes) {
            await reader.cancel();
            throw fail('The server sent a different file than expected.');
          }
          hash.update(value);
          if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
          if (a.received - reported >= m.bytes / 100) {
            reported = a.received;
            this.opts.onStatus?.(this.statusOf(m, false));
          }
        }
      } finally {
        out.end();
        await closed;
      }
      if (a.received !== m.bytes || hash.digest('hex') !== m.sha256)
        throw fail('The downloaded model was damaged (its checksum did not match), so it was deleted.');
      await rename(part, this.path(m));
      // Older versions of this model are no longer needed.
      for (const f of await readdir(this.opts.dir))
        if (f.startsWith(`${m.id}-`) && join(this.opts.dir, f) !== this.path(m))
          await rm(join(this.opts.dir, f), { force: true });
    } catch (err) {
      await rm(part, { force: true });
      if (a.controller.signal.aborted) throw new ModelError('CANCELLED', 'The download was cancelled.');
      throw err;
    }
  }

  cancel(id: ModelId): void {
    this.active.get(id)?.controller.abort();
  }

  /** Deletes an installed model (Preferences › AI models). */
  async remove(id: ModelId): Promise<void> {
    const m = this.info(id);
    this.cancel(id);
    await this.active.get(id)?.done.catch(() => undefined);
    await rm(this.path(m), { force: true });
    this.opts.onStatus?.(this.statusOf(m, false));
  }

  /**
   * The offline installer (docs/01 Q3) carries the models in `from`, named like installed ones. On first
   * start each is copied into the models folder and checked like a download (size and SHA-256), so it
   * stays after an update to a regular installer. A model copied once is never copied again: one the user
   * removes stays removed. Returns the ids copied.
   */
  async seed(from: string): Promise<ModelId[]> {
    const marker = join(this.opts.dir, 'seeded.json');
    let seeded: string[] = [];
    try {
      const raw: unknown = JSON.parse(await readFile(marker, 'utf8'));
      if (Array.isArray(raw)) seeded = raw.filter((x): x is string => typeof x === 'string');
    } catch {
      // first start, or no marker yet
    }
    const copied: ModelId[] = [];
    // The marker is replaced atomically: an interrupted write keeps the previous one.
    const remember = async (m: ModelInfo) => {
      seeded.push(m.sha256);
      await writeFile(`${marker}.part`, JSON.stringify(seeded));
      await rename(`${marker}.part`, marker);
    };
    for (const m of this.models) {
      if (seeded.includes(m.sha256) || this.active.has(m.id)) continue;
      // Already installed (downloaded before the offline installer): the first-start decision is made too,
      // so removing it later is not undone by the next start.
      if (await this.installed(m)) {
        await mkdir(this.opts.dir, { recursive: true });
        await remember(m);
        continue;
      }
      const src = join(from, basename(this.path(m)));
      const size = await stat(src).then(
        (s) => s.size,
        () => -1,
      );
      if (size !== m.bytes) continue;
      await mkdir(this.opts.dir, { recursive: true });
      const part = `${this.path(m)}.part`;
      const hash = createHash('sha256');
      try {
        await pipeline(
          createReadStream(src),
          async function* (chunks: AsyncIterable<Buffer>) {
            for await (const chunk of chunks) {
              hash.update(chunk);
              yield chunk;
            }
          },
          createWriteStream(part),
        );
        if (hash.digest('hex') !== m.sha256) throw new Error('mismatch');
        await rename(part, this.path(m));
      } catch {
        await rm(part, { force: true });
        continue; // a damaged bundle is skipped: the model can still be downloaded
      }
      await remember(m);
      copied.push(m.id);
      this.opts.onStatus?.(this.statusOf(m, true));
    }
    return copied;
  }

  /** The installed model's bytes, for the renderer's AI worker. */
  async read(id: ModelId): Promise<Uint8Array> {
    const m = this.info(id);
    if (!(await this.installed(m))) throw new ModelError('NOT_FOUND', `${m.name} is not downloaded yet.`);
    return new Uint8Array(await readFile(this.path(m)));
  }
}

/**
 * E2E only: a `fetch` that serves `<dir>/<sha256>.onnx` for a registry URL, slowly enough to show progress.
 * The store checks size and hash exactly as for the network.
 */
export function fileFetch(dir: string, models: readonly ModelInfo[] = MODELS): FetchLike {
  return async (url, { signal }) => {
    const m = models.find((x) => x.url === url);
    let data: Uint8Array;
    try {
      data = new Uint8Array(await readFile(join(dir, `${m?.sha256 ?? 'unknown'}.onnx`)));
    } catch {
      return { ok: false, status: 404, headers: { get: () => null }, body: null };
    }
    let at = 0;
    const chunk = Math.max(64 * 1024, Math.ceil(data.length / 50));
    return {
      ok: true,
      status: 200,
      headers: { get: (n) => (n.toLowerCase() === 'content-length' ? String(data.length) : null) },
      body: new ReadableStream<Uint8Array>({
        async pull(c) {
          await new Promise((r) => setTimeout(r, 20));
          if (signal.aborted) return c.error(new DOMException('aborted', 'AbortError'));
          if (at >= data.length) return c.close();
          c.enqueue(data.slice(at, (at += chunk)));
        },
      }),
    };
  };
}
