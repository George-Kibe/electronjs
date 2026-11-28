import { computeEffects, effectPasses, type LayerEffects } from '../ops/effects';
import { createTile, TileGrid, type TileKey } from '../tiles/tile';
import { hasStyles, type BlendMode, type LayerStyles, type RasterLayer, type VectorLayer } from './document';

/**
 * Each styled layer's effect tiles (FR-LAY-07), kept until its pixels, mask or the geometry of its styles
 * change. Opacity and blend mode are read from the styles when drawing, so changing them costs nothing.
 *
 * Two ways in: `layerEffects` computes stale effects at once (merges, flatten, export: they need the exact
 * result), and `cachedEffects` returns what is there (the screen, which recomputes in the ops worker and
 * draws the last result meanwhile, so painting a big styled layer never blocks the page).
 */
export type StyledLayer = RasterLayer | VectorLayer;
export type EffectGrids = { shadow?: TileGrid; glow?: TileGrid; stroke?: TileGrid };

/** One effect as the compositors draw it: its tiles, opacity and blend mode. */
export type EffectPass = { tiles: TileGrid; opacity: number; blendMode: BlendMode };
/** Beneath the layer (shadow, then glow) and above it (stroke). */
export type EffectPasses = { below: EffectPass[]; above: EffectPass[] };

type Entry = { stamp: string; grids: EffectGrids };
/** By the layer's grid: copies of a layer in a tree clone (merge commands) share its pixels and effects. */
const entries = new WeakMap<TileGrid, Entry>();
const gridIds = new WeakMap<TileGrid, number>();
let nextGridId = 1;

function gridId(g: TileGrid): number {
  let id = gridIds.get(g);
  if (id === undefined) gridIds.set(g, (id = nextGridId++));
  return id;
}

/** What the effect tiles depend on: the styles' geometry and colours (not opacity or blend mode). */
export function geometryOf(styles: LayerStyles): string {
  const s = styles.dropShadow;
  const g = styles.outerGlow;
  const k = styles.stroke;
  return JSON.stringify([
    s?.enabled ? [s.color, s.angle, s.distance, s.spread, s.size, s.opacity > 0] : 0,
    g?.enabled ? [g.color, g.spread, g.size, g.opacity > 0] : 0,
    k?.enabled ? [k.color, k.size, k.position, k.opacity > 0] : 0,
  ]);
}

/** Identifies the inputs of a layer's effects; equal stamps give equal effects. */
export function effectsStamp(l: StyledLayer): string {
  const m = l.mask?.enabled ? l.mask : null;
  const mask = m ? `${gridId(m.grid)}.${m.grid.version}.${m.background}` : '-';
  return `${gridId(l.tiles)}.${l.tiles.version}|${mask}|${geometryOf(l.styles!)}`;
}

/** Plain inputs for computeEffects (here or in the ops worker). */
export function effectsInput(l: StyledLayer): {
  tiles: Map<TileKey, Uint8ClampedArray>;
  mask: { tiles: Map<TileKey, Uint8ClampedArray>; background: number } | null;
  styles: LayerStyles;
} {
  const m = l.mask?.enabled ? l.mask : null;
  return {
    tiles: new Map([...l.tiles.entries()].map(([k, t]) => [k, t.data])),
    mask: m
      ? { tiles: new Map([...m.grid.entries()].map(([k, t]) => [k, t.data])), background: m.background }
      : null,
    styles: l.styles!,
  };
}

/** Tile grids of computed effects. */
export function effectGrids(effects: LayerEffects): EffectGrids {
  const grid = (tiles: Map<TileKey, Uint8Array> | undefined) => {
    if (!tiles) return undefined;
    const g = new TileGrid();
    for (const [k, data] of tiles)
      g.set(k, createTile(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength)));
    return g;
  };
  return { shadow: grid(effects.shadow), glow: grid(effects.glow), stroke: grid(effects.stroke) };
}

/** Keeps effects computed elsewhere (the ops worker) for the inputs `stamp` stood for. */
export function storeEffects(l: StyledLayer, stamp: string, grids: EffectGrids): void {
  entries.set(l.tiles, { stamp, grids });
}

/** Whether the layer's cached effects are current (false for an unstyled layer: nothing to compute). */
export function effectsFresh(l: StyledLayer): boolean {
  if (!hasStyles(l.styles)) return true;
  return entries.get(l.tiles)?.stamp === effectsStamp(l);
}

function passes(l: StyledLayer, grids: EffectGrids): EffectPasses | null {
  return effectPasses(grids, l.styles!);
}

/** The layer's effects, computed now if stale (merges, flatten, export). */
export function layerEffects(l: StyledLayer): EffectPasses | null {
  if (!hasStyles(l.styles)) return null;
  const stamp = effectsStamp(l);
  let e = entries.get(l.tiles);
  if (e?.stamp !== stamp) {
    const { tiles, mask, styles } = effectsInput(l);
    const flatMask = mask ? { tile: (k: TileKey) => mask.tiles.get(k), background: mask.background } : null;
    e = { stamp, grids: effectGrids(computeEffects(tiles, flatMask, styles)) };
    entries.set(l.tiles, e);
  }
  return passes(l, e.grids);
}

/** The layer's last computed effects, current or not (the screen while the worker recomputes them). */
export function cachedEffects(l: StyledLayer): EffectPasses | null {
  if (!hasStyles(l.styles)) return null;
  const e = entries.get(l.tiles);
  return e ? passes(l, e.grids) : null;
}
