import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError } from '@shared/ipc-errors';
import { MODELS, ModelStatus, type ModelId, type ModelInfo } from '@shared/models';
import { api, errorMessage, events } from '../lib/api';

export type ModelRow = ModelInfo & { status: ModelStatus };

/**
 * The AI models on this machine (FR-AI-04): status from main, downloads with progress and cancel, removal.
 * A download the user cancels is not an error.
 */
export function useModels() {
  const [statuses, setStatuses] = useState<Map<ModelId, ModelStatus>>(new Map());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.models.status().then(
      (list) => setStatuses(new Map(list.map((s) => [s.id, s]))),
      () => undefined,
    );
    return events.onModelStatus((s) => {
      const parsed = ModelStatus.safeParse(s);
      if (parsed.success) setStatuses((m) => new Map(m).set(parsed.data.id, parsed.data));
    });
  }, []);

  const download = useCallback(async (id: ModelId): Promise<boolean> => {
    setError(null);
    const total = MODELS.find((m) => m.id === id)!.bytes;
    // Shown at once; main's progress events follow.
    setStatuses((m) => new Map(m).set(id, { id, installed: false, downloading: { received: 0, total } }));
    try {
      await api.models.download(id);
      return true;
    } catch (err) {
      if (!(err instanceof ApiError && err.error.code === 'CANCELLED')) setError(errorMessage(err));
      return false;
    }
  }, []);

  const cancel = useCallback((id: ModelId) => void api.models.cancel(id).catch(() => undefined), []);
  const remove = useCallback(
    (id: ModelId) => void api.models.remove(id).catch((err: unknown) => setError(errorMessage(err))),
    [],
  );

  const rows: ModelRow[] = useMemo(
    () =>
      MODELS.map((m) => ({
        ...m,
        status: statuses.get(m.id) ?? { id: m.id, installed: false, downloading: null },
      })),
    [statuses],
  );
  return { rows, error, download, cancel, remove, dismissError: () => setError(null) };
}

export type Models = ReturnType<typeof useModels>;

/** "115 MB", "4.6 MB". */
export const megabytes = (bytes: number) =>
  `${(bytes / 1e6).toLocaleString(undefined, { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;
