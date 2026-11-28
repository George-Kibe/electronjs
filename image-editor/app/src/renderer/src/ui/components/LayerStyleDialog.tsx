import { useId, useState } from 'react';
import { BLEND_MODE_LABELS, IMPLEMENTED_BLEND_MODES } from '../../engine/doc/blend';
import type { BlendMode, LayerStyles } from '../../engine/doc/document';
import type { EditorSnapshot } from '../../engine/editor';
import { DEFAULT_EFFECTS, EFFECT_LABELS } from '../../engine/ops/effects';
import { Button } from './Button';
import { ColorPickerDialog } from './ColorPickerDialog';
import { Modal } from './Modal';
import { Check, Slider } from './PropertiesPanel';

type RGB = [number, number, number];
type EffectKey = keyof Required<LayerStyles>;
const EFFECTS: EffectKey[] = ['dropShadow', 'outerGlow', 'stroke'];

/**
 * Layer › Layer Style… (FR-LAY-07): drop shadow, outer glow and stroke, each switched on and set here. The
 * canvas shows every change at once; OK keeps them as one undo step, Cancel puts the layer back.
 */
export function LayerStyleDialog(props: {
  styling: NonNullable<EditorSnapshot['styling']>;
  recent: RGB[];
  onAddSwatch?: (c: RGB) => void;
  onChange: (styles: LayerStyles) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const styles = props.styling.styles;
  const [picking, setPicking] = useState<EffectKey | null>(null);
  /** The effect's settings with `patch` (a switched-off effect keeps its settings, as in Photoshop). */
  const set = <K extends EffectKey>(key: K, patch: Partial<Required<LayerStyles>[K]>) =>
    props.onChange({ ...styles, [key]: { ...DEFAULT_EFFECTS[key], ...styles[key], ...patch } });
  const pct = (v: number) => Math.round(v * 100);
  return (
    <Modal
      title={`Layer Style — ${props.styling.layerName}`}
      onCancel={props.onCancel}
      backdrop="clear"
      align="end"
      width="w-[360px]"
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
        aria-label="Layer style settings"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          props.onApply();
        }}
      >
        {EFFECTS.map((key) => {
          const e = styles[key];
          const on = Boolean(e?.enabled);
          const v = { ...DEFAULT_EFFECTS[key], ...e };
          return (
            <fieldset key={key} aria-label={EFFECT_LABELS[key]} className="flex flex-col gap-1.5">
              <legend className="font-semibold">
                <Check
                  label={EFFECT_LABELS[key]}
                  checked={on}
                  onChange={(enabled) => set(key, { enabled })}
                />
              </legend>
              {on && (
                <>
                  <div className="flex items-center gap-2">
                    <span className="text-ui-muted w-20 shrink-0">Colour</span>
                    <button
                      type="button"
                      aria-label={`${EFFECT_LABELS[key]} colour`}
                      title="Choose the colour"
                      className="border-ui-border h-5 w-10 rounded border"
                      style={{ background: `rgb(${v.color.join(', ')})` }}
                      onClick={() => setPicking(key)}
                    />
                    <label className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="text-ui-muted">Mode</span>
                      <select
                        aria-label="Blend mode"
                        value={v.blendMode}
                        onChange={(ev) => set(key, { blendMode: ev.target.value as BlendMode })}
                        className="bg-ui-bg border-ui-border min-w-0 flex-1 rounded border px-1 py-0.5"
                      >
                        {IMPLEMENTED_BLEND_MODES.map((m) => (
                          <option key={m} value={m}>
                            {BLEND_MODE_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <Slider
                    label="Opacity"
                    value={pct(v.opacity)}
                    min={0}
                    max={100}
                    unit="%"
                    onChange={(o) => set(key, { opacity: o / 100 })}
                  />
                  {key === 'dropShadow' && (
                    <>
                      <Slider
                        label="Angle"
                        value={styles.dropShadow?.angle ?? DEFAULT_EFFECTS.dropShadow.angle}
                        min={-180}
                        max={180}
                        unit="°"
                        onChange={(angle) => set('dropShadow', { angle })}
                      />
                      <Slider
                        label="Distance"
                        value={styles.dropShadow?.distance ?? DEFAULT_EFFECTS.dropShadow.distance}
                        min={0}
                        max={1000}
                        unit="px"
                        onChange={(distance) => set('dropShadow', { distance })}
                      />
                    </>
                  )}
                  {(key === 'dropShadow' || key === 'outerGlow') && (
                    <>
                      <Slider
                        label="Spread"
                        value={pct(styles[key]?.spread ?? 0)}
                        min={0}
                        max={100}
                        unit="%"
                        onChange={(s) => set(key, { spread: s / 100 })}
                      />
                      <Slider
                        label="Size"
                        value={styles[key]?.size ?? DEFAULT_EFFECTS[key].size}
                        min={0}
                        max={250}
                        unit="px"
                        onChange={(size) => set(key, { size })}
                      />
                    </>
                  )}
                  {key === 'stroke' && (
                    <>
                      <Slider
                        label="Size"
                        value={styles.stroke?.size ?? DEFAULT_EFFECTS.stroke.size}
                        min={1}
                        max={250}
                        unit="px"
                        onChange={(size) => set('stroke', { size })}
                      />
                      <label className="flex items-center gap-2">
                        <span className="text-ui-muted w-20 shrink-0">Position</span>
                        <select
                          aria-label="Position"
                          value={styles.stroke?.position ?? 'outside'}
                          onChange={(ev) =>
                            set('stroke', { position: ev.target.value as 'outside' | 'inside' | 'center' })
                          }
                          className="bg-ui-bg border-ui-border rounded border px-1 py-0.5"
                        >
                          <option value="outside">Outside</option>
                          <option value="inside">Inside</option>
                          <option value="center">Center</option>
                        </select>
                      </label>
                    </>
                  )}
                </>
              )}
            </fieldset>
          );
        })}
      </form>
      {picking && (
        <ColorPickerDialog
          title={`${EFFECT_LABELS[picking]} colour`}
          initial={{ ...DEFAULT_EFFECTS[picking], ...styles[picking] }.color}
          recent={props.recent}
          onAddSwatch={props.onAddSwatch}
          onCancel={() => setPicking(null)}
          onOk={(c) => {
            set(picking, { color: [c[0], c[1], c[2]] });
            setPicking(null);
          }}
        />
      )}
    </Modal>
  );
}
