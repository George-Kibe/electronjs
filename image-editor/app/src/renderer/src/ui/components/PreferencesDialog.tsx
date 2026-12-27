import { useState, type ReactNode } from 'react';
import { PRODUCT_NAME } from '@shared/constants';
import { memoryBudgetBytes, type Settings, type SettingsPatch } from '@shared/settings';
import { withCurrent } from '../../lib/choices';
import { MAC } from '../../lib/platform';
import { describeUpdate } from '../update-text';
import type { Updates } from '../useUpdates';
import { megabytes, type Models } from '../useModels';
import { Button } from './Button';
import { KeyboardShortcuts } from './KeyboardShortcuts';
import { Modal } from './Modal';

type Props = {
  settings: Settings;
  totalMemoryBytes: number;
  onChange: (patch: SettingsPatch) => void;
  onClose: () => void;
  updates: Updates;
  version: string;
  /** The build has a crash-report address (FR-GEN-07). */
  crashReportsAvailable: boolean;
  models: Models;
};

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[150px_1fr] items-start gap-3 py-1.5">
      <span className="text-ui-muted pt-1">{label}</span>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">{children}</div>
        {hint && <p className="text-ui-muted text-[11px]">{hint}</p>}
      </div>
    </div>
  );
}

const selectClass = 'bg-ui-bg border-ui-border rounded border px-1.5 py-1';
const SECTIONS = ['General', 'Keyboard', 'Performance', 'Files', 'Updates', 'AI models', 'Privacy'] as const;
type Section = (typeof SECTIONS)[number];

/**
 * Preferences (FR-GEN-04, Ctrl+, / ⌘,). Changes apply and save immediately, so there is nothing to confirm;
 * "GPU off" takes effect at the next launch. Settings appear with the features that use them: units with
 * rulers and the scratch-space limit with disk history (M2).
 */
export function PreferencesDialog({
  settings,
  totalMemoryBytes,
  onChange,
  onClose,
  updates,
  version,
  crashReportsAvailable,
  models,
}: Props) {
  const [section, setSection] = useState<Section>('General');
  const { general, performance } = settings;
  const autoBudgetGB =
    memoryBudgetBytes(
      { ...settings, performance: { ...performance, memoryBudgetMB: null } },
      totalMemoryBytes,
    ) /
    1024 ** 3;
  return (
    <Modal
      title="Preferences"
      onCancel={onClose}
      width="w-[600px]"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="flex gap-4">
        <div
          role="tablist"
          aria-orientation="vertical"
          aria-label="Preference sections"
          className="flex w-28 flex-col gap-0.5"
        >
          {SECTIONS.map((s) => (
            <button
              key={s}
              role="tab"
              aria-selected={section === s}
              onClick={() => setSection(s)}
              className={`rounded px-2 py-1 text-left ${section === s ? 'bg-ui-raised' : 'hover:bg-ui-raised/60'}`}
            >
              {s}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={section} className="min-h-64 flex-1">
          {section === 'General' && (
            <>
              <Row label="Theme">
                <select
                  aria-label="Theme"
                  value={general.theme}
                  onChange={(e) =>
                    onChange({ general: { theme: e.target.value as Settings['general']['theme'] } })
                  }
                  className={selectClass}
                >
                  <option value="system">Same as the system</option>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </Row>
              <Row label="Interface scale" hint="On top of your system's display scaling.">
                <select
                  aria-label="Interface scale"
                  value={general.interfaceScale}
                  onChange={(e) => onChange({ general: { interfaceScale: Number(e.target.value) } })}
                  className={selectClass}
                >
                  {[0.9, 1, 1.1, 1.25, 1.5].map((v) => (
                    <option key={v} value={v}>
                      {Math.round(v * 100)} %
                    </option>
                  ))}
                </select>
              </Row>
              <Row
                label="Canvas surround"
                hint="The neutral grey around the image never biases how you judge colour."
              >
                <select
                  aria-label="Canvas surround"
                  value={general.canvasColor ?? 'theme'}
                  onChange={(e) =>
                    onChange({ general: { canvasColor: e.target.value === 'theme' ? null : e.target.value } })
                  }
                  className={selectClass}
                >
                  <option value="theme">Follow the theme</option>
                  <option value="#1e1e1e">Black</option>
                  <option value="#3a3a3a">Dark grey</option>
                  <option value="#808080">Medium grey</option>
                  <option value="#c8c8ca">Light grey</option>
                </select>
              </Row>
              <Row label="Painting cursor">
                <select
                  aria-label="Painting cursor"
                  value={general.brushCursor}
                  onChange={(e) =>
                    onChange({
                      general: { brushCursor: e.target.value as Settings['general']['brushCursor'] },
                    })
                  }
                  className={selectClass}
                >
                  <option value="outline">Brush outline</option>
                  <option value="precise">Precise (crosshair)</option>
                </select>
              </Row>
            </>
          )}
          {section === 'Keyboard' && (
            <KeyboardShortcuts
              shortcuts={settings.keyboard.shortcuts}
              onChange={(shortcuts) => onChange({ keyboard: { shortcuts } })}
            />
          )}
          {section === 'Performance' && (
            <>
              <Row label="History steps" hint="20–1000. Older steps are dropped first; snapshots are kept.">
                <input
                  type="number"
                  aria-label="History steps"
                  min={20}
                  max={1000}
                  defaultValue={performance.historySteps}
                  onBlur={(e) => {
                    const v = Math.round(Number(e.target.value));
                    if (v >= 20 && v <= 1000) onChange({ performance: { historySteps: v } });
                    else e.target.value = String(performance.historySteps);
                  }}
                  className="bg-ui-bg border-ui-border w-24 rounded border px-1.5 py-1"
                />
              </Row>
              <Row
                label="Memory for history"
                hint={`Automatic uses ${autoBudgetGB.toFixed(1)} GB on this computer. History beyond it is kept on disk.`}
              >
                <select
                  aria-label="Memory for history"
                  value={performance.memoryBudgetMB ?? 'auto'}
                  onChange={(e) =>
                    onChange({
                      performance: {
                        memoryBudgetMB: e.target.value === 'auto' ? null : Number(e.target.value),
                      },
                    })
                  }
                  className={selectClass}
                >
                  <option value="auto">Automatic</option>
                  {withCurrent([1024, 2048, 4096, 8192, 16384], performance.memoryBudgetMB).map((mb) => (
                    <option key={mb} value={mb}>
                      {mb / 1024} GB
                    </option>
                  ))}
                </select>
              </Row>
              <Row
                label="History on disk"
                hint="The most each window may use. When it is full, the oldest steps are removed, and a higher limit then helps only documents opened afterwards."
              >
                <select
                  aria-label="History on disk"
                  value={performance.scratchLimitGB}
                  onChange={(e) => onChange({ performance: { scratchLimitGB: Number(e.target.value) } })}
                  className={selectClass}
                >
                  {withCurrent([5, 10, 20, 50, 100], performance.scratchLimitGB).map((gb) => (
                    <option key={gb} value={gb}>
                      {gb} GB
                    </option>
                  ))}
                </select>
              </Row>
              {/* Without it a Mac draws nothing: Chromium has no software WebGL there. */}
              {!MAC && (
                <Row
                  label="Graphics acceleration"
                  hint="Turn off if the canvas looks wrong or the app is unstable. Applies after a restart."
                >
                  <select
                    aria-label="Graphics acceleration"
                    value={performance.gpu}
                    onChange={(e) =>
                      onChange({ performance: { gpu: e.target.value as Settings['performance']['gpu'] } })
                    }
                    className={selectClass}
                  >
                    <option value="auto">On (recommended)</option>
                    <option value="off">Off (software)</option>
                  </select>
                </Row>
              )}
            </>
          )}
          {section === 'Files' && (
            <Row
              label="Recovery snapshots"
              hint="If the app or computer crashes, the Welcome screen offers the last snapshot."
            >
              <select
                aria-label="Recovery snapshots"
                value={settings.files.autosaveMinutes}
                onChange={(e) => onChange({ files: { autosaveMinutes: Number(e.target.value) } })}
                className={selectClass}
              >
                <option value={1}>Every minute</option>
                <option value={2}>Every 2 minutes</option>
                <option value={5}>Every 5 minutes</option>
                <option value={10}>Every 10 minutes</option>
                <option value={0}>Off</option>
              </select>
            </Row>
          )}
          {section === 'Updates' && (
            <>
              <Row
                label="Version"
                hint={describeUpdate(updates.status, PRODUCT_NAME, version).detail ?? undefined}
              >
                <span aria-label="Update status">
                  {describeUpdate(updates.status, PRODUCT_NAME, version).title}
                </span>
              </Row>
              <Row label="">
                <Button
                  onClick={updates.check}
                  disabled={['unavailable', 'checking', 'downloading', 'ready'].includes(
                    updates.status.state,
                  )}
                >
                  Check Now
                </Button>
              </Row>
              <Row
                label="Update channel"
                hint="Beta gets new features first and may be less stable. Leaving beta keeps your version until the next stable release passes it."
              >
                <select
                  aria-label="Update channel"
                  value={settings.updates.channel}
                  onChange={(e) =>
                    onChange({ updates: { channel: e.target.value as Settings['updates']['channel'] } })
                  }
                  className={selectClass}
                >
                  <option value="latest">Stable</option>
                  <option value="beta">Beta</option>
                </select>
              </Row>
            </>
          )}
          {section === 'AI models' && (
            <>
              <p className="text-ui-muted pb-2 text-[11px]">
                Remove Background and Select Subject run on this computer; no image ever leaves it. Each model
                is downloaded once, when you choose, and checked before use.
              </p>
              {models.rows.map((m) => {
                const d = m.status.downloading;
                return (
                  <Row
                    key={m.id}
                    label={m.name}
                    hint={`${m.description} ${m.license} license. From ${m.source}`}
                  >
                    {d ? (
                      <>
                        <progress
                          aria-label={`Downloading ${m.name}`}
                          value={d.received}
                          max={d.total}
                          className="w-32"
                        />
                        <span className="tabular-nums">{Math.floor((d.received / d.total) * 100)} %</span>
                        <Button onClick={() => models.cancel(m.id)}>Cancel</Button>
                      </>
                    ) : m.status.installed ? (
                      <>
                        <span>Installed ({megabytes(m.bytes)})</span>
                        <Button onClick={() => models.remove(m.id)} aria-label={`Remove ${m.name}`}>
                          Remove
                        </Button>
                      </>
                    ) : (
                      <Button onClick={() => void models.download(m.id)} aria-label={`Download ${m.name}`}>
                        Download ({megabytes(m.bytes)})
                      </Button>
                    )}
                  </Row>
                );
              })}
              {models.error && (
                <p role="alert" className="text-danger pt-2">
                  {models.error}
                </p>
              )}
            </>
          )}
          {section === 'Privacy' && (
            <>
              <Row
                label="Crash reports"
                hint={
                  crashReportsAvailable
                    ? 'Off unless you turn it on. A report holds the error message and where in the code it happened (with file paths and names removed), the app version and your operating system. It never holds images, file names or anything from your documents.'
                    : 'This build has no crash-report address, so nothing is ever sent.'
                }
              >
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={crashReportsAvailable && settings.privacy.crashReports}
                    disabled={!crashReportsAvailable}
                    onChange={(e) => onChange({ privacy: { crashReports: e.target.checked } })}
                  />
                  Send crash reports
                </label>
              </Row>
              <Row
                label="Usage data"
                hint="The only network use is the update check, AI models you choose to download and, if you turn them on, crash reports."
              >
                <span>None. {PRODUCT_NAME} collects no usage statistics.</span>
              </Row>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
