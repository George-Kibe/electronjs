import { PANEL_IDS, type PanelId, type PanelState, type Settings } from '@shared/settings';

/**
 * Workspaces (FR-GEN-01, docs/03 §3): the right-hand dock's panels, their order, which are shown and
 * expanded, and how the height is shared. Pure functions over the saved layout, so they are unit-tested;
 * the dock component only renders and calls them.
 */
export type Workspace = Settings['workspace'];
export type Preset = Exclude<Workspace['preset'], 'custom'>;

export const PANEL_TITLES: Record<PanelId, string> = {
  layers: 'Layers',
  properties: 'Properties',
  swatches: 'Swatches',
  histogram: 'Histogram',
  navigator: 'Navigator',
  history: 'History',
};

/**
 * Presets. Essentials keeps everything at hand (Histogram and Navigator are in Window); Photography puts
 * the Navigator and Histogram on top, gives Properties, Layers and History the room and starts with
 * Swatches collapsed.
 */
export const PRESETS: Record<Preset, PanelState[]> = {
  essentials: [
    { id: 'layers', visible: true, open: true, size: 2 },
    { id: 'properties', visible: true, open: true, size: 1.2 },
    { id: 'swatches', visible: true, open: true, size: 0.6 },
    { id: 'history', visible: true, open: true, size: 1 },
    { id: 'histogram', visible: false, open: true, size: 1 },
    { id: 'navigator', visible: false, open: true, size: 1 },
  ],
  photography: [
    { id: 'navigator', visible: true, open: true, size: 1.8 },
    { id: 'histogram', visible: true, open: true, size: 1.2 },
    { id: 'layers', visible: true, open: true, size: 3 },
    { id: 'properties', visible: true, open: true, size: 1.5 },
    { id: 'history', visible: true, open: true, size: 1.5 },
    { id: 'swatches', visible: true, open: false, size: 0.6 },
  ],
};

/** The layout in effect: the saved one (repaired: every panel exactly once) or the preset's. */
export function panelsOf(ws: Workspace): PanelState[] {
  const base = ws.panels ?? PRESETS[ws.preset === 'custom' ? 'essentials' : ws.preset];
  const seen = new Set<PanelId>();
  const out = base.filter((p) => !seen.has(p.id) && seen.add(p.id));
  for (const id of PANEL_IDS)
    if (!seen.has(id)) out.push({ ...PRESETS.essentials.find((p) => p.id === id)! });
  return out;
}

/** Any change makes the layout custom. */
const custom = (ws: Workspace, panels: PanelState[]): Workspace => ({ ...ws, preset: 'custom', panels });

const update = (ws: Workspace, id: PanelId, patch: Partial<PanelState>): Workspace =>
  custom(
    ws,
    panelsOf(ws).map((p) => (p.id === id ? { ...p, ...patch } : p)),
  );

/** A floating palette's place and size (CSS px in the area below the options bar). */
export type FloatRect = NonNullable<PanelState['float']>;
export const MIN_FLOAT = { width: 160, height: 80 } as const;

/** Floats a docked panel at `rect` (shown and expanded). */
export const floatPanel = (ws: Workspace, id: PanelId, rect: FloatRect) =>
  update(ws, id, { float: sized(rect), visible: true, open: true });

/** Back into the dock, at `index` in the dock order if given (where it was dropped). */
export function dockPanel(ws: Workspace, id: PanelId, index?: number): Workspace {
  const docked = update(ws, id, { float: null });
  return index === undefined ? docked : movePanel(docked, id, index);
}

/** Moves or resizes a floating palette. */
export function setFloat(ws: Workspace, id: PanelId, rect: FloatRect): Workspace {
  if (!panelsOf(ws).find((p) => p.id === id)?.float) return ws;
  return update(ws, id, { float: sized(rect) });
}

const sized = (r: FloatRect): FloatRect => ({
  x: Math.round(r.x),
  y: Math.round(r.y),
  width: Math.round(Math.min(2000, Math.max(MIN_FLOAT.width, r.width))),
  height: Math.round(Math.min(2000, Math.max(MIN_FLOAT.height, r.height))),
});

/**
 * Where a palette is shown in an area of `w` × `h` px: moved (and if need be shrunk) so its header stays
 * reachable after the window got smaller. The saved place is left alone until the palette is moved.
 */
export function clampFloat(r: FloatRect, w: number, h: number): FloatRect {
  const width = Math.max(MIN_FLOAT.width, Math.min(r.width, w));
  const height = Math.max(MIN_FLOAT.height, Math.min(r.height, h));
  return {
    x: Math.max(0, Math.min(r.x, w - width)),
    y: Math.max(0, Math.min(r.y, h - height)),
    width,
    height,
  };
}

/** The panels in the dock (shown and not floating), in dock order. */
export const dockedOf = (ws: Workspace) => panelsOf(ws).filter((p) => p.visible && !p.float);
/** The floating palettes that are shown. */
export const floatingOf = (ws: Workspace) => panelsOf(ws).filter((p) => p.visible && p.float);

export const toggleOpen = (ws: Workspace, id: PanelId) =>
  update(ws, id, { open: !panelsOf(ws).find((p) => p.id === id)!.open });

/** Window › <panel>: show or hide it (a shown panel is also expanded). */
export const toggleVisible = (ws: Workspace, id: PanelId) => {
  const p = panelsOf(ws).find((x) => x.id === id)!;
  return update(ws, id, p.visible ? { visible: false } : { visible: true, open: true });
};

/** Moves a panel to `index` in the dock order (drag and drop, Alt+Arrow keys). */
export function movePanel(ws: Workspace, id: PanelId, index: number): Workspace {
  const panels = panelsOf(ws);
  const from = panels.findIndex((p) => p.id === id);
  const [moved] = panels.splice(from, 1);
  panels.splice(Math.max(0, Math.min(index, panels.length)), 0, moved!);
  return custom(ws, panels);
}

/**
 * Dragging the splitter below panel `id` by `dy` px, in a dock whose open panels share `available` px:
 * moves height from the next open panel to this one (or back), keeping both above a minimum.
 */
export function resizePanel(ws: Workspace, id: PanelId, dy: number, available: number): Workspace {
  const panels = panelsOf(ws);
  const open = panels.filter((p) => p.visible && p.open && !p.float);
  const i = open.findIndex((p) => p.id === id);
  const next = open[i + 1];
  if (i < 0 || !next || available <= 0) return ws;
  const total = open.reduce((n, p) => n + p.size, 0);
  const pxPerUnit = available / total;
  const a = open[i]!;
  const minUnits = 60 / pxPerUnit; // ~60 px minimum each
  const pair = a.size + next.size;
  const aSize = Math.min(pair - minUnits, Math.max(minUnits, a.size + dy / pxPerUnit));
  const sizes = new Map([
    [a.id, aSize],
    [next.id, pair - aSize],
  ]);
  const clamp = (v: number) => Math.min(10, Math.max(0.1, v));
  return custom(
    ws,
    panels.map((p) => (sizes.has(p.id) ? { ...p, size: clamp(sizes.get(p.id)!) } : p)),
  );
}

export const applyPreset = (ws: Workspace, preset: Preset): Workspace => ({ ...ws, preset, panels: null });

export const setWidth = (ws: Workspace, width: number): Workspace => ({
  ...ws,
  width: Math.round(Math.min(480, Math.max(200, width))),
});
