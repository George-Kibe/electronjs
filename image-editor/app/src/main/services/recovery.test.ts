import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAtomic } from './atomic-write';
import { RecoveryStore } from './recovery';

const dirs: string[] = [];
function store() {
  const dir = join(mkdtempSync(join(tmpdir(), 'ie-recovery-')), 'recovery');
  dirs.push(dir);
  return { dir, recovery: new RecoveryStore({ dir, writeAtomic }) };
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(join(d, '..'), { recursive: true, force: true })));

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const a = crypto.randomUUID();
const b = crypto.randomUUID();

describe('RecoveryStore (FR-DOC-10)', () => {
  it('writes, lists newest first, reads back and discards', async () => {
    const { dir, recovery } = store();
    writeFileSync(recovery.projectPath(a), new Uint8Array([1, 2, 3]));
    await recovery.write(a, 'Holiday', png, 10);
    writeFileSync(recovery.projectPath(b), new Uint8Array([4]));
    await recovery.write(b, 'Poster', undefined, 20);
    const items = await recovery.list();
    expect(items.map((i) => [i.name, i.savedAt, i.thumbnail?.length ?? null])).toEqual([
      ['Poster', 20, null],
      ['Holiday', 10, png.length],
    ]);
    expect(await recovery.read(a)).toEqual(new Uint8Array([1, 2, 3]));
    await recovery.discard(a);
    await recovery.discard(a); // twice is fine
    expect((await recovery.list()).map((i) => i.name)).toEqual(['Poster']);
    expect(readdirSync(dir).sort()).toEqual([`${b}.iep`, `${b}.json`]);
  });

  it('rejects ids that are not UUIDs (no path tricks)', async () => {
    const { recovery } = store();
    expect(() => recovery.projectPath('../../evil')).toThrow();
    await expect(recovery.write('../../evil', 'x')).rejects.toThrow();
    await expect(recovery.read('../settings')).rejects.toThrow();
  });

  it('starts by removing what a crash left unfinished, and nothing else', async () => {
    const { dir, recovery } = store();
    writeFileSync(recovery.projectPath(a), 'project');
    await recovery.write(a, 'Holiday', png);
    const temporary = `.${a}.iep.0123456789ab.tmp`; // killed while it was written
    for (const name of [temporary, `${b}.iep`, `${b}.png`, 'notes.txt', '.hidden.tmp'])
      writeFileSync(join(dir, name), 'x');
    new RecoveryStore({ dir, writeAtomic });
    expect(readdirSync(dir).sort()).toEqual(
      ['.hidden.tmp', `${a}.iep`, `${a}.json`, `${a}.png`, 'notes.txt'].sort(),
    );
    // Metadata without a project cannot be recovered either.
    rmSync(recovery.projectPath(a));
    expect(await recovery.list()).toEqual([]);
  });

  it('skips damaged or mismatched metadata', async () => {
    const { dir, recovery } = store();
    for (const id of [a, b]) writeFileSync(recovery.projectPath(id), 'project');
    writeFileSync(join(dir, `${a}.json`), '{ nope');
    writeFileSync(join(dir, `${b}.json`), JSON.stringify({ id: a, name: 'x', savedAt: 1 }));
    expect(await recovery.list()).toEqual([]);
  });
});
