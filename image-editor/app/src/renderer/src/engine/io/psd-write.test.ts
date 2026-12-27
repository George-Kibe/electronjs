import { readPsd } from 'ag-psd';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iccDescription } from '@shared/image/icc';
import {
  BLEND_MODES,
  createRasterLayer,
  createShapeLayer,
  createTextLayer,
  Document,
  type LayerStyles,
} from '../doc/document';
import { flatten } from '../doc/flatten';
import { ADJUSTMENT_KINDS, defaultAdjustment, type Adjustment } from '../ops/adjust';
import { DEFAULT_SHAPE_STYLE, shapeModel } from '../shape/shape';
import { DEFAULT_TEXT_STYLE, modelFromRuns } from '../text/text';
import { TileGrid } from '../tiles/tile';
import { readPsdFile } from './psd';
import { applyFonts } from './psd-fonts';
import { writePsdFile } from './psd-write';
import { snapshotLayers, toSnapshot, type DocSnapshot, type LayerSnapshot } from './snapshot';

const FIXTURES = join(import.meta.dirname, '../../../../../test/fixtures/psd');
const LIMIT = { maxBytes: 512 * 1024 * 1024 };
const roundTrip = (doc: DocSnapshot) => readPsdFile(writePsdFile(doc).bytes, LIMIT);

/** The tree without ids and pixels, numbers rounded: what a round trip must keep. */
function shape(layers: LayerSnapshot[]): unknown[] {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return layers.map((l) => {
    const base = {
      name: l.name,
      type: l.type,
      visible: l.visible,
      opacity: r2(l.opacity),
      fill: r2(l.fillOpacity),
      blend: l.blendMode,
      locks: l.locks,
      clipped: l.type === 'group' ? false : l.clipped,
    };
    if (l.type === 'group')
      return { ...base, passThrough: l.passThrough, collapsed: l.collapsed, children: shape(l.children) };
    const mask = l.mask && { background: l.mask.background, enabled: l.mask.enabled };
    if (l.type === 'adjustment') return { ...base, adjustment: l.adjustment, mask };
    return {
      ...base,
      mask,
      styles: 'styles' in l ? (l.styles ?? null) : null,
      ...(l.type === 'text'
        ? {
            text: {
              ...l.text,
              paragraphs: l.text.paragraphs.map((p) => ({
                ...p,
                lineHeight: r2(p.lineHeight),
                runs: p.runs.map((r) => ({ ...r, letterSpacing: r2(r.letterSpacing) })),
              })),
            },
            origin: [l.transform[2], l.transform[5]],
          }
        : {}),
    };
  });
}

/** The largest per-channel difference between the composites of two documents. */
function compositeDiff(a: DocSnapshot, b: DocSnapshot): number {
  const fa = flatten(snapshotLayers(a.layers), a.width, a.height);
  const fb = flatten(snapshotLayers(b.layers), b.width, b.height);
  let worst = 0;
  for (let i = 0; i < fa.length; i++) worst = Math.max(worst, Math.abs(fa[i]! - fb[i]!));
  return worst;
}

describe('PSD export (FR-DOC-08), round trip import → export → import (NFR-QUAL-02, T-IO-05)', () => {
  it('keeps groups, masks, clipping, text, adjustments, styles and blend modes; the composite matches', () => {
    const first = readPsdFile(new Uint8Array(readFileSync(join(FIXTURES, 'layered.psd'))), LIMIT).doc;
    const second = roundTrip(first).doc;
    expect(shape(second.layers)).toEqual(shape(first.layers));
    expect(second.ppi).toBeCloseTo(first.ppi);
    expect(second.guides).toEqual(first.guides);
    expect(compositeDiff(first, second)).toBeLessThanOrEqual(1);
    // Mask pixels come back exactly.
    const red = (l: LayerSnapshot[]): LayerSnapshot | undefined =>
      l.flatMap((x) => (x.type === 'group' ? [red(x.children)] : [x])).find((x) => x?.name === 'Red');
    const [m1, m2] = [red(first.layers), red(second.layers)].map((l) =>
      l && l.type === 'raster' ? l.mask : null,
    );
    expect(new Map(m2!.tiles).get('0,0')).toEqual(new Map(m1!.tiles).get('0,0'));
  });

  it('every adjustment kind, at its defaults and changed, comes back as it went', () => {
    const changed: Adjustment[] = [
      { kind: 'brightness-contrast', brightness: 40, contrast: -20, legacy: true },
      { kind: 'exposure', exposure: 1.5, offset: -0.1, gamma: 0.8 },
      { kind: 'vibrance', vibrance: 30, saturation: -10 },
      { kind: 'hue-saturation', hue: 200, saturation: 50, lightness: -10, colorize: true },
      {
        kind: 'color-balance',
        shadows: [10, -5, 0],
        midtones: [0, 20, -30],
        highlights: [5, 5, 5],
        preserveLuminosity: false,
      },
      { kind: 'black-white', weights: { r: 10, y: 20, g: 30, c: 40, b: 50, m: 60 }, tint: [200, 180, 140] },
      { kind: 'photo-filter', color: [0, 100, 200], density: 60, preserveLuminosity: false },
      { kind: 'posterize', levels: 6 },
      { kind: 'threshold', level: 99 },
    ];
    const all = [...ADJUSTMENT_KINDS.map((k) => defaultAdjustment(k)), ...changed];
    const doc = new Document(
      32,
      32,
      [createRasterLayer('Background', TileGrid.filled(32, 32, [120, 60, 200, 255]))],
      { name: 'adj' },
    );
    const snap = toSnapshot(doc);
    snap.layers.push(
      ...all.map((adjustment, i): LayerSnapshot => ({
        id: `a${i}`,
        name: `A${i}`,
        visible: true,
        opacity: 1,
        fillOpacity: 1,
        blendMode: 'normal',
        locks: { all: false, pixels: false, position: false, transparency: false },
        clipped: false,
        type: 'adjustment',
        adjustment,
      })),
    );
    const back = roundTrip(snap).doc.layers.slice(1);
    // PSD stores some settings (Exposure) as 32-bit floats.
    const f32 = (v: unknown): unknown =>
      typeof v === 'number'
        ? Math.fround(v)
        : Array.isArray(v)
          ? v.map(f32)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f32(x)]))
            : v;
    expect(back.map((l) => f32(l.type === 'adjustment' ? l.adjustment : l.type))).toEqual(all.map(f32));
  });

  it('every blend mode, pass-through and isolated groups, disabled and reveal-all masks, all styles', () => {
    const styles: LayerStyles = {
      dropShadow: {
        enabled: true,
        color: [1, 2, 3],
        opacity: 0.5,
        blendMode: 'multiply',
        angle: 45,
        distance: 9,
        spread: 0.3,
        size: 12,
      },
      outerGlow: {
        enabled: true,
        color: [250, 240, 100],
        opacity: 0.8,
        blendMode: 'screen',
        spread: 0.1,
        size: 7,
      },
      stroke: {
        enabled: true,
        color: [200, 0, 0],
        opacity: 1,
        blendMode: 'normal',
        size: 2,
        position: 'center',
      },
    };
    const layers = BLEND_MODES.map((blendMode, i) =>
      createRasterLayer(`M${i}`, TileGrid.filled(16, 16, [i * 12, 100, 200 - i * 10, 200]), {
        blendMode,
        // PSD keeps opacity as a byte: 0.8 is exactly 204/255, so the composite can match exactly.
        opacity: 0.8,
        ...(i === 0 ? { styles } : {}),
      }),
    );
    const mask = new TileGrid();
    const doc = new Document(64, 64, [
      createRasterLayer('Background', TileGrid.filled(64, 64, [255, 255, 255, 255])),
      ...layers,
    ]);
    const snap = toSnapshot(doc);
    const m0 = snap.layers[1]!;
    if (m0.type === 'raster')
      m0.mask = {
        background: 255,
        enabled: false,
        linked: true,
        tiles: [...mask.entries()].map(([k, t]) => [k, new Uint8Array(t.data)]),
      };
    snap.layers = [
      snap.layers[0]!,
      {
        ...snap.layers[1]!,
        id: 'g',
        type: 'group',
        name: 'Pass',
        passThrough: true,
        collapsed: false,
        children: snap.layers.slice(1, 10),
      } as LayerSnapshot,
      {
        id: 'h',
        type: 'group',
        name: 'Iso',
        passThrough: false,
        collapsed: true,
        children: snap.layers.slice(10),
        visible: true,
        opacity: 0.6,
        fillOpacity: 1,
        blendMode: 'overlay',
        locks: { all: false, pixels: false, position: false, transparency: false },
        clipped: false,
      },
    ];
    const back = roundTrip(snap);
    expect(shape(back.doc.layers)).toEqual(shape(snap.layers));
    expect(back.notices).toEqual([]);
    expect(compositeDiff(snap, back.doc)).toBeLessThanOrEqual(1);
  });

  it('text in a generic family keeps its runs, weight and italic, and stays editable without any fonts', () => {
    const style = { ...DEFAULT_TEXT_STYLE, size: 30, align: 'center' as const };
    const model = modelFromRuns(
      [
        [{ text: 'Big ' }, { text: 'bold', weight: 700, color: [200, 0, 0, 1] }],
        [{ text: 'next line', size: 20 }],
      ],
      style,
    );
    const text = createTextLayer('Title', model, { x: 12, y: 8 }, TileGrid.filled(60, 40, [0, 0, 0, 255]));
    model.paragraphs[0]!.runs[0]!.font.style = 'italic';
    const doc = new Document(100, 60, [
      createRasterLayer('Background', TileGrid.filled(100, 60, [255, 255, 255, 255])),
      text,
    ]);
    const back = roundTrip(toSnapshot(doc)).doc;
    expect(applyFonts(back, [])).toEqual([]);
    const t = back.layers[1]!;
    if (t.type !== 'text') throw new Error('stays text');
    expect(shape([t])).toEqual(shape([toSnapshot(doc).layers[1]!]));
  });

  it('says that its colours are sRGB', () => {
    const { doc } = readPsdFile(new Uint8Array(readFileSync(join(FIXTURES, 'flat.psd'))), LIMIT);
    const psd = readPsd(writePsdFile(doc).bytes, { skipLayerImageData: true, skipCompositeImageData: true });
    expect(iccDescription(psd.imageResources!.iccProfile!)).toBe('sRGB IEC61966-2.1');
  });

  it('writes the composite, and exports shapes as pixels with a notice', () => {
    const doc = new Document(40, 30, [
      createRasterLayer('Background', TileGrid.filled(40, 30, [255, 255, 255, 255])),
      createShapeLayer(
        'Box',
        shapeModel(DEFAULT_SHAPE_STYLE, 10, 10),
        { x: 5, y: 5 },
        TileGrid.filled(15, 15, [0, 0, 0, 255]),
      ),
    ]);
    const out = writePsdFile(toSnapshot(doc));
    expect(out.notices).toEqual(['Shape layers were exported as pixels.']);
    const back = readPsdFile(out.bytes, LIMIT).doc;
    expect(back.layers.map((l) => [l.name, l.type])).toEqual([
      ['Background', 'raster'],
      ['Box', 'raster'],
    ]);
    expect(compositeDiff(toSnapshot(doc), back)).toBe(0);
  });
});
