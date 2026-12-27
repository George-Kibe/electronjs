import type { SavedGradient } from '@shared/settings';
import type { GradientStop } from '../engine/ops/gradient';
import { hexToRgb, rgbToHex } from '../lib/color';

/** A gradient of the user's own, as the Gradient tool paints it (FR-PNT-04). Its stops are in order. */
export type NamedGradient = { name: string; stops: GradientStop[] };

export const byPosition = (a: { at: number }, b: { at: number }): number => a.at - b.at;

export function fromSaved(g: SavedGradient): NamedGradient {
  const stops = g.stops.map(({ at, color, alpha }) => ({ at, color: hexToRgb(color)!, alpha }));
  return { name: g.name, stops: stops.sort(byPosition) };
}

export function toSaved(g: NamedGradient): SavedGradient {
  return {
    name: g.name,
    stops: g.stops.map(({ at, color, alpha }) => ({ at, color: rgbToHex(color), alpha })),
  };
}
