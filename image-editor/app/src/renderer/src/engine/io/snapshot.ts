import { Mask, MASK_TILE_BYTES, maskTile, type MaskTile } from '../doc/selection';
import { preparedFor, type Adjustment } from '../ops/adjust';
import {
  createAdjustmentLayer,
  createGroupLayer,
  createRasterLayer,
  createShapeLayer,
  createTextLayer,
  Document,
  type BlendMode,
  type Layer,
  hasStyles,
  type LayerLocks,
  type LayerStyles,
  type ShapeModel,
  type TextModel,
} from '../doc/document';
import { createTile, TILE_BYTES, TileGrid, type TileKey } from '../tiles/tile';
import { computeEffects, effectPasses } from '../ops/effects';

/**
 * Plain, structured-cloneable copy of a document: what crosses to the file worker (save, export flatten)
 * and comes back from it (open). Tile bytes are shared with the live tiles, never mutated.
 */
type SnapshotBase = {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  fillOpacity: number;
  blendMode: BlendMode;
  locks: LayerLocks;
  clipped: boolean;
  extra?: Record<string, unknown>;
};

/** A layer mask as plain data: RGBA tiles with coverage in alpha (see document.ts LayerMask). */
export type MaskSnapshot = {
  background: 0 | 255;
  enabled: boolean;
  linked: boolean;
  tiles: Array<[TileKey, Uint8Array]>;
};

/** Effects as they are drawn beneath and above a layer's pixels. */
export type EffectsSnapshot = { below: EffectSnapshot[]; above: EffectSnapshot[] };
type EffectSnapshot = { tiles: Array<[TileKey, Uint8Array]>; opacity: number; blendMode: BlendMode };

/**
 * Layer styles (FR-LAY-07) of layers with pixels. Only previews carry `effects` (doc/preview.ts); without them a worker
 * computes the effects from the styles.
 */
type Styled = { styles?: LayerStyles | null; effects?: EffectsSnapshot | null };

export type LayerSnapshot =
  | (SnapshotBase &
      Styled & { type: 'raster'; tiles: Array<[TileKey, Uint8Array]>; mask?: MaskSnapshot | null })
  | (SnapshotBase & { type: 'group'; passThrough: boolean; collapsed: boolean; children: LayerSnapshot[] })
  | (SnapshotBase & { type: 'adjustment'; adjustment: Adjustment; mask?: MaskSnapshot | null })
  /** Text (FR-TXT-01): the model and transform, and `tiles` its rendering (docs/05's cache). */
  | (SnapshotBase &
      Styled & {
        type: 'text';
        text: TextModel;
        transform: number[];
        tiles: Array<[TileKey, Uint8Array]>;
        mask?: MaskSnapshot | null;
      })
  /** A shape (FR-PNT-08): the model and transform, and `tiles` its rendering. */
  | (SnapshotBase &
      Styled & {
        type: 'shape';
        shape: ShapeModel;
        transform: number[];
        tiles: Array<[TileKey, Uint8Array]>;
        mask?: MaskSnapshot | null;
      });

export type DocSnapshot = {
  width: number;
  height: number;
  ppi: number;
  guides: { horizontal: number[]; vertical: number[] };
  name: string;
  sourceProfile: string | null;
  exif: Uint8Array | null;
  activeLayerId: string;
  /** Root level, bottom → top. */
  layers: LayerSnapshot[];
  /** The selection as one-byte coverage tiles (FR-SEL-01..06); absent or null = nothing selected. */
  selection?: Array<[TileKey, Uint8Array]> | null;
  /** Saved selections (FR-SEL-07), each as one-byte coverage tiles; absent = none. */
  channels?: Array<{ id: string; name: string; tiles: Array<[TileKey, Uint8Array]> }>;
  /** Unknown manifest fields, preserved on save (docs/05 §2.1). */
  extra?: { manifest?: Record<string, unknown>; document?: Record<string, unknown> };
};

/** One layer (and its children) as plain data, for workers. */
export function layerToSnapshot(l: Layer): LayerSnapshot {
  const base: SnapshotBase = {
    id: l.id,
    name: l.name,
    visible: l.visible,
    opacity: l.opacity,
    fillOpacity: l.fillOpacity,
    blendMode: l.blendMode,
    locks: { ...l.locks },
    clipped: l.clipped,
    ...(l.extra ? { extra: l.extra } : {}),
  };
  if (l.type === 'group')
    return {
      ...base,
      type: 'group',
      passThrough: l.passThrough,
      collapsed: l.collapsed,
      children: l.children.map(layerToSnapshot),
    };
  const mask = l.mask
    ? {
        mask: {
          background: l.mask.background,
          enabled: l.mask.enabled,
          linked: l.mask.linked,
          tiles: gridEntries(l.mask.grid),
        },
      }
    : {};
  if (l.type === 'adjustment') return { ...base, type: 'adjustment', adjustment: l.adjustment, ...mask };
  if (l.styles) Object.assign(base, { styles: l.styles });
  if (l.type === 'text')
    return {
      ...base,
      type: 'text',
      text: l.text,
      transform: l.transform,
      tiles: gridEntries(l.tiles),
      ...mask,
    };
  if (l.type === 'shape')
    return {
      ...base,
      type: 'shape',
      shape: l.shape,
      transform: l.transform,
      tiles: gridEntries(l.tiles),
      ...mask,
    };
  return {
    ...base,
    type: 'raster',
    tiles: gridEntries(l.tiles),
    ...(l.mask
      ? {
          mask: {
            background: l.mask.background,
            enabled: l.mask.enabled,
            linked: l.mask.linked,
            tiles: gridEntries(l.mask.grid),
          },
        }
      : {}),
  };
}

function gridEntries(grid: TileGrid): Array<[TileKey, Uint8Array]> {
  return [...grid.entries()].map(([key, tile]) => [
    key,
    new Uint8Array(tile.data.buffer, tile.data.byteOffset, tile.data.byteLength),
  ]);
}

function gridFrom(tiles: ReadonlyArray<[TileKey, Uint8Array]>): TileGrid {
  const grid = new TileGrid();
  for (const [key, bytes] of tiles) {
    if (bytes.byteLength !== TILE_BYTES) throw new RangeError(`Tile ${key} has the wrong size`);
    grid.set(key, createTile(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
  }
  return grid;
}

export function toSnapshot(doc: Document): DocSnapshot {
  return {
    width: doc.width,
    height: doc.height,
    ppi: doc.meta.ppi,
    guides: doc.meta.guides,
    name: doc.meta.name,
    sourceProfile: doc.meta.sourceProfile,
    exif: doc.meta.exif,
    activeLayerId: doc.activeLayerId,
    layers: doc.layers.map(layerToSnapshot),
    selection: doc.selection
      ? [...doc.selection.entries()].map(([key, t]) => [
          key,
          new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength),
        ])
      : null,
    ...(doc.channels.length
      ? {
          channels: doc.channels.map((c) => ({
            id: c.id,
            name: c.name,
            tiles: [...c.grid.entries()].map(([key, t]): [TileKey, Uint8Array] => {
              const a = new Uint8Array(MASK_TILE_BYTES);
              for (let i = 0; i < a.length; i++) a[i] = t.data[i * 4 + 3]!;
              return [key, a];
            }),
          })),
        }
      : {}),
    ...(doc.meta.extra ? { extra: doc.meta.extra } : {}),
  };
}

function layerFromSnapshot(l: LayerSnapshot): Layer {
  if (l.type === 'group') {
    const { children, type: _type, ...props } = l;
    return createGroupLayer(l.name, children.map(layerFromSnapshot), props);
  }
  const maskOf = (mask: MaskSnapshot | null | undefined) => ({
    mask: mask
      ? {
          grid: gridFrom(mask.tiles),
          background: mask.background,
          enabled: mask.enabled,
          linked: mask.linked,
        }
      : null,
  });
  if (l.type === 'adjustment') {
    const { adjustment, type: _type, mask, ...props } = l;
    return createAdjustmentLayer(l.name, adjustment, { ...props, ...maskOf(mask) });
  }
  if (l.type === 'text') {
    const { tiles, type: _type, mask, text, transform, ...props } = l;
    const layer = createTextLayer(l.name, text, { x: 0, y: 0 }, gridFrom(tiles), {
      ...props,
      ...(mask ? maskOf(mask) : {}),
    });
    layer.transform = transform.slice();
    return layer;
  }
  if (l.type === 'shape') {
    const { tiles, type: _type, mask, shape, transform, ...props } = l;
    const layer = createShapeLayer(l.name, shape, { x: 0, y: 0 }, gridFrom(tiles), {
      ...props,
      ...(mask ? maskOf(mask) : {}),
    });
    layer.transform = transform.slice();
    return layer;
  }
  const { tiles, type: _type, mask, ...props } = l;
  return createRasterLayer(l.name, gridFrom(tiles), { ...props, ...(mask ? maskOf(mask) : {}) });
}

export function fromSnapshot(s: DocSnapshot): Document {
  const layers = s.layers.map(layerFromSnapshot);
  const doc = new Document(s.width, s.height, layers, {
    name: s.name,
    sourceProfile: s.sourceProfile,
    ppi: s.ppi,
    guides: s.guides,
    exif: s.exif,
    ...(s.extra ? { extra: s.extra } : {}),
  });
  if (doc.has(s.activeLayerId)) doc.activeLayerId = s.activeLayerId;
  if (s.selection?.length) {
    const tiles = new Map<TileKey, MaskTile>();
    for (const [key, bytes] of s.selection) {
      if (bytes.byteLength !== MASK_TILE_BYTES) continue; // a damaged tile is dropped, not fatal
      const t = maskTile(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      if (t) tiles.set(key, t);
    }
    const mask = Mask.fromTiles(tiles, s.width, s.height);
    doc.selection = mask.isEmpty ? null : mask;
  }
  doc.channels = (s.channels ?? []).map((c) => {
    const grid = new TileGrid();
    for (const [key, bytes] of c.tiles) {
      if (bytes.byteLength !== MASK_TILE_BYTES) continue; // a damaged tile is dropped, not fatal
      const rgba = new Uint8ClampedArray(TILE_BYTES);
      let any = false;
      for (let i = 0; i < bytes.length; i++) {
        rgba[i * 4 + 3] = bytes[i]!;
        any ||= bytes[i] !== 0;
      }
      if (any) grid.set(key, createTile(rgba));
    }
    return { id: c.id, name: c.name, grid };
  });
  return doc;
}

/** Adapts a snapshot tree to the CPU compositor (in the file worker). */
export function snapshotLayers(layers: readonly LayerSnapshot[]): import('../doc/flatten').FlatLayer[] {
  return layers.map((l) => {
    if (l.type === 'group') return { ...l, kind: 'group', children: snapshotLayers(l.children) };
    const m = l.mask?.enabled ? l.mask : null;
    const maskTiles = m ? new Map(m.tiles) : null;
    const mask =
      m && maskTiles ? { tile: (key: TileKey) => maskTiles.get(key), background: m.background } : null;
    if (l.type === 'adjustment')
      return { ...l, kind: 'adjustment', prepared: preparedFor(l.adjustment), mask, clipped: l.clipped };
    // A text layer composites as its rendering.
    const tiles = new Map(l.tiles);
    // Layer styles (FR-LAY-07), computed here in the worker as on the page.
    const fx =
      l.effects ??
      (hasStyles(l.styles) ? effectPasses(computeEffects(tiles, mask, l.styles), l.styles) : null);
    const flat = (p: { tiles: Iterable<[TileKey, Uint8Array]>; opacity: number; blendMode: BlendMode }) => {
      const effect = p.tiles instanceof Map ? (p.tiles as Map<TileKey, Uint8Array>) : new Map(p.tiles);
      return { tile: (key: TileKey) => effect.get(key), opacity: p.opacity, blendMode: p.blendMode };
    };
    return {
      ...l,
      kind: 'raster',
      tile: (key: TileKey) => tiles.get(key),
      mask,
      clipped: l.clipped,
      effects: fx ? { below: fx.below.map(flat), above: fx.above.map(flat) } : null,
    };
  });
}
