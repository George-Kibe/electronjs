import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_LICENSES, MODELS, type ModelInfo, type ModelStatus } from '@shared/models';
import { ModelStore, type FetchLike } from './models';

const bytes = new Uint8Array(10_000).map((_, i) => (i * 31) % 251);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const model: ModelInfo = {
  ...MODELS[1]!,
  url: 'https://example.test/m.onnx',
  bytes: bytes.length,
  sha256: sha(bytes),
};

/** A response that streams `body` in chunks of `chunk` bytes, waiting `gate` before each one. */
function fetchOf(
  body: Uint8Array,
  opts: { chunk?: number; length?: number | null; status?: number; gate?: () => Promise<void> } = {},
): FetchLike {
  return async (_url, { signal }) => {
    const chunk = opts.chunk ?? 1000;
    let at = 0;
    return {
      ok: (opts.status ?? 200) === 200,
      status: opts.status ?? 200,
      headers: {
        get: (n) =>
          n === 'content-length' && opts.length !== null ? String(opts.length ?? body.length) : null,
      },
      body: new ReadableStream<Uint8Array>({
        async pull(c) {
          await opts.gate?.();
          if (signal.aborted) return c.error(new DOMException('aborted', 'AbortError'));
          if (at >= body.length) return c.close();
          c.enqueue(body.slice(at, (at += chunk)));
        },
      }),
    };
  };
}

const dirs: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'ie-models-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('AI model registry (FR-AI-04/05, ADR-0006)', () => {
  it('only permissive licenses; every file pinned to a commit, a SHA-256 and a size', () => {
    expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length);
    for (const m of MODELS) {
      expect(MODEL_LICENSES).toContain(m.license);
      expect(m.url).toMatch(
        /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w./-]+\.onnx$/,
      );
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.bytes).toBeGreaterThan(1_000_000);
    }
  });
});

describe('model downloads (FR-AI-04)', () => {
  it('downloads, checks the hash, reports progress, and installs atomically', async () => {
    const d = dir();
    const seen: ModelStatus[] = [];
    const store = new ModelStore({
      dir: d,
      fetch: fetchOf(bytes),
      models: [model],
      onStatus: (s) => seen.push(s),
    });
    expect(await store.status()).toEqual([{ id: model.id, installed: false, downloading: null }]);
    await store.download(model.id);
    expect(await store.status()).toEqual([{ id: model.id, installed: true, downloading: null }]);
    expect(await store.read(model.id)).toEqual(bytes);
    expect(seen.some((s) => s.downloading && s.downloading.received > 0)).toBe(true);
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ id: model.id, installed: true, downloading: null }));
    expect(readdirSync(d)).toEqual([`${model.id}-${model.sha256.slice(0, 16)}.onnx`]);
  });

  it.each<[string, () => FetchLike, RegExp]>([
    ['a damaged file (hash)', () => fetchOf(bytes.map((v, i) => (i === 500 ? v ^ 1 : v))), /checksum/],
    ['a different size declared', () => fetchOf(bytes, { length: 123 }), /different file/],
    ['more bytes than expected', () => fetchOf(new Uint8Array(20_000), { length: null }), /different file/],
    ['fewer bytes than expected', () => fetchOf(bytes.slice(0, 5000), { length: null }), /checksum/],
    ['an HTTP error', () => fetchOf(bytes, { status: 404 }), /HTTP 404/],
    [
      'no connection',
      () => async () => {
        throw new TypeError('net::ERR_INTERNET_DISCONNECTED');
      },
      /internet connection/,
    ],
  ])('rejects %s and leaves nothing behind', async (_name, make, message) => {
    const d = dir();
    const store = new ModelStore({ dir: d, fetch: make(), models: [model] });
    await expect(store.download(model.id)).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      message: expect.stringMatching(message),
    });
    expect(existsSync(d) ? readdirSync(d) : []).toEqual([]);
    expect((await store.status())[0]!.installed).toBe(false);
  });

  it('cancel stops the download and deletes the partial file', async () => {
    const d = dir();
    let release: () => void = () => undefined;
    let chunks = 0;
    const gate = () => (++chunks > 3 ? new Promise<void>((r) => (release = r)) : Promise.resolve());
    const store = new ModelStore({ dir: d, fetch: fetchOf(bytes, { gate }), models: [model] });
    const p = store.download(model.id);
    await vi.waitFor(() => expect(chunks).toBeGreaterThan(3));
    store.cancel(model.id);
    release();
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(readdirSync(d)).toEqual([]);
  });

  it('shares one download between callers; remove deletes; old versions are cleaned up', async () => {
    const d = dir();
    writeFileSync(join(d, `${model.id}-0000000000000000.onnx`), 'old version');
    const fetch = vi.fn(fetchOf(bytes));
    const store = new ModelStore({ dir: d, fetch, models: [model] });
    await Promise.all([store.download(model.id), store.download(model.id)]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readdirSync(d)).toEqual([`${model.id}-${model.sha256.slice(0, 16)}.onnx`]);
    await store.download(model.id); // installed: no new request
    expect(fetch).toHaveBeenCalledTimes(1);
    await store.remove(model.id);
    expect(readdirSync(d)).toEqual([]);
    await expect(store.read(model.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the offline installer’s bundled models (docs/01 Q3)', () => {
  const name = `${model.id}-${model.sha256.slice(0, 16)}.onnx`;

  it('copies a bundled model in once, checked; a removed one is not copied again', async () => {
    const bundle = dir();
    writeFileSync(join(bundle, name), bytes);
    const target = dir();
    const statuses: ModelStatus[] = [];
    const fetch = vi.fn(fetchOf(bytes));
    const store = new ModelStore({ dir: target, fetch, models: [model], onStatus: (s) => statuses.push(s) });
    expect(await store.seed(bundle)).toEqual([model.id]);
    expect(fetch).not.toHaveBeenCalled(); // nothing downloaded
    expect(await store.status()).toEqual([{ id: model.id, installed: true, downloading: null }]);
    expect(statuses.at(-1)).toMatchObject({ installed: true });
    expect([...(await store.read(model.id))]).toEqual([...bytes]);
    // Started again: nothing to do. Removed, then started again: it stays removed.
    expect(await store.seed(bundle)).toEqual([]);
    await store.remove(model.id);
    expect(await store.seed(bundle)).toEqual([]);
    expect(await store.status()).toEqual([{ id: model.id, installed: false, downloading: null }]);
  });

  it('a model downloaded before the offline installer counts as seeded: removed, it stays removed', async () => {
    const bundle = dir();
    writeFileSync(join(bundle, name), bytes);
    const target = dir();
    const store = new ModelStore({ dir: target, fetch: fetchOf(bytes), models: [model] });
    await store.download(model.id); // installed before the first start of the offline build
    expect(await store.seed(bundle)).toEqual([]);
    await store.remove(model.id);
    expect(await store.seed(bundle)).toEqual([]);
    expect((await store.status())[0]!.installed).toBe(false);
    // The marker was replaced, never left half-written.
    expect(readdirSync(target).filter((f) => f.startsWith('seeded'))).toEqual(['seeded.json']);
  });

  it('skips a bundle that is missing, the wrong size or damaged (it can still be downloaded)', async () => {
    const target = dir();
    const store = new ModelStore({ dir: target, fetch: fetchOf(bytes), models: [model] });
    expect(await store.seed(dir())).toEqual([]); // no files
    const short = dir();
    writeFileSync(join(short, name), bytes.slice(1));
    expect(await store.seed(short)).toEqual([]);
    const damaged = dir();
    writeFileSync(
      join(damaged, name),
      bytes.map((b, i) => (i === 500 ? b ^ 1 : b)),
    );
    expect(await store.seed(damaged)).toEqual([]);
    expect(readdirSync(target).filter((f) => f.endsWith('.part'))).toEqual([]);
    expect(await store.status()).toEqual([{ id: model.id, installed: false, downloading: null }]);
    await store.download(model.id);
    expect((await store.status())[0]!.installed).toBe(true);
  });
});
