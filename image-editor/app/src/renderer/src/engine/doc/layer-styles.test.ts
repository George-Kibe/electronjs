import { describe, expect, it } from 'vitest';
import { History } from '../history/history';
import { TileGrid } from '../tiles/tile';
import { createRasterLayer, Document, type LayerStyles, type RasterLayer } from './document';
import { cachedEffects, effectsFresh, layerEffects } from './effects-cache';
import { compositePixel, liveLayers } from './flatten';
import { SetLayerPropsCommand } from './commands';
import { mergeDown, mergeVisible } from './layer-ops';
import { snapshotLayers, toSnapshot } from '../io/snapshot';

/** A 20×20 opaque blue square at (40, 40) on a 100×100 layer. */
function square(styles?: LayerStyles): RasterLayer {
  const rgba = new Uint8Array(100 * 100 * 4);
  for (let y = 40; y < 60; y++) for (let x = 40; x < 60; x++) rgba.set([0, 0, 255, 255], (y * 100 + x) * 4);
  return createRasterLayer('Square', TileGrid.fromRgba(100, 100, rgba), styles ? { styles } : {});
}

const red = {
  enabled: true,
  color: [255, 0, 0] as [number, number, number],
  opacity: 1,
  blendMode: 'normal' as const,
};
const STROKE: LayerStyles = { stroke: { ...red, size: 4, position: 'outside' } };
const SHADOW: LayerStyles = {
  dropShadow: { ...red, color: [0, 0, 0], angle: 90, distance: 10, spread: 1, size: 0 },
};

describe('layer styles in the compositor (FR-LAY-07)', () => {
  it('draws a stroke around the layer and a shadow beneath it', () => {
    const doc = new Document(100, 100, [square(STROKE)]);
    expect(compositePixel(liveLayers(doc.layers), 38, 50)).toEqual([255, 0, 0, 255]); // in the stroke
    expect(compositePixel(liveLayers(doc.layers), 50, 50)).toEqual([0, 0, 255, 255]); // the layer itself
    expect(compositePixel(liveLayers(doc.layers), 30, 50)[3]).toBe(0);
    const shadowed = new Document(100, 100, [square(SHADOW)]);
    // Light from above (90°): the shadow falls 10 px down, under the square where they overlap.
    expect(compositePixel(liveLayers(shadowed.layers), 50, 65)).toEqual([0, 0, 0, 255]);
    expect(compositePixel(liveLayers(shadowed.layers), 50, 55)).toEqual([0, 0, 255, 255]);
    expect(compositePixel(liveLayers(shadowed.layers), 50, 35)[3]).toBe(0);
  });

  it('fill opacity fades the pixels but not the effects; opacity fades both', () => {
    const l = square(STROKE);
    l.fillOpacity = 0;
    expect(compositePixel(liveLayers([l]), 50, 50)[3]).toBe(0);
    expect(compositePixel(liveLayers([l]), 38, 50)).toEqual([255, 0, 0, 255]);
    l.opacity = 0.5;
    expect(compositePixel(liveLayers([l]), 38, 50)[3]).toBe(128);
  });

  it('a disabled effect, or opacity 0, draws nothing; the same layer and grid reuse the computed effects', () => {
    const l = square({ stroke: { ...STROKE.stroke!, enabled: false } });
    expect(layerEffects(l)).toBeNull();
    l.styles = STROKE;
    expect(effectsFresh(l)).toBe(false);
    const first = layerEffects(l)!;
    expect(effectsFresh(l)).toBe(true);
    expect(layerEffects(l)!.above[0]!.tiles).toBe(first.above[0]!.tiles);
    // Opacity and blend mode are applied when drawing: no recompute.
    l.styles = { stroke: { ...STROKE.stroke!, opacity: 0.5 } };
    expect(effectsFresh(l)).toBe(true);
    expect(cachedEffects(l)!.above[0]!.opacity).toBe(0.5);
    // Changing its size, or the pixels, makes them stale.
    l.styles = { stroke: { ...STROKE.stroke!, size: 6 } };
    expect(effectsFresh(l)).toBe(false);
    layerEffects(l);
    l.tiles.set('0,0', undefined);
    expect(effectsFresh(l)).toBe(false);
  });

  it('a layer change through a command coalesces into one "Layer Style" step and undoes', () => {
    const l = square();
    const doc = new Document(100, 100, [l]);
    const history = new History(doc);
    history.execute(new SetLayerPropsCommand(l.id, { styles: STROKE }), { coalesce: true });
    history.execute(new SetLayerPropsCommand(l.id, { styles: { stroke: { ...STROKE.stroke!, size: 8 } } }), {
      coalesce: true,
    });
    expect(history.entries()).toHaveLength(1);
    expect(history.top?.label).toBe('Layer Style');
    expect(compositePixel(liveLayers(doc.layers), 33, 50)).toEqual([255, 0, 0, 255]);
    history.undo();
    expect(l.styles ?? null).toBeNull();
    expect(compositePixel(liveLayers(doc.layers), 38, 50)[3]).toBe(0);
  });

  it('merging bakes the effects into pixels, including beyond the layer’s tiles', () => {
    // The square sits at a tile's edge, so the stroke reaches into the next tile.
    const rgba = new Uint8Array(512 * 256 * 4);
    for (let y = 100; y < 120; y++)
      for (let x = 236; x < 256; x++) rgba.set([0, 0, 255, 255], (y * 512 + x) * 4);
    const top = createRasterLayer('Top', TileGrid.fromRgba(512, 256, rgba), { styles: STROKE });
    expect([...top.tiles.keys()]).toEqual(['0,0']);
    const below = createRasterLayer('Below');
    const doc = new Document(512, 256, [below, top]);
    new History(doc).execute(mergeDown(doc, top.id)!);
    const merged = doc.layers[0] as RasterLayer;
    expect(doc.layers).toHaveLength(1);
    expect(merged.tiles.pixel(258, 110)).toEqual([255, 0, 0, 255]);
    expect(merged.styles ?? null).toBeNull();

    const doc2 = new Document(100, 100, [square(STROKE), createRasterLayer('Empty')]);
    new History(doc2).execute(mergeVisible(doc2)!);
    const flat = doc2.layers[0] as RasterLayer;
    expect(flat.styles ?? null).toBeNull();
    expect(flat.tiles.pixel(38, 50)).toEqual([255, 0, 0, 255]);
  });

  it('worker snapshots composite the same effects (export, flatten in the files worker)', () => {
    const doc = new Document(100, 100, [square({ ...STROKE, ...SHADOW })]);
    const flat = snapshotLayers(toSnapshot(doc).layers);
    for (const [x, y] of [
      [38, 50],
      [50, 65],
      [50, 50],
      [30, 30],
    ] as const)
      expect(compositePixel(flat, x, y)).toEqual(compositePixel(liveLayers(doc.layers), x, y));
  });
});
