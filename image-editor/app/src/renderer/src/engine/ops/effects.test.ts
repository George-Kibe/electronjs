import { describe, expect, it } from 'vitest';
import type { LayerStyles } from '../doc/document';
import { TILE_SIZE, TileGrid } from '../tiles/tile';
import { blurField, computeEffects, distanceTo, type EffectTiles } from './effects';

/** A 40×40 opaque black square at (100, 100). */
function square(): Map<string, Uint8Array> {
  const rgba = new Uint8Array(300 * 300 * 4);
  for (let y = 100; y < 140; y++) for (let x = 100; x < 140; x++) rgba.set([0, 0, 0, 255], (y * 300 + x) * 4);
  return new Map(
    [...TileGrid.fromRgba(300, 300, rgba).entries()].map(([k, t]) => [k, new Uint8Array(t.data)]),
  );
}

const alphaAt = (tiles: EffectTiles | undefined, x: number, y: number) => {
  const t = tiles?.get(`${Math.floor(x / TILE_SIZE)},${Math.floor(y / TILE_SIZE)}`);
  if (!t) return 0;
  const i =
    ((((y % TILE_SIZE) + TILE_SIZE) % TILE_SIZE) * TILE_SIZE + (((x % TILE_SIZE) + TILE_SIZE) % TILE_SIZE)) *
    4;
  return t[i + 3]!;
};

const base = {
  enabled: true,
  color: [255, 0, 0] as [number, number, number],
  opacity: 1,
  blendMode: 'normal' as const,
};

describe('layer styles (FR-LAY-07)', () => {
  it('distance transform: exact Euclidean distances to the nearest feature', () => {
    const d = distanceTo((i) => i === 5 * 10 + 5, 10, 10);
    expect(d[5 * 10 + 5]).toBe(0);
    expect(d[5 * 10 + 8]).toBeCloseTo(3);
    expect(d[1 * 10 + 1]).toBeCloseTo(Math.hypot(4, 4));
  });

  it('blur keeps the total and spreads it out', () => {
    const a = new Float32Array(41 * 41);
    a[20 * 41 + 20] = 1;
    blurField(a, 41, 41, 3);
    const total = a.reduce((s, v) => s + v, 0);
    expect(total).toBeCloseTo(1, 3);
    expect(a[20 * 41 + 20]).toBeLessThan(0.1);
    expect(a[20 * 41 + 23]).toBeGreaterThan(0.005);
  });

  it('an outside stroke rings the shape and leaves its inside alone', () => {
    const { stroke } = computeEffects(square(), null, { stroke: { ...base, size: 5, position: 'outside' } });
    expect(alphaAt(stroke, 97, 120)).toBe(255); // 3 px outside
    expect(alphaAt(stroke, 95, 120)).toBe(255); // at the stroke's edge (5 px out, pixel centre 4.5)
    expect(alphaAt(stroke, 93, 120)).toBe(0); // beyond it
    expect(alphaAt(stroke, 120, 120)).toBe(0); // inside the shape
  });

  it('an inside stroke covers the shape’s rim only; a centred one both sides', () => {
    const inside = computeEffects(square(), null, {
      stroke: { ...base, size: 5, position: 'inside' },
    }).stroke;
    expect(alphaAt(inside, 102, 120)).toBe(255);
    expect(alphaAt(inside, 110, 120)).toBe(0);
    expect(alphaAt(inside, 98, 120)).toBe(0);
    const centre = computeEffects(square(), null, {
      stroke: { ...base, size: 6, position: 'center' },
    }).stroke;
    expect(alphaAt(centre, 98, 120)).toBe(255);
    expect(alphaAt(centre, 101, 120)).toBe(255);
    expect(alphaAt(centre, 110, 120)).toBe(0);
  });

  it('a drop shadow falls away from the light (120°: down and to the right)', () => {
    const styles: LayerStyles = { dropShadow: { ...base, angle: 120, distance: 20, spread: 1, size: 0 } };
    const { shadow } = computeEffects(square(), null, styles);
    // dx = −cos(120°)·20 = 10, dy = sin(120°)·20 ≈ 17: the square's copy moved by (10, 17), hard (no blur).
    expect(alphaAt(shadow, 145, 150)).toBe(255);
    expect(alphaAt(shadow, 105, 105)).toBe(0);
    expect(alphaAt(shadow, 151, 150)).toBe(0);
  });

  it('an outer glow grows by its spread and fades over its size', () => {
    const hard = computeEffects(square(), null, { outerGlow: { ...base, spread: 1, size: 10 } }).glow;
    expect(alphaAt(hard, 92, 120)).toBe(255); // 8 px out, inside the 10 px spread
    expect(alphaAt(hard, 88, 120)).toBe(0);
    const soft = computeEffects(square(), null, { outerGlow: { ...base, spread: 0, size: 15 } }).glow;
    const near = alphaAt(soft, 97, 120);
    const far = alphaAt(soft, 90, 120);
    expect(near).toBeGreaterThan(far);
    expect(far).toBeGreaterThan(0);
  });

  it('the mask shapes the effects; nothing is drawn for an empty layer', () => {
    const mask = { tile: () => undefined, background: 0 };
    expect(
      computeEffects(square(), mask, { stroke: { ...base, size: 5, position: 'outside' } }).stroke?.size ?? 0,
    ).toBe(0);
    expect(computeEffects(new Map(), null, { stroke: { ...base, size: 5, position: 'outside' } })).toEqual(
      {},
    );
  });
});
