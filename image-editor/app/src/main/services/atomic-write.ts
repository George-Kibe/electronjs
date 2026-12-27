import { randomBytes } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Windows' answers when another program has the target open. A file or folder that is write-protected gets them, too. */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const BUSY_FOR_MS = 2_000;

/**
 * Renames `from` over `to`. Windows refuses while any program has `to` open, as virus scanners and the search indexer
 * do for a moment with files that were just written or read. So there it tries again for up to two seconds.
 */
export async function replaceFile(
  from: string,
  to: string,
  { platform = process.platform, renameFile = rename, busyForMs = BUSY_FOR_MS } = {},
): Promise<void> {
  const until = performance.now() + busyForMs;
  for (let wait = 10; ; wait = Math.min(wait * 2, 200)) {
    try {
      return await renameFile(from, to);
    } catch (err) {
      const busy = platform === 'win32' && BUSY.has((err as NodeJS.ErrnoException).code ?? '');
      if (!busy || performance.now() + wait > until) throw err;
    }
    await sleep(wait);
  }
}

/**
 * Writes a file so that it is either fully replaced or untouched (NFR-REL-01, ADR-0007): write a temp file
 * in the same folder, fsync it, then rename over the target. A crash mid-save never corrupts the original.
 */
export async function writeAtomic(path: string, data: Uint8Array): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const file = await open(tmp, 'wx');
  try {
    let written = 0;
    while (written < data.byteLength) {
      const { bytesWritten } = await file.write(data, written, data.byteLength - written);
      written += bytesWritten;
    }
    await file.sync();
  } catch (err) {
    await file.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
  await file.close();
  try {
    await replaceFile(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
  // Persist the rename itself (POSIX). Windows cannot open directories; there the rename is already durable.
  if (process.platform !== 'win32') {
    const dir = await open(dirname(path), 'r').catch(() => null);
    await dir?.sync().catch(() => undefined);
    await dir?.close();
  }
}
