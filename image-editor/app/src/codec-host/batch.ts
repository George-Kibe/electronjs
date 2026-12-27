import { lstat, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import sharp, { type Sharp, type SharpOptions } from 'sharp';
import { MAX_INPUT_PIXELS } from '@shared/constants';
import {
  BatchAction,
  type BatchEvent,
  type BatchItem,
  type BatchPosition,
  type BatchRun,
} from '@shared/batch';
import { defaultOptions, type MetadataPolicy } from '@shared/export-options';
import { MODELS, type ModelId } from '@shared/models';
import { openImage } from './convert';
import { CodecError, knownFormat, toCodecError } from './decode';
import { encodeRgba } from './encode';

/**
 * Batch runs (FR-BAT-01..04, docs/02 §7.3): each input decoded by sharp, the action chain applied in the
 * user's order, then encoded by the export encoder (format options, matte, sRGB ICC, EXIF policy) and written
 * to a temporary file in the output folder that is renamed into place only when complete, so a cancel or a
 * crash never leaves a partial output. Main planned the output names; this checks again that every output
 * is directly in the output folder (no folder in the name, no symlink in the way, docs/06 §4).
 */
/** Pixels in flight at once across concurrent files (huge images then run one at a time). */
const PIXEL_BUDGET = 200_000_000;

type Raw = { data: Buffer; width: number; height: number };

async function flatten(img: Sharp): Promise<Raw> {
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const fromRaw = (r: Raw) => sharp(r.data, { raw: { width: r.width, height: r.height, channels: 4 } });

/**
 * Remove Background (FR-BAT-05, ADR-0011): the model runs in the Batch window's AI worker. This side sends
 * the image sized to the model's square input (RGB, stretched as the models were trained) and gets the
 * model's mask back at that size (0..255).
 */
export type Segment = (model: ModelId, size: number, rgb: Uint8Array) => Promise<Uint8Array>;

/** The subject kept: the mask scaled to the image and multiplied into its alpha. */
async function removeBackground(raw: Raw, model: ModelId, segment: Segment): Promise<Raw> {
  const info = MODELS.find((m) => m.id === model);
  if (!info) throw new CodecError('INTERNAL', 'This model is not known.');
  const S = info.input.size;
  const rgb = await fromRaw(raw)
    .removeAlpha()
    .resize(S, S, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer();
  let mask: Uint8Array;
  try {
    mask = await segment(model, S, new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength));
  } catch (err) {
    // The model's own reason (not installed, could not run, cancelled) goes into the report.
    throw new CodecError(
      'INTERNAL',
      err instanceof Error && err.message ? err.message : 'The background could not be removed.',
    );
  }
  if (!(mask instanceof Uint8Array) || mask.byteLength !== S * S)
    throw new CodecError('INTERNAL', 'The background could not be removed.');
  const full = await sharp(Buffer.from(mask.buffer, mask.byteOffset, mask.byteLength), {
    raw: { width: S, height: S, channels: 1 },
  })
    .resize(raw.width, raw.height, { fit: 'fill', kernel: 'cubic' })
    .extractChannel(0)
    .raw()
    .toBuffer();
  const data = Buffer.from(raw.data);
  for (let i = 0; i < raw.width * raw.height; i++)
    data[i * 4 + 3] = Math.round((data[i * 4 + 3]! * full[i]!) / 255);
  return { data, width: raw.width, height: raw.height };
}

/** Top-left of a w × h overlay at `position` on a W × H image, `margin` px from the edges. */
function place(position: BatchPosition, W: number, H: number, w: number, h: number, margin: number) {
  const col = position.endsWith('left') ? 0 : position.endsWith('right') ? 2 : 1;
  const row = position.startsWith('top') ? 0 : position.startsWith('bottom') ? 2 : 1;
  const left = col === 0 ? margin : col === 2 ? W - w - margin : (W - w) / 2;
  const top = row === 0 ? margin : row === 2 ? H - h - margin : (H - h) / 2;
  return { left: Math.max(0, Math.round(left)), top: Math.max(0, Math.round(top)) };
}

const escapeXml = (s: string) =>
  s.replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!,
  );

/** The text watermark as an SVG the size of the image (our own markup: the text is escaped). */
function textOverlay(a: Extract<BatchAction, { type: 'watermarkText' }>, W: number, H: number): Buffer {
  const size = Math.max(4, Math.round(a.size * Math.min(W, H)));
  const margin = Math.round(Math.min(W, H) * 0.02);
  const col = a.position.endsWith('left') ? 0 : a.position.endsWith('right') ? 2 : 1;
  const row = a.position.startsWith('top') ? 0 : a.position.startsWith('bottom') ? 2 : 1;
  const x = col === 0 ? margin : col === 2 ? W - margin : W / 2;
  const y = row === 0 ? margin + size : row === 2 ? H - margin : (H + size * 0.7) / 2;
  const anchor = ['start', 'middle', 'end'][col];
  const [r, g, b] = a.color;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">` +
      `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${size}" text-anchor="${anchor}" ` +
      `fill="rgb(${r},${g},${b})" fill-opacity="${a.opacity}">${escapeXml(a.text)}</text></svg>`,
  );
}

/**
 * The order sharp applies operations in, whatever the call order: rotation, then flips, then resizing,
 * then compositing. An action earlier in that order than one already queued (or a second of a kind sharp
 * allows once) needs the pixels so far first.
 */
const STAGE = { autoOrient: 0, rotate: 1, flip: 2, resize: 3 } as const;

async function processImage(
  item: BatchItem,
  actions: BatchAction[],
  watermarks: Record<string, string>,
  admit: (pixels: number) => Promise<() => void>,
  segment?: Segment,
): Promise<Uint8Array> {
  await knownFormat(item.input);
  const input: SharpOptions = { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error', sequentialRead: true };
  const meta = await sharp(item.input, input).metadata();
  if (!meta.width || !meta.height)
    throw new CodecError('CORRUPT_IMAGE', 'This file is not an image this app can read.');
  const release = await admit(meta.width * meta.height);
  try {
    let img = await openImage(item.input, meta, input);
    let w = meta.width;
    let h = meta.height;
    let stage = -1;
    const once = new Set<string>();
    let policy: MetadataPolicy = 'remove-gps';
    let convert: Extract<BatchAction, { type: 'convert' }> | null = null;
    const flush = async () => {
      if (stage < 0) return;
      const raw = await flatten(img);
      img = fromRaw(raw);
      w = raw.width;
      h = raw.height;
      stage = -1;
      once.clear();
    };
    for (const a of actions) {
      switch (a.type) {
        case 'autoOrient':
          if (stage > STAGE.autoOrient || once.has('orient')) await flush();
          img = img.autoOrient();
          if ((meta.orientation ?? 1) >= 5) [w, h] = [h, w];
          stage = STAGE.autoOrient;
          once.add('orient');
          break;
        case 'rotate':
          if (stage > STAGE.rotate || once.has('rotate')) await flush();
          img = img.rotate(a.degrees);
          if (a.degrees !== 180) [w, h] = [h, w];
          stage = STAGE.rotate;
          once.add('rotate');
          break;
        case 'flip':
          if (stage > STAGE.flip || once.has(a.axis)) await flush();
          img = a.axis === 'horizontal' ? img.flop() : img.flip();
          stage = STAGE.flip;
          once.add(a.axis);
          break;
        case 'resize': {
          if (stage >= STAGE.resize) await flush();
          const tw =
            a.width === null
              ? null
              : a.unit === 'percent'
                ? Math.max(1, Math.round((w * a.width) / 100))
                : a.width;
          const th =
            a.height === null
              ? null
              : a.unit === 'percent'
                ? Math.max(1, Math.round((h * a.height) / 100))
                : a.height;
          if (tw === null && th === null) break;
          img = img.resize(tw, th, {
            fit: a.mode === 'fit' ? 'inside' : a.mode === 'fill' ? 'cover' : 'fill',
            withoutEnlargement: !a.enlarge,
            kernel: 'lanczos3',
          });
          stage = STAGE.resize;
          // The exact size is known after the next flush; until then it is not needed (watermarks flush).
          break;
        }
        case 'watermarkText': {
          // Compositing needs the exact size so far: the pixels are made first (any action after it
          // flushes again, since a composite is the last thing sharp applies).
          const raw = await flatten(img);
          img = fromRaw(raw).composite([{ input: textOverlay(a, raw.width, raw.height), left: 0, top: 0 }]);
          w = raw.width;
          h = raw.height;
          stage = 9;
          break;
        }
        case 'watermarkImage': {
          const raw = await flatten(img);
          const path = watermarks[a.image];
          if (!path) throw new CodecError('INTERNAL', 'The watermark image is missing.');
          await knownFormat(path);
          const mark = await sharp(path, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
            .resize(Math.max(1, Math.round(raw.width * a.scale)), null, {
              fit: 'inside',
              withoutEnlargement: false,
            })
            .ensureAlpha()
            .linear([1, 1, 1, a.opacity], [0, 0, 0, 0])
            .png()
            .toBuffer({ resolveWithObject: true });
          const mw = Math.min(mark.info.width, raw.width);
          const mh = Math.min(mark.info.height, raw.height);
          const input =
            mw === mark.info.width && mh === mark.info.height
              ? mark.data
              : await sharp(mark.data).resize(mw, mh, { fit: 'inside' }).png().toBuffer();
          const margin = Math.round(Math.min(raw.width, raw.height) * 0.02);
          img = fromRaw(raw).composite([
            { input, ...place(a.position, raw.width, raw.height, mw, mh, margin) },
          ]);
          w = raw.width;
          h = raw.height;
          stage = 9;
          break;
        }
        case 'removeBackground': {
          if (!segment) throw new CodecError('INTERNAL', 'Remove Background runs from the Batch window.');
          const raw = await removeBackground(await flatten(img), a.model, segment);
          img = fromRaw(raw);
          w = raw.width;
          h = raw.height;
          stage = -1;
          once.clear();
          break;
        }
        case 'stripMetadata':
          policy = 'remove-all';
          break;
        case 'convert':
          convert = a;
          break;
      }
    }
    const raw = await flatten(img);
    const options = {
      ...defaultOptions(item.format),
      ...(convert && convert.format === item.format
        ? { quality: convert.quality, lossless: convert.lossless }
        : {}),
      metadata: policy,
    };
    // EXIF as the export keeps it (one JPEG APP1 segment at most), GPS removed unless Strip Metadata.
    const exif =
      policy === 'remove-all' || !meta.exif || meta.exif.byteLength > 65_533
        ? null
        : new Uint8Array(meta.exif);
    return await encodeRgba(
      new Uint8Array(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength),
      raw.width,
      raw.height,
      options,
      exif,
    );
  } finally {
    release();
  }
}

/** A semaphore over pixels: a file waits until its pixels fit in the budget (always alone if larger). */
function pixelGate(budget: number) {
  let inFlight = 0;
  const waiting: Array<() => void> = [];
  const admit = async (pixels: number) => {
    const need = Math.min(pixels, budget);
    while (inFlight > 0 && inFlight + need > budget) await new Promise<void>((r) => waiting.push(r));
    inFlight += need;
    return () => {
      inFlight -= need;
      waiting.splice(0).forEach((r) => r());
    };
  };
  return admit;
}

/** `output` is a file directly in `folder` (already resolved through symlinks), and not a symlink itself. */
/**
 * The file `output` names, checked to be directly in `folder` (both resolved through links, so macOS's
 * /var → /private/var and Windows' short names compare equal) and not a link or a hidden file. Returns its
 * real path.
 */
async function checkOutput(output: string, folder: string): Promise<string> {
  const out = resolve(output);
  const name = basename(out);
  const outside = () => new CodecError('INTERNAL', 'The output path is not in the output folder.');
  if (!name || name.startsWith('.') || name !== basename(output)) throw outside();
  const dir = await realpath(dirname(out)).catch(() => null);
  if (dir !== folder) throw outside();
  const target = join(folder, name);
  try {
    if ((await lstat(target)).isSymbolicLink())
      throw new CodecError('INTERNAL', 'The output path is a link; it was not written.');
  } catch (err) {
    if (err instanceof CodecError) throw err; // ENOENT: a new file
  }
  return target;
}

/** Runs the batch; `isCancelled` is checked before each file starts and before each output is kept. */
export async function runBatch(
  run: BatchRun,
  emit: (e: BatchEvent) => void,
  isCancelled: () => boolean,
  segment?: Segment,
): Promise<void> {
  const started = performance.now();
  const actions = BatchAction.array().max(32).parse(run.actions);
  const counts = { done: 0, failed: 0, skipped: 0, cancelled: 0 };
  let folder: string;
  try {
    folder = await realpath(run.folder);
  } catch {
    for (const item of run.items)
      emit({ index: item.index, status: 'failed', message: 'The output folder is not available.' });
    emit({ finished: { ...counts, failed: run.items.length, ms: 0 } });
    return;
  }
  const admit = pixelGate(PIXEL_BUDGET);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const item = run.items[next++];
      if (!item) return;
      if (isCancelled()) {
        counts.cancelled++;
        emit({ index: item.index, status: 'cancelled' });
        continue;
      }
      emit({ index: item.index, status: 'running' });
      const part = join(folder, `.${basename(item.output)}.${run.batchId}.part`);
      try {
        // As main planned it: anything not directly in the folder is refused, never "repaired".
        const out = await checkOutput(item.output, folder);
        const bytes = await processImage(item, actions, run.watermarks, admit, segment);
        if (isCancelled()) {
          counts.cancelled++;
          emit({ index: item.index, status: 'cancelled' });
          continue;
        }
        await writeFile(part, bytes, { flag: 'wx' });
        await checkOutput(out, folder);
        await rename(part, out);
        counts.done++;
        emit({ index: item.index, status: 'done', output: basename(out) });
      } catch (err) {
        await rm(part, { force: true }).catch(() => undefined);
        counts.failed++;
        const e = err instanceof CodecError ? err : toCodecError(err);
        emit({ index: item.index, status: 'failed', message: e.message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(16, run.concurrency)) }, worker));
  emit({ finished: { ...counts, ms: Math.round(performance.now() - started) } });
}
