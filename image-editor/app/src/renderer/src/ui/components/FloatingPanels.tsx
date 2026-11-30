import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { PanelId } from '@shared/settings';
import {
  clampFloat,
  dockedOf,
  dockPanel,
  floatingOf,
  PANEL_TITLES,
  panelsOf,
  setFloat,
  toggleOpen,
  type FloatRect,
  type Workspace,
} from '../workspace';

type Props = {
  workspace: Workspace;
  onChange: (ws: Workspace) => void;
  panels: Record<PanelId, { content: ReactNode; actions?: ReactNode }>;
};

/**
 * Floating panels (M4 slice 4b, docs/03 §3): palettes over the window, out of the dock. Drag the header to
 * move one (Alt+arrows on its title, Shift for 50 px); drag the corner to resize it (arrows on the corner).
 * ⇥ docks it again, and so does dropping its header on the dock. Kept inside the window when it shrinks.
 * The layer covers the area below the options bar and lets the pointer through except on the palettes.
 */
export function FloatingPanels({ workspace, onChange, panels }: Props) {
  const layer = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  // The palette used last is on top (view state only).
  const [front, setFront] = useState<PanelId[]>([]);
  const floating = floatingOf(workspace);

  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setArea({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const raise = (id: PanelId) => setFront((f) => [...f.filter((x) => x !== id), id]);

  /**
   * Pointer drag: `onMove(dx, dy)` from the press once the pointer has moved 3 px (a click on the title
   * still collapses the panel); `onEnd` gets where the pointer was let go.
   */
  const moved = useRef(false);
  const drag = (
    e: React.PointerEvent,
    onMove: (dx: number, dy: number) => void,
    onEnd?: (x: number, y: number) => void,
  ) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    moved.current = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      if (!moved.current && Math.hypot(dx, dy) < 3) return;
      moved.current = true;
      onMove(dx, dy);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved.current) onEnd?.(ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** Dropped on the dock: back in it, before the docked panel under the pointer. */
  const dropOnDock = (ws: Workspace, id: PanelId, x: number, y: number): Workspace | null => {
    const dock = document.querySelector<HTMLElement>('aside[aria-label="Panels"]');
    const box = dock?.getBoundingClientRect();
    if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    const sections = [...dock!.querySelectorAll<HTMLElement>(':scope > section')];
    const before = sections.findIndex((s) => {
      const r = s.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    const docked = dockedOf(ws);
    const target = before >= 0 ? docked[before] : undefined;
    return dockPanel(ws, id, target ? panelsOf(ws).findIndex((p) => p.id === target.id) : undefined);
  };

  const nudge = (e: KeyboardEvent, apply: (dx: number, dy: number) => FloatRect) => {
    const step = e.shiftKey ? 50 : 10;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[
      e.key
    ];
    if (!d) return false;
    e.preventDefault();
    e.stopPropagation();
    return apply(d[0]!, d[1]!);
  };

  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {area.width > 0 &&
        floating.map((p) => {
          const saved = p.float!;
          const rect = clampFloat(saved, area.width, area.height);
          const title = PANEL_TITLES[p.id];
          const z = 1 + front.indexOf(p.id);
          return (
            <section
              key={p.id}
              role="region"
              aria-label={`${title} panel`}
              className="bg-ui-panel border-ui-border pointer-events-auto absolute flex flex-col rounded border shadow-lg"
              style={{
                left: rect.x,
                top: rect.y,
                width: rect.width,
                height: p.open ? rect.height : undefined,
                zIndex: z,
              }}
              onPointerDownCapture={() => raise(p.id)}
              // The click that ends a drag of the header does not also collapse the panel.
              onClickCapture={(e) => {
                if (!moved.current) return;
                moved.current = false;
                e.stopPropagation();
              }}
            >
              <div
                className="border-ui-border flex cursor-move items-center border-b pr-1 select-none"
                onPointerDown={(e) => {
                  if ((e.target as HTMLElement).closest('button:not([data-move])')) return;
                  const start = rect;
                  drag(
                    e,
                    (dx, dy) =>
                      onChange(setFloat(workspace, p.id, { ...start, x: start.x + dx, y: start.y + dy })),
                    (x, y) => {
                      const docked = dropOnDock(workspace, p.id, x, y);
                      if (docked) onChange(docked);
                    },
                  );
                }}
              >
                <button
                  data-move
                  aria-expanded={p.open}
                  title={`${p.open ? 'Collapse' : 'Expand'} ${title} (Alt+arrows move it)`}
                  onClick={() => onChange(toggleOpen(workspace, p.id))}
                  onKeyDown={(e) => {
                    if (!e.altKey) return;
                    const next = nudge(e, (dx, dy) => ({ ...rect, x: rect.x + dx, y: rect.y + dy }));
                    if (next) onChange(setFloat(workspace, p.id, next));
                  }}
                  className="flex flex-1 items-center gap-1 px-3 py-1.5 text-left text-[11px] font-semibold tracking-wide uppercase"
                >
                  <span aria-hidden className="text-ui-muted w-3">
                    {p.open ? '▾' : '▸'}
                  </span>
                  {title}
                </button>
                {p.open && panels[p.id].actions}
                <button
                  aria-label={`Dock ${title}`}
                  title="Back into the dock (or drop the header on it)"
                  className="text-ui-muted hover:text-ui-text inline-flex h-6 min-w-6 items-center justify-center px-1"
                  onClick={() => onChange(dockPanel(workspace, p.id))}
                >
                  ⇥
                </button>
              </div>
              {p.open && <div className="min-h-0 flex-1 overflow-auto">{panels[p.id].content}</div>}
              {p.open && (
                <button
                  type="button"
                  aria-label={`Resize ${title} panel`}
                  aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
                  title="Drag to resize (arrow keys too)"
                  className="group absolute right-0 bottom-0 flex h-6 w-6 cursor-nwse-resize items-end justify-end"
                  onPointerDown={(e) => {
                    const start = rect;
                    drag(e, (dx, dy) =>
                      onChange(
                        setFloat(workspace, p.id, {
                          ...start,
                          width: start.width + dx,
                          height: start.height + dy,
                        }),
                      ),
                    );
                  }}
                  onKeyDown={(e) => {
                    const next = nudge(e, (dx, dy) => ({
                      ...rect,
                      width: rect.width + dx,
                      height: rect.height + dy,
                    }));
                    if (next) onChange(setFloat(workspace, p.id, next));
                  }}
                >
                  <span aria-hidden className="group-hover:bg-brand/50 h-3 w-3" />
                </button>
              )}
            </section>
          );
        })}
    </div>
  );
}
