import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/settings';
import {
  applyPreset,
  clampFloat,
  dockedOf,
  dockPanel,
  floatingOf,
  floatPanel,
  movePanel,
  panelsOf,
  resizePanel,
  setFloat,
  setWidth,
  toggleOpen,
  toggleVisible,
} from './workspace';

const ws = DEFAULT_SETTINGS.workspace;
const ids = (w: typeof ws) => panelsOf(w).map((p) => p.id);

describe('workspace (FR-GEN-01)', () => {
  it('starts with the Essentials preset', () => {
    expect(ws.preset).toBe('essentials');
    expect(ids(ws)).toEqual(['layers', 'properties', 'swatches', 'history', 'histogram', 'navigator']);
    expect(panelsOf(ws).find((p) => p.id === 'histogram')!.visible).toBe(false); // in Window › Histogram
  });

  it('collapses, hides and reorders panels, which makes the layout custom', () => {
    let w = toggleOpen(ws, 'swatches');
    expect(w.preset).toBe('custom');
    expect(panelsOf(w).find((p) => p.id === 'swatches')!.open).toBe(false);
    w = toggleVisible(w, 'history');
    expect(panelsOf(w).find((p) => p.id === 'history')!.visible).toBe(false);
    w = toggleVisible(w, 'swatches'); // hiding…
    w = toggleVisible(w, 'swatches'); // …and showing again expands it
    expect(panelsOf(w).find((p) => p.id === 'swatches')).toMatchObject({ visible: true, open: true });
    w = movePanel(w, 'history', 0);
    expect(ids(w)).toEqual(['history', 'layers', 'properties', 'swatches', 'histogram', 'navigator']);
    w = movePanel(w, 'history', 99);
    expect(ids(w)).toEqual(['layers', 'properties', 'swatches', 'histogram', 'navigator', 'history']);
  });

  it('resizing moves height between neighbours and respects a minimum', () => {
    const w = resizePanel(ws, 'layers', 100, 600);
    const [layers, properties] = panelsOf(w);
    expect(layers!.size).toBeGreaterThan(2);
    expect(layers!.size + properties!.size).toBeCloseTo(3.2);
    const squeezed = panelsOf(resizePanel(ws, 'layers', 10_000, 600));
    expect(squeezed[1]!.size * (600 / 4.8)).toBeGreaterThanOrEqual(59.9);
    expect(resizePanel(ws, 'history', 50, 600)).toBe(ws); // no open panel below
  });

  it('presets and reset replace the layout; damaged layouts are repaired', () => {
    const w = applyPreset(toggleOpen(ws, 'layers'), 'photography');
    expect(w.preset).toBe('photography');
    expect(ids(w)).toEqual(['navigator', 'histogram', 'layers', 'properties', 'history', 'swatches']);
    expect(panelsOf(applyPreset(w, 'essentials'))).toEqual(panelsOf(ws));
    const broken = { ...ws, panels: [{ id: 'history' as const, visible: true, open: true, size: 1 }] };
    expect(ids(broken)).toEqual(['history', 'layers', 'properties', 'swatches', 'histogram', 'navigator']);
    expect(setWidth(ws, 999).width).toBe(480);
  });
});

describe('floating panels (M4 slice 4b)', () => {
  it('floats a panel out of the dock and docks it again, where it was dropped', () => {
    const floated = floatPanel(ws, 'history', { x: 100.4, y: 40, width: 100, height: 300 });
    expect(floated.preset).toBe('custom');
    expect(dockedOf(floated).map((p) => p.id)).toEqual(['layers', 'properties', 'swatches']);
    expect(floatingOf(floated).map((p) => [p.id, p.float])).toEqual([
      ['history', { x: 100, y: 40, width: 160, height: 300 }], // at least 160 px wide
    ]);
    // Moving and resizing only applies to a floating panel.
    const moved = setFloat(floated, 'history', { x: 300, y: 80, width: 260, height: 50 });
    expect(floatingOf(moved)[0]!.float).toEqual({ x: 300, y: 80, width: 260, height: 80 });
    expect(setFloat(moved, 'layers', { x: 0, y: 0, width: 200, height: 200 })).toBe(moved);
    expect(dockedOf(dockPanel(moved, 'history')).map((p) => p.id)).toEqual([
      'layers',
      'properties',
      'swatches',
      'history',
    ]);
    expect(dockedOf(dockPanel(moved, 'history', 0))[0]!.id).toBe('history');
    // A preset puts everything back in the dock.
    expect(floatingOf(applyPreset(moved, 'essentials'))).toEqual([]);
  });

  it('a floating panel takes no room in the dock, and a hidden one is not shown', () => {
    const floated = floatPanel(ws, 'properties', { x: 0, y: 0, width: 240, height: 200 });
    // Resizing Layers moves height to Swatches (Properties floats in between).
    const resized = resizePanel(floated, 'layers', 40, 400);
    const size = (id: string) => panelsOf(resized).find((p) => p.id === id)!.size;
    expect(size('properties')).toBe(1.2);
    expect(size('layers') + size('swatches')).toBeCloseTo(2.6);
    expect(floatingOf(toggleVisible(floated, 'properties'))).toEqual([]);
  });

  it('keeps a palette reachable in a smaller window', () => {
    expect(clampFloat({ x: 900, y: 700, width: 300, height: 400 }, 800, 600)).toEqual({
      x: 500,
      y: 200,
      width: 300,
      height: 400,
    });
    expect(clampFloat({ x: -50, y: -10, width: 1000, height: 900 }, 800, 600)).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });
  });
});
