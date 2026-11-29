import { describe, expect, it } from 'vitest';
import { applyPatch, DEFAULT_SETTINGS, memoryBudgetBytes, Settings } from './settings';

describe('settings schema (docs/05 §3)', () => {
  it('fills every default from an empty or partial file', () => {
    expect(Settings.parse({})).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.general.theme).toBe('dark');
    expect(DEFAULT_SETTINGS.performance.historySteps).toBe(100);
    expect(DEFAULT_SETTINGS.files.autosaveMinutes).toBe(2);
    expect(DEFAULT_SETTINGS.privacy.crashReports).toBe(false); // opt-in (FR-GEN-07)
    expect(DEFAULT_SETTINGS.updates.channel).toBe('latest');
    expect(Settings.parse({ general: { theme: 'light' } }).general.interfaceScale).toBe(1);
  });

  it('a patch changes only the fields it names', () => {
    const custom = applyPatch(DEFAULT_SETTINGS, {
      general: { interfaceScale: 1.25, brushCursor: 'precise' },
    });
    const next = applyPatch(custom, { general: { theme: 'light' } });
    expect(next.general).toMatchObject({ theme: 'light', interfaceScale: 1.25, brushCursor: 'precise' });
    expect(next.performance).toEqual(DEFAULT_SETTINGS.performance);
  });

  it('rejects out-of-range values and unknown sections in patches', () => {
    expect(() => applyPatch(DEFAULT_SETTINGS, { performance: { historySteps: 5 } })).toThrow();
    expect(() => applyPatch(DEFAULT_SETTINGS, { general: { canvasColor: 'red' } })).toThrow();
    expect(() => applyPatch(DEFAULT_SETTINGS, { evil: {} } as never)).toThrow();
    expect(() => applyPatch(DEFAULT_SETTINGS, { updates: { channel: 'nightly' } } as never)).toThrow();
    expect(applyPatch(DEFAULT_SETTINGS, { updates: { channel: 'beta' } }).updates.channel).toBe('beta');
  });

  it('keyboard shortcuts (FR-GEN-03): saved and replaced as a whole, chords checked', () => {
    expect(DEFAULT_SETTINGS.keyboard.shortcuts).toEqual({});
    const next = applyPatch(DEFAULT_SETTINGS, { keyboard: { shortcuts: { 'layer.new': ['Mod+Alt+N'] } } });
    expect(next.keyboard.shortcuts).toEqual({ 'layer.new': ['Mod+Alt+N'] });
    // A patch replaces the map: removing a change brings the default back.
    expect(applyPatch(next, { keyboard: { shortcuts: {} } }).keyboard.shortcuts).toEqual({});
    expect(() =>
      applyPatch(DEFAULT_SETTINGS, { keyboard: { shortcuts: { 'layer.new': ['Ctrl+N'] } } }),
    ).toThrow();
    expect(() =>
      applyPatch(DEFAULT_SETTINGS, { keyboard: { shortcuts: { 'layer.new': ['A', 'B', 'C', 'D', 'E'] } } }),
    ).toThrow();
  });

  it('a saved shortcut this version cannot read is dropped on load, and the other settings stay', () => {
    const s = Settings.parse({
      general: { theme: 'light' },
      keyboard: { shortcuts: { 'layer.new': ['Ctrl+N', 'Mod+K'], 'layer.group': 'Mod+G', 'tool.move': [] } },
    });
    expect(s.general.theme).toBe('light');
    expect(s.keyboard.shortcuts).toEqual({ 'layer.new': ['Mod+K'], 'tool.move': [] });
    expect(Settings.parse({ keyboard: { shortcuts: 'nonsense' } }).keyboard.shortcuts).toEqual({});
  });

  it('keeps fields written by a newer version', () => {
    const s = Settings.parse({ general: { theme: 'light', futureThing: 3 }, futureSection: { a: 1 } });
    expect(s).toMatchObject({ general: { futureThing: 3 }, futureSection: { a: 1 } });
    expect(applyPatch(s, { general: { theme: 'dark' } }).general).toMatchObject({ futureThing: 3 });
  });

  it('memory budget: the setting, or a quarter of RAM within 1–8 GB', () => {
    const GB = 1024 ** 3;
    expect(memoryBudgetBytes(DEFAULT_SETTINGS, 16 * GB)).toBe(4 * GB);
    expect(memoryBudgetBytes(DEFAULT_SETTINGS, 2 * GB)).toBe(GB);
    expect(memoryBudgetBytes(DEFAULT_SETTINGS, 64 * GB)).toBe(8 * GB);
    expect(
      memoryBudgetBytes(applyPatch(DEFAULT_SETTINGS, { performance: { memoryBudgetMB: 1024 } }), 16 * GB),
    ).toBe(GB);
  });
});
