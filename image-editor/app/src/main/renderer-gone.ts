import type { BrowserWindow, MessageBoxOptions, RenderProcessGoneDetails } from 'electron';
import { PRODUCT_NAME } from '@shared/constants';
import type { CloseGuard } from './close-guard';

type Page = Pick<BrowserWindow, 'isDestroyed' | 'setDocumentEdited' | 'close'>;

/**
 * An editor window's page crashed or ran out of memory, which a crafted image could cause (ADR-0013). Offers a
 * fresh page: the Welcome screen then has the documents that autosave kept (FR-DOC-10). Nobody is left to
 * ask about unsaved changes, so the close guard must not wait for an answer.
 */
export async function offerReload(
  win: Page,
  guard: Pick<CloseGuard, 'setEdited'>,
  reason: RenderProcessGoneDetails['reason'],
  actions: { ask(options: MessageBoxOptions): Promise<{ response: number }>; reload(): void },
): Promise<void> {
  if (reason === 'clean-exit' || win.isDestroyed()) return;
  guard.setEdited(false);
  win.setDocumentEdited(false);
  const { response } = await actions.ask({
    type: 'error',
    title: PRODUCT_NAME,
    message: 'This window stopped working.',
    detail:
      reason === 'oom'
        ? 'It ran out of memory. Documents with unsaved changes can be recovered after reloading, from their last automatic snapshot.'
        : 'Documents with unsaved changes can be recovered after reloading, from their last automatic snapshot.',
    buttons: ['Reload', 'Close Window'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (win.isDestroyed()) return;
  if (response === 0) actions.reload();
  else win.close();
}
