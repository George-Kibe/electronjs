import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BatchProgress, BatchSegmentRequest, BatchSpec } from '@shared/batch';
import type { ModelId } from '@shared/models';
import { outputName, uniqueName } from '@shared/batch';
import { runBatch } from '../../codec-host/batch';
import { writeAtomic } from './atomic-write';
import { BatchService, type BatchCodec, type SegmentWindow } from './batch';

const root = mkdtempSync(join(tmpdir(), 'ie-batch-main-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const inputs = join(root, 'photos');

beforeAll(async () => {
  mkdirSync(join(inputs, 'sub', 'deeper'), { recursive: true });
  const img = (w: number) =>
    sharp({ create: { width: w, height: 20, channels: 3, background: { r: 200, g: 10, b: 10 } } });
  await img(40).jpeg().toFile(join(inputs, 'a.jpg'));
  await img(40).png().toFile(join(inputs, 'b.png'));
  await img(40)
    .jpeg()
    .toFile(join(inputs, 'sub', 'c.jpg'));
  await img(40)
    .jpeg()
    .toFile(join(inputs, 'sub', 'deeper', 'd.JPG'));
  writeFileSync(join(inputs, 'notes.txt'), 'not an image');
  writeFileSync(join(inputs, '.hidden.jpg'), 'hidden');
  // Windows lets only privileged users make links; the walk must skip them where they exist.
  try {
    symlinkSync(join(inputs, 'a.jpg'), join(inputs, 'link.jpg'));
  } catch {
    /* no links here */
  }
});

/** codec-host's engine in-process, as main would reach it over the utilityProcess. */
const codec: BatchCodec = {
  batch(run, onEvent, onSegment) {
    let cancelled = false;
    let n = 0;
    const segment =
      onSegment &&
      ((model: ModelId, size: number, rgb: Uint8Array) => onSegment({ id: ++n, model, size, rgb }));
    return { cancel: () => (cancelled = true), done: runBatch(run, onEvent, () => cancelled, segment) };
  },
};

function service() {
  return new BatchService({
    codec,
    presetsPath: join(root, `presets-${Math.random()}.json`),
    writeAtomic,
    now: () => new Date(2026, 10, 29),
  });
}

async function runAll(s: BatchService, spec: BatchSpec, window?: SegmentWindow): Promise<BatchProgress[]> {
  const events: BatchProgress[] = [];
  await new Promise<void>((resolve) => {
    void s.run(
      spec,
      (p) => {
        events.push(p);
        if ('finished' in p) resolve();
      },
      window,
    );
  });
  return events;
}

describe('batch planning in main (FR-BAT-01/02)', () => {
  it('names outputs by the pattern, safely, with the format’s extension', () => {
    expect(outputName('{name}-web', { name: 'beach', n: 3, date: '2026-11-29' }, 'webp')).toBe(
      'beach-web.webp',
    );
    expect(outputName('{date}_{n}', { name: 'x', n: 12, date: '2026-11-29' }, 'jpg')).toBe(
      '2026-11-29_12.jpg',
    );
    expect(outputName('a:b*c?', { name: 'x', n: 1, date: '' }, 'png')).toBe('a_b_c_.png');
    expect(outputName('...', { name: 'x', n: 1, date: '' }, 'png')).toBe('image.png');
    expect(uniqueName('a.png', (n) => n === 'a.png' || n === 'a (2).png')).toBe('a (3).png');
  });

  it('finds the images in a folder, recursively if asked, without links or hidden files', async () => {
    const s = service();
    expect((await s.addFolder(inputs, false)).map((r) => r.name)).toEqual(['a.jpg', 'b.png']);
    expect((await s.addFolder(inputs, true)).map((r) => r.name)).toEqual([
      'a.jpg',
      'b.png',
      'c.jpg',
      'd.JPG',
    ]);
  });

  it('runs: keeps each input’s format unless converted; skips, replaces or renames existing files', async () => {
    const s = service();
    const files = await s.addFolder(inputs, true);
    const out = join(root, 'out-policies');
    mkdirSync(out);
    writeFileSync(join(out, 'a.jpg'), 'already here');
    const folder = s.register(out, 'folder');
    const spec = (overwrite: BatchSpec['output']['overwrite']): BatchSpec => ({
      inputs: files.map((f) => f.id),
      actions: [],
      output: { folder: folder.id, pattern: '{name}', overwrite },
      concurrency: 2,
    });
    const skip = await runAll(s, spec('skip'));
    expect(skip.at(-1)).toMatchObject({ finished: { done: 3, skipped: 1, failed: 0 } });
    expect(skip.find((e) => 'status' in e && e.status === 'skipped')).toMatchObject({ index: 0 });
    expect(readdirSync(out).sort()).toEqual(['a.jpg', 'b.png', 'c.jpg', 'd.jpg']);
    const rename = await runAll(s, spec('rename'));
    expect(rename.at(-1)).toMatchObject({ finished: { done: 4 } });
    expect(readdirSync(out).sort()).toEqual([
      'a (2).jpg',
      'a.jpg',
      'b (2).png',
      'b.png',
      'c (2).jpg',
      'c.jpg',
      'd (2).jpg',
      'd.jpg',
    ]);
    const overwrite = await runAll(s, spec('overwrite'));
    expect(overwrite.at(-1)).toMatchObject({ finished: { done: 4 } });
    expect((await sharp(join(out, 'a.jpg')).metadata()).width).toBe(40); // the placeholder was replaced
  }, 60_000);

  it('two inputs never write the same file; a convert sets the format', async () => {
    const s = service();
    const files = await s.addFolder(inputs, true);
    const out = join(root, 'out-same');
    mkdirSync(out);
    const events = await runAll(s, {
      inputs: files.map((f) => f.id),
      actions: [{ type: 'convert', format: 'webp', quality: 80, lossless: false }],
      output: { folder: s.register(out, 'folder').id, pattern: 'photo', overwrite: 'overwrite' },
      concurrency: 4,
    });
    expect(events.at(-1)).toMatchObject({ finished: { done: 4 } });
    expect(readdirSync(out).sort()).toEqual([
      'photo (2).webp',
      'photo (3).webp',
      'photo (4).webp',
      'photo.webp',
    ]);
  }, 60_000);

  it('FR-BAT-05: Remove Background asks the window that started the run, and the outputs keep alpha', async () => {
    const s = service();
    const files = await s.addFolder(inputs, false); // a JPEG and a PNG
    const out = join(root, 'out-cutout');
    mkdirSync(out);
    const asked: BatchSegmentRequest[] = [];
    const window: SegmentWindow = {
      id: 7,
      send: (req) => {
        asked.push(req);
        // Another window cannot answer; the one that started the run can.
        expect(() => s.segmented({ batchId: req.batchId, id: req.id, mask: null }, 8)).toThrow(/waiting/);
        setTimeout(() =>
          s.segmented({ batchId: req.batchId, id: req.id, mask: new Uint8Array(req.size ** 2).fill(255) }, 7),
        );
      },
    };
    const events = await runAll(
      s,
      {
        inputs: files.map((f) => f.id),
        actions: [{ type: 'removeBackground', model: 'u2netp' }],
        output: { folder: s.register(out, 'folder').id, pattern: '{name}-cut', overwrite: 'overwrite' },
        concurrency: 2,
      },
      window,
    );
    expect(events.at(-1)).toMatchObject({ finished: { done: files.length, failed: 0 } });
    expect(asked).toHaveLength(files.length);
    expect(asked.every((r) => r.size === 320 && r.rgb.byteLength === 320 * 320 * 3)).toBe(true);
    // A JPEG input becomes a PNG: the result has transparency.
    expect(readdirSync(out).every((f) => f.endsWith('.png'))).toBe(true);
    // An answer for nothing waiting is refused.
    expect(() => s.segmented({ batchId: asked[0]!.batchId, id: asked[0]!.id, mask: null }, 7)).toThrow();
  }, 60_000);

  it('FR-BAT-05: refuses Convert to JPEG after Remove Background, and a run without the Batch window', async () => {
    const s = service();
    const files = await s.addFolder(inputs, false);
    const out = s.register(join(root, 'photos'), 'folder').id;
    const window: SegmentWindow = { id: 1, send: () => undefined };
    const spec = (actions: BatchSpec['actions']): BatchSpec => ({
      inputs: files.map((f) => f.id),
      actions,
      output: { folder: out, pattern: '{name}', overwrite: 'rename' },
      concurrency: 1,
    });
    await expect(
      s.run(
        spec([
          { type: 'removeBackground', model: 'isnet' },
          { type: 'convert', format: 'jpeg', quality: 80, lossless: false },
        ]),
        () => undefined,
        window,
      ),
    ).rejects.toThrow(/no transparency/);
    await expect(
      s.run(spec([{ type: 'removeBackground', model: 'isnet' }]), () => undefined),
    ).rejects.toThrow(/Batch window/);
  });

  it('FR-BAT-05: cancelling lets go of images waiting for the model', async () => {
    const s = service();
    const files = await s.addFolder(inputs, false);
    const out = join(root, 'out-cancel-cut');
    mkdirSync(out);
    let batchId = '';
    const window: SegmentWindow = {
      id: 3,
      send: (req) => {
        batchId = req.batchId;
        setTimeout(() => s.cancel(req.batchId)); // never answered: cancelled instead
      },
    };
    const events = await runAll(
      s,
      {
        inputs: files.map((f) => f.id),
        actions: [{ type: 'removeBackground', model: 'isnet' }],
        output: { folder: s.register(out, 'folder').id, pattern: '{name}', overwrite: 'overwrite' },
        concurrency: 1,
      },
      window,
    );
    expect(batchId).not.toBe('');
    expect(events.at(-1)).toMatchObject({ finished: { done: 0 } });
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);

  it('accepts only ids it issued, of the right kind', async () => {
    const s = service();
    const [file] = s.addFiles([join(inputs, 'a.jpg')]);
    const spec: BatchSpec = {
      inputs: [file!.id],
      actions: [],
      output: { folder: file!.id, pattern: '{name}', overwrite: 'skip' },
      concurrency: 1,
    };
    await expect(s.run(spec, () => undefined)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      s.run({ ...spec, inputs: ['00000000-0000-4000-8000-000000000000'] }, () => undefined),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps presets; a damaged entry in the file is dropped', async () => {
    const s = service();
    const preset = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Web',
      actions: [
        { type: 'resize', mode: 'fit', unit: 'px', width: 1200, height: 1200, enlarge: false } as const,
      ],
      output: { pattern: '{name}-web', overwrite: 'rename' as const },
      concurrency: 4,
    };
    await s.savePreset(preset);
    await s.savePreset({ ...preset, id: '00000000-0000-4000-8000-000000000002', name: 'Thumbs' });
    expect((await s.presets()).map((p) => p.name)).toEqual(['Web', 'Thumbs']);
    await s.removePreset(preset.id);
    expect((await s.presets()).map((p) => p.name)).toEqual(['Thumbs']);
    const path = join(root, 'damaged.json');
    writeFileSync(path, JSON.stringify([{ id: 'nope' }, preset]));
    const other = new BatchService({ codec, presetsPath: path, writeAtomic });
    expect((await other.presets()).map((p) => p.name)).toEqual(['Web']);
  });
});
