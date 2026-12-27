/// <reference lib="webworker" />
import type { FilePieces, IpcResult } from '@shared/ipc-contract';
import { freeBuffers } from '../engine/tiles/free';

/**
 * Hands the pieces of a file on to main, over the port of its write (docs/04 §1). They are copied on the way, which for a
 * large document takes a second: time the page should not spend. First comes the port, then the pieces; every message is
 * answered with what main says to it.
 */
export type WriteRequest = { port: MessagePort } | FilePieces;
export type WriteResponse = IpcResult<void>;

declare const self: DedicatedWorkerGlobalScope;
let port: MessagePort;

self.onmessage = ({ data }: MessageEvent<WriteRequest>) => {
  if ('port' in data) {
    port = data.port;
    port.onmessage = (event: MessageEvent<WriteResponse>) => self.postMessage(event.data);
  } else {
    port.postMessage(data);
    freeBuffers(data);
  }
};
