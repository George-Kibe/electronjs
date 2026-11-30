import { z } from 'zod';
import { MAX_DOCUMENT_SIDE } from './constants';
import { ExportFormat } from './export-options';
import { ModelId } from './models';

/**
 * Batch processing (FR-BAT-01..04, docs/02 §7.3): the action chain, the run request, progress, presets.
 * Validated in main and again in codec-host, which runs the chain with sharp. Inputs and the output folder
 * are refs that main issued from its own dialogs; the renderer never names a path.
 */
const unit = z.number().min(0).max(1);
const byte = z.number().int().min(0).max(255);
export const BatchPosition = z.enum([
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
]);
export type BatchPosition = z.infer<typeof BatchPosition>;

export const BatchAction = z.discriminatedUnion('type', [
  /** Rotate the pixels as the camera's EXIF orientation says (and reset the tag). */
  z.object({ type: z.literal('autoOrient') }),
  z.object({
    type: z.literal('resize'),
    /** fit: within width × height, keeping proportions; fill: cover and crop; exact: stretch. */
    mode: z.enum(['fit', 'fill', 'exact']),
    unit: z.enum(['px', 'percent']),
    /** px: 1..20000; percent: 1..1000. Null = from the other side (keeping proportions). */
    width: z.number().int().min(1).max(MAX_DOCUMENT_SIDE).nullable(),
    height: z.number().int().min(1).max(MAX_DOCUMENT_SIDE).nullable(),
    /** Make smaller images larger (off: they are left as they are). */
    enlarge: z.boolean(),
  }),
  z.object({ type: z.literal('rotate'), degrees: z.union([z.literal(90), z.literal(180), z.literal(270)]) }),
  z.object({ type: z.literal('flip'), axis: z.enum(['horizontal', 'vertical']) }),
  z.object({ type: z.literal('stripMetadata') }),
  z.object({
    type: z.literal('watermarkText'),
    text: z.string().min(1).max(200),
    /** Height of the text as a share of the image's shorter side. */
    size: z.number().min(0.01).max(0.5),
    color: z.tuple([byte, byte, byte]),
    opacity: unit,
    position: BatchPosition,
  }),
  z.object({
    type: z.literal('watermarkImage'),
    /** A file main registered from its open dialog. */
    image: z.string().uuid(),
    /** Width of the watermark as a share of the image's width. */
    scale: z.number().min(0.01).max(1),
    opacity: unit,
    position: BatchPosition,
  }),
  /**
   * Remove Background (FR-BAT-05, ADR-0011): the subject kept, the rest transparent. The model runs in the
   * Batch window's AI worker on the image codec-host sized to the model's input; the output keeps alpha
   * (PNG unless the chain converts to WebP or AVIF; JPEG is refused).
   */
  z.object({ type: z.literal('removeBackground'), model: ModelId }),
  z.object({
    type: z.literal('convert'),
    format: ExportFormat,
    quality: z.number().int().min(1).max(100),
    lossless: z.boolean(),
  }),
]);
export type BatchAction = z.infer<typeof BatchAction>;

/** `{name}` (the input's name), `{n}` (1, 2, … in input order), `{date}` (YYYY-MM-DD); no folders. */
export const BatchPattern = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !/[\\/]/.test(p), 'The name pattern cannot contain folders.');

export const BatchOverwrite = z.enum(['skip', 'overwrite', 'rename']);

export const BatchSpec = z.object({
  inputs: z.array(z.string().uuid()).min(1).max(10_000),
  actions: z.array(BatchAction).max(32),
  output: z.object({ folder: z.string().uuid(), pattern: BatchPattern, overwrite: BatchOverwrite }),
  /** Files processed at once (FR-BAT-04). */
  concurrency: z.number().int().min(1).max(16),
});
export type BatchSpec = z.infer<typeof BatchSpec>;

export const BatchItemStatus = z.enum(['queued', 'running', 'done', 'failed', 'skipped', 'cancelled']);
export type BatchItemStatus = z.infer<typeof BatchItemStatus>;

export const BatchProgress = z.union([
  z.object({
    batchId: z.string(),
    index: z.number().int().nonnegative(),
    status: BatchItemStatus,
    /** The output file's name once written, or why it failed or was skipped. */
    output: z.string().optional(),
    message: z.string().optional(),
  }),
  z.object({
    batchId: z.string(),
    finished: z.object({
      done: z.number().int(),
      failed: z.number().int(),
      skipped: z.number().int(),
      cancelled: z.number().int(),
      ms: z.number(),
    }),
  }),
]);
export type BatchProgress = z.infer<typeof BatchProgress>;

export const BatchPreset = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  actions: z.array(BatchAction).max(32),
  output: z.object({ pattern: BatchPattern, overwrite: BatchOverwrite }),
  concurrency: z.number().int().min(1).max(16),
});
export type BatchPreset = z.infer<typeof BatchPreset>;

/** What main hands codec-host for a run: resolved paths and the output names it planned. */
export type BatchItem = { index: number; input: string; output: string; format: ExportFormat };
export type BatchRun = {
  batchId: string;
  items: BatchItem[];
  actions: BatchAction[];
  folder: string;
  concurrency: number;
  /** Watermark images by the id the actions name, as paths main resolved. */
  watermarks: Record<string, string>;
};
export type BatchEvent =
  | { index: number; status: BatchItemStatus; output?: string; message?: string }
  | { finished: { done: number; failed: number; skipped: number; cancelled: number; ms: number } };

/**
 * Remove Background in a batch (FR-BAT-05, ADR-0011): codec-host sends the decoded image sized to the
 * model's square input (RGB, size × size) through main to the Batch window, whose AI worker runs the model.
 */
export type BatchSegmentRequest = {
  batchId: string;
  id: number;
  model: ModelId;
  size: number;
  rgb: Uint8Array;
};

/** The Batch window's answer: the model's mask (size × size, 0..255), or why there is none. */
export const BatchSegmentResult = z.object({
  batchId: z.string().uuid(),
  id: z.number().int().min(0),
  mask: z.custom<Uint8Array>((b) => b instanceof Uint8Array && b.byteLength <= 1024 * 1024).nullable(),
  message: z.string().max(500).optional(),
});
export type BatchSegmentResult = z.infer<typeof BatchSegmentResult>;

/** A batch input or output folder as the renderer sees it: an id and a display name, never a path. */
export const BatchRef = z.object({ id: z.string().uuid(), name: z.string(), folder: z.string() });
export type BatchRef = z.infer<typeof BatchRef>;

/** The files a run may read: the formats codec-host decodes (docs/09 §1). */
export const BATCH_INPUT_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'tif', 'tiff'];

/**
 * An output file name from the pattern: `{name}` / `{n}` / `{date}` filled in, characters no file system
 * accepts replaced, the extension added. Never contains a folder.
 */
export function outputName(
  pattern: string,
  input: { name: string; n: number; date: string },
  ext: string,
): string {
  const filled = pattern
    .replace(/\{name\}/g, input.name)
    .replace(/\{n\}/g, String(input.n))
    .replace(/\{date\}/g, input.date);
  // Characters no file system accepts, and control characters, become "_"; no leading/trailing dots.
  const safe = Array.from(filled, (c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? '_' : c))
    .join('')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 200);
  return `${safe || 'image'}.${ext}`;
}

/** Same as `name` with " (2)", " (3)"… before the extension until `taken` says no. */
export function uniqueName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let k = 2; ; k++) {
    const candidate = `${stem} (${k})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}
