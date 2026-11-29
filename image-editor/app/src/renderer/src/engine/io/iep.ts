import { deflateSync, inflateSync, strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  ADJUSTMENT_KIND_NAMES,
  AdjustmentLayerEntry,
  DocumentEntry,
  GroupLayerEntry,
  IEP_LIMITS,
  LayerBase,
  IEP_MIMETYPE,
  IEP_VERSION,
  Manifest,
  RasterLayerEntry,
  ShapeLayerEntry,
  TextLayerEntry,
  tileRange,
} from '@shared/iep-schema';
import { MASK_TILE_BYTES } from '../doc/selection';
import { TILE_BYTES, TILE_SIZE, parseTileKey, tileKey, type TileKey } from '../tiles/tile';
import type { DocSnapshot, LayerSnapshot, MaskSnapshot } from './snapshot';

/** Thrown for files that are not valid projects; `message` is shown to the user. */
export class IepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IepError';
  }
}

export type IepReadResult = {
  doc: DocSnapshot;
  /**
   * Set when the file was written by a newer version or contains layer types this version cannot edit.
   * The document opens, but saving must go to a new file (docs/05 §2.3).
   */
  readOnlyReason: string | null;
};

export type IepReadOptions = {
  /** Total inflated tile bytes allowed (memory budget), checked before inflating (docs/05 §2.4). */
  maxTileBytes: number;
};

// ---- tiles.bin (docs/05 §2.2) --------------------------------------------------------------------

const MAGIC = [0x49, 0x45, 0x50, 0x54]; // "IEPT"
const HEADER_BYTES = 16;
const ENTRY_HEADER_BYTES = 13;
const KIND_DATA = 0;
const KIND_UNIFORM = 1;

/** The packed RGBA value if every pixel of the tile is identical, else null. */
function uniformValue(data: Uint8Array): number | null {
  const v = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  const first = v[0]!;
  for (let i = 1; i < v.length; i++) if (v[i] !== first) return null;
  return first;
}

export function encodeTiles(tiles: ReadonlyArray<[TileKey, Uint8Array]>, channels: 1 | 4 = 4): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = HEADER_BYTES;
  for (const [key, data] of tiles) {
    const [tx, ty] = parseTileKey(key);
    const uniform = uniformValue(data);
    let payload: Uint8Array;
    if (uniform !== null) {
      payload = new Uint8Array(4);
      new DataView(payload.buffer).setUint32(0, uniform, true);
    } else {
      payload = deflateSync(data, { level: 6 });
    }
    const head = new Uint8Array(ENTRY_HEADER_BYTES);
    const dv = new DataView(head.buffer);
    dv.setInt32(0, tx, true);
    dv.setInt32(4, ty, true);
    dv.setUint8(8, uniform !== null ? KIND_UNIFORM : KIND_DATA);
    dv.setUint32(9, payload.byteLength, true);
    parts.push(head, payload);
    total += head.byteLength + payload.byteLength;
  }
  const out = new Uint8Array(total);
  out.set(MAGIC, 0);
  const dv = new DataView(out.buffer);
  dv.setUint16(4, 1, true); // version
  dv.setUint8(6, channels);
  dv.setUint8(7, 0); // alpha mode: straight
  dv.setUint16(8, TILE_SIZE, true);
  dv.setUint32(10, tiles.length, true);
  // bytes 14..15 reserved (zero)
  let at = HEADER_BYTES;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

type TileIndex = { tx: number; ty: number; kind: number; offset: number; length: number };

/** Parses entry headers without inflating anything, so limits can be checked first. */
function indexTiles(bin: Uint8Array, range: ReturnType<typeof tileRange>, channels: 1 | 4 = 4): TileIndex[] {
  if (bin.byteLength < HEADER_BYTES || MAGIC.some((m, i) => bin[i] !== m))
    throw new IepError('A layer in this project is damaged (bad tile header).');
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  if (dv.getUint16(4, true) !== 1 || dv.getUint8(6) !== channels || dv.getUint16(8, true) !== TILE_SIZE)
    throw new IepError('A layer in this project uses an unsupported tile format.');
  const count = dv.getUint32(10, true);
  if (count > IEP_LIMITS.maxTilesPerLayer || count > (range.tx1 - range.tx0) * (range.ty1 - range.ty0))
    throw new IepError('A layer in this project has too many tiles.');
  const out: TileIndex[] = [];
  const seen = new Set<string>();
  let at = HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    if (at + ENTRY_HEADER_BYTES > bin.byteLength) throw new IepError('A layer in this project is truncated.');
    const tx = dv.getInt32(at, true);
    const ty = dv.getInt32(at + 4, true);
    const kind = dv.getUint8(at + 8);
    const length = dv.getUint32(at + 9, true);
    at += ENTRY_HEADER_BYTES;
    if (tx < range.tx0 || ty < range.ty0 || tx >= range.tx1 || ty >= range.ty1)
      throw new IepError('A layer in this project has tiles too far outside the canvas.');
    if (kind !== KIND_DATA && kind !== KIND_UNIFORM)
      throw new IepError('A layer in this project is damaged.');
    if ((kind === KIND_UNIFORM && length !== 4) || at + length > bin.byteLength)
      throw new IepError('A layer in this project is truncated.');
    const k = `${tx},${ty}`;
    if (seen.has(k)) throw new IepError('A layer in this project is damaged (duplicate tile).');
    seen.add(k);
    out.push({ tx, ty, kind, offset: at, length });
    at += length;
  }
  return out;
}

function decodeTile(bin: Uint8Array, e: TileIndex, bytes: number = TILE_BYTES): Uint8Array {
  const payload = bin.subarray(e.offset, e.offset + e.length);
  if (e.kind === KIND_UNIFORM) {
    const data = new Uint8Array(bytes);
    const value = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
    new Uint32Array(data.buffer).fill(value);
    return data;
  }
  // Inflate into a fixed buffer one byte larger than a tile. fflate stops (without an error) when the
  // buffer is full, so memory stays bounded, and a stream that fills the extra byte is too long: a bomb.
  const buffer = new Uint8Array(bytes + 1);
  let out: Uint8Array;
  try {
    out = inflateSync(payload, { out: buffer });
  } catch {
    throw new IepError('A layer in this project is damaged (bad compressed tile).');
  }
  if (out.byteLength !== bytes) throw new IepError('A layer in this project is damaged (wrong tile size).');
  return buffer.subarray(0, bytes);
}

// ---- project zip ---------------------------------------------------------------------------------

const KNOWN_DOC_KEYS = new Set(Object.keys(DocumentEntry.shape));

/** A 3×3 row-major transform that only translates (all this version can edit for text and shapes). */
function onlyTranslation(t: number[]): boolean {
  const [a, b, , c, d, , g, h, i] = t;
  return a === 1 && b === 0 && c === 0 && d === 1 && g === 0 && h === 0 && i === 1;
}
const KNOWN_MANIFEST_KEYS = new Set(['format', 'version', 'app', 'document', 'layers']);
const KNOWN_RASTER_KEYS = new Set(Object.keys(RasterLayerEntry.shape));
const KNOWN_GROUP_KEYS = new Set(Object.keys(GroupLayerEntry.shape));
const KNOWN_ADJUSTMENT_KEYS = new Set(Object.keys(AdjustmentLayerEntry.shape));
const KNOWN_TEXT_KEYS = new Set(Object.keys(TextLayerEntry.shape));
const KNOWN_SHAPE_KEYS = new Set(Object.keys(ShapeLayerEntry.shape));

function pick(obj: Record<string, unknown>, known: Set<string>): Record<string, unknown> | undefined {
  const extra = Object.fromEntries(Object.entries(obj).filter(([k]) => !known.has(k)));
  return Object.keys(extra).length ? extra : undefined;
}

/** Serialises a document to `.iep` bytes (docs/05 §2). `previewPng` is the flattened preview, if any. */
export function writeIep(
  doc: DocSnapshot,
  opts: { appVersion: string; previewPng?: Uint8Array },
): Uint8Array {
  const files: Zippable = {
    // First and stored, so tools can sniff the type (ODF/EPUB convention).
    mimetype: [strToU8(IEP_MIMETYPE), { level: 0 }],
  };
  // Tile paths use a running index, not the id: ids come from files and must never become zip paths.
  let next = 0;
  // Masks live in memory as RGBA (coverage in alpha) and on disk as one channel (docs/05 §2.2).
  const writeMask = (m: MaskSnapshot, n: number) => {
    const maskPath = `masks/${n}/tiles.bin`;
    const alpha = m.tiles.map(([key, rgba]): [TileKey, Uint8Array] => {
      const a = new Uint8Array(TILE_SIZE * TILE_SIZE);
      for (let i = 0; i < a.length; i++) a[i] = rgba[i * 4 + 3]!;
      return [key, a];
    });
    files[maskPath] = [encodeTiles(alpha, 1), { level: 0 }];
    return { background: m.background, enabled: m.enabled, linked: m.linked, tiles: maskPath };
  };
  const entry = (l: LayerSnapshot): Record<string, unknown> => {
    const common = {
      ...l.extra,
      id: l.id,
      type: l.type,
      name: l.name,
      visible: l.visible,
      opacity: l.opacity,
      fillOpacity: l.fillOpacity,
      blendMode: l.blendMode,
      locks: l.locks,
      clipped: l.clipped,
    };
    if (l.type === 'group')
      return {
        ...common,
        passThrough: l.passThrough,
        collapsed: l.collapsed,
        children: l.children.map(entry),
      };
    const n = next++;
    if (l.type === 'adjustment') {
      const mask = l.mask ? writeMask(l.mask, n) : undefined;
      if (!mask) delete (common as Record<string, unknown>)['mask'];
      return { ...common, adjustment: l.adjustment, ...(mask ? { mask } : {}) };
    }
    const tiles = `layers/${n}/tiles.bin`;
    files[tiles] = [encodeTiles(l.tiles), { level: 0 }]; // payloads are already deflated
    // Layer styles (FR-LAY-07); none = no key.
    if (l.styles) Object.assign(common, { styles: l.styles });
    else delete (common as Record<string, unknown>)['styles'];
    if (l.type === 'text' || l.type === 'shape') {
      // docs/05 §2: the rendering is the text or shape layer's `cache`.
      const mask = l.mask ? writeMask(l.mask, n) : undefined;
      delete (common as Record<string, unknown>)['mask'];
      const model = l.type === 'text' ? { text: l.text } : { shape: l.shape };
      return { ...common, ...model, transform: l.transform, cache: tiles, ...(mask ? { mask } : {}) };
    }
    if (!l.mask) {
      delete (common as Record<string, unknown>)['mask']; // never keep a stale reference from another version
      return { ...common, tiles };
    }
    const mask = writeMask(l.mask, n);
    return { ...common, tiles, mask };
  };
  const layers = doc.layers.map(entry);
  const document: Record<string, unknown> = {
    ...doc.extra?.document,
    width: doc.width,
    height: doc.height,
    ppi: doc.ppi,
    colorSpace: 'sRGB',
    guides: doc.guides,
    activeLayerId: doc.activeLayerId,
    name: doc.name,
    sourceProfile: doc.sourceProfile,
  };
  if (doc.exif) {
    document['exif'] = 'meta/exif.bin';
    files['meta/exif.bin'] = [doc.exif, { level: 6 }];
  }
  if (doc.selection?.length) {
    document['selection'] = 'selection/tiles.bin';
    files['selection/tiles.bin'] = [encodeTiles(doc.selection, 1), { level: 0 }];
  } else delete document['selection']; // never keep a stale reference from another version's file
  // Saved selections (FR-SEL-07): one channel each, at a running index (names and ids never become paths).
  if (doc.channels?.length)
    document['channels'] = doc.channels.map((c, i) => {
      const path = `channels/${i}/tiles.bin`;
      files[path] = [encodeTiles(c.tiles, 1), { level: 0 }];
      return { id: c.id, name: c.name, tiles: path };
    });
  else delete document['channels'];
  const manifest = {
    ...doc.extra?.manifest,
    format: 'iep',
    version: IEP_VERSION,
    app: { name: 'ImageEditor', version: opts.appVersion },
    document,
    layers,
  };
  files['manifest.json'] = [strToU8(JSON.stringify(manifest, null, 1)), { level: 6 }];
  if (opts.previewPng) files['preview.png'] = [opts.previewPng, { level: 0 }];
  return zipSync(files);
}

/** Parses and validates `.iep` bytes into a document snapshot, enforcing docs/05 §2.4 limits. */
export function readIep(bytes: Uint8Array, opts: IepReadOptions): IepReadResult {
  let entries: Record<string, Uint8Array>;
  let declared = 0;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        // Only read what we understand; reject traversal names outright.
        if (file.name.includes('..') || file.name.startsWith('/') || file.name.includes('\\'))
          throw new IepError('This project contains invalid file names.');
        declared += file.originalSize;
        if (declared > opts.maxTileBytes + IEP_LIMITS.maxManifestBytes)
          throw new IepError('This project is too large to open with the current memory budget.');
        return true;
      },
    });
  } catch (err) {
    if (err instanceof IepError) throw err;
    throw new IepError('This file is not a valid project (it could not be unzipped).');
  }
  if (!entries['mimetype'] || strFromU8(entries['mimetype']).trim() !== IEP_MIMETYPE)
    throw new IepError('This file is not an ImageEditor project.');
  const rawManifest = entries['manifest.json'];
  if (!rawManifest || rawManifest.byteLength > IEP_LIMITS.maxManifestBytes)
    throw new IepError('This project has no readable manifest.');

  let json: unknown;
  try {
    json = JSON.parse(strFromU8(rawManifest));
  } catch {
    throw new IepError('This project has a damaged manifest.');
  }
  const parsed = Manifest.safeParse(json);
  if (!parsed.success) throw new IepError('This project has an invalid manifest.');
  const manifest = parsed.data;

  const reasons: string[] = [];
  if (manifest.version > IEP_VERSION)
    reasons.push('This project was saved by a newer version of ImageEditor.');

  const { width, height } = manifest.document;
  const range = tileRange(width, height, TILE_SIZE);

  // Validate the whole tree and index every tile before inflating anything (bomb guard).
  type Plan =
    | {
        kind: 'raster';
        entry: RasterLayerEntry;
        bin: Uint8Array;
        index: TileIndex[];
        mask: { bin: Uint8Array; index: TileIndex[] } | null;
      }
    | { kind: 'group'; entry: GroupLayerEntry; children: Plan[] }
    | {
        kind: 'adjustment';
        entry: AdjustmentLayerEntry;
        mask: { bin: Uint8Array; index: TileIndex[] } | null;
      }
    | {
        kind: 'text';
        entry: TextLayerEntry;
        bin: Uint8Array;
        index: TileIndex[];
        mask: { bin: Uint8Array; index: TileIndex[] } | null;
        /** A transform this version cannot edit (rotation, scale): the layer opens as its pixels. */
        asPixels: boolean;
      }
    | {
        kind: 'shape';
        entry: ShapeLayerEntry;
        bin: Uint8Array;
        index: TileIndex[];
        mask: { bin: Uint8Array; index: TileIndex[] } | null;
        asPixels: boolean;
      };
  const ids = new Set<string>();
  let skipped = 0;
  let missingMasks = 0;
  let transformedText = 0;
  let tileCount = 0;
  let layerCount = 0;
  const plan = (list: unknown[], depth: number): Plan[] => {
    if (depth > IEP_LIMITS.maxGroupDepth) throw new IepError('This project has groups nested too deeply.');
    const out: Plan[] = [];
    for (const raw of list) {
      if (++layerCount > IEP_LIMITS.maxLayers) throw new IepError('This project has too many layers.');
      const base = LayerBase.safeParse(raw);
      if (!base.success) throw new IepError('This project has an invalid layer.');
      const known =
        base.data.type === 'raster' ||
        base.data.type === 'group' ||
        base.data.type === 'adjustment' ||
        base.data.type === 'text' ||
        base.data.type === 'shape';
      // An adjustment of a kind from a newer version is left out like an unknown layer type.
      const kind = (raw as { adjustment?: { kind?: unknown } }).adjustment?.kind;
      if (!known || (base.data.type === 'adjustment' && !ADJUSTMENT_KIND_NAMES.some((k) => k === kind))) {
        skipped++;
        continue;
      }
      if (ids.has(base.data.id)) throw new IepError('This project has duplicate layer ids.');
      ids.add(base.data.id);
      if (base.data.type === 'group') {
        const group = GroupLayerEntry.safeParse(raw);
        if (!group.success) throw new IepError('This project has an invalid layer.');
        out.push({ kind: 'group', entry: group.data, children: plan(group.data.children, depth + 1) });
        continue;
      }
      // The layer mask: damaged = a damaged file (like pixels); missing (an older version re-saved the file
      // without it) = the layer opens without it and the document read-only, so nothing hidden is saved over.
      const maskOf = (maskEntry: { tiles: string } | undefined) => {
        if (!maskEntry) return null;
        const maskBin = entries[maskEntry.tiles];
        if (!maskBin) {
          missingMasks++;
          return null;
        }
        const index = indexTiles(maskBin, range, 1);
        tileCount += index.length; // held as RGBA in memory
        return { bin: maskBin, index };
      };
      if (base.data.type === 'adjustment') {
        const adjustment = AdjustmentLayerEntry.safeParse(raw);
        if (!adjustment.success) throw new IepError('This project has an invalid layer.');
        out.push({ kind: 'adjustment', entry: adjustment.data, mask: maskOf(adjustment.data.mask) });
        continue;
      }
      if (base.data.type === 'text') {
        const text = TextLayerEntry.safeParse(raw);
        if (!text.success) throw new IepError('This project has an invalid layer.');
        const bin = entries[text.data.cache];
        if (!bin) throw new IepError(`Layer “${text.data.name}” is missing its pixels.`);
        const index = indexTiles(bin, range);
        tileCount += index.length;
        const asPixels = !onlyTranslation(text.data.transform);
        if (asPixels) transformedText++;
        out.push({ kind: 'text', entry: text.data, bin, index, mask: maskOf(text.data.mask), asPixels });
        continue;
      }
      if (base.data.type === 'shape') {
        const shape = ShapeLayerEntry.safeParse(raw);
        if (!shape.success) throw new IepError('This project has an invalid layer.');
        const bin = entries[shape.data.cache];
        if (!bin) throw new IepError(`Layer “${shape.data.name}” is missing its pixels.`);
        const index = indexTiles(bin, range);
        tileCount += index.length;
        const asPixels = !onlyTranslation(shape.data.transform);
        if (asPixels) transformedText++;
        out.push({ kind: 'shape', entry: shape.data, bin, index, mask: maskOf(shape.data.mask), asPixels });
        continue;
      }
      const layer = RasterLayerEntry.safeParse(raw);
      if (!layer.success) throw new IepError('This project has an invalid layer.');
      const bin = entries[layer.data.tiles];
      if (!bin) throw new IepError(`Layer “${layer.data.name}” is missing its pixels.`);
      const index = indexTiles(bin, range);
      tileCount += index.length;
      out.push({ kind: 'raster', entry: layer.data, bin, index, mask: maskOf(layer.data.mask) });
    }
    return out;
  };
  const plans = plan(manifest.layers, 0);
  if (skipped > 0)
    reasons.push(
      `${skipped} layer${skipped === 1 ? '' : 's'} use features this version cannot show, so ${skipped === 1 ? 'it is' : 'they are'} left out.`,
    );
  if (missingMasks > 0)
    reasons.push(
      `${missingMasks} layer mask${missingMasks === 1 ? ' is' : 's are'} missing from this file, so ${missingMasks === 1 ? 'its layer shows' : 'their layers show'} unmasked.`,
    );
  if (transformedText > 0)
    reasons.push(
      `${transformedText} text or shape layer${transformedText === 1 ? ' is' : 's are'} transformed in a way this version cannot edit, so ${transformedText === 1 ? 'it opens' : 'they open'} as pixels.`,
    );
  if (plans.length === 0) throw new IepError('This project has no layers this version can open.');
  // The saved selection: optional, so a missing or damaged entry only loses the selection, never the file.
  // Its tiles must lie on the canvas.
  let selectionIndex: { bin: Uint8Array; index: TileIndex[] } | null = null;
  const selectionPath = manifest.document.selection;
  if (selectionPath && entries[selectionPath]) {
    try {
      const canvas = {
        tx0: 0,
        ty0: 0,
        tx1: Math.ceil(width / TILE_SIZE),
        ty1: Math.ceil(height / TILE_SIZE),
      };
      selectionIndex = { bin: entries[selectionPath], index: indexTiles(entries[selectionPath], canvas, 1) };
    } catch {
      selectionIndex = null;
    }
  }
  // Saved selections (FR-SEL-07): one that is missing or damaged is left out, and the document opens
  // read-only so the file that has it is never saved over without it.
  const canvasTiles = {
    tx0: 0,
    ty0: 0,
    tx1: Math.ceil(width / TILE_SIZE),
    ty1: Math.ceil(height / TILE_SIZE),
  };
  const channelIndexes: Array<{ id: string; name: string; bin: Uint8Array; index: TileIndex[] }> = [];
  let missingChannels = 0;
  const channelIds = new Set<string>();
  for (const c of manifest.document.channels ?? []) {
    const bin = entries[c.tiles];
    // A second channel with the same id is damage too: it is left out and the file opens read-only.
    if (!bin || channelIds.has(c.id)) {
      missingChannels++;
      continue;
    }
    try {
      channelIndexes.push({ id: c.id, name: c.name, bin, index: indexTiles(bin, canvasTiles, 1) });
      channelIds.add(c.id);
    } catch {
      missingChannels++;
    }
  }
  if (missingChannels > 0)
    reasons.push(
      `${missingChannels} saved selection${missingChannels === 1 ? ' is' : 's are'} missing from this file.`,
    );
  // In memory the selection stays one byte a pixel; channels become RGBA grids, like layer masks.
  const selectionBytes =
    (selectionIndex?.index.length ?? 0) * MASK_TILE_BYTES +
    channelIndexes.reduce((n, c) => n + c.index.length, 0) * TILE_BYTES;
  if (tileCount * TILE_BYTES + selectionBytes > opts.maxTileBytes)
    throw new IepError('This project is too large to open with the current memory budget.');

  const build = (p: Plan): LayerSnapshot => {
    const e = p.entry;
    const common = {
      id: e.id,
      name: e.name,
      visible: e.visible,
      opacity: e.opacity,
      fillOpacity: e.fillOpacity,
      blendMode: e.blendMode,
      locks: e.locks,
      clipped: e.clipped,
    };
    if (p.kind === 'group') {
      const extra = pick(p.entry, KNOWN_GROUP_KEYS);
      return {
        ...common,
        type: 'group',
        passThrough: p.entry.passThrough,
        collapsed: p.entry.collapsed,
        children: p.children.map(build),
        ...(extra ? { extra } : {}),
      };
    }
    const m = p.entry.mask;
    const mask =
      m && p.mask
        ? {
            background: m.background,
            enabled: m.enabled,
            linked: m.linked,
            tiles: p.mask.index.map((t): [TileKey, Uint8Array] => {
              const a = decodeTile(p.mask!.bin, t, MASK_TILE_BYTES);
              const rgba = new Uint8Array(TILE_BYTES);
              for (let i = 0; i < a.length; i++) rgba[i * 4 + 3] = a[i]!;
              return [tileKey(t.tx, t.ty), rgba];
            }),
          }
        : null;
    if (p.kind === 'adjustment') {
      const extra = pick(p.entry, KNOWN_ADJUSTMENT_KEYS);
      return {
        ...common,
        type: 'adjustment',
        adjustment: p.entry.adjustment,
        mask,
        ...(extra ? { extra } : {}),
      };
    }
    if (p.kind === 'shape') {
      const tiles = p.index.map((t): [TileKey, Uint8Array] => [tileKey(t.tx, t.ty), decodeTile(p.bin, t)]);
      const styles = p.entry.styles ? { styles: p.entry.styles } : {};
      if (p.asPixels) return { ...common, type: 'raster', tiles, ...(mask ? { mask } : {}), ...styles };
      const extra = pick(p.entry, KNOWN_SHAPE_KEYS);
      return {
        ...common,
        ...styles,
        type: 'shape',
        shape: p.entry.shape,
        transform: p.entry.transform,
        tiles,
        ...(mask ? { mask } : {}),
        ...(extra ? { extra } : {}),
      };
    }
    if (p.kind === 'text') {
      const tiles = p.index.map((t): [TileKey, Uint8Array] => [tileKey(t.tx, t.ty), decodeTile(p.bin, t)]);
      // Pixels only (the document opens read-only, so the text in the file is never saved over).
      const styles = p.entry.styles ? { styles: p.entry.styles } : {};
      if (p.asPixels) return { ...common, type: 'raster', tiles, ...(mask ? { mask } : {}), ...styles };
      const extra = pick(p.entry, KNOWN_TEXT_KEYS);
      return {
        ...common,
        ...styles,
        type: 'text',
        text: p.entry.text,
        transform: p.entry.transform,
        tiles,
        ...(mask ? { mask } : {}),
        ...(extra ? { extra } : {}),
      };
    }
    const extra = pick(p.entry, KNOWN_RASTER_KEYS);
    const tiles: Array<[TileKey, Uint8Array]> = p.index.map((t) => [
      tileKey(t.tx, t.ty),
      decodeTile(p.bin, t),
    ]);
    return {
      ...common,
      type: 'raster',
      tiles,
      ...(mask ? { mask } : {}),
      ...(p.entry.styles ? { styles: p.entry.styles } : {}),
      ...(extra ? { extra } : {}),
    };
  };
  const layers = plans.map(build);
  let selection: Array<[TileKey, Uint8Array]> | null = null;
  if (selectionIndex) {
    try {
      const { bin, index } = selectionIndex;
      selection = index.map((t) => [tileKey(t.tx, t.ty), decodeTile(bin, t, MASK_TILE_BYTES)]);
    } catch {
      selection = null;
    }
  }

  const channels: NonNullable<DocSnapshot['channels']> = [];
  for (const c of channelIndexes) {
    try {
      channels.push({
        id: c.id,
        name: c.name,
        tiles: c.index.map((t) => [tileKey(t.tx, t.ty), decodeTile(c.bin, t, MASK_TILE_BYTES)]),
      });
    } catch {
      reasons.push(`The saved selection “${c.name}” is damaged.`);
    }
  }

  const d = manifest.document;
  const exifPath = d.exif;
  const extraManifest = pick(manifest, KNOWN_MANIFEST_KEYS);
  const extraDocument = pick(d, KNOWN_DOC_KEYS);
  const doc: DocSnapshot = {
    width,
    height,
    ppi: d.ppi,
    guides: d.guides,
    name: d.name ?? 'Untitled',
    sourceProfile: d.sourceProfile ?? null,
    exif: exifPath && entries[exifPath] ? entries[exifPath] : null,
    activeLayerId: d.activeLayerId && ids.has(d.activeLayerId) ? d.activeLayerId : layers.at(-1)!.id,
    layers,
    selection,
    ...(channels.length ? { channels } : {}),
    ...(extraManifest || extraDocument
      ? {
          extra: {
            ...(extraManifest ? { manifest: extraManifest } : {}),
            ...(extraDocument ? { document: extraDocument } : {}),
          },
        }
      : {}),
  };
  return { doc, readOnlyReason: reasons.length ? reasons.join(' ') : null };
}
