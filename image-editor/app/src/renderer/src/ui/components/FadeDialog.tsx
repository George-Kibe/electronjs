import { useId } from 'react';
import { BLEND_MODE_LABELS, IMPLEMENTED_BLEND_MODES } from '../../engine/doc/blend';
import type { BlendMode } from '../../engine/doc/document';
import type { EditorSnapshot } from '../../engine/editor';
import { Button } from './Button';
import { Modal } from './Modal';
import { Slider } from './PropertiesPanel';

/**
 * Edit › Fade (FR-FLT-02, Shift+Ctrl+F): the last filter or adjustment blended back over the pixels before
 * it, by opacity and blend mode. The canvas shows it as it changes; OK makes it one more step.
 */
export function FadeDialog(props: {
  fading: NonNullable<EditorSnapshot['fading']>;
  onChange: (opacity: number, mode: BlendMode) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const { label, opacity, mode } = props.fading;
  return (
    <Modal
      title={`Fade ${label}`}
      onCancel={props.onCancel}
      backdrop="clear"
      align="end"
      width="w-[340px]"
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={props.onCancel}>Cancel</Button>
          <Button type="submit" form={id} variant="primary">
            OK
          </Button>
        </>
      }
    >
      <form
        id={id}
        aria-label="Fade settings"
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          props.onApply();
        }}
      >
        <Slider
          label="Opacity"
          value={Math.round(opacity * 100)}
          min={0}
          max={100}
          unit="%"
          onChange={(v) => props.onChange(v / 100, mode)}
        />
        <label className="flex items-center gap-2">
          <span className="text-ui-muted w-20 shrink-0">Mode</span>
          <select
            aria-label="Mode"
            value={mode}
            onChange={(e) => props.onChange(opacity, e.target.value as BlendMode)}
            className="bg-ui-bg border-ui-border min-w-0 flex-1 rounded border px-1 py-0.5"
          >
            {IMPLEMENTED_BLEND_MODES.map((m) => (
              <option key={m} value={m}>
                {BLEND_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
      </form>
    </Modal>
  );
}
