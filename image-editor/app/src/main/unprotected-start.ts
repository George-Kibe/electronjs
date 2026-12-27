import type { MessageBoxOptions } from 'electron';
import { PRODUCT_NAME } from '@shared/constants';

/**
 * The AppImage's start script passes --no-sandbox where the system lets no program make a sandbox, as Ubuntu does
 * since 24.04; Chromium would not start there otherwise. Images are then decoded with the user's rights
 * (NFR-SEC-01), so that is for the user to decide. The deb and rpm packages install a profile that allows the
 * sandbox.
 */
export async function acceptsNoSandbox(
  ask: (options: MessageBoxOptions) => Promise<{ response: number }>,
): Promise<boolean> {
  const { response } = await ask({
    type: 'warning',
    title: PRODUCT_NAME,
    message: `Start ${PRODUCT_NAME} without protection?`,
    detail:
      'This system does not let the AppImage isolate the part that opens your files. An image made to attack the app could then reach everything you can.\n\n' +
      `The .deb and .rpm packages of ${PRODUCT_NAME} do not have this problem.`,
    buttons: ['Quit', 'Start Anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}
