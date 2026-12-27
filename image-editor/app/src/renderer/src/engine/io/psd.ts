import {
  initializeCanvas,
  readPsd,
  type AdjustmentLayer as PsdAdjustment,
  type BlendMode as PsdBlendMode,
  type Color as PsdColor,
  type Layer as PsdLayer,
  type LayerEffectsInfo,
  type LayerTextData,
  type PixelData,
  type Psd,
  type TextStyle as PsdTextStyle,
  type UnitsValue,
} from 'ag-psd';
import { AdjustmentSchema, tileRange } from '@shared/iep-schema';
import { MAX_DOCUMENT_SIDE } from '@shared/constants';
import { iccDescription, profileFits } from '@shared/image/icc';
import {
  BLEND_MODES,
  type BlendMode,
  type LayerStyles,
  type RGBA,
  type TextModel,
  type TextRun,
} from '../doc/document';
import type { Adjustment } from '../ops/adjust';
import { TILE_SIZE, tileKey, type TileKey } from '../tiles/tile';
import { GENERIC_FONTS } from './psd-fonts';
import type { DocSnapshot, LayerSnapshot, MaskSnapshot } from './snapshot';

/**
 * PSD import (FR-DOC-07, docs/09 §3) in the file worker: ag-psd parses, this maps its tree onto the document
 * model. The file is untrusted (docs/06 §3): its header and layer records are checked against the limits
 * before anything is decoded, every number taken from it is range-checked, and anything that fails becomes a
 * PsdError with a message for the user.
 *
 * What the model cannot hold is kept as pixels (smart objects, shapes, transformed text) or left out
 * (unsupported adjustments and effects), and each kind is listed in `notices`.
 */
export class PsdError extends Error {}

export type PsdImport = {
  doc: DocSnapshot;
  /** What was changed or left out, one sentence each, for the notice shown after opening. */
  notices: string[];
  /** The colour profile that the colours are still in: the worker has them converted. Null for sRGB. */
  profile: { icc: Uint8Array; name: string; components: 1 | 3 } | null;
};

export const PSD_LIMITS = { maxSide: MAX_DOCUMENT_SIDE, maxLayers: 1000 } as const;

// ag-psd allocates pixels through a canvas unless told otherwise: plain arrays work in the worker and in
// tests alike, and no canvas means no premultiplied-alpha round trip.
initializeCanvas(
  () => {
    throw new PsdError('This PSD needs a feature this app cannot read.');
  },
  (width: number, height: number) =>
    ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as unknown as ImageData,
);

// ---- header pre-scan (limits before decoding, docs/06 §3) ----------------------------------------------

export type PsdHeader = {
  version: 1 | 2;
  width: number;
  height: number;
  depth: number;
  colorMode: number;
  layerCount: number;
  /** Bytes the layers' pixels take once decoded (RGBA): their declared rectangles. */
  layerBytes: number;
};

const DAMAGED = 'This PSD file is damaged or incomplete.';

/** Reads the header and the layer records' sizes without decoding pixels; throws PsdError past the limits. */
export function scanPsd(bytes: Uint8Array, maxBytes: number): PsdHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (n: number) => {
    if (n < 0 || at + n > bytes.byteLength) throw new PsdError(DAMAGED);
  };
  const u16 = () => (need(2), (at += 2), view.getUint16(at - 2));
  const i16 = () => (need(2), (at += 2), view.getInt16(at - 2));
  const u32 = () => (need(4), (at += 4), view.getUint32(at - 4));
  const i32 = () => (need(4), (at += 4), view.getInt32(at - 4));
  const skip = (n: number) => (need(n), (at += n));
  need(26);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== '8BPS') throw new PsdError('This is not a PSD file.');
  at = 4;
  const version = u16();
  if (version !== 1 && version !== 2) throw new PsdError('This PSD version is not supported.');
  const large = version === 2;
  // `len()` of the large (PSB) sections is 8 bytes; JS numbers hold every size a file can have.
  const len = () => (large ? u32() * 2 ** 32 + u32() : u32());
  skip(6);
  const channels = u16();
  const height = u32();
  const width = u32();
  const depth = u16();
  const colorMode = u16();
  if (channels < 1 || channels > 56 || ![1, 8, 16, 32].includes(depth)) throw new PsdError(DAMAGED);
  if (width < 1 || height < 1) throw new PsdError(DAMAGED);
  if (width > PSD_LIMITS.maxSide || height > PSD_LIMITS.maxSide)
    throw new PsdError(
      `This PSD is ${width} × ${height} px; the largest this app opens is ${PSD_LIMITS.maxSide} × ${PSD_LIMITS.maxSide}.`,
    );
  if (width * height * 4 > maxBytes)
    throw new PsdError('This PSD is too large to open in the memory available.');
  skip(u32()); // colour mode data
  skip(u32()); // image resources
  let layerCount = 0;
  let layerBytes = 0;
  const layerAndMask = at < bytes.byteLength ? len() : 0;
  if (layerAndMask > 0) {
    const end = at + layerAndMask;
    if (end > bytes.byteLength) throw new PsdError(DAMAGED);
    const layerInfo = len();
    if (layerInfo > 0) {
      layerCount = Math.abs(i16());
      if (layerCount > PSD_LIMITS.maxLayers)
        throw new PsdError(
          `This PSD has ${layerCount} layers; the most this app opens is ${PSD_LIMITS.maxLayers}.`,
        );
      for (let i = 0; i < layerCount; i++) {
        const top = i32();
        const left = i32();
        const bottom = i32();
        const right = i32();
        const w = right - left;
        const h = bottom - top;
        if (w < 0 || h < 0 || w > 300_000 || h > 300_000) throw new PsdError(DAMAGED);
        layerBytes += w * h * 4;
        if (layerBytes > maxBytes)
          throw new PsdError('This PSD is too large to open in the memory available.');
        const n = u16();
        if (n > 56) throw new PsdError(DAMAGED);
        skip(n * (large ? 10 : 6)); // channel id + data length
        skip(12); // blend signature and key, opacity, clipping, flags, filler
        skip(u32()); // extra data: mask, blending ranges, name, additional info
      }
    }
  }
  return { version: large ? 2 : 1, width, height, depth, colorMode, layerCount, layerBytes };
}

// ---- mapping helpers ----------------------------------------------------------------------------------

const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: unknown, lo: number, hi: number, fallback = lo) =>
  Math.min(hi, Math.max(lo, finite(v, fallback)));
const unit = (v: unknown, fallback = 1) => clamp(v, 0, 1, fallback);

const LABELS: Partial<Record<PsdBlendMode, string>> = {
  'linear burn': 'Linear Burn',
  'darker color': 'Darker Color',
  'lighter color': 'Lighter Color',
  'vivid light': 'Vivid Light',
  'linear light': 'Linear Light',
  'pin light': 'Pin Light',
  'hard mix': 'Hard Mix',
  subtract: 'Subtract',
  divide: 'Divide',
};

/** sRGB 0..255 of a PSD colour (RGB, float RGB, grey, HSB, CMYK or Lab). */
export function rgbOf(
  c: PsdColor | undefined,
  fallback: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  if (!c || typeof c !== 'object') return fallback;
  const byte = (v: number) => Math.round(clamp(v, 0, 255));
  if ('r' in c) return [byte(c.r), byte(c.g), byte(c.b)];
  if ('fr' in c) return [byte(c.fr * 255), byte(c.fg * 255), byte(c.fb * 255)];
  if ('k' in c && !('c' in c)) {
    const k = finite(c.k, 0);
    const g = byte(k <= 1 ? (1 - k) * 255 : 255 - k);
    return [g, g, g];
  }
  if ('h' in c) {
    const h = ((finite(c.h, 0) % 360) + 360) % 360;
    const s = clamp(c.s, 0, 100) / 100;
    const v = clamp(c.b, 0, 100) / 100;
    const f = (n: number) => {
      const k = (n + h / 60) % 6;
      return byte((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
    };
    return [f(5), f(3), f(1)];
  }
  if ('c' in c) {
    // Naive CMYK (no profile): enough for a swatch colour.
    const k = clamp(c.k, 0, 100) / 100;
    return [c.c, c.m, c.y].map((v) => byte(255 * (1 - clamp(v, 0, 100) / 100) * (1 - k))) as [
      number,
      number,
      number,
    ];
  }
  if ('l' in c) {
    // CIE Lab (D50) → sRGB.
    const fy = (clamp(c.l, 0, 100) + 16) / 116;
    const fx = fy + finite(c.a, 0) / 500;
    const fz = fy - finite(c.b, 0) / 200;
    const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
    const [x, y, z] = [0.9642 * inv(fx), inv(fy), 0.8249 * inv(fz)];
    const lin = [
      3.1339 * x - 1.6169 * y - 0.4906 * z,
      -0.9785 * x + 1.9163 * y + 0.0335 * z,
      0.072 * x - 0.229 * y + 1.4057 * z,
    ];
    return lin.map((v) =>
      byte((v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055) * 255),
    ) as [number, number, number];
  }
  return fallback;
}

/** A px value of a PSD unit value (points at the document's resolution). */
function px(v: UnitsValue | undefined, ppi: number, fallback = 0): number {
  if (!v) return fallback;
  const n = finite(v.value, fallback);
  return v.units === 'Points' ? (n * ppi) / 72 : n;
}

/** Pixel data as straight RGBA8 (ag-psd gives 8-bit, 16-bit or 32-bit float channels). */
function rgba8(p: PixelData): Uint8ClampedArray {
  const d = p.data;
  if (d instanceof Uint8ClampedArray || d instanceof Uint8Array) return d as Uint8ClampedArray;
  const out = new Uint8ClampedArray(p.width * p.height * 4);
  if (d instanceof Uint16Array) for (let i = 0; i < out.length; i++) out[i] = d[i]! >> 8;
  else
    for (let i = 0; i < out.length; i++) {
      // 32-bit PSDs are linear light: encode colour as sRGB, keep alpha linear.
      const v = Math.min(1, Math.max(0, finite(d[i], 0)));
      out[i] = Math.round(
        (i % 4 === 3 ? v : v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) * 255,
      );
    }
  return out;
}

/**
 * Tiles of an image placed at (left, top), within the range a layer may hold; fully transparent tiles are
 * left out. `channel` copies one grey channel into alpha (masks, docs/05 LayerMask) with `fill` around the
 * image instead of transparency.
 */
function tilesOf(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  left: number,
  top: number,
  range: { tx0: number; ty0: number; tx1: number; ty1: number },
  mask?: { fill: number },
): Array<[TileKey, Uint8Array]> {
  const out: Array<[TileKey, Uint8Array]> = [];
  if (w <= 0 || h <= 0) return out;
  const T = TILE_SIZE;
  const tx0 = Math.max(range.tx0, Math.floor(left / T));
  const ty0 = Math.max(range.ty0, Math.floor(top / T));
  const tx1 = Math.min(range.tx1, Math.ceil((left + w) / T));
  const ty1 = Math.min(range.ty1, Math.ceil((top + h) / T));
  for (let ty = ty0; ty < ty1; ty++)
    for (let tx = tx0; tx < tx1; tx++) {
      // The image's part in this tile: rows y0..y1, columns x0..x1 of the image.
      const x0 = Math.max(0, tx * T - left);
      const x1 = Math.min(w, (tx + 1) * T - left);
      const y0 = Math.max(0, ty * T - top);
      const y1 = Math.min(h, (ty + 1) * T - top);
      const tile = new Uint8Array(T * T * 4);
      let any = false;
      if (mask) {
        if (mask.fill) for (let i = 3; i < tile.length; i += 4) tile[i] = mask.fill;
        for (let y = y0; y < y1; y++) {
          let s = (y * w + x0) * 4;
          let d = ((y + top - ty * T) * T + (x0 + left - tx * T)) * 4 + 3;
          for (let x = x0; x < x1; x++, s += 4, d += 4) {
            const v = data[s]!;
            tile[d] = v;
            if (v !== mask.fill) any = true;
          }
        }
      } else {
        for (let y = y0; y < y1; y++) {
          const s = (y * w + x0) * 4;
          const n = (x1 - x0) * 4;
          tile.set(data.subarray(s, s + n), ((y + top - ty * T) * T + (x0 + left - tx * T)) * 4);
        }
        // Fully transparent pixels carry no colour (as the rest of the engine writes them).
        for (let i = 3; i < tile.length; i += 4)
          if (tile[i] === 0) tile[i - 3] = tile[i - 2] = tile[i - 1] = 0;
          else any = true;
      }
      if (any) out.push([tileKey(tx, ty), tile]);
    }
  return out;
}

// ---- the mapper ----------------------------------------------------------------------------------------

type Context = {
  width: number;
  height: number;
  ppi: number;
  globalAngle: number;
  range: ReturnType<typeof tileRange>;
  notes: Set<string>;
  blendModes: Set<string>;
  adjustments: Set<string>;
  effects: Set<string>;
  seq: number;
};

const ADJUSTMENT_NAMES: Record<PsdAdjustment['type'], string> = {
  'brightness/contrast': 'Brightness/Contrast',
  levels: 'Levels',
  curves: 'Curves',
  exposure: 'Exposure',
  vibrance: 'Vibrance',
  'hue/saturation': 'Hue/Saturation',
  'color balance': 'Color Balance',
  'black & white': 'Black & White',
  'photo filter': 'Photo Filter',
  'channel mixer': 'Channel Mixer',
  'color lookup': 'Color Lookup',
  invert: 'Invert',
  posterize: 'Posterize',
  threshold: 'Threshold',
  'gradient map': 'Gradient Map',
  'selective color': 'Selective Color',
};

function blendOf(mode: PsdBlendMode | undefined, ctx: Context): BlendMode {
  if (!mode || mode === 'pass through') return 'normal';
  const ours = mode.replace(/ /g, '-');
  if ((BLEND_MODES as readonly string[]).includes(ours)) return ours as BlendMode;
  ctx.blendModes.add(LABELS[mode] ?? mode);
  return 'normal';
}

/** A Photoshop adjustment as ours, or null when this app does not have it (or its numbers are out of range). */
export function adjustmentOf(a: PsdAdjustment): Adjustment | null {
  const rgb = (c: PsdColor | undefined, f: [number, number, number]) => rgbOf(c, f);
  let out: unknown;
  switch (a.type) {
    case 'brightness/contrast':
      out = {
        kind: 'brightness-contrast',
        brightness: clamp(a.brightness, -150, 150, 0),
        contrast: clamp(a.contrast, -100, 100, 0),
        legacy: Boolean(a.useLegacy),
      };
      break;
    case 'levels': {
      const ch = (c: NonNullable<typeof a.channels>[number] | undefined) => ({
        inBlack: clamp(c?.shadowInput, 0, 253, 0),
        inWhite: clamp(c?.highlightInput, 2, 255, 255),
        gamma: clamp(c?.midtoneInput, 0.1, 9.99, 1),
        outBlack: clamp(c?.shadowOutput, 0, 255, 0),
        outWhite: clamp(c?.highlightOutput, 0, 255, 255),
      });
      const [m, r, g, b] = a.channels ?? [];
      out = { kind: 'levels', channels: { rgb: ch(m), r: ch(r), g: ch(g), b: ch(b) } };
      break;
    }
    case 'curves': {
      const pts = (c: Array<{ input: number; output: number }> | undefined) => {
        const p = (c ?? [])
          .slice(0, 16)
          .map((q) => [clamp(q.input, 0, 255), clamp(q.output, 0, 255)] as [number, number])
          .sort((x, y) => x[0] - y[0]);
        return p.length >= 2 ? p : [[0, 0] as [number, number], [255, 255] as [number, number]];
      };
      const [m, r, g, b] = a.channels ?? [];
      out = { kind: 'curves', channels: { rgb: pts(m), r: pts(r), g: pts(g), b: pts(b) } };
      break;
    }
    case 'exposure':
      out = {
        kind: 'exposure',
        exposure: clamp(a.exposure, -20, 20, 0),
        offset: clamp(a.offset, -0.5, 0.5, 0),
        gamma: clamp(a.gamma, 0.01, 9.99, 1),
      };
      break;
    case 'vibrance':
      out = {
        kind: 'vibrance',
        vibrance: clamp(a.vibrance, -100, 100, 0),
        saturation: clamp(a.saturation, -100, 100, 0),
      };
      break;
    case 'hue/saturation': {
      const s = a.colorize ? a.colorization : a.master;
      out = {
        kind: 'hue-saturation',
        hue: clamp(s?.hue, a.colorize ? 0 : -180, a.colorize ? 360 : 180, 0),
        saturation: clamp(s?.saturation, a.colorize ? 0 : -100, 100, a.colorize ? 25 : 0),
        lightness: clamp(s?.lightness, -100, 100, 0),
        colorize: Boolean(a.colorize),
      };
      break;
    }
    case 'color balance': {
      const v = (c: { cyanRed: number; magentaGreen: number; yellowBlue: number } | undefined) =>
        [c?.cyanRed, c?.magentaGreen, c?.yellowBlue].map((x) => clamp(x, -100, 100, 0));
      out = {
        kind: 'color-balance',
        shadows: v(a.shadows),
        midtones: v(a.midtones),
        highlights: v(a.highlights),
        preserveLuminosity: a.preserveLuminosity ?? true,
      };
      break;
    }
    case 'black & white': {
      const w = (v: number | undefined, f: number) => clamp(v, -200, 300, f);
      out = {
        kind: 'black-white',
        weights: {
          r: w(a.reds, 40),
          y: w(a.yellows, 60),
          g: w(a.greens, 40),
          c: w(a.cyans, 60),
          b: w(a.blues, 20),
          m: w(a.magentas, 80),
        },
        ...(a.useTint ? { tint: rgb(a.tintColor, [225, 211, 179]) } : {}),
      };
      break;
    }
    case 'photo filter':
      out = {
        kind: 'photo-filter',
        color: rgb(a.color, [236, 138, 0]),
        density: clamp(a.density, 1, 100, 25),
        preserveLuminosity: a.preserveLuminosity ?? true,
      };
      break;
    case 'invert':
      out = { kind: 'invert' };
      break;
    case 'posterize':
      out = { kind: 'posterize', levels: Math.round(clamp(a.levels, 2, 255, 4)) };
      break;
    case 'threshold':
      out = { kind: 'threshold', level: Math.round(clamp(a.level, 1, 255, 128)) };
      break;
    default:
      return null;
  }
  const checked = AdjustmentSchema.safeParse(out);
  return checked.success ? (checked.data as Adjustment) : null;
}

/** Drop shadow, outer glow and stroke as ours (FR-LAY-07); the rest are listed in the notice. */
function stylesOf(fx: LayerEffectsInfo | undefined, ctx: Context): LayerStyles | null {
  if (!fx || fx.disabled) return null;
  const styles: LayerStyles = {};
  const on = (e: { enabled?: boolean; present?: boolean } | undefined) =>
    Boolean(e && e.enabled !== false && e.present !== false);
  const base = (
    e: { color?: PsdColor; opacity?: number; blendMode?: PsdBlendMode },
    color: [number, number, number],
    mode: BlendMode,
  ) => ({
    enabled: true,
    color: rgbOf(e.color, color),
    opacity: unit(e.opacity, 0.75),
    blendMode: e.blendMode ? blendOf(e.blendMode, ctx) : mode,
  });
  const shadow = fx.dropShadow?.find(on);
  if (shadow) {
    styles.dropShadow = {
      ...base(shadow, [0, 0, 0], 'multiply'),
      angle: clamp(shadow.useGlobalLight ? ctx.globalAngle : shadow.angle, -360, 360, 120),
      distance: clamp(px(shadow.distance, ctx.ppi, 5), 0, 30_000),
      // Photoshop keeps the spread percentage in `choke`, marked as pixels.
      spread: clamp(finite(shadow.choke?.value, 0) / 100, 0, 1),
      size: clamp(px(shadow.size, ctx.ppi, 5), 0, 250),
    };
    if ((fx.dropShadow?.filter(on).length ?? 0) > 1) ctx.effects.add('more than one Drop Shadow');
  }
  const glow = on(fx.outerGlow) ? fx.outerGlow! : null;
  if (glow) {
    styles.outerGlow = {
      ...base(glow, [255, 255, 190], 'screen'),
      spread: clamp(finite(glow.choke?.value, 0) / 100, 0, 1),
      size: clamp(px(glow.size, ctx.ppi, 5), 0, 250),
    };
    if (glow.gradient) ctx.effects.add('gradient Outer Glow (a solid colour is used)');
  }
  const stroke = fx.stroke?.find(on);
  if (stroke) {
    if (stroke.fillType && stroke.fillType !== 'color') ctx.effects.add(`${stroke.fillType} Stroke`);
    else
      styles.stroke = {
        ...base(stroke, [0, 0, 0], 'normal'),
        opacity: unit(stroke.opacity, 1),
        size: clamp(px(stroke.size, ctx.ppi, 3), 1, 250),
        position: stroke.position ?? 'outside',
      };
  }
  const others: Array<[unknown, string]> = [
    [fx.innerShadow?.some(on), 'Inner Shadow'],
    [on(fx.innerGlow), 'Inner Glow'],
    [on(fx.bevel), 'Bevel & Emboss'],
    [on(fx.satin), 'Satin'],
    [fx.solidFill?.some(on), 'Color Overlay'],
    [fx.gradientOverlay?.some(on), 'Gradient Overlay'],
    [on(fx.patternOverlay), 'Pattern Overlay'],
  ];
  for (const [present, name] of others) if (present) ctx.effects.add(name);
  return Object.keys(styles).length ? styles : null;
}

/** A guess at the family of a PostScript font name ("TimesNewRomanPS-BoldItalicMT" → Times New Roman). */
export function fontOf(postscript: string): { family: string; weight: number; italic: boolean } {
  // CSS generic families (this app's default text is sans-serif): kept as they are, styled by faux flags.
  if (GENERIC_FONTS.has(postscript.toLowerCase()))
    return { family: postscript.toLowerCase(), weight: 400, italic: false };
  const [stem = postscript, face = ''] = postscript.split('-');
  const family =
    stem
      .replace(/(PSMT|PS|MT|Std|Pro)$/, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .trim() || postscript;
  const f = face.toLowerCase();
  const weight = /black|heavy/.test(f)
    ? 900
    : /extrabold|ultrabold/.test(f)
      ? 800
      : /semibold|demi/.test(f)
        ? 600
        : /bold/.test(f)
          ? 700
          : /medium/.test(f)
            ? 500
            : /extralight|ultralight/.test(f)
              ? 200
              : /light/.test(f)
                ? 300
                : /thin|hairline/.test(f)
                  ? 100
                  : 400;
  return { family, weight, italic: /italic|oblique/.test(f) };
}

/**
 * Photoshop text as our model, positioned at its block's top-left, or null when this version cannot edit it
 * (transformed other than by a uniform scale, warped, vertical or on a path).
 */
function textOf(
  t: LayerTextData,
  layer: PsdLayer,
): { model: TextModel; origin: { x: number; y: number } } | null {
  const [xx = 1, xy = 0, yx = 0, yy = 1, tx = 0, ty = 0] = (t.transform ?? []).map((v) => finite(v, 0));
  const scale = xx;
  if (Math.abs(xy) > 1e-6 || Math.abs(yx) > 1e-6 || Math.abs(xx - yy) > 1e-6 || scale <= 0) return null;
  if ((t.warp?.style && t.warp.style !== 'none') || t.orientation === 'vertical' || t.textPath) return null;
  const text = String(t.text ?? '').replace(/\r\n?/g, '\n');
  if (text.length > 100_000) return null;
  const base: PsdTextStyle = t.style ?? {};
  // Character styles by index: the default style, then each run's changes.
  const runs = (t.styleRuns?.length ? t.styleRuns : [{ length: text.length, style: {} }]).map((r) => ({
    length: Math.max(0, Math.floor(finite(r.length, 0))),
    style: { ...base, ...r.style },
  }));
  const paraRuns = t.paragraphStyleRuns?.length
    ? t.paragraphStyleRuns.map((r) => ({
        length: Math.max(0, Math.floor(finite(r.length, 0))),
        style: { ...t.paragraphStyle, ...r.style },
      }))
    : [{ length: text.length, style: t.paragraphStyle ?? {} }];
  /** The index of the run each character belongs to (the last run covers any remainder). */
  const indexOf = (list: Array<{ length: number }>): Int32Array => {
    const out = new Int32Array(text.length + 1).fill(Math.max(0, list.length - 1));
    let at = 0;
    list.forEach((r, k) => {
      out.fill(k, Math.min(at, out.length), Math.min(at + r.length, out.length));
      at += r.length;
    });
    return out;
  };
  const charRun = indexOf(runs);
  const paraRun = indexOf(paraRuns);
  const runOf = (chars: string, s: PsdTextStyle): TextRun => {
    const name = s.font?.name ?? 'Arial';
    const font = fontOf(name);
    const size = clamp(finite(s.fontSize, 12) * scale, 1, 5000, 12);
    const [r, g, b] = rgbOf(s.fillColor, [0, 0, 0]);
    return {
      text: chars,
      font: {
        family: font.family,
        ...(GENERIC_FONTS.has(name.toLowerCase()) ? {} : { postscriptName: name.slice(0, 256) }),
        weight: s.fauxBold ? 700 : font.weight,
        style: s.fauxItalic || font.italic ? 'italic' : 'normal',
      },
      size,
      color: [r, g, b, 1] as RGBA,
      letterSpacing: clamp((finite(s.tracking, 0) / 1000) * size, -1000, 1000, 0),
      underline: Boolean(s.underline),
      strike: Boolean(s.strikethrough),
    };
  };
  const paragraphs: TextModel['paragraphs'] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    const p = paraRuns[paraRun[start]!]?.style as { justification?: string; autoLeading?: number };
    const j = p?.justification ?? 'left';
    const align =
      j === 'center' ? 'center' : j === 'right' ? 'right' : j.startsWith('justify') ? 'justify' : 'left';
    const lineRuns: TextRun[] = [];
    if (line.length === 0) lineRuns.push(runOf('', runs[charRun[start]!]!.style));
    for (let i = 0; i < line.length;) {
      const k = charRun[start + i]!;
      let e = i + 1;
      while (e < line.length && charRun[start + e] === k) e++;
      lineRuns.push(runOf(line.slice(i, e), runs[k]!.style));
      i = e;
    }
    const first = runs[charRun[start]!]!.style;
    const size = finite(first.fontSize, 12);
    const lineHeight =
      first.autoLeading === false && first.leading
        ? clamp(first.leading / size, 0.5, 5, 1.2)
        : clamp(p?.autoLeading, 0.5, 5, 1.2);
    paragraphs.push({ align, lineHeight, runs: lineRuns });
    start += line.length + 1;
  }
  const box =
    t.shapeType === 'box' && t.boxBounds?.length === 4 ? t.boxBounds.map((v) => finite(v, 0) * scale) : null;
  if (box) {
    const [l = 0, top = 0, r = 0, b = 0] = box;
    return {
      model: { mode: 'box', box: { w: Math.max(1, r - l), h: Math.max(1, b - top) }, paragraphs },
      origin: { x: Math.round(tx + l), y: Math.round(ty + top) },
    };
  }
  // Point text: (tx, ty) is the first line's baseline at its alignment point. The block's top sits about
  // half a line plus 0.35 em above the baseline (a typical font's ascent, centred in the CSS line box).
  const p0 = paragraphs[0]!;
  const em = p0.runs[0]!.size;
  const w = finite(layer.right, 0) - finite(layer.left, 0);
  const x = p0.align === 'center' ? tx - w / 2 : p0.align === 'right' ? tx - w : tx;
  return {
    model: { mode: 'point', paragraphs },
    origin: { x: Math.round(x), y: Math.round(ty - (p0.lineHeight / 2 + 0.35) * em) },
  };
}

function maskOf(l: PsdLayer, ctx: Context): MaskSnapshot | null {
  const m = l.mask;
  if (!m) return null;
  const background = finite(m.defaultColor, 0) >= 128 ? 255 : 0;
  if (!m.imageData) {
    if (m.fromVectorData || l.vectorMask) {
      ctx.notes.add('Vector masks were left out.');
      return null;
    }
    // An empty mask rectangle: the mask is its default colour everywhere (Reveal All / Hide All).
    return { background, enabled: !m.disabled, linked: true, tiles: [] };
  }
  const left = finite(m.left, 0);
  const top = finite(m.top, 0);
  return {
    background,
    enabled: !m.disabled,
    linked: true,
    tiles: tilesOf(rgba8(m.imageData), m.imageData.width, m.imageData.height, left, top, ctx.range, {
      fill: background,
    }),
  };
}

function layerOf(l: PsdLayer, ctx: Context): LayerSnapshot | null {
  const id = `psd-${++ctx.seq}`;
  const common = {
    id,
    name: String(l.name ?? 'Layer').slice(0, 1024),
    visible: !l.hidden,
    opacity: unit(l.opacity),
    fillOpacity: unit(l.fillOpacity),
    blendMode: blendOf(l.blendMode, ctx),
    locks: {
      all: Boolean(l.protected?.all),
      pixels: Boolean(l.protected?.composite),
      position: Boolean(l.protected?.position),
      transparency: Boolean(l.protected?.transparency ?? l.transparencyProtected),
    },
    clipped: Boolean(l.clipping),
  };
  if (l.children) {
    if (l.mask?.imageData) ctx.notes.add('Masks on groups were left out.');
    if (stylesOf(l.effects, ctx)) ctx.notes.add('Layer styles on groups were left out.');
    return {
      ...common,
      clipped: false,
      type: 'group',
      passThrough: l.blendMode === 'pass through',
      collapsed: !l.opened,
      children: l.children
        .map((c) => layerOf(c, ctx))
        .filter((c): c is LayerSnapshot => c !== null)
        .reverse(),
    };
  }
  const mask = maskOf(l, ctx);
  if (l.adjustment) {
    const adjustment = adjustmentOf(l.adjustment);
    if (!adjustment) {
      ctx.adjustments.add(ADJUSTMENT_NAMES[l.adjustment.type] ?? 'unknown');
      return null;
    }
    return { ...common, type: 'adjustment', adjustment, ...(mask ? { mask } : {}) };
  }
  const img = l.imageData;
  const left = finite(l.left, 0);
  const top = finite(l.top, 0);
  const tiles = img ? tilesOf(rgba8(img), img.width, img.height, left, top, ctx.range) : [];
  const styles = stylesOf(l.effects, ctx);
  const extras = { ...(mask ? { mask } : {}), ...(styles ? { styles } : {}) };
  if (l.text) {
    const text = textOf(l.text, l);
    if (text)
      return {
        ...common,
        type: 'text',
        text: text.model,
        transform: [1, 0, text.origin.x, 0, 1, text.origin.y, 0, 0, 1],
        tiles,
        ...extras,
      };
    ctx.notes.add('Text that is rotated, skewed, warped, vertical or on a path was opened as pixels.');
  } else if (l.placedLayer) ctx.notes.add('Smart objects were opened as pixels.');
  else if (l.vectorFill || l.vectorOrigination) ctx.notes.add('Shape and fill layers were opened as pixels.');
  if (l.vectorMask && !l.mask?.imageData && !l.vectorFill) ctx.notes.add('Vector masks were left out.');
  return { ...common, type: 'raster', tiles, ...extras };
}

/** What a colour profile applies to in an imported document: its tiles, and the colours of text and effects. */
export function profiledColours(doc: DocSnapshot): {
  /** Straight RGBA8 in rows of one tile's width, to be converted in place. */
  parts: Uint8Array[];
  /** Puts the converted colours back into text and effects. */
  finish: () => void;
} {
  const tiles = new Set<Uint8Array>();
  const colours: number[][] = [];
  const visit = (layers: LayerSnapshot[]): void => {
    for (const l of layers) {
      if (l.type === 'group') visit(l.children);
      else if (l.type === 'adjustment') {
        if (l.adjustment.kind === 'photo-filter') colours.push(l.adjustment.color);
      } else {
        for (const [, tile] of l.tiles) tiles.add(tile);
        for (const effect of [l.styles?.dropShadow, l.styles?.outerGlow, l.styles?.stroke])
          if (effect) colours.push(effect.color);
        if (l.type === 'text')
          for (const p of l.text.paragraphs) for (const run of p.runs) colours.push(run.color);
      }
    }
  };
  visit(doc.layers);
  // One pixel each, in whole rows.
  const swatches = new Uint8Array(Math.ceil(colours.length / TILE_SIZE) * TILE_SIZE * 4);
  colours.forEach((c, i) => swatches.set([c[0]!, c[1]!, c[2]!, 255], i * 4));
  return {
    parts: [...tiles, swatches],
    finish: () =>
      colours.forEach((c, i) => {
        for (let k = 0; k < 3; k++) c[k] = swatches[i * 4 + k]!;
      }),
  };
}

/** Reads a PSD (or PSB) into a document snapshot; `maxBytes` bounds the decoded pixels (docs/06 §3). */
export function readPsdFile(bytes: Uint8Array, { maxBytes }: { maxBytes: number }): PsdImport {
  const header = scanPsd(bytes, maxBytes);
  const layered = header.layerCount > 0;
  const editable = header.depth === 8 && (header.colorMode === 3 || header.colorMode === 1);
  const read = (layers: boolean): Psd => {
    try {
      return readPsd(bytes, {
        useImageData: true,
        skipThumbnail: true,
        skipLinkedFilesData: true,
        skipLayerImageData: !layers,
        skipCompositeImageData: layers,
        totalMemoryLimit: maxBytes,
      });
    } catch (err) {
      if (err instanceof PsdError) throw err;
      throw new PsdError(
        header.colorMode !== 3 && header.colorMode !== 1
          ? 'This PSD uses a colour mode this app cannot open.'
          : 'This PSD file is damaged or uses features this app cannot read.',
      );
    }
  };
  let psd = read(layered && editable);
  if (psd.width !== header.width || psd.height !== header.height) throw new PsdError(DAMAGED);
  const res = psd.imageResources ?? {};
  const info = res.resolutionInfo;
  const ppi = clamp(
    info
      ? info.horizontalResolutionUnit === 'PPCM'
        ? info.horizontalResolution * 2.54
        : info.horizontalResolution
      : 72,
    1,
    10_000,
    72,
  );
  const ctx: Context = {
    width: header.width,
    height: header.height,
    ppi,
    globalAngle: finite(res.globalAngle, 120),
    range: tileRange(header.width, header.height),
    notes: new Set(),
    blendModes: new Set(),
    adjustments: new Set(),
    effects: new Set(),
    seq: 0,
  };
  // ag-psd lists layers top → bottom; ours are bottom → top.
  let layers: LayerSnapshot[] =
    editable && layered
      ? (psd.children ?? [])
          .map((l) => layerOf(l, ctx))
          .filter((l): l is LayerSnapshot => l !== null)
          .reverse()
      : [];
  // No layer with anything in it (a flat file, or one whose layers were left out): its composite image.
  const content = (list: LayerSnapshot[]): boolean =>
    list.some((l) =>
      l.type === 'group' ? content(l.children) : l.type === 'adjustment' || l.tiles.length > 0,
    );
  if (!content(layers)) {
    if (!psd.imageData) psd = read(false);
    if (!psd.imageData) throw new PsdError('This PSD has no image this app can read.');
    if (!editable)
      ctx.notes.add(
        `This PSD is ${header.depth}-bit${header.colorMode === 3 ? '' : header.colorMode === 4 ? ' CMYK' : header.colorMode === 9 ? ' Lab' : ''}: it was opened as one 8-bit layer, from its composite image.`,
      );
    layers = [
      {
        id: 'psd-composite',
        name: 'Background',
        visible: true,
        opacity: 1,
        fillOpacity: 1,
        blendMode: 'normal',
        locks: { all: false, pixels: false, position: false, transparency: false },
        clipped: false,
        type: 'raster',
        tiles: tilesOf(rgba8(psd.imageData), psd.imageData.width, psd.imageData.height, 0, 0, ctx.range),
      },
    ];
  }
  const notices: string[] = [];
  if (ctx.blendModes.size)
    notices.push(
      `Blend modes this app does not have (${[...ctx.blendModes].join(', ')}) were changed to Normal.`,
    );
  if (ctx.adjustments.size)
    notices.push(
      `Adjustment layers this app does not have (${[...ctx.adjustments].join(', ')}) were left out.`,
    );
  if (ctx.effects.size)
    notices.push(`Layer effects this app does not have (${[...ctx.effects].join(', ')}) were left out.`);
  notices.push(...ctx.notes);
  const components = header.colorMode === 1 ? 1 : 3;
  const icc = res.iccUntaggedProfile ? null : res.iccProfile;
  const usable = icc instanceof Uint8Array && profileFits(icc, components) ? icc : null;
  const name = usable && iccDescription(usable);
  const profile =
    usable && name && !/srgb/i.test(name) ? ({ icc: usable.slice(), name, components } as const) : null;
  const guides = { horizontal: [] as number[], vertical: [] as number[] };
  for (const g of (res.gridAndGuidesInformation?.guides ?? []).slice(0, 1000)) {
    const at = finite(g.location, NaN);
    if (!Number.isFinite(at)) continue;
    if (g.direction === 'horizontal' && at >= 0 && at <= header.height) guides.horizontal.push(at);
    if (g.direction === 'vertical' && at >= 0 && at <= header.width) guides.vertical.push(at);
  }
  const top = (list: LayerSnapshot[]): string | null => {
    const l = list.at(-1);
    return l ? (l.type === 'group' && l.children.length ? (top(l.children) ?? l.id) : l.id) : null;
  };
  return {
    doc: {
      width: header.width,
      height: header.height,
      ppi,
      guides,
      name: 'Untitled',
      sourceProfile: null,
      exif: res.exifData instanceof Uint8Array ? res.exifData : null,
      activeLayerId: top(layers) ?? layers[0]!.id,
      layers,
      selection: null,
    },
    notices,
    profile,
  };
}
