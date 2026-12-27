import { randomBytes } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { open, rename, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** After so many bytes the system is told to put them on the disk. By itself it would wait for the end. */
const SYNC_EVERY = 64 * 1024 ** 2;

/**
 * A file that replaces another one in full or not at all (NFR-REL-01, ADR-0007): it is written under a temporary name in
 * the same folder, synced to the disk, and then renamed over the target. A crash on the way never damages the original.
 */
export class AtomicFile {
  private readonly path: string;
  private readonly tmp: string;
  private readonly file: FileHandle;
  private unsynced = 0;
  /** A sync beside the writing. If it fails it stays here: the system tells of a disk error only once. */
  private syncing: Promise<void> | null = null;

  private constructor(path: string, tmp: string, file: FileHandle) {
    this.path = path;
    this.tmp = tmp;
    this.file = file;
  }

  static async create(path: string): Promise<AtomicFile> {
    const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
    return new AtomicFile(path, tmp, await open(tmp, 'wx'));
  }

  async write(data: Uint8Array): Promise<void> {
    let written = 0;
    while (written < data.byteLength) {
      const { bytesWritten } = await this.file.write(data, written, data.byteLength - written);
      written += bytesWritten;
    }
    this.unsynced += data.byteLength;
    if (this.unsynced < SYNC_EVERY || this.syncing) return;
    this.unsynced = 0;
    this.syncing = this.file.datasync();
    this.syncing.then(
      () => (this.syncing = null),
      () => undefined, // `commit` throws it
    );
  }

  /** Puts the file in its place. If that fails, `discard` it. */
  async commit(): Promise<void> {
    await this.syncing;
    await this.file.sync();
    await this.file.close();
    await rename(this.tmp, this.path);
    // Persist the rename itself (POSIX). Windows cannot open directories; there the rename is already durable.
    if (process.platform !== 'win32') {
      const dir = await open(dirname(this.path), 'r').catch(() => null);
      await dir?.sync().catch(() => undefined);
      await dir?.close();
    }
  }

  /** Leaves everything as it was. What was written is gone when this returns, even if the app quits right after. */
  discard(): void {
    try {
      unlinkSync(this.tmp);
    } catch {
      // renamed or deleted already
    }
    void this.file.close().catch(() => undefined);
  }
}

/** Writes a file so that it is either fully replaced or untouched. */
export async function writeAtomic(path: string, data: Uint8Array): Promise<void> {
  const file = await AtomicFile.create(path);
  try {
    await file.write(data);
    await file.commit();
  } catch (err) {
    file.discard();
    throw err;
  }
}
