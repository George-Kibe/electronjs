import type { Tile, TileKey } from '../tiles/tile';
import { TILE_BYTES, TileGrid } from '../tiles/tile';
import {
  createRasterLayer,
  hasPixels,
  type Channel,
  type Document,
  type Layer,
  type LayerMask,
  type LayerProps,
  type ShapeModel,
  type TextModel,
} from './document';
import type { Mask } from './selection';
import { ADJUSTMENT_LABELS, type Adjustment } from '../ops/adjust';

export type DirtySet = { layerIds: string[]; tiles: TileKey[] | 'all' };

/** Every document mutation is a Command (docs/04 §2.1). do/undo must be exact inverses. */
export interface Command {
  readonly label: string;
  do(doc: Document): DirtySet;
  undo(doc: Document): DirtySet;
  /** Bytes owned by this history entry (for the memory budget). */
  sizeBytes(): number;
  /** Coalescing (e.g. opacity slider drags) — return the merged command or null. */
  mergeWith?(next: Command): Command | null;
  /**
   * Everything holding tile references that this entry may be the only one keeping (FR-HIS-03): its own
   * tile maps, and the grids of layers it can put back. History spills their tiles to disk and restores
   * them before do/undo; holders that belong to the live document are never touched.
   */
  tileHolders?(): Iterable<TileHolder>;
}

/** A keyed set of tile references that history may swap for spilled placeholders and back. */
export interface TileHolder {
  entries(): Iterable<[TileKey, Tile | undefined]>;
  get(key: TileKey): Tile | undefined;
  set(key: TileKey, tile: Tile | undefined): void;
}

/** The pixel and mask grids of a layer tree (groups walked). */
export function* layerGrids(layers: readonly Layer[]): Generator<TileGrid> {
  for (const l of layers) {
    if (l.type === 'group') yield* layerGrids(l.children);
    else {
      if (hasPixels(l)) yield l.tiles;
      if (l.mask) yield l.mask.grid;
    }
  }
}

/**
 * Swaps tile references on one raster layer, or on a raster or adjustment layer's mask: the core of
 * brush/eraser/fill undo (ADR-0005).
 */
export class PaintTilesCommand implements Command {
  /** Own copies: history may swap their tiles for spilled placeholders (FR-HIS-03). */
  private readonly before: Map<TileKey, Tile | undefined>;
  private readonly after: Map<TileKey, Tile | undefined>;

  constructor(
    readonly label: string,
    private readonly layerId: string,
    before: ReadonlyMap<TileKey, Tile | undefined>,
    after: ReadonlyMap<TileKey, Tile | undefined>,
    /** 'mask': the layer mask's tiles (FR-LAY-04). */
    private readonly target: 'pixels' | 'mask' = 'pixels',
  ) {
    this.before = new Map(before);
    this.after = new Map(after);
  }

  tileHolders(): Iterable<TileHolder> {
    return [this.before, this.after];
  }

  private apply(doc: Document, tiles: ReadonlyMap<TileKey, Tile | undefined>): DirtySet {
    const grid =
      this.target === 'mask' ? doc.masked(this.layerId).mask!.grid : doc.raster(this.layerId).tiles;
    for (const [key, tile] of tiles) grid.set(key, tile);
    return { layerIds: [this.layerId], tiles: [...tiles.keys()] };
  }

  do(doc: Document): DirtySet {
    return this.apply(doc, this.after);
  }

  undo(doc: Document): DirtySet {
    return this.apply(doc, this.before);
  }

  sizeBytes(): number {
    let n = 0;
    for (const t of this.before.values()) if (t) n += TILE_BYTES;
    for (const t of this.after.values()) if (t) n += TILE_BYTES;
    return n;
  }
}

/** Inserts a layer (new raster by default) into `parentId`'s children at `index`, and selects it. */
export class AddLayerCommand implements Command {
  readonly label: string;
  private readonly layer: Layer;
  private previousActive = '';

  constructor(
    nameOrLayer: string | Layer,
    private readonly index: number,
    private readonly parentId: string | null = null,
    label = 'New Layer',
  ) {
    this.layer = typeof nameOrLayer === 'string' ? createRasterLayer(nameOrLayer) : nameOrLayer;
    this.label = label;
  }

  get layerId(): string {
    return this.layer.id;
  }

  do(doc: Document): DirtySet {
    this.previousActive = doc.activeLayerId;
    doc.container(this.parentId).splice(this.index, 0, this.layer);
    doc.activeLayerId = this.layer.id;
    return { layerIds: [this.layer.id], tiles: 'all' };
  }

  undo(doc: Document): DirtySet {
    const siblings = doc.container(this.parentId);
    siblings.splice(siblings.indexOf(this.layer), 1);
    doc.activeLayerId = this.previousActive;
    return { layerIds: [this.layer.id], tiles: 'all' };
  }

  sizeBytes(): number {
    return 256 + tileBytes([this.layer]);
  }

  tileHolders(): Iterable<TileHolder> {
    return layerGrids([this.layer]);
  }
}

export class DeleteLayerCommand implements Command {
  readonly label = 'Delete Layer';
  private index = -1;
  private siblings: Layer[] = [];
  private layer: Layer | undefined;
  private previousActive = '';

  constructor(private readonly layerId: string) {}

  do(doc: Document): DirtySet {
    const loc = doc.locate(this.layerId);
    if (loc.parent === null && doc.layers.length <= 1) throw new Error('A document needs at least one layer');
    this.siblings = loc.siblings;
    this.index = loc.index;
    this.previousActive = doc.activeLayerId;
    [this.layer] = loc.siblings.splice(loc.index, 1);
    if (!doc.has(doc.activeLayerId))
      doc.activeLayerId = nearestLayer(doc, loc.siblings, loc.index, loc.parent?.id);
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  undo(doc: Document): DirtySet {
    this.siblings.splice(this.index, 0, this.layer!);
    doc.activeLayerId = this.previousActive;
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  sizeBytes(): number {
    return this.layer ? tileBytes([this.layer]) : 0;
  }

  tileHolders(): Iterable<TileHolder> {
    return this.layer ? layerGrids([this.layer]) : [];
  }
}

/** The layer below the removed position, else the one above, else the parent group. */
function nearestLayer(doc: Document, siblings: Layer[], index: number, parentId: string | undefined): string {
  return (siblings[index - 1] ?? siblings[index])?.id ?? parentId ?? doc.layers.at(-1)!.id;
}

const PROP_LABELS: Record<string, string> = {
  opacity: 'Layer Opacity',
  fillOpacity: 'Fill Opacity',
  visible: 'Layer Visibility',
  name: 'Rename Layer',
  blendMode: 'Blend Mode',
  locks: 'Lock Layer',
  passThrough: 'Blend Mode',
  clipped: 'Clipping Mask',
  styles: 'Layer Style',
};

export class SetLayerPropsCommand implements Command {
  readonly label: string;
  private before: Partial<LayerProps> = {};

  constructor(
    private readonly layerId: string,
    private readonly props: Partial<LayerProps>,
  ) {
    this.label = PROP_LABELS[Object.keys(props)[0] ?? ''] ?? 'Layer Properties';
  }

  do(doc: Document): DirtySet {
    const layer = doc.layer(this.layerId) as unknown as Record<string, unknown>;
    this.before = Object.fromEntries(Object.keys(this.props).map((k) => [k, layer[k]]));
    Object.assign(layer, this.props);
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  undo(doc: Document): DirtySet {
    Object.assign(doc.layer(this.layerId), this.before);
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  sizeBytes(): number {
    return 64;
  }

  /** Consecutive changes of the same property on the same layer become one undo step. */
  mergeWith(next: Command): Command | null {
    if (!(next instanceof SetLayerPropsCommand) || next.layerId !== this.layerId) return null;
    const keys = Object.keys(this.props).join();
    if (keys !== Object.keys(next.props).join() || keys === 'visible') return null;
    const merged = new SetLayerPropsCommand(this.layerId, next.props);
    merged.before = this.before;
    return merged;
  }
}

/**
 * Changes an adjustment layer's settings (FR-ADJ-01, docs/04 SetAdjustmentParams). The adjustment object is
 * replaced, never mutated; consecutive changes to one layer while a control is dragged become one step.
 */
export class SetAdjustmentCommand implements Command {
  readonly label: string;
  private before: Adjustment | null = null;

  constructor(
    private readonly layerId: string,
    private readonly after: Adjustment,
  ) {
    this.label = ADJUSTMENT_LABELS[after.kind];
  }

  private layer(doc: Document) {
    const l = doc.layer(this.layerId);
    if (l.type !== 'adjustment') throw new Error(`${this.layerId} is not an adjustment layer`);
    return l;
  }

  do(doc: Document): DirtySet {
    const l = this.layer(doc);
    this.before ??= l.adjustment;
    l.adjustment = this.after;
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  undo(doc: Document): DirtySet {
    this.layer(doc).adjustment = this.before!;
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  sizeBytes(): number {
    return 1024;
  }

  mergeWith(next: Command): Command | null {
    if (!(next instanceof SetAdjustmentCommand) || next.layerId !== this.layerId) return null;
    const merged = new SetAdjustmentCommand(this.layerId, next.after);
    merged.before = this.before;
    return merged;
  }
}

export type Guides = { horizontal: number[]; vertical: number[] };

/** Adds, moves, removes or clears guides (FR-NAV-04): document px, one undo step each, as in Photoshop. */
export class SetGuidesCommand implements Command {
  private before: Guides | null = null;

  constructor(
    readonly label: string,
    private readonly after: Guides,
  ) {}

  do(doc: Document): DirtySet {
    this.before ??= doc.meta.guides;
    doc.meta.guides = this.after;
    return { layerIds: [], tiles: [] };
  }

  undo(doc: Document): DirtySet {
    doc.meta.guides = this.before!;
    return { layerIds: [], tiles: [] };
  }

  sizeBytes(): number {
    return 64 + 8 * (this.after.horizontal.length + this.after.vertical.length);
  }
}

export class SetActiveLayerCommand implements Command {
  readonly label = 'Select Layer';
  private previous = '';
  constructor(private readonly layerId: string) {}
  do(doc: Document): DirtySet {
    this.previous = doc.activeLayerId;
    doc.activeLayerId = this.layerId;
    return { layerIds: [], tiles: [] };
  }
  undo(doc: Document): DirtySet {
    doc.activeLayerId = this.previous;
    return { layerIds: [], tiles: [] };
  }
  sizeBytes(): number {
    return 32;
  }
}

/** Copies the tree structure (groups and arrays); raster layers and their immutable tiles are shared. */
export function cloneTree(layers: readonly Layer[]): Layer[] {
  return layers.map((l) =>
    l.type === 'group' ? { ...l, locks: { ...l.locks }, children: cloneTree(l.children) } : l,
  );
}

/** Tile bytes held by the raster layers in `layers` (for history accounting). */
export function tileBytes(layers: readonly Layer[]): number {
  let n = 0;
  for (const l of layers)
    n +=
      l.type === 'group'
        ? tileBytes(l.children)
        : ((hasPixels(l) ? l.tiles.size : 0) + (l.mask?.grid.size ?? 0)) * TILE_BYTES;
  return n;
}

export type TreeEdit = {
  /** The new root level (built from a cloneTree() copy; unchanged raster layers may be shared). */
  root: Layer[];
  activeLayerId: string;
  /** Bytes of tiles created by this edit (merges); they are owned by history. */
  newTileBytes?: number;
  /** New canvas size and guides (crop, image/canvas size, rotate canvas). */
  canvas?: CanvasGeometry;
  /** A new selection (a transformed selection); left out = unchanged, unless the canvas changes. */
  selection?: Mask | null;
  /** The saved selections after a canvas change (FR-SEL-07); left out = unchanged. */
  channels?: Channel[];
};

export type CanvasGeometry = {
  width: number;
  height: number;
  guides: { horizontal: number[]; vertical: number[] };
};

/**
 * Structural edit of the layer tree as one undo step: group, ungroup, move, duplicate, merge, flatten
 * (docs/04 §2.2). `build` runs once, on the first do(); afterwards do/undo only swap the root contents, so
 * they are exact inverses and cost O(layers), never O(pixels).
 */
export class TreeCommand implements Command {
  private before: {
    root: Layer[];
    active: string;
    canvas: CanvasGeometry;
    selection: Mask | null;
    channels: Channel[];
  } | null = null;
  private after: TreeEdit | null = null;

  constructor(
    readonly label: string,
    private readonly build: (doc: Document) => TreeEdit,
  ) {}

  private install(
    doc: Document,
    root: Layer[],
    active: string,
    canvas?: CanvasGeometry,
    selection?: Mask | null,
    channels?: Channel[],
  ): DirtySet {
    doc.layers.splice(0, doc.layers.length, ...root);
    doc.activeLayerId = active;
    if (channels) doc.channels = channels;
    if (canvas) {
      doc.width = canvas.width;
      doc.height = canvas.height;
      doc.meta.guides = canvas.guides;
    }
    if (selection !== undefined) doc.selection = selection;
    return { layerIds: [], tiles: 'all' };
  }

  /** Whether this edit replaces the selection (a new canvas size invalidates its coordinates: dropped). */
  private get setsSelection(): boolean {
    return Boolean(this.after?.canvas) || this.after?.selection !== undefined;
  }

  do(doc: Document): DirtySet {
    if (!this.after) {
      this.before = {
        root: [...doc.layers],
        active: doc.activeLayerId,
        canvas: { width: doc.width, height: doc.height, guides: doc.meta.guides },
        selection: doc.selection,
        channels: doc.channels,
      };
      this.after = this.build(doc);
      if (this.after.root.length === 0) throw new Error('A document needs at least one layer');
    }
    const a = this.after;
    return this.install(
      doc,
      a.root,
      a.activeLayerId,
      a.canvas,
      this.setsSelection ? (a.selection ?? null) : undefined,
      a.channels,
    );
  }

  undo(doc: Document): DirtySet {
    const b = this.before!;
    return this.install(
      doc,
      b.root,
      b.active,
      this.after?.canvas ? b.canvas : undefined,
      this.setsSelection ? b.selection : undefined,
      this.after?.channels ? b.channels : undefined,
    );
  }

  sizeBytes(): number {
    // The channels a canvas edit replaced are kept for undo: they count too (the new ones are in newTileBytes).
    const replaced = this.after?.channels && this.before ? channelBytes(this.before.channels) : 0;
    return 512 + (this.after?.newTileBytes ?? 0) + replaced;
  }

  *tileHolders(): Iterable<TileHolder> {
    if (this.before) yield* layerGrids(this.before.root);
    if (this.after) yield* layerGrids(this.after.root);
  }
}

/**
 * Replaces the selection (marquee, lasso, wand, Select All/None/Inverse, Reselect; FR-SEL-01..05). Masks are
 * immutable, so before/after are references. Selection changes are history steps, as in Photoshop.
 */
const channelBytes = (list: readonly Channel[]) => list.reduce((n, c) => n + c.grid.size * TILE_BYTES, 0);

/**
 * Select › Save Selection / deleting a saved selection (FR-SEL-07): replaces the document's channels, one
 * undo step. Channels are immutable (their tiles are shared), so do/undo just swap the lists.
 */
export class ChannelsCommand implements Command {
  private before: Channel[] | null = null;

  constructor(
    readonly label: string,
    private readonly after: Channel[],
  ) {}

  do(doc: Document): DirtySet {
    this.before ??= doc.channels;
    doc.channels = this.after;
    return { layerIds: [], tiles: [] };
  }

  undo(doc: Document): DirtySet {
    doc.channels = this.before!;
    return { layerIds: [], tiles: [] };
  }

  sizeBytes(): number {
    // Every channel this step holds that the other side does not: an added one, and a deleted one kept for
    // undo (after a reopen, or once the step that made it is gone, this step is its only owner).
    const before = new Set(this.before ?? []);
    const after = new Set(this.after);
    const only = [
      ...this.after.filter((c) => !before.has(c)),
      ...(this.before ?? []).filter((c) => !after.has(c)),
    ];
    return 64 + channelBytes(only);
  }
}

export class SetSelectionCommand implements Command {
  private before: Mask | null = null;

  constructor(
    readonly label: string,
    private readonly after: Mask | null,
  ) {}

  do(doc: Document): DirtySet {
    this.before = doc.selection;
    doc.selection = this.after && !this.after.isEmpty ? this.after : null;
    return { layerIds: [], tiles: [] };
  }

  undo(doc: Document): DirtySet {
    doc.selection = this.before;
    return { layerIds: [], tiles: [] };
  }

  sizeBytes(): number {
    return 64 + (this.after?.sizeBytes() ?? 0);
  }
}

/**
 * Adds, replaces or removes a raster layer's mask (FR-LAY-04): Reveal All / Hide All / from the selection,
 * Delete, Invert, Disable / Enable, Link / Unlink. The masks are whole values, so undo is exact.
 */
export class SetLayerMaskCommand implements Command {
  private before: LayerMask | null = null;

  constructor(
    readonly label: string,
    private readonly layerId: string,
    private readonly after: LayerMask | null,
  ) {}

  do(doc: Document): DirtySet {
    const layer = doc.masked(this.layerId);
    this.before = layer.mask ?? null;
    layer.mask = this.after;
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  undo(doc: Document): DirtySet {
    doc.masked(this.layerId).mask = this.before;
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  sizeBytes(): number {
    return 128 + (this.after ? this.after.grid.size * TILE_BYTES : 0);
  }

  tileHolders(): Iterable<TileHolder> {
    return [this.before, this.after].flatMap((m) => (m ? [m.grid] : []));
  }
}

/**
 * Edits a text layer (FR-TXT-01/02): its text and style, its position and its rendering, as one step. The
 * layer's tile grid is changed in place, like a paint command's.
 */
export class SetTextCommand implements Command {
  private before: { text: TextModel; transform: number[]; tiles: Map<TileKey, Tile | undefined> } | null =
    null;
  private readonly afterTiles: Map<TileKey, Tile | undefined>;

  constructor(
    readonly label: string,
    private readonly layerId: string,
    private readonly after: { text: TextModel; transform: number[]; tiles: TileGrid },
  ) {
    this.afterTiles = new Map(after.tiles.entries());
  }

  private install(
    doc: Document,
    text: TextModel,
    transform: number[],
    tiles: Map<TileKey, Tile | undefined>,
  ) {
    const layer = doc.layer(this.layerId);
    if (layer.type !== 'text') throw new Error(`${this.layerId} is not a text layer`);
    layer.text = text;
    layer.transform = transform;
    layer.tiles.clear();
    for (const [k, t] of tiles) layer.tiles.set(k, t);
    return { layerIds: [this.layerId], tiles: 'all' as const };
  }

  do(doc: Document): DirtySet {
    const layer = doc.layer(this.layerId);
    if (layer.type !== 'text') throw new Error(`${this.layerId} is not a text layer`);
    this.before ??= { text: layer.text, transform: layer.transform, tiles: new Map(layer.tiles.entries()) };
    return this.install(doc, this.after.text, this.after.transform, this.afterTiles);
  }

  undo(doc: Document): DirtySet {
    const b = this.before!;
    return this.install(doc, b.text, b.transform, b.tiles);
  }

  sizeBytes(): number {
    return 512 + (this.afterTiles.size + (this.before?.tiles.size ?? 0)) * TILE_BYTES;
  }

  tileHolders(): Iterable<TileHolder> {
    return this.before ? [this.afterTiles, this.before.tiles] : [this.afterTiles];
  }
}

/** Edits a shape layer (FR-PNT-08): its shape, position and rendering, as one step (like SetTextCommand). */
export class SetShapeCommand implements Command {
  private before: { shape: ShapeModel; transform: number[]; tiles: Map<TileKey, Tile | undefined> } | null =
    null;
  private readonly afterTiles: Map<TileKey, Tile | undefined>;

  constructor(
    readonly label: string,
    private readonly layerId: string,
    private readonly after: { shape: ShapeModel; transform: number[]; tiles: TileGrid },
  ) {
    this.afterTiles = new Map(after.tiles.entries());
  }

  private install(
    doc: Document,
    shape: ShapeModel,
    transform: number[],
    tiles: Map<TileKey, Tile | undefined>,
  ) {
    const layer = doc.layer(this.layerId);
    if (layer.type !== 'shape') throw new Error(`${this.layerId} is not a shape layer`);
    layer.shape = shape;
    layer.transform = transform;
    layer.tiles.clear();
    for (const [k, t] of tiles) layer.tiles.set(k, t);
    return { layerIds: [this.layerId], tiles: 'all' as const };
  }

  do(doc: Document): DirtySet {
    const layer = doc.layer(this.layerId);
    if (layer.type !== 'shape') throw new Error(`${this.layerId} is not a shape layer`);
    this.before ??= { shape: layer.shape, transform: layer.transform, tiles: new Map(layer.tiles.entries()) };
    return this.install(doc, this.after.shape, this.after.transform, this.afterTiles);
  }

  undo(doc: Document): DirtySet {
    const b = this.before!;
    return this.install(doc, b.shape, b.transform, b.tiles);
  }

  sizeBytes(): number {
    return 512 + (this.afterTiles.size + (this.before?.tiles.size ?? 0)) * TILE_BYTES;
  }

  tileHolders(): Iterable<TileHolder> {
    return this.before ? [this.afterTiles, this.before.tiles] : [this.afterTiles];
  }

  /** Dragging a slider in the options bar (e.g. stroke width) is one step. */
  mergeWith(next: Command): Command | null {
    if (!(next instanceof SetShapeCommand) || next.layerId !== this.layerId || !this.before) return null;
    const merged = new SetShapeCommand(this.label, this.layerId, next.after);
    merged.before = this.before;
    return merged;
  }
}

/** Layer › Layer Mask › Apply: the pixels with the mask baked into their alpha, and no mask (one step). */
export class ApplyLayerMaskCommand implements Command {
  readonly label = 'Apply Layer Mask';

  private readonly before: Map<TileKey, Tile | undefined>;
  private readonly after: Map<TileKey, Tile | undefined>;

  constructor(
    private readonly layerId: string,
    private readonly mask: LayerMask,
    before: ReadonlyMap<TileKey, Tile | undefined>,
    after: ReadonlyMap<TileKey, Tile | undefined>,
  ) {
    this.before = new Map(before);
    this.after = new Map(after);
  }

  tileHolders(): Iterable<TileHolder> {
    return [this.before, this.after, this.mask.grid];
  }

  private apply(
    doc: Document,
    tiles: ReadonlyMap<TileKey, Tile | undefined>,
    mask: LayerMask | null,
  ): DirtySet {
    const layer = doc.raster(this.layerId);
    for (const [key, tile] of tiles) layer.tiles.set(key, tile);
    layer.mask = mask;
    return { layerIds: [this.layerId], tiles: 'all' };
  }

  do(doc: Document): DirtySet {
    return this.apply(doc, this.after, null);
  }

  undo(doc: Document): DirtySet {
    return this.apply(doc, this.before, this.mask);
  }

  sizeBytes(): number {
    let n = 128;
    for (const t of this.after.values()) if (t) n += TILE_BYTES;
    return n;
  }
}
