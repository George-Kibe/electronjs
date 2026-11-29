import { AI_ACTION_LABELS, type Ai } from '../useAi';
import { megabytes, type Models } from '../useModels';
import { Button } from './Button';
import { Modal } from './Modal';

/**
 * The first-use prompt for Remove Background / Select Subject (FR-AI-04): which model to download, its size
 * and license before anything is downloaded, then progress with Cancel. The action runs when it is done.
 */
export function AiModelDialog({ ai, models }: { ai: Ai; models: Models }) {
  const action = ai.prompt;
  if (!action) return null;
  const busy = models.rows.some((m) => m.status.downloading);
  const cancel = () => {
    for (const m of models.rows) if (m.status.downloading) models.cancel(m.id);
    models.dismissError();
    ai.cancel();
  };
  return (
    <Modal
      title={`${AI_ACTION_LABELS[action]} needs an AI model`}
      onCancel={cancel}
      width="w-[480px]"
      footer={<Button onClick={cancel}>Cancel</Button>}
    >
      <p className="text-ui-muted pb-3">
        It runs on this computer, and no image ever leaves it. Choose a model to download once; it is checked
        before use, and you can remove it in Preferences › AI models.
      </p>
      <ul className="flex flex-col gap-3">
        {models.rows.map((m) => {
          const d = m.status.downloading;
          return (
            <li key={m.id} className="border-ui-border flex items-center gap-3 rounded border p-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">{m.name}</span>
                <span className="text-ui-muted text-[11px]">
                  {m.description} {m.license} license.
                </span>
              </div>
              {d ? (
                <>
                  <progress
                    aria-label={`Downloading ${m.name}`}
                    value={d.received}
                    max={d.total}
                    className="w-24"
                  />
                  <span className="tabular-nums">{Math.floor((d.received / d.total) * 100)} %</span>
                </>
              ) : (
                <Button
                  disabled={busy}
                  aria-label={`Download ${m.name}`}
                  onClick={() => void ai.downloadAndRun(m.id)}
                >
                  Download ({megabytes(m.bytes)})
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {models.error && (
        <p role="alert" className="text-danger pt-3">
          {models.error}
        </p>
      )}
    </Modal>
  );
}
