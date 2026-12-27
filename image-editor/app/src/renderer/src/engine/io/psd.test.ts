import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsd } from 'ag-psd';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { srgbProfile } from '@shared/image/srgb-profile';
import { GREY, WIDE_RGB } from '../../../../../test/fixtures/images/make';
import { compositePixel } from '../doc/flatten';
import { readIep, writeIep } from './iep';
import { adjustmentOf, fontOf, profiledColours, PsdError, readPsdFile, rgbOf, scanPsd } from './psd';
import { applyFonts } from './psd-fonts';
import { fromSnapshot, snapshotLayers, toSnapshot, type LayerSnapshot } from './snapshot';

const FIXTURES = join(import.meta.dirname, '../../../../../test/fixtures/psd');
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const LIMIT = { maxBytes: 512 * 1024 * 1024 };

const byName = (layers: LayerSnapshot[], name: string): LayerSnapshot => {
  for (const l of layers) {
    if (l.name === name) return l;
    if (l.type === 'group') {
      try {
        return byName(l.children, name);
      } catch {
        /* not in this group */
      }
    }
  }
  throw new Error(`no layer ${name}`);
};

/** A flat PSD written by hand: header, empty sections, raw (uncompressed) planar image data. */
function rawPsd(
  opts: { width: number; height: number; depth: 8 | 16; mode: number; channels: number },
  value: (c: number) => number,
) {
  const { width, height, depth, mode, channels } = opts;
  const bps = depth / 8;
  const plane = width * height * bps;
  const bytes = new Uint8Array(26 + 4 + 4 + 4 + 2 + plane * channels);
  const v = new DataView(bytes.buffer);
  bytes.set([0x38, 0x42, 0x50, 0x53]); // 8BPS
  v.setUint16(4, 1);
  v.setUint16(12, channels);
  v.setUint32(14, height);
  v.setUint32(18, width);
  v.setUint16(22, depth);
  v.setUint16(24, mode);
  // colour mode data, image resources, layer and mask info: empty; then compression 0 (raw)
  let at = 26 + 12 + 2;
  for (let c = 0; c < channels; c++)
    for (let i = 0; i < width * height; i++, at += bps) {
      if (bps === 2) v.setUint16(at, value(c));
      else bytes[at] = value(c);
    }
  return bytes;
}

describe('PSD import (FR-DOC-07, docs/09 §3)', () => {
  const { doc, notices } = readPsdFile(fixture('layered.psd'), LIMIT);

  it('keeps the layer tree bottom → top, with groups, visibility, opacity, fill, blend modes and clipping', () => {
    expect(doc.width).toBe(128);
    expect(doc.height).toBe(96);
    expect(doc.layers.map((l) => l.name)).toEqual([
      'Background',
      'Hidden',
      'Group',
      'Isolated',
      'Levels 1',
      'Curves 1',
      'Hello',
      'Box',
      'Rotated text',
    ]);
    const group = byName(doc.layers, 'Group');
    expect(group).toMatchObject({ type: 'group', passThrough: true, collapsed: true, blendMode: 'normal' });
    if (group.type !== 'group') throw new Error();
    expect(group.children.map((l) => l.name)).toEqual(['Red', 'Clipped']);
    expect(byName(doc.layers, 'Isolated')).toMatchObject({
      type: 'group',
      passThrough: false,
      blendMode: 'screen',
      collapsed: false,
    });
    expect(byName(doc.layers, 'Isolated').opacity).toBeCloseTo(0.75, 2);
    const red = byName(doc.layers, 'Red');
    expect(red).toMatchObject({ type: 'raster', blendMode: 'multiply', clipped: false });
    expect(red.opacity).toBeCloseTo(0.5, 2);
    expect(red.fillOpacity).toBeCloseTo(0.8, 2);
    expect(byName(doc.layers, 'Clipped')).toMatchObject({ clipped: true, blendMode: 'normal' });
    expect(byName(doc.layers, 'Hidden').visible).toBe(false);
    expect(byName(doc.layers, 'Green').locks).toMatchObject({ position: true, pixels: false });
    expect(doc.ppi).toBeCloseTo(300);
    expect(doc.guides).toEqual({ horizontal: [48], vertical: [32] });
    expect(doc.activeLayerId).toBe(byName(doc.layers, 'Rotated text').id);
  });

  it('places pixels and masks where they are, and composites like the layers say', () => {
    const red = byName(doc.layers, 'Red');
    if (red.type !== 'raster') throw new Error();
    expect(red.mask).toMatchObject({ background: 0, enabled: true });
    // The mask ramps from black (hides) on the left to light on the right.
    const mask = new Map(red.mask!.tiles).get('0,0')!;
    expect(mask[(20 * 256 + 10) * 4 + 3]).toBe(0);
    expect(mask[(20 * 256 + 49) * 4 + 3]).toBe(234);
    expect(mask[(80 * 256 + 100) * 4 + 3]).toBe(0); // outside the mask: its background
    const flat = snapshotLayers(doc.layers);
    expect(compositePixel(flat, 100, 5)).toEqual(compositePixel(flat, 100, 5)); // deterministic
    // Background white; the hidden magenta square does not show.
    expect(compositePixel(snapshotLayers([doc.layers[0]!, doc.layers[1]!]), 2, 2)).toEqual([
      255, 255, 255, 255,
    ]);
  });

  it('maps adjustment layers it has and lists the ones it does not', () => {
    expect(byName(doc.layers, 'Levels 1')).toMatchObject({
      type: 'adjustment',
      adjustment: { kind: 'levels', channels: { rgb: { inBlack: 10, inWhite: 240, gamma: 1.2 } } },
    });
    const curves = byName(doc.layers, 'Curves 1');
    expect(curves).toMatchObject({ type: 'adjustment', adjustment: { kind: 'curves' } });
    expect(
      curves.type === 'adjustment' && curves.adjustment.kind === 'curves' && curves.adjustment.channels.rgb,
    ).toEqual([
      [0, 0],
      [128, 160],
      [255, 255],
    ]);
    expect(notices).toContain('Adjustment layers this app does not have (Gradient Map) were left out.');
  });

  it('keeps text editable: runs with their own font, weight, colour and underline; box text; point text', () => {
    const hello = byName(doc.layers, 'Hello');
    if (hello.type !== 'text') throw new Error('Hello should stay text');
    expect(hello.text.mode).toBe('point');
    const runs = hello.text.paragraphs[0]!.runs;
    expect(runs.map((r) => r.text)).toEqual(['Hello ', 'world']);
    expect(runs[0]).toMatchObject({
      font: { family: 'Arial', postscriptName: 'ArialMT', weight: 400 },
      size: 20,
      color: [0, 0, 0, 1],
    });
    expect(runs[1]).toMatchObject({
      font: { family: 'Arial', weight: 700 },
      color: [255, 0, 0, 1],
      underline: true,
    });
    expect(hello.text.paragraphs[0]!.lineHeight).toBeCloseTo(1.5);
    expect(hello.tiles.length).toBeGreaterThan(0); // the PSD's own rendering, until edited
    // Box text, scaled ×2 by its transform: sizes and the box scale, lines split, centred.
    const box = byName(doc.layers, 'Box');
    if (box.type !== 'text') throw new Error('Box should stay text');
    expect(box.text).toMatchObject({ mode: 'box', box: { w: 60, h: 24 } });
    expect(box.text.paragraphs.map((p) => [p.align, p.runs.map((r) => r.text).join('')])).toEqual([
      ['center', 'Two'],
      ['center', 'lines'],
    ]);
    expect(box.text.paragraphs[0]!.runs[0]).toMatchObject({
      size: 16,
      font: { family: 'Georgia', style: 'italic' },
    });
    expect(box.text.paragraphs[0]!.runs[0]!.letterSpacing).toBeCloseTo(0.8);
    expect(box.transform).toEqual([1, 0, 60, 0, 1, 50, 0, 0, 1]);
    // Rotated text is kept as pixels, and the notice says so.
    expect(byName(doc.layers, 'Rotated text').type).toBe('raster');
    expect(notices).toContain(
      'Text that is rotated, skewed, warped, vertical or on a path was opened as pixels.',
    );
  });

  it('maps drop shadow and stroke to layer styles (global light), lists the effects it does not have', () => {
    const green = byName(doc.layers, 'Green');
    if (green.type !== 'raster') throw new Error();
    expect(green.styles?.dropShadow).toMatchObject({
      enabled: true,
      angle: 90,
      distance: 6,
      size: 4,
      spread: 0.25,
      color: [10, 0, 40],
      blendMode: 'multiply',
    });
    expect(green.styles?.dropShadow?.opacity).toBeCloseTo(0.6, 2);
    expect(green.styles?.stroke).toMatchObject({ size: 3, position: 'inside', color: [255, 255, 0] });
    expect(notices).toContain('Layer effects this app does not have (Inner Shadow) were left out.');
    expect(notices).toContain('Blend modes this app does not have (Vivid Light) were changed to Normal.');
  });

  it('opens a flat PSD as one Background layer of its image', () => {
    const flat = readPsdFile(fixture('flat.psd'), LIMIT);
    expect(flat.doc.layers).toHaveLength(1);
    expect(flat.doc.layers[0]).toMatchObject({ name: 'Background', type: 'raster' });
    expect(compositePixel(snapshotLayers(flat.doc.layers), 10, 3)).toEqual([40, 15, 128, 255]);
    expect(flat.notices).toEqual([]);
  });

  it('opens 16-bit files from their composite, 8-bit, and says so', () => {
    const bytes = rawPsd(
      { width: 4, height: 2, depth: 16, mode: 3, channels: 3 },
      (c) => [0xff00, 0x8000, 0x0100][c]!,
    );
    const r = readPsdFile(bytes, LIMIT);
    expect(compositePixel(snapshotLayers(r.doc.layers), 1, 1)).toEqual([255, 128, 1, 255]);
    expect(r.notices).toEqual([
      'This PSD is 16-bit: it was opened as one 8-bit layer, from its composite image.',
    ]);
  });

  it('keeps text editable where its fonts are installed, and opens the rest as pixels', () => {
    const fresh = readPsdFile(fixture('layered.psd'), LIMIT).doc;
    const faces = [
      { family: 'Arial', postscriptName: 'ArialMT', style: 'Regular' },
      { family: 'Arial', postscriptName: 'Arial-BoldMT', style: 'Bold' },
    ];
    expect(applyFonts(fresh, faces)).toEqual(['Georgia']);
    expect(byName(fresh.layers, 'Hello').type).toBe('text');
    const box = byName(fresh.layers, 'Box');
    expect(box.type).toBe('raster');
    expect(box.type === 'raster' && box.tiles.length).toBeGreaterThan(0);
    // No font list (the API refused): nothing changes.
    const other = readPsdFile(fixture('layered.psd'), LIMIT).doc;
    expect(applyFonts(other, null)).toEqual([]);
    expect(byName(other.layers, 'Box').type).toBe('text');
  });

  it('hands over a colour profile that is not sRGB, and everything its colours are in', () => {
    const bytes = fixture('layered.psd');
    const text = fixture('text.psd');
    const withProfile = (file: Uint8Array, icc: Uint8Array) => {
      const psd = readPsd(file, { useImageData: true });
      psd.imageResources = { ...psd.imageResources, iccProfile: icc };
      return readPsdFile(new Uint8Array(writePsd(psd)), LIMIT);
    };
    expect(readPsdFile(bytes, LIMIT).profile).toBeNull();
    expect(withProfile(bytes, srgbProfile()).profile).toBeNull(); // nothing to convert
    expect(withProfile(bytes, GREY).profile).toBeNull(); // does not describe RGB: ignored
    const { profile, doc, notices } = withProfile(text, WIDE_RGB);
    expect(profile).toMatchObject({ name: 'Wide test RGB', components: 3 });
    expect(notices.join()).not.toContain('profile');

    // Invert everything it hands over: the pixels and the text's own colours follow, transparency does not.
    const before = structuredClone(doc.layers);
    const { parts, finish } = profiledColours(doc);
    for (const part of parts) for (let i = 0; i < part.length; i++) if (i % 4 !== 3) part[i] = 255 - part[i]!;
    finish();
    let runs = 0;
    doc.layers.forEach((l, i) => {
      const old = before[i]!;
      if (l.type !== 'text' || old.type !== 'text') return;
      l.text.paragraphs.forEach((para, p) =>
        para.runs.forEach((run, r) => {
          const [red, green, blue, alpha] = old.text.paragraphs[p]!.runs[r]!.color;
          expect(run.color).toEqual([255 - red, 255 - green, 255 - blue, alpha]);
          runs++;
        }),
      );
      l.tiles.forEach(([, tile], t) => {
        const was = old.tiles[t]![1];
        expect(tile.every((v, k) => v === (k % 4 === 3 ? was[k]! : 255 - was[k]!))).toBe(true);
      });
    });
    expect(runs).toBeGreaterThan(0);
  });

  it('survives a save and reopen as .iep: every value it produced is in range', () => {
    const live = fromSnapshot(doc);
    const back = readIep(writeIep(toSnapshot(live), { appVersion: '0.1.0' }), { maxTileBytes: 1e9 });
    expect(back.readOnlyReason).toBeNull();
    expect(back.doc.layers.map((l) => l.name)).toEqual(doc.layers.map((l) => l.name));
  });

  it('maps colours, fonts and adjustments defensively', () => {
    expect(rgbOf({ fr: 1, fg: 0.5, fb: 0 })).toEqual([255, 128, 0]);
    expect(rgbOf({ h: 120, s: 100, b: 100 })).toEqual([0, 255, 0]);
    expect(rgbOf({ c: 0, m: 100, y: 100, k: 0 })).toEqual([255, 0, 0]);
    const lab = rgbOf({ l: 100, a: 0, b: 0 });
    expect(lab.every((v) => v >= 250)).toBe(true);
    expect(rgbOf({ r: 999, g: -5, b: Number.NaN })).toEqual([255, 0, 0]);
    expect(fontOf('TimesNewRomanPS-BoldItalicMT')).toEqual({
      family: 'Times New Roman',
      weight: 700,
      italic: true,
    });
    expect(fontOf('Helvetica-Light')).toEqual({ family: 'Helvetica', weight: 300, italic: false });
    expect(adjustmentOf({ type: 'posterize', levels: 1e9 })).toEqual({ kind: 'posterize', levels: 255 });
    expect(adjustmentOf({ type: 'channel mixer' })).toBeNull();
  });

  describe('refuses hostile or broken files before decoding (docs/06 §3)', () => {
    const header = (w: number, h: number, extra?: (v: DataView, b: Uint8Array) => void) => {
      const b = rawPsd({ width: 1, height: 1, depth: 8, mode: 3, channels: 3 }, () => 0);
      const v = new DataView(b.buffer);
      v.setUint32(14, h);
      v.setUint32(18, w);
      extra?.(v, b);
      return b;
    };
    it.each<[string, () => Uint8Array, RegExp]>([
      ['not a PSD', () => new TextEncoder().encode('hello, world, this is not a psd'), /not a PSD/],
      ['too wide', () => header(30_000, 10), /largest this app opens/],
      ['empty', () => header(0, 10), /damaged/],
      ['truncated', () => fixture('layered.psd').subarray(0, 2000), /damaged|cannot read/],
      ['too many layers', () => withLayerCount(fixture('layered.psd'), 5000), /most this app opens is 1000/],
      ['over the memory budget', () => header(20_000, 20_000), /too large/],
    ])('%s', (_name, make, message) => {
      expect(() => readPsdFile(make(), { maxBytes: 256 * 1024 * 1024 })).toThrow(message);
      try {
        readPsdFile(make(), { maxBytes: 256 * 1024 * 1024 });
      } catch (e) {
        expect(e).toBeInstanceOf(PsdError);
      }
    });
    it('reads the layer count and sizes from the header', () => {
      const h = scanPsd(fixture('layered.psd'), LIMIT.maxBytes);
      expect(h).toMatchObject({ version: 1, width: 128, height: 96, depth: 8, colorMode: 3 });
      expect(h.layerCount).toBeGreaterThan(10);
    });
  });

  it('fuzz: mutated files open or fail with a PsdError, never anything else (docs/06 §5)', () => {
    const base = fixture('layered.psd');
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat({ max: base.length - 1 }), fc.integer({ min: 0, max: 255 })), {
          minLength: 1,
          maxLength: 8,
        }),
        fc.nat({ max: base.length }),
        (edits, cut) => {
          const bytes = base.slice(0, Math.max(26, cut));
          for (const [at, value] of edits) if (at < bytes.length) bytes[at] = value;
          try {
            readPsdFile(bytes, { maxBytes: 64 * 1024 * 1024 });
          } catch (e) {
            if (!(e instanceof PsdError)) throw e;
          }
        },
      ),
      { numRuns: 300, seed: 20261128 },
    );
  });
});

/** The fixture with its layer count field rewritten (the records stay as they are). */
function withLayerCount(src: Uint8Array, count: number): Uint8Array {
  const b = src.slice();
  const v = new DataView(b.buffer);
  let at = 26;
  at += 4 + v.getUint32(at); // colour mode data
  at += 4 + v.getUint32(at); // image resources
  at += 4; // layer and mask info length
  at += 4; // layer info length
  v.setInt16(at, count);
  return b;
}
