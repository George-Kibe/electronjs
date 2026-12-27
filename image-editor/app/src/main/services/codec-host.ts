import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { MAX_INPUT_PIXELS } from '@shared/constants';
import type { CodecJob } from '@shared/codec-protocol';
import type { BatchEvent, BatchRun } from '@shared/batch';
import { MODELS } from '@shared/models';
import type { CodecSegmentRequest } from './batch';

/**
 * Owns the codec utilityProcess (docs/02 §2). Started lazily and restarted after a crash, so a malformed
 * image can only take down this process, never main or the window.
 */
export class CodecHost {
  private child: UtilityProcess | null = null;

  constructor(
    private readonly modulePath: string,
    private readonly onCrash: (code: number) => void = () => undefined,
  ) {}

  private process(): UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(this.modulePath, [], { serviceName: 'Image codec', stdio: 'inherit' });
    child.on('exit', (code) => {
      if (this.child === child) this.child = null;
      if (code !== 0) this.onCrash(code);
    });
    this.child = child;
    return child;
  }

  /** Starts a job and hands the other end of its port to `target`. Returns the request id. */
  private open(target: WebContents, job: (requestId: string) => CodecJob): string {
    const requestId = randomUUID();
    const { port1, port2 } = new MessageChannelMain();
    this.process().postMessage(job(requestId), [port1]);
    target.postMessage('codec.port', { requestId }, [port2]);
    return requestId;
  }

  /** Decodes a TIFF or CMYK JPEG (ADR-0013); the pixels stream to the renderer over the port. */
  decode(path: string, target: WebContents): string {
    return this.open(target, (requestId) => ({
      type: 'decode',
      requestId,
      path,
      limitInputPixels: MAX_INPUT_PIXELS,
    }));
  }

  /** Opens an encode session: the renderer streams pixels over the port and receives the file bytes. */
  encode(target: WebContents): string {
    return this.open(target, (requestId) => ({ type: 'encode', requestId }));
  }

  /** Opens a colour conversion session: the renderer streams pixels with their ICC profile, and gets sRGB. */
  convert(target: WebContents): string {
    return this.open(target, (requestId) => ({ type: 'convert', requestId }));
  }

  /**
   * Runs a batch (FR-BAT-01..04): main keeps the port's other end, so events come here (and through
   * `onEvent`, to the Batch window) and cancel goes back on it. If codec-host dies mid-run, the files not
   * finished are reported failed.
   */
  batch(
    run: BatchRun,
    onEvent: (e: BatchEvent) => void,
    /** Remove Background (FR-BAT-05): the mask for an image codec-host sized to the model's input. */
    onSegment?: (req: CodecSegmentRequest) => Promise<Uint8Array>,
  ): { cancel(): void; done: Promise<void> } {
    const { port1, port2 } = new MessageChannelMain();
    const child = this.process();
    const reported = new Set<number>();
    const counts = { done: 0, failed: 0, skipped: 0, cancelled: 0 };
    let finished = false;
    const done = new Promise<void>((resolve) => {
      const finish = (e: BatchEvent) => {
        if (finished) return;
        finished = true;
        child.off('exit', onExit);
        port2.close();
        onEvent(e);
        resolve();
      };
      const onExit = () => {
        const lost = run.items.filter((i) => !reported.has(i.index));
        for (const i of lost)
          onEvent({ index: i.index, status: 'failed', message: 'The image codec stopped.' });
        finish({ finished: { ...counts, failed: counts.failed + lost.length, ms: 0 } });
      };
      child.once('exit', onExit);
      port2.on('message', (event) => {
        const data = event.data as BatchEvent | { segment: CodecSegmentRequest };
        if ('segment' in data) {
          const { id, model, size, rgb } = data.segment;
          const reply = (mask: Uint8Array | null, message?: string) =>
            !finished && port2.postMessage({ type: 'segmented', id, mask, message });
          const info = MODELS.find((m) => m.id === model);
          if (
            !onSegment ||
            !info ||
            size !== info.input.size ||
            !(rgb instanceof Uint8Array) ||
            rgb.byteLength !== size * size * 3
          )
            return reply(null, 'The background could not be removed.');
          onSegment({ id, model, size, rgb }).then(
            (mask) => reply(mask),
            (err: unknown) => reply(null, err instanceof Error ? err.message : undefined),
          );
          return;
        }
        const e = data;
        if ('finished' in e) return finish(e);
        if (e.status === 'done' || e.status === 'failed' || e.status === 'cancelled') {
          reported.add(e.index);
          counts[e.status]++;
        }
        onEvent(e);
      });
      port2.start();
    });
    child.postMessage({ type: 'batch', requestId: run.batchId, run } satisfies CodecJob, [port1]);
    return { cancel: () => !finished && port2.postMessage({ type: 'cancel' }), done };
  }

  stop(): void {
    this.child?.kill();
    this.child = null;
  }
}
