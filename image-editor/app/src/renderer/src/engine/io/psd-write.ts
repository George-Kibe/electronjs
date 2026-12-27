import {
  initializeCanvas,
  writePsd,
  type AdjustmentLayer as PsdAdjustment,
  type BlendMode as PsdBlendMode,
  type Layer as PsdLayer,
  type LayerEffectsInfo,
  type LayerTextData,
  type Psd,
  type TextStyle as PsdTextStyle,
} from 'ag-psd';
import { srgbProfile } from '@shared/image/srgb-profile';
import type { BlendMode, LayerStyles, TextModel, TextRun } from '../doc/document';
import { flatten } from '../doc/flatten';
import type { Adjustment } from '../ops/adjust';
import { parseTileKey, TILE_SIZE, type TileKey } from '../tiles/tile';
import { GENERIC_FONTS } from './psd-fonts';
import { snapshotLayers, type DocSnapshot, type LayerSnapshot, type MaskSnapshot } from './snapshot';

/**
 * PSD export (FR-DOC-08, docs/09 §3) in the file worker: the document model as ag-psd's tree, written with
 * the composite image. Raster, text and group layers, masks, blend modes, opacity, fill, clipping, locks, the
 * 12 adjustments and drop shadow / outer glow / stroke map to their Photoshop counterparts; shapes become
 * pixels. Text carries our rendering, so it shows as here until it is edited in Photoshop.
 */
export type PsdExport = { bytes: Uint8Array; notices: string[] };

initializeCanvas(
  () => {
    throw new Error('PSD export needs no canvas.');
  },
  (width: number, height: number) =>
    ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as unknown as ImageData,
);

type Bounds = { left: number; top: number; right: number; bottom: number };

/** The tight bounds of the non-transparent pixels in `tiles` (alpha channel `a`), or null. */
function boundsOf(
  tiles: ReadonlyArray<[TileKey, Uint8Array]>,
  differs: (v: number) => boolean,
): Bounds | null {
  let b: Bounds | null = null;
  for (const [key, t] of tiles) {
    const [tx, ty] = parseTileKey(key);
    for (let y = 0; y < TILE_SIZE; y++)
      for (let x = 0; x < TILE_SIZE; x++) {
        if (!differs(t[(y * TILE_SIZE + x) * 4 + 3]!)) continue;
        const X = tx * TILE_SIZE + x;
        const Y = ty * TILE_SIZE + y;
        if (!b) b = { left: X, top: Y, right: X + 1, bottom: Y + 1 };
        else {
          if (X < b.left) b.left = X;
          if (X >= b.right) b.right = X + 1;
          if (Y < b.top) b.top = Y;
          if (Y >= b.bottom) b.bottom = Y + 1;
        }
      }
  }
  return b;
}

/** The pixels of `tiles` inside `b`, as one image; `grey` writes alpha as an opaque grey (masks). */
function imageOf(
  tiles: ReadonlyArray<[TileKey, Uint8Array]>,
  b: Bounds,
  grey?: { fill: number },
): { width: number; height: number; data: Uint8ClampedArray } {
  const width = b.right - b.left;
  const height = b.bottom - b.top;
  const data = new Uint8ClampedArray(width * height * 4);
  if (grey) for (let i = 0; i < data.length; i += 4) data.set([grey.fill, grey.fill, grey.fill, 255], i);
  for (const [key, t] of tiles) {
    const [tx, ty] = parseTileKey(key);
    const x0 = Math.max(b.left, tx * TILE_SIZE);
    const x1 = Math.min(b.right, (tx + 1) * TILE_SIZE);
    const y0 = Math.max(b.top, ty * TILE_SIZE);
    const y1 = Math.min(b.bottom, (ty + 1) * TILE_SIZE);
    for (let y = y0; y < y1; y++) {
      const s = ((y - ty * TILE_SIZE) * TILE_SIZE + (x0 - tx * TILE_SIZE)) * 4;
      const d = ((y - b.top) * width + (x0 - b.left)) * 4;
      if (!grey) data.set(t.subarray(s, s + (x1 - x0) * 4), d);
      else
        for (let x = 0; x < x1 - x0; x++) {
          const v = t[s + x * 4 + 3]!;
          data[d + x * 4] = data[d + x * 4 + 1] = data[d + x * 4 + 2] = v;
        }
    }
  }
  return { width, height, data };
}

const psdBlend = (m: BlendMode): PsdBlendMode => m.replace(/-/g, ' ') as PsdBlendMode;
const rgb = (c: readonly number[]) => ({ r: c[0]!, g: c[1]!, b: c[2]! });
const pixels = (value: number) => ({ units: 'Pixels' as const, value });

/** Ours → Photoshop's (the inverse of the import's mapping). */
export function psdAdjustment(a: Adjustment): PsdAdjustment {
  switch (a.kind) {
    case 'brightness-contrast':
      return {
        type: 'brightness/contrast',
        brightness: a.brightness,
        contrast: a.contrast,
        useLegacy: a.legacy,
      };
    case 'levels': {
      const ch = (c: (typeof a.channels)['rgb']) => ({
        shadowInput: c.inBlack,
        highlightInput: c.inWhite,
        midtoneInput: c.gamma,
        shadowOutput: c.outBlack,
        highlightOutput: c.outWhite,
      });
      return {
        type: 'levels',
        channels: [ch(a.channels.rgb), ch(a.channels.r), ch(a.channels.g), ch(a.channels.b)],
      };
    }
    case 'curves': {
      const ch = (p: Array<[number, number]>) => p.map(([input, output]) => ({ input, output }));
      return {
        type: 'curves',
        channels: [ch(a.channels.rgb), ch(a.channels.r), ch(a.channels.g), ch(a.channels.b)],
      };
    }
    case 'exposure':
      return { type: 'exposure', exposure: a.exposure, offset: a.offset, gamma: a.gamma };
    case 'vibrance':
      return { type: 'vibrance', vibrance: a.vibrance, saturation: a.saturation };
    case 'hue-saturation': {
      const v = { hue: a.hue, saturation: a.saturation, lightness: a.lightness };
      return a.colorize
        ? {
            type: 'hue/saturation',
            colorize: true,
            colorization: v,
            master: { hue: 0, saturation: 0, lightness: 0 },
          }
        : { type: 'hue/saturation', colorize: false, master: v };
    }
    case 'color-balance': {
      const v = (c: readonly number[]) => ({ cyanRed: c[0]!, magentaGreen: c[1]!, yellowBlue: c[2]! });
      return {
        type: 'color balance',
        shadows: v(a.shadows),
        midtones: v(a.midtones),
        highlights: v(a.highlights),
        preserveLuminosity: a.preserveLuminosity,
      };
    }
    case 'black-white':
      return {
        type: 'black & white',
        reds: a.weights.r,
        yellows: a.weights.y,
        greens: a.weights.g,
        cyans: a.weights.c,
        blues: a.weights.b,
        magentas: a.weights.m,
        useTint: Boolean(a.tint),
        ...(a.tint ? { tintColor: rgb(a.tint) } : {}),
      };
    case 'photo-filter':
      return {
        type: 'photo filter',
        color: rgb(a.color),
        density: a.density,
        preserveLuminosity: a.preserveLuminosity,
      };
    case 'invert':
      return { type: 'invert' };
    case 'posterize':
      return { type: 'posterize', levels: a.levels };
    case 'threshold':
      return { type: 'threshold', level: a.level };
  }
}

function psdEffects(s: LayerStyles | null | undefined): LayerEffectsInfo | undefined {
  if (!s) return undefined;
  const fx: LayerEffectsInfo = {};
  const d = s.dropShadow;
  if (d)
    fx.dropShadow = [
      {
        enabled: d.enabled,
        color: rgb(d.color),
        opacity: d.opacity,
        blendMode: psdBlend(d.blendMode),
        angle: d.angle,
        useGlobalLight: false,
        distance: pixels(d.distance),
        // Photoshop keeps the spread percentage in `choke`, marked as pixels.
        choke: pixels(Math.round(d.spread * 100)),
        size: pixels(d.size),
      },
    ];
  const g = s.outerGlow;
  if (g)
    fx.outerGlow = {
      enabled: g.enabled,
      color: rgb(g.color),
      opacity: g.opacity,
      blendMode: psdBlend(g.blendMode),
      choke: pixels(Math.round(g.spread * 100)),
      size: pixels(g.size),
    };
  const k = s.stroke;
  if (k)
    fx.stroke = [
      {
        enabled: k.enabled,
        fillType: 'color',
        color: rgb(k.color),
        opacity: k.opacity,
        blendMode: psdBlend(k.blendMode),
        size: pixels(k.size),
        position: k.position,
      },
    ];
  return Object.keys(fx).length ? fx : undefined;
}

/** A PostScript-style name for a run's font: its own when it came from a PSD, else built from the family. */
function postscriptOf(r: TextRun): string {
  if (r.font.postscriptName) return r.font.postscriptName;
  if (GENERIC_FONTS.has(r.font.family.toLowerCase())) return r.font.family.toLowerCase();
  const face = `${r.font.weight >= 600 ? 'Bold' : ''}${r.font.style === 'italic' ? 'Italic' : ''}`;
  const stem = r.font.family.replace(/["'\s]/g, '');
  return face ? `${stem}-${face}` : stem;
}

/** Our text model as Photoshop's (the inverse of the import's mapping). */
function psdText(model: TextModel, origin: { x: number; y: number }, width: number): LayerTextData {
  const style = (r: TextRun): PsdTextStyle => ({
    font: { name: postscriptOf(r) },
    // A generic family has no faces to name: weight and italic travel as Photoshop's faux styles.
    ...(GENERIC_FONTS.has(postscriptOf(r))
      ? { fauxBold: r.font.weight >= 600, fauxItalic: r.font.style === 'italic' }
      : {}),
    fontSize: r.size,
    fillColor: rgb(r.color),
    tracking: r.size > 0 ? Math.round((r.letterSpacing / r.size) * 1000) : 0,
    underline: r.underline,
    strikethrough: r.strike,
    autoLeading: false,
  });
  const text = model.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
  const styleRuns: Array<{ length: number; style: PsdTextStyle }> = [];
  const paragraphStyleRuns: NonNullable<LayerTextData['paragraphStyleRuns']> = [];
  model.paragraphs.forEach((p, i) => {
    const last = i === model.paragraphs.length - 1;
    p.runs.forEach((r, k) => {
      // The line break belongs to the paragraph's last run.
      const length = r.text.length + (!last && k === p.runs.length - 1 ? 1 : 0);
      if (length > 0) styleRuns.push({ length, style: { ...style(r), leading: r.size * p.lineHeight } });
    });
    paragraphStyleRuns.push({
      length: p.runs.reduce((n, r) => n + r.text.length, 0) + (last ? 0 : 1),
      style: { justification: p.align === 'justify' ? 'justify-left' : p.align },
    });
  });
  const first = model.paragraphs[0]!;
  const em = first.runs[0]!.size;
  const base = styleRuns[0]?.style ?? style(first.runs[0]!);
  if (model.mode === 'box' && model.box)
    return {
      text,
      transform: [1, 0, 0, 1, origin.x, origin.y],
      shapeType: 'box',
      boxBounds: [0, 0, model.box.w, model.box.h],
      style: base,
      styleRuns,
      paragraphStyleRuns,
    };
  // Point text: the first line's baseline at its alignment point (the import places it back here).
  const x =
    first.align === 'center' ? origin.x + width / 2 : first.align === 'right' ? origin.x + width : origin.x;
  return {
    text,
    transform: [1, 0, 0, 1, x, origin.y + (first.lineHeight / 2 + 0.35) * em],
    shapeType: 'point',
    style: base,
    styleRuns,
    paragraphStyleRuns,
  };
}

function maskOf(m: MaskSnapshot | null | undefined): PsdLayer['mask'] | undefined {
  if (!m) return undefined;
  const b = boundsOf(m.tiles, (v) => v !== m.background);
  if (!b) return { defaultColor: m.background, disabled: !m.enabled };
  return {
    ...b,
    defaultColor: m.background,
    disabled: !m.enabled,
    imageData: imageOf(m.tiles, b, { fill: m.background }),
  };
}

/** Writes the document as a PSD; `notices` lists what became pixels. */
export function writePsdFile(doc: DocSnapshot): PsdExport {
  const notes = new Set<string>();
  const layerOf = (l: LayerSnapshot): PsdLayer => {
    const common: PsdLayer = {
      name: l.name,
      hidden: !l.visible,
      opacity: l.opacity,
      blendMode: psdBlend(l.blendMode),
      clipping: l.type !== 'group' && l.clipped,
      protected: {
        all: l.locks.all,
        composite: l.locks.pixels,
        position: l.locks.position,
        transparency: l.locks.transparency,
      },
    };
    if (l.fillOpacity !== 1) common.fillOpacity = l.fillOpacity;
    if (l.type === 'group')
      return {
        ...common,
        blendMode: l.passThrough ? 'pass through' : psdBlend(l.blendMode),
        opened: !l.collapsed,
        children: l.children.map(layerOf).reverse(),
      };
    const mask = maskOf(l.mask);
    if (l.type === 'adjustment')
      return { ...common, adjustment: psdAdjustment(l.adjustment), ...(mask ? { mask } : {}) };
    const b = boundsOf(l.tiles, (v) => v !== 0);
    const effects = psdEffects(l.styles);
    const out: PsdLayer = {
      ...common,
      ...(b ? { ...b, imageData: imageOf(l.tiles, b) } : { top: 0, left: 0, right: 0, bottom: 0 }),
      ...(mask ? { mask } : {}),
      ...(effects ? { effects } : {}),
    };
    if (l.type === 'text')
      out.text = psdText(l.text, { x: l.transform[2]!, y: l.transform[5]! }, b ? b.right - b.left : 0);
    if (l.type === 'shape') notes.add('Shape layers were exported as pixels.');
    return out;
  };
  const composite = flatten(snapshotLayers(doc.layers), doc.width, doc.height);
  const psd: Psd = {
    width: doc.width,
    height: doc.height,
    imageData: { width: doc.width, height: doc.height, data: composite },
    children: doc.layers.map(layerOf).reverse(),
    imageResources: {
      iccProfile: srgbProfile(),
      resolutionInfo: {
        horizontalResolution: doc.ppi,
        horizontalResolutionUnit: 'PPI',
        widthUnit: 'Inches',
        verticalResolution: doc.ppi,
        verticalResolutionUnit: 'PPI',
        heightUnit: 'Inches',
      },
      ...(doc.guides.horizontal.length || doc.guides.vertical.length
        ? {
            gridAndGuidesInformation: {
              guides: [
                ...doc.guides.horizontal.map((location) => ({ location, direction: 'horizontal' as const })),
                ...doc.guides.vertical.map((location) => ({ location, direction: 'vertical' as const })),
              ],
            },
          }
        : {}),
    },
  };
  const bytes = new Uint8Array(writePsd(psd, { noBackground: true, invalidateTextLayers: false }));
  return { bytes, notices: [...notes] };
}
