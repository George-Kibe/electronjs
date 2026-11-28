import type { BlendMode, LayerStyles } from '../doc/document';
import { parseTileKey, TILE_SIZE, tileKeysInRect, type TileKey } from '../tiles/tile';

/**
 * Layer styles (FR-LAY-07): the drop shadow, outer glow and stroke of a layer, computed from its alpha
 * (after its mask) as straight RGBA tiles of the effect's colour, one set per effect. The compositor draws
 * them as passes of the layer (shadow and glow beneath it, the stroke on top, each with its own blend mode
 * and opacity). Pure, so the ops worker, the export flatten and the tests run the same code.
 *
 * Strokes and spread use an exact Euclidean distance transform; softness is a three-pass box blur that
 * approximates a Gaussian of sigma = size / 3 (the effect fades out over about `size` px).
 */
export type EffectTiles = Map<TileKey, Uint8Array>;
export type LayerEffects = { shadow?: EffectTiles; glow?: EffectTiles; stroke?: EffectTiles };

type AlphaMask = { tile: (key: TileKey) => Uint8Array | Uint8ClampedArray | undefined; background: number };

const INF = 1e20;

/**
 * How much of a pixel lies within `width` px of the shape's edge, given its centre-to-centre distance `d`
 * to the nearest pixel across the edge (the edge is half a pixel from that one, so the pixel spans
 * [d − 1, d] from the edge).
 */
const cover = (width: number, d: number) => Math.min(1, Math.max(0, width + 1 - d));

/**
 * How far beyond the layer's pixels its effects spread, in px: the area they are computed over. The drop
 * shadow's offset is not part of it (it is applied when the tiles are written).
 */
export function effectReach(styles: LayerStyles): number {
  let r = 0;
  const s = styles.dropShadow;
  if (s?.enabled) r = Math.max(r, s.size * 1.5);
  const g = styles.outerGlow;
  if (g?.enabled) r = Math.max(r, g.size * 1.5);
  const k = styles.stroke;
  if (k?.enabled) r = Math.max(r, k.size);
  return Math.ceil(r) + 2;
}

/** 1D squared distance transform of f (Felzenszwalb & Huttenlocher), into d. */
function dt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    d[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
  }
}

/** Distance (px) from every pixel to the nearest pixel where `feature` is true; 0 on them. */
export function distanceTo(feature: (i: number) => boolean, w: number, h: number): Float32Array {
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = feature(i) ? 0 : INF;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x]!;
    dt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x]!;
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x]!;
    dt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y]!;
  }
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(grid[i]!);
  return out;
}

/** Box widths of three passes approximating a Gaussian of `sigma` (W. Jarosz). */
function boxes(sigma: number): number[] {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4));
  return [0, 1, 2].map((i) => (i < m ? wl : wl + 2));
}

/** Blurs `a` (w × h) in place with three box passes each way (edges count as 0). */
export function blurField(a: Float32Array, w: number, h: number, sigma: number): void {
  if (sigma < 0.3) return;
  const tmp = new Float32Array(Math.max(w, h));
  const pass = (len: number, at: (i: number) => number, r: number) => {
    let sum = 0;
    for (let i = -r; i <= r; i++) if (i >= 0 && i < len) sum += a[at(i)]!;
    for (let i = 0; i < len; i++) {
      tmp[i] = sum / (2 * r + 1);
      const add = i + r + 1;
      const sub = i - r;
      if (add < len) sum += a[at(add)]!;
      if (sub >= 0) sum -= a[at(sub)]!;
    }
    for (let i = 0; i < len; i++) a[at(i)] = tmp[i]!;
  };
  for (const width of boxes(sigma)) {
    const r = (width - 1) >> 1;
    if (r <= 0) continue;
    for (let y = 0; y < h; y++) pass(w, (x) => y * w + x, r);
    for (let x = 0; x < w; x++) pass(h, (y) => y * w + x, r);
  }
}

/**
 * The layer's effects. `tiles`: its straight RGBA tiles; `mask`: its enabled mask (alpha), or null.
 */
export function computeEffects(
  tiles: ReadonlyMap<TileKey, Uint8Array | Uint8ClampedArray>,
  mask: AlphaMask | null,
  styles: LayerStyles,
): LayerEffects {
  // The pixels' bounds, grown by how far the effects reach.
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (const [key, t] of tiles) {
    const [tx, ty] = parseTileKey(key);
    for (let i = 3; i < t.length; i += 4)
      if (t[i] !== 0) {
        bx0 = Math.min(bx0, tx * TILE_SIZE);
        by0 = Math.min(by0, ty * TILE_SIZE);
        bx1 = Math.max(bx1, (tx + 1) * TILE_SIZE);
        by1 = Math.max(by1, (ty + 1) * TILE_SIZE);
        break;
      }
  }
  if (bx0 === Infinity) return {};
  const reach = effectReach(styles);
  const x0 = bx0 - reach;
  const y0 = by0 - reach;
  const w = bx1 - bx0 + 2 * reach;
  const h = by1 - by0 + 2 * reach;
  const alpha = new Float32Array(w * h);
  for (const [key, t] of tiles) {
    const [tx, ty] = parseTileKey(key);
    const m = mask?.tile(key);
    const mb = mask ? mask.background / 255 : 1;
    for (let py = 0; py < TILE_SIZE; py++) {
      const y = ty * TILE_SIZE + py - y0;
      for (let px = 0; px < TILE_SIZE; px++) {
        const i = (py * TILE_SIZE + px) * 4;
        const a = t[i + 3]!;
        if (a === 0) continue;
        const k = m ? m[i + 3]! / 255 : mb;
        alpha[y * w + tx * TILE_SIZE + px - x0] = (a / 255) * k;
      }
    }
  }

  let outside: Float32Array | null = null;
  let inside: Float32Array | null = null;
  const distOut = () => (outside ??= distanceTo((i) => alpha[i]! >= 0.5, w, h));
  const distIn = () => (inside ??= distanceTo((i) => alpha[i]! < 0.5, w, h));

  /** The shape grown by `grow` px (anti-aliased), then blurred by `sigma`. */
  const soft = (grow: number, sigma: number): Float32Array => {
    const f = new Float32Array(alpha);
    if (grow > 0) {
      const d = distOut();
      for (let i = 0; i < f.length; i++) f[i] = Math.max(f[i]!, cover(grow, d[i]!));
    }
    blurField(f, w, h, sigma);
    return f;
  };

  const tilesOf = (field: Float32Array, color: [number, number, number], dx = 0, dy = 0): EffectTiles => {
    const out: EffectTiles = new Map();
    for (const key of tileKeysInRect(x0 + dx, y0 + dy, x0 + dx + w, y0 + dy + h)) {
      const [tx, ty] = parseTileKey(key);
      let data: Uint8Array | null = null;
      for (let py = 0; py < TILE_SIZE; py++) {
        const fy = ty * TILE_SIZE + py - y0 - dy;
        if (fy < 0 || fy >= h) continue;
        for (let px = 0; px < TILE_SIZE; px++) {
          const fx = tx * TILE_SIZE + px - x0 - dx;
          if (fx < 0 || fx >= w) continue;
          const a = Math.round(field[fy * w + fx]! * 255);
          if (a <= 0) continue;
          data ??= new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
          const i = (py * TILE_SIZE + px) * 4;
          data[i] = color[0];
          data[i + 1] = color[1];
          data[i + 2] = color[2];
          data[i + 3] = Math.min(255, a);
        }
      }
      if (data) out.set(key, data);
    }
    return out;
  };

  const result: LayerEffects = {};
  const s = styles.dropShadow;
  if (s?.enabled && s.opacity > 0) {
    const rad = (s.angle * Math.PI) / 180;
    // The light comes from `angle`: the shadow falls the other way (y grows downwards).
    const dx = Math.round(-Math.cos(rad) * s.distance);
    const dy = Math.round(Math.sin(rad) * s.distance);
    result.shadow = tilesOf(soft(s.spread * s.size, ((1 - s.spread) * s.size) / 3), s.color, dx, dy);
  }
  const g = styles.outerGlow;
  if (g?.enabled && g.opacity > 0)
    result.glow = tilesOf(soft(g.spread * g.size, ((1 - g.spread) * g.size) / 3), g.color);
  const k = styles.stroke;
  if (k?.enabled && k.opacity > 0 && k.size > 0) {
    const field = new Float32Array(w * h);
    const out = k.position === 'inside' ? 0 : k.position === 'center' ? k.size / 2 : k.size;
    const inn = k.position === 'outside' ? 0 : k.position === 'center' ? k.size / 2 : k.size;
    const dOut = out > 0 ? distOut() : null;
    const dIn = inn > 0 ? distIn() : null;
    for (let i = 0; i < field.length; i++) {
      const a = alpha[i]!;
      let c = 0;
      // Outside: the ring around the shape, fading into its anti-aliased edge.
      if (dOut) c += cover(out, dOut[i]!) * (1 - a);
      if (dIn) c += cover(inn, dIn[i]!) * a;
      field[i] = Math.min(1, c);
    }
    result.stroke = tilesOf(field, k.color);
  }
  return result;
}

/** The effects as drawing passes, with each one's opacity and blend mode: shadow and glow below, stroke above. */
export function effectPasses<T>(
  fx: { shadow?: T; glow?: T; stroke?: T },
  styles: LayerStyles,
): {
  below: Array<{ tiles: T; opacity: number; blendMode: BlendMode }>;
  above: Array<{ tiles: T; opacity: number; blendMode: BlendMode }>;
} | null {
  const pass = (
    tiles: T | undefined,
    e: { enabled: boolean; opacity: number; blendMode: BlendMode } | undefined,
  ) => (tiles && e?.enabled && e.opacity > 0 ? [{ tiles, opacity: e.opacity, blendMode: e.blendMode }] : []);
  const below = [...pass(fx.shadow, styles.dropShadow), ...pass(fx.glow, styles.outerGlow)];
  const above = pass(fx.stroke, styles.stroke);
  return below.length || above.length ? { below, above } : null;
}

/** Each effect's settings when it is first switched on (Photoshop's defaults, a black stroke). */
export const DEFAULT_EFFECTS: Required<LayerStyles> = {
  dropShadow: {
    enabled: true,
    color: [0, 0, 0],
    opacity: 0.75,
    blendMode: 'multiply',
    angle: 120,
    distance: 5,
    spread: 0,
    size: 5,
  },
  outerGlow: {
    enabled: true,
    color: [255, 255, 190],
    opacity: 0.75,
    blendMode: 'screen',
    spread: 0,
    size: 5,
  },
  stroke: { enabled: true, color: [0, 0, 0], opacity: 1, blendMode: 'normal', size: 3, position: 'outside' },
};

export const EFFECT_LABELS: Record<keyof Required<LayerStyles>, string> = {
  dropShadow: 'Drop Shadow',
  outerGlow: 'Outer Glow',
  stroke: 'Stroke',
};
