import type { IpcMainInvokeEvent, MessagePortMain } from 'electron';
import { z } from 'zod';
import { ipcContract, type Channel, type IpcResult, type ResponseOf } from '@shared/ipc-contract';
import type { IpcError } from '@shared/schemas';

export type Handler<C extends Channel> = (
  request: z.output<(typeof ipcContract)[C]['request']>,
  event: IpcMainInvokeEvent,
) => Promise<ResponseOf<C>> | ResponseOf<C>;

export type Handlers = { [C in Channel]: Handler<C> };

export type IpcMainLike = {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
};

/** Expected, user-facing failure from a handler. */
export class HandlerError extends Error {
  constructor(
    public readonly code: IpcError['code'],
    message: string,
  ) {
    super(message);
  }
}

export function toIpcError(err: unknown): IpcError {
  if (err instanceof HandlerError) return { code: err.code, message: err.message };
  if (err instanceof z.ZodError) return { code: 'VALIDATION_FAILED', message: 'Invalid request.' };
  return { code: 'INTERNAL', message: 'Something went wrong.' };
}

/** Sender check → zod request → handler → zod response → `{ ok, data | error }` (docs/04 §1). */
export function registerIpc(
  ipc: IpcMainLike,
  handlers: Handlers,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
  onError: (channel: string, err: unknown) => void = () => undefined,
): void {
  for (const channel of Object.keys(ipcContract) as Channel[]) {
    const { request, response } = ipcContract[channel];
    const handler = handlers[channel] as Handler<Channel>;
    ipc.handle(channel, async (event, raw): Promise<IpcResult<unknown>> => {
      if (!isTrustedSender(event))
        return { ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted sender.' } };
      return answer(
        channel,
        async () => {
          const req = (request as z.ZodType).parse(raw);
          return (response as z.ZodType).parse(await handler(req as never, event));
        },
        onError,
      );
    });
  }
}

/**
 * Answers every message on a port like a request: validated, and in the same envelope. Main hands the other end of the
 * port only to the window whose request it has checked.
 */
export function servePort<T>(
  name: string,
  port: Pick<MessagePortMain, 'on' | 'start' | 'postMessage'>,
  message: z.ZodType<T>,
  handler: (message: T) => Promise<void>,
  onError: (name: string, err: unknown) => void = () => undefined,
): void {
  port.on('message', ({ data }) => {
    void answer(name, async () => handler(message.parse(data)), onError).then((result) =>
      port.postMessage(result),
    );
  });
  port.start();
}

async function answer<T>(
  name: string,
  work: () => Promise<T>,
  onError: (name: string, err: unknown) => void,
): Promise<IpcResult<T>> {
  try {
    return { ok: true, data: await work() };
  } catch (err) {
    const error = toIpcError(err);
    if (error.code === 'INTERNAL' || error.code === 'VALIDATION_FAILED') onError(name, err);
    return { ok: false, error };
  }
}
