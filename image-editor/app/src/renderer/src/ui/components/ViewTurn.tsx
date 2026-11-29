import { useSyncExternalStore, type ReactNode } from 'react';
import type { Editor } from '../../engine/editor';

/**
 * Rotate View (FR-NAV-03): the canvas overlays are drawn in the view's upright frame (doc · zoom + pan) and
 * turned here as a whole, about the view's centre, as the compositor turns the pixels. Pointer events pass
 * through to the canvas; an overlay that takes input (the text editor) opts back in.
 */
export function ViewTurn({ editor, children }: { editor: Editor; children: ReactNode }) {
  const { rotation } = useSyncExternalStore(editor.subscribeView, editor.getView);
  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={rotation ? { transform: `rotate(${rotation}rad)`, transformOrigin: '50% 50%' } : undefined}
    >
      {children}
    </div>
  );
}
