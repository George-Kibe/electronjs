import { PORT_MESSAGE } from '@shared/constants';

// Ports arrive from the preload via window.postMessage, possibly before the invoke() that requested them
// resolves, so keep early arrivals until someone asks for them.
const arrived = new Map<string, MessagePort>();
const waiting = new Map<string, (port: MessagePort) => void>();

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as { type?: string; requestId?: string } | null;
  const port = event.ports[0];
  if (data?.type !== PORT_MESSAGE || !data.requestId || !port) return;
  const resolve = waiting.get(data.requestId);
  if (resolve) {
    waiting.delete(data.requestId);
    resolve(port);
  } else {
    arrived.set(data.requestId, port);
  }
});

/** The MessagePort main delivered for a request of this window (docs/04 §1). `silence` is the error if none comes. */
export function portFor(requestId: string, silence: string, timeoutMs = 30_000): Promise<MessagePort> {
  const early = arrived.get(requestId);
  if (early) {
    arrived.delete(requestId);
    return Promise.resolve(early);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(requestId);
      reject(new Error(silence));
    }, timeoutMs);
    waiting.set(requestId, (port) => {
      clearTimeout(timer);
      resolve(port);
    });
  });
}
