import { describe, expect, it } from 'vitest';
import {
  ChordSchema,
  chordFromEvent,
  chordIndex,
  conflicts,
  effectiveKeymap,
  formatChord,
  KEYMAP_COMMANDS,
  keymapOverrides,
  RESERVED_CHORDS,
  toAccelerator,
  TOOL_COMMANDS,
} from './keymap';
import { MENU_COMMANDS } from './menu';

const key = (
  k: string,
  code: string,
  mods: Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift', boolean>> = {},
) =>
  chordFromEvent({
    key: k,
    code,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
  });

describe('the keymap (FR-GEN-03)', () => {
  it('covers every menu command and tool once, with valid, unreserved and unique defaults', () => {
    const ids = KEYMAP_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set([...MENU_COMMANDS, ...TOOL_COMMANDS]));
    for (const c of KEYMAP_COMMANDS)
      for (const k of c.keys) {
        expect(ChordSchema.safeParse(k).success, `${c.id} ${k}`).toBe(true);
        expect(RESERVED_CHORDS.has(k), `${c.id} ${k}`).toBe(false);
      }
    expect([...conflicts(effectiveKeymap())]).toEqual([]);
  });

  it('keeps the Photoshop defaults (docs/03 §6)', () => {
    const map = effectiveKeymap();
    expect(map.get('layer.new')).toEqual(['Mod+Shift+N']);
    expect(map.get('edit.undo')).toEqual(['Mod+Z', 'Mod+Alt+Z']);
    expect(map.get('edit.redo')).toEqual(['Mod+Shift+Z', 'Mod+Y', 'Mod+Alt+Shift+Z']);
    expect(map.get('file.quickExport')).toEqual(["Mod+Alt+Shift+'"]);
    expect(map.get('tool.brush')).toEqual(['B']);
    expect(map.get('edit.clear')).toEqual(['Delete', 'Backspace']);
  });

  it('reads key presses: letters by the layout, digits and punctuation by the key, Alt on macOS by the key', () => {
    expect(key('z', 'KeyW', { ctrl: true })).toBe('Mod+Z'); // AZERTY: Ctrl+Z is where W is on QWERTY
    expect(key('Ω', 'KeyZ', { meta: true, alt: true })).toBe('Mod+Alt+Z'); // macOS: ⌥ changes e.key
    expect(key('N', 'KeyN', { ctrl: true, shift: true })).toBe('Mod+Shift+N');
    expect(key('!', 'Digit1', { shift: true })).toBe('Shift+1');
    expect(key('+', 'Equal', { ctrl: true, shift: true })).toBe('Mod+Shift+=');
    expect(key('+', 'NumpadAdd', { ctrl: true })).toBe('Mod+=');
    expect(key('F6', 'F6', { shift: true })).toBe('Shift+F6');
    expect(key(';', 'Semicolon', { ctrl: true, alt: true })).toBe('Mod+Alt+;');
    expect(key('Delete', 'Delete')).toBe('Delete');
    expect(key('Shift', 'ShiftLeft', { shift: true })).toBeNull();
    expect(key('Control', 'ControlLeft', { ctrl: true })).toBeNull();
  });

  it('applies the user changes: a new shortcut, none, reserved and unknown ones ignored', () => {
    const map = effectiveKeymap({
      'layer.new': ['Mod+Alt+N'],
      'layer.duplicate': [],
      'layer.group': ['Enter', 'Mod+Alt+G9', 'Mod+K'],
      'no.such': ['Mod+P'],
    });
    expect(map.get('layer.new')).toEqual(['Mod+Alt+N']);
    expect(map.get('layer.duplicate')).toEqual([]);
    expect(map.get('layer.group')).toEqual(['Mod+K']);
    const index = chordIndex(map);
    expect(index.get('Mod+Alt+N')).toBe('layer.new');
    expect(index.has('Mod+Shift+N')).toBe(false);
    expect(index.has('Mod+J')).toBe(false);
    expect(keymapOverrides(map)).toEqual({
      'layer.new': ['Mod+Alt+N'],
      'layer.duplicate': [],
      'layer.group': ['Mod+K'],
    });
    expect(keymapOverrides(effectiveKeymap())).toEqual({});
  });

  it('finds conflicts: the same shortcut on two commands (the first in menu order runs)', () => {
    const map = effectiveKeymap({ 'layer.new': ['Mod+J'] });
    expect(conflicts(map).get('Mod+J')).toEqual(['layer.new', 'layer.duplicate']);
    expect(chordIndex(map).get('Mod+J')).toBe('layer.new');
  });

  it('shows chords as the platform writes them, and as Electron accelerators', () => {
    expect(formatChord('Mod+Shift+N', false)).toBe('Ctrl+Shift+N');
    expect(formatChord('Mod+Alt+Shift+N', true)).toBe('⌥⇧⌘N');
    expect(formatChord('Delete', false)).toBe('Del');
    expect(formatChord('Shift+F6', true)).toBe('⇧F6');
    expect(toAccelerator('Mod+Alt+;')).toBe('CmdOrCtrl+Alt+;');
    expect(toAccelerator('Shift+F6')).toBe('Shift+F6');
  });
});
