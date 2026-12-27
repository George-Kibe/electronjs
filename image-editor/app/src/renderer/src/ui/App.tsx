import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type ReactNode,
} from 'react';
import type { MenuCommandId } from '@shared/menu';
import { MAX_SAVED_GRADIENTS, type PanelId } from '@shared/settings';
import {
  Editor,
  isPaintTool,
  nextChannelName,
  type EditorSnapshot,
  type Tool,
  type ToolOptions,
} from '../engine/editor';
import { api, errorMessage, events } from '../lib/api';
import { readProject } from '../lib/files';
import { MAC } from '../lib/platform';
import { runOps, warmUpOps } from '../lib/ops';
import { OpfsSpillStore } from '../lib/scratch';
import { renderText } from '../lib/text-render';
import { renderShape } from '../lib/shape-render';
import { TextEditor, textSelection } from './components/TextEditor';
import { HANDLE_CURSORS } from '../engine/tools/crop';
import { transformCursor, turnResizeCursor } from '../engine/tools/transform';
import { ADJUSTMENT_KINDS, type AdjustmentKind } from '../engine/ops/adjust';
import { presetStops } from '../engine/ops/gradient';
import { BrushCursor } from './components/BrushCursor';
import { Button } from './components/Button';
import { ColorPickerDialog } from './components/ColorPickerDialog';
import { GradientDialog } from './components/GradientDialog';
import { CropOverlay } from './components/CropOverlay';
import {
  CanvasSizeDialog,
  ImageSizeDialog,
  NewGuideDialog,
  RotateDialog,
  TrimDialog,
} from './components/ImageDialogs';
import { GuidesOverlay } from './components/GuidesOverlay';
import { GridOverlay } from './components/GridOverlay';
import { NavigatorPanel } from './components/NavigatorPanel';
import { Rulers } from './components/Rulers';
import { ExportDialog } from './components/ExportDialog';
import { HistoryPanel } from './components/HistoryPanel';
import { LayersPanel } from './components/LayersPanel';
import { NewDocumentDialog } from './components/NewDocumentDialog';
import { NoGraphics } from './components/NoGraphics';
import { OptionsBar } from './components/OptionsBar';
import { PanelDock } from './components/PanelDock';
import { FloatingPanels } from './components/FloatingPanels';
import { AdjustmentDialog, PropertiesPanel } from './components/PropertiesPanel';
import { HistogramPanel } from './components/HistogramPanel';
import { FilterDialog } from './components/FilterDialog';
import { LayerStyleDialog } from './components/LayerStyleDialog';
import { PreferencesDialog } from './components/PreferencesDialog';
import { Scrollbars } from './components/Scrollbars';
import { SelectionOverlay } from './components/SelectionOverlay';
import { TransformOverlay } from './components/TransformOverlay';
import { ViewTurn } from './components/ViewTurn';
import {
  ColorRangeDialog,
  LoadSelectionDialog,
  ModifyDialog,
  SaveSelectionDialog,
  type ModifyKind,
} from './components/SelectionDialogs';
import { StatusBar } from './components/StatusBar';
import { SwatchesPanel } from './components/SwatchesPanel';
import { TabBar } from './components/TabBar';
import { ToolBar } from './components/ToolBar';
import { UnsavedDialog } from './components/UnsavedDialog';
import { UpdateBanner } from './components/UpdateBanner';
import { Welcome } from './components/Welcome';
import { toSaved, type NamedGradient } from './gradients';
import { useFileActions, type NewDocumentSpec } from './useFileActions';
import { useShortcuts } from './useShortcuts';
import { useClipboard } from './useClipboard';
import { useRecent } from './useRecent';
import { useRecovery } from './useRecovery';
import { useSettings } from './useSettings';
import { useUpdates } from './useUpdates';
import { useModels } from './useModels';
import { useAi } from './useAi';
import { AiModelDialog } from './components/AiModelDialog';
import { FadeDialog } from './components/FadeDialog';
import { useWorkspace } from './useWorkspace';
import { applyPreset, toggleVisible } from './workspace';
import { useSwatches } from './useSwatches';

const noSubscribe = () => () => undefined;

const CURSORS: Partial<Record<Tool, string>> = {
  move: 'cursor-move',
  hand: 'cursor-grab',
  rotate: 'cursor-grab',
  zoom: 'cursor-zoom-in',
  eyedropper: 'cursor-crosshair',
  bucket: 'cursor-crosshair',
  gradient: 'cursor-crosshair',
  text: 'cursor-text',
  shape: 'cursor-crosshair',
};

/**
 * Tool options from the options bar. While text is being typed, colour, weight and size apply to the
 * selected characters if some are selected (FR-TXT-02 per-character styling), else to the whole layer.
 */
function setOptions<T extends keyof ToolOptions>(
  editor: Editor,
  tool: T,
  patch: Partial<ToolOptions[T]>,
): void {
  if (tool === 'text') {
    const p = patch as Partial<ToolOptions['text']>;
    const keys = Object.keys(p);
    const perCharacter =
      keys.length > 0 && keys.every((k) => k === 'color' || k === 'weight' || k === 'size');
    if (
      perCharacter &&
      textSelection.apply?.({
        ...(p.color ? { color: p.color } : {}),
        ...(p.weight !== undefined ? { weight: p.weight } : {}),
        ...(p.size !== undefined ? { size: p.size } : {}),
      })
    )
      return;
  }
  editor.setToolOptions(tool, patch);
}

type Picking = 'foreground' | 'background' | 'text' | 'shapeFill' | 'shapeStroke';
const PICKER_TITLES: Record<Picking, string> = {
  foreground: 'Foreground colour',
  background: 'Background colour',
  text: 'Text colour',
  shapeFill: 'Shape fill',
  shapeStroke: 'Shape stroke',
};

/** The colour a picker starts from: the swatch it edits (a shape's missing fill or stroke starts black). */
function pickerColour(picking: Picking, snap: EditorSnapshot): [number, number, number] {
  if (picking === 'foreground' || picking === 'background') return snap.colors[picking];
  const c =
    picking === 'text'
      ? snap.options.text.color
      : picking === 'shapeFill'
        ? snap.options.shape.fill
        : snap.options.shape.stroke;
  return c ? [c[0], c[1], c[2]] : [0, 0, 0];
}

/** What the gradient editor starts from (FR-PNT-04): the user's own gradient, or the colours of the preset. */
function gradientInUse(snap: EditorSnapshot): NamedGradient {
  const { custom, preset } = snap.options.gradient;
  return custom ?? { name: '', stops: presetStops(preset, snap.colors.foreground, snap.colors.background) };
}

/** One history scratch file per window, shared by its documents and by an Editor rebuilt after a GPU reset. */
const scratchStore = new OpfsSpillStore();

export function App() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [engineNotice, setEngineNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [gradientOpen, setGradientOpen] = useState(false);
  const [imageDialog, setImageDialog] = useState<
    'imageSize' | 'canvasSize' | 'rotate' | 'trim' | 'newGuide' | null
  >(null);
  /** Select › Modify › … or Select › Color Range (FR-SEL-05). */
  const [selectDialog, setSelectDialog] = useState<
    ModifyKind | 'colorRange' | 'saveSelection' | 'loadSelection' | null
  >(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const swatches = useSwatches();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [totalMemoryBytes, setTotalMemoryBytes] = useState(8 * 1024 ** 3);
  const [appInfo, setAppInfo] = useState<{
    version: string;
    autosaveSecondsOverride: number | null;
    crashReportsAvailable: boolean;
  }>({ version: '0.0.0', autosaveSecondsOverride: null, crashReportsAvailable: false });
  // Filter workers start while the page is idle, so the first filter does not wait for them (NFR-PERF-05).
  useEffect(() => {
    // The scratch worker also clears history files left by a crashed session (ADR-0005).
    const id = window.requestIdleCallback?.(
      () => {
        warmUpOps();
        scratchStore.open().catch((err: unknown) => console.warn('[scratch]', err));
      },
      { timeout: 5000 },
    );
    return () => {
      if (id !== undefined) window.cancelIdleCallback?.(id);
    };
  }, []);
  useEffect(() => {
    api.app.getInfo().then(
      (info) => {
        setTotalMemoryBytes(info.totalMemoryBytes);
        setAppInfo(info);
      },
      () => undefined,
    );
  }, []);
  // Bumping the key replaces the <canvas> (and its WebGL context) after an unrecoverable context loss.
  const [canvasKey, setCanvasKey] = useState(0);
  /**
   * The editor whose canvas is being replaced. It keeps its documents until the next one has taken them, so
   * meanwhile they can be saved, are saved for recovery, and are asked about when the window closes.
   */
  const leaving = useRef<Editor | null>(null);

  // Callback ref with cleanup (React 19): the engine owns the canvas for the component's lifetime.
  const attachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    if (!canvas) return;
    const old = leaving.current;
    let instance: Editor;
    try {
      instance = new Editor(canvas, {
        onNotice: setEngineNotice,
        runOps,
        spillStore: scratchStore,
        renderText,
        renderShape,
        onUnrecoverableContextLoss: () => {
          leaving.current = instance;
          setCanvasKey((k) => k + 1);
        },
      });
    } catch (err) {
      if (!old) return setFatal(errorMessage(err));
      // A moment ago it would have worked, so try again.
      const again = window.setTimeout(() => setCanvasKey((k) => k + 1), 1000);
      return () => window.clearTimeout(again);
    }
    if (old) {
      instance.adopt(old.exportState());
      old.dispose();
      leaving.current = null;
    }
    setEditor(instance);
    return () => {
      if (leaving.current === instance) return;
      instance.dispose();
      setEditor(null);
    };
  }, []);

  const snap: EditorSnapshot | null = useSyncExternalStore(
    editor?.subscribe ?? noSubscribe,
    editor?.getSnapshot ?? (() => null),
  );

  useEffect(() => {
    if (!engineNotice) return;
    const timer = window.setTimeout(() => setEngineNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [engineNotice]);

  const prefs = useSettings(editor, totalMemoryBytes);
  const { scratchLimitGB } = prefs.settings.performance;
  useEffect(() => scratchStore.setLimit(scratchLimitGB * 1024 ** 3), [scratchLimitGB]);
  // The grid's spacing comes from the preferences; snapping uses it too.
  const { gridSpacing, gridSubdivisions } = prefs.settings.general;
  useEffect(() => editor?.setGrid(gridSpacing, gridSubdivisions), [editor, gridSpacing, gridSubdivisions]);
  const updates = useUpdates();
  const models = useModels();
  const ai = useAi(editor, models);
  const autosaveMs =
    appInfo.autosaveSecondsOverride !== null
      ? appInfo.autosaveSecondsOverride * 1000
      : prefs.settings.files.autosaveMinutes * 60_000;
  const recovery = useRecovery(editor, snap, autosaveMs, appInfo.version);
  const files = useFileActions(editor, recovery.discardAll);
  const [workspace, setWorkspace] = useWorkspace(prefs.settings, prefs.update);
  /** Tab hides the toolbar, options bar and panels (docs/03 §6). */
  const [uiHidden, setUiHidden] = useState(false);
  const recent = useRecent();
  const clipboard = useClipboard(editor, files);
  // New document form (FR-DOC-01), shared by the Welcome screen and File › New.
  const presets = prefs.settings.files.documentPresets;
  const newDocumentForm = {
    onCreate: (spec: NewDocumentSpec) => {
      setNewOpen(false);
      void files.newDocument(spec);
    },
    saved: presets,
    onSavePreset: (p: (typeof presets)[number]) =>
      void prefs.update({
        files: { documentPresets: [...presets.filter((x) => x.name !== p.name), p].slice(-30) },
      }),
    onDeletePreset: (name: string) =>
      void prefs.update({ files: { documentPresets: presets.filter((x) => x.name !== name) } }),
    backgroundColor: snap?.colors.background ?? ([255, 255, 255] as [number, number, number]),
  };
  const { openRef } = files;

  // The user's own gradients (FR-PNT-04).
  const { gradients } = prefs.settings.tools;
  const saveGradient = (g: NamedGradient) => {
    const others = gradients.filter((x) => x.name !== g.name);
    void prefs.update({ tools: { gradients: [...others, toSaved(g)].slice(-MAX_SAVED_GRADIENTS) } });
    editor?.setToolOptions('gradient', { custom: g });
    setGradientOpen(false);
  };
  const deleteGradient = (name: string) => {
    void prefs.update({ tools: { gradients: gradients.filter((x) => x.name !== name) } });
    editor?.setToolOptions('gradient', { custom: null });
    setGradientOpen(false);
  };

  // A window opened for a tab dragged out of another one shows that document (FR-DOC-03).
  const { reportError } = files;
  useEffect(() => {
    if (!editor) return;
    api.app.takeHandover().then(async (h) => {
      if (!h) return;
      const { doc } = await readProject(h.project);
      editor.openMoved(doc, h.document);
    }, reportError);
  }, [editor, reportError]);

  // Files passed on the command line / via file association (FR-DOC-02).
  useEffect(() => {
    if (!editor) return;
    api.app.getLaunchFiles().then(
      ([first]) => first && void openRef(first),
      () => undefined,
    );
  }, [editor, openRef]);

  const actions = useMemo(
    () => ({
      open: () => void files.openDialog(),
      newDocument: () => setNewOpen(true),
      save: () => void files.save(),
      saveAs: () => void files.saveAs(),
      exportAs: files.openExport,
      quickExport: () => void files.quickExport(),
      toggleUi: () => setUiHidden((h) => !h),
    }),
    [files],
  );
  useEffect(() => events.onOpenRecent((id) => void files.openRecent(id)), [files]);

  // Native menu (docs/04 §2.5); the keymap runs the same commands (FR-GEN-03).
  const menuRoutes = useMemo(
    (): Record<MenuCommandId, () => void> => ({
      'file.new': actions.newDocument,
      'file.open': actions.open,
      'file.save': actions.save,
      'file.saveAs': actions.saveAs,
      'file.exportAs': actions.exportAs,
      'file.quickExport': actions.quickExport,
      'file.exportPsd': () => void files.exportPsd(),
      'file.batch': () => void api.batch.openWindow(),
      'file.revert': () => void files.revert(),
      'file.close': () => void files.closeDocument(),
      'app.preferences': () => setPreferencesOpen(true),
      'window.moveTab': () => void files.moveToNewWindow(),
      'window.layers': () => setWorkspace(toggleVisible(workspace, 'layers')),
      'window.swatches': () => setWorkspace(toggleVisible(workspace, 'swatches')),
      'window.history': () => setWorkspace(toggleVisible(workspace, 'history')),
      'window.properties': () => setWorkspace(toggleVisible(workspace, 'properties')),
      'window.histogram': () => setWorkspace(toggleVisible(workspace, 'histogram')),
      'view.rulers': () => editor?.toggleView('rulers'),
      'view.grid': () => editor?.toggleView('grid'),
      'window.navigator': () => setWorkspace(toggleVisible(workspace, 'navigator')),
      'view.guides': () => editor?.toggleView('guides'),
      'view.snap': () => editor?.toggleView('snap'),
      'view.lockGuides': () => editor?.toggleView('guidesLocked'),
      'view.clearGuides': () => editor?.clearGuides(),
      'view.newGuide': () => setImageDialog('newGuide'),
      'filter.last': () => editor?.repeatLastFilter(),
      'filter.gaussian-blur': () => editor?.beginFilter('gaussian-blur'),
      'filter.box-blur': () => editor?.beginFilter('box-blur'),
      'filter.sharpen': () => editor?.beginFilter('sharpen'),
      'filter.unsharp-mask': () => editor?.beginFilter('unsharp-mask'),
      'filter.motion-blur': () => editor?.beginFilter('motion-blur'),
      'filter.add-noise': () => editor?.beginFilter('add-noise'),
      'filter.reduce-noise': () => editor?.beginFilter('reduce-noise'),
      'filter.mosaic': () => editor?.beginFilter('mosaic'),
      'filter.emboss': () => editor?.beginFilter('emboss'),
      'filter.find-edges': () => editor?.beginFilter('find-edges'),
      'filter.vignette': () => editor?.beginFilter('vignette'),
      'image.autoTone': () => void editor?.autoAdjust('tone'),
      'image.autoContrast': () => void editor?.autoAdjust('contrast'),
      'image.autoColor': () => void editor?.autoAdjust('color'),
      ...(Object.fromEntries(
        ADJUSTMENT_KINDS.map((k) => [`layer.adjustment.${k}`, () => editor?.addAdjustmentLayer(k)]),
      ) as Record<`layer.adjustment.${AdjustmentKind}`, () => void>),
      ...(Object.fromEntries(
        ADJUSTMENT_KINDS.map((k) => [
          `image.adjust.${k}`,
          () =>
            k === 'invert' ? editor?.applyAdjustmentNow({ kind: 'invert' }) : editor?.beginAdjustment(k),
        ]),
      ) as Record<`image.adjust.${AdjustmentKind}`, () => void>),
      'window.essentials': () => setWorkspace(applyPreset(workspace, 'essentials')),
      'window.photography': () => setWorkspace(applyPreset(workspace, 'photography')),
      'window.resetWorkspace': () =>
        setWorkspace(
          applyPreset(workspace, workspace.preset === 'photography' ? 'photography' : 'essentials'),
        ),
      'edit.copyMerged': () => void clipboard.copyMerged(),
      'edit.pasteNewDocument': () => void clipboard.pasteAsNewDocument(),
      'edit.undo': () => editor?.undo(),
      'edit.freeTransform': () => editor?.beginTransform(),
      'edit.flipHorizontal': () => editor?.transformStep('flipHorizontal'),
      'edit.transformDistort': () => editor?.transformMode('distort'),
      'edit.transformPerspective': () => editor?.transformMode('perspective'),
      'edit.flipVertical': () => editor?.transformStep('flipVertical'),
      'edit.rotate180': () => editor?.transformStep('rotate180'),
      'edit.rotate90cw': () => editor?.transformStep('rotate90cw'),
      'edit.rotate90ccw': () => editor?.transformStep('rotate90ccw'),
      'edit.redo': () => editor?.redo(),
      'layer.new': () => editor?.addLayer(),
      'layer.newGroup': () => editor?.addGroup(),
      'layer.duplicate': () => editor?.duplicateLayer(),
      'layer.delete': () => editor?.deleteLayer(),
      'layer.group': () => editor?.groupActiveLayer(),
      'layer.ungroup': () => editor?.ungroupActiveLayer(),
      'layer.bringForward': () => editor?.nudgeActiveLayer(1),
      'layer.sendBackward': () => editor?.nudgeActiveLayer(-1),
      'layer.mergeDown': () => editor?.mergeDown(),
      'layer.rasterizeType': () => editor?.rasterizeType(),
      'layer.rasterizeShape': () => editor?.rasterizeShape(),
      'layer.removeBackground': () => void ai.start('removeBackground'),
      'layer.style': () => editor?.beginLayerStyle(),
      'layer.styleClear': () => editor?.clearLayerStyle(),
      'layer.mergeVisible': () => editor?.mergeVisible(),
      'layer.flatten': () => editor?.flattenImage(),
      'layer.alignLeft': () => editor?.align('left'),
      'layer.alignHCenter': () => editor?.align('hcenter'),
      'layer.alignRight': () => editor?.align('right'),
      'layer.alignTop': () => editor?.align('top'),
      'layer.alignVCenter': () => editor?.align('vcenter'),
      'layer.alignBottom': () => editor?.align('bottom'),
      'layer.distributeLeft': () => editor?.distribute('left'),
      'layer.distributeHCenter': () => editor?.distribute('hcenter'),
      'layer.distributeRight': () => editor?.distribute('right'),
      'layer.distributeTop': () => editor?.distribute('top'),
      'layer.distributeVCenter': () => editor?.distribute('vcenter'),
      'layer.distributeBottom': () => editor?.distribute('bottom'),
      'image.imageSize': () => setImageDialog('imageSize'),
      'image.canvasSize': () => setImageDialog('canvasSize'),
      'image.rotate180': () => editor?.rotateCanvas(2),
      'image.rotate90cw': () => editor?.rotateCanvas(1),
      'image.rotate90ccw': () => editor?.rotateCanvas(3),
      'image.rotateArbitrary': () => setImageDialog('rotate'),
      'image.flipHorizontal': () => editor?.flipCanvas('horizontal'),
      'image.flipVertical': () => editor?.flipCanvas('vertical'),
      'view.zoomIn': () => editor?.zoomStep(1),
      'view.zoomOut': () => editor?.zoomStep(-1),
      'view.pixelGrid': () => editor?.togglePixelGrid(),
      'view.fit': () => editor?.fitToScreen(),
      'view.actualSize': () => editor?.zoomTo(1),
      'help.checkForUpdates': updates.check,
      'select.all': () => editor?.selectAll(),
      'select.deselect': () => editor?.deselect(),
      'select.reselect': () => editor?.reselect(),
      'select.inverse': () => editor?.invertSelection(),
      'edit.clear': () => editor?.clearSelection(),
      'edit.fade': () => editor?.beginFade(),
      'image.cropToSelection': () => editor?.cropToSelection(),
      'image.trim': () => setImageDialog('trim'),
      'image.revealAll': () => editor?.revealAll(),
      'select.colorRange': () => setSelectDialog('colorRange'),
      'select.subject': () => void ai.start('selectSubject'),
      'layer.clip': () => editor?.setClipped(true),
      'layer.unclip': () => editor?.setClipped(false),
      'layer.maskRevealAll': () => editor?.addLayerMask('reveal'),
      'layer.maskHideAll': () => editor?.addLayerMask('hide'),
      'layer.maskRevealSelection': () => editor?.addLayerMask('revealSelection'),
      'layer.maskHideSelection': () => editor?.addLayerMask('hideSelection'),
      'layer.maskDelete': () => editor?.deleteLayerMask(),
      'layer.maskApply': () => editor?.applyLayerMask(),
      'layer.maskToggle': () => editor?.toggleLayerMask('enabled'),
      'layer.maskLink': () => editor?.toggleLayerMask('linked'),
      'select.feather': () => editor?.hasSelection && setSelectDialog('feather'),
      'select.expand': () => editor?.hasSelection && setSelectDialog('expand'),
      'select.contract': () => editor?.hasSelection && setSelectDialog('contract'),
      'select.border': () => editor?.hasSelection && setSelectDialog('border'),
      'select.smooth': () => editor?.hasSelection && setSelectDialog('smooth'),
      // Saved selections (FR-SEL-07).
      'select.saveSelection': () =>
        editor?.hasSelection ? setSelectDialog('saveSelection') : editor?.saveSelection(''),
      'select.loadSelection': () =>
        editor?.getSnapshot().channels.length
          ? setSelectDialog('loadSelection')
          : editor?.loadSelection('', 'replace', false),
    }),
    [actions, files, editor, clipboard, workspace, setWorkspace, updates.check, ai],
  );
  useEffect(() => events.onMenuCommand((id: MenuCommandId) => menuRoutes[id]()), [menuRoutes]);
  const runMenu = useCallback((id: MenuCommandId) => menuRoutes[id](), [menuRoutes]);
  useShortcuts(editor, {
    run: runMenu,
    toggleUi: actions.toggleUi,
    shortcuts: prefs.settings.keyboard.shortcuts,
  });

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    const dropped = [...e.dataTransfer.files];
    if (!dropped.length) return;
    try {
      const [first] = await api.files.registerDropped(dropped);
      if (first) await openRef(first);
    } catch (err) {
      files.reportError(err);
    }
  };

  if (fatal) {
    return (
      <NoGraphics
        reason={fatal}
        turnedOff={prefs.settings.performance.gpu === 'off' && !MAC}
        onTurnOn={() => prefs.update({ performance: { gpu: 'auto' } })}
      />
    );
  }

  const hasDoc = Boolean(snap?.doc);
  // Painting tools show the brush outline; below 4 screen px a crosshair is clearer (docs/03 §4).
  const active = snap?.activeTool ?? 'brush';
  const brushPx =
    snap && (isPaintTool(active) || active === 'clone') ? snap.options[active].size * snap.zoom : 0;
  // Preferences › Painting cursor: "precise" always shows the crosshair.
  const outline = brushPx >= 4 && prefs.settings.general.brushCursor === 'outline' ? brushPx : 0;
  const cursorClass = CURSORS[active] ?? (outline ? 'cursor-none' : 'cursor-crosshair');
  // The crop tool shows the handle under the pointer (resize arrows, move).
  const t = snap?.transform;
  const guideCursor = snap?.guideDrag ?? (snap?.guideHover ? { orientation: snap.guideHover } : null);
  // Under Rotate View (FR-NAV-03) a guide nearer a quarter turn runs the other way on screen.
  const turned = snap ? Math.abs(Math.sin(snap.rotation)) > Math.abs(Math.cos(snap.rotation)) : false;
  const cropCursor = t
    ? transformCursor(t.box, t.params, t.hover ?? 'rotate', snap?.rotation ?? 0)
    : guideCursor
      ? (guideCursor.orientation === 'vertical') !== turned
        ? 'col-resize'
        : 'row-resize'
      : active === 'crop' && snap?.crop?.hover
        ? turnResizeCursor(HANDLE_CURSORS[snap.crop.hover], snap.rotation)
        : undefined;
  const toast = files.error ?? prefs.error ?? files.busy ?? engineNotice ?? files.notice;
  // The panels' contents: shown in the dock or floating (M4 slice 4b).
  const panelContent: Record<PanelId, { content: ReactNode; actions?: ReactNode }> | null =
    snap && hasDoc
      ? {
          layers: { content: editor && <LayersPanel editor={editor} snap={snap} /> },
          properties: { content: editor && <PropertiesPanel editor={editor} snap={snap} /> },
          histogram: { content: editor && <HistogramPanel editor={editor} snap={snap} /> },
          navigator: { content: editor && <NavigatorPanel editor={editor} snap={snap} /> },
          swatches: {
            content: (
              <SwatchesPanel
                recent={snap.colors.recent}
                saved={swatches}
                onForeground={(c) => editor?.setForeground(c)}
                onBackground={(c) => editor?.setBackground(c)}
              />
            ),
            actions: (
              <button
                className="text-ui-muted hover:text-ui-text inline-flex h-6 min-w-6 items-center justify-center px-1"
                aria-label="Add foreground colour to swatches"
                title="Add foreground colour to swatches"
                onClick={() => swatches.add(snap.colors.foreground)}
              >
                ＋
              </button>
            ),
          },
          history: {
            content: (
              <HistoryPanel
                history={snap.history}
                initialLabel={snap.file.ref ? 'Open' : 'New'}
                onGoTo={(i) => editor?.goToHistory(i)}
                onRestore={(id) => editor?.restoreSnapshot(id)}
                onDeleteSnapshot={(id) => editor?.deleteSnapshot(id)}
              />
            ),
            actions: (
              <button
                className="text-ui-muted hover:text-ui-text inline-flex h-6 min-w-6 items-center justify-center px-1"
                aria-label="New snapshot"
                title="New snapshot: keep this state even when older steps are dropped"
                onClick={() => editor?.takeSnapshot()}
              >
                📷
              </button>
            ),
          },
        }
      : null;
  return (
    <div className="flex h-full flex-col" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header className="bg-ui-panel border-ui-border flex h-9 items-center gap-1 border-b px-2">
        <Button onClick={actions.open} title="Open (Ctrl+O)">
          Open…
        </Button>
        <Button onClick={actions.save} disabled={!hasDoc || Boolean(files.busy)} title="Save (Ctrl+S)">
          Save
        </Button>
        <Button
          onClick={actions.exportAs}
          disabled={!hasDoc || Boolean(files.busy)}
          title="Export As (Ctrl+Alt+Shift+W)"
        >
          Export…
        </Button>
        <Button onClick={() => editor?.undo()} disabled={!snap?.history.canUndo} title="Undo (Ctrl+Z)">
          Undo
        </Button>
        <Button onClick={() => editor?.redo()} disabled={!snap?.history.canRedo} title="Redo (Ctrl+Shift+Z)">
          Redo
        </Button>
        <span role="group" className="text-ui-muted ml-3 truncate" aria-label="Document">
          {snap?.doc?.name ?? ''}
          {snap?.file.dirty ? <span aria-label="unsaved changes"> •</span> : null}
        </span>
      </header>
      {snap && hasDoc && editor && !uiHidden && (
        <OptionsBar
          tool={snap.tool}
          options={snap.options}
          zoom={snap.zoom}
          onOptions={(tool, patch) => setOptions(editor, tool, patch)}
          onResetTool={(tool) => editor.resetToolOptions(tool)}
          onAlign={(edge) => editor.align(edge)}
          crop={snap.crop}
          onCrop={{
            rect: (r) => editor.setCropRect(r),
            ratio: (r) => editor.setCropRatio(r),
            commit: () => editor.commitCrop(),
            reset: () => editor.resetCrop(),
          }}
          onFit={() => editor.fitToScreen()}
          onEditTextColor={() => setPicking('text')}
          savedGradients={gradients}
          onEditGradient={() => setGradientOpen(true)}
          onEditShapeColor={(which) => setPicking(which === 'fill' ? 'shapeFill' : 'shapeStroke')}
          onActualSize={() => editor.zoomTo(1)}
          rotation={snap.rotation}
          onRotateView={(radians) => editor.rotateView(radians)}
          transform={snap.transform}
          onTransform={{
            params: (patch) => editor.setTransformParams(patch),
            commit: () => void editor.commitTransform(),
            cancel: () => editor.cancelTransform(),
          }}
        />
      )}
      <div className="relative flex min-h-0 flex-1">
        {snap && hasDoc && editor && !uiHidden && (
          <ToolBar
            tool={snap.tool}
            colors={snap.colors}
            onSelect={(t) => editor.setTool(t)}
            onEditColor={setPicking}
            onSwap={() => editor.swapColors()}
            onReset={() => editor.resetColors()}
            quickMask={snap.quickMask}
            onQuickMask={() => editor.toggleQuickMask()}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {snap && snap.tabs.length > 0 && editor && (
            <TabBar
              tabs={snap.tabs}
              onActivate={(id) => editor.activateDocument(id)}
              onClose={(id) => void files.closeDocument(id)}
              onMoveOut={(id, at) => void files.moveToNewWindow(id, at)}
            />
          )}
          <div ref={canvasHost} className="relative min-h-0 flex-1 overflow-hidden">
            <canvas
              key={canvasKey}
              ref={attachCanvas}
              aria-label={
                snap?.doc
                  ? `Canvas, ${snap.doc.width} by ${snap.doc.height} pixels${
                      snap.selection
                        ? `, selection ${snap.selection.bounds.x1 - snap.selection.bounds.x0} by ${
                            snap.selection.bounds.y1 - snap.selection.bounds.y0
                          } at ${snap.selection.bounds.x0}, ${snap.selection.bounds.y0}`
                        : ''
                    }`
                  : 'Canvas'
              }
              role="img"
              // Absolutely positioned: the canvas's own pixel size (CSS size × DPR) must never feed back into layout.
              className={`absolute inset-0 block h-full w-full ${cursorClass}`}
              style={{ touchAction: 'none', cursor: cropCursor }}
            />
            {hasDoc && <BrushCursor host={canvasHost} diameter={outline} />}
            {editor && (
              <ViewTurn editor={editor}>
                {snap?.crop && <CropOverlay crop={snap.crop} editor={editor} />}
                {snap?.transform && <TransformOverlay transform={snap.transform} editor={editor} />}
                {snap?.doc && snap.view.grid && (
                  <GridOverlay
                    editor={editor}
                    doc={snap.doc}
                    spacing={prefs.settings.general.gridSpacing}
                    subdivisions={prefs.settings.general.gridSubdivisions}
                  />
                )}
                {snap?.doc && (
                  <GuidesOverlay
                    editor={editor}
                    guides={snap.guides}
                    drag={snap.guideDrag}
                    shown={snap.view.guides}
                  />
                )}
                {(snap?.selection ||
                  snap?.marquee ||
                  snap?.lasso ||
                  snap?.gradientLine ||
                  snap?.cloneSource ||
                  snap?.textBox ||
                  snap?.shapeOutline) && (
                  <SelectionOverlay
                    editor={editor}
                    // In Quick Mask the red overlay shows the selection instead of the ants.
                    selection={snap.quickMask ? null : snap.selection}
                    marquee={snap.marquee}
                    lasso={snap.lasso}
                    gradientLine={snap.gradientLine}
                    cloneSource={snap.cloneSource}
                    textBox={snap.textBox}
                    shapeOutline={snap.shapeOutline}
                  />
                )}
                {snap?.textEdit && <TextEditor editor={editor} edit={snap.textEdit} />}
              </ViewTurn>
            )}
            {snap?.doc && editor && snap.view.rulers && (
              <Rulers
                editor={editor}
                doc={snap.doc}
                units={prefs.settings.general.rulerUnits}
                cursor={snap.cursor}
                onUnits={(rulerUnits) => void prefs.update({ general: { rulerUnits } })}
              />
            )}
            {snap?.doc && editor && (
              <Scrollbars editor={editor} docWidth={snap.doc.width} docHeight={snap.doc.height} />
            )}
            {!hasDoc && (
              <Welcome
                onOpen={actions.open}
                recent={recent}
                onOpenRecent={(id) => void files.openRecent(id)}
                onRemoveRecent={(id) => void api.recent.remove(id).catch(files.reportError)}
                onClearRecent={() => void api.recent.clear().catch(files.reportError)}
                newDocument={newDocumentForm}
                recovery={recovery.items}
                onRecover={(item) => void recovery.recover(item).catch(files.reportError)}
                onDiscardRecovery={(id) => void recovery.discard(id)}
                slowGraphics={
                  snap?.softwareRendering === true &&
                  prefs.loaded &&
                  prefs.settings.performance.gpu === 'auto'
                }
              />
            )}
          </div>
        </div>
        {panelContent && !uiHidden && (
          <PanelDock workspace={workspace} onChange={setWorkspace} panels={panelContent} />
        )}
        {panelContent && !uiHidden && (
          <FloatingPanels workspace={workspace} onChange={setWorkspace} panels={panelContent} />
        )}
      </div>
      <footer
        role="status"
        className="bg-ui-panel border-ui-border text-ui-muted flex h-7 items-center gap-4 border-t px-3 tabular-nums"
      >
        {snap?.doc ? (
          <>
            <StatusBar snap={snap} onZoom={(z) => editor?.zoomTo(z)} />
          </>
        ) : (
          <span>{files.busy ?? 'Ready'}</span>
        )}
      </footer>
      {toast && (
        <div
          role={files.error || prefs.error ? 'alert' : 'status'}
          className={`bg-ui-panel fixed bottom-10 left-1/2 z-40 -translate-x-1/2 rounded border px-4 py-2 shadow-lg ${files.error ? 'border-danger text-danger' : 'border-ui-border'}`}
        >
          {toast}
          {!files.busy && (
            <button
              className="text-ui-muted ml-3"
              aria-label="Dismiss"
              onClick={
                files.error
                  ? files.dismissError
                  : prefs.error
                    ? prefs.dismissError
                    : engineNotice
                      ? () => setEngineNotice(null)
                      : files.dismissNotice
              }
            >
              ✕
            </button>
          )}
        </div>
      )}
      <UpdateBanner updates={updates} version={appInfo.version} />
      {files.unsaved && <UnsavedDialog name={files.unsaved.name} onChoose={files.unsaved.resolve} />}
      {files.exporting && editor && (
        <ExportDialog
          editor={editor}
          initial={files.exportInitial}
          onExport={(o) => void files.exportWith(o)}
          onCancel={files.closeExport}
        />
      )}
      {picking && snap && editor && (
        <ColorPickerDialog
          title={PICKER_TITLES[picking]}
          initial={pickerColour(picking, snap)}
          recent={snap.colors.recent}
          onAddSwatch={swatches.add}
          onCancel={() => setPicking(null)}
          onOk={(c) => {
            const rgba: [number, number, number, number] = [c[0], c[1], c[2], 1];
            if (picking === 'foreground') editor.setForeground(c);
            else if (picking === 'background') editor.setBackground(c);
            else if (picking === 'text') setOptions(editor, 'text', { color: rgba });
            else editor.setToolOptions('shape', picking === 'shapeFill' ? { fill: rgba } : { stroke: rgba });
            setPicking(null);
          }}
        />
      )}
      {gradientOpen && snap && (
        <GradientDialog
          initial={gradientInUse(snap)}
          onSave={saveGradient}
          onDelete={
            gradients.some((g) => g.name === snap.options.gradient.custom?.name)
              ? () => deleteGradient(snap.options.gradient.custom!.name)
              : null
          }
          onCancel={() => setGradientOpen(false)}
        />
      )}
      {imageDialog === 'imageSize' && snap?.doc && editor && (
        <ImageSizeDialog
          current={snap.doc}
          linear={prefs.settings.general.linearResize}
          onCancel={() => setImageDialog(null)}
          onApply={(size, filter, linear) => {
            setImageDialog(null);
            if (linear !== prefs.settings.general.linearResize)
              void prefs.update({ general: { linearResize: linear } });
            void editor.resizeImage(size.width, size.height, filter, linear);
          }}
        />
      )}
      {imageDialog === 'canvasSize' && snap?.doc && editor && (
        <CanvasSizeDialog
          current={snap.doc}
          onCancel={() => setImageDialog(null)}
          onApply={(size, anchor) => {
            setImageDialog(null);
            editor.resizeCanvas(size.width, size.height, anchor);
          }}
        />
      )}
      {imageDialog === 'rotate' && editor && (
        <RotateDialog
          onCancel={() => setImageDialog(null)}
          onApply={(degrees) => {
            setImageDialog(null);
            void editor.rotateArbitrary(degrees);
          }}
        />
      )}
      {snap?.filtering && editor && (
        <FilterDialog
          filtering={snap.filtering}
          onChange={(f) => editor.setFilter(f)}
          onPreview={(on) => editor.setFilterPreview(on)}
          onApply={() => void editor.commitFilter()}
          onCancel={() => editor.cancelFilter()}
        />
      )}
      <AiModelDialog ai={ai} models={models} />
      {snap?.fading && editor && (
        <FadeDialog
          fading={snap.fading}
          onChange={(opacity, mode) => editor.setFade(opacity, mode)}
          onApply={() => void editor.commitFade()}
          onCancel={() => editor.cancelFade()}
        />
      )}
      {snap?.styling && editor && (
        <LayerStyleDialog
          styling={snap.styling}
          recent={snap.colors.recent}
          onAddSwatch={swatches.add}
          onChange={(styles) => editor.setLayerStyle(styles)}
          onApply={() => editor.commitLayerStyle()}
          onCancel={() => editor.cancelLayerStyle()}
        />
      )}
      {snap?.adjusting && editor && (
        <AdjustmentDialog
          editor={editor}
          snap={snap}
          adjusting={snap.adjusting}
          onChange={(a) => editor.setAdjusting(a)}
          onPreview={(on) => editor.setAdjustingPreview(on)}
          onApply={() => void editor.commitAdjustment()}
          onCancel={() => editor.cancelAdjustment()}
        />
      )}
      {imageDialog === 'newGuide' && snap?.doc && editor && (
        <NewGuideDialog
          max={snap.doc}
          onCancel={() => setImageDialog(null)}
          onApply={(orientation, position) => {
            setImageDialog(null);
            editor.addGuide(orientation, position);
          }}
        />
      )}
      {imageDialog === 'trim' && snap?.doc && editor && (
        <TrimDialog
          onCancel={() => setImageDialog(null)}
          onApply={(basis, sides) => {
            setImageDialog(null);
            void editor.trim(basis, sides);
          }}
        />
      )}
      {selectDialog === 'colorRange' && editor && snap && (
        <ColorRangeDialog
          color={snap.colors.foreground}
          onCancel={() => setSelectDialog(null)}
          onApply={(fuzziness, sampleAll) => {
            setSelectDialog(null);
            void editor.selectColorRange(fuzziness, sampleAll);
          }}
        />
      )}
      {selectDialog === 'saveSelection' && editor && snap && (
        <SaveSelectionDialog
          defaultName={nextChannelName(snap.channels.map((c) => c.name))}
          onCancel={() => setSelectDialog(null)}
          onApply={(name) => {
            setSelectDialog(null);
            editor.saveSelection(name);
          }}
        />
      )}
      {selectDialog === 'loadSelection' && editor && snap && snap.channels.length > 0 && (
        <LoadSelectionDialog
          channels={snap.channels}
          hasSelection={editor.hasSelection}
          onCancel={() => setSelectDialog(null)}
          onDelete={(id) => {
            editor.deleteChannel(id);
            // The last one gone: the dialog closes (and does not come back on undo).
            if (snap.channels.length <= 1) setSelectDialog(null);
          }}
          onApply={(id, op, invert) => {
            setSelectDialog(null);
            editor.loadSelection(id, op, invert);
          }}
        />
      )}
      {selectDialog &&
        selectDialog !== 'colorRange' &&
        selectDialog !== 'saveSelection' &&
        selectDialog !== 'loadSelection' &&
        editor && (
          <ModifyDialog
            kind={selectDialog}
            onCancel={() => setSelectDialog(null)}
            onApply={(op) => {
              setSelectDialog(null);
              void editor.modifySelection(op);
            }}
          />
        )}
      {preferencesOpen && (
        <PreferencesDialog
          settings={prefs.settings}
          totalMemoryBytes={totalMemoryBytes}
          onChange={(patch) => void prefs.update(patch)}
          onClose={() => setPreferencesOpen(false)}
          updates={updates}
          version={appInfo.version}
          crashReportsAvailable={appInfo.crashReportsAvailable}
          models={models}
        />
      )}
      {newOpen && <NewDocumentDialog onCancel={() => setNewOpen(false)} {...newDocumentForm} />}
    </div>
  );
}
