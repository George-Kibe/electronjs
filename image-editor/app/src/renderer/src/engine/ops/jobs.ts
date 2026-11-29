import { tileRange } from '@shared/iep-schema';
import { createTile, TILE_BYTES, TileGrid, type TileKey } from '../tiles/tile';
import { snapshotLayers, type LayerSnapshot } from '../io/snapshot';
import { resampleGrid, rotateArbitraryGrid, type ResampleFilter } from './resample';
import { affineGrid, invertAlpha, sourceOver, type Transform2D } from './affine';
import { modifySelection, type ClipTiles, type ModifyOp } from './modify';
import { adjustTiles, prepareAdjustment, type Adjustment } from './adjust';
import { applyFilter, type Filter } from './filters';
import { histogramOf, packHistogram } from './histogram';
import { trimContent, type TrimBasis } from './trim';
import { colorRange, magicWand, type WandOptions } from './wand';
import { fillRegion } from './fill';
import { paintGradient, type GradientFill } from './gradient';
import { computeEffects } from './effects';
import type { BlendMode, LayerStyles } from '../doc/document';
import { compositeTile, type FlatLayer } from '../doc/flatten';
import type { ModelId } from '@shared/models';

/**
 * Pixel jobs too heavy for the UI thread (docs/02 §5.6): Image Size and arbitrary rotation. Pure, so the ops
 * worker and in-thread callers (tests, a missing worker) run the same code. Tiles cross as plain bytes.
 */
export type Size = { width: number; height: number };
export type LayerTiles = { id: string; tiles: Array<[TileKey, Uint8Array]> };

export type OpsJob =
  | { op: 'resample'; layers: LayerTiles[]; src: Size; dst: Size; filter: ResampleFilter }
  | { op: 'rotate'; layers: LayerTiles[]; src: Size; dst: Size; degrees: number }
  /** Magic Wand (FR-SEL-03): the result is one LayerTiles, id 'mask', of 256×256 one-byte mask tiles. */
  | { op: 'wand'; layers: LayerSnapshot[]; size: Size; seed: { x: number; y: number }; options: WandOptions }
  /** Select › Modify (FR-SEL-05) of the selection in `tiles`. */
  | {
      op: 'modify';
      tiles: ClipTiles;
      bounds: { x0: number; y0: number; x1: number; y1: number };
      size: Size;
      modify: ModifyOp;
    }
  /**
   * Free Transform (FR-TRF-04): each layer re-rasterized under `matrix` (document px → document px).
   * `inverted`: layers (reveal-all masks) whose missing tiles mean opaque, so they transform inverted.
   * `beneath`: for a transformed selection, what stays of each layer; the result goes over it.
   */
  | {
      op: 'affine';
      layers: LayerTiles[];
      size: Size;
      matrix: Transform2D;
      inverted?: string[];
      beneath?: LayerTiles[];
    }
  /** Image › Adjustments (FR-ADJ-01): one layer adjusted, within the selection (one-byte tiles) if any. */
  | {
      op: 'adjust';
      layer: LayerTiles;
      adjustment: Adjustment;
      selection: Array<[TileKey, Uint8Array]> | null;
    }
  /**
   * Filter › … (FR-FLT-01): `keys` limits the output to these tiles (the preview's view; null = the
   * canvas). Empty tiles in the result mean "now transparent".
   */
  | {
      op: 'filter';
      layer: LayerTiles;
      filter: Filter;
      size: Size;
      selection: Array<[TileKey, Uint8Array]> | null;
      keys: TileKey[] | null;
      preserveAlpha: boolean;
    }
  /** Histogram (FR-ADJ-02/03) of the composite of `layers`, within the selection (one-byte tiles) if any. */
  | {
      op: 'histogram';
      layers: LayerSnapshot[];
      size: Size;
      selection: Array<[TileKey, Uint8Array]> | null;
    }
  /**
   * Paint Bucket (FR-PNT-03): the Magic Wand's region from `seed` in `sample` (the layer itself, or all
   * layers), filled with `color` on `layer` within the selection. The result is the changed tiles.
   */
  | {
      op: 'fill';
      layer: LayerTiles;
      sample: LayerSnapshot[];
      size: Size;
      seed: { x: number; y: number };
      options: WandOptions;
      color: [number, number, number];
      selection: Array<[TileKey, Uint8Array]> | null;
      preserveAlpha: boolean;
    }
  /**
   * Gradient (FR-PNT-04): `fill` drawn onto `layer` within the selection; `keys` limits it to those tiles
   * (a band of the worker pool; null = the canvas). The result is the changed tiles.
   */
  | {
      op: 'gradient';
      layer: LayerTiles;
      size: Size;
      fill: GradientFill;
      selection: Array<[TileKey, Uint8Array]> | null;
      preserveAlpha: boolean;
      keys: TileKey[] | null;
    }
  /**
   * Layer styles (FR-LAY-07): one layer's effects from its tiles and enabled mask. The result has one entry
   * per computed effect, ids 'shadow', 'glow' and 'stroke'.
   */
  | {
      op: 'effects';
      layer: LayerTiles;
      mask: { tiles: LayerTiles['tiles']; background: number } | null;
      styles: LayerStyles;
    }
  /**
   * Remove Background / Select Subject (FR-AI-01/02): the composite of `layers` segmented by `model`. Runs
   * in the AI worker (lib/ai.ts), never in runOpsJob. The result is one LayerTiles, id 'mask': RGBA mask
   * tiles ('mask') or one-byte selection tiles ('selection').
   */
  | { op: 'segment'; model: ModelId; layers: LayerSnapshot[]; size: Size; output: 'mask' | 'selection' }
  /**
   * Edit › Fade (FR-FLT-02): the last filter's or adjustment's result (`after`) blended back over the
   * pixels before it by `opacity` and `mode`, as the compositor previews it. The result is the whole
   * layer, id `layerId`. With `preserveAlpha`, the alpha stays the one before.
   */
  | {
      op: 'fade';
      layerId: string;
      before: LayerTiles;
      after: LayerTiles;
      opacity: number;
      mode: BlendMode;
      preserveAlpha: boolean;
    }
  /** Image › Trim (FR-TRF-06): the composite pixels to keep, as a mask. */
  | { op: 'trim'; layers: LayerSnapshot[]; size: Size; basis: TrimBasis }
  /** Select › Color Range (FR-SEL-05). */
  | {
      op: 'colorRange';
      layers: LayerSnapshot[];
      size: Size;
      color: [number, number, number];
      fuzziness: number;
    };

export function toGrid(tiles: LayerTiles['tiles']): TileGrid {
  const grid = new TileGrid();
  for (const [key, bytes] of tiles) {
    if (bytes.byteLength !== TILE_BYTES) throw new RangeError(`Tile ${key} has the wrong size`);
    grid.set(key, createTile(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
  }
  return grid;
}

export function fromGrid(id: string, grid: TileGrid): LayerTiles {
  return {
    id,
    tiles: [...grid.entries()].map(([k, t]) => [
      k,
      new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength),
    ]),
  };
}

/** Runs a job; `onProgress` gets 0..1. */
export function runOpsJob(job: OpsJob, onProgress?: (p: number) => void): LayerTiles[] {
  if (job.op === 'segment') throw new Error('Segmentation runs in the AI worker.');
  if (job.op === 'wand' || job.op === 'modify' || job.op === 'colorRange' || job.op === 'trim') {
    const tiles =
      job.op === 'wand'
        ? magicWand(snapshotLayers(job.layers), job.size, job.seed, job.options)
        : job.op === 'modify'
          ? modifySelection(job.tiles, job.bounds, job.size, job.modify)
          : job.op === 'trim'
            ? trimContent(snapshotLayers(job.layers), job.size, job.basis)
            : colorRange(snapshotLayers(job.layers), job.size, job.color, job.fuzziness);
    onProgress?.(1);
    return [{ id: 'mask', tiles }];
  }
  if (job.op === 'fade') {
    const before = new Map(job.before.tiles);
    const after = new Map(job.after.tiles);
    const flat: FlatLayer[] = [
      {
        kind: 'raster',
        visible: true,
        opacity: 1,
        fillOpacity: 1,
        blendMode: 'normal',
        tile: (k) => before.get(k),
      },
      {
        kind: 'raster',
        visible: true,
        opacity: job.opacity,
        fillOpacity: 1,
        blendMode: job.mode,
        tile: (k) => after.get(k),
      },
    ];
    const tiles: Array<[TileKey, Uint8Array]> = [];
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const t = compositeTile(flat, key);
      if (job.preserveAlpha) {
        const b = before.get(key);
        for (let i = 3; i < t.length; i += 4) {
          t[i] = b ? b[i]! : 0;
          if (t[i] === 0) t[i - 3] = t[i - 2] = t[i - 1] = 0;
        }
      }
      let any = false;
      for (let i = 3; i < t.length; i += 4)
        if (t[i] !== 0) {
          any = true;
          break;
        }
      if (any) tiles.push([key, new Uint8Array(t.buffer, t.byteOffset, t.byteLength)]);
    }
    onProgress?.(1);
    return [{ id: job.layerId, tiles }];
  }
  if (job.op === 'effects') {
    const m = job.mask ? new Map(job.mask.tiles) : null;
    const mask = m ? { tile: (k: TileKey) => m.get(k), background: job.mask!.background } : null;
    const fx = computeEffects(new Map(job.layer.tiles), mask, job.styles);
    onProgress?.(1);
    return (['shadow', 'glow', 'stroke'] as const).flatMap((id) => {
      const tiles = fx[id];
      return tiles ? [{ id, tiles: [...tiles] }] : [];
    });
  }
  if (job.op === 'fill') {
    const region = magicWand(snapshotLayers(job.sample), job.size, job.seed, job.options);
    const selection = job.selection ? new Map(job.selection) : null;
    const tiles = fillRegion(new Map(job.layer.tiles), region, job.color, selection, job.preserveAlpha);
    onProgress?.(1);
    return [{ id: job.layer.id, tiles }];
  }
  if (job.op === 'gradient') {
    const selection = job.selection ? new Map(job.selection) : null;
    const tiles = paintGradient(
      new Map(job.layer.tiles),
      job.size,
      job.fill,
      selection,
      job.preserveAlpha,
      job.keys,
    );
    onProgress?.(1);
    return [{ id: job.layer.id, tiles }];
  }
  if (job.op === 'filter') {
    const tiles = applyFilter(
      job.filter,
      {
        tiles: new Map(job.layer.tiles),
        size: job.size,
        selection: job.selection ? new Map(job.selection) : null,
        keys: job.keys ? new Set(job.keys) : null,
        preserveAlpha: job.preserveAlpha,
      },
      (done, total) => onProgress?.(done / total),
    );
    return [{ id: job.layer.id, tiles }];
  }
  if (job.op === 'histogram') {
    const h = histogramOf(
      snapshotLayers(job.layers),
      job.size,
      job.selection ? new Map(job.selection) : null,
    );
    onProgress?.(1);
    return [{ id: 'histogram', tiles: [['0,0', packHistogram(h)]] }];
  }
  if (job.op === 'adjust') {
    const selection = job.selection ? new Map(job.selection) : null;
    const tiles = adjustTiles(job.layer.tiles, prepareAdjustment(job.adjustment), selection, (done, total) =>
      onProgress?.(done / total),
    );
    return [{ id: job.layer.id, tiles: tiles as Array<[TileKey, Uint8Array]> }];
  }
  if (job.op === 'affine') {
    const range = tileRange(job.size.width, job.size.height);
    const inverted = new Set(job.inverted);
    const beneath = new Map(job.beneath?.map((l) => [l.id, l.tiles]));
    return job.layers.map((layer, i) => {
      const flip = inverted.has(layer.id);
      const src = toGrid(layer.tiles);
      const moved = affineGrid(flip ? invertAlpha(src) : src, job.matrix, range, (done, rows) =>
        onProgress?.((i + done / rows) / Math.max(1, job.layers.length)),
      );
      const under = beneath.get(layer.id);
      const out = flip ? invertAlpha(moved) : under ? sourceOver(moved, toGrid(under)) : moved;
      return fromGrid(layer.id, out);
    });
  }
  const range = tileRange(job.dst.width, job.dst.height);
  const total = Math.max(1, job.layers.length);
  return job.layers.map((layer, i) => {
    const progress = (done: number, rows: number) => onProgress?.((i + done / rows) / total);
    const grid = toGrid(layer.tiles);
    const out =
      job.op === 'resample'
        ? resampleGrid(grid, job.src, job.dst, job.filter, range, progress)
        : rotateArbitraryGrid(grid, job.src, job.dst, job.degrees, range, progress);
    return fromGrid(layer.id, out);
  });
}
