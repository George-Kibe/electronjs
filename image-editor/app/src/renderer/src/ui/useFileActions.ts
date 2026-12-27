import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PRODUCT_NAME } from '@shared/constants';
import { defaultOptions, ExportOptions, FORMAT_INFO } from '@shared/export-options';
import type { FileRef } from '@shared/schemas';
import type { Editor } from '../engine/editor';
import type { PreviewSource } from '../engine/doc/preview';
import { freeBuffers } from '../engine/tiles/free';
import { api, errorMessage, events } from '../lib/api';
import {
  encodeExport,
  readProject,
  readPsdBytes,
  projectBytes,
  saveProject,
  thumbnailPng,
  writePsdBytes,
} from '../lib/files';
import { installedFaces } from '../lib/fonts';
import { openImage } from '../lib/open-image';
import { applyFonts } from '../engine/io/psd-fonts';
import type { UnsavedChoice } from './components/UnsavedDialog';

const LAST_EXPORT_KEY = 'export.last';

/** Per-viewer convenience only (the real settings store arrives with Preferences, FR-GEN-04). */
function loadLastExport(): ExportOptions {
  try {
    const parsed = ExportOptions.safeParse(JSON.parse(localStorage.getItem(LAST_EXPORT_KEY) ?? 'null'));
    if (parsed.success) return parsed.data;
  } catch {
    // storage unavailable or corrupt: fall back to defaults
  }
  return defaultOptions('png');
}

function saveLastExport(options: ExportOptions): void {
  try {
    localStorage.setItem(LAST_EXPORT_KEY, JSON.stringify(options));
  } catch {
    // ignore
  }
}

const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || 'Untitled';
const isProjectFile = (ref: FileRef) => /\.iep$/i.test(ref.displayName);
const isPsdFile = (ref: FileRef) => /\.ps[db]$/i.test(ref.displayName);

export type FileActions = ReturnType<typeof useFileActions>;

/** The document that is shown: the one a command is about if it does not say. */
const shownIn = (editor: Editor | null) => editor?.getSnapshot().doc?.id ?? '';

/** New document (FR-DOC-01): size, resolution metadata and background (straight RGBA). */
export type NewDocumentSpec = {
  width: number;
  height: number;
  ppi: number;
  background: [number, number, number, number];
};

/**
 * Open / save / export / revert and the unsaved-changes guard (FR-DOC-02/04/05/06/11). Pixels and project
 * bytes never pass through React state: the engine, the file worker and the codec host handle them.
 */
export function useFileActions(
  editor: Editor | null,
  /** Runs after Save / Don't Save and before the window closes (e.g. discarding the recovery snapshot). */
  beforeClose: () => Promise<void> = async () => undefined,
) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<{ name: string; resolve: (c: UnsavedChoice) => void } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportOptions>(loadLastExport);
  const appVersion = useRef<string>('0.0.0');

  useEffect(() => {
    api.app.getInfo().then(
      (i) => (appVersion.current = i.version),
      () => undefined,
    );
  }, []);

  const run = useCallback(async <T>(label: string, task: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    setBusy(label);
    try {
      return await task();
    } catch (err) {
      setError(errorMessage(err));
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);

  /**
   * Reading and writing files takes a while. Meanwhile another tab may be shown, so every command keeps to the
   * document it began with. After a GPU crash another editor has the documents (App.tsx), so after every wait
   * they are looked up here.
   */
  const latest = useRef(editor);
  useLayoutEffect(() => {
    latest.current = editor;
  }, [editor]);

  /** Adds the file to Open Recent with a thumbnail, in the background (never fails the open or save). */
  const remember = useCallback((ref: FileRef, source: PreviewSource) => {
    void thumbnailPng(source)
      .catch(() => null)
      .then((png) => api.recent.add(ref, png ?? undefined))
      .catch(() => undefined);
  }, []);

  const writeTo = useCallback(
    async (ref: FileRef, id: string): Promise<boolean> => {
      const token = latest.current?.saveToken(id);
      const snapshot = latest.current?.getDocSnapshot(id);
      const source = latest.current?.getPreviewSource(id);
      if (!token || !snapshot || !source) return false;
      const saved = await run(`Saving ${ref.displayName}…`, async () => {
        const to = { ref: { id: ref.id } };
        const thumbnail = await saveProject(snapshot, source, to, appVersion.current);
        latest.current?.markSaved(ref, token);
        return { thumbnail };
      });
      if (!saved) return false;
      void api.recent.add(ref, saved.thumbnail ?? undefined).catch(() => undefined);
      return true;
    },
    [run],
  );

  const saveAs = useCallback(
    async (id = shownIn(latest.current)): Promise<boolean> => {
      const doc = latest.current?.describeDocument(id);
      if (!doc) return false;
      const ref = await run('', () =>
        api.dialog.saveAs({ suggestedName: `${baseName(doc.name)}.iep`, kind: 'project' }),
      );
      return ref ? writeTo(ref, id) : false;
    },
    [run, writeTo],
  );

  const save = useCallback(
    async (id = shownIn(latest.current)): Promise<boolean> => {
      const doc = latest.current?.describeDocument(id);
      if (!doc) return false;
      return doc.file && doc.isProject && !doc.readOnlyReason ? writeTo(doc.file, id) : saveAs(id);
    },
    [writeTo, saveAs],
  );

  /**
   * Resolves true when it is safe to discard a document (saved, discarded or clean). If it is changed while it
   * is being saved, the question comes again.
   */
  const confirmDiscard = useCallback(
    async (id: string): Promise<boolean> => {
      for (;;) {
        const doc = latest.current?.describeDocument(id);
        if (!doc?.dirty) return true;
        const choice = await new Promise<UnsavedChoice>((resolve) => setUnsaved({ name: doc.name, resolve }));
        setUnsaved(null);
        if (choice !== 'save') return choice === 'discard';
        if (!(await save(id))) return false;
      }
    },
    [save],
  );

  /** Opens a file in a new tab, or (Revert) in the tab `replace`. */
  const load = useCallback(
    async (ref: FileRef, replace?: string) => {
      await run(`Opening ${ref.displayName}…`, async () => {
        let id: string | null | undefined;
        if (isProjectFile(ref)) {
          const { doc, readOnlyReason } = await readProject(await api.file.readBytes(ref));
          id = latest.current?.openProject(doc, ref, readOnlyReason, replace);
          setNotice(readOnlyReason ? `${readOnlyReason} Use Save As to keep your changes.` : null);
        } else if (isPsdFile(ref)) {
          // FR-DOC-07: parsed in the file worker; fonts are checked here, where they are known.
          const { doc, notices } = await readPsdBytes(await api.file.readBytes(ref));
          const missing = applyFonts(doc, await installedFaces());
          if (missing.length)
            notices.push(
              `Text in fonts that are not installed (${missing.join(', ')}) was opened as pixels.`,
            );
          id = latest.current?.openImported(doc, ref, replace);
          setNotice(notices.length ? `Opened ${ref.displayName} with changes: ${notices.join(' ')}` : null);
        } else {
          const { width, height, rgba, sourceProfile, exif } = await openImage(ref);
          const source = { name: ref.displayName, sourceProfile, exif };
          id = latest.current?.loadImage(width, height, rgba, source, ref, replace);
          freeBuffers(rgba); // the document has its tiles
          setNotice(null);
        }
        const source = id && latest.current?.getPreviewSource(id);
        if (source) remember(ref, source);
      });
    },
    [run, remember],
  );

  /** Opens a file in a new tab (FR-DOC-03), or switches to the tab that already shows it. */
  const openRef = useCallback(
    async (ref: FileRef) => {
      const open = editor?.findDocument(ref);
      if (open) editor!.activateDocument(open);
      else await load(ref);
    },
    [editor, load],
  );

  /** File › Close (Ctrl+W) or a tab's ✕: asks about unsaved changes, then closes the tab. */
  const closeDocument = useCallback(
    async (id = shownIn(latest.current)) => {
      latest.current?.activateDocument(id); // shows what the question is about
      if (!(await confirmDiscard(id))) return false;
      latest.current?.closeDocument(id);
      return true;
    },
    [confirmDiscard],
  );

  /**
   * Window › Move Tab to New Window, or dragging a tab out of the window (FR-DOC-03): the document moves
   * with its file and save state; here the tab closes without asking (nothing is lost).
   */
  const moveToNewWindow = useCallback(
    async (id = shownIn(latest.current), at: { x: number; y: number } | null = null) => {
      const name = latest.current?.describeDocument(id)?.name;
      if (name === undefined) return;
      await run(`Moving ${name} to a new window…`, async () => {
        for (;;) {
          const version = latest.current?.documentVersionOf(id);
          const document = latest.current?.describeDocument(id);
          const snapshot = latest.current?.getDocSnapshot(id);
          if (!document || !snapshot) return; // closed meanwhile
          const project = await projectBytes(snapshot, appVersion.current);
          if (latest.current?.documentVersionOf(id) !== version) continue; // changed meanwhile: once more
          await api.window.moveDocument({ project, document, at });
          latest.current?.closeDocument(id);
          return;
        }
      });
    },
    [run],
  );

  /** Before the window closes: asks about every tab with unsaved changes, in turn. Cancel stops. */
  const confirmCloseAll = useCallback(async (): Promise<boolean> => {
    for (;;) {
      const id = latest.current?.getSnapshot().tabs.find((t) => t.dirty)?.id;
      if (id === undefined) return true;
      latest.current?.activateDocument(id); // shows what the question is about
      if (!(await confirmDiscard(id))) return false;
      // Still unsaved: that was the choice.
      if (latest.current?.describeDocument(id)?.dirty) latest.current.closeDocument(id);
    }
  }, [confirmDiscard]);

  const openDialog = useCallback(async () => {
    const ref = await run('', () => api.dialog.openImage());
    if (ref) await openRef(ref);
  }, [run, openRef]);

  /** A new document from pixels (paste with no document open, FR-DOC-02). */
  const openPixels = useCallback(
    async (width: number, height: number, rgba: Uint8Array, name: string) => {
      // A new tab (FR-DOC-03): nothing to discard.
      editor?.loadImage(width, height, rgba, { name, sourceProfile: null, exif: null }, null);
    },
    [editor],
  );

  /** File › Open Recent (menu or Welcome screen). */
  const openRecent = useCallback(
    async (id: string) => {
      const ref = await run('', () => api.recent.open(id));
      if (ref) await openRef(ref);
    },
    [run, openRef],
  );

  const newDocument = useCallback(
    async (spec: NewDocumentSpec) => {
      editor?.newDocument(spec.width, spec.height, spec.background, spec.ppi);
    },
    [editor],
  );

  /** FR-DOC-11: reload the file the document came from, discarding changes (after confirming). */
  const revert = useCallback(async () => {
    const id = shownIn(latest.current);
    const ref = latest.current?.describeDocument(id)?.file;
    if (ref && (await confirmDiscard(id))) await load(ref, id);
  }, [confirmDiscard, load]);

  const exportWith = useCallback(
    async (options: ExportOptions) => {
      const id = shownIn(latest.current);
      const doc = latest.current?.describeDocument(id);
      if (!doc) return;
      setLastExport(options);
      saveLastExport(options);
      setExporting(false);
      const suggestedName = `${baseName(doc.name)}.${FORMAT_INFO[options.format].extensions[0]}`;
      const ref = await run('', () => api.dialog.saveAs({ suggestedName, kind: options.format }));
      const snapshot = latest.current?.getDocSnapshot(id);
      if (!ref || !snapshot) return;
      const version = latest.current!.documentVersionOf(id);
      await run(`Exporting ${ref.displayName}…`, async () => {
        const bytes = await encodeExport(snapshot, version, options);
        await api.file.writeAtomic(ref, bytes);
        setNotice(`Exported ${ref.displayName}`);
      });
    },
    [run],
  );

  /** File › Export as PSD… (FR-DOC-08): a copy; the document keeps its own file (a project or none). */
  const exportPsd = useCallback(async () => {
    const id = shownIn(latest.current);
    const doc = latest.current?.describeDocument(id);
    if (!doc) return;
    const suggestedName = `${baseName(doc.name)}.psd`;
    const ref = await run('', () => api.dialog.saveAs({ suggestedName, kind: 'psd' }));
    const snapshot = latest.current?.getDocSnapshot(id);
    if (!ref || !snapshot) return;
    await run(`Exporting ${ref.displayName}…`, async () => {
      const { bytes, notices } = await writePsdBytes(snapshot);
      await api.file.writeAtomic(ref, bytes);
      setNotice([`Exported ${ref.displayName}.`, ...notices].join(' '));
    });
  }, [run]);

  /** FR-DOC-06: PNG with the last PNG settings (or defaults). */
  const quickExport = useCallback(
    () =>
      exportWith(
        lastExport.format === 'png'
          ? lastExport
          : { ...defaultOptions('png'), metadata: lastExport.metadata },
      ),
    [exportWith, lastExport],
  );

  // Keep main informed of unsaved changes (quit guard, macOS close-button dot) and the window title.
  const snap = editor?.getSnapshot();
  // Any tab with unsaved changes keeps the close/quit guard on (FR-DOC-11).
  const dirty = snap?.tabs.some((t) => t.dirty) ?? false;
  const name = snap?.doc?.name;
  useEffect(() => {
    void api.app.setDocumentEdited(dirty).catch(() => undefined);
    document.title = name ? `${name}${dirty ? ' •' : ''} — ${PRODUCT_NAME}` : PRODUCT_NAME;
  }, [dirty, name]);

  // Closing the window with unsaved changes: main asks us, we ask the user.
  useEffect(
    () =>
      events.onCloseRequested(() => {
        void confirmCloseAll().then(async (ok) => {
          if (!ok) return;
          await beforeClose();
          await api.app.closeWindow();
        });
      }),
    [confirmCloseAll, beforeClose],
  );

  return useMemo(
    () => ({
      busy,
      error,
      notice,
      dismissError: () => setError(null),
      dismissNotice: () => setNotice(null),
      reportError: (err: unknown) => setError(errorMessage(err)),
      reportNotice: (message: string) => setNotice(message),
      openPixels,
      unsaved,
      exporting,
      exportInitial: lastExport,
      openExport: () => editor?.getSnapshot().doc && setExporting(true),
      closeExport: () => setExporting(false),
      exportWith,
      quickExport,
      exportPsd,
      openRef,
      openDialog,
      openRecent,
      closeDocument,
      moveToNewWindow,
      newDocument,
      save,
      saveAs,
      revert,
    }),
    [
      busy,
      error,
      notice,
      lastExport,
      unsaved,
      exporting,
      editor,
      exportWith,
      quickExport,
      exportPsd,
      openRef,
      openDialog,
      openRecent,
      closeDocument,
      moveToNewWindow,
      openPixels,
      newDocument,
      save,
      saveAs,
      revert,
    ],
  );
}
