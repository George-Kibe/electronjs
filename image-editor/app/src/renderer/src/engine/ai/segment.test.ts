import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ort from 'onnxruntime-web';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { modelInfo, type ModelInfo } from '@shared/models';
import { TILE_SIZE, TileGrid } from '../tiles/tile';
import { iou, maskPixels, maskTiles, probabilities, rgbInput, sampleInput } from './segment';

const APP = join(import.meta.dirname, '../../../../..');
const FIXTURES = join(APP, 'test/fixtures/ai');
const modelFile = (m: ModelInfo) => join(APP, 'test/fixtures/models/.cache', `${m.sha256}.onnx`);

async function photo(name: string) {
  const { data, info } = await sharp(readFileSync(join(FIXTURES, `${name}.jpg`)))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { grid: TileGrid.fromRgba(info.width, info.height, data), width: info.width, height: info.height };
}

describe('segmentation maths (FR-AI-01/02)', () => {
  const spec: ModelInfo['input'] = { size: 4, scale: 'unit', mean: [0, 0, 0], std: [1, 1, 1] };

  it('samples the canvas down by averaging, planar RGB, normalised', () => {
    // An 8×8 canvas: left half red, right half blue.
    const rgba = new Uint8Array(8 * 8 * 4);
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) rgba.set(x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 8 + x) * 4);
    const grid = TileGrid.fromRgba(8, 8, rgba);
    const x = sampleInput((k) => grid.get(k)?.data, 8, 8, spec);
    expect([...x.subarray(0, 4)]).toEqual([1, 1, 0, 0]); // R plane, first row
    expect([...x.subarray(32, 36)]).toEqual([0, 0, 1, 1]); // B plane, first row
    const norm = sampleInput((k) => grid.get(k)?.data, 8, 8, {
      ...spec,
      mean: [0.5, 0.5, 0.5],
      std: [0.5, 0.5, 0.5],
    });
    expect(norm[0]).toBeCloseTo(1);
    expect(norm[16]).toBeCloseTo(-1); // G plane is 0 → (0 − 0.5) / 0.5
    // 'max' scales by the brightest value (U²-Net): a dim image still spans 0..1.
    const dim = TileGrid.filled(8, 8, [100, 50, 0, 255]);
    const m = sampleInput((k) => dim.get(k)?.data, 8, 8, { ...spec, scale: 'max' });
    expect(m[0]).toBeCloseTo(1);
    expect(m[16]).toBeCloseTo(0.5);
  });

  it('takes an image already at the model size (batch, FR-BAT-05) and normalises it like sampleInput', () => {
    // 2 × 2 RGB, interleaved → planar, both scalings.
    const rgb = new Uint8Array([200, 0, 100, 0, 0, 0, 0, 0, 0, 100, 50, 25]);
    const max = rgbInput(rgb, { size: 2, scale: 'max', mean: [0, 0, 0], std: [1, 1, 1] });
    expect([...max]).toEqual([1, 0, 0, 0.5, 0, 0, 0, 0.25, 0.5, 0, 0, 0.125]);
    const by255 = rgbInput(rgb, { size: 2, scale: 'unit', mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] });
    expect(by255[0]).toBeCloseTo((200 / 255 - 0.5) / 0.5, 6);
    // The same as sampleInput on a canvas that is already the model's size.
    const tile = new Uint8Array(256 * 256 * 4);
    const pix = [
      [0, 0, 200, 0, 100],
      [1, 0, 0, 0, 0],
      [0, 1, 0, 0, 0],
      [1, 1, 100, 50, 25],
    ];
    for (const [x, y, r, g, b] of pix) tile.set([r!, g!, b!, 255], (y! * 256 + x!) * 4);
    const fromCanvas = sampleInput(() => tile, 2, 2, {
      size: 2,
      scale: 'max',
      mean: [0, 0, 0],
      std: [1, 1, 1],
    });
    expect([...fromCanvas]).toEqual([...max]);
    expect(() =>
      rgbInput(new Uint8Array(5), { size: 2, scale: 'max', mean: [0, 0, 0], std: [1, 1, 1] }),
    ).toThrow();
  });

  it('turns logits into probabilities and stretches them to 0..1', () => {
    const p = probabilities(new Float32Array([-10, 0, 10]), 'logits');
    expect(p[0]).toBeCloseTo(0, 3);
    expect(p[1]).toBeCloseTo(0.5, 2);
    expect(p[2]).toBeCloseTo(1, 3);
    expect(
      [...probabilities(new Float32Array([0.2, 0.4, 0.6]), 'probability')].map((v) => +v.toFixed(3)),
    ).toEqual([0, 0.5, 1]);
    expect([...probabilities(new Float32Array([0.9, 0.9]), 'probability')]).toEqual([1, 1]);
  });

  it('samples the probabilities back over the canvas as mask or selection tiles; empty tiles are left out', () => {
    // 2×2 probabilities: only the top-left is the subject.
    const p = new Float32Array([1, 0, 0, 0]);
    const w = 600;
    const h = 300;
    const mask = new Map(maskTiles(p, 2, w, h, 'mask'));
    expect([...mask.keys()]).toEqual(['0,0', '1,0']); // the right third is all hidden
    expect(mask.get('0,0')![(10 * TILE_SIZE + 10) * 4 + 3]).toBe(255);
    expect(mask.get('0,0')![(10 * TILE_SIZE + 10) * 4]).toBe(0); // RGB 0, coverage in alpha
    const sel = new Map(maskTiles(p, 2, w, h, 'selection'));
    expect(sel.get('0,0')!.length).toBe(TILE_SIZE * TILE_SIZE);
    expect(sel.get('0,0')![10 * TILE_SIZE + 10]).toBe(255);
    expect(sel.has('0,1')).toBe(false); // the bottom tile row is all hidden: left out
    expect(iou([0, 255, 255, 0], [0, 255, 0, 0])).toBe(0.5);
  });
});

describe('T-AI-01: Remove background on 5 fixture photos, mask IoU ≥ 0.9 vs the reference mattes (WASM)', () => {
  // The reference mattes are BiRefNet's (test/fixtures/ai/README.md); both models are held to them.
  const sessions = new Map<string, Promise<ort.InferenceSession>>();
  const sessionOf = (m: ModelInfo) => {
    let s = sessions.get(m.id);
    if (!s)
      sessions.set(
        m.id,
        (s = ort.InferenceSession.create(readFileSync(modelFile(m)), { executionProviders: ['wasm'] })),
      );
    return s;
  };
  const cases = (['isnet', 'u2netp'] as const).flatMap((id) =>
    ['black-dog', 'blonde-dog', 'cat', 'mug', 'teapot'].map((name) => [id, name] as const),
  );
  it.each(cases)(
    '%s: %s',
    async (id, name) => {
      const m = modelInfo(id);
      expect(existsSync(modelFile(m)), `run \`node test/fixtures/models/fetch.mjs ${id}\` first`).toBe(true);
      const session = await sessionOf(m);
      const { grid, width, height } = await photo(name);
      const input = sampleInput((k) => grid.get(k)?.data, width, height, m.input);
      const size = m.input.size;
      const out = await session.run({
        [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, size, size]),
      });
      const p = probabilities(out[session.outputNames[0]!]!.data as Float32Array, m.output);
      const mask = maskPixels(p, size, width, height);
      const reference = await sharp(readFileSync(join(FIXTURES, `${name}.mask.png`)))
        .extractChannel(0)
        .raw()
        .toBuffer();
      expect(iou(mask, reference)).toBeGreaterThanOrEqual(0.9);
    },
    120_000,
  );
});
