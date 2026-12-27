import {
  _electron as electron,
  chromium,
  expect,
  type Browser,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

export const appRoot = resolve(import.meta.dirname, '..');
export const target = process.env.E2E_TARGET === 'packaged' ? 'packaged' : 'dev';

export function packagedExecutable(): string {
  // An app that was installed from its installer (image-editor-release.yml).
  if (process.env.E2E_EXECUTABLE) return process.env.E2E_EXECUTABLE;
  const dist = join(appRoot, 'dist');
  if (process.platform === 'win32') return join(dist, 'win-unpacked', 'ImageEditor.exe');
  if (process.platform === 'darwin') {
    // A release build has both `mac` (x64) and `mac-arm64`: run the one native to this machine.
    const dirs = readdirSync(dist).filter((d) => d.startsWith('mac'));
    const dir = dirs.find((d) => d === (process.arch === 'arm64' ? 'mac-arm64' : 'mac')) ?? dirs[0];
    if (!dir) throw new Error(`No mac build in ${dist}`);
    return join(dist, dir, 'ImageEditor.app', 'Contents', 'MacOS', 'ImageEditor');
  }
  return join(dist, 'linux-unpacked', 'image-editor');
}

/** Chromium writes the debugger port it chose into the profile. */
const portFile = (userDataDir: string) => join(userDataDir, 'DevToolsActivePort');

/** A second client for the running app. (Its page is not always the one Playwright's launcher sees, see `launch`.) */
export async function connect(userDataDir: string): Promise<Browser> {
  const file = portFile(userDataDir);
  let port: string | undefined;
  await expect
    .poll(() => (port = existsSync(file) ? readFileSync(file, 'utf8').split('\n')[0] : ''))
    .toMatch(/^\d+$/);
  return chromium.connectOverCDP(`http://127.0.0.1:${port}`);
}

/**
 * Chromium's switches. It chooses a port itself (0): one that was free a moment ago can be taken by then, and the app
 * then starts without a debugger, which Playwright waits for until the test times out. Each launch gets its own
 * profile, so settings and recent files never leak between tests (or into the developer's real profile).
 */
export function switches(userDataDir: string): string[] {
  rmSync(portFile(userDataDir), { force: true }); // of an earlier start with this profile
  return ['--remote-debugging-port=0', `--user-data-dir=${userDataDir}`];
}

function start(
  files: string[],
  userDataDir: string,
  extraEnv: Record<string, string>,
): Promise<ElectronApplication> {
  // A scripted "no update" feed unless a test sets one: E2E never contacts the real update server.
  const env = { ...(process.env as Record<string, string>), E2E_FAKE_UPDATE: 'none', ...extraEnv };
  const debug = switches(userDataDir);
  if (target === 'packaged') {
    const executablePath = packagedExecutable();
    if (!existsSync(executablePath))
      throw new Error(`Packaged app missing: ${executablePath}. Run pnpm pack:dir`);
    return electron.launch({ executablePath, args: [...debug, ...files], env });
  }
  return electron.launch({ args: [...debug, '.', ...files], cwd: appRoot, env });
}

/**
 * Launches the app and returns a Page for its window.
 *
 * app:// is cross-origin isolated (COOP/COEP), so the window's first navigation swaps renderer processes.
 * When that swap races Playwright's attach to the brand-new window, the Page from `app.firstWindow()`
 * stays on the pre-swap document (url '') and no locator ever resolves, although the app rendered fine
 * (verified from the main process: DOM present, window visible, load complete). This happened in about
 * 1 in 10 packaged launches on Linux/xvfb and most packaged launches on Windows. So we wait until the main
 * process reports the page loaded, then attach a second CDP connection. It sees the post-swap page.
 */
export type Launched = {
  app: ElectronApplication;
  win: Page;
  /** Disconnects the extra CDP client first, so no in-flight call fails while the app exits. */
  close: () => Promise<void>;
  /** Every app window's page (several windows: a tab moved out, FR-DOC-03). */
  pages: () => Page[];
};

/** A fresh, empty profile folder (pass it to several launches to test persistence). */
export function newProfile(): string {
  // realpath: on macOS the temp folder is behind a symlink (/var → /private/var), and Electron reports
  // the resolved path.
  return realpathSync(mkdtempSync(join(tmpdir(), 'ie-profile-')));
}

export async function launch(
  files: string[] = [],
  userDataDir = newProfile(),
  env: Record<string, string> = {},
): Promise<Launched> {
  const app = await start(files, userDataDir, env);
  // Surface main-process logs (GPU/child-process crashes, codec errors) in the test output.
  app.process().stdout?.on('data', (d: Buffer) => process.stdout.write(`[main] ${d}`));
  app.process().stderr?.on('data', (d: Buffer) => process.stdout.write(`[main:err] ${d}`));

  await expect
    .poll(
      () =>
        app.evaluate(({ BrowserWindow }) => {
          const wc = BrowserWindow.getAllWindows()[0]?.webContents;
          return wc && !wc.isLoading() ? wc.getURL() : '';
        }),
      { timeout: 30_000 },
    )
    .toMatch(/^(app|https?):/);

  const browser = await connect(userDataDir);
  const win = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => /^(app|https?):/.test(p.url()));
  if (!win) throw new Error('App window not found over CDP');
  win.on('console', (m) => console.log(`[renderer ${m.type()}] ${m.text()}`));
  win.on('crash', () => console.log('[renderer] CRASHED'));
  const close = async () => {
    win.removeAllListeners();
    await browser.close().catch(() => undefined); // connectOverCDP: disconnects, leaves the app running
    // destroy() skips the unsaved-changes guard (FR-DOC-11), which would otherwise cancel the quit.
    await app
      .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
      .catch(() => undefined);
    await app.close();
  };
  try {
    await win.getByRole('button', { name: /Open/ }).first().waitFor({ timeout: 30_000 });
    // On a machine without a graphics card (CI on Linux) the first graphics process can give up just after the
    // start. The canvas then has no context for about a second, and nothing can be painted (NFR-REL-02).
    await expect(win.getByText('Graphics context lost')).toHaveCount(0, { timeout: 15_000 });
  } catch (err) {
    await close();
    throw err;
  }
  const pages = () =>
    browser
      .contexts()
      .flatMap((c) => c.pages())
      .filter((p) => /^(app|https?):/.test(p.url()));
  return { app, win, close, pages };
}

export async function snapshot(win: Page, name: string): Promise<void> {
  await win.screenshot({
    path: join(appRoot, 'test-results', 'screens', `${process.platform}-${target}-${name}.png`),
  });
}

/** RGB of the canvas at a point in page coordinates, read from a real screenshot. */
export async function canvasPixel(win: Page, x: number, y: number): Promise<[number, number, number]> {
  const png = await win.screenshot({ clip: { x, y, width: 1, height: 1 } });
  const { data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return [data[0]!, data[1]!, data[2]!];
}

export async function paintLine(win: Page, from: [number, number], to: [number, number]): Promise<void> {
  await win.mouse.move(...from);
  await win.mouse.down();
  for (let i = 1; i <= 20; i++)
    await win.mouse.move(from[0] + ((to[0] - from[0]) * i) / 20, from[1] + ((to[1] - from[1]) * i) / 20);
  await win.mouse.up();
}

/** Makes the next native save dialogs return `path` (Playwright cannot drive OS dialogs). */
export async function stubSaveDialog(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as typeof dialog.showSaveDialog;
  }, path);
}

/** Whether every window is on screen: Playwright finds and reads the page of a hidden one as well. */
export const allVisible = (app: ElectronApplication): Promise<boolean> =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => w.isVisible()));

/** The document canvas (layer thumbnails are canvases too). */
export const docCanvas = (win: Page) => win.getByRole('img', { name: /^Canvas/ });

/** The editable zoom percentage in the status bar (FR-NAV-01). */
export const zoomField = (win: Page) => win.getByRole('textbox', { name: 'Zoom percentage' });
