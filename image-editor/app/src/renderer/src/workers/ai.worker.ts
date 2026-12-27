/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu';
import { modelInfo, type ModelId, type ModelInfo } from '@shared/models';
import { maskTiles, probabilities, rgbInput, sampleInput } from '../engine/ai/segment';
import { compositeTile } from '../engine/doc/flatten';
import type { LayerTiles, OpsJob } from '../engine/ops/jobs';
import { snapshotLayers } from '../engine/io/snapshot';
import { freeBuffers } from '../engine/tiles/free';
import type { TileKey } from '../engine/tiles/tile';

/**
 * AI worker (FR-AI-01..03, ADR-0006): onnxruntime-web on WebGPU when the device has it, else WebAssembly
 * (SIMD). Model files come from the page (main downloaded and checked them); each is loaded once per worker.
 * No image data leaves the device: the CSP has no connect-src beyond the app, and this worker fetches
 * nothing but its own WebAssembly file.
 */
export type AiRequest = {
  id: number;
  job: Extract<OpsJob, { op: 'segment' | 'segmentRgb' }>;
  model?: Uint8Array;
};
export type AiResponse =
  | { id: number; ok: true; result: LayerTiles[]; provider: 'webgpu' | 'wasm'; ms: number }
  | { id: number; ok: false; message: string; needsModel?: boolean }
  | { id: number; progress: number };

declare const self: DedicatedWorkerGlobalScope;

// The bundle finds its WebAssembly file (the asyncify build, which has the WebGPU provider) next to itself;
// Vite copies it into the app. WebAssembly runs on up to 4 threads (the page is cross-origin isolated, so
// SharedArrayBuffer works): ORT starts them as workers of this same chunk, named 'em-pthread' (see the end).
// On 12 MP, IS-Net takes 5–6 s this way against 14–15 s on one thread (NFR-PERF-06: 15 s).
ort.env.wasm.numThreads = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
ort.env.logLevel = 'error';

type Loaded = { session: ort.InferenceSession; provider: 'webgpu' | 'wasm'; bytes: Uint8Array };
const sessions = new Map<ModelId, Promise<Loaded>>();

/**
 * WebGPU where Chromium ships it (Windows, macOS). On Linux it is not enabled by default, and with the
 * development laptop's Intel/Mesa driver the device was lost mid-run on some runs and gave a wrong mask
 * on others; WebAssembly meets NFR-PERF-06 there.
 */
async function hasWebGpu(): Promise<boolean> {
  if (/\bLinux\b/.test(navigator.userAgent)) return false;
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  try {
    return Boolean(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

async function load(m: ModelInfo, bytes: Uint8Array, allowWebGpu = true): Promise<Loaded> {
  const webgpu = allowWebGpu && (await hasWebGpu());
  const options = { graphOptimizationLevel: 'all' } as const;
  if (webgpu)
    try {
      return {
        session: await ort.InferenceSession.create(bytes, { ...options, executionProviders: ['webgpu'] }),
        provider: 'webgpu',
        bytes,
      };
    } catch (err) {
      console.warn('[ai worker] WebGPU unavailable for this model, using WebAssembly', err);
    }
  return {
    session: await ort.InferenceSession.create(bytes, { ...options, executionProviders: ['wasm'] }),
    provider: 'wasm',
    bytes,
  };
}

/**
 * Runs the model; if the GPU fails mid-run (a lost device: a driver reset, the GPU process restarting, or
 * a shader past the device's limits), the model is loaded on WebAssembly and run again, and stays there.
 */
async function infer(m: ModelInfo, loaded: Loaded, feeds: Record<string, ort.Tensor>) {
  try {
    return { out: await loaded.session.run(feeds), provider: loaded.provider };
  } catch (err) {
    if (loaded.provider !== 'webgpu') throw err;
    console.warn('[ai worker] WebGPU failed, retrying on WebAssembly', err);
    sessions.delete(m.id);
    const wasm = load(m, loaded.bytes, false);
    sessions.set(m.id, wasm);
    const fallback = await wasm;
    return { out: await fallback.session.run(feeds), provider: fallback.provider };
  }
}

/** ORT's WebAssembly threads run this same chunk as workers named 'em-pthread': those are ORT's, not ours. */
const isOrtThread = self.name.startsWith('em-pthread');

const onJob = async (event: MessageEvent<AiRequest>) => {
  const { id, job, model } = event.data;
  const reply = (m: AiResponse, transfer: Transferable[] = []) => self.postMessage(m, transfer);
  const started = performance.now();
  try {
    const m = modelInfo(job.model);
    let loading = sessions.get(m.id);
    if (!loading) {
      if (!model) return reply({ id, ok: false, message: 'The model is not loaded.', needsModel: true });
      loading = load(m, model);
      sessions.set(m.id, loading);
      loading.catch(() => sessions.delete(m.id));
    }
    const loaded = await loading;
    const { session } = loaded;
    reply({ id, progress: 0.1 });
    if (job.op === 'segmentRgb') {
      // Batch Remove Background: the image is already the model's size; the mask goes back at that size.
      const size = m.input.size;
      const { out, provider } = await infer(m, loaded, {
        [session.inputNames[0]!]: new ort.Tensor('float32', rgbInput(job.rgb, m.input), [1, 3, size, size]),
      });
      const p = probabilities(out[session.outputNames[0]!]!.data as Float32Array, m.output);
      const mask = Uint8Array.from(p, (v) => Math.round(v * 255));
      return reply(
        {
          id,
          ok: true,
          result: [{ id: 'mask', tiles: [['0,0', mask]] }],
          provider,
          ms: Math.round(performance.now() - started),
        },
        [mask.buffer],
      );
    }
    const layers = snapshotLayers(job.layers);
    const cache = new Map<TileKey, Uint8ClampedArray>();
    const composite = (key: TileKey) => {
      let t = cache.get(key);
      if (!t) cache.set(key, (t = compositeTile(layers, key)));
      return t;
    };
    const { width, height } = job.size;
    const input = sampleInput(composite, width, height, m.input);
    cache.clear();
    reply({ id, progress: 0.3 });
    const size = m.input.size;
    const { out, provider } = await infer(m, loaded, {
      [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, size, size]),
    });
    reply({ id, progress: 0.8 });
    const p = probabilities(out[session.outputNames[0]!]!.data as Float32Array, m.output);
    const tiles = maskTiles(p, size, width, height, job.output);
    reply(
      {
        id,
        ok: true,
        result: [{ id: 'mask', tiles }],
        provider,
        ms: Math.round(performance.now() - started),
      },
      tiles.map(([, t]) => t.buffer as ArrayBuffer),
    );
  } catch (err) {
    console.error('[ai worker]', err);
    reply({
      id,
      ok: false,
      message: err instanceof Error && err.message ? err.message : 'The AI model could not run.',
    });
  } finally {
    freeBuffers(job); // this worker's copy of the pixels; the model is kept
  }
};

if (!isOrtThread) self.onmessage = onJob;
