import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { BLEND_MODE_LABELS, IMPLEMENTED_BLEND_MODES } from '../../engine/doc/blend';
import type { BlendMode, LayerLocks } from '../../engine/doc/document';
import type { Editor, EditorSnapshot, LayerRow } from '../../engine/editor';
import { ADJUSTMENT_KINDS, ADJUSTMENT_LABELS, type AdjustmentKind } from '../../engine/ops/adjust';
import { Button } from './Button';

const THUMB = 32;

/** Throttled, lazily generated layer or mask thumbnail (FR-LAY-06, FR-LAY-04). */
function Thumbnail({
  editor,
  row,
  kind = 'pixels',
}: {
  editor: Editor;
  row: LayerRow;
  kind?: 'pixels' | 'mask';
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const key = kind === 'mask' ? row.mask?.key : row.contentKey;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const thumb =
        kind === 'mask' ? editor.maskThumbnail(row.id, THUMB) : editor.layerThumbnail(row.id, THUMB);
      const c = canvas.current;
      if (!thumb || !c) return;
      c.width = thumb.width;
      c.height = thumb.height;
      c.getContext('2d')?.putImageData(
        new ImageData(new Uint8ClampedArray(thumb.rgba), thumb.width, thumb.height),
        0,
        0,
      );
    }, 200);
    return () => window.clearTimeout(timer);
  }, [editor, row.id, key, kind]);
  return (
    <span className="border-ui-border flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden border bg-[conic-gradient(#ccc_25%,#fff_0_50%,#ccc_0_75%,#fff_0)] bg-[length:8px_8px]">
      <canvas ref={canvas} className="max-h-full max-w-full" aria-hidden="true" />
    </span>
  );
}

const LOCKS: Array<[keyof LayerLocks, string, string]> = [
  ['transparency', '▦', 'Lock transparent pixels'],
  ['pixels', '✎', 'Lock image pixels'],
  ['position', '✥', 'Lock position'],
  ['all', '🔒', 'Lock all'],
];

type Props = { editor: Editor; snap: EditorSnapshot };

export function LayersPanel({ editor, snap }: Props) {
  const rows = snap.layers;
  const active = rows.find((l) => l.id === snap.activeLayerId) ?? null;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: 'above' | 'below' | 'inside' } | null>(null);
  const dragged = useRef<string | null>(null);
  const percent = (v: number) => Math.round(v * 100);

  const whereFor = (e: DragEvent, row: LayerRow): 'above' | 'below' | 'inside' => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = (e.clientY - box.top) / box.height;
    if (row.type === 'group' && t > 0.3 && t < 0.7) return 'inside';
    return t < 0.5 ? 'above' : 'below';
  };

  const onListKey = (e: KeyboardEvent) => {
    if (renaming) return;
    const i = rows.findIndex((r) => r.id === snap.activeLayerId);
    if (e.key === 'ArrowDown' && rows[i + 1]) editor.setActiveLayer(rows[i + 1]!.id);
    else if (e.key === 'ArrowUp' && rows[i - 1]) editor.setActiveLayer(rows[i - 1]!.id);
    else if (e.key === 'F2' && active) setRenaming(active.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // The dock (PanelDock) provides the section and its "Layers" header.
    <div className="flex h-full min-h-0 flex-col pt-1">
      {active && (
        <div className="flex flex-col gap-1 px-3 pb-2">
          <select
            aria-label="Blend mode"
            className="bg-ui-bg border-ui-border rounded border px-1 py-0.5"
            value={active.type === 'group' && active.passThrough ? 'pass-through' : active.blendMode}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'pass-through') editor.setLayerProps(active.id, { passThrough: true });
              else
                editor.setLayerProps(active.id, {
                  blendMode: v as BlendMode,
                  ...(active.type === 'group' ? { passThrough: false } : {}),
                });
            }}
          >
            {active.type === 'group' && <option value="pass-through">Pass Through</option>}
            {IMPLEMENTED_BLEND_MODES.map((m) => (
              <option key={m} value={m}>
                {BLEND_MODE_LABELS[m]}
              </option>
            ))}
          </select>
          {(['opacity', 'fillOpacity'] as const)
            // Fill is kept (disabled) for groups so the panel never shifts under the pointer.
            .map((k) => (
              <label key={k} className="flex items-center gap-2">
                <span className="text-ui-muted w-12">{k === 'opacity' ? 'Opacity' : 'Fill'}</span>
                <input
                  type="range"
                  aria-label={k === 'opacity' ? 'Layer opacity' : 'Fill opacity'}
                  min={0}
                  max={100}
                  value={percent(active[k])}
                  disabled={k === 'fillOpacity' && active.type === 'group'}
                  title={k === 'fillOpacity' && active.type === 'group' ? 'Groups have no fill' : undefined}
                  onChange={(e) =>
                    editor.setLayerProps(active.id, { [k]: Number(e.target.value) / 100 }, { coalesce: true })
                  }
                  onPointerUp={() => editor.endCoalesce()}
                  onKeyUp={() => editor.endCoalesce()}
                  className="h-6 min-w-0 flex-1"
                />
                <span className="w-9 text-right tabular-nums">{percent(active[k])}%</span>
              </label>
            ))}
          <div className="flex items-center gap-1" role="group" aria-label="Locks">
            <span className="text-ui-muted w-12">Lock</span>
            {LOCKS.map(([key, icon, label]) => (
              <Button
                key={key}
                aria-label={label}
                title={label}
                aria-pressed={active.locks[key]}
                active={active.locks[key]}
                className="h-6 w-6 px-0"
                onClick={() =>
                  editor.setLayerProps(active.id, { locks: { ...active.locks, [key]: !active.locks[key] } })
                }
              >
                {icon}
              </Button>
            ))}
          </div>
        </div>
      )}
      {/* A treegrid (NFR-UX-01, docs/03 §7): rows with their level, selection and expanded state, and one
          cell holding the row's controls (an option cannot contain buttons). */}
      <ul
        role="treegrid"
        aria-label="Layers"
        aria-multiselectable
        tabIndex={0}
        onKeyDown={onListKey}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        {rows.map((row) => {
          // Ctrl/⌘-click and Shift-click select several layers (FR-LAY-08).
          const selected = snap.selectedLayerIds.includes(row.id);
          const marker =
            drop?.id === row.id
              ? drop.where === 'inside'
                ? 'ring-1 ring-brand ring-inset'
                : drop.where === 'above'
                  ? 'shadow-[inset_0_2px_0_var(--color-brand)]'
                  : 'shadow-[inset_0_-2px_0_var(--color-brand)]'
              : '';
          const lockedAny = Object.values(row.locks).some(Boolean);
          return (
            <li
              key={row.id}
              role="row"
              aria-selected={selected}
              aria-level={row.depth + 1}
              aria-expanded={row.type === 'group' ? !row.collapsed : undefined}
              draggable={renaming !== row.id}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey) editor.selectLayer(row.id, 'toggle');
                else if (e.shiftKey) editor.selectLayer(row.id, 'range');
                else editor.setActiveLayer(row.id);
              }}
              onDoubleClick={() => setRenaming(row.id)}
              onDragStart={(e) => {
                dragged.current = row.id;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-imageeditor-layer', row.id);
              }}
              onDragOver={(e) => {
                if (!dragged.current || dragged.current === row.id) return;
                e.preventDefault();
                setDrop({ id: row.id, where: whereFor(e, row) });
              }}
              onDragLeave={() => setDrop((d) => (d?.id === row.id ? null : d))}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation(); // not a file drop on the window
                if (dragged.current) editor.dropLayer(dragged.current, row.id, whereFor(e, row));
                dragged.current = null;
                setDrop(null);
              }}
              onDragEnd={() => {
                dragged.current = null;
                setDrop(null);
              }}
              style={{ paddingLeft: 8 + row.depth * 14 }}
              className={`flex cursor-default items-center py-1 pr-2 ${selected ? 'bg-ui-raised' : 'hover:bg-ui-raised/60'} ${marker}`}
            >
              <div role="gridcell" className="flex min-w-0 flex-1 items-center gap-1.5">
                <button
                  aria-label={`${row.visible ? 'Hide' : 'Show'} ${row.name}`}
                  aria-pressed={row.visible}
                  onClick={(e) => {
                    e.stopPropagation();
                    editor.setLayerVisible(row.id, !row.visible);
                  }}
                  className="h-6 w-6 shrink-0 text-center"
                >
                  {row.visible ? '👁' : '·'}
                </button>
                {row.type === 'group' ? (
                  <button
                    aria-label={`${row.collapsed ? 'Expand' : 'Collapse'} ${row.name}`}
                    aria-expanded={!row.collapsed}
                    onClick={(e) => {
                      e.stopPropagation();
                      editor.toggleCollapsed(row.id);
                    }}
                    className="text-ui-muted h-6 w-6 shrink-0"
                  >
                    {row.collapsed ? '▸' : '▾'}
                  </button>
                ) : (
                  <>
                    {row.clipped && (
                      <span
                        aria-label="clipped to the layer below"
                        title="Clipped to the layer below"
                        className="text-ui-muted -ml-1 shrink-0"
                      >
                        ↳
                      </span>
                    )}
                    {row.type === 'adjustment' && row.adjustment ? (
                      <button
                        aria-label={`${row.name}: ${ADJUSTMENT_LABELS[row.adjustment]} settings`}
                        title={`${ADJUSTMENT_LABELS[row.adjustment]} adjustment: its settings are in the Properties panel`}
                        className="bg-ui-bg border-ui-border flex h-8 w-8 shrink-0 items-center justify-center rounded border text-base"
                        onClick={(e) => {
                          e.stopPropagation();
                          editor.setActiveLayer(row.id);
                        }}
                      >
                        {ADJUSTMENT_ICONS[row.adjustment]}
                      </button>
                    ) : (
                      /* What painting edits: the pixels or the mask (FR-LAY-04). */
                      <button
                        aria-label={
                          row.type === 'text'
                            ? `Edit ${row.name} text`
                            : row.type === 'shape'
                              ? `${row.name} shape`
                              : `Edit ${row.name} pixels`
                        }
                        aria-pressed={
                          row.mask ? row.id === snap.activeLayerId && !snap.editingMask : undefined
                        }
                        title={
                          row.type === 'text'
                            ? 'Text layer: double-click to edit the text'
                            : row.type === 'shape'
                              ? 'Shape layer: change it with the Shape tool’s options'
                              : "Paint on the layer's pixels"
                        }
                        className={`relative shrink-0 rounded ${row.mask && row.id === snap.activeLayerId && !snap.editingMask ? 'ring-brand ring-2' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          editor.setActiveLayer(row.id);
                          editor.editLayerMask(false);
                        }}
                        onDoubleClick={(e) => {
                          if (row.type !== 'text') return;
                          e.stopPropagation();
                          editor.editTextLayer(row.id);
                        }}
                      >
                        <Thumbnail editor={editor} row={row} />
                        {(row.type === 'text' || row.type === 'shape') && (
                          <span
                            aria-hidden
                            className="bg-ui-panel absolute right-0 bottom-0 rounded-tl px-0.5 text-[9px] leading-none font-bold"
                          >
                            {row.type === 'text' ? 'T' : '◆'}
                          </span>
                        )}
                      </button>
                    )}
                    {row.mask && (
                      <>
                        <button
                          aria-label={row.mask.linked ? 'Unlink mask from layer' : 'Link mask to layer'}
                          aria-pressed={row.mask.linked}
                          title={
                            row.mask.linked
                              ? 'The mask moves with the layer. Click to unlink.'
                              : 'Click to link the mask to the layer.'
                          }
                          className="text-ui-muted h-6 w-6 shrink-0 text-[10px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            editor.setActiveLayer(row.id);
                            editor.setLayerMaskLinked(!row.mask!.linked);
                          }}
                        >
                          {row.mask.linked ? '⛓' : '·'}
                        </button>
                        <button
                          aria-label={`Edit ${row.name} mask`}
                          aria-pressed={row.id === snap.activeLayerId && snap.editingMask}
                          title={`Paint on the mask (white shows, black hides). Shift-click to ${row.mask.enabled ? 'disable' : 'enable'} it.`}
                          className={`relative shrink-0 rounded ${row.id === snap.activeLayerId && snap.editingMask ? 'ring-brand ring-2' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            editor.setActiveLayer(row.id);
                            if (e.shiftKey) editor.setLayerMaskEnabled(!row.mask!.enabled);
                            else editor.editLayerMask(true);
                          }}
                        >
                          <Thumbnail editor={editor} row={row} kind="mask" />
                          {!row.mask.enabled && (
                            <span
                              aria-label="mask disabled"
                              className="text-danger absolute inset-0 flex items-center justify-center text-lg font-bold"
                            >
                              ✕
                            </span>
                          )}
                        </button>
                      </>
                    )}
                  </>
                )}
                {renaming === row.id ? (
                  <input
                    aria-label="Layer name"
                    defaultValue={row.name}
                    autoFocus
                    onFocus={(e) => e.target.select()}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') {
                        e.currentTarget.value = row.name;
                        e.currentTarget.blur();
                      }
                    }}
                    onBlur={(e) => {
                      const name = e.target.value.trim();
                      if (name && name !== row.name) editor.setLayerProps(row.id, { name });
                      setRenaming(null);
                    }}
                    className="bg-ui-bg border-ui-border min-w-0 flex-1 rounded border px-1"
                  />
                ) : (
                  <span className={`min-w-0 flex-1 truncate ${row.type === 'group' ? 'font-semibold' : ''}`}>
                    {row.name}
                  </span>
                )}
                {row.styled && (
                  <button
                    aria-label={`Edit ${row.name} layer style`}
                    title="Layer style: click to change it"
                    className="text-ui-muted shrink-0 text-[11px] italic"
                    onClick={(e) => {
                      e.stopPropagation();
                      editor.beginLayerStyle(row.id);
                    }}
                  >
                    fx
                  </button>
                )}
                {lockedAny && (
                  <span aria-label="locked" title="Locked" className="text-ui-muted">
                    🔒
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex justify-end gap-1 px-2 py-1">
        <Button aria-label="New group" title="New group" onClick={() => editor.addGroup()}>
          ▭
        </Button>
        <Button
          aria-label="fx Layer style"
          title="Layer style: drop shadow, outer glow, stroke"
          onClick={() => editor.beginLayerStyle()}
        >
          <span className="italic">fx</span>
        </Button>
        <Button
          aria-label="Add layer mask"
          title={
            snap.selection ? 'Add a layer mask that reveals the selection' : 'Add a layer mask (reveal all)'
          }
          onClick={() => editor.addLayerMask(snap.selection ? 'revealSelection' : 'reveal')}
        >
          ◐
        </Button>
        <AdjustmentMenu
          // Alt-choosing applies the adjustment to the layer itself instead (docs/03 §5.2).
          onPick={(kind, alt) =>
            alt
              ? kind === 'invert'
                ? editor.applyAdjustmentNow({ kind })
                : editor.beginAdjustment(kind)
              : editor.addAdjustmentLayer(kind)
          }
        />
        <Button aria-label="New layer" title="New layer (Ctrl+Shift+N)" onClick={() => editor.addLayer()}>
          ＋
        </Button>
        <Button
          aria-label="Duplicate layer"
          title="Duplicate layer (Ctrl+J)"
          onClick={() => editor.duplicateLayer()}
        >
          ⧉
        </Button>
        <Button
          aria-label="Merge down"
          title={snap.layerOps.mergeDown ?? 'Merge down (Ctrl+E)'}
          disabled={snap.layerOps.mergeDown !== null}
          onClick={() => editor.mergeDown()}
        >
          ⤓
        </Button>
        <Button
          aria-label="Delete layer"
          title="Delete layer"
          onClick={() => editor.deleteLayer()}
          disabled={!snap.layerOps.canDelete}
        >
          🗑
        </Button>
      </div>
    </div>
  );
}

const ADJUSTMENT_ICONS: Record<AdjustmentKind, string> = {
  'brightness-contrast': '☀',
  levels: '▥',
  curves: '∿',
  exposure: '±',
  vibrance: '▽',
  'hue-saturation': '◒',
  'color-balance': '⚖',
  'black-white': '◑',
  'photo-filter': '◍',
  invert: '◩',
  posterize: '▤',
  threshold: '◧',
};

/** The bottom bar's "new adjustment layer" button and its menu (docs/03 §5.1). */
function AdjustmentMenu({ onPick }: { onPick: (kind: AdjustmentKind, alt: boolean) => void }) {
  // Where the menu opens: above the button, right-aligned, in viewport px (it lives in a portal so the
  // panel's scrolling does not clip it).
  const [at, setAt] = useState<{
    right: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  } | null>(null);
  const open = at !== null;
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !document.getElementById('adjustment-menu')?.contains(e.target))
        setAt(null);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [open]);
  return (
    <span>
      <Button
        aria-label="New adjustment layer"
        aria-haspopup="menu"
        aria-expanded={open}
        title="New adjustment layer"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const right = window.innerWidth - r.right;
          const above = r.top - 8;
          const below = window.innerHeight - r.bottom - 8;
          // Opens upward unless there is more room below; scrolls when the window is short.
          setAt(
            open
              ? null
              : above >= below
                ? { right, bottom: window.innerHeight - r.top + 4, maxHeight: above }
                : { right, top: r.bottom + 4, maxHeight: below },
          );
        }}
      >
        ◑
      </Button>
      {at &&
        createPortal(
          <ul
            id="adjustment-menu"
            role="menu"
            aria-label="New adjustment layer"
            style={{ right: at.right, top: at.top, bottom: at.bottom, maxHeight: at.maxHeight }}
            className="bg-ui-panel border-ui-border fixed z-50 min-w-44 overflow-y-auto rounded border py-1 shadow-lg"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setAt(null);
            }}
          >
            {ADJUSTMENT_KINDS.map((kind, i) => (
              <li key={kind} role="none">
                <button
                  role="menuitem"
                  autoFocus={i === 0}
                  className="hover:bg-ui-bg focus:bg-ui-bg flex w-full items-center gap-2 px-3 py-1 text-left outline-none"
                  title="Alt-click to apply it to the layer itself"
                  onClick={(e) => {
                    setAt(null);
                    onPick(kind, e.altKey);
                  }}
                >
                  <span aria-hidden className="w-4 text-center">
                    {ADJUSTMENT_ICONS[kind]}
                  </span>
                  {ADJUSTMENT_LABELS[kind]}
                </button>
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </span>
  );
}
