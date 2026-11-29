import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { MAX_INPUT_PIXELS } from '@shared/constants';
import type { CodecJob } from '@shared/codec-protocol';
import type { BatchEvent, BatchRun } from '@shared/batch';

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

  /** Starts a decode and hands the result port to `target`. Returns the request id. */
  decode(path: string, target: WebContents): string {
    const requestId = randomUUID();
    const { port1, port2 } = new MessageChannelMain();
    const job: CodecJob = { type: 'decode', requestId, path, limitInputPixels: MAX_INPUT_PIXELS };
    this.process().postMessage(job, [port1]);
    target.postMessage('codec.port', { requestId }, [port2]);
    return requestId;
  }

  /** Opens an encode session: the renderer streams pixels over the port and receives the file bytes. */
  encode(target: WebContents): string {
    const requestId = randomUUID();
    const { port1, port2 } = new MessageChannelMain();
    const job: CodecJob = { type: 'encode', requestId };
    this.process().postMessage(job, [port1]);
    target.postMessage('codec.port', { requestId }, [port2]);
    return requestId;
  }

  /**
   * Runs a batch (FR-BAT-01..04): main keeps the port's other end, so events come here (and through
   * `onEvent`, to the Batch window) and cancel goes back on it. If codec-host dies mid-run, the files not
   * finished are reported failed.
   */
  batch(run: BatchRun, onEvent: (e: BatchEvent) => void): { cancel(): void; done: Promise<void> } {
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
        const e = event.data as BatchEvent;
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
