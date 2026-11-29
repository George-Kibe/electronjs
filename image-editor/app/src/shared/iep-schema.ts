import { z } from 'zod';
import { MAX_DOCUMENT_SIDE } from './constants';

/** `.iep` project format v1 (docs/05 §2, ADR-0007). Zod-validated on load; unknown fields are preserved. */
export const IEP_MIMETYPE = 'application/x-imageeditor-project';
export const IEP_VERSION = 1;

/** Safety limits on load (docs/05 §2.4). */
export const IEP_LIMITS = {
  maxLayers: 1000,
  maxGroupDepth: 32,
  maxTilesPerLayer: 10_000,
  maxManifestBytes: 16 * 1024 * 1024,
  /** Characters in one text layer (FR-TXT-01). */
  maxTextChars: 100_000,
} as const;

/**
 * Tiles a raster layer may hold, in tile coordinates [tx0, tx1) × [ty0, ty1). Pixels can lie outside the
 * canvas (moved there with the Move tool, FR-TRF-07, and kept so moving back restores them), up to one
 * canvas width/height beyond each edge. The Move tool discards pixels beyond that, and the reader rejects them.
 */
export function tileRange(
  width: number,
  height: number,
  tileSize = 256,
): { tx0: number; ty0: number; tx1: number; ty1: number } {
  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  return { tx0: -cols, ty0: -rows, tx1: 2 * cols, ty1: 2 * rows };
}

const unit = z.number().min(0).max(1);
const side = z.number().int().min(1).max(MAX_DOCUMENT_SIDE);

export const BlendModeSchema = z.enum([
  'normal',
  'dissolve',
  'darken',
  'multiply',
  'color-burn',
  'lighten',
  'screen',
  'color-dodge',
  'linear-dodge',
  'overlay',
  'soft-light',
  'hard-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);

const Locks = z.object({
  all: z.boolean(),
  pixels: z.boolean(),
  position: z.boolean(),
  transparency: z.boolean(),
});

/** Zip entry path inside the project: relative, no `..`, no backslashes or drive letters. */
export const EntryPath = z
  .string()
  .min(1)
  .max(512)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._\-/]+$/, 'Invalid entry path');

export const LayerBase = z.looseObject({
  id: z.string().min(1).max(128),
  type: z.string().min(1).max(64),
  name: z.string().max(1024).default('Layer'),
  visible: z.boolean().default(true),
  opacity: unit.default(1),
  fillOpacity: unit.default(1),
  blendMode: BlendModeSchema.catch('normal').default('normal'),
  locks: Locks.default({ all: false, pixels: false, position: false, transparency: false }),
  clipped: z.boolean().default(false),
});

/** A raster layer's mask (docs/05 §2.1): one-channel tiles, `background` outside them. */
export const LayerMaskEntry = z.object({
  background: z.union([z.literal(0), z.literal(255)]),
  enabled: z.boolean().default(true),
  linked: z.boolean().default(true),
  tiles: EntryPath,
});

const rgbByte = z.tuple([z.number().min(0).max(255), z.number().min(0).max(255), z.number().min(0).max(255)]);
const effect = {
  enabled: z.boolean(),
  color: rgbByte,
  opacity: unit,
  blendMode: BlendModeSchema.catch('normal'),
};
/** Effect sizes in px; Photoshop's limits (FR-LAY-07). */
const effectSize = z.number().min(0).max(250);

/**
 * Layer styles (docs/05 §1 `LayerStyles`, FR-LAY-07). Effects this version does not know are kept (a loose
 * object). Styles that fail validation are dropped and the layer opens without them, like an unknown blend
 * mode opening as Normal.
 */
export const LayerStylesSchema = z.looseObject({
  dropShadow: z
    .object({
      ...effect,
      angle: z.number().min(-360).max(360),
      distance: z.number().min(0).max(30_000),
      spread: unit,
      size: effectSize,
    })
    .optional(),
  outerGlow: z.object({ ...effect, spread: unit, size: effectSize }).optional(),
  stroke: z
    .object({
      ...effect,
      size: z.number().min(1).max(250),
      position: z.enum(['outside', 'inside', 'center']),
    })
    .optional(),
});
const styles = LayerStylesSchema.optional().catch(undefined);

export const RasterLayerEntry = LayerBase.extend({
  type: z.literal('raster'),
  tiles: EntryPath,
  mask: LayerMaskEntry.optional(),
  styles,
});
export type RasterLayerEntry = z.infer<typeof RasterLayerEntry>;

const range = (min: number, max: number) => z.number().min(min).max(max);
const rgb255 = z.tuple([range(0, 255), range(0, 255), range(0, 255)]);
const shift = z.tuple([range(-100, 100), range(-100, 100), range(-100, 100)]);
const levelsChannel = z.object({
  inBlack: range(0, 253),
  inWhite: range(2, 255),
  gamma: range(0.01, 9.99),
  outBlack: range(0, 255),
  outWhite: range(0, 255),
});
const IDENTITY_LEVELS = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };
const curve = z
  .array(z.tuple([range(0, 255), range(0, 255)]))
  .min(2)
  .max(16);
const IDENTITY_CURVE: Array<[number, number]> = [
  [0, 0],
  [255, 255],
];

/** The adjustment kinds this version knows (an adjustment layer of another kind is left out, not an error). */
export const ADJUSTMENT_KIND_NAMES = [
  'brightness-contrast',
  'levels',
  'curves',
  'exposure',
  'vibrance',
  'hue-saturation',
  'color-balance',
  'black-white',
  'photo-filter',
  'invert',
  'posterize',
  'threshold',
] as const;

/** An adjustment layer's settings (docs/05 §1, FR-ADJ-01), range-checked: files are untrusted. */
export const AdjustmentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('brightness-contrast'),
    brightness: range(-150, 150),
    contrast: range(-100, 100),
    legacy: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('levels'),
    channels: z.object({
      rgb: levelsChannel.default(IDENTITY_LEVELS),
      r: levelsChannel.default(IDENTITY_LEVELS),
      g: levelsChannel.default(IDENTITY_LEVELS),
      b: levelsChannel.default(IDENTITY_LEVELS),
    }),
  }),
  z.object({
    kind: z.literal('curves'),
    channels: z.object({
      rgb: curve.default(IDENTITY_CURVE),
      r: curve.default(IDENTITY_CURVE),
      g: curve.default(IDENTITY_CURVE),
      b: curve.default(IDENTITY_CURVE),
    }),
  }),
  z.object({
    kind: z.literal('exposure'),
    exposure: range(-20, 20),
    offset: range(-0.5, 0.5),
    gamma: range(0.01, 9.99),
  }),
  z.object({ kind: z.literal('vibrance'), vibrance: range(-100, 100), saturation: range(-100, 100) }),
  z.object({
    kind: z.literal('hue-saturation'),
    hue: range(-180, 360),
    saturation: range(-100, 100),
    lightness: range(-100, 100),
    colorize: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('color-balance'),
    shadows: shift,
    midtones: shift,
    highlights: shift,
    preserveLuminosity: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal('black-white'),
    weights: z.object({
      r: range(-200, 300),
      y: range(-200, 300),
      g: range(-200, 300),
      c: range(-200, 300),
      b: range(-200, 300),
      m: range(-200, 300),
    }),
    tint: rgb255.optional(),
  }),
  z.object({
    kind: z.literal('photo-filter'),
    color: rgb255,
    density: range(0, 100),
    preserveLuminosity: z.boolean().default(true),
  }),
  z.object({ kind: z.literal('invert') }),
  z.object({ kind: z.literal('posterize'), levels: z.number().int().min(2).max(255) }),
  z.object({ kind: z.literal('threshold'), level: z.number().int().min(1).max(255) }),
]);

export const AdjustmentLayerEntry = LayerBase.extend({
  type: z.literal('adjustment'),
  adjustment: AdjustmentSchema,
  mask: LayerMaskEntry.optional(),
});
export type AdjustmentLayerEntry = z.infer<typeof AdjustmentLayerEntry>;

const textRun = z.object({
  text: z.string().max(IEP_LIMITS.maxTextChars),
  font: z.object({
    family: z.string().min(1).max(256),
    postscriptName: z.string().max(256).optional(),
    weight: z.number().int().min(1).max(1000),
    style: z.enum(['normal', 'italic']),
  }),
  size: range(0.5, 5000),
  color: z.tuple([range(0, 255), range(0, 255), range(0, 255), range(0, 1)]),
  letterSpacing: range(-1000, 1000),
  underline: z.boolean(),
  strike: z.boolean(),
});

/** A text layer's text (docs/05 §1 TextModel, FR-TXT-01/02), range-checked: files are untrusted. */
export const TextModelSchema = z
  .object({
    mode: z.enum(['point', 'box']),
    box: z.object({ w: range(1, 300_000), h: range(1, 300_000) }).optional(),
    paragraphs: z
      .array(
        z.object({
          align: z.enum(['left', 'center', 'right', 'justify']),
          lineHeight: range(0.1, 10),
          runs: z.array(textRun).min(1).max(10_000),
        }),
      )
      .min(1)
      .max(10_000),
  })
  .refine(
    (t) =>
      t.paragraphs.reduce((n, p) => n + p.runs.reduce((m, r) => m + r.text.length, 0), 0) <=
      IEP_LIMITS.maxTextChars,
    'Too much text',
  )
  .refine((t) => t.mode === 'point' || t.box !== undefined, 'A text box needs its size');

/**
 * A text layer (docs/05 §2): the text, a row-major 3×3 transform, and `cache`, its rendering as tiles, so
 * the file shows even where the fonts are missing.
 */
export const TextLayerEntry = LayerBase.extend({
  type: z.literal('text'),
  text: TextModelSchema,
  transform: z.array(z.number().finite()).length(9),
  cache: EntryPath,
  mask: LayerMaskEntry.optional(),
  styles,
});
export type TextLayerEntry = z.infer<typeof TextLayerEntry>;

const rgba = z.tuple([range(0, 255), range(0, 255), range(0, 255), range(0, 1)]);

/** A shape (docs/05 §1 ShapeModel, FR-PNT-08), range-checked: files are untrusted. */
export const ShapeModelSchema = z.object({
  kind: z.enum(['rect', 'rounded-rect', 'ellipse', 'line', 'polygon', 'star']),
  params: z
    .record(z.string().max(32), range(-300_000, 300_000))
    .refine((p) => Object.keys(p).length <= 32, 'Too many shape parameters')
    .refine((p) => (p['sides'] ?? 3) >= 3 && (p['sides'] ?? 3) <= 100, 'Bad polygon')
    .refine((p) => (p['points'] ?? 3) >= 3 && (p['points'] ?? 3) <= 100, 'Bad star'),
  fill: z.object({ type: z.enum(['none', 'solid']), color: rgba.optional() }),
  stroke: z
    .object({
      color: rgba,
      width: range(0, 10_000),
      align: z.enum(['inside', 'center', 'outside']),
      dash: z.array(range(0, 1000)).max(16).optional(),
    })
    .nullable(),
});

/** A shape layer (docs/05 §2): the shape, a row-major 3×3 transform, and `cache`, its rendering. */
export const ShapeLayerEntry = LayerBase.extend({
  type: z.literal('shape'),
  shape: ShapeModelSchema,
  transform: z.array(z.number().finite()).length(9),
  cache: EntryPath,
  mask: LayerMaskEntry.optional(),
  styles,
});
export type ShapeLayerEntry = z.infer<typeof ShapeLayerEntry>;

/** Children are validated recursively by the reader (depth and total count are limited). */
export const GroupLayerEntry = LayerBase.extend({
  type: z.literal('group'),
  passThrough: z.boolean().default(true),
  collapsed: z.boolean().default(false),
  children: z.array(z.unknown()).max(IEP_LIMITS.maxLayers),
});
export type GroupLayerEntry = z.infer<typeof GroupLayerEntry>;

/** The most saved selections a document keeps (FR-SEL-07); the editor refuses one more. */
export const MAX_CHANNELS = 100;

export const DocumentEntry = z.looseObject({
  width: side,
  height: side,
  ppi: z.number().min(1).max(10_000).default(72),
  colorSpace: z.literal('sRGB').default('sRGB'),
  guides: z
    .object({
      horizontal: z.array(z.number()).max(1000),
      vertical: z.array(z.number()).max(1000),
    })
    .default({ horizontal: [], vertical: [] }),
  activeLayerId: z.string().max(128).optional(),
  name: z.string().max(1024).optional(),
  sourceProfile: z.string().max(1024).nullable().optional(),
  /** Raw EXIF of the source image (our addition; optional). */
  exif: EntryPath.optional(),
  /** The saved selection (docs/05 §2): one-channel tiles. Optional; a missing or damaged entry is ignored. */
  selection: EntryPath.optional(),
  /** Saved selections (FR-SEL-07, docs/05 §2): named, one-channel tiles each. Optional. */
  channels: z
    .array(z.object({ id: z.string().min(1).max(128), name: z.string().max(255), tiles: EntryPath }))
    .max(MAX_CHANNELS)
    .optional(),
});
export type DocumentEntry = z.infer<typeof DocumentEntry>;

export const Manifest = z.looseObject({
  format: z.literal('iep'),
  version: z.number().int().min(1),
  app: z.looseObject({ name: z.string().max(256), version: z.string().max(64) }).optional(),
  document: DocumentEntry,
  /** Bottom → top. Entries are validated per type by the reader (unknown types keep the file read-only). */
  layers: z.array(LayerBase).min(1).max(IEP_LIMITS.maxLayers),
});
export type Manifest = z.infer<typeof Manifest>;
