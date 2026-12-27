import { describe, expect, it } from 'vitest';
import { applyPatch, DEFAULT_SETTINGS } from '@shared/settings';
import { fromSaved, toSaved, type NamedGradient } from './gradients';

describe('saved gradients (FR-PNT-04)', () => {
  const sunset: NamedGradient = {
    name: 'Sunset',
    stops: [
      { at: 0, color: [255, 94, 0], alpha: 1 },
      { at: 0.4, color: [120, 0, 90], alpha: 0.75 },
      { at: 1, color: [0, 0, 32], alpha: 0 },
    ],
  };

  it('come back from the settings as they were saved', () => {
    const settings = applyPatch(DEFAULT_SETTINGS, { tools: { gradients: [toSaved(sunset)] } });
    expect(settings.tools.gradients.map(fromSaved)).toEqual([sunset]);
  });

  it('are put in order: the painting code needs that, a settings file may differ', () => {
    const saved = toSaved(sunset);
    expect(fromSaved({ ...saved, stops: [...saved.stops].reverse() })).toEqual(sunset);
  });

  it.each([
    ['one stop', { name: 'x', stops: [{ at: 0, color: '#000000', alpha: 1 }] }],
    ['no name', { ...toSaved(sunset), name: '' }],
    [
      'a position outside the gradient',
      { name: 'x', stops: toSaved(sunset).stops.map((s) => ({ ...s, at: 2 })) },
    ],
    [
      'a colour that is not one',
      { name: 'x', stops: toSaved(sunset).stops.map((s) => ({ ...s, color: 'red' })) },
    ],
  ])('are refused with %s', (_, gradient) => {
    expect(() => applyPatch(DEFAULT_SETTINGS, { tools: { gradients: [gradient] } })).toThrow();
  });
});
