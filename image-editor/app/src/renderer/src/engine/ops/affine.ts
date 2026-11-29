import { createTile, TILE_SIZE, tileKey, TileGrid } from '../tiles/tile';
import { contentBounds, type TileRange } from './canvas';
import { cubic } from './resample';

/**
 * Free Transform's commit (FR-TRF-04, docs/02 §5.6): re-rasterizes a layer under an affine matrix with
 * bicubic sampling in premultiplied alpha. When the transform shrinks the image, the kernel widens by the
 * inverse scale along each source axis (with normalised weights), so reductions do not alias. Runs in the ops
 * worker; pure, so tests run the same code.
 */

/** x' = a·x + c·y + e, y' = b·x + d·y + f (the canvas / DOMMatrix convention). */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** `outer` after `inner`. */
export function multiply(outer: Affine, inner: Affine): Affine {
  const [a, b, c, d, e, f] = outer;
  const [A, B, C, D, E, F] = inner;
  return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}

export function invert(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) throw new RangeError('The transform is flat (zero area)');
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function isIdentity(m: Affine): boolean {
  return m.every((v, i) => Math.abs(v - IDENTITY[i]!) < 1e-9);
}

/**
 * A projective transform (Distort and Perspective, FR-TRF-05): row-major 3 × 3, x' = (h0·x + h1·y + h2) / w,
 * y' = (h3·x + h4·y + h5) / w, w = h6·x + h7·y + h8. An Affine is the case h6 = h7 = 0, h8 = 1.
 */
export type Homography = readonly [number, number, number, number, number, number, number, number, number];
export type Transform2D = Affine | Homography;

export function toHomography(m: Transform2D): Homography {
  if (m.length === 9) return m as Homography;
  const [a, b, c, d, e, f] = m as Affine;
  return [a, c, e, b, d, f, 0, 0, 1];
}

/** The affine part, when the transform has no perspective (null otherwise). */
export function asAffine(m: Transform2D): Affine | null {
  if (m.length === 6) return m as Affine;
  const h = m as Homography;
  if (Math.abs(h[6]) > 1e-12 || Math.abs(h[7]) > 1e-12) return null;
  const k = h[8];
  return [h[0] / k, h[3] / k, h[1] / k, h[4] / k, h[2] / k, h[5] / k];
}

export function applyH(h: Homography, x: number, y: number): [number, number] {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

export function invertH(h: Homography): Homography {
  const [a, b, c, d, e, f, g, i, j] = h;
  const A = e * j - f * i;
  const B = -(d * j - f * g);
  const C = d * i - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new RangeError('The transform is flat (zero area)');
  return [
    A / det,
    -(b * j - c * i) / det,
    (b * f - c * e) / det,
    B / det,
    (a * j - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * i - b * g) / det,
    (a * e - b * d) / det,
  ];
}

/** 3 × 3 product a · b (row-major). */
export function multiplyH(a: Homography, b: Homography): Homography {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      out[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  return out as unknown as Homography;
}

/** Moves the points' centroid to the origin and scales them to about unit size (and the matrix that does it). */
function normalising(points: ReadonlyArray<readonly [number, number]>): Homography {
  const cx = points.reduce((n, p) => n + p[0], 0) / points.length;
  const cy = points.reduce((n, p) => n + p[1], 0) / points.length;
  const r = points.reduce((n, p) => n + Math.hypot(p[0] - cx, p[1] - cy), 0) / points.length || 1;
  const k = 1 / r;
  return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
}

/**
 * The homography taking the four points `from` to the four points `to`: the 8-unknown linear system,
 * solved by Gaussian elimination with partial pivoting on points centred and scaled to unit size (so it
 * is well conditioned, and its last coefficient, w at the source's centre, is never 0). For a convex quad
 * w is then positive over the whole source, which the preview's clipping and the resampling rely on.
 * Throws for degenerate quads.
 */
export function homographyFromQuads(
  from: ReadonlyArray<readonly [number, number]>,
  to: ReadonlyArray<readonly [number, number]>,
): Homography {
  const nf = normalising(from);
  const nt = normalising(to);
  const rows: number[][] = [];
  for (let k = 0; k < 4; k++) {
    const [x, y] = applyH(nf, from[k]![0], from[k]![1]);
    const [u, v] = applyH(nt, to[k]![0], to[k]![1]);
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let pivot = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r]![c]!) > Math.abs(rows[pivot]![c]!)) pivot = r;
    if (Math.abs(rows[pivot]![c]!) < 1e-12) throw new RangeError('The corners do not make a usable shape');
    [rows[c], rows[pivot]] = [rows[pivot]!, rows[c]!];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = rows[r]![c]! / rows[c]![c]!;
      for (let q = c; q < 9; q++) rows[r]![q]! -= k * rows[c]![q]!;
    }
  }
  const x = rows.map((r, i) => r[8]! / r[i]!);
  const h: Homography = [x[0]!, x[1]!, x[2]!, x[3]!, x[4]!, x[5]!, x[6]!, x[7]!, 1];
  const m = multiplyH(invertH(nt), multiplyH(h, nf));
  // Scaled so that w = 1 at the source's centre (and so positive over a convex source).
  const [cx, cy] = [from.reduce((n, p) => n + p[0], 0) / 4, from.reduce((n, p) => n + p[1], 0) / 4];
  const w = m[6] * cx + m[7] * cy + m[8];
  return m.map((v) => v / w) as unknown as Homography;
}

/**
 * A flip or a 90° turn at 100 % moves pixels onto whole pixels when the offset is whole: rounding it keeps
 * them bit-exact instead of resampling by half a pixel. Other transforms are returned as they are.
 */
export function snapExact(m: Affine): Affine {
  const near = (v: number, t: number) => Math.abs(v - t) < 1e-9;
  const unit = (v: number) => near(Math.abs(v), 1);
  const straight =
    (unit(m[0]) && unit(m[3]) && near(m[1], 0) && near(m[2], 0)) ||
    (unit(m[1]) && unit(m[2]) && near(m[0], 0) && near(m[3], 0));
  if (!straight) return m;
  const r = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.round(v));
  return [r(m[0]), r(m[1]), r(m[2]), r(m[3]), Math.round(m[4]) || 0, Math.round(m[5]) || 0];
}

const N = TILE_SIZE;

/**
 * Alpha → 255 − alpha in every tile; tiles that become fully transparent are dropped. A reveal-all mask
 * (missing tile = opaque) becomes a grid where missing means transparent, which transforms correctly.
 */
export function invertAlpha(grid: TileGrid): TileGrid {
  const out = new TileGrid();
  for (const [key, tile] of grid.entries()) {
    const data = new Uint8ClampedArray(tile.data);
    let any = false;
    for (let i = 3; i < data.length; i += 4) {
      data[i] = 255 - data[i]!;
      if (data[i]) any = true;
    }
    if (any) out.set(key, createTile(data));
  }
  return out;
}

/** `top` over `bottom` (source-over, straight alpha); tiles only one of them has are shared. */
export function sourceOver(top: TileGrid, bottom: TileGrid): TileGrid {
  const out = new TileGrid();
  for (const [key, t] of bottom.entries()) out.set(key, t);
  for (const [key, t] of top.entries()) {
    const b = bottom.get(key);
    if (!b) {
      out.set(key, t);
      continue;
    }
    const data = new Uint8ClampedArray(b.data);
    const s = t.data;
    for (let i = 0; i < data.length; i += 4) {
      const at = s[i + 3]! / 255;
      if (at === 0) continue;
      const ab = (data[i + 3]! / 255) * (1 - at);
      const a = at + ab;
      for (let c = 0; c < 3; c++) data[i + c] = Math.round((s[i + c]! * at + data[i + c]! * ab) / a);
      data[i + 3] = Math.round(a * 255);
    }
    out.set(key, createTile(data));
  }
  return out;
}

/** Premultiplied float RGBA of one source pixel (0 outside tiles). */
function sampler(grid: TileGrid) {
  let lastKey = '';
  let last: Uint8ClampedArray | undefined;
  return (x: number, y: number, out: Float32Array): void => {
    const tx = Math.floor(x / N);
    const ty = Math.floor(y / N);
    const key = tileKey(tx, ty);
    if (key !== lastKey) {
      lastKey = key;
      last = grid.get(key)?.data;
    }
    if (!last) {
      out.fill(0);
      return;
    }
    const p = ((y - ty * N) * N + (x - tx * N)) * 4;
    const a = last[p + 3]! / 255;
    out[0] = (last[p]! / 255) * a;
    out[1] = (last[p + 1]! / 255) * a;
    out[2] = (last[p + 2]! / 255) * a;
    out[3] = a;
  };
}

/**
 * The grid transformed by `m` (source document px → destination document px), within `range`. With a
 * homography (Distort, Perspective) the source footprint of a destination pixel varies across the image:
 * the kernel widens by the local scale (the inverse map's Jacobian at that pixel), so the far side of a
 * perspective does not alias.
 */
/** How much a perspective may shrink the source under one destination pixel before the filter stops widening. */
const MAX_PERSPECTIVE_REDUCTION = 8;

export function affineGrid(
  grid: TileGrid,
  m: Transform2D,
  range: TileRange,
  onRow?: (done: number, total: number) => void,
): TileGrid {
  const out = new TileGrid();
  const tb = contentBounds([grid]);
  if (!tb) return out;
  const affine = asAffine(m);
  if (affine && isIdentity(affine)) {
    for (const [k, t] of grid.entries()) out.set(k, t);
    return out;
  }
  const H = toHomography(m);
  const inv = invertH(H);
  const projective = !affine;
  // How far one destination pixel reaches in the source along each source axis (> 1 = reduction); for
  // affine transforms the same everywhere.
  let fx = Math.max(1, Math.hypot(inv[0], inv[1]) / inv[8]);
  let fy = Math.max(1, Math.hypot(inv[3], inv[4]) / inv[8]);
  let rx = 2 * fx;
  let ry = 2 * fy;
  const corners = [
    applyH(H, tb.x0, tb.y0),
    applyH(H, tb.x1, tb.y0),
    applyH(H, tb.x0, tb.y1),
    applyH(H, tb.x1, tb.y1),
  ];
  const x0 = Math.max(range.tx0 * N, Math.floor(Math.min(...corners.map((c) => c[0]))) - 2);
  const y0 = Math.max(range.ty0 * N, Math.floor(Math.min(...corners.map((c) => c[1]))) - 2);
  const x1 = Math.min(range.tx1 * N, Math.ceil(Math.max(...corners.map((c) => c[0]))) + 2);
  const y1 = Math.min(range.ty1 * N, Math.ceil(Math.max(...corners.map((c) => c[1]))) + 2);
  if (x1 <= x0 || y1 <= y0) return out;
  const read = sampler(grid);
  const px = new Float32Array(4);
  const ty0 = Math.floor(y0 / N);
  const ty1 = Math.ceil(y1 / N);
  for (let ty = ty0; ty < ty1; ty++) {
    for (let tx = Math.floor(x0 / N); tx < Math.ceil(x1 / N); tx++) {
      const data = new Uint8ClampedArray(N * N * 4);
      let any = false;
      for (let ly = 0; ly < N; ly++) {
        for (let lx = 0; lx < N; lx++) {
          const dx = tx * N + lx + 0.5;
          const dy = ty * N + ly + 0.5;
          const w = inv[6] * dx + inv[7] * dy + inv[8];
          if (!(w > 0)) continue; // beyond the horizon of a perspective
          const sx = (inv[0] * dx + inv[1] * dy + inv[2]) / w;
          const sy = (inv[3] * dx + inv[4] * dy + inv[5]) / w;
          if (projective) {
            // The local scale: the inverse map's derivatives at this pixel. It grows without bound towards
            // the horizon, so it is capped: past that a pixel samples a wide area, not all of it.
            const sxw = Math.hypot((inv[0] - sx * inv[6]) / w, (inv[1] - sx * inv[7]) / w);
            const syw = Math.hypot((inv[3] - sy * inv[6]) / w, (inv[4] - sy * inv[7]) / w);
            fx = Math.min(MAX_PERSPECTIVE_REDUCTION, Math.max(1, sxw));
            fy = Math.min(MAX_PERSPECTIVE_REDUCTION, Math.max(1, syw));
            rx = 2 * fx;
            ry = 2 * fy;
          }
          const u = sx - 0.5;
          const v = sy - 0.5;
          if (u < tb.x0 - rx - 1 || u > tb.x1 + rx || v < tb.y0 - ry - 1 || v > tb.y1 + ry) continue;
          const i0 = Math.ceil(u - rx);
          const i1 = Math.floor(u + rx);
          const j0 = Math.ceil(v - ry);
          const j1 = Math.floor(v + ry);
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 0;
          let wsum = 0;
          for (let j = j0; j <= j1; j++) {
            const wy = cubic((v - j) / fy);
            if (wy === 0) continue;
            for (let i = i0; i <= i1; i++) {
              const w = cubic((u - i) / fx) * wy;
              if (w === 0) continue;
              wsum += w;
              if (i < tb.x0 || i >= tb.x1 || j < tb.y0 || j >= tb.y1) continue;
              read(i, j, px);
              r += px[0]! * w;
              g += px[1]! * w;
              b += px[2]! * w;
              a += px[3]! * w;
            }
          }
          if (wsum === 0 || a <= 0) continue;
          a /= wsum;
          if (a <= 1 / 510) continue;
          const o = (ly * N + lx) * 4;
          data[o] = Math.round(Math.min(1, Math.max(0, r / wsum / a)) * 255);
          data[o + 1] = Math.round(Math.min(1, Math.max(0, g / wsum / a)) * 255);
          data[o + 2] = Math.round(Math.min(1, Math.max(0, b / wsum / a)) * 255);
          data[o + 3] = Math.round(Math.min(1, a) * 255);
          any = true;
        }
      }
      if (any) out.set(tileKey(tx, ty), createTile(data));
    }
    onRow?.(ty - ty0 + 1, ty1 - ty0);
  }
  return out;
}
