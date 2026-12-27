import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { MAX_GRADIENT_STOPS } from '@shared/settings';
import { sampleStops, stopAt, type GradientStop } from '../../engine/ops/gradient';
import { hexToRgb, rgbToHex } from '../../lib/color';
import { byPosition, type NamedGradient } from '../gradients';
import { Button } from './Button';
import { Modal } from './Modal';

type Stop = GradientStop & { id: number };

type Props = {
  /** The gradient in use, to start from. */
  initial: NamedGradient;
  onSave: (gradient: NamedGradient) => void;
  /** Deletes the saved gradient the editor started from (null: it is not a saved one). */
  onDelete: (() => void) | null;
  onCancel: () => void;
};

const percent = (v: number) => Math.round(v * 100);
/** Whole percents, within the gradient. */
const toUnit = (v: number) => Math.min(100, Math.max(0, Math.round(v * 100))) / 100;
const PREVIEW_WIDTH = 512;

/** The gradient as it is painted: drawn with the painting code's own colours, not with CSS. */
function Preview({ stops }: { stops: readonly GradientStop[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const row = new ImageData(PREVIEW_WIDTH, 1);
    const c = new Float32Array(4);
    for (let x = 0; x < PREVIEW_WIDTH; x++) {
      sampleStops(stops, x / (PREVIEW_WIDTH - 1), c);
      for (let i = 0; i < 4; i++) row.data[x * 4 + i] = c[i]! * 255;
    }
    canvas.current!.getContext('2d')!.putImageData(row, 0, 0);
  }, [stops]);
  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label="Gradient preview"
      width={PREVIEW_WIDTH}
      height={1}
      className="block h-10 w-full rounded bg-[conic-gradient(#ccc_25%,#fff_0_50%,#ccc_0_75%,#fff_0)] bg-[length:12px_12px]"
    />
  );
}

/**
 * Gradient editor (FR-PNT-04): the colours of the gradient in use as stops on a bar. Saving keeps them under a name
 * and paints with them. A click on the bar adds a stop; stops move with the pointer or the arrow keys.
 */
export function GradientDialog({ initial, onSave, onDelete, onCancel }: Props) {
  const [stops, setStops] = useState<Stop[]>(() => initial.stops.map((s, id) => ({ ...s, id })));
  const [selected, setSelected] = useState(0);
  const [name, setName] = useState(initial.name);
  const formId = useId();
  const bar = useRef<HTMLDivElement>(null);
  const handles = useRef(new Map<number, HTMLElement>());

  const inOrder = [...stops].sort(byPosition);
  const index = Math.max(
    0,
    inOrder.findIndex((s) => s.id === selected),
  );
  const current = inOrder[index]!;

  const change = (id: number, patch: Partial<GradientStop>) =>
    setStops((all) => all.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const add = (at: number) => {
    if (stops.length >= MAX_GRADIENT_STOPS) return;
    const id = Math.max(...stops.map((s) => s.id)) + 1;
    setStops([...stops, { ...stopAt(inOrder, at), id }]);
    setSelected(id);
  };
  /** Beside the selected stop, half way to the next one. */
  const addNext = () => {
    const other = inOrder[index + 1] ?? inOrder[index - 1]!;
    add(toUnit((current.at + other.at) / 2));
  };
  const remove = (id: number) => {
    if (stops.length <= 2) return;
    const i = inOrder.findIndex((s) => s.id === id);
    const next = inOrder[i + 1] ?? inOrder[i - 1]!;
    // The keyboard goes on with the neighbour; from the button it stays on the button.
    if (document.activeElement === handles.current.get(id)) handles.current.get(next.id)?.focus();
    setSelected(next.id);
    setStops(stops.filter((s) => s.id !== id));
  };
  const positionOf = (e: PointerEvent) => {
    const box = bar.current!.getBoundingClientRect();
    return toUnit((e.clientX - box.left) / box.width);
  };
  const onStopKey = (e: KeyboardEvent, s: Stop) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const to = {
      ArrowLeft: s.at - step,
      ArrowDown: s.at - step,
      ArrowRight: s.at + step,
      ArrowUp: s.at + step,
      Home: 0,
      End: 1,
    }[e.key];
    if (to !== undefined) change(s.id, { at: toUnit(to) });
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(s.id);
    else return;
    e.preventDefault();
  };

  const field = 'bg-ui-bg border-ui-border rounded border px-1.5 py-1';
  return (
    <Modal
      title="Edit Gradient"
      width="w-[600px]"
      onCancel={onCancel}
      footer={
        <>
          {onDelete && (
            <Button className="mr-auto" onClick={onDelete}>
              Delete Gradient
            </Button>
          )}
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" disabled={!name.trim()}>
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const saved = inOrder.map(({ at, color, alpha }) => ({ at, color, alpha }));
          if (name.trim()) onSave({ name: name.trim(), stops: saved });
        }}
      >
        <div className="px-3">
          <Preview stops={inOrder} />
          <div
            ref={bar}
            title="Click to add a colour"
            className="relative mt-1 h-7 cursor-copy"
            onPointerDown={(e) => e.target === e.currentTarget && e.button === 0 && add(positionOf(e))}
          >
            {inOrder.map((s, i) => (
              <div
                key={s.id}
                ref={(el) => {
                  if (el) handles.current.set(s.id, el);
                  else handles.current.delete(s.id);
                }}
                role="slider"
                tabIndex={0}
                aria-label={`Colour stop ${i + 1}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent(s.at)}
                aria-valuetext={`${percent(s.at)} %, ${rgbToHex(s.color)}, opacity ${percent(s.alpha)} %`}
                title="Drag, or use the arrow keys. Delete removes it."
                onFocus={() => setSelected(s.id)}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setSelected(s.id);
                }}
                onPointerMove={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) change(s.id, { at: positionOf(e) });
                }}
                onKeyDown={(e) => onStopKey(e, s)}
                style={{ left: `${s.at * 100}%`, background: rgbToHex(s.color) }}
                className={`absolute top-0.5 size-6 -translate-x-1/2 cursor-ew-resize touch-none rounded border-2 ${
                  s.id === current.id ? 'border-brand ring-ui-text z-10 ring-1' : 'border-ui-muted'
                }`}
              />
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5">
            <span className="text-ui-muted">Colour</span>
            <input
              type="color"
              aria-label="Stop colour"
              value={rgbToHex(current.color).toLowerCase()}
              onChange={(e) => change(current.id, { color: hexToRgb(e.target.value)! })}
            />
          </label>
          {(['at', 'alpha'] as const).map((key) => (
            <label key={key} className="flex items-center gap-1.5">
              <span className="text-ui-muted">{key === 'at' ? 'Position' : 'Opacity'}</span>
              <input
                type="number"
                aria-label={key === 'at' ? 'Stop position' : 'Stop opacity'}
                min={0}
                max={100}
                value={percent(current[key])}
                onChange={(e) => change(current.id, { [key]: toUnit(Number(e.target.value) / 100) })}
                className={`${field} w-16 tabular-nums`}
              />
              <span className="text-ui-muted">%</span>
            </label>
          ))}
          <Button onClick={addNext} disabled={stops.length >= MAX_GRADIENT_STOPS} className="bg-ui-raised">
            Add Stop
          </Button>
          <Button onClick={() => remove(current.id)} disabled={stops.length <= 2} className="bg-ui-raised">
            Remove Stop
          </Button>
        </div>
        <label className="flex items-center gap-2">
          <span className="text-ui-muted">Name</span>
          <input
            type="text"
            aria-label="Gradient name"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="A name, to save it"
            className={`${field} flex-1`}
          />
        </label>
      </form>
    </Modal>
  );
}
