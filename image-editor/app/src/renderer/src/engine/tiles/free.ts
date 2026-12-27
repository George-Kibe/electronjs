/** The buffers in a message: plain objects and arrays, down to the typed arrays. Empty and shared ones are left out. */
function buffersIn(value: unknown, found = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
  if (ArrayBuffer.isView(value)) buffersIn(value.buffer, found);
  else if (value instanceof ArrayBuffer) {
    if (value.byteLength > 0) found.add(value); // a detached one is empty
  } else if (Array.isArray(value)) for (const v of value) buffersIn(v, found);
  else if (value && Object.getPrototypeOf(value) === Object.prototype)
    for (const v of Object.values(value)) buffersIn(v, found);
  return found;
}

/**
 * Gives back the memory of every buffer in a message at once. Only for data that nothing uses any more: whoever
 * reads it later finds it empty.
 *
 * Without this it waits for a garbage collection, which may not come for minutes in a worker with nothing to do. The
 * buffers go to a closed port, where the browser drops them. `ArrayBuffer.transfer(0)` would not do: the browser
 * itself keeps hold of a buffer that came with a message until the collection.
 */
export function freeBuffers(message: unknown): void {
  const { port1, port2 } = new MessageChannel();
  port2.close();
  port1.postMessage(null, [...buffersIn(message)]);
  port1.close();
}
