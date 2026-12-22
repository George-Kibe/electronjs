import { useEffect, useMemo, useState } from 'react';
import {
  chordFromEvent,
  conflicts,
  effectiveKeymap,
  formatChord,
  KEYMAP_COMMANDS,
  KEYMAP_GROUPS,
  keymapOverrides,
  RESERVED_CHORDS,
  type Chord,
  type KeymapCommandId,
} from '@shared/keymap';
import { Button } from './Button';

const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent);
const LABELS = new Map(KEYMAP_COMMANDS.map((c) => [c.id, `${c.group} › ${c.label}`]));
const DEFAULTS = new Map(KEYMAP_COMMANDS.map((c) => [c.id, c.keys]));

type Recording = {
  id: KeymapCommandId;
  clash: { chord: Chord; owner: KeymapCommandId } | null;
  note: string;
};

/**
 * Preferences › Keyboard (FR-GEN-03, docs/03 §6): every command and tool with its shortcuts. Add records
 * the next key press; a shortcut another command has is offered to move (Reassign), and the keys that keep
 * their meaning (Enter, Esc, arrows…) are refused. Changes apply at once; only differences from the
 * defaults are saved.
 */
export function KeyboardShortcuts({
  shortcuts,
  onChange,
}: {
  shortcuts: Readonly<Record<string, readonly Chord[]>>;
  onChange: (shortcuts: Record<string, Chord[]>) => void;
}) {
  const keymap = useMemo(() => effectiveKeymap(shortcuts), [shortcuts]);
  const clashes = useMemo(() => conflicts(keymap), [keymap]);
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<Recording | null>(null);

  const save = (next: Map<KeymapCommandId, readonly Chord[]>) => onChange(keymapOverrides(next));
  const assign = (id: KeymapCommandId, chord: Chord, reassign = false) => {
    const next = new Map(keymap);
    // Reassign takes it from every other command that has it (there can be more than one).
    if (reassign)
      for (const [other, keys] of next)
        if (other !== id)
          next.set(
            other,
            keys.filter((k) => k !== chord),
          );
    next.set(id, [...(next.get(id) ?? []).filter((k) => k !== chord), chord]);
    save(next);
    setRecording(null);
  };

  // Recording: the next key press (before the app's shortcuts see it).
  useEffect(() => {
    if (!recording || recording.clash) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)
        return setRecording(null);
      const chord = chordFromEvent(e);
      if (!chord) return; // a modifier on its own: wait for the key
      if (RESERVED_CHORDS.has(chord))
        return setRecording({ ...recording, note: `${formatChord(chord, MAC)} keeps its own meaning.` });
      const owner = [...keymap].find(([other, keys]) => other !== recording.id && keys.includes(chord))?.[0];
      if (owner) return setRecording({ ...recording, clash: { chord, owner }, note: '' });
      assign(recording.id, chord);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const q = query.trim().toLowerCase();
  const shown = KEYMAP_COMMANDS.filter(
    (c) =>
      !q ||
      c.label.toLowerCase().includes(q) ||
      c.group.toLowerCase().includes(q) ||
      (keymap.get(c.id) ?? []).some((k) => formatChord(k, MAC).toLowerCase().includes(q)),
  );
  const changed = Object.keys(keymapOverrides(keymap)).length > 0;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <input
          type="search"
          aria-label="Search shortcuts"
          placeholder="Search commands or keys"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="bg-ui-bg border-ui-border min-w-0 flex-1 rounded border px-1.5 py-1"
        />
        <Button disabled={!changed} onClick={() => save(effectiveKeymap())}>
          Reset All
        </Button>
      </div>
      {recording && (
        <div role="status" className="bg-ui-raised rounded px-2 py-1.5">
          {recording.clash ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {formatChord(recording.clash.chord, MAC)} is used by {LABELS.get(recording.clash.owner)}.
              </span>
              <Button variant="primary" onClick={() => assign(recording.id, recording.clash!.chord, true)}>
                Reassign
              </Button>
              <Button onClick={() => setRecording(null)}>Cancel</Button>
            </div>
          ) : (
            <span>
              Press the new shortcut for {LABELS.get(recording.id)} (Esc cancels).{' '}
              {recording.note && <span className="text-danger">{recording.note}</span>}
            </span>
          )}
        </div>
      )}
      <div className="max-h-80 overflow-y-auto pr-1" role="group" aria-label="Shortcuts">
        {KEYMAP_GROUPS.map((group) => {
          const rows = shown.filter((c) => c.group === group);
          if (rows.length === 0) return null;
          return (
            <section key={group} aria-label={group}>
              <h3 className="text-ui-muted pt-2 pb-1 text-[11px] font-semibold uppercase">{group}</h3>
              <div role="list" aria-label={`${group} shortcuts`}>
                {rows.map((c) => {
                  const keys = keymap.get(c.id) ?? [];
                  const isDefault =
                    keys.length === c.keys.length && keys.every((k, i) => k === DEFAULTS.get(c.id)![i]);
                  return (
                    <div
                      key={c.id}
                      role="listitem"
                      aria-label={c.label}
                      className="hover:bg-ui-raised/50 flex items-center gap-2 rounded px-1 py-0.5"
                    >
                      <span className="min-w-0 flex-1 truncate" title={c.label}>
                        {c.label}
                      </span>
                      {keys.map((k) => (
                        <span
                          key={k}
                          className={`border-ui-border inline-flex items-center gap-1 rounded border px-1 tabular-nums ${clashes.has(k) ? 'border-danger text-danger' : ''}`}
                          title={clashes.has(k) ? 'Also used by another command' : undefined}
                        >
                          <kbd>{formatChord(k, MAC)}</kbd>
                          <button
                            aria-label={`Remove ${formatChord(k, MAC)} from ${c.label}`}
                            className="text-ui-muted hover:text-ui-text"
                            onClick={() =>
                              save(
                                new Map(keymap).set(
                                  c.id,
                                  keys.filter((other) => other !== k),
                                ),
                              )
                            }
                          >
                            ✕
                          </button>
                        </span>
                      ))}
                      <button
                        aria-label={`Add a shortcut to ${c.label}`}
                        className="text-ui-muted hover:text-ui-text inline-flex h-6 min-w-6 items-center justify-center px-1"
                        disabled={keys.length >= 4}
                        onClick={() => setRecording({ id: c.id, clash: null, note: '' })}
                      >
                        +
                      </button>
                      {!isDefault && (
                        <button
                          aria-label={`Reset ${c.label}`}
                          className="text-ui-muted hover:text-ui-text inline-flex h-6 min-w-6 items-center justify-center px-1"
                          onClick={() => save(new Map(keymap).set(c.id, c.keys))}
                        >
                          ↺
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
