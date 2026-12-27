import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeTheme,
  net,
  protocol,
  session,
} from 'electron';
import { writeFileSync } from 'node:fs';
import { homedir, hostname, totalmem, userInfo } from 'node:os';
import { join } from 'node:path';
import { FilePieces, MAX_FILE_BYTES, type MovedDocument } from '@shared/ipc-contract';
import { effectiveKeymap } from '@shared/keymap';
import type { Settings } from '@shared/settings';
import { APP_HOST, APP_ORIGIN, APP_SCHEME, PRODUCT_NAME } from '@shared/constants';
import { CloseGuard } from './close-guard';
import { createHandlers } from './ipc/handlers';
import { registerIpc, servePort } from './ipc/router';
import { menuTemplate } from './menu';
import { offerReload } from './renderer-gone';
import { serveAppRequest } from './security/app-protocol';
import { applyNavigationPolicy, applySessionPolicy, makeSenderCheck } from './security/policy';
import { secureWebPreferences } from './security/web-preferences';
import { writeAtomic } from './services/atomic-write';
import { CodecHost } from './services/codec-host';
import { CrashReporter } from './services/crash-reports';
import { fakeUpdater, loadElectronUpdater } from './services/electron-updater';
import { releaseFeedResolver } from './services/release-feed';
import { FileRefRegistry } from './services/file-refs';
import { launchPaths } from './services/launch-args';
import { logger } from './services/logger';
import { PendingWrites } from './services/pending-writes';
import { RecentFiles } from './services/recent-files';
import { RecoveryStore } from './services/recovery';
import { fileFetch, ModelStore } from './services/models';
import { BatchService } from './services/batch';
import { SettingsStore } from './services/settings-store';
import { UpdateService } from './services/updater';
import { showWhenDrawn } from './show-window';
import { acceptsNoSandbox } from './unprotected-start';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && devServerUrl !== undefined;
const rendererRoot = join(import.meta.dirname, '../renderer');

// NFR-COMP-01: when the GPU is blocklisted or absent, fall back to software WebGL (SwiftShader) instead of
// failing. "Unsafe" refers to running untrusted web content on SwiftShader; this renderer only runs our
// own bundled code from app:// and never loads remote content (docs/06 §4).
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

// NFR-REL-02: when the GPU process has crashed, for lack of memory for example, Chromium refuses WebGL to the page
// until the app restarts. That is meant for web pages that crash it on purpose. Here it would cost the open documents.
app.disableDomainBlockingFor3DAPIs();

// Settings load before `ready`: "GPU off" must be applied now (FR-GEN-04). userData honours --user-data-dir.
const settings = new SettingsStore({
  path: join(app.getPath('userData'), 'settings.json'),
  writeAtomic,
  onWarning: (message, err) => logger.warn(message, err),
});
if (settings.get().performance.gpu === 'off') app.disableHardwareAcceleration();

/** Names that identify this user or machine; crash reports never contain them (FR-GEN-07). */
function machineSecrets(): string[] {
  const secrets = [homedir(), hostname()];
  try {
    secrets.push(userInfo().username);
  } catch {
    // No passwd entry (some containers): the home folder still covers paths.
  }
  return secrets;
}

// Opt-in crash reports (FR-GEN-07, ADR-0009). The DSN is baked in at build time from a CI secret; a build
// without one never sends anything. E2E points it at a local server.
const crash = new CrashReporter({
  dsn: process.env['E2E_CRASH_REPORT_DSN'] || import.meta.env.MAIN_VITE_CRASH_REPORT_DSN || null,
  enabled: () => settings.get().privacy.crashReports,
  context: {
    version: app.getVersion(),
    channel: () => settings.get().updates.channel,
    platform: process.platform,
    osVersion: process.getSystemVersion(),
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    secrets: machineSecrets(),
  },
  send: async (url, body) => {
    await app.whenReady();
    const res = await net.fetch(url, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Crash report endpoint answered HTTP ${res.status}`);
  },
  onWarning: (message, err) => logger.warn(message, err),
});
// A monitor only observes: Electron's own handling of uncaught exceptions in main stays as it was. That is a box, and
// main does nothing until somebody closes it, so this is the only trace of the error in the log.
process.on('uncaughtExceptionMonitor', (err, origin) => {
  logger.error('Uncaught error in the main process', err);
  void crash.mainError(err, origin);
});
process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection in the main process', reason));

/** Native theme (menus, dialogs, title bar) and the interface scale follow the settings (FR-GEN-02). */
function applyAppearance(s: Settings, windows = BrowserWindow.getAllWindows()): void {
  nativeTheme.themeSource = s.general.theme;
  for (const w of windows) w.webContents.setZoomFactor(s.general.interfaceScale);
}

// Must run before `ready`: app:// is a standard, secure origin (docs/02 §2).
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
  },
]);

/** Open windows and their unsaved-changes guards (several windows: FR-DOC-03 "drag a tab out"). */
const guards = new Map<BrowserWindow, CloseGuard>();
/** Documents waiting for the window that will show them (by webContents id). */
const handovers = new Map<number, { project: Uint8Array; document: MovedDocument }>();

/** The window menu commands go to: the focused one, else the most recently created. */
function activeWindow(): BrowserWindow | null {
  return BrowserWindow.getFocusedWindow() ?? [...guards.keys()].at(-1) ?? null;
}

/** Development builds and deb/rpm installs (updated by the package manager) cannot update themselves. */
function updateAvailability(): 'available' | 'development' | 'package-manager' {
  if (!app.isPackaged) return 'development';
  if (process.platform === 'linux' && !process.env['APPIMAGE']) return 'package-manager';
  return 'available';
}

// Auto-update (FR-GEN-05, docs/08 §3). E2E_FAKE_UPDATE scripts the feed (a real one needs a signed release).
const fakeUpdate = process.env['E2E_FAKE_UPDATE'];
const updates = new UpdateService({
  availability: fakeUpdate ? 'available' : updateAvailability(),
  load: async (events) =>
    fakeUpdate
      ? fakeUpdater(fakeUpdate, events, {
          quit: () => app.quit(),
          markInstalled: () => writeFileSync(join(app.getPath('userData'), 'e2e-update-installed'), ''),
        })
      : loadElectronUpdater(
          events,
          logger,
          releaseFeedResolver(async (url) => {
            const res = await net.fetch(url, {
              headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': `${PRODUCT_NAME}/${app.getVersion()}`,
              },
              signal: AbortSignal.timeout(15_000),
            });
            if (!res.ok) throw new Error(`GitHub releases API answered HTTP ${res.status}`);
            return res.json();
          }),
        ),
  channel: settings.get().updates.channel,
  hasUnsavedWork: () => [...guards.values()].some((g) => g.isEdited),
  onStatus: (status) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('update.status', status);
  },
  onError: (message, err) => logger.warn(message, err),
  firstCheckDelayMs: fakeUpdate ? 500 : 10_000,
});

function createWindow(
  handover?: { project: Uint8Array; document: MovedDocument },
  at?: { x: number; y: number } | null,
): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    // A window for a dragged-out tab opens where the tab was dropped.
    ...(at ? { x: Math.round(at.x - 200), y: Math.round(at.y - 40) } : {}),
    minWidth: 800,
    minHeight: 560,
    title: PRODUCT_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f22' : '#f3f3f4',
    show: false,
    webPreferences: secureWebPreferences(join(import.meta.dirname, '../preload/index.cjs')),
  });
  if (handover) handovers.set(win.webContents.id, handover);
  showWhenDrawn(win);
  win.webContents.on('did-finish-load', () => applyAppearance(settings.get(), [win]));
  const guard = new CloseGuard(() => win.webContents.send('app.closeRequested'), {
    close: () => win.close(),
    quit: () => app.quit(),
  });
  guards.set(win, guard);
  win.on('close', (event) => guard.onClose(event));
  const id = win.webContents.id;
  win.on('closed', () => {
    guards.delete(win);
    handovers.delete(id);
    updates.refreshUnsavedWork();
  });
  const load = () => void win.loadURL(isDev ? devServerUrl! : `${APP_ORIGIN}/index.html`);
  win.webContents.on('render-process-gone', (_e, { reason }) => {
    void offerReload(win, guard, reason, { ask: (o) => dialog.showMessageBox(win, o), reload: load });
    updates.refreshUnsavedWork();
  });
  load();
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = activeWindow();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  applyNavigationPolicy(app);
  app.on('before-quit', () => guards.forEach((g) => g.onBeforeQuit()));

  // GPU/renderer crashes are rare but decisive when they happen; always log them (docs/09 §4 ops notes).
  app.on('child-process-gone', (_e, details) => {
    logger.warn('Child process gone', details);
    void crash.processGone(details.type, details.reason, details.exitCode);
  });
  app.on('render-process-gone', (_e, _wc, details) => {
    logger.warn('Renderer process gone', details);
    void crash.processGone('renderer', details.reason, details.exitCode);
  });

  void app.whenReady().then(async () => {
    if (app.isPackaged && app.commandLine.hasSwitch('no-sandbox')) {
      logger.warn('The sandbox is switched off (--no-sandbox)');
      if (!(await acceptsNoSandbox((options) => dialog.showMessageBox(options)))) return app.quit();
    }
    logger.info('GPU feature status', app.getGPUFeatureStatus());
    protocol.handle(APP_SCHEME, (request) =>
      new URL(request.url).host === APP_HOST
        ? serveAppRequest(request.url, rendererRoot)
        : new Response('Not found', { status: 404 }),
    );
    applySessionPolicy(session.defaultSession);

    const codec = new CodecHost(join(import.meta.dirname, 'codec-host.js'), (code) =>
      logger.error(`Codec host exited with code ${code}; it will restart on the next request`),
    );
    app.on('will-quit', () => codec.stop());

    const recent = new RecentFiles({
      dir: app.getPath('userData'),
      writeAtomic,
      onWarning: (message, err) => logger.warn(message, err),
    });
    const buildMenu = () =>
      Menu.setApplicationMenu(
        Menu.buildFromTemplate(
          menuTemplate(
            process.platform,
            (id) => activeWindow()?.webContents.send('menu.command', id),
            {
              items: recent.menuItems(),
              open: (id) => activeWindow()?.webContents.send('menu.openRecent', id),
              clear: () => {
                app.clearRecentDocuments();
                void recent.clear();
              },
            },
            effectiveKeymap(settings.get().keyboard.shortcuts),
          ),
        ),
      );
    recent.onChange(() => {
      buildMenu();
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('recent.changed');
    });

    // AI models (FR-AI-04): downloaded by main from the registry's pinned URLs only. E2E: E2E_MODEL_DIR holds
    // files named by their SHA-256 that stand in for the network (the checks are the same).
    const modelDir = process.env['E2E_MODEL_DIR'];
    const models = new ModelStore({
      dir: join(app.getPath('userData'), 'models'),
      fetch: modelDir ? fileFetch(modelDir) : (url, init) => net.fetch(url, init),
      onStatus: (status) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('models.status', status);
      },
    });
    // The offline installer (docs/01 Q3) bundles the models in resources/models: copied in on first start.
    // E2E: E2E_BUNDLED_MODELS stands in for that folder.
    const bundled =
      process.env['E2E_BUNDLED_MODELS'] ?? (app.isPackaged ? join(process.resourcesPath, 'models') : null);
    if (bundled)
      void models.seed(bundled).then(
        (ids) => ids.length && logger.info(`Installed the bundled models: ${ids.join(', ')}`),
        (err: unknown) => logger.warn('The bundled models could not be installed', err),
      );

    // Batch runs (FR-BAT-01..03) in codec-host; presets in userData. Names that differ only in case collide
    // on Windows' and macOS's default file systems.
    const batch = new BatchService({
      codec,
      presetsPath: join(app.getPath('userData'), 'batch-presets.json'),
      writeAtomic,
      caseInsensitive: process.platform !== 'linux',
    });
    let batchWindow: BrowserWindow | null = null;
    const openBatchWindow = () => {
      if (batchWindow && !batchWindow.isDestroyed()) return void batchWindow.focus();
      const win = new BrowserWindow({
        width: 960,
        height: 720,
        minWidth: 640,
        minHeight: 480,
        title: `Batch — ${PRODUCT_NAME}`,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f22' : '#f3f3f4',
        show: false,
        webPreferences: secureWebPreferences(join(import.meta.dirname, '../preload/index.cjs')),
      });
      batchWindow = win;
      showWhenDrawn(win);
      win.webContents.on('did-finish-load', () => applyAppearance(settings.get(), [win]));
      // Closing the window stops its run (what finished stays; nothing partial is left).
      win.on('closed', () => {
        batch.cancelAll();
        batchWindow = null;
      });
      void win.loadURL(isDev ? `${devServerUrl!}?window=batch` : `${APP_ORIGIN}/index.html?window=batch`);
    };

    const onIpcError = (channel: string, err: unknown) => logger.error(`IPC ${channel} failed`, err);
    registerIpc(
      ipcMain,
      createHandlers({
        refs: new FileRefRegistry(),
        dialog,
        window: (sender) => BrowserWindow.fromWebContents(sender),
        codec,
        writeAtomic,
        writes: new PendingWrites(MAX_FILE_BYTES),
        openWritePort: (target, id, onPieces) => {
          const { port1, port2 } = new MessageChannelMain();
          servePort('write.port', port1, FilePieces, onPieces, onIpcError);
          target.postMessage('write.port', { requestId: id }, [port2]);
        },
        defaultDir: app.getPath('pictures'),
        setDocumentEdited: (edited, sender) => {
          const win = BrowserWindow.fromWebContents(sender);
          if (!win) return;
          guards.get(win)?.setEdited(edited);
          win.setDocumentEdited(edited);
          updates.refreshUnsavedWork();
        },
        closeWindow: (sender) => {
          const win = BrowserWindow.fromWebContents(sender);
          if (win) guards.get(win)?.allowClose();
        },
        openDocumentWindow: (handover, at) => void createWindow(handover, at),
        takeHandover: (sender) => {
          const h = handovers.get(sender.id) ?? null;
          handovers.delete(sender.id);
          return h;
        },
        appInfo: {
          productName: PRODUCT_NAME,
          version: app.getVersion(),
          platform: process.platform,
          arch: process.arch,
          totalMemoryBytes: totalmem(),
          // E2E only: a short autosave interval so crash recovery can be tested (docs/07 T-REC-01).
          autosaveSecondsOverride: Number(process.env['E2E_AUTOSAVE_SECONDS']) || null,
          crashReportsAvailable: crash.available,
        },
        recovery: new RecoveryStore({ dir: join(app.getPath('userData'), 'recovery'), writeAtomic }),
        settings,
        recent,
        addOsRecent: (path) => app.addRecentDocument(path),
        launchPaths: launchPaths(process.argv, app.isPackaged),
        updates,
        crash,
        models,
        batch,
        openBatchWindow,
      }),
      makeSenderCheck(() => (isDev ? devServerUrl! : APP_ORIGIN)),
      onIpcError,
    );

    buildMenu();
    applyAppearance(settings.get(), []);
    // The menu shows the keymap's shortcuts (FR-GEN-03): rebuilt when they change.
    let shortcuts = JSON.stringify(settings.get().keyboard.shortcuts);
    settings.onChange((s) => {
      applyAppearance(s);
      const next = JSON.stringify(s.keyboard.shortcuts);
      if (next !== shortcuts) {
        shortcuts = next;
        buildMenu();
      }
      updates.setChannel(s.updates.channel);
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('settings.changed', s);
    });
    app.setAboutPanelOptions({ applicationName: PRODUCT_NAME, applicationVersion: app.getVersion() });
    createWindow();
    updates.start();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
