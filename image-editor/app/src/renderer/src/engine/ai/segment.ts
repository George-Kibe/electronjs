import type { ModelInfo } from '@shared/models';
import { TILE_SIZE, tileKey, tileKeysInRect, type TileKey } from '../tiles/tile';

/**
 * Subject segmentation (FR-AI-01/02, ADR-0006), the model-independent parts: the image sampled down to the
 * model's square input (normalised per channel), and its output (a probability per input pixel) sampled back
 * up over the canvas as mask or selection tiles. Pre- and post-processing follow rembg's sessions for the same
 * models. Pure, so the AI worker and the tests share it; running the model is the caller's (onnxruntime-web).
 */
export type Composite = (key: TileKey) => Uint8Array | Uint8ClampedArray | undefined;

/**
 * The canvas (width × height) resized to `size` × `size` (stretched, as the models were trained), RGB in
 * planar (NCHW) float32, scaled and normalised as the model expects. Each input pixel averages the canvas
 * pixels it covers (a box filter, so large images are not aliased); smaller canvases are sampled nearest.
 */
export function sampleInput(
  composite: Composite,
  width: number,
  height: number,
  input: ModelInfo['input'],
): Float32Array {
  const S = input.size;
  const plane = S * S;
  const out = new Float32Array(3 * plane);
  // Column ranges are the same for every row.
  const xs = Array.from({ length: S }, (_, o) => {
    const a = Math.floor((o * width) / S);
    return [a, Math.max(a + 1, Math.floor(((o + 1) * width) / S))] as const;
  });
  let tileRow = -1;
  const row = new Map<number, Uint8Array | Uint8ClampedArray | undefined>();
  const pixel = (x: number, y: number, c: number) => {
    const ty = Math.floor(y / TILE_SIZE);
    if (ty !== tileRow) {
      tileRow = ty;
      row.clear();
    }
    const tx = Math.floor(x / TILE_SIZE);
    let t = row.get(tx);
    if (!row.has(tx)) row.set(tx, (t = composite(tileKey(tx, ty))));
    return t ? t[((y - ty * TILE_SIZE) * TILE_SIZE + (x - tx * TILE_SIZE)) * 4 + c]! : 0;
  };
  let max = 0;
  for (let oy = 0; oy < S; oy++) {
    const y0 = Math.floor((oy * height) / S);
    const y1 = Math.max(y0 + 1, Math.floor(((oy + 1) * height) / S));
    for (let ox = 0; ox < S; ox++) {
      const [x0, x1] = xs[ox]!;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          r += pixel(x, y, 0);
          g += pixel(x, y, 1);
          b += pixel(x, y, 2);
        }
      const n = (y1 - y0) * (x1 - x0);
      const i = oy * S + ox;
      out[i] = r / n;
      out[plane + i] = g / n;
      out[2 * plane + i] = b / n;
      max = Math.max(max, out[i]!, out[plane + i]!, out[2 * plane + i]!);
    }
  }
  return normalise(out, max, input);
}

/** Planar RGB (0..255) scaled and normalised in place as the model expects. */
function normalise(out: Float32Array, max: number, input: ModelInfo['input']): Float32Array {
  const plane = input.size * input.size;
  // U²-Net divides by the image's brightest value (rembg), BiRefNet by 255 (its preprocessor).
  const scale = input.scale === 'max' ? (max > 0 ? max : 1) : 255;
  for (let c = 0; c < 3; c++)
    for (let i = c * plane; i < (c + 1) * plane; i++)
      out[i] = (out[i]! / scale - input.mean[c]!) / input.std[c]!;
  return out;
}

/**
 * The model's input from an image already at its size (batch Remove Background, FR-BAT-05: codec-host
 * resized it): interleaved RGB, size × size, to planar float32, normalised as sampleInput does.
 */
export function rgbInput(rgb: Uint8Array, input: ModelInfo['input']): Float32Array {
  const plane = input.size * input.size;
  if (rgb.byteLength !== plane * 3) throw new RangeError('The image is not the size the model takes.');
  const out = new Float32Array(3 * plane);
  let max = 0;
  for (let i = 0; i < plane; i++)
    for (let c = 0; c < 3; c++) {
      const v = rgb[i * 3 + c]!;
      out[c * plane + i] = v;
      if (v > max) max = v;
    }
  return normalise(out, max, input);
}

/** The model's raw output as a probability per input pixel, stretched to 0..1 (as rembg does). */
export function probabilities(raw: Float32Array, kind: ModelInfo['output']): Float32Array {
  const p = kind === 'logits' ? raw.map((v) => 1 / (1 + Math.exp(-v))) : Float32Array.from(raw);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of p) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const range = hi - lo;
  if (!(range > 1e-6)) return p.fill(hi >= 0.5 ? 1 : 0);
  for (let i = 0; i < p.length; i++) p[i] = (p[i]! - lo) / range;
  return p;
}

/** Bilinear sample of the S × S probabilities at canvas pixel (x, y) of a width × height canvas, 0..255. */
function at(p: Float32Array, S: number, width: number, height: number, x: number, y: number): number {
  const fx = Math.min(S - 1, Math.max(0, ((x + 0.5) * S) / width - 0.5));
  const fy = Math.min(S - 1, Math.max(0, ((y + 0.5) * S) / height - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(S - 1, x0 + 1);
  const y1 = Math.min(S - 1, y0 + 1);
  const ax = fx - x0;
  const ay = fy - y0;
  const top = p[y0 * S + x0]! * (1 - ax) + p[y0 * S + x1]! * ax;
  const bottom = p[y1 * S + x0]! * (1 - ax) + p[y1 * S + x1]! * ax;
  return Math.round((top * (1 - ay) + bottom * ay) * 255);
}

/**
 * The probabilities over the canvas as tiles: RGBA layer-mask tiles (coverage in alpha, docs/05 LayerMask) or
 * one-byte selection tiles. Tiles that would be all hidden are left out (the mask's background is 0).
 */
export function maskTiles(
  p: Float32Array,
  S: number,
  width: number,
  height: number,
  kind: 'mask' | 'selection',
): Array<[TileKey, Uint8Array]> {
  const out: Array<[TileKey, Uint8Array]> = [];
  const step = kind === 'mask' ? 4 : 1;
  for (const key of tileKeysInRect(0, 0, width, height)) {
    const [tx, ty] = key.split(',').map(Number) as [number, number];
    const t = new Uint8Array(TILE_SIZE * TILE_SIZE * step);
    let any = false;
    for (let py = 0; py < TILE_SIZE; py++) {
      const y = ty * TILE_SIZE + py;
      if (y >= height) break;
      for (let px = 0; px < TILE_SIZE; px++) {
        const x = tx * TILE_SIZE + px;
        if (x >= width) break;
        const v = at(p, S, width, height, x, y);
        if (v === 0) continue;
        t[(py * TILE_SIZE + px) * step + step - 1] = v;
        any = true;
      }
    }
    if (any) out.push([key, t]);
  }
  return out;
}

/** Intersection over union of two masks thresholded at 50 % (T-AI-01). */
export function iou(a: ArrayLike<number>, b: ArrayLike<number>, threshold = 128): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! >= threshold;
    const y = b[i]! >= threshold;
    if (x && y) inter++;
    if (x || y) union++;
  }
  return union === 0 ? 1 : inter / union;
}

/** The probabilities over a width × height image, row-major 0..255 (tests and small previews). */
export function maskPixels(p: Float32Array, S: number, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) out[y * width + x] = at(p, S, width, height, x, y);
  return out;
}
