import type { BrowserWindow, WebContents } from 'electron';

type HiddenWindow = Pick<BrowserWindow, 'once' | 'show' | 'isDestroyed'> & {
  webContents: Pick<WebContents, 'once'>;
};

/** How long after its page has loaded a window may take to report that the page is drawn. */
const DRAWN_WITHIN_MS = 250;

/**
 * Shows a window made with `show: false` once its page is drawn, so that it does not appear empty. Electron 44
 * sometimes never reports that (on GNOME with Wayland, `ready-to-show` stayed away for every second Batch window),
 * and the window would stay hidden for good. It then appears shortly after its page has loaded.
 */
export function showWhenDrawn(win: HiddenWindow): void {
  let shown = false;
  const show = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
  };
  win.once('ready-to-show', show);
  win.webContents.once('did-finish-load', () => setTimeout(show, DRAWN_WITHIN_MS));
}
