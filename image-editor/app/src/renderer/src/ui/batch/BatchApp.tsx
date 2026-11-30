import { useEffect, useMemo, useState } from 'react';
import {
  BatchProgress,
  type BatchAction,
  type BatchItemStatus,
  type BatchPosition,
  type BatchPreset,
  type BatchRef,
} from '@shared/batch';
import { FORMAT_INFO, type ExportFormat } from '@shared/export-options';
import { MODELS, type ModelId } from '@shared/models';
import { segmentRgb } from '../../lib/ai';
import { api, errorMessage, events } from '../../lib/api';
import { megabytes, useModels } from '../useModels';
import { Button } from '../components/Button';

/**
 * The Batch window (FR-BAT-01..03, docs/03 §5.9): 1. inputs (files, folders), 2. an ordered chain of
 * actions, 3. the output folder, name pattern and what to do with existing files; Run shows each file's
 * status and a report, Cancel stops (nothing partial is left). Presets keep the actions and output
 * settings. Files and folders come from main's dialogs; this window only holds their ids.
 */
type Item = BatchRef & { status: BatchItemStatus; output?: string; message?: string };
type Finished = Extract<BatchProgress, { finished: unknown }>['finished'];

const ACTION_LABELS: Record<BatchAction['type'], string> = {
  resize: 'Resize',
  convert: 'Convert Format',
  rotate: 'Rotate',
  flip: 'Flip',
  autoOrient: 'Auto-Orient',
  stripMetadata: 'Strip Metadata',
  watermarkText: 'Text Watermark',
  watermarkImage: 'Image Watermark',
  removeBackground: 'Remove Background',
};

const POSITIONS: BatchPosition[] = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
];
const FORMATS = Object.keys(FORMAT_INFO) as ExportFormat[];
const STATUS_TEXT: Record<BatchItemStatus, string> = {
  queued: 'Waiting',
  running: 'Working…',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
};

function newAction(type: BatchAction['type']): BatchAction {
  switch (type) {
    case 'resize':
      return { type, mode: 'fit', unit: 'px', width: 1200, height: 1200, enlarge: false };
    case 'convert':
      return { type, format: 'jpeg', quality: 85, lossless: false };
    case 'rotate':
      return { type, degrees: 90 };
    case 'flip':
      return { type, axis: 'horizontal' };
    case 'removeBackground':
      return { type, model: 'isnet' };
    case 'watermarkText':
      return { type, text: '© ', size: 0.05, color: [255, 255, 255], opacity: 0.7, position: 'bottom-right' };
    case 'watermarkImage':
      return {
        type,
        image: '',
        scale: 0.2,
        opacity: 0.7,
        position: 'bottom-right',
      } as unknown as BatchAction;
    default:
      return { type } as BatchAction;
  }
}

const field = 'bg-ui-bg border-ui-border rounded border px-1.5 py-0.5';
const num = (v: string, lo: number, hi: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

function ActionCard(props: {
  action: BatchAction;
  index: number;
  count: number;
  watermarks: Map<string, string>;
  onChange: (a: BatchAction) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
  onPickWatermark: () => void;
}) {
  const a = props.action;
  const set = (patch: Partial<BatchAction>) => props.onChange({ ...a, ...patch } as BatchAction);
  const label = ACTION_LABELS[a.type];
  return (
    <li
      aria-label={`${props.index + 1}. ${label}`}
      className="border-ui-border flex flex-col gap-1.5 rounded border p-2"
    >
      <div className="flex items-center gap-2">
        <span className="flex-1 font-semibold">
          {props.index + 1}. {label}
        </span>
        <Button aria-label={`Move ${label} up`} disabled={props.index === 0} onClick={() => props.onMove(-1)}>
          ↑
        </Button>
        <Button
          aria-label={`Move ${label} down`}
          disabled={props.index === props.count - 1}
          onClick={() => props.onMove(1)}
        >
          ↓
        </Button>
        <Button aria-label={`Remove ${label}`} onClick={props.onRemove}>
          ✕
        </Button>
      </div>
      {a.type === 'resize' && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Resize mode"
            value={a.mode}
            className={field}
            onChange={(e) => set({ mode: e.target.value as 'fit' })}
          >
            <option value="fit">Fit within</option>
            <option value="fill">Fill (crop)</option>
            <option value="exact">Exact size</option>
          </select>
          <input
            aria-label="Width"
            type="number"
            min={1}
            value={a.width ?? ''}
            placeholder="auto"
            className={`${field} w-20`}
            onChange={(e) => set({ width: e.target.value === '' ? null : num(e.target.value, 1, 20_000, 1) })}
          />
          ×
          <input
            aria-label="Height"
            type="number"
            min={1}
            value={a.height ?? ''}
            placeholder="auto"
            className={`${field} w-20`}
            onChange={(e) =>
              set({ height: e.target.value === '' ? null : num(e.target.value, 1, 20_000, 1) })
            }
          />
          <select
            aria-label="Unit"
            value={a.unit}
            className={field}
            onChange={(e) => set({ unit: e.target.value as 'px' })}
          >
            <option value="px">px</option>
            <option value="percent">%</option>
          </select>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={a.enlarge} onChange={(e) => set({ enlarge: e.target.checked })} />
            Enlarge smaller images
          </label>
        </div>
      )}
      {a.type === 'convert' && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Format"
            value={a.format}
            className={field}
            onChange={(e) => set({ format: e.target.value as ExportFormat })}
          >
            {FORMATS.map((f) => (
              <option key={f} value={f}>
                {FORMAT_INFO[f].label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1">
            Quality
            <input
              aria-label="Quality"
              type="number"
              min={1}
              max={100}
              value={a.quality}
              className={`${field} w-16`}
              onChange={(e) => set({ quality: num(e.target.value, 1, 100, 85) })}
            />
          </label>
          {a.format === 'webp' && (
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={a.lossless}
                onChange={(e) => set({ lossless: e.target.checked })}
              />
              Lossless
            </label>
          )}
        </div>
      )}
      {a.type === 'rotate' && (
        <select
          aria-label="Angle"
          value={a.degrees}
          className={`${field} w-40`}
          onChange={(e) => set({ degrees: Number(e.target.value) as 90 })}
        >
          <option value={90}>90° clockwise</option>
          <option value={180}>180°</option>
          <option value={270}>90° counter-clockwise</option>
        </select>
      )}
      {a.type === 'flip' && (
        <select
          aria-label="Direction"
          value={a.axis}
          className={`${field} w-40`}
          onChange={(e) => set({ axis: e.target.value as 'horizontal' })}
        >
          <option value="horizontal">Horizontally</option>
          <option value="vertical">Vertically</option>
        </select>
      )}
      {a.type === 'removeBackground' && (
        <label className="flex items-center gap-1">
          Model
          <select
            aria-label="Model"
            className={field}
            value={a.model}
            onChange={(e) => set({ model: e.target.value as ModelId })}
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <span className="text-ui-muted">
            The result keeps transparency (PNG unless converted to WebP or AVIF).
          </span>
        </label>
      )}
      {(a.type === 'watermarkText' || a.type === 'watermarkImage') && (
        <div className="flex flex-wrap items-center gap-2">
          {a.type === 'watermarkText' ? (
            <>
              <input
                aria-label="Watermark text"
                value={a.text}
                maxLength={200}
                className={`${field} w-48`}
                onChange={(e) => set({ text: e.target.value })}
              />
              <label className="flex items-center gap-1">
                Size
                <input
                  aria-label="Text size"
                  type="number"
                  min={1}
                  max={50}
                  value={Math.round(a.size * 100)}
                  className={`${field} w-16`}
                  onChange={(e) => set({ size: num(e.target.value, 1, 50, 5) / 100 })}
                />
                %
              </label>
            </>
          ) : (
            <>
              <Button onClick={props.onPickWatermark}>Choose Image…</Button>
              <span className="text-ui-muted max-w-40 truncate">
                {props.watermarks.get(a.image) ?? 'No image yet'}
              </span>
              <label className="flex items-center gap-1">
                Width
                <input
                  aria-label="Watermark width"
                  type="number"
                  min={1}
                  max={100}
                  value={Math.round(a.scale * 100)}
                  className={`${field} w-16`}
                  onChange={(e) => set({ scale: num(e.target.value, 1, 100, 20) / 100 })}
                />
                %
              </label>
            </>
          )}
          <label className="flex items-center gap-1">
            Opacity
            <input
              aria-label="Watermark opacity"
              type="number"
              min={0}
              max={100}
              value={Math.round(a.opacity * 100)}
              className={`${field} w-16`}
              onChange={(e) => set({ opacity: num(e.target.value, 0, 100, 70) / 100 })}
            />
            %
          </label>
          <select
            aria-label="Position"
            value={a.position}
            className={field}
            onChange={(e) => set({ position: e.target.value as BatchPosition })}
          >
            {POSITIONS.map((p) => (
              <option key={p} value={p}>
                {p.replace('-', ' ')}
              </option>
            ))}
          </select>
        </div>
      )}
    </li>
  );
}

export function BatchApp() {
  const [items, setItems] = useState<Item[]>([]);
  const [recursive, setRecursive] = useState(false);
  const [actions, setActions] = useState<BatchAction[]>([newAction('autoOrient')]);
  const [folder, setFolder] = useState<BatchRef | null>(null);
  const [pattern, setPattern] = useState('{name}');
  const [overwrite, setOverwrite] = useState<'skip' | 'overwrite' | 'rename'>('rename');
  const [concurrency, setConcurrency] = useState(
    Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)),
  );
  const [presets, setPresets] = useState<BatchPreset[]>([]);
  const [watermarks, setWatermarks] = useState(new Map<string, string>());
  const [batchId, setBatchId] = useState<string | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [presetName, setPresetName] = useState('');

  useEffect(() => {
    document.title = 'Batch';
    void api.batch.presets().then(setPresets, () => undefined);
  }, []);

  // Remove Background (FR-BAT-05, ADR-0011): codec-host asks, through main, for this window's AI worker.
  useEffect(
    () =>
      events.onBatchSegment((req) => {
        if (req.batchId !== batchId) return;
        const answer = (mask: Uint8Array | null, message?: string) =>
          void api.batch
            .segmented({ batchId: req.batchId, id: req.id, mask, ...(message ? { message } : {}) })
            .catch(() => undefined);
        const info = MODELS.find((m) => m.id === req.model);
        if (!info || !(req.rgb instanceof Uint8Array) || req.rgb.byteLength !== info.input.size ** 2 * 3)
          return answer(null, 'The background could not be removed.');
        segmentRgb(req.model, req.rgb).then(
          (mask) => answer(mask),
          (err: unknown) => answer(null, errorMessage(err)),
        );
      }),
    [batchId],
  );

  useEffect(
    () =>
      events.onBatchProgress((raw) => {
        const p = BatchProgress.safeParse(raw);
        if (!p.success || p.data.batchId !== batchId) return;
        const e = p.data;
        if ('finished' in e) {
          setFinished(e.finished);
          setBatchId(null);
        } else
          setItems((list) =>
            list.map((it, i) =>
              i === e.index ? { ...it, status: e.status, output: e.output, message: e.message } : it,
            ),
          );
      }),
    [batchId],
  );

  const running = batchId !== null;
  const add = (refs: BatchRef[]) => {
    setFinished(null);
    setItems((list) => [...list, ...refs.map((r) => ({ ...r, status: 'queued' as const }))].slice(0, 10_000));
  };
  const call = async <T,>(f: () => Promise<T>) => {
    setError(null);
    try {
      return await f();
    } catch (err) {
      setError(errorMessage(err));
      return undefined;
    }
  };
  const missingWatermark = actions.some((a) => a.type === 'watermarkImage' && !a.image);
  // Remove Background needs its model on this computer (FR-AI-04): offered for download before the run.
  const models = useModels();
  const missingModels = [
    ...new Set(actions.flatMap((a) => (a.type === 'removeBackground' ? [a.model] : []))),
  ].flatMap((id) => {
    const row = models.rows.find((r) => r.id === id);
    return row && !row.status.installed ? [row] : [];
  });
  const canRun =
    items.length > 0 && folder !== null && !running && !missingWatermark && missingModels.length === 0;

  const runBatch = async () => {
    if (!folder) return;
    setFinished(null);
    setItems((list) =>
      list.map((it) => ({ ...it, status: 'queued', output: undefined, message: undefined })),
    );
    const started = await call(() =>
      api.batch.run({
        inputs: items.map((it) => it.id),
        actions,
        output: { folder: folder.id, pattern, overwrite },
        concurrency,
      }),
    );
    if (started) setBatchId(started.batchId);
  };

  const done = useMemo(
    () => items.filter((it) => !['queued', 'running'].includes(it.status)).length,
    [items],
  );
  const report = () =>
    [
      `Batch report: ${finished?.done ?? 0} done, ${finished?.failed ?? 0} failed, ${finished?.skipped ?? 0} skipped, ${finished?.cancelled ?? 0} cancelled.`,
      ...items.map(
        (it) => `${it.folder}/${it.name}\t${STATUS_TEXT[it.status]}\t${it.output ?? it.message ?? ''}`,
      ),
    ].join('\n');

  const loadPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    setActions(p.actions.filter((a) => a.type !== 'watermarkImage')); // watermark images are chosen again
    setPattern(p.output.pattern);
    setOverwrite(p.output.overwrite);
    setConcurrency(p.concurrency);
  };
  const savePreset = async () => {
    const name = presetName.trim();
    if (!name) return;
    const existing = presets.find((p) => p.name === name);
    const preset: BatchPreset = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      actions: actions.filter((a) => a.type !== 'watermarkImage'),
      output: { pattern, overwrite },
      concurrency,
    };
    await call(() => api.batch.savePreset(preset));
    setPresets(await api.batch.presets());
    setPresetName('');
  };

  return (
    <div className="bg-ui-bg text-ui-text flex h-full flex-col gap-3 overflow-auto p-4 text-sm">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="flex-1 text-base font-semibold">Batch</h1>
        <select
          aria-label="Load preset"
          value=""
          className={field}
          onChange={(e) => loadPreset(e.target.value)}
        >
          <option value="">Load preset…</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          aria-label="Preset name"
          placeholder="Preset name"
          value={presetName}
          className={`${field} w-36`}
          onChange={(e) => setPresetName(e.target.value)}
        />
        <Button disabled={!presetName.trim()} onClick={() => void savePreset()}>
          Save Preset
        </Button>
        {presets.some((p) => p.name === presetName.trim()) && (
          <Button
            onClick={() =>
              void call(async () => {
                await api.batch.removePreset(presets.find((p) => p.name === presetName.trim())!.id);
                setPresets(await api.batch.presets());
                setPresetName('');
              })
            }
          >
            Delete Preset
          </Button>
        )}
      </header>

      <section aria-label="1. Inputs" className="flex flex-col gap-2">
        <h2 className="font-semibold">1. Inputs</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={running}
            onClick={() => void call(() => api.batch.addFiles()).then((r) => r && add(r))}
          >
            Add Images…
          </Button>
          <Button
            disabled={running}
            onClick={() => void call(() => api.batch.addFolder(recursive)).then((r) => r && add(r))}
          >
            Add Folder…
          </Button>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
            Include subfolders
          </label>
          <span className="text-ui-muted flex-1 text-right">
            {items.length} {items.length === 1 ? 'image' : 'images'}
          </span>
          <Button disabled={running || items.length === 0} onClick={() => setItems([])}>
            Clear
          </Button>
        </div>
      </section>

      <section aria-label="2. Actions" className="flex flex-col gap-2">
        <h2 className="font-semibold">2. Actions</h2>
        <ol className="flex flex-col gap-2">
          {actions.map((a, i) => (
            <ActionCard
              key={i}
              action={a}
              index={i}
              count={actions.length}
              watermarks={watermarks}
              onChange={(next) => setActions((l) => l.map((x, k) => (k === i ? next : x)))}
              onMove={(d) =>
                setActions((l) => {
                  const copy = [...l];
                  const [x] = copy.splice(i, 1);
                  copy.splice(i + d, 0, x!);
                  return copy;
                })
              }
              onRemove={() => setActions((l) => l.filter((_, k) => k !== i))}
              onPickWatermark={() =>
                void call(() => api.batch.chooseWatermark()).then((ref) => {
                  if (!ref) return;
                  setWatermarks((m) => new Map(m).set(ref.id, ref.name));
                  setActions((l) =>
                    l.map((x, k) => (k === i ? ({ ...x, image: ref.id } as BatchAction) : x)),
                  );
                })
              }
            />
          ))}
        </ol>
        <select
          aria-label="Add action"
          value=""
          disabled={running || actions.length >= 32}
          className={`${field} w-48`}
          onChange={(e) =>
            e.target.value && setActions((l) => [...l, newAction(e.target.value as BatchAction['type'])])
          }
        >
          <option value="">Add action…</option>
          {(Object.keys(ACTION_LABELS) as BatchAction['type'][]).map((t) => (
            <option key={t} value={t}>
              {ACTION_LABELS[t]}
            </option>
          ))}
        </select>
      </section>

      <section aria-label="3. Output" className="flex flex-col gap-2">
        <h2 className="font-semibold">3. Output</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={running}
            onClick={() => void call(() => api.batch.chooseFolder()).then((r) => r && setFolder(r))}
          >
            Choose Folder…
          </Button>
          <span aria-label="Output folder" className="text-ui-muted">
            {folder ? folder.name : 'No folder chosen'}
          </span>
        </div>
        <label className="flex flex-wrap items-center gap-2">
          File names
          <input
            aria-label="File name pattern"
            value={pattern}
            className={`${field} w-48`}
            onChange={(e) => setPattern(e.target.value.replace(/[\\/]/g, ''))}
          />
          <span className="text-ui-muted text-xs">
            {'{name}'} original name · {'{n}'} number · {'{date}'} today
          </span>
        </label>
        <label className="flex items-center gap-2">
          If a file exists
          <select
            aria-label="If a file exists"
            value={overwrite}
            className={field}
            onChange={(e) => setOverwrite(e.target.value as 'skip')}
          >
            <option value="rename">Keep both (add a number)</option>
            <option value="skip">Skip the image</option>
            <option value="overwrite">Replace it</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          Images at once
          <input
            aria-label="Images at once"
            type="number"
            min={1}
            max={16}
            value={concurrency}
            className={`${field} w-16`}
            onChange={(e) => setConcurrency(num(e.target.value, 1, 16, 2))}
          />
        </label>
      </section>

      <div className="flex items-center gap-2">
        {running ? (
          <Button onClick={() => batchId && void api.batch.cancel(batchId)}>Cancel</Button>
        ) : (
          <Button variant="primary" disabled={!canRun} onClick={() => void runBatch()}>
            Run
          </Button>
        )}
        {(running || finished) && (
          <progress aria-label="Batch progress" value={done} max={items.length} className="flex-1" />
        )}
        {finished && (
          <Button onClick={() => void navigator.clipboard.writeText(report())}>Copy Report</Button>
        )}
      </div>
      {missingModels.map((m) => (
        <p key={m.id} role="status" className="flex items-center gap-2">
          Remove Background needs {m.name} ({megabytes(m.bytes)}, {m.license}), downloaded once and kept on
          this computer.
          {m.status.downloading ? (
            <span className="text-ui-muted">
              Downloading… {Math.round((m.status.downloading.received / m.status.downloading.total) * 100)} %
            </span>
          ) : (
            <Button onClick={() => void models.download(m.id)}>Download</Button>
          )}
        </p>
      ))}
      {(error ?? models.error) && (
        <p role="alert" className="text-danger">
          {error ?? models.error}
        </p>
      )}
      {finished && (
        <p role="status" aria-label="Batch summary">
          {finished.done} done, {finished.failed} failed, {finished.skipped} skipped
          {finished.cancelled ? `, ${finished.cancelled} cancelled` : ''} ({(finished.ms / 1000).toFixed(1)}{' '}
          s).
        </p>
      )}
      <ul aria-label="Images" className="border-ui-border flex flex-col rounded border">
        {items.map((it, i) => (
          <li
            key={`${it.id}-${i}`}
            className="border-ui-border flex items-center gap-2 border-b px-2 py-1 last:border-b-0"
          >
            <span className="min-w-0 flex-1 truncate" title={`${it.folder}/${it.name}`}>
              {it.name}
            </span>
            <span className={it.status === 'failed' ? 'text-danger' : 'text-ui-muted'}>
              {STATUS_TEXT[it.status]}
              {it.output ? ` → ${it.output}` : it.message ? `: ${it.message}` : ''}
            </span>
            {!running && (
              <button
                aria-label={`Remove ${it.name}`}
                className="text-ui-muted"
                onClick={() => setItems((l) => l.filter((_, k) => k !== i))}
              >
                ✕
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
