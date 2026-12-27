# 03 — UI/UX Design: ImageEditor

| | |
| --- | --- |
| Status | Draft v0.1 |
| Last updated | 2026-09-27 |

## 1. Design principles

1. **Approachable first, powerful underneath.** The default "Essentials" workspace shows the tools and
   panels a hobbyist needs. Everything else is one menu away, never hidden behind modes.
2. **The image is the hero.** Chrome is neutral dark grey (light theme available), compact, and never
   brighter than the canvas. No coloured UI around the image, which would bias colour judgement.
3. **Familiar muscle memory.** Photoshop-compatible single-key tool shortcuts and common commands. Tool
   behaviours follow established conventions: modifier keys, options bar, layer panel semantics.
4. **Live feedback.** Every slider previews live on the canvas, and every tool shows its effect under the
   cursor before committing.
5. **Never lose work.** Autosave recovery, non-destructive defaults ("Remove background" makes a mask, not
   a deletion), and clear unsaved-state markers.

## 2. Visual language

- Design tokens shared with the other repo projects (CSS variables + Tailwind v4 theme). Brand accent:
  `--color-brand: #0CA678` (teal), used only on focus, active tool and primary buttons.
- Chrome greys (dark): `--ui-bg #1E1F22`, `--ui-panel #26282C`, `--ui-raised #2E3035`, `--ui-border #3A3D42`,
  text `#E3E5E8` / muted `#9BA1A8`. Light theme: inverse neutrals. The canvas surround defaults to `#3A3A3A`
  in both themes (user-adjustable). `color-scheme` follows the theme, so what Chromium draws itself does, too
  (scrollbars, checkboxes, lists).
- Typography: system UI font at 12–13 px in panels (dense), with tabular numbers in numeric fields.
- Icons: a custom 20 px tool icon set drawn to be distinct from Adobe's (Lucide as the base where suitable).
  Each tool icon has a tooltip with its name, shortcut and a short animated hint (optional).
- Numeric fields support scrubby sliders (drag on the label), arrow keys (±1, Shift ±10) and math
  expressions (`1920/2`).

## 3. Workspace layout

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ File  Edit  Image  Layer  Select  Filter  View  Window  Help                (native menu bar) │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ 🖌 Brush │ Size [ 45 px ▾] Hardness [ 80%] Opacity [100%] Flow [100%] Smoothing [10%] ⤿ ✎ pressure │  ← options bar (per tool)
├──┬───────────────────────────────────────────────────────────────────────┬───────────────────┤
│↖ │ [ photo.jpg ● ] [ banner.iep ]                                         │ ▾ Layers           │
│⬚ │ ┌──────────────── ruler ───────────────────────────────────────────┐ │ Normal ▾  Op 100% │
│ↆ │ │                                                                  │ │ 🔒⬚ ✎ ✥            │
│🪄│ │                                                                  │ │ 👁 [T] Sale 50%     │
│⌗ │ │                    (canvas, checkerboard for                     │ │ 👁 [◐] Levels 1 [▭] │
│✎ │ │                     transparency, 60 fps pan/zoom)               │ │ 👁 [🖼] Product [▭]  │
│🩹│ │                                                                  │ │ 👁 [🖼] Background 🔒│
│⌫ │ │                                                                  │ │ [fx][▭][◐][📁][＋][🗑]│
│🪣│ │                                                                  │ ├───────────────────┤
│▦ │ └──────────────────────────────────────────────────────────────────┘ │ ▸ Properties       │
│T │                                                                        │ ▸ Adjustments      │
│▭ │                                                                        │ ▸ History          │
│✋│                                                                        │ ▸ Color / Swatches │
│🔍│                                                                        │ ▸ Navigator        │
│■□│                                                                        │                   │
├──┴───────────────────────────────────────────────────────────────────────┴───────────────────┤
│ 66.7% │ 6000 × 4000 px · 300 ppi · sRGB │ X 2310 Y 1184 │ #A4C2E1 │ Mem 1.2 / 4 GB │ GPU ✓  │  ← status bar
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Toolbar** (left): single column, tool groups with a flyout (long-press or right-click shows the
  alternatives, as in Photoshop). Foreground/background swatches at the bottom.
- **Options bar** (top): contextual for the active tool. Always shows "Reset tool".
- **Panels** (right): collapsible sections that can be reordered by drag and resized. They can be undocked
  into floating palettes (M4): ⧉ on the header or drag the header off the dock; move a palette by its
  header (Alt+arrows), resize it by its corner, dock it with ⇥ or by dropping it on the dock. Workspaces: Essentials (Layers, Properties, History, Color) and Photography
  (+ Histogram, Navigator, Adjustments).
- **Document tabs:** an unsaved-changes dot. Middle-click closes. A tab can be dragged out into a new window.
- **Welcome screen** (no documents open): New, Open, recent files as a thumbnail grid, a few "Try this"
  quick starts (Remove a background, Resize for Instagram, Batch resize a folder).

## 4. Tools (v1)

| Group | Tools (shortcut) | Milestone |
| --- | --- | --- |
| Move/select | Move (V), Rectangular/Elliptical marquee (M), Lasso/Polygonal lasso (L), Magic wand / Select subject (W) | M1 (Move), M2 |
| Crop | Crop (C) | M1 |
| Measure | Eyedropper (I) | M1 |
| Retouch | Clone stamp (S) | M3 |
| Paint | Brush / Pencil (B), Eraser (E), Paint bucket / Gradient (G) | M1 (B, E), M3 (G) |
| Type & shape | Text (T), Shapes: rectangle, ellipse, line, polygon (U) | M3 |
| Navigate | Hand (H, or hold Space), Zoom (Z), Rotate view (R) | M1 (H, Z), M4 (R) |

### Cursor conventions

- Painting tools: the brush outline at the actual size (with a crosshair when the brush is < 4 screen px).
  Caps Lock switches to a precise crosshair.
- Alt with painting tools shows the eyedropper cursor. Ctrl/⌘ temporarily switches to the Move tool.
- On-canvas resize: Alt+right-drag (Win/Linux) or Ctrl+Option-drag (macOS) resizes the brush horizontally
  and changes hardness vertically.

## 5. Key interactions

### 5.1 Layers panel

- Rows: visibility eye, thumbnail (raster/adjustment icon/"T"/shape), mask thumbnail (click to target the
  mask; Alt-click to view it), name (double-click to rename), lock and link badges.
- Drag to reorder or to move into and out of groups. Alt-drag duplicates. Right-click opens a context menu
  with all layer commands.
- Blend mode dropdown: hovering an item previews it live on the canvas (throttled).
- The bottom bar buttons: styles, add mask, new adjustment (menu), new group, new layer, delete.

### 5.2 Adjustments

- Adding an adjustment creates an adjustment layer above the active layer (default). Holding Alt when
  choosing applies it destructively instead (Image → Adjustments menu does the same).
- The Properties panel shows the controls: Levels histogram with black/grey/white input sliders and output
  sliders, and a Curves editor (click to add points, drag off to remove, per-channel tabs, preset dropdown).
  "Auto" button. The eye toggles before/after.
- *As built (M2 slice 4a):* Properties is a dock panel below Layers, in both presets. Each adjustment
  has its sliders with number fields and a Reset button. Levels and Curves have a channel menu (no
  histogram, Auto or presets yet; those come in 4c). Curves is an SVG graph: click to add a point
  (up to 16), drag to move it, drag it off the graph or double-click it to remove it. The layer's eye in
  Layers is the before/after toggle. Painting on an adjustment layer always paints its mask.

### 5.3 Filters

- A modal dialog with a zoomable preview thumbnail, live on-canvas preview (checkbox), and numeric
  fields plus sliders. Enter to apply, Esc to cancel. Applied to the selection if one exists.

### 5.4 Transform

- Ctrl/⌘+T shows 8 handles plus a rotation zone outside the corners and a reference point. Shift toggles
  proportional scaling (proportional is the default, as in modern Photoshop). Alt scales from the centre.
- The options bar shows X/Y/W/H/angle/skew fields and Commit (Enter) / Cancel (Esc).

### 5.5 Crop

- Handles, ratio presets, a rule-of-thirds overlay while dragging, the straighten tool, and "Delete cropped
  pixels" (off = keep hidden pixels in layers). Enter commits.

### 5.6 Text

- Click for point text, drag for a paragraph box. Editing happens in place. The options bar has font
  (searchable list with live previews), style, size, colour, alignment and letter spacing. Esc or clicking
  outside commits. Double-clicking the layer thumbnail selects all its text.
- *As built (M3 slice 3a):* clicking a text layer with the Type tool opens it with all its text selected.
  The font field is a searchable list of the installed families, each in its own face (slice 3b).
  Colour, weight and size apply to the selected characters while typing, otherwise to the whole layer;
  the other styles are the layer's.

### 5.7 AI tools

- **Layer → Remove background** (and a button in Properties for raster layers). The first use shows a
  consent dialog: "Download the AI model (≈ N MB)? It runs on your computer. Images never leave your
  device." Progress is inline. The result is a mask plus a toast: "Background hidden with a mask. Paint
  on the mask to refine."
- **Select → Subject**: same model, produces a selection.

### 5.8 Export dialog ("Export As")

- Left: a large before/after preview at 100 % with pan. Right: format, quality, resize (W/H/%),
  metadata (Keep / Remove location / Remove all), colour profile (embed sRGB ✓), transparency
  (matte colour for JPEG), estimated file size (updated live, debounced).

### 5.9 Batch window

- A three-step layout: **1. Inputs** (drop files/folders, list with thumbnails and counts) → **2. Actions**
  (an ordered, reorderable list of action cards with settings) → **3. Output** (folder, naming pattern,
  overwrite policy). Run → per-file progress list plus a summary. Save as preset.

### 5.10 Gradient editor

- "Edit Gradient…" in the Gradient tool's options opens it with the colours in use (FR-PNT-04).
- The bar shows the gradient as it is painted, with one marker per colour stop. Click below the bar to add a stop
  with the colour that the gradient has there. Drag a marker to move it.
- Every marker is a slider for the keyboard: arrow keys move it by 1 %, with Shift by 10 %, Home and End to the ends,
  Delete removes it. Two stops always stay.
- Colour, position and opacity of the chosen stop also have fields, and "Add Stop" and "Remove Stop" do the rest.
- Save needs a name. It keeps the gradient for all documents and chooses it for the tool. "Colours" lists the saved
  gradients after the built-in ones, and "Delete Gradient" removes the one in use.

## 6. Keyboard shortcuts

Defaults follow Photoshop where applicable. Ctrl = ⌘ on macOS, Alt = ⌥.

| Action | Shortcut |
| --- | --- |
| New / Open / Save / Save As | Ctrl+N / Ctrl+O / Ctrl+S / Ctrl+Shift+S |
| Export As / Quick Export | Ctrl+Alt+Shift+W / Ctrl+Alt+Shift+' |
| Undo / Redo / Step history | Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y on Windows) / Ctrl+Alt+Z |
| Cut / Copy / Copy merged / Paste | Ctrl+X / Ctrl+C / Ctrl+Shift+C / Ctrl+V |
| Free transform | Ctrl+T |
| Deselect / Reselect / Inverse / Select all | Ctrl+D / Ctrl+Shift+D / Ctrl+Shift+I / Ctrl+A |
| New layer / Duplicate (layer via copy) / Group / Merge down | Ctrl+Shift+N / Ctrl+J / Ctrl+G / Ctrl+E |
| Levels / Curves / Hue-Sat / Invert | Ctrl+L / Ctrl+M / Ctrl+U / Ctrl+I |
| Image size / Canvas size | Ctrl+Alt+I / Ctrl+Alt+C |
| Tools: Move / Crop / Brush ↔ Pencil / Eraser / Eyedropper / Hand / Rotate view / Zoom | V / C / B (Shift+B switches) / E / I / H / R / Z |
| Rotate view: back upright | Esc (or Reset View in the options bar) |
| Crop: commit / reset the box | Enter / Esc |
| Close document / next / previous tab | Ctrl+W / Ctrl+Tab / Ctrl+Shift+Tab |
| Nudge the layer with the Move tool (Shift = 10 px) | Arrow keys |
| Brush size − / + / Hardness − / + | [ / ] / Shift+[ / Shift+] |
| Opacity presets for painting tools | 1…0 (10 %…100 %) |
| Default colours / Swap | D / X |
| Quick mask | Q |
| Zoom in / out / Fit / 100 % | Ctrl+= / Ctrl+- / Ctrl+0 / Ctrl+1 |
| Temporary hand / zoom | Space / Ctrl+Space |
| Toggle panels (hide UI) | Tab |
| Command palette (search every command) | Ctrl+K (our addition, helps discoverability) |

Shortcuts are defined in one keymap file (`shared/keymap.ts`). Preferences › Keyboard (M4) changes
them: search, add a shortcut by pressing it, remove one, reset one or all. A shortcut another command
already has is offered to move to the new one; the keys above that keep their meaning (Enter, Esc, Tab,
Space, arrows, [ ], 0–9) cannot be given to a command. The menus show the shortcuts in use.

## 7. Accessibility

- All menus, panels and dialogs are keyboard-operable, with visible focus and screen-reader labels. Layers
  panel: `role="tree"` with `aria-level`, `aria-selected`, and announced names such as
  "Layer 'Product', visible, opacity 100 percent, has mask".
  *As built (M5 slice 1, NFR-UX-01):* the Layers panel is a `treegrid` (rows with `aria-level`,
  `aria-selected`, `aria-expanded` for groups; one cell holds the row's buttons). The document tabs are a
  tablist of tabs only: Delete or Ctrl+W closes the focused tab (each ✕ is for the pointer). Every target
  is at least 24 × 24 px (WCAG 2.5.8): buttons, the colour wells (a 2 × 2 grid), swatches, the layer row
  controls. The brand colour is #087f5b, so white text on it has 5:1 contrast. Toggle buttons are named by
  their visible label and what they do. `e2e/a11y.spec.ts` runs axe-core (ADR-0012) over every window,
  options bar and dialog and fails on any WCAG 2.2 A/AA violation.
- The canvas has `role="img"` with a live-updated description (document size, active layer, selection
  bounds, tool). Keyboard alternatives to pointer-only actions: nudge with arrows, numeric transform
  fields, "Select → All/None", crop by numeric entry.
- A command palette makes every command discoverable without a pointer.
- Colour pickers show hex/RGB values as text. Contrast of UI chrome meets 4.5:1.
- Honour `prefers-reduced-motion` (no animated marching ants: use a static dashed outline) and `forced-colors`.
- An interface scale setting (90–150 %) on top of the OS scaling.

## 8. States & feedback

| Situation | Treatment |
| --- | --- |
| Long operation (> 300 ms) | Non-blocking progress in the status bar. Cancel where possible (filters, AI, export). |
| GPU unavailable | Welcome screen note: "Graphics acceleration is not available, so large images will be slow. A newer graphics driver may help." Not when the user turned it off. The status bar goes on saying "No graphics acceleration: slower". (Planned as a banner with a Help link; a note covers nothing, and there is no help page yet.) |
| No WebGL2 at all | A screen in place of the editor says why. If the user had turned graphics acceleration off, "Turn It On" undoes that there, because Preferences cannot be opened. macOS has no such preference: Chromium has no software WebGL there, so nothing could be drawn. |
| Memory pressure | Status bar memory meter turns amber at 80 %. Suggest reducing history. |
| Unsupported PSD features | Non-blocking notice listing what was rasterized/ignored, with "Details" |
| Recovery available | Welcome screen card: "Recover 2 unsaved documents" with thumbnails |
| Empty states | Layers panel with no document: short hint text. History: "Your edits will appear here." |

## 9. Design deliverables

| Deliverable | When |
| --- | --- |
| Wireframes (this doc) | M0 ✅ |
| Figma: tokens, tool icon set, panel components, key dialogs (New, Export, Levels, Curves, Batch) | M0–M1 |
| Storybook for UI components (+ a11y addon) | M1 onward |
| App icon set + `.iep` document icon | Before first release |
