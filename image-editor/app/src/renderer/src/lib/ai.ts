import type { ModelId } from '@shared/models';
import type { LayerTiles, OpsJob } from '../engine/ops/jobs';
import type { AiResponse } from '../workers/ai.worker';
import { api } from './api';

/**
 * Client for the AI worker (FR-AI-01..03): one per window, started on first use. The worker asks for a
 * model's bytes the first time it needs it; they come from main (already checked) and are sent once.
 */
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<
  number,
  {
    model: ModelId;
    resolve(v: LayerTiles[]): void;
    reject(e: Error): void;
    onProgress?(p: number): void;
    retry(): void;
  }
>();

function ai(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/ai.worker.ts', import.meta.url), { type: 'module', name: 'ai' });
  worker.onmessage = (event: MessageEvent<AiResponse>) => {
    const msg = event.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if ('progress' in msg) return p.onProgress?.(msg.progress);
    pending.delete(msg.id);
    if (msg.ok) {
      // How each run went, for NFR-PERF-06: 'ai:<model>:<webgpu|wasm>', the worker's time.
      const end = performance.now();
      performance.measure(`ai:${p.model}:${msg.provider}`, { start: end - msg.ms, end });
      p.resolve(msg.result);
    } else if (msg.needsModel) p.retry();
    else p.reject(new Error(msg.message));
  };
  worker.onerror = (e) => {
    console.error('[ai worker] crashed', e.message);
    for (const p of pending.values()) p.reject(new Error('The AI worker stopped unexpectedly. Try again.'));
    pending.clear();
    worker = null;
  };
  return worker;
}

/** Runs a segmentation job (the editor's `runOps` routes `segment` jobs here). */
export function runSegment(job: Extract<OpsJob, { op: 'segment' }>, onProgress?: (p: number) => void) {
  return new Promise<LayerTiles[]>((resolve, reject) => {
    const send = (model?: Uint8Array) => {
      const id = ++seq;
      pending.set(id, {
        model: job.model,
        resolve,
        reject,
        onProgress,
        // The worker does not have the model yet: send it once, with the job.
        retry: () =>
          void api.models.read(job.model as ModelId).then(
            (bytes) => send(bytes),
            (err: unknown) => reject(err instanceof Error ? err : new Error('The model could not be read.')),
          ),
      });
      ai().postMessage({ id, job, model }, model ? [model.buffer as ArrayBuffer] : []);
    };
    send();
  });
}
