import { useState } from 'react';
import type { ModifyOp } from '../../engine/ops/modify';
import type { RGB } from '../../engine/doc/sample';
import { rgbToHex } from '../../lib/color';
import { Field, FormDialog } from './ImageDialogs';

export type ModifyKind = ModifyOp['kind'];

const MODIFY: Record<ModifyKind, { title: string; label: string; initial: number; max: number }> = {
  feather: { title: 'Feather Selection', label: 'Feather radius', initial: 5, max: 1000 },
  expand: { title: 'Expand Selection', label: 'Expand by', initial: 5, max: 500 },
  contract: { title: 'Contract Selection', label: 'Contract by', initial: 5, max: 500 },
  border: { title: 'Border Selection', label: 'Width', initial: 10, max: 200 },
  smooth: { title: 'Smooth Selection', label: 'Sample radius', initial: 2, max: 100 },
};

/** Select › Modify › … (FR-SEL-05): one amount in pixels. */
export function ModifyDialog(props: {
  kind: ModifyKind;
  onApply: (op: ModifyOp) => void;
  onCancel: () => void;
}) {
  const m = MODIFY[props.kind];
  const [value, setValue] = useState(m.initial);
  const valid = Number.isFinite(value) && value > 0 && value <= m.max;
  const op = (): ModifyOp => {
    switch (props.kind) {
      case 'feather':
        return { kind: 'feather', radius: value };
      case 'expand':
        return { kind: 'expand', by: value };
      case 'contract':
        return { kind: 'contract', by: value };
      case 'border':
        return { kind: 'border', width: value };
      default:
        return { kind: 'smooth', radius: value };
    }
  };
  return (
    <FormDialog title={m.title} valid={valid} onApply={() => props.onApply(op())} onCancel={props.onCancel}>
      <Field
        label={m.label}
        value={value}
        unit="px"
        min={props.kind === 'feather' ? 0.1 : 1}
        max={m.max}
        step={props.kind === 'feather' ? 0.1 : 1}
        onChange={setValue}
      />
    </FormDialog>
  );
}

/** Select › Color Range (FR-SEL-05, basic): pixels close to the foreground colour. */
export function ColorRangeDialog(props: {
  color: RGB;
  onApply: (fuzziness: number, sampleAll: boolean) => void;
  onCancel: () => void;
}) {
  const [fuzziness, setFuzziness] = useState(40);
  const [sampleAll, setSampleAll] = useState(true);
  return (
    <FormDialog
      title="Color Range"
      valid={fuzziness >= 0 && fuzziness <= 200}
      onApply={() => props.onApply(fuzziness, sampleAll)}
      onCancel={props.onCancel}
    >
      <p className="flex items-center gap-2">
        <span
          aria-hidden
          className="border-ui-border inline-block h-4 w-4 rounded border"
          style={{ background: rgbToHex(props.color) }}
        />
        Selects colours close to the foreground colour ({rgbToHex(props.color)}).
      </p>
      <Field label="Fuzziness" value={fuzziness} unit="" min={0} max={200} step={1} onChange={setFuzziness} />
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={sampleAll} onChange={(e) => setSampleAll(e.target.checked)} />
        Sample all layers
      </label>
    </FormDialog>
  );
}

/** Select › Save Selection… (FR-SEL-07): the selection is kept in the document under a name. */
export function SaveSelectionDialog(props: {
  defaultName: string;
  onApply: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(props.defaultName);
  return (
    <FormDialog
      title="Save Selection"
      valid={name.trim().length > 0 && name.length <= 255}
      onApply={() => props.onApply(name.trim())}
      onCancel={props.onCancel}
    >
      <label className="flex items-center gap-2">
        <span className="text-ui-muted w-20 shrink-0">Name</span>
        <input
          aria-label="Name"
          value={name}
          autoFocus
          maxLength={255}
          onChange={(e) => setName(e.target.value)}
          className="bg-ui-bg border-ui-border min-w-0 flex-1 rounded border px-1.5 py-1"
        />
      </label>
    </FormDialog>
  );
}

const LOAD_OPS = [
  ['replace', 'New selection'],
  ['add', 'Add to selection'],
  ['subtract', 'Subtract from selection'],
  ['intersect', 'Intersect with selection'],
] as const;
export type LoadOp = (typeof LOAD_OPS)[number][0];

/**
 * Select › Load Selection… (FR-SEL-07): a saved selection as the selection, or combined with it; Invert
 * loads what it leaves out. Delete removes the saved selection from the document.
 */
export function LoadSelectionDialog(props: {
  channels: Array<{ id: string; name: string }>;
  hasSelection: boolean;
  onApply: (id: string, op: LoadOp, invert: boolean) => void;
  onDelete: (id: string) => void;
  onCancel: () => void;
}) {
  const [id, setId] = useState(props.channels.at(-1)?.id ?? '');
  const [op, setOp] = useState<LoadOp>('replace');
  const [invert, setInvert] = useState(false);
  const chosen = props.channels.find((c) => c.id === id) ?? props.channels.at(-1);
  return (
    <FormDialog
      title="Load Selection"
      valid={Boolean(chosen)}
      onApply={() => chosen && props.onApply(chosen.id, props.hasSelection ? op : 'replace', invert)}
      onCancel={props.onCancel}
    >
      <label className="flex items-center gap-2">
        <span className="text-ui-muted w-20 shrink-0">Channel</span>
        <select
          aria-label="Channel"
          value={chosen?.id ?? ''}
          onChange={(e) => setId(e.target.value)}
          className="bg-ui-bg border-ui-border min-w-0 flex-1 rounded border px-1 py-0.5"
        >
          {props.channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="text-ui-muted hover:text-ui-text inline-flex h-6 min-w-6 items-center justify-center px-1"
          aria-label={`Delete ${chosen?.name ?? 'channel'}`}
          title="Delete this saved selection"
          disabled={!chosen}
          onClick={() => chosen && props.onDelete(chosen.id)}
        >
          🗑
        </button>
      </label>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} />
        Invert
      </label>
      <fieldset className="flex flex-col gap-1" disabled={!props.hasSelection}>
        <legend className="text-ui-muted pb-1">Operation</legend>
        {LOAD_OPS.map(([value, label]) => (
          <label key={value} className="flex min-h-6 items-center gap-1.5">
            <input
              type="radio"
              name="load-op"
              checked={(props.hasSelection ? op : 'replace') === value}
              onChange={() => setOp(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
    </FormDialog>
  );
}
