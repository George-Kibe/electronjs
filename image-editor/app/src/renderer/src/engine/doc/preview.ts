import { layerToSnapshot, snapshotLayers, type EffectsSnapshot, type LayerSnapshot } from '../io/snapshot';
import { TILE_SIZE, tileKey, type TileGrid, type TileKey } from '../tiles/tile';
import type { Document, Layer } from './document';
import { cachedEffects, type EffectPass } from './effects-cache';
import { compositeSpan, type FlatLayer } from './flatten';

/**
 * Small pictures of a document: the `.iep` preview, thumbnails, the Navigator. Each of their pixels is the mean of 2×2
 * points of the composite, so that thin strokes do not vanish entirely.
 *
 * Nothing but these points is looked at. So a worker can make the picture from a copy of them instead of the whole
 * document: for the preview of 24 MP that is a ninth of the pixels.
 */
export type Picture = { width: number; height: number; rgba: Uint8ClampedArray };

type Tiles = Array<[TileKey, Uint8Array]>;

/** The size of the picture, and the columns and rows of the document that its points lie in: two for each pixel. */
type Points = { width: number; height: number; x: Int32Array; y: Int32Array };

function pointsOf(width: number, height: number, maxSide: number): Points {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const along = (pixels: number, size: number) => {
    const places = new Int32Array(pixels * 2);
    for (let i = 0; i < places.length; i++) {
      const at = (i >> 1) + (i % 2 === 0 ? 0.25 : 0.75);
      places[i] = Math.min(size - 1, Math.floor(at / scale));
    }
    return places;
  };
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { width: w, height: h, x: along(w, width), y: along(h, height) };
}

/** A tile with points on it: their columns and rows, and where in the tile each one is, row by row. */
type PointTile = { key: TileKey; cols: [from: number, to: number]; rows: [from: number, to: number] };

function tilesOf({ x, y }: Points): PointTile[] {
  const runs = (places: Int32Array) => {
    const out: Array<{ tile: number; range: [number, number] }> = [];
    places.forEach((v, i) => {
      const tile = Math.floor(v / TILE_SIZE);
      if (out.at(-1)?.tile !== tile) out.push({ tile, range: [i, i] });
      out.at(-1)!.range[1] = i + 1;
    });
    return out;
  };
  const cols = runs(x);
  return runs(y).flatMap((r) =>
    cols.map((c) => ({ key: tileKey(c.tile, r.tile), cols: c.range, rows: r.range })),
  );
}

function placesOn({ cols, rows }: PointTile, { x, y }: Points): Uint32Array {
  const places = new Uint32Array((cols[1] - cols[0]) * (rows[1] - rows[0]));
  let p = 0;
  for (let r = rows[0]; r < rows[1]; r++) {
    const row = (y[r]! % TILE_SIZE) * TILE_SIZE;
    for (let c = cols[0]; c < cols[1]; c++) places[p++] = row + (x[c]! % TILE_SIZE);
  }
  return places;
}

/** The pixels of a tile at these places. */
function pick(tile: Uint8Array | Uint8ClampedArray, places: Uint32Array): Uint8Array<ArrayBuffer> {
  const from = new Uint32Array(tile.buffer, tile.byteOffset, tile.byteLength / 4);
  const out = new Uint32Array(places.length);
  for (let p = 0; p < places.length; p++) out[p] = from[places[p]!]!;
  return new Uint8Array(out.buffer);
}

/** Draws the picture. `layersOn` gives the layers with only those places in their tiles. */
function draw(points: Points, layersOn: (places: Uint32Array) => readonly FlatLayer[]): Picture {
  const { width, height } = points;
  const sums = new Uint32Array(width * height * 4);
  for (const tile of tilesOf(points)) {
    const places = placesOn(tile, points);
    const acc = new Float32Array(places.length * 4);
    compositeSpan(layersOn(places), tile.key, acc, 0, places.length, 0, places);
    let i = 0;
    for (let r = tile.rows[0]; r < tile.rows[1]; r++)
      for (let c = tile.cols[0]; c < tile.cols[1]; c++, i += 4) {
        const a = acc[i + 3]!;
        if (a <= 0) continue;
        const alpha = Math.round(Math.min(1, a) * 255);
        const o = ((r >> 1) * width + (c >> 1)) * 4;
        for (let k = 0; k < 3; k++) sums[o + k]! += Math.round(Math.min(1, acc[i + k]! / a) * 255) * alpha;
        sums[o + 3]! += alpha;
      }
  }
  const rgba = new Uint8ClampedArray(sums.length);
  for (let o = 0; o < rgba.length; o += 4) {
    const a = sums[o + 3]!;
    if (a === 0) continue;
    for (let k = 0; k < 3; k++) rgba[o + k] = Math.round(sums[o + k]! / a);
    rgba[o + 3] = Math.round(a / 4);
  }
  return { width, height, rgba };
}

/** A small picture of these layers, at most `maxSide` pixels wide and high. */
export function flattenPreview(
  layers: readonly FlatLayer[],
  width: number,
  height: number,
  maxSide: number,
): Picture {
  const only = (nodes: readonly FlatLayer[], places: Uint32Array): FlatLayer[] => {
    const cut = <T extends { tile(key: TileKey): Uint8Array | Uint8ClampedArray | undefined }>(of: T): T => ({
      ...of,
      tile: (key: TileKey) => {
        const tile = of.tile(key);
        return tile && pick(tile, places);
      },
    });
    return nodes.map((l) => {
      if (l.kind === 'group') return { ...l, children: only(l.children, places) };
      const mask = l.mask ? cut(l.mask) : null;
      if (l.kind === 'adjustment') return { ...l, mask };
      const effects = l.effects && { below: l.effects.below.map(cut), above: l.effects.above.map(cut) };
      return { ...cut(l), mask, effects };
    });
  };
  return draw(pointsOf(width, height, maxSide), (places) => only(layers, places));
}

/** What a preview is made from, as plain data. Tiles are the document's own, not copies. */
export type PreviewSource = { width: number; height: number; layers: LayerSnapshot[] };
/** The same cut down to the points of a picture of at most `maxSide` pixels: small enough to hand to a worker. */
export type PreviewSample = PreviewSource & { maxSide: number };

/** Layers with their effects (FR-LAY-07) as they were last drawn. Computing them anew would hold up the page. */
export function previewSource(doc: Document): PreviewSource {
  const tilesOfGrid = (grid: TileGrid) =>
    [...grid.entries()].map(([key, { data }]): [TileKey, Uint8Array] => [
      key,
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    ]);
  const pass = (p: EffectPass) => ({ ...p, tiles: tilesOfGrid(p.tiles) });
  const layer = (l: Layer): LayerSnapshot => {
    const copy = layerToSnapshot(l);
    if (l.type === 'group') return { ...copy, children: l.children.map(layer) } as LayerSnapshot;
    if (l.type === 'adjustment') return copy;
    const drawn = cachedEffects(l);
    const effects = drawn && { below: drawn.below.map(pass), above: drawn.above.map(pass) };
    return { ...copy, styles: null, effects } as LayerSnapshot;
  };
  return { width: doc.width, height: doc.height, layers: doc.layers.map(layer) };
}

/**
 * Copies what a preview looks at. For a large document that takes the page a while, so `pause` is awaited after every
 * tile. `buffers` are those of the copies, for handing them to a worker: never the document's own.
 */
export async function samplePreview(
  source: PreviewSource,
  maxSide: number,
  pause: () => Promise<void> | void = () => undefined,
): Promise<{ sample: PreviewSample; buffers: ArrayBuffer[] }> {
  const { width, height } = source;
  const copies: Array<{ from: Map<TileKey, Uint8Array>; to: Tiles }> = [];
  const copyOf = (tiles: Tiles): Tiles => {
    const to: Tiles = [];
    copies.push({ from: new Map(tiles), to });
    return to;
  };
  const copyEffects = (e: EffectsSnapshot): EffectsSnapshot => ({
    below: e.below.map((p) => ({ ...p, tiles: copyOf(p.tiles) })),
    above: e.above.map((p) => ({ ...p, tiles: copyOf(p.tiles) })),
  });
  const layer = (l: LayerSnapshot): LayerSnapshot => {
    // What is hidden is not looked at.
    if (l.type === 'group') return { ...l, children: l.visible ? l.children.map(layer) : [] };
    const mask = l.visible && l.mask?.enabled ? { ...l.mask, tiles: copyOf(l.mask.tiles) } : null;
    if (l.type === 'adjustment') return { ...l, mask };
    const effects = l.visible && l.effects ? copyEffects(l.effects) : null;
    return { ...l, tiles: l.visible ? copyOf(l.tiles) : [], mask, styles: null, effects };
  };
  const layers = source.layers.map(layer);
  const points = pointsOf(width, height, maxSide);
  const buffers: ArrayBuffer[] = [];
  for (const tile of tilesOf(points)) {
    const places = placesOn(tile, points);
    for (const { from, to } of copies) {
      const data = from.get(tile.key);
      if (!data) continue;
      const copy = pick(data, places);
      to.push([tile.key, copy]);
      buffers.push(copy.buffer);
    }
    await pause();
  }
  return { sample: { width, height, maxSide, layers }, buffers };
}

/** The picture of a sample. */
export function drawPreview({ width, height, maxSide, layers }: PreviewSample): Picture {
  const flat = snapshotLayers(layers);
  return draw(pointsOf(width, height, maxSide), () => flat);
}
