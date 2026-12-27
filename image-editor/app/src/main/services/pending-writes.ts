import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { AtomicFile } from './atomic-write';

/** The window that writes a file. Only it can add to the file and end it. */
export type WriteOwner = Pick<WebContents, 'id' | 'on'>;

type Write = {
  owner: number;
  file: Promise<AtomicFile>;
  bytes: number;
  /** The end of what has been asked for so far. */
  last: Promise<void>;
};

/**
 * Files that a window writes piece by piece (docs/04 §1): a project can take gigabytes, which neither one message nor
 * the memory should have to hold. Until the end the old file stays as it is. If the window goes away before that, so does
 * what it wrote.
 */
export class PendingWrites {
  private readonly writes = new Map<string, Write>();
  private readonly watched = new Set<number>();

  /** `maxBytes`: no file gets larger than what can be opened again. */
  constructor(private readonly maxBytes: number) {}

  async begin(owner: WriteOwner, path: string): Promise<string> {
    this.watch(owner);
    const id = randomUUID();
    const file = AtomicFile.create(path);
    this.writes.set(id, { owner: owner.id, file, bytes: 0, last: Promise.resolve() });
    try {
      await file;
    } catch (err) {
      this.writes.delete(id);
      throw err;
    }
    return id;
  }

  /** Adds to the file. A write that gets too large is over; an unknown one is over already, or was never this window's. */
  async append(
    owner: WriteOwner,
    id: string,
    pieces: readonly Uint8Array[],
  ): Promise<'written' | 'unknown' | 'too-large'> {
    const write = this.find(owner, id);
    if (!write) return 'unknown';
    write.bytes += pieces.reduce((n, piece) => n + piece.byteLength, 0);
    if (write.bytes > this.maxBytes) {
      await this.cancel(owner, id);
      return 'too-large';
    }
    // In the order they came, however many are on their way.
    write.last = write.last.then(async () => {
      const file = await write.file;
      for (const piece of pieces) await file.write(piece);
    });
    await write.last;
    return 'written';
  }

  /** Puts the file in its place. Returns false if there is no such write (any more). */
  async end(owner: WriteOwner, id: string): Promise<boolean> {
    const write = this.find(owner, id);
    if (!write) return false;
    this.writes.delete(id);
    try {
      await write.last;
      await (await write.file).commit();
      return true;
    } catch (err) {
      await drop(write);
      throw err;
    }
  }

  /** Forgets the write; the old file stays. */
  async cancel(owner: WriteOwner, id: string): Promise<void> {
    const write = this.find(owner, id);
    if (!write) return;
    this.writes.delete(id);
    await drop(write);
  }

  private find(owner: WriteOwner, id: string): Write | undefined {
    const write = this.writes.get(id);
    return write?.owner === owner.id ? write : undefined;
  }

  private watch(owner: WriteOwner): void {
    if (this.watched.has(owner.id)) return;
    this.watched.add(owner.id);
    const gone = () => {
      for (const [id, write] of this.writes) {
        if (write.owner !== owner.id) continue;
        this.writes.delete(id);
        void drop(write);
      }
    };
    owner.on('render-process-gone', gone);
    owner.on('destroyed', () => {
      gone();
      this.watched.delete(owner.id);
    });
  }
}

async function drop(write: Write): Promise<void> {
  const file = await write.file.catch(() => null);
  file?.discard();
}
