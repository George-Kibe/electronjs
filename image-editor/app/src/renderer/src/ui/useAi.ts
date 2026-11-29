import { useCallback, useState } from 'react';
import type { ModelId } from '@shared/models';
import type { Editor } from '../engine/editor';
import type { Models } from './useModels';

export type AiAction = 'removeBackground' | 'selectSubject';

export const AI_ACTION_LABELS: Record<AiAction, string> = {
  removeBackground: 'Remove Background',
  selectSubject: 'Select Subject',
};

/**
 * Layer › Remove Background and Select › Subject (FR-AI-01/02): the best installed model (IS-Net, else
 * U²-Net small; both run on WebGPU or WebAssembly). With none installed, a prompt offers the downloads
 * (size first, FR-AI-04), then runs the action.
 */
export function useAi(editor: Editor | null, models: Models) {
  const [prompt, setPrompt] = useState<AiAction | null>(null);

  const run = useCallback(
    (action: AiAction, model: ModelId) =>
      action === 'removeBackground' ? editor?.removeBackground(model) : editor?.selectSubject(model),
    [editor],
  );

  const start = useCallback(
    async (action: AiAction) => {
      if (!editor?.getSnapshot().doc) return;
      const installed = (id: ModelId) => models.rows.find((m) => m.id === id)?.status.installed;
      // The better model when both are installed.
      const model: ModelId | null = installed('isnet') ? 'isnet' : installed('u2netp') ? 'u2netp' : null;
      if (model) await run(action, model);
      else setPrompt(action);
    },
    [editor, models.rows, run],
  );

  /** From the prompt: download `model`, then run the action it was opened for. */
  const downloadAndRun = useCallback(
    async (model: ModelId) => {
      const action = prompt;
      if (!action) return;
      if (await models.download(model)) {
        setPrompt(null);
        await run(action, model);
      }
    },
    [prompt, models, run],
  );

  return { prompt, start, downloadAndRun, cancel: () => setPrompt(null) };
}

export type Ai = ReturnType<typeof useAi>;
