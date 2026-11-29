import { useEffect } from 'react';
import { isPaintTool, type Editor } from '../engine/editor';

export type ShortcutActions = {
  open(): void;
  newDocument(): void;
  save(): void;
  saveAs(): void;
  exportAs(): void;
  quickExport(): void;
  preferences(): void;
  toggleUi(): void;
  closeDocument(): void;
  copyMerged(): void;
  imageSize(): void;
  /** Select › Modify › Feather (Shift+F6). */
  feather(): void;
  canvasSize(): void;
};

/**
 * Photoshop-compatible defaults (docs/03 §6). Ignored while typing in form fields.
 */
export function useShortcuts(editor: Editor | null, actions: ShortcutActions): void {
  useEffect(() => {
    if (!editor) return;
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

    const onKeyDown = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const tool = editor.getSnapshot().tool;
      const brush = editor.brushOptions;
      const run = (action: () => void) => {
        action();
        return true;
      };
      const handled = (() => {
        // Ctrl+Alt+Z / Ctrl+Shift+Alt+Z: step backward / forward (docs/03 §6). e.code: Alt changes e.key on macOS.
        if (mod && e.altKey && e.code === 'KeyZ')
          return run(() => (e.shiftKey ? editor.redo() : editor.undo()));
        if (mod && key === 'z') return run(() => (e.shiftKey ? editor.redo() : editor.undo()));
        if (mod && key === 'y') return run(() => editor.redo());
        // e.code for the Alt combinations: on macOS, Alt changes e.key to another character.
        if (mod && e.altKey && e.shiftKey && e.code === 'KeyW') return run(() => actions.exportAs());
        if (mod && e.altKey && e.shiftKey && e.code === 'Quote') return run(() => actions.quickExport());
        // Image Size / Canvas Size: Ctrl+Alt+I / Ctrl+Alt+C (e.code: Alt changes e.key on macOS).
        if (mod && e.altKey && !e.shiftKey && e.code === 'KeyI') return run(() => actions.imageSize());
        if (mod && e.altKey && !e.shiftKey && e.code === 'KeyC') return run(() => actions.canvasSize());
        if (mod && e.key === ',') return run(() => actions.preferences());
        if (mod && !e.shiftKey && key === 'w') return run(() => actions.closeDocument());
        if (e.ctrlKey && e.key === 'Tab') return run(() => editor.cycleDocument(e.shiftKey ? -1 : 1));
        if (mod && e.shiftKey && key === 'c') return run(() => actions.copyMerged());
        if (mod && key === 'o') return run(() => actions.open());
        if (mod && key === 's') return run(() => (e.shiftKey ? actions.saveAs() : actions.save()));
        if (mod && !e.shiftKey && key === 'n') return run(() => actions.newDocument());
        if (mod && e.shiftKey && key === 'n') return run(() => editor.addLayer());
        if (mod && !e.shiftKey && key === 'j') return run(() => editor.duplicateLayer());
        if (mod && !e.shiftKey && !e.altKey && key === 't') return run(() => editor.beginTransform());
        // Ctrl+Alt+G: clipping mask (e.code: Alt changes e.key on macOS). Before Ctrl+G (group).
        if (mod && e.altKey && !e.shiftKey && e.code === 'KeyG') return run(() => editor.toggleClipped());
        if (mod && key === 'g')
          return run(() => (e.shiftKey ? editor.ungroupActiveLayer() : editor.groupActiveLayer()));
        if (mod && key === 'e') return run(() => (e.shiftKey ? editor.mergeVisible() : editor.mergeDown()));
        if (mod && e.code === 'BracketRight') return run(() => editor.nudgeActiveLayer(1));
        if (mod && e.code === 'BracketLeft') return run(() => editor.nudgeActiveLayer(-1));
        // Select menu (FR-SEL-05). In text fields these keys keep their usual meaning (see `typing`).
        if (mod && !e.shiftKey && key === 'a') return run(() => editor.selectAll());
        if (mod && key === 'd') return run(() => (e.shiftKey ? editor.reselect() : editor.deselect()));
        if (mod && e.shiftKey && key === 'i') return run(() => editor.invertSelection());
        // Ctrl+I: invert the mask being painted, else Image › Adjustments › Invert on the layer (FR-ADJ-01).
        if (mod && !e.shiftKey && !e.altKey && key === 'i')
          return run(() =>
            editor.getSnapshot().editingMask
              ? editor.invertLayerMask()
              : editor.applyAdjustmentNow({ kind: 'invert' }),
          );
        // View › Rulers (Ctrl+R), Guides (Ctrl+;), Snap (Ctrl+Shift+;), Lock Guides (Ctrl+Alt+;).
        if (mod && !e.shiftKey && !e.altKey && key === 'r') return run(() => editor.toggleView('rulers'));
        if (mod && !e.shiftKey && !e.altKey && e.code === 'Quote')
          return run(() => editor.toggleView('grid'));
        if (mod && e.code === 'Semicolon')
          return run(() => editor.toggleView(e.altKey ? 'guidesLocked' : e.shiftKey ? 'snap' : 'guides'));
        // Filter › Last Filter (Ctrl+Alt+F); e.code: Alt changes e.key on macOS.
        if (mod && e.altKey && !e.shiftKey && e.code === 'KeyF') return run(() => editor.repeatLastFilter());
        // Edit › Fade… (Shift+Ctrl+F, FR-FLT-02).
        if (mod && e.shiftKey && !e.altKey && e.code === 'KeyF') return run(() => editor.beginFade());
        // Image › Auto Tone / Auto Contrast / Auto Color (FR-ADJ-02); e.code: Alt changes e.key on macOS.
        if (mod && e.shiftKey && !e.altKey && key === 'l') return run(() => void editor.autoAdjust('tone'));
        if (mod && e.shiftKey && e.altKey && e.code === 'KeyL')
          return run(() => void editor.autoAdjust('contrast'));
        if (mod && e.shiftKey && !e.altKey && key === 'b') return run(() => void editor.autoAdjust('color'));
        // Image › Adjustments shortcuts (docs/03 §6): Levels, Curves, Hue/Saturation, Color Balance, B&W.
        if (mod && !e.shiftKey && !e.altKey && key === 'l')
          return run(() => editor.beginAdjustment('levels'));
        if (mod && !e.shiftKey && !e.altKey && key === 'm')
          return run(() => editor.beginAdjustment('curves'));
        if (mod && !e.shiftKey && !e.altKey && key === 'u')
          return run(() => editor.beginAdjustment('hue-saturation'));
        if (mod && !e.shiftKey && !e.altKey && key === 'b')
          return run(() => editor.beginAdjustment('color-balance'));
        if (mod && e.shiftKey && e.altKey && e.code === 'KeyB')
          return run(() => editor.beginAdjustment('black-white'));
        if (mod && key === '0') return run(() => editor.fitToScreen());
        if (mod && key === '1') return run(() => editor.zoomTo(1));
        if (mod && (key === '=' || key === '+')) return run(() => editor.zoomStep(1));
        if (mod && key === '-') return run(() => editor.zoomStep(-1));
        if (mod || e.altKey) return false;
        // Free Transform takes Enter (apply) and Esc (cancel) before any tool (FR-TRF-04).
        if (editor.transforming && e.key === 'Enter') return run(() => void editor.commitTransform());
        if (editor.transforming && e.key === 'Escape') return run(() => editor.cancelTransform());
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
          return run(() => editor.nudge(arrow[0] * step, arrow[1] * step));
        }
        // e.code for brackets: Shift turns them into braces on most layouts.
        if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
          const up = e.code === 'BracketRight';
          if (e.shiftKey) {
            const hardness = Math.round(brush.hardness * 4 + (up ? 1 : -1)) / 4; // 25 % steps
            return run(() => editor.setBrush({ hardness: Math.min(1, Math.max(0, hardness)) }));
          }
          return run(() =>
            editor.setBrush({ size: up ? Math.round(brush.size * 1.2) + 1 : Math.round(brush.size / 1.2) }),
          );
        }
        if (key === ' ') return run(() => editor.setSpaceHeld(true));
        // Only from the canvas or nothing focused: elsewhere Tab must keep moving focus (docs/03 §7).
        if (
          e.key === 'Tab' &&
          !e.shiftKey &&
          (e.target === document.body || e.target instanceof HTMLCanvasElement)
        )
          return run(() => actions.toggleUi());
        if (e.shiftKey && e.key === 'F6') return run(() => actions.feather());
        if (e.shiftKey && key === 'b') return run(() => editor.selectBrushTool(true));
        if (e.shiftKey && key === 'm') return run(() => editor.selectMarqueeTool(true));
        if (e.shiftKey && key === 'l') return run(() => editor.selectLassoTool(true));
        if (e.shiftKey && key === 'g') return run(() => editor.selectFillTool(true));
        if (e.shiftKey && key === 'u') return run(() => editor.cycleShapeKind());
        if (e.shiftKey) return false;
        if (key === 'v') return run(() => editor.setTool('move'));
        if (key === 'm') return run(() => editor.selectMarqueeTool());
        if (key === 'l') return run(() => editor.selectLassoTool());
        if (key === 'w') return run(() => editor.setTool('wand'));
        if (key === 'q') return run(() => editor.toggleQuickMask());
        // A polygonal lasso in progress takes Enter, Esc and Backspace (before Edit › Clear below).
        if (editor.lassoActive && e.key === 'Enter') return run(() => editor.finishLasso());
        if (editor.lassoActive && e.key === 'Escape') return run(() => editor.cancelLasso());
        if (editor.lassoActive && e.key === 'Backspace') return run(() => editor.removeLassoPoint());
        // Edit › Clear: the selected pixels of the active layer.
        if ((e.key === 'Delete' || e.key === 'Backspace') && editor.hasSelection)
          return run(() => editor.clearSelection());
        if (key === 'c') return run(() => editor.setTool('crop'));
        if (tool === 'crop' && e.key === 'Enter') return run(() => editor.commitCrop());
        if (tool === 'crop' && e.key === 'Escape') return run(() => editor.resetCrop());
        if (key === 'b') return run(() => editor.selectBrushTool());
        if (key === 'e') return run(() => editor.setTool('eraser'));
        if (key === 's') return run(() => editor.setTool('clone'));
        if (key === 't') return run(() => editor.setTool('text'));
        if (key === 'u') return run(() => editor.cycleShapeKind());
        if (key === 'g') return run(() => editor.selectFillTool());
        if (key === 'i') return run(() => editor.setTool('eyedropper'));
        if (key === 'h') return run(() => editor.setTool('hand'));
        // Rotate View (FR-NAV-03); Esc with it puts the view upright again.
        if (key === 'r') return run(() => editor.setTool('rotate'));
        if (tool === 'rotate' && e.key === 'Escape') return run(() => editor.resetViewRotation());
        if (key === 'z') return run(() => editor.setTool('zoom'));
        if (key === 'x') return run(() => editor.swapColors());
        if (key === 'd') return run(() => editor.resetColors());
        // 1…9, 0: opacity 10 %…90 %, 100 % for painting tools (docs/03 §6).
        if (/^[0-9]$/.test(key) && (isPaintTool(tool) || tool === 'clone'))
          return run(() => editor.setBrush({ opacity: key === '0' ? 1 : Number(key) / 10 }));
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
  }, [editor, actions]);
}
