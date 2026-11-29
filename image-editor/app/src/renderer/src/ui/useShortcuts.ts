import { useEffect, useMemo } from 'react';
import {
  chordFromEvent,
  chordIndex,
  effectiveKeymap,
  type Chord,
  type KeymapCommandId,
  type ToolCommandId,
} from '@shared/keymap';
import type { MenuCommandId } from '@shared/menu';
import { isPaintTool, type Editor } from '../engine/editor';

export type ShortcutOptions = {
  /** Runs a menu command as the menu does (App's route table). */
  run(id: MenuCommandId): void;
  /** Tab: hide or show the panels. */
  toggleUi(): void;
  /** The user's changes to the keymap (settings `keyboard.shortcuts`). */
  shortcuts: Readonly<Record<string, readonly Chord[]>>;
};

/**
 * The keyboard (FR-GEN-03, docs/03 §6). Keys go, in order, to what is in progress (Free Transform, a
 * polygonal lasso, the crop box, Rotate View take Enter and Esc), then to the keymap (shared/keymap.ts:
 * the defaults with the user's changes), then to the keys that keep their meaning (arrows, [ ], 0–9,
 * Space, Tab, Ctrl+Tab). Ignored while typing in form fields.
 */
export function useShortcuts(editor: Editor | null, options: ShortcutOptions): void {
  const { run: runMenu, toggleUi, shortcuts } = options;
  const index = useMemo(() => chordIndex(effectiveKeymap(shortcuts)), [shortcuts]);
  useEffect(() => {
    if (!editor) return;
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

    const tools: Record<ToolCommandId, () => void> = {
      'tool.move': () => editor.setTool('move'),
      'tool.marquee': () => editor.selectMarqueeTool(),
      'tool.lasso': () => editor.selectLassoTool(),
      'tool.wand': () => editor.setTool('wand'),
      'tool.crop': () => editor.setTool('crop'),
      'tool.brush': () => editor.selectBrushTool(),
      'tool.clone': () => editor.setTool('clone'),
      'tool.text': () => editor.setTool('text'),
      'tool.shape': () => editor.cycleShapeKind(),
      'tool.eraser': () => editor.setTool('eraser'),
      'tool.fill': () => editor.selectFillTool(),
      'tool.eyedropper': () => editor.setTool('eyedropper'),
      'tool.hand': () => editor.setTool('hand'),
      'tool.rotate': () => editor.setTool('rotate'),
      'tool.zoom': () => editor.setTool('zoom'),
      'tool.quickMask': () => editor.toggleQuickMask(),
      'color.swap': () => editor.swapColors(),
      'color.reset': () => editor.resetColors(),
    };
    // Shift with a tool's shortcut switches within its group (docs/03 §4).
    const cycles: Partial<Record<ToolCommandId, () => void>> = {
      'tool.marquee': () => editor.selectMarqueeTool(true),
      'tool.lasso': () => editor.selectLassoTool(true),
      'tool.brush': () => editor.selectBrushTool(true),
      'tool.fill': () => editor.selectFillTool(true),
      'tool.shape': () => editor.cycleShapeKind(),
    };
    // Where a key does more than the menu item: it follows what is being edited.
    const byKey: Partial<Record<KeymapCommandId, () => boolean>> = {
      // Ctrl+I inverts the mask being painted, else the layer (FR-ADJ-01).
      'image.adjust.invert': () => {
        if (editor.getSnapshot().editingMask) editor.invertLayerMask();
        else editor.applyAdjustmentNow({ kind: 'invert' });
        return true;
      },
      // Ctrl+Alt+G makes the clipping mask, and releases it again (FR-LAY-05).
      'layer.clip': () => (editor.toggleClipped(), true),
      // Delete and Backspace clear the selected pixels only when there is a selection.
      'edit.clear': () => editor.hasSelection && (editor.clearSelection(), true),
    };
    const dispatch = (id: KeymapCommandId): boolean => {
      const special = byKey[id];
      if (special) return special();
      if (id in tools) tools[id as ToolCommandId]();
      else runMenu(id as MenuCommandId);
      return true;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const plain = !mod && !e.altKey && !e.shiftKey;
      const tool = editor.getSnapshot().tool;
      const brush = editor.brushOptions;
      const act = (action: () => void) => {
        action();
        return true;
      };
      const handled = (() => {
        // 1. What is in progress takes Enter, Esc (and Backspace for a polygonal lasso).
        if (plain) {
          if (editor.transforming && e.key === 'Enter') return act(() => void editor.commitTransform());
          if (editor.transforming && e.key === 'Escape') return act(() => editor.cancelTransform());
          if (editor.lassoActive && e.key === 'Enter') return act(() => editor.finishLasso());
          if (editor.lassoActive && e.key === 'Escape') return act(() => editor.cancelLasso());
          if (editor.lassoActive && e.key === 'Backspace') return act(() => editor.removeLassoPoint());
          if (tool === 'crop' && e.key === 'Enter') return act(() => editor.commitCrop());
          if (tool === 'crop' && e.key === 'Escape') return act(() => editor.resetCrop());
          if (tool === 'rotate' && e.key === 'Escape') return act(() => editor.resetViewRotation());
        }
        // 2. The keymap.
        const chord = chordFromEvent(e);
        const id = chord ? index.get(chord) : undefined;
        if (id && dispatch(id)) return true;
        // Shift with a tool's shortcut (whatever its other modifiers) switches within the tool's group.
        if (chord?.includes('Shift+')) {
          const base = index.get(chord.replace('Shift+', ''));
          const cycle = base && cycles[base as ToolCommandId];
          if (cycle) return act(cycle);
        }
        // 3. Keys that keep their meaning.
        if (e.ctrlKey && e.key === 'Tab') return act(() => editor.cycleDocument(e.shiftKey ? -1 : 1));
        if (mod || e.altKey) return false;
        // Move tool: arrows nudge the layer, Shift = 10 px (FR-TRF-07); with Free Transform open, its box.
        const arrows: Record<string, [number, number]> = {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1],
        };
        const arrow = arrows[e.key];
        if (arrow && (tool === 'move' || editor.transforming)) {
          const step = e.shiftKey ? 10 : 1;
          return act(() => editor.nudge(arrow[0] * step, arrow[1] * step));
        }
        // e.code for brackets: Shift turns them into braces on most layouts.
        if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
          const up = e.code === 'BracketRight';
          if (e.shiftKey) {
            const hardness = Math.round(brush.hardness * 4 + (up ? 1 : -1)) / 4; // 25 % steps
            return act(() => editor.setBrush({ hardness: Math.min(1, Math.max(0, hardness)) }));
          }
          return act(() =>
            editor.setBrush({ size: up ? Math.round(brush.size * 1.2) + 1 : Math.round(brush.size / 1.2) }),
          );
        }
        if (e.key === ' ') return act(() => editor.setSpaceHeld(true));
        // Only from the canvas or nothing focused: elsewhere Tab must keep moving focus (docs/03 §7).
        if (
          e.key === 'Tab' &&
          !e.shiftKey &&
          (e.target === document.body || e.target instanceof HTMLCanvasElement)
        )
          return act(toggleUi);
        // 1…9, 0: opacity 10 %…90 %, 100 % for painting tools (docs/03 §6).
        if (!e.shiftKey && /^[0-9]$/.test(e.key) && (isPaintTool(tool) || tool === 'clone'))
          return act(() => editor.setBrush({ opacity: e.key === '0' ? 1 : Number(e.key) / 10 }));
        return false;
      })();
      if (handled) e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') editor.setSpaceHeld(false);
    };
    // Alt / Ctrl switch tools temporarily; the editor shows that in the cursor (docs/03 §4).
    const onModifiers = (e: KeyboardEvent) =>
      editor.setModifiers({ alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });
    const onBlur = () => {
      editor.setModifiers({ alt: false, ctrl: false });
      editor.setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('keydown', onModifiers, true);
    window.addEventListener('keyup', onModifiers, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('keydown', onModifiers, true);
      window.removeEventListener('keyup', onModifiers, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [editor, index, runMenu, toggleUi]);
}
