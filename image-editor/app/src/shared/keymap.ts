import { z } from 'zod';
import { MENU_COMMANDS, type MenuCommandId } from './menu';

/**
 * Keyboard shortcuts (FR-GEN-03, docs/03 §6): the one keymap. Every menu command and every tool can have
 * shortcuts; the defaults follow Photoshop where it has one. The renderer dispatches keys through it and
 * main shows its first shortcut per command as the menu accelerator (not registered: the renderer owns the
 * keys). Users change shortcuts in Preferences › Keyboard; only their changes are stored (settings
 * `keyboard.shortcuts`, command id → its shortcuts, [] = none).
 *
 * A shortcut is a "chord": modifiers in the order Mod (Ctrl, or ⌘ on macOS), Alt (⌥), Shift, then one key:
 * a letter or digit, F1–F12, one of [ ] ; ' , . / \ ` = -, or a named key (Delete, Backspace, Enter,
 * Escape, Tab, Space, arrows, Home, End, PageUp, PageDown, Insert).
 */
export type Chord = string;

const NAMED = [
  'Delete',
  'Backspace',
  'Enter',
  'Escape',
  'Tab',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
] as const;
const KEY = String.raw`([A-Z0-9]|F[1-9]|F1[0-2]|[\[\];',./\\\`=-]|${NAMED.join('|')})`;
const CHORD = new RegExp(String.raw`^(Mod\+)?(Alt\+)?(Shift\+)?` + KEY + '$');

export const ChordSchema = z.string().max(40).regex(CHORD);

export const TOOL_COMMANDS = [
  'tool.move',
  'tool.marquee',
  'tool.lasso',
  'tool.wand',
  'tool.crop',
  'tool.brush',
  'tool.clone',
  'tool.text',
  'tool.shape',
  'tool.eraser',
  'tool.fill',
  'tool.eyedropper',
  'tool.hand',
  'tool.rotate',
  'tool.zoom',
  'tool.quickMask',
  'color.swap',
  'color.reset',
] as const;
export type ToolCommandId = (typeof TOOL_COMMANDS)[number];
export type KeymapCommandId = MenuCommandId | ToolCommandId;

export const KEYMAP_GROUPS = [
  'File',
  'Edit',
  'Image',
  'Layer',
  'Select',
  'Filter',
  'View',
  'Window',
  'Help',
  'Tools',
] as const;

export type KeymapCommand = {
  id: KeymapCommandId;
  group: (typeof KEYMAP_GROUPS)[number];
  /** As in the menu, with its submenu (`Adjustments › Levels…`). */
  label: string;
  /** The default shortcuts; the first is the one the menu shows. */
  keys: readonly Chord[];
};

/** Menu commands in menu order, then the tools (docs/03 §4). */
export const KEYMAP_COMMANDS: readonly KeymapCommand[] = [
  { id: 'help.checkForUpdates', group: 'Help', label: 'Check for Updates…', keys: [] },
  { id: 'help.licenses', group: 'Help', label: 'Third-Party Licenses…', keys: [] },
  { id: 'app.preferences', group: 'Edit', label: 'Preferences…', keys: ['Mod+,'] },
  { id: 'file.new', group: 'File', label: 'New…', keys: ['Mod+N'] },
  { id: 'file.open', group: 'File', label: 'Open…', keys: ['Mod+O'] },
  { id: 'file.save', group: 'File', label: 'Save', keys: ['Mod+S'] },
  { id: 'file.saveAs', group: 'File', label: 'Save As…', keys: ['Mod+Shift+S'] },
  { id: 'file.revert', group: 'File', label: 'Revert', keys: [] },
  { id: 'file.close', group: 'File', label: 'Close', keys: ['Mod+W'] },
  { id: 'file.exportAs', group: 'File', label: 'Export As…', keys: ['Mod+Alt+Shift+W'] },
  { id: 'file.quickExport', group: 'File', label: 'Quick Export as PNG', keys: ["Mod+Alt+Shift+'"] },
  { id: 'file.exportPsd', group: 'File', label: 'Export as PSD…', keys: [] },
  { id: 'file.batch', group: 'File', label: 'Automate › Batch…', keys: [] },
  { id: 'edit.undo', group: 'Edit', label: 'Undo', keys: ['Mod+Z', 'Mod+Alt+Z'] },
  { id: 'edit.redo', group: 'Edit', label: 'Redo', keys: ['Mod+Shift+Z', 'Mod+Y', 'Mod+Alt+Shift+Z'] },
  { id: 'edit.fade', group: 'Edit', label: 'Fade…', keys: ['Mod+Shift+F'] },
  { id: 'edit.copyMerged', group: 'Edit', label: 'Copy Merged', keys: ['Mod+Shift+C'] },
  { id: 'edit.pasteNewDocument', group: 'Edit', label: 'Paste as New Document', keys: [] },
  { id: 'edit.clear', group: 'Edit', label: 'Clear', keys: ['Delete', 'Backspace'] },
  { id: 'edit.freeTransform', group: 'Edit', label: 'Free Transform', keys: ['Mod+T'] },
  { id: 'edit.transformDistort', group: 'Edit', label: 'Transform › Distort', keys: [] },
  { id: 'edit.transformPerspective', group: 'Edit', label: 'Transform › Perspective', keys: [] },
  { id: 'edit.rotate180', group: 'Edit', label: 'Transform › Rotate 180°', keys: [] },
  { id: 'edit.rotate90cw', group: 'Edit', label: 'Transform › Rotate 90° Clockwise', keys: [] },
  { id: 'edit.rotate90ccw', group: 'Edit', label: 'Transform › Rotate 90° Counter Clockwise', keys: [] },
  { id: 'edit.flipHorizontal', group: 'Edit', label: 'Transform › Flip Horizontal', keys: [] },
  { id: 'edit.flipVertical', group: 'Edit', label: 'Transform › Flip Vertical', keys: [] },
  {
    id: 'image.adjust.brightness-contrast',
    group: 'Image',
    label: 'Adjustments › Brightness/Contrast…',
    keys: [],
  },
  { id: 'image.adjust.levels', group: 'Image', label: 'Adjustments › Levels…', keys: ['Mod+L'] },
  { id: 'image.adjust.curves', group: 'Image', label: 'Adjustments › Curves…', keys: ['Mod+M'] },
  { id: 'image.adjust.exposure', group: 'Image', label: 'Adjustments › Exposure…', keys: [] },
  { id: 'image.adjust.vibrance', group: 'Image', label: 'Adjustments › Vibrance…', keys: [] },
  {
    id: 'image.adjust.hue-saturation',
    group: 'Image',
    label: 'Adjustments › Hue/Saturation…',
    keys: ['Mod+U'],
  },
  {
    id: 'image.adjust.color-balance',
    group: 'Image',
    label: 'Adjustments › Color Balance…',
    keys: ['Mod+B'],
  },
  {
    id: 'image.adjust.black-white',
    group: 'Image',
    label: 'Adjustments › Black & White…',
    keys: ['Mod+Alt+Shift+B'],
  },
  { id: 'image.adjust.photo-filter', group: 'Image', label: 'Adjustments › Photo Filter…', keys: [] },
  { id: 'image.adjust.invert', group: 'Image', label: 'Adjustments › Invert', keys: ['Mod+I'] },
  { id: 'image.adjust.posterize', group: 'Image', label: 'Adjustments › Posterize…', keys: [] },
  { id: 'image.adjust.threshold', group: 'Image', label: 'Adjustments › Threshold…', keys: [] },
  { id: 'image.autoTone', group: 'Image', label: 'Auto Tone', keys: ['Mod+Shift+L'] },
  { id: 'image.autoContrast', group: 'Image', label: 'Auto Contrast', keys: ['Mod+Alt+Shift+L'] },
  { id: 'image.autoColor', group: 'Image', label: 'Auto Color', keys: ['Mod+Shift+B'] },
  { id: 'image.imageSize', group: 'Image', label: 'Image Size…', keys: ['Mod+Alt+I'] },
  { id: 'image.canvasSize', group: 'Image', label: 'Canvas Size…', keys: ['Mod+Alt+C'] },
  { id: 'image.cropToSelection', group: 'Image', label: 'Crop', keys: [] },
  { id: 'image.trim', group: 'Image', label: 'Trim…', keys: [] },
  { id: 'image.revealAll', group: 'Image', label: 'Reveal All', keys: [] },
  { id: 'image.rotate180', group: 'Image', label: 'Image Rotation › 180°', keys: [] },
  { id: 'image.rotate90cw', group: 'Image', label: 'Image Rotation › 90° Clockwise', keys: [] },
  { id: 'image.rotate90ccw', group: 'Image', label: 'Image Rotation › 90° Counter Clockwise', keys: [] },
  { id: 'image.rotateArbitrary', group: 'Image', label: 'Image Rotation › Arbitrary…', keys: [] },
  { id: 'image.flipHorizontal', group: 'Image', label: 'Image Rotation › Flip Canvas Horizontal', keys: [] },
  { id: 'image.flipVertical', group: 'Image', label: 'Image Rotation › Flip Canvas Vertical', keys: [] },
  { id: 'layer.new', group: 'Layer', label: 'New Layer', keys: ['Mod+Shift+N'] },
  { id: 'layer.newGroup', group: 'Layer', label: 'New Group', keys: [] },
  {
    id: 'layer.adjustment.brightness-contrast',
    group: 'Layer',
    label: 'New Adjustment Layer › Brightness/Contrast',
    keys: [],
  },
  { id: 'layer.adjustment.levels', group: 'Layer', label: 'New Adjustment Layer › Levels', keys: [] },
  { id: 'layer.adjustment.curves', group: 'Layer', label: 'New Adjustment Layer › Curves', keys: [] },
  { id: 'layer.adjustment.exposure', group: 'Layer', label: 'New Adjustment Layer › Exposure', keys: [] },
  { id: 'layer.adjustment.vibrance', group: 'Layer', label: 'New Adjustment Layer › Vibrance', keys: [] },
  {
    id: 'layer.adjustment.hue-saturation',
    group: 'Layer',
    label: 'New Adjustment Layer › Hue/Saturation',
    keys: [],
  },
  {
    id: 'layer.adjustment.color-balance',
    group: 'Layer',
    label: 'New Adjustment Layer › Color Balance',
    keys: [],
  },
  {
    id: 'layer.adjustment.black-white',
    group: 'Layer',
    label: 'New Adjustment Layer › Black & White',
    keys: [],
  },
  {
    id: 'layer.adjustment.photo-filter',
    group: 'Layer',
    label: 'New Adjustment Layer › Photo Filter',
    keys: [],
  },
  { id: 'layer.adjustment.invert', group: 'Layer', label: 'New Adjustment Layer › Invert', keys: [] },
  { id: 'layer.adjustment.posterize', group: 'Layer', label: 'New Adjustment Layer › Posterize', keys: [] },
  { id: 'layer.adjustment.threshold', group: 'Layer', label: 'New Adjustment Layer › Threshold', keys: [] },
  { id: 'layer.duplicate', group: 'Layer', label: 'Duplicate Layer', keys: ['Mod+J'] },
  { id: 'layer.delete', group: 'Layer', label: 'Delete Layer', keys: [] },
  { id: 'layer.group', group: 'Layer', label: 'Group Layers', keys: ['Mod+G'] },
  { id: 'layer.ungroup', group: 'Layer', label: 'Ungroup Layers', keys: ['Mod+Shift+G'] },
  { id: 'layer.bringForward', group: 'Layer', label: 'Bring Forward', keys: ['Mod+]'] },
  { id: 'layer.sendBackward', group: 'Layer', label: 'Send Backward', keys: ['Mod+['] },
  { id: 'layer.mergeDown', group: 'Layer', label: 'Merge Down', keys: ['Mod+E'] },
  { id: 'layer.mergeVisible', group: 'Layer', label: 'Merge Visible', keys: ['Mod+Shift+E'] },
  { id: 'layer.flatten', group: 'Layer', label: 'Flatten Image', keys: [] },
  { id: 'layer.rasterizeType', group: 'Layer', label: 'Rasterize Type', keys: [] },
  { id: 'layer.rasterizeShape', group: 'Layer', label: 'Rasterize Shape', keys: [] },
  { id: 'layer.removeBackground', group: 'Layer', label: 'Remove Background', keys: [] },
  { id: 'layer.style', group: 'Layer', label: 'Layer Style › Layer Style…', keys: [] },
  { id: 'layer.styleClear', group: 'Layer', label: 'Layer Style › Clear Layer Style', keys: [] },
  { id: 'layer.clip', group: 'Layer', label: 'Create Clipping Mask', keys: ['Mod+Alt+G'] },
  { id: 'layer.unclip', group: 'Layer', label: 'Release Clipping Mask', keys: [] },
  { id: 'layer.maskRevealAll', group: 'Layer', label: 'Layer Mask › Reveal All', keys: [] },
  { id: 'layer.maskHideAll', group: 'Layer', label: 'Layer Mask › Hide All', keys: [] },
  { id: 'layer.maskRevealSelection', group: 'Layer', label: 'Layer Mask › Reveal Selection', keys: [] },
  { id: 'layer.maskHideSelection', group: 'Layer', label: 'Layer Mask › Hide Selection', keys: [] },
  { id: 'layer.maskDelete', group: 'Layer', label: 'Layer Mask › Delete', keys: [] },
  { id: 'layer.maskApply', group: 'Layer', label: 'Layer Mask › Apply', keys: [] },
  { id: 'layer.maskToggle', group: 'Layer', label: 'Layer Mask › Disable / Enable', keys: [] },
  { id: 'layer.maskLink', group: 'Layer', label: 'Layer Mask › Unlink / Link', keys: [] },
  { id: 'layer.alignLeft', group: 'Layer', label: 'Align › Left Edges', keys: [] },
  { id: 'layer.alignHCenter', group: 'Layer', label: 'Align › Horizontal Centers', keys: [] },
  { id: 'layer.alignRight', group: 'Layer', label: 'Align › Right Edges', keys: [] },
  { id: 'layer.alignTop', group: 'Layer', label: 'Align › Top Edges', keys: [] },
  { id: 'layer.alignVCenter', group: 'Layer', label: 'Align › Vertical Centers', keys: [] },
  { id: 'layer.alignBottom', group: 'Layer', label: 'Align › Bottom Edges', keys: [] },
  { id: 'layer.distributeLeft', group: 'Layer', label: 'Distribute › Left Edges', keys: [] },
  { id: 'layer.distributeHCenter', group: 'Layer', label: 'Distribute › Horizontal Centers', keys: [] },
  { id: 'layer.distributeRight', group: 'Layer', label: 'Distribute › Right Edges', keys: [] },
  { id: 'layer.distributeTop', group: 'Layer', label: 'Distribute › Top Edges', keys: [] },
  { id: 'layer.distributeVCenter', group: 'Layer', label: 'Distribute › Vertical Centers', keys: [] },
  { id: 'layer.distributeBottom', group: 'Layer', label: 'Distribute › Bottom Edges', keys: [] },
  { id: 'select.all', group: 'Select', label: 'All', keys: ['Mod+A'] },
  { id: 'select.deselect', group: 'Select', label: 'Deselect', keys: ['Mod+D'] },
  { id: 'select.reselect', group: 'Select', label: 'Reselect', keys: ['Mod+Shift+D'] },
  { id: 'select.inverse', group: 'Select', label: 'Inverse', keys: ['Mod+Shift+I'] },
  { id: 'select.colorRange', group: 'Select', label: 'Color Range…', keys: [] },
  { id: 'select.subject', group: 'Select', label: 'Subject', keys: [] },
  { id: 'select.border', group: 'Select', label: 'Modify › Border…', keys: [] },
  { id: 'select.smooth', group: 'Select', label: 'Modify › Smooth…', keys: [] },
  { id: 'select.loadSelection', group: 'Select', label: 'Load Selection…', keys: [] },
  { id: 'select.saveSelection', group: 'Select', label: 'Save Selection…', keys: [] },
  { id: 'select.expand', group: 'Select', label: 'Modify › Expand…', keys: [] },
  { id: 'select.contract', group: 'Select', label: 'Modify › Contract…', keys: [] },
  { id: 'select.feather', group: 'Select', label: 'Modify › Feather…', keys: ['Shift+F6'] },
  { id: 'filter.last', group: 'Filter', label: 'Last Filter', keys: ['Mod+Alt+F'] },
  { id: 'filter.gaussian-blur', group: 'Filter', label: 'Blur › Gaussian Blur…', keys: [] },
  { id: 'filter.box-blur', group: 'Filter', label: 'Blur › Box Blur…', keys: [] },
  { id: 'filter.motion-blur', group: 'Filter', label: 'Blur › Motion Blur…', keys: [] },
  { id: 'filter.add-noise', group: 'Filter', label: 'Noise › Add Noise…', keys: [] },
  { id: 'filter.reduce-noise', group: 'Filter', label: 'Noise › Reduce Noise…', keys: [] },
  { id: 'filter.mosaic', group: 'Filter', label: 'Pixelate › Mosaic…', keys: [] },
  { id: 'filter.vignette', group: 'Filter', label: 'Render › Vignette…', keys: [] },
  { id: 'filter.sharpen', group: 'Filter', label: 'Sharpen › Sharpen', keys: [] },
  { id: 'filter.unsharp-mask', group: 'Filter', label: 'Sharpen › Unsharp Mask…', keys: [] },
  { id: 'filter.emboss', group: 'Filter', label: 'Stylize › Emboss…', keys: [] },
  { id: 'filter.find-edges', group: 'Filter', label: 'Stylize › Find Edges', keys: [] },
  { id: 'view.zoomIn', group: 'View', label: 'Zoom In', keys: ['Mod+=', 'Mod+Shift+='] },
  { id: 'view.zoomOut', group: 'View', label: 'Zoom Out', keys: ['Mod+-'] },
  { id: 'view.fit', group: 'View', label: 'Fit on Screen', keys: ['Mod+0'] },
  { id: 'view.actualSize', group: 'View', label: '100 %', keys: ['Mod+1'] },
  { id: 'view.pixelGrid', group: 'View', label: 'Pixel Grid', keys: [] },
  { id: 'view.rulers', group: 'View', label: 'Rulers', keys: ['Mod+R'] },
  { id: 'view.grid', group: 'View', label: 'Grid', keys: ["Mod+'"] },
  { id: 'view.guides', group: 'View', label: 'Guides', keys: ['Mod+;'] },
  { id: 'view.snap', group: 'View', label: 'Snap', keys: ['Mod+Shift+;'] },
  { id: 'view.lockGuides', group: 'View', label: 'Lock Guides', keys: ['Mod+Alt+;'] },
  { id: 'view.clearGuides', group: 'View', label: 'Clear Guides', keys: [] },
  { id: 'view.newGuide', group: 'View', label: 'New Guide…', keys: [] },
  { id: 'window.moveTab', group: 'Window', label: 'Move Tab to New Window', keys: [] },
  { id: 'window.layers', group: 'Window', label: 'Layers', keys: [] },
  { id: 'window.swatches', group: 'Window', label: 'Swatches', keys: [] },
  { id: 'window.history', group: 'Window', label: 'History', keys: [] },
  { id: 'window.properties', group: 'Window', label: 'Properties', keys: [] },
  { id: 'window.histogram', group: 'Window', label: 'Histogram', keys: [] },
  { id: 'window.navigator', group: 'Window', label: 'Navigator', keys: [] },
  { id: 'window.essentials', group: 'Window', label: 'Workspace › Essentials', keys: [] },
  { id: 'window.photography', group: 'Window', label: 'Workspace › Photography', keys: [] },
  { id: 'window.resetWorkspace', group: 'Window', label: 'Workspace › Reset Workspace', keys: [] },
  { id: 'tool.move', group: 'Tools', label: 'Move', keys: ['V'] },
  { id: 'tool.marquee', group: 'Tools', label: 'Marquee (Shift: rectangle ↔ ellipse)', keys: ['M'] },
  { id: 'tool.lasso', group: 'Tools', label: 'Lasso (Shift: freehand ↔ polygonal)', keys: ['L'] },
  { id: 'tool.wand', group: 'Tools', label: 'Magic Wand', keys: ['W'] },
  { id: 'tool.crop', group: 'Tools', label: 'Crop', keys: ['C'] },
  { id: 'tool.brush', group: 'Tools', label: 'Brush (Shift: brush ↔ pencil)', keys: ['B'] },
  { id: 'tool.clone', group: 'Tools', label: 'Clone Stamp', keys: ['S'] },
  { id: 'tool.text', group: 'Tools', label: 'Type', keys: ['T'] },
  { id: 'tool.shape', group: 'Tools', label: 'Shape (again: the next shape)', keys: ['U'] },
  { id: 'tool.eraser', group: 'Tools', label: 'Eraser', keys: ['E'] },
  { id: 'tool.fill', group: 'Tools', label: 'Paint Bucket (Shift: bucket ↔ gradient)', keys: ['G'] },
  { id: 'tool.eyedropper', group: 'Tools', label: 'Eyedropper', keys: ['I'] },
  { id: 'tool.hand', group: 'Tools', label: 'Hand', keys: ['H'] },
  { id: 'tool.rotate', group: 'Tools', label: 'Rotate View', keys: ['R'] },
  { id: 'tool.zoom', group: 'Tools', label: 'Zoom', keys: ['Z'] },
  { id: 'tool.quickMask', group: 'Tools', label: 'Quick Mask', keys: ['Q'] },
  { id: 'color.swap', group: 'Tools', label: 'Swap Colors', keys: ['X'] },
  { id: 'color.reset', group: 'Tools', label: 'Default Colors', keys: ['D'] },
];

export const KEYMAP_IDS: ReadonlySet<string> = new Set<string>([...MENU_COMMANDS, ...TOOL_COMMANDS]);

/**
 * Keys that keep their meaning and cannot be given to a command: Enter and Esc (apply and cancel), Tab
 * (hide the panels), Space (the hand), arrows (nudge), [ ] (brush size and hardness), 0–9 (opacity),
 * Ctrl+Tab (the next document), and the native clipboard and quit keys.
 */
export const RESERVED_CHORDS: ReadonlySet<Chord> = new Set([
  'Enter',
  'Escape',
  'Tab',
  'Shift+Tab',
  'Space',
  ...['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].flatMap((k) => [k, `Shift+${k}`]),
  '[',
  ']',
  'Shift+[',
  'Shift+]',
  ...'0123456789'.split(''),
  'Mod+Tab',
  'Mod+Shift+Tab',
  'Mod+C',
  'Mod+V',
  'Mod+X',
  'Mod+Q',
]);

/** The command → shortcuts map in use: the defaults with the user's changes (unknown ids are ignored). */
export function effectiveKeymap(
  overrides: Readonly<Record<string, readonly Chord[]>> = {},
): Map<KeymapCommandId, readonly Chord[]> {
  const map = new Map<KeymapCommandId, readonly Chord[]>();
  for (const c of KEYMAP_COMMANDS) {
    const own = overrides[c.id];
    map.set(
      c.id,
      own ? own.filter((k) => ChordSchema.safeParse(k).success && !RESERVED_CHORDS.has(k)) : c.keys,
    );
  }
  return map;
}

/** Shortcut → command for dispatch; when two commands share one, the first in KEYMAP_COMMANDS wins. */
export function chordIndex(
  keymap: ReadonlyMap<KeymapCommandId, readonly Chord[]>,
): Map<Chord, KeymapCommandId> {
  const index = new Map<Chord, KeymapCommandId>();
  for (const [id, keys] of keymap) for (const k of keys) if (!index.has(k)) index.set(k, id);
  return index;
}

/** Shortcuts given to more than one command, with those commands. */
export function conflicts(
  keymap: ReadonlyMap<KeymapCommandId, readonly Chord[]>,
): Map<Chord, KeymapCommandId[]> {
  const users = new Map<Chord, KeymapCommandId[]>();
  for (const [id, keys] of keymap) for (const k of new Set(keys)) users.set(k, [...(users.get(k) ?? []), id]);
  return new Map([...users].filter(([, ids]) => ids.length > 1));
}

/** The settings value for a keymap: only the commands whose shortcuts differ from the defaults. */
export function keymapOverrides(
  keymap: ReadonlyMap<KeymapCommandId, readonly Chord[]>,
): Record<string, Chord[]> {
  const out: Record<string, Chord[]> = {};
  for (const c of KEYMAP_COMMANDS) {
    const keys = keymap.get(c.id) ?? [];
    if (keys.length !== c.keys.length || keys.some((k, i) => k !== c.keys[i])) out[c.id] = [...keys];
  }
  return out;
}

const CODE_KEYS: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Backquote: '`',
  Equal: '=',
  Minus: '-',
  NumpadAdd: '=',
  NumpadSubtract: '-',
  NumpadEnter: 'Enter',
};

/**
 * The chord a key press makes, or null for a lone modifier or a key the keymap does not use. Letters
 * follow the layout (e.key), so Ctrl+Z is Z on every keyboard; when Alt turns the letter into another
 * character (macOS), the physical key (e.code) decides. Digits and punctuation are physical keys, so
 * Shift does not change them.
 */
export function chordFromEvent(e: {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): Chord | null {
  let key: string | null = null;
  if (/^[a-z]$/i.test(e.key)) key = e.key.toUpperCase();
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^(Digit|Numpad)[0-9]$/.test(e.code)) key = e.code.slice(-1);
  else if (/^F([1-9]|1[0-2])$/.test(e.code)) key = e.code;
  else if (CODE_KEYS[e.code]) key = CODE_KEYS[e.code]!;
  else if (e.key === ' ' || e.code === 'Space') key = 'Space';
  else if ((NAMED as readonly string[]).includes(e.key)) key = e.key;
  if (!key) return null;
  return `${e.ctrlKey || e.metaKey ? 'Mod+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${key}`;
}

/** Electron's accelerator for a chord (shown in the menu; not registered). */
export function toAccelerator(chord: Chord): string {
  return chord.replace(/^Mod\+/, 'CmdOrCtrl+');
}

const MAC_SYMBOLS: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧' };
const KEY_NAMES: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Delete: 'Del',
};

/** How a chord reads in the UI: Ctrl+Shift+N, or ⇧⌘N on macOS. */
export function formatChord(chord: Chord, mac: boolean): string {
  const parts = chord.split('+');
  // '+' never appears as a key ('=' stands for it), so the last part is the key.
  const key = parts.pop()!;
  const name = KEY_NAMES[key] ?? key;
  if (mac) {
    const order = ['Alt', 'Shift', 'Mod'];
    return (
      parts
        .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .map((m) => MAC_SYMBOLS[m])
        .join('') + name
    );
  }
  return [...parts.map((m) => (m === 'Mod' ? 'Ctrl' : m)), name].join('+');
}
