import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PendingWrites, type WriteOwner } from './pending-writes';

const root = mkdtempSync(join(tmpdir(), 'ie-pieces-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let windows = 0;
const newWindow = () =>
  Object.assign(new EventEmitter(), { id: ++windows }) as unknown as WriteOwner & EventEmitter;

/** A file to save over, in a folder of its own. */
function target() {
  const dir = join(root, crypto.randomUUID());
  mkdirSync(dir);
  const path = join(dir, 'art.iep');
  writeFileSync(path, 'old');
  return { dir, path, files: () => readdirSync(dir), content: () => readFileSync(path, 'utf8') };
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe('files that a window writes in pieces (NFR-REL-01, docs/04 §1)', () => {
  it('puts them together in order, and in place of the old one only at the end', async () => {
    const [writes, win, file] = [new PendingWrites(1000), newWindow(), target()];
    const id = await writes.begin(win, file.path);
    // None of these waits for the one before.
    const pieces = Array.from({ length: 50 }, (_, i) => [bytes(`${i},`), bytes(`${i}b;`)]);
    const results = await Promise.all(pieces.map((p) => writes.append(win, id, p)));
    expect(new Set(results)).toEqual(new Set(['written']));
    expect(file.content()).toBe('old');
    expect(await writes.end(win, id)).toBe(true);
    expect(file.content()).toBe(pieces.map((_, i) => `${i},${i}b;`).join(''));
    expect(file.files()).toEqual(['art.iep']);
    // It is over: nothing can be added, and ending it again does nothing.
    expect(await writes.append(win, id, [bytes('x')])).toBe('unknown');
    expect(await writes.end(win, id)).toBe(false);
  });

  it('leaves the old file as it was when cancelled', async () => {
    const [writes, win, file] = [new PendingWrites(1000), newWindow(), target()];
    const id = await writes.begin(win, file.path);
    await writes.append(win, id, [bytes('new')]);
    expect(file.files()).toHaveLength(2);
    await writes.cancel(win, id);
    await writes.cancel(win, id); // twice is fine
    expect(file.files()).toEqual(['art.iep']);
    expect(file.content()).toBe('old');
  });

  it('belongs to the window that began it', async () => {
    const [writes, win, other, file] = [new PendingWrites(1000), newWindow(), newWindow(), target()];
    const id = await writes.begin(win, file.path);
    expect(await writes.append(other, id, [bytes('evil')])).toBe('unknown');
    expect(await writes.end(other, id)).toBe(false);
    await writes.cancel(other, id);
    expect(await writes.append(win, id, [bytes('good')])).toBe('written');
    expect(await writes.end(win, id)).toBe(true);
    expect(file.content()).toBe('good');
  });

  it.each(['destroyed', 'render-process-gone'])('is gone when its window is (%s)', async (event) => {
    const [writes, win, other] = [new PendingWrites(1000), newWindow(), newWindow()];
    const [mine, theirs] = [target(), target()];
    const id = await writes.begin(win, mine.path);
    const otherId = await writes.begin(other, theirs.path);
    await writes.append(win, id, [bytes('half')]);
    // One more is just beginning.
    const late = writes.begin(win, mine.path);
    win.emit(event);
    await late;
    await expect.poll(mine.files).toEqual(['art.iep']);
    expect(mine.content()).toBe('old');
    expect(await writes.end(win, id)).toBe(false);
    expect(await writes.end(other, otherId)).toBe(true);
    expect(theirs.content()).toBe('');
  });

  it('never gets larger than what can be opened again', async () => {
    const [writes, win, file] = [new PendingWrites(10), newWindow(), target()];
    const id = await writes.begin(win, file.path);
    expect(await writes.append(win, id, [new Uint8Array(6)])).toBe('written');
    expect(await writes.append(win, id, [new Uint8Array(3), new Uint8Array(2)])).toBe('too-large');
    expect(await writes.end(win, id)).toBe(false);
    expect(file.files()).toEqual(['art.iep']);
    expect(file.content()).toBe('old');
  });

  it('syncs a large file while it is written, and fails if the disk does, even if only that once', async () => {
    const some = await open(join(root, 'some'), 'w');
    const datasync = vi.spyOn(Object.getPrototypeOf(some) as typeof some, 'datasync');
    await some.close();
    const [writes, win, file] = [new PendingWrites(1e9), newWindow(), target()];
    const piece = new Uint8Array(33 * 1024 ** 2).fill(7);
    const write = async () => {
      const id = await writes.begin(win, file.path);
      for (let i = 0; i < 2; i++) await writes.append(win, id, [piece]);
      return id;
    };
    datasync.mockRejectedValueOnce(Object.assign(new Error('disk error'), { code: 'EIO' }));
    await expect(writes.end(win, await write())).rejects.toMatchObject({ code: 'EIO' });
    expect(file.files()).toEqual(['art.iep']);
    expect(file.content()).toBe('old');

    expect(await writes.end(win, await write())).toBe(true);
    expect(datasync).toHaveBeenCalledTimes(2);
    expect(readFileSync(file.path).equals(Buffer.concat([piece, piece]))).toBe(true);
    datasync.mockRestore();
  });

  it('says so when the file cannot be written or put in its place, and cleans up', async () => {
    const [writes, win, file] = [new PendingWrites(1000), newWindow(), target()];
    await expect(writes.begin(win, join(file.dir, 'gone', 'art.iep'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    // A folder of that name appears while the file is being written: renaming over it fails.
    const taken = join(file.dir, 'taken.iep');
    const id = await writes.begin(win, taken);
    await writes.append(win, id, [bytes('new')]);
    mkdirSync(taken);
    writeFileSync(join(taken, 'x'), '');
    await expect(writes.end(win, id)).rejects.toThrow();
    expect(file.files().sort()).toEqual(['art.iep', 'taken.iep']);
  });
});
