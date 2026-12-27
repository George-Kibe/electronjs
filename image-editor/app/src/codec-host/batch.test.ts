import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BatchAction } from '@shared/batch';
import type { BatchEvent, BatchItem, BatchRun } from '@shared/batch';
import { flatTiff, GREY, iccp, png, WIDE_RGB } from '../../test/fixtures/images/make';
import { runBatch, type Segment } from './batch';

const root = mkdtempSync(join(tmpdir(), 'ie-batch-'));
const inputs = join(root, 'in');
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A 320 × 240 JPEG: red left half, blue right half, with EXIF (a GPS position, and the orientation). */
async function photo(path: string, orientation = 1): Promise<void> {
  const rgb = Buffer.alloc(320 * 240 * 3);
  for (let y = 0; y < 240; y++)
    for (let x = 0; x < 320; x++) rgb.set(x < 160 ? [220, 30, 30] : [30, 30, 220], (y * 320 + x) * 3);
  await sharp(rgb, { raw: { width: 320, height: 240, channels: 3 } })
    .withExif({ IFD0: { Make: 'Acme' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '1/1 17/1 0/1' } })
    .withMetadata({ orientation })
    .jpeg({ quality: 90 })
    .toFile(path);
}

beforeAll(async () => {
  mkdirSync(inputs);
  await Promise.all(Array.from({ length: 49 }, (_, i) => photo(join(inputs, `p${i}.jpg`))));
  writeFileSync(join(inputs, 'broken.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]));
  await photo(join(inputs, 'rotated.jpg'), 6);
}, 60_000);

let seq = 0;
async function batch(
  items: Array<Omit<BatchItem, 'index'>>,
  actions: BatchAction[],
  opts: {
    concurrency?: number;
    cancelAfter?: number;
    watermarks?: Record<string, string>;
    folder?: string;
    segment?: Segment;
  } = {},
) {
  const folder = opts.folder ?? join(root, `out-${++seq}`);
  mkdirSync(folder, { recursive: true });
  const events: BatchEvent[] = [];
  let done = 0;
  const run: BatchRun = {
    batchId: `b${seq}`,
    items: items.map((it, index) => ({ ...it, index, output: join(folder, it.output) })),
    actions,
    folder,
    concurrency: opts.concurrency ?? 4,
    watermarks: opts.watermarks ?? {},
  };
  await runBatch(
    run,
    (e) => {
      events.push(e);
      if ('status' in e && e.status === 'done') done++;
    },
    () => opts.cancelAfter !== undefined && done >= opts.cancelAfter,
    opts.segment,
  );
  const finished = events.find(
    (e): e is Extract<BatchEvent, { finished: unknown }> => 'finished' in e,
  )!.finished;
  const statuses = new Map<number, string>();
  for (const e of events) if ('status' in e) statuses.set(e.index, e.status);
  return { folder, events, finished, statuses, files: readdirSync(folder).sort() };
}

const raw = (path: string) => sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const px = (r: { data: Buffer; info: { width: number } }, x: number, y: number) => [
  ...r.data.subarray((y * r.info.width + x) * 4, (y * r.info.width + x) * 4 + 3),
];

describe('batch (FR-BAT-01..04)', () => {
  it('T-BAT-01: 50 images with one corrupt file give 49 outputs and one reported error', async () => {
    const names = [
      ...readdirSync(inputs)
        .filter((f) => f.startsWith('p'))
        .sort(),
      'broken.jpg',
    ];
    const r = await batch(
      names.map((n) => ({
        input: join(inputs, n),
        output: n.replace('.jpg', '.png'),
        format: 'png' as const,
      })),
      [{ type: 'resize', mode: 'fit', unit: 'px', width: 100, height: 100, enlarge: false }],
    );
    expect(r.finished).toMatchObject({ done: 49, failed: 1, skipped: 0, cancelled: 0 });
    expect(r.files).toHaveLength(49);
    expect(r.files).not.toContain('broken.png');
    const failed = r.events.find((e) => 'status' in e && e.status === 'failed');
    expect(failed).toMatchObject({ index: 49, message: expect.stringMatching(/damaged|not a supported/) });
    const meta = await sharp(join(r.folder, 'p0.png')).metadata();
    expect([meta.width, meta.height]).toEqual([100, 75]);
  }, 60_000);

  it('T-BAT-01: cancelling mid-way leaves no partial files; what finished is complete', async () => {
    const names = readdirSync(inputs)
      .filter((f) => f.startsWith('p'))
      .sort();
    const r = await batch(
      names.map((n) => ({ input: join(inputs, n), output: n, format: 'jpeg' as const })),
      [{ type: 'resize', mode: 'fit', unit: 'percent', width: 50, height: 50, enlarge: false }],
      { concurrency: 2, cancelAfter: 5 },
    );
    expect(r.finished.cancelled).toBeGreaterThan(0);
    expect(r.finished.done + r.finished.cancelled).toBe(names.length);
    expect(r.files.filter((f) => f.endsWith('.part'))).toEqual([]);
    expect(r.files).toHaveLength(r.finished.done);
    for (const f of r.files) expect((await sharp(join(r.folder, f)).metadata()).width).toBe(160);
  }, 60_000);

  it('applies the chain in order: rotate then resize by percent, flip, auto-orient, convert', async () => {
    const src = join(inputs, 'p0.jpg');
    const r = await batch(
      [
        { input: src, output: 'rotated-half.png', format: 'png' },
        { input: join(inputs, 'rotated.jpg'), output: 'oriented.png', format: 'png' },
      ],
      [
        { type: 'autoOrient' },
        { type: 'rotate', degrees: 90 },
        { type: 'resize', mode: 'exact', unit: 'percent', width: 50, height: 50, enlarge: false },
        { type: 'flip', axis: 'vertical' },
      ],
    );
    expect(r.finished.done).toBe(2);
    const a = await raw(join(r.folder, 'rotated-half.png'));
    // 320×240 turned a quarter (240×320), halved (120×160): red on top after the turn, bottom after the flip.
    expect([a.info.width, a.info.height]).toEqual([120, 160]);
    expect(px(a, 60, 150)[0]).toBeGreaterThan(180);
    expect(px(a, 60, 10)[2]).toBeGreaterThan(180);
    // Orientation 6 means the camera was turned: auto-orient stands it up (240 wide) before the rest.
    const b = await sharp(join(r.folder, 'oriented.png')).metadata();
    expect([b.width, b.height]).toEqual([160, 120]);
    const webp = await batch(
      [{ input: src, output: 'q.webp', format: 'webp' }],
      [{ type: 'convert', format: 'webp', quality: 40, lossless: false }],
    );
    expect((await sharp(join(webp.folder, 'q.webp')).metadata()).format).toBe('webp');
  }, 60_000);

  it('keeps EXIF without the GPS position by default; Strip Metadata removes it all', async () => {
    const src = join(inputs, 'p0.jpg');
    const kept = await batch([{ input: src, output: 'kept.jpg', format: 'jpeg' }], []);
    const meta = await sharp(join(kept.folder, 'kept.jpg')).metadata();
    expect(meta.exif?.toString('latin1')).toContain('Acme');
    expect(meta.exif?.toString('latin1')).not.toMatch(/GPS/);
    const stripped = await batch(
      [{ input: src, output: 'bare.jpg', format: 'jpeg' }],
      [{ type: 'stripMetadata' }],
    );
    expect((await sharp(join(stripped.folder, 'bare.jpg')).metadata()).exif).toBeUndefined();
  }, 60_000);

  it('draws text and image watermarks where they are asked for', async () => {
    const mark = join(root, 'mark.png');
    await sharp({
      create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 1 } },
    })
      .png()
      .toFile(mark);
    const r = await batch(
      [{ input: join(inputs, 'p0.jpg'), output: 'marked.png', format: 'png' }],
      [
        {
          type: 'watermarkImage',
          image: '00000000-0000-4000-8000-000000000001',
          scale: 0.25,
          opacity: 1,
          position: 'bottom-right',
        },
        {
          type: 'watermarkText',
          text: 'ÀB <&>',
          size: 0.2,
          color: [255, 255, 255],
          opacity: 1,
          position: 'top-left',
        },
      ],
      { watermarks: { '00000000-0000-4000-8000-000000000001': mark } },
    );
    expect(r.finished.done).toBe(1);
    const o = await raw(join(r.folder, 'marked.png'));
    // The green square (80 px: a quarter of 320) sits 2 % from the bottom-right corner.
    expect(px(o, 280, 200)).toEqual([0, 255, 0]);
    expect(px(o, 100, 120)[1]).toBeLessThan(80); // the photo elsewhere
    // White text near the top-left.
    let white = 0;
    for (let y = 0; y < 60; y++) for (let x = 0; x < 120; x++) if (px(o, x, y).every((v) => v > 200)) white++;
    expect(white).toBeGreaterThan(50);
  }, 60_000);

  it('refuses outputs outside the folder or through a link, and keeps going', async () => {
    const folder = join(root, 'out-guard');
    mkdirSync(folder);
    // Windows lets only privileged users make links; without one, that case cannot arise there.
    let linked = true;
    try {
      symlinkSync(join(root, 'elsewhere.png'), join(folder, 'link.png'));
    } catch {
      linked = false;
    }
    const r = await batch(
      [
        { input: join(inputs, 'p0.jpg'), output: '../escape.png', format: 'png' },
        { input: join(inputs, 'p1.jpg'), output: 'link.png', format: 'png' },
        { input: join(inputs, 'p2.jpg'), output: 'fine.png', format: 'png' },
      ],
      [],
      { folder },
    );
    expect(r.finished).toMatchObject(linked ? { done: 1, failed: 2 } : { done: 2, failed: 1 });
    expect(r.files).toEqual(['fine.png', 'link.png']);
    expect(readdirSync(root)).not.toContain('escape.png');
    expect(readdirSync(root)).not.toContain('elsewhere.png');
  }, 60_000);

  it('writes through a folder reached by a link (macOS’s /var is /private/var)', async () => {
    const real = join(root, 'out-real');
    mkdirSync(real);
    const via = join(root, 'out-via-link');
    try {
      symlinkSync(real, via, 'dir');
    } catch {
      return; // Windows without the privilege to make links: no such folder can be chosen there
    }
    const r = await batch([{ input: join(inputs, 'p0.jpg'), output: 'through.png', format: 'png' }], [], {
      folder: via,
    });
    expect(r.finished).toMatchObject({ done: 1, failed: 0 });
    expect(readdirSync(real)).toEqual(['through.png']);
  }, 60_000);

  it('FR-BAT-05: Remove Background keeps what the model keeps, as transparency, after the other actions', async () => {
    const asked: Array<{ model: string; size: number; bytes: number; leftRed: boolean }> = [];
    // A stand-in for the Batch window's model: keeps the left half of its input (the red side).
    const segment: Segment = async (model, size, rgb) => {
      asked.push({ model, size, bytes: rgb.byteLength, leftRed: rgb[0]! > 150 && rgb[2]! < 100 });
      const mask = new Uint8Array(size * size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size / 2; x++) mask[y * size + x] = 255;
      return mask;
    };
    const { events, folder } = await batch(
      [{ input: join(inputs, 'p0.jpg'), output: 'cut.png', format: 'png' }],
      [
        { type: 'flip', axis: 'horizontal' },
        { type: 'removeBackground', model: 'u2netp' },
      ],
      { segment },
    );
    expect(events.at(-1)).toMatchObject({ finished: { done: 1, failed: 0 } });
    // The model saw the image after the flip, sized to its input (320 × 320 RGB for U²-Net small).
    expect(asked).toEqual([{ model: 'u2netp', size: 320, bytes: 320 * 320 * 3, leftRed: false }]);
    const { data, info } = await sharp(join(folder, 'cut.png')).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([320, 240, 4]);
    const px = (x: number, y: number) => [...data.subarray((y * 320 + x) * 4, (y * 320 + x) * 4 + 4)];
    expect(px(40, 120)[3]).toBe(255); // kept: the left half (blue after the flip)
    expect(px(40, 120)[2]).toBeGreaterThan(150);
    expect(px(280, 120)[3]).toBe(0); // removed
  });

  it('FR-BAT-05: without the Batch window, or when the model fails, the file fails and the rest go on', async () => {
    const none = await batch(
      [{ input: join(inputs, 'p1.jpg'), output: 'a.png', format: 'png' }],
      [{ type: 'removeBackground', model: 'isnet' }],
    );
    expect(none.events.at(-1)).toMatchObject({ finished: { done: 0, failed: 1 } });
    let calls = 0;
    const flaky: Segment = async (_model, size) => {
      if (calls++ === 0) throw new Error('The model could not run.');
      return new Uint8Array(size * size).fill(255);
    };
    const some = await batch(
      [
        { input: join(inputs, 'p2.jpg'), output: 'a.png', format: 'png' },
        { input: join(inputs, 'p3.jpg'), output: 'b.png', format: 'png' },
      ],
      [{ type: 'removeBackground', model: 'isnet' }],
      { segment: flaky, concurrency: 1 },
    );
    expect(some.events.at(-1)).toMatchObject({ finished: { done: 1, failed: 1 } });
    expect(some.events.find((e) => 'status' in e && e.status === 'failed')).toMatchObject({
      message: 'The model could not run.',
    });
    // A mask of the wrong size is refused.
    const wrong = await batch(
      [{ input: join(inputs, 'p4.jpg'), output: 'c.png', format: 'png' }],
      [{ type: 'removeBackground', model: 'isnet' }],
      { segment: async () => new Uint8Array(10) },
    );
    expect(wrong.events.at(-1)).toMatchObject({ finished: { done: 0, failed: 1 } });
  });

  it('FR-BAT-04: throughput is at least 80 % of plain sharp doing the same work', async () => {
    // Photo-sized inputs (2400 × 1800, 4.3 MP), so the comparison has the per-file costs a real batch has.
    const big = join(root, 'big');
    mkdirSync(big);
    const names = Array.from({ length: 12 }, (_, i) => `b${i}.jpg`);
    await Promise.all(
      names.map((n, i) =>
        sharp({
          create: {
            width: 2400,
            height: 1800,
            channels: 3,
            background: { r: 128, g: 128, b: 128 },
            noise: { type: 'gaussian', mean: 120 + i, sigma: 40 },
          },
        })
          .jpeg({ quality: 90 })
          .toFile(join(big, n)),
      ),
    );
    const concurrency = Math.max(1, Math.min(4, cpus().length - 1));
    const plain = async () => {
      const folder = join(root, `plain-${++seq}`);
      mkdirSync(folder);
      const started = performance.now();
      let next = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          for (let i = next++; i < names.length; i = next++)
            await sharp(join(big, names[i]!))
              .resize(1200, 1200, { fit: 'inside', kernel: 'lanczos3' })
              .jpeg({ quality: 85, mozjpeg: true })
              .withIccProfile('srgb')
              .toFile(join(folder, names[i]!));
        }),
      );
      return performance.now() - started;
    };
    const ours = async () =>
      (
        await batch(
          names.map((n) => ({ input: join(big, n), output: n, format: 'jpeg' as const })),
          [{ type: 'resize', mode: 'fit', unit: 'px', width: 1200, height: 1200, enlarge: false }],
          { concurrency },
        )
      ).finished.ms;
    // Best of three each, interleaved, so a busy machine affects both alike.
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 3; i++) {
      a.push(await plain());
      b.push(await ours());
    }
    expect(Math.min(...a) / Math.min(...b)).toBeGreaterThanOrEqual(0.8);
  }, 120_000);

  it('converts 16-bit images with a colour profile to sRGB, turned upright (docs/09 §2)', async () => {
    writeFileSync(join(inputs, 'deep.tif'), flatTiff([200, 100, 50], 16, WIDE_RGB));
    writeFileSync(join(inputs, 'deep-grey.tif'), flatTiff([100], 16, GREY));
    const wide = Buffer.concat(
      Array.from({ length: 6 * 4 }, () => Buffer.from([200, 200, 100, 100, 50, 50])),
    );
    writeFileSync(
      join(inputs, 'deep.png'),
      png(16, 2, { width: 6, height: 4, pixels: wide, extra: [iccp(WIDE_RGB)] }),
    );
    const names = ['deep.tif', 'deep-grey.tif', 'deep.png'];
    const items = names.map((n) => ({ input: join(inputs, n), output: `${n}.png`, format: 'png' as const }));
    const r = await batch(items, [{ type: 'autoOrient' }]);
    expect(r.finished).toMatchObject({ done: 3, failed: 0 });
    // The colours by hand, as in decode.test.ts; sharp alone left Display P3 values (212, 108, 58).
    for (const [name, want] of [
      ['deep.tif.png', [227, 100, 42]],
      ['deep-grey.tif.png', [119, 119, 119]],
      ['deep.png.png', [227, 100, 42]],
    ] as const)
      expect(px(await raw(join(r.folder, name)), 2, 2), name).toEqual(want);
  });

  it('refuses a file that is not one of the supported formats, whatever its name (ADR-0013)', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>';
    writeFileSync(join(inputs, 'drawing.png'), svg);
    const r = await batch([{ input: join(inputs, 'drawing.png'), output: 'a.png', format: 'png' }], []);
    expect(r.finished).toMatchObject({ done: 0, failed: 1 });
    expect(r.events).toContainEqual(
      expect.objectContaining({ status: 'failed', message: 'This file is not a supported image.' }),
    );
    expect(r.files).toEqual([]);
  });
});
