# 10 — Roadmap: ImageEditor

| | |
| --- | --- |
| Status | Draft v0.1 |
| Last updated | 2026-09-27 |

Estimates assume one full-time developer. The engine (M0–M1) is the riskiest part, so it comes first as a
vertical slice. Recalibrate after M1.

| Milestone | Theme | Est. |
| --- | --- | --- |
| M0 | Foundations & engine spike | 3 wks |
| M1 | Core editor MVP: open/save/export, layers, brush/eraser, crop/resize, undo | 6–8 wks |
| M2 | Selections, masks, transforms, adjustments & filters | 6–8 wks |
| M3 | Text, shapes, fill/gradient/clone, layer styles, PSD | 6 wks |
| M4 | Batch processing + on-device AI + customisation | 5 wks |
| M5 | Hardening, accessibility, i18n, v1.0 | 4 wks |

## M0 — Foundations & engine spike

- [x] Documentation set (this folder)
- [x] Rename `image-resizer` → `image-editor`. Retire the legacy code (git history keeps it).
- [x] Scaffold `app/` (Electron 44, electron-vite 5, React 19, TS 6). `app://` protocol with COOP/COEP
      (`crossOriginIsolated`) and CSP. Security baseline. codec-host utilityProcess with sharp, streaming
      pixels to the renderer over a direct MessagePort. zod-validated IPC router.
- [x] **Engine vertical slice:** immutable sparse tiles → WebGL2 compositor (Normal blend, layer opacity,
      mipmapped tile textures) → viewport pan/zoom → round brush and eraser with a tiled RGBA16F stroke
      buffer → exact CPU commit → `PaintTiles` command → undo/redo/history panel. Also layers
      (add/delete/visibility/opacity) and open/new document.
- [x] Spike measurements recorded in ADR-0003 follow-ups (software GL). Real-GPU numbers pending on the matrix.
- [x] CI (`image-editor-ci.yml`): check (unit + GPU conformance in headless Chromium) and e2e (built +
      packaged app) on Linux, Windows and macOS. All 4 journeys green on all 6 targets (image-editor-ci
      run 36366432344, 2026-09-28).

**Exit:** on all 3 OSes you can open a JPEG, paint on a new layer at 60 fps, and undo, with the spike numbers
meeting the NFR-PERF-02/03 budgets or a documented plan to meet them. ✅ **Met on 2026-09-28.** Brush
latency p95 on CI runners: Linux 12.2/12.3 ms and Windows 9.2/8.6 ms (SwiftShader), macOS 25.9/19.2 ms
(paravirtual Metal VM) (dev/packaged). The macOS VM and the full NFR-PERF-02/03 workloads (200 px brush on
6000×4000, pan/zoom on 24 MP × 20 layers) move to the `pnpm bench` harness and the release hardware matrix in
M1 (ADR-0003 follow-ups).

## M1 — Core editor MVP

FR-DOC-01..06, 09..12 · FR-NAV-01, 02, 06 · FR-LAY-01 (raster/group), 02, 03 (Normal + 8 common modes), 06 ·
FR-TRF-01..03, 07 · FR-PNT-01, 02, 06, 07 · FR-HIS-01, 02 · FR-GEN-01..05, 07, 08

Progress (built in vertical slices, each E2E-tested on 3 OSes):

- [x] **Slice 1 — files:** `.iep` save/open (FR-DOC-04) with the v1 golden fixture; Export As with live size
      estimate and before/after preview, all 7 formats, resize on export (FR-DOC-05); Quick Export PNG
      (FR-DOC-06); metadata policy for JPEG/PNG (FR-DOC-09); unsaved-changes guard on close/quit/open/new
      and Revert (FR-DOC-11); BMP open (built-in codec); native File/Edit/View menu.
- [x] Slice 2 — layers: groups (pass-through and isolated), duplicate, rename, reorder by drag, show/hide,
      locks (all/pixels/transparency; position is enforced by the Move tool in slice 3), merge down, merge
      visible, flatten; opacity and fill; Normal + 8 blend modes (Darken, Multiply, Lighten, Screen, Overlay,
      Soft Light, Hard Light, Difference — the most used; the other 9 of FR-LAY-03 arrive in M2 and render as
      Normal until then); live thumbnails. "Rasterize" applies to text/shape layers and arrives with them (M3).
- [x] Slice 3 — painting: brush options (tip presets Round/Chalk/Charcoal/Sponge, size, hardness, opacity,
      flow, spacing, pulled-string smoothing, pen pressure → size/opacity) (FR-PNT-01); pencil, and the eraser
      in brush or pencil mode, painting the background colour on transparency-locked layers (FR-PNT-02);
      eyedropper with point/3×3/5×5 and current/all layers, Alt from the brush or pencil (FR-PNT-06); colour
      picker (HSB/RGB/hex), foreground/background swatches, X, D, recent colours, Swatches panel (FR-PNT-07);
      Move tool with auto-select (layer/group), align to the canvas, arrow-key nudges, the position lock and
      Ctrl as a temporary Move tool; pixels moved off the canvas are kept (FR-TRF-07). **Distribute** needs
      several selected layers, so it arrives with multi-selection (FR-LAY-08, M2). Swatches are stored per
      user in local storage until Preferences (slice 6). E2E green on Linux, Windows and macOS (dev and
      packaged; image-editor-ci run 38247201219, 2026-10-12).
- [x] Slice 4 — transforms: Crop tool (C) with ratio presets, numeric X/Y/W/H, rule-of-thirds while
      dragging, Straighten (draw a line: rotate + crop to the largest clean rectangle, one undo step) and
      "Delete cropped pixels" (FR-TRF-01); Image Size with bicubic/bilinear/nearest/Lanczos and constrained
      proportions, Canvas Size with a 3×3 anchor (FR-TRF-02); rotate 90°/180° (bit-exact) and arbitrary
      angles (bicubic, the canvas grows), flip horizontal/vertical (FR-TRF-03); Image menu and Ctrl+Alt+I /
      Ctrl+Alt+C. Resampling runs on the CPU in the ops worker; the GPU path of docs/02 §5.6 is a later
      optimisation. E2E green on Linux, Windows and macOS (image-editor-ci run 38276056672, 2026-10-12).
- [x] Slice 5 — navigation and history: zoom 1–6400 % with Photoshop's Zoom In/Out steps and a typed zoom in
      the status bar, pixel grid at ≥ 800 % (View › Pixel Grid) (FR-NAV-01); scrollbars (FR-NAV-02); status
      bar with colour under the cursor, a memory meter (amber at 80 %) and job progress (FR-NAV-06); history
      limit 20–1000 steps in the engine (its control arrives with Preferences, slice 6), Ctrl+Alt+Z step
      backward (FR-HIS-01); snapshots, including an automatic one of the document as opened; restoring is an
      undoable step; snapshots last for the session and are not saved in `.iep` (FR-HIS-02). T-HIS-01 covers
      every command kind. E2E green on Linux, Windows and macOS (image-editor-ci run 38310262376,
      2026-10-13).
- [x] Slice 6 — app shell, in parts:
  - [x] 6.1 Preferences (Ctrl+, / ⌘,): theme light/dark/system, interface scale, canvas surround, painting
        cursor, history steps, memory budget (automatic = a quarter of RAM, 1–8 GB), GPU off (FR-GEN-02/04).
        Settings store in main (docs/05 §3). E2E launches now use a fresh profile each.
  - [x] 6.2 Recent files (Welcome grid with thumbnails, File › Open Recent, OS recent documents) and the
        full New document form with presets, saved presets, resolution and background (FR-GEN-08,
        FR-DOC-01/02). E2E green on 3 OSes (run 38314544932).
  - [x] 6.3 Clipboard: Paste as a new layer (centred in view) or a new document when none is open; Paste
        as New Document; Copy (active layer) and Copy Merged as PNG with transparency (FR-DOC-02/12).
        Decoding and encoding run in the file worker (Chromium, sandboxed); main never touches clipboard
        pixels. Cut and copying a selection arrive with selections (M2). E2E green on 3 OSes (run 38614784061).
  - [x] 6.4 Autosave recovery: a project snapshot every 2 minutes (Preferences › Files: 1–10 or off) while a
        document has unsaved changes, discarded when it is saved, replaced or closed; after a crash the
        Welcome screen offers Recover / Discard; a recovered document stays unsaved until saved (FR-DOC-10,
        T-REC-01 in E2E with a real SIGKILL). E2E green on 3 OSes (run 38615698011).
  - [x] 6.5 Document tabs (FR-DOC-03): open, new and paste add a tab (opening an open file switches to it);
        each tab keeps its history, snapshots and view; Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+W, middle-click; the
        window's close asks about each tab with unsaved changes; autosave covers every dirty tab; new
        documents are numbered (Untitled-1, -2…). E2E green on 3 OSes (run 38618226424).
  - [x] 6.5b A tab moves to its own window by dragging it out of the window or with Window › Move Tab to
        New Window (FR-DOC-03): main manages several windows (a close guard each, menu commands to the
        focused one), the document travels as `.iep` bytes with its file, id and unsaved state; undo history
        stays behind. E2E green on 3 OSes (run 38622991684).
  - [x] 6.6 Auto-update and opt-in crash reports (FR-GEN-05/07): electron-updater checks 10 s after
        start and every 4 h, downloads in the background and installs at the next quit; the banner's
        Restart Now is refused while any window has unsaved changes; Help › Check for Updates; Stable/Beta
        channel (docs/08 §3). Crash reports are opt-in (Preferences › Privacy), scrubbed of paths, file
        names and user data, sent as Sentry envelopes to a build-time DSN, without minidumps (ADR-0009).
        Updates come from this repo's `image-editor-v*` releases, found through the GitHub API (ADR-0010).
        E2E covers the update flow with a scripted feed and the crash reports with a local ingest server.
        The release workflow, code signing and the DSN secret remain for the M1 exit. E2E green on 3 OSes
        (run 44807850616).
  - [x] 6.7 Panel dock and workspaces (FR-GEN-01): collapsible panels, reorder by dragging a header or
        Alt+↑/↓, resize between panels and the dock's width, show/hide from the Window menu, Essentials and
        Photography presets, Reset Workspace, Tab hides the interface (from the canvas only, so keyboard
        focus still moves); the layout is saved in settings. Photography gains Histogram, Navigator and
        Adjustments with those panels (M2); floating panels are M4. E2E green on 3 OSes (run 38620435825).

**Exit:** journeys 1–2 (minus adjustments) pass E2E on 3 OSes. T-HIS-01, T-GPU-01, T-IO-01..04, T-REC-01
green. Signed installers with auto-update. 10 testers use it for a week with no data loss.

M1 exit status:

- [x] Journeys 1–2 without the later-milestone steps (text: M3, adjustments: M2), end to end with the
      exported file checked: `e2e/journeys.spec.ts`. Green on 3 OSes, dev and packaged (run 44811768362).
- [x] Critical tests in CI: T-HIS-01 (`history.test.ts`), T-GPU-01 (context loss in `gpu.gpu.test.ts`),
      T-IO-01 (`decode.test.ts`, `exif.test.ts`), T-IO-02 (`encode.test.ts`, `files.spec.ts`), T-IO-03
      (`iep.test.ts` with the v1 golden fixture), T-IO-04 (`atomic-write.test.ts`, new), T-REC-01
      (`recovery.spec.ts`). Green in the same run.
- [x] Auto-update in the app (slice 6.6).
- [x] Release workflow (docs/08 §3.1): signed, draft-first releases with update manifests. The unsigned
      dry run builds, checks and smoke-tests every installer on 3 OSes (run 44811768359).
- [ ] **Maintainer:** signing certificates and the secrets in docs/08 §3.1, the crash-report project and
      its DSN, then a first tagged release, and an update from it to a second one on each OS (docs/07 §8).
- [ ] **Maintainer:** 10 testers use it for a week with no data loss.

## M2 — Selections, masks, transforms, adjustments & filters

FR-SEL-01..06 · FR-LAY-03 (all modes), 04, 05, 08 · FR-TRF-04, 06 · FR-ADJ-01..03 · FR-FLT-01 ·
FR-NAV-04, 05 · FR-HIS-03

**Exit:** T-BLD-01, T-SEL-01, T-TRF-01, T-HIS-02 green. The full golden set is baselined. NFR-PERF-04/05 met on the matrix.

Progress (vertical slices, each E2E-tested on 3 OSes):

- [x] Slice 1 — selections (FR-SEL-01..06), in parts:
  - [x] 1a Selection model (8-bit mask tiles, shared full tiles, never off the canvas), Rectangular and
        Elliptical Marquee (M, Shift+M) with new/add/subtract/intersect (options bar, Shift/Alt at
        mouse-down), Shift to constrain and Alt from the centre, fixed ratio and fixed size, ellipse
        anti-aliasing; Select › All / Deselect / Reselect / Inverse; marching ants (still with reduced
        motion); painting and erasing reach only selected pixels, in proportion to their coverage (GPU
        preview and CPU commit agree); Edit › Clear (Delete). Canvas changes drop the selection (undo
        restores it). The selection is not yet saved in `.iep`, recovery snapshots or a moved tab. E2E green
        on 3 OSes (run 44815064333).
  - [x] 1b Lasso and Polygonal Lasso (L, Shift+L: freehand closes on release; polygon by clicks, closed
        with Enter, a double-click or a click on the first point; Esc cancels, Backspace removes the last
        point; anti-aliased edges) and Magic Wand (W) in the ops worker: tolerance 0–255 compared on
        premultiplied colour (all transparent pixels match each other), contiguous (scanline flood fill)
        or not, anti-alias, active layer or all layers (T-SEL-01). Every selection tool takes the four modes. E2E
        green on 3 OSes (run 44817086962).
  - [x] 1c Select › Modify in the ops worker, linear in pixels at any radius: Feather (Shift+F6, three-box
        Gaussian), Expand / Contract (exact Euclidean distance transform; the canvas edge counts as
        unselected), Border (a soft band), Smooth (majority vote); Select › Color Range (basic: closeness to
        the foreground colour with a fuzziness falloff, one layer or all); Copy / Copy Merged / Cut take only
        the selection (the file worker masks the composite); Image › Crop to the selection; T-HIS-01 includes
        selections. E2E green on 3 OSes (run 44844627006).
  - [x] 1d The selection is saved in `.iep` (`document.selection` → one-channel `selection/tiles.bin`;
        optional and additive, so no version bump; a missing or damaged entry only loses the selection),
        and so it also survives recovery snapshots and a tab moved to its own window. Quick Mask (Q) moves
        to slice 2: it paints into a mask exactly like layer masks do. E2E green on 3 OSes (run
        44845151962).
- [x] Slice 2 — layer masks and clipping masks (FR-LAY-04/05), Quick Mask (FR-SEL-06), multi-layer
      selection (FR-LAY-08), in parts:
  - [x] 2a Layer masks on raster layers: Layer › Layer Mask › Reveal All / Hide All / Reveal Selection /
        Hide Selection (and the panel's Add layer mask button), Delete, Apply (baked into the pixels'
        alpha), Disable / Enable (Shift-click the thumbnail), Link / Unlink; click the mask thumbnail to
        paint it (the brush and pencil paint the foreground colour's grey, the eraser the background's;
        the selection clips it); Ctrl+I inverts it. Stored as RGBA tiles with coverage in alpha, so moves,
        crops, rotations, flips and resampling transform masks with their layers; saved in `.iep` as
        one-channel `masks/<n>/tiles.bin`. GPU preview and CPU commit agree (conformance tests). Masks on
        groups, Alt-click to view the mask, and density/feather properties are later. E2E green on 3 OSes (run
        44847650443).
  - [x] 2b Clipping masks (FR-LAY-05): Layer › Create / Release Clipping Mask (Ctrl+Alt+G); a clipped layer
        shows only where the nearest unclipped layer below it in the same group has pixels (its alpha × its
        mask × its opacity), several layers can share one base, and a hidden base hides them. As built this
        multiplies each clipped layer by the base on its own, which matches Photoshop wherever the base is
        opaque; Photoshop's isolated clipping group (base opacity and mode applied to the whole group) needs
        source-atop blend modes in `blend.glsl`/`blend.ts`, a golden-image area, and is a follow-up. Groups
        as bases clip nothing yet. E2E green on 3 OSes (run 44848140590).
  - [x] 2b′ Quick Mask (Q, the toolbar's ◩): the unselected area shows under 50 % red instead of marching
        ants, and the brush, pencil and eraser paint the selection itself (white selects, black deselects,
        greys in between); each stroke is one selection step in History, so leaving Quick Mask needs no
        conversion. With no selection everything counts as selected. GPU overlay and CPU commit agree. E2E
        green on 3 OSes (run 44848795338).
  - [x] 2c Several layers at once (FR-LAY-08): Ctrl/⌘-click toggles a layer in the selection and Shift-click
        selects a range in the Layers panel; the Move tool, arrow-key nudges, Layer › Align (to each other
        with several, to the canvas with one), Layer › Distribute (three or more: the outer two stay), Group
        (Ctrl+G) and Delete act on all of them, each as one undo step. A group and a layer inside it never
        both act. The layer selection is UI state, like the active layer. E2E green on 3 OSes (run
        44849927215).
- [x] Slice 3 — free transform of a layer or selection, trim / reveal all (FR-TRF-04/06), T-TRF-01
  - [x] 3a Free Transform of layers (Ctrl+T): the active layer or every selected layer (linked masks too)
        gets a box with 8 handles. Drag inside to move, a corner to scale in proportion (Shift: free, Alt:
        from the centre; docs/03 §5.4), an edge to stretch, outside to rotate (Shift: 15° steps), Ctrl+edge
        to skew; arrows nudge the box. The options bar shows centre X/Y,
        W/H %, angle and skew, Flip H/V, Cancel (Esc) and Apply (Enter). The preview runs on the GPU and the
        commit runs in the ops worker as one undo step. Edit › Transform › Rotate 180°/90° and Flip
        Horizontal/Vertical apply at once, bit-exact. T-TRF-01 (affine half) is covered by unit and GPU tests.
        E2E green on 3 OSes (run 44884832669).
  - [x] 3b Transforming a selection: with a selection, Ctrl+T (and Edit › Transform) move only the selected
        pixels of the active or selected layers. They are lifted off (a soft edge splits each pixel by its
        coverage), drawn through the matrix in a preview-only copy of the document, and put back over what
        stayed (source-over) on Apply. The selection moves with them, and undo restores both. Layer masks
        stay where they are. Preview and commit agree to ±1/255 (GPU test). E2E green on 3 OSes (run
        44884832669).
  - [x] 3c Image › Trim… crops away edges that are transparent, or the colour of the top-left or bottom-right
        pixel of the composite, on the chosen sides (the ops worker finds them; pixels outside are deleted).
        Image › Reveal All grows the canvas to show every layer's pixels outside it. Each is one undo step.
        E2E green on 3 OSes (run 44884835490).
- [x] Slice 4 — adjustments as layers and commands, auto tone/contrast/colour, Histogram panel
      (FR-ADJ-01..03), NFR-PERF-04
  - [x] 4a Adjustment layers: all 12 kinds of FR-ADJ-01 (Brightness/Contrast, Levels, Curves, Exposure,
        Vibrance, Hue/Saturation with Colorize, Color Balance, Black & White with Tint, Photo Filter, Invert,
        Posterize, Threshold) from Layer › New Adjustment Layer or the Layers panel's ◑ button. The new
        Properties panel changes them live, and a slider drag is one undo step. They carry a mask (the
        selection, if any, else reveal-all) that the brush paints, plus opacity, blend mode and clipping.
        They are saved in `.iep` (docs/05 schema, range-checked), merge down, duplicate, and follow
        crop/resize/rotate. The GPU pass (`adjust.frag`) matches the CPU reference (`ops/adjust.ts`) within
        ±2/255 for every kind. E2E green on 3 OSes (run 44937126939).
  - [x] 4b Image › Adjustments as destructive commands: a dialog with the Properties controls previews on
        the canvas (Preview toggles it), and OK replaces the active layer's pixels in the ops worker, within
        the selection by its coverage, as one undo step. Ctrl+L Levels, Ctrl+M Curves, Ctrl+U Hue/Saturation,
        Ctrl+B Color Balance, Ctrl+Alt+Shift+B Black & White; Ctrl+I inverts at once. Alt-choosing in the ◑
        menu applies the adjustment instead of adding a layer (docs/03 §5.2). Minimize moves to
        Ctrl/⌘+Alt+M, so Ctrl/⌘+M is Curves. E2E green on 3 OSes (run 44938357278).
  - [x] 4c Image › Auto Tone (Shift+Ctrl+L), Auto Contrast (Alt+Shift+Ctrl+L) and Auto Color (Shift+Ctrl+B)
        compute Levels from the active layer's histogram (within the selection) and apply it as one step
        (FR-ADJ-02). Auto Tone stretches each channel, Auto Contrast all together, and Auto Color also meets
        the channels' midtones; all clip 0.1 %. The Histogram panel (Window › Histogram; on top in
        Photography) shows RGB, luminosity or one channel of the image or the selected layer, with mean,
        std dev, median and pixel count, recomputed in the ops worker after each change (FR-ADJ-03). Levels
        shows the histogram behind its sliders and has an Auto button. NFR-PERF-04: an `adjust-latency`
        measure (change → frame) is recorded by E2E on a 24 MP document. Locally the p95 is 14–22 ms on
        Intel Iris Xe (≥ 45 fps). E2E green on 3 OSes (run 44940099057).
- [ ] Slice 5 — filters with live preview, respecting the selection (FR-FLT-01), NFR-PERF-05, journey 4
  - [x] 5a The filter framework and the blur and sharpen family: Filter › Blur › Gaussian Blur… and Box
        Blur…, Filter › Sharpen › Sharpen and Unsharp Mask…, and Filter › Last Filter (Ctrl+Alt+F). A dialog
        previews on the tiles in view (Preview toggles it), and OK applies to the active layer, within the
        selection by its coverage, as one undo step. Canvas edges repeat, blurs work in premultiplied alpha,
        and transparency lock keeps alpha. Journey 4 (marquee → feather → Gaussian blur inside the
        selection) is E2E-tested. NFR-PERF-05 is measured by E2E: Gaussian r = 50 on 24 MP takes 1.2 s on a
        4-core laptop, on the CPU (worker pool). That is not yet under 1 s; see 5c.
        E2E green on 3 OSes (run 44944116530).
  - [x] 5b The rest of FR-FLT-01: Filter › Blur › Motion Blur…, Noise › Add Noise… (uniform or Gaussian,
        monochromatic; deterministic, so the preview is the result) and Reduce Noise… (a median, by Huang's
        sliding histogram), Pixelate › Mosaic… (canvas-aligned cells), Stylize › Emboss… and Find Edges
        (Sobel), and Render › Vignette…. They share 5a's dialog, preview, selection and worker pool, through a
        window-per-tile driver (`ops/window-filters.ts`). E2E green on 3 OSes (run 44944120863).
  - [x] 5c NFR-PERF-05: the CPU path made faster instead of a GPU path. The vertical box stages slide in one
        pass, rows are no longer copied back after blurring, and the pool's bands travel as one transferred
        buffer each instead of cloned tiles. Gaussian r = 50 on 24 MP now takes 1.0 s (0.99–1.05 s) on the
        4-core development laptop (Intel Iris Xe class, like the slowest machine of the matrix), down from
        1.2 s. CI's shared runners take 1.2–1.3 s (macOS, 3 threads), 1.5–1.6 s (Ubuntu) and 2.3 s (Windows);
        they are not the budget's hardware (docs/07 §6). E2E green on 3 OSes (run 45140037930). Slice 5
        stays open until the release matrix confirms NFR-PERF-05; a GPU path (docs/02 §5.5) is the fallback.
- [x] Slice 6 — the other 9 blend modes (FR-LAY-03, T-BLD-01 full), the full golden set
  - As built: Dissolve, Color Burn, Color Dodge, Linear Dodge (Add), Exclusion, Hue, Saturation, Color and
        Luminosity in `blend.glsl` and `blend.ts` (W3C Compositing §10.2/§10.3), for raster layers, groups
        and adjustment layers, through masks and clipping. Dissolve's threshold is a hash of the document
        pixel, so the speckle stays put and the CPU and GPU agree exactly. T-BLD-01 covers all 18 modes ×
        opacity {0.3, 1} and a mask; five modes that amplify 8-bit rounding (Dissolve, Color Burn and Dodge,
        Hue, Saturation) are held to p99 instead of the maximum (docs/07 §3). The golden set
        (`pnpm test:golden`): three contact sheets rendered by the CPU reference (blend modes × opacity ×
        mask, 12 adjustments and 11 filters at up to 3 settings each), compared within ±2/255 on every OS in
        CI. Fill acts like Opacity for every mode; Photoshop's different Fill for Color Burn, Color Dodge,
        Linear Dodge and Difference is a follow-up. E2E and the golden set green on 3 OSes (run 45143486729).
- [x] Slice 7 — rulers, guides, snapping, grid and the Navigator panel (FR-NAV-04/05)
  - [x] 7a Rulers, guides and snapping:
        - View › Rulers (Ctrl+R) shows rulers along the top and left, in px, in, cm or % (right-click a
          ruler; saved as a preference).
        - Drag out of a ruler to make a guide. The Move tool drags a guide, and dropping it off the canvas
          deletes it. Each change is an undo step. View › New Guide…, Clear Guides, Guides (Ctrl+;) and
          Lock Guides (Ctrl+Alt+;).
        - View › Snap (Ctrl+Shift+;) makes Move-tool drags (the content's edges and centre), marquee
          corners and guides snap to guides, the canvas edges and centre, and other layers' edges, within
          8 screen px. E2E green on 3 OSes (run 44945203411).
  - [x] 7b View › Grid (Ctrl+'): gridlines every 100 px with 4 subdivisions (preferences), and snapping uses
        them when shown. The Navigator panel (Window › Navigator; on top in Photography, FR-NAV-05) shows
        the image with the part in view outlined; click or drag in it to move the view, and its slider
        zooms. The thumbnail fits the panel's size. E2E green on 3 OSes (run 45138641802).
- [x] Slice 8 — history beyond the RAM budget spills to OPFS (FR-HIS-03, T-HIS-02)
  - As built: steps beyond the memory budget keep their place in History and their tiles go to a scratch
        file in OPFS (one per window, written by a worker), oldest first. Undo and redo read them back,
        with "Reading history back…" in the status bar if that takes over 100 ms; the status bar shows how
        much history is on disk. A tile still in memory comes back as the same object. Failures never touch
        the image: a failed write drops the oldest steps as before, and a failed read removes the steps it
        made unreachable, each with a notice. Files of crashed sessions are removed at start-up; another
        window's open file is locked and kept. Details in docs/02 §4; tests in docs/07 (T-HIS-02). E2E green
        on 3 OSes (run 46059514857).

## M3 — Text, shapes, painting extras, PSD

FR-LAY-01 (text/shape), 07 · FR-TXT-01..03 · FR-PNT-03..05, 08, 10 · FR-DOC-07, 08

**Exit:** journey 5 passes. The PSD fixture corpus passes (T-IO-05). A PSD round trip opens correctly in
Photoshop/GIMP/Photopea (manual checklist).

Slices (planned at the start of M3; the ones marked ⚑ touch an "ask a human first" area in AGENTS.md and
start only after approval):

- [x] Slice 1 — painting extras: Paint Bucket and Gradient (G, Shift+G; FR-PNT-03/04)
  - [x] 1a Paint Bucket (FR-PNT-03). As built: G, and Alt-click picks a colour as with the brush. A click
        pours the foreground colour into the area the Magic Wand would select there, with the same options
        (tolerance, contiguous, anti-alias, sample all layers), within the selection by its coverage. It
        blends Normal at 100 % in straight alpha, keeps alpha when transparency is locked, and is one undo
        step. A click outside the selection fills nothing. It runs in the ops worker (`ops/fill.ts` on
        `magicWand`'s region). Filling a layer mask with the bucket is later. E2E green on 3 OSes (run 46065373546).
  - [x] 1b Gradient (FR-PNT-04). As built: Shift+G (G picks the last of Paint Bucket and Gradient), or
        the toolbar's flyout. Drag from start to end (Shift: 45° steps); the line shows while dragging. Linear,
        radial, angle, reflected and diamond; colours Foreground to Background, Foreground to Transparent,
        Black-White or Spectrum, with Reverse; any of the 18 blend modes, opacity and dither (on by default,
        a fixed per-pixel offset under half a level). Interpolation is in gamma sRGB (ADR-0004) and blending
        uses the compositor's CPU reference, within the selection, keeping alpha when transparency is locked;
        one undo step, computed in bands on the ops worker pool (`ops/gradient.ts`): a 24 MP gradient takes
        about 0.6 s on the 4-core laptop. A golden sheet covers the five types
        at three settings. Editing a gradient's stops and saving custom presets came with M5 (slice 6b). E2E
        green on 3 OSes (run 46065389156).
- [x] Slice 2 — Clone Stamp (S; FR-PNT-05), brush blend modes and "Lock transparent pixels" for every
      painting tool (FR-PNT-10)
  - [x] 2a Clone Stamp (FR-PNT-05). As built: S. Alt-click sets the source (a crosshair marks it, and during
        a stroke it shows the pixel being sampled). Then paint with the brush options (size, hardness,
        opacity, flow, tip, pressure). Aligned (on by default) keeps the offset from the first stroke after
        the Alt-click; off, each stroke starts again at the source. Samples the active layer or all layers
        as they were when the stroke began, so a stroke never clones itself. Offsets are whole pixels, so
        copies are exact. Within the selection, keeping alpha when transparency is locked; one undo step.
        The stroke is composited on the CPU as you paint (`brush/clone.ts`) and shown as a preview document.
        With this, transparency lock is respected by every painting tool (brush, pencil, eraser, bucket,
        gradient, clone). E2E green on 3 OSes (run 46066688180).
  - [x] 2b Brush blend modes (FR-PNT-10), approved. As built: the brush and pencil have a Mode (the 18
        blend modes; the eraser has none). The colour is blended with the layer's own pixel before it is laid
        down, by the W3C general formula the layers use: Cs' = (1 − αb)·Cs + αb·B(Cb, Cs), with αb taken as 1
        when transparency is locked. Dissolve paints each pixel fully or not at all with the layer mode's
        noise. The GPU preview (`layer.frag`) and the CPU commit (`brush.ts applyStroke`) agree within ±2/255
        for every mode tested, and Normal is unchanged byte for byte. The layer blend shaders and the golden
        baselines are untouched. E2E green on 3 OSes (run 46068222430).
- [x] Slice 3 ⚑ — text layers (FR-LAY-01, FR-TXT-01..03): a new layer type in `.iep` (approved)
  - [x] 3a Text layers end to end. As built: the Type tool (T). Click for point text, drag for a text box;
        type in place (the editor is the text itself, scaled with the zoom); Esc, Ctrl/⌘+Enter or a click
        outside commits, as one undo step ("Type Layer", "Edit Type Layer"); emptied text removes the
        layer. Click a text layer (or double-click its thumbnail) to edit it. The options bar sets font
        (any installed family by name), weight, italic, size, colour, alignment, letter spacing, line
        height, underline and strikethrough, for the whole layer. Chromium lays the text out (shaping,
        bidi, emoji, wrapping) and each word is painted onto tiles (`lib/text-render.ts`), so a text layer
        composites, masks and clips like pixels. Moving, crop and Canvas Size keep it text; rotate, flip and
        Image Size turn it into pixels; tools that paint, filter, adjust or transform pixels ask for
        Layer › Rasterize Type first. Saved in `.iep` per docs/05 §2 (text, transform, `cache`), validated
        with limits; a transform this version cannot edit opens as pixels, read-only. E2E green on 3 OSes
        (run 46140292251).
  - [x] 3b Per-character styling and the installed fonts (FR-TXT-02). As built: select characters while
        typing and change colour, weight or size in the options bar: only they change (spans in the editor,
        runs in the model); with nothing selected the change is the whole layer's. The editor is read back
        by each character's computed style, so any markup typing makes maps to runs, and pasting inserts
        plain text only. The font field lists the installed families (Local Font Access, which main already
        permits, docs/06), each shown in its own face, filtered as you type; where the list is not available
        it suggests common families and takes any name. E2E green on 3 OSes (run 46144116709).
  - [x] 3c FR-TXT-03. As built: Chromium shapes and orders the text in the editor and the renderer; tests
        render Arabic and emoji and type them end to end. Bidi across differently styled runs follows the
        layout, word by word. E2E green on 3 OSes (run 46144116709).
- [x] Slice 4 ⚑ — shape layers (FR-PNT-08): a new layer type in `.iep` (approved). As built: the Shape tool
      (U; again or Shift+U for the next kind): rectangle, rounded rectangle, ellipse, line (with
      arrowheads), polygon and star. Drag to draw (Shift: square, round or 45°; Alt: from the centre) and
      an outline shows the shape meanwhile. Fill (a colour or none) and stroke (colour, width, inside,
      centre or outside, solid, dashed or dotted), the radius, sides, points and inner radius. With a
      shape layer selected the options bar shows and changes its look, coalesced into one undo step
      ("Edit Shape"). The outline is SVG path data from the engine (`shape/shape.ts`), drawn by the page
      with Path2D onto tiles (`lib/shape-render.ts`). Like text layers, shapes composite as pixels; move,
      crop and Canvas Size keep them editable; rotate, flip and Image Size make them pixels; pixel tools ask
      for Layer › Rasterize Shape. Saved in `.iep` per docs/05 §2 (`shape`, `transform`, `cache`),
      validated with limits. E2E green on 3 OSes (run 46142451672).
- [x] Slice 5 ⚑ — layer styles: drop shadow, stroke, outer glow (FR-LAY-07), stored in `.iep`. As built:
      Layer › Layer Style › Layer Style… and the Layers panel's fx button open a dialog with the three
      effects (colour, blend mode, opacity; the shadow's angle, distance, spread and size; the glow's spread
      and size; the stroke's size and position outside, inside or centred). The canvas shows every change
      at once and OK makes it one undo step ("Layer Style"); Cancel leaves the layer alone. Effects follow
      the layer's alpha after its mask, are not affected by Fill, and are baked into pixels by Merge Down,
      Merge Visible, Flatten and export. Styled rows show fx; Clear Layer Style removes them. Saved as
      `styles` on raster, text and shape layers (docs/05), validated with limits. The effect shapes are
      computed on the CPU in the ops worker and composited on the GPU (docs/02 §5.2), not rendered on the GPU
      as FR-LAY-07 says. Unit, conformance (GPU vs CPU), golden (`layer-styles.png`) and E2E tests. E2E
      green on 3 OSes (run 46170410887).
- [x] Slice 6 — PSD import (FR-DOC-07) in the files worker, with a fixture corpus and fuzzing (untrusted
      input, docs/06). As built: File › Open, a file on the command line or "Open with" takes `.psd` and
      `.psb`. ag-psd 34.2.0 (MIT) parses in the file worker with no canvas (plain pixel arrays); before
      that, a bounds-checked pre-scan of the header and layer records enforces docs/06 §3 (20,000² px,
      1,000 layers, decoded bytes within the memory budget), and a parse past 60 s ends the worker. Layers,
      groups (pass-through, collapsed), visibility, opacity, fill, the 18 blend modes, clipping, locks, layer
      masks, the 12 adjustments (range-checked through the `.iep` schema), drop shadow / outer glow / stroke
      (global light, spread), resolution and guides are kept. Text stays editable when its fonts are
      installed (matched by PostScript name, then family), keeping Photoshop's rendering until it is
      edited; otherwise it opens as pixels. Smart objects, shapes, and rotated/warped/vertical text open as
      pixels; other adjustments and effects, vector masks, and masks or styles on groups are left out;
      16/32-bit, CMYK and Lab open as one 8-bit layer of the composite. One non-blocking notice lists every
      change. The document is not a project: Save asks for an `.iep`. Fixtures are synthetic
      (`test/fixtures/psd/`, generated by a script) plus hand-built headers; a fast-check fuzz test mutates
      them (300 cases per run). A 50-layer 4K file (77 MB) opens in 1.7 s on the development laptop
      (NFR-PERF-01: 5 s). Not yet: colour-profile conversion (docs/09 §3 asks for it through codec-host, a
      sensitive area; the notice names the profile instead), and fixtures made in Photoshop, GIMP and
      Photopea. E2E green on 3 OSes (run 46175565147).
- [x] Slice 7 — PSD export (FR-DOC-08), journey 5, T-IO-05. As built: File › Export as PSD… writes a copy
      (the document keeps its own file) from the file worker (`engine/io/psd-write.ts`, ag-psd): raster,
      text and group layers (pass-through, collapsed), masks (including empty Reveal All / Hide All ones),
      blend modes, opacity, fill, clipping, locks, the 12 adjustments, drop shadow / outer glow / stroke,
      resolution, guides, and the composite image. Shapes are written as pixels, and the notice says so.
      Text carries its runs (font, size, colour, weight, tracking, leading, underline, strikethrough), its
      alignment and box, and our rendering, so it looks the same until edited in Photoshop; the font is the
      one the PSD named, or one built from the family (Arial, bold → `Arial-Bold`), and CSS generic
      families (our default `sans-serif`) travel as themselves with faux bold / italic, so the app's own
      text reopens editable on any machine. T-IO-05 / NFR-QUAL-02 as round-trip tests (import → export →
      import): the tree, masks, adjustments, styles and text come back equal, and the composite within
      1/255 (PSD stores opacity as a byte, so values like 0.9 move by up to 1/510 per layer). Journey 5 in
      `e2e/journeys.spec.ts`. Not yet: an sRGB ICC profile in the file (untagged; Photoshop and others treat
      it as their working RGB) and a manual check in Photoshop, GIMP and Photopea (docs/09 §3 promise). E2E
      green on 3 OSes (run 46177567702).

M3 exit status:

- [x] Journey 5 (open PSD → edit a text layer → export PSD → reopen): `e2e/journeys.spec.ts`. Green on 3
      OSes (run 46177567702).
- [x] T-IO-05: the PSD fixture corpus and round trips (`psd.test.ts`, `psd-write.test.ts`): groups, masks,
      clipping, text and blend modes are preserved, and what is not supported is listed in the notice.
      Same run.
- [ ] **Maintainer:** a PSD round trip opened in Photoshop, GIMP and Photopea (the manual checklist,
      docs/09 §3), and files made in those apps added to `test/fixtures/psd/` with their origin.

## M4 — Batch, AI, customisation

FR-BAT-01..05 · FR-AI-01..05 · FR-SEL-07, 08 · FR-TRF-05 · FR-FLT-02 · FR-NAV-03 · FR-GEN-03 (custom keymap) ·
floating panels · offline installer variant (Q3)

**Exit:** T-AI-01, T-BAT-01 green. NFR-PERF-06 met. The model license gate passes. The model is chosen
(Q2) and recorded in ADR-0006.

Slices (planned at the start of M4). The human decided Q2 (BiRefNet lite + U²-Net small, from pinned
upstream URLs; in 1b, IS-Net replaced BiRefNet lite, which cannot run here: ADR-0006 amendment) and approved the ⚑ slices, which touch "ask a human first" areas: AI model URLs and hashes,
codec-host (batch) and the `.iep` format (selection channels).

- [x] Slice 1 ⚑ — on-device AI (FR-AI-01..05, FR-SEL-08), T-AI-01, NFR-PERF-06, in parts:
  - [x] 1a Models: the registry, downloads by main, Preferences › AI models. As built: `shared/models.ts`
        lists BiRefNet lite (onnx-community's fp16 ONNX at commit de15b22, MIT, 114.5 MB) and U²-Net small
        (u2netp, Apache-2.0, 4.6 MB, byte-identical to rembg's), each with its pinned URL, SHA-256 and size;
        a test enforces the license allowlist. Main's `ModelStore` downloads only those URLs (Electron's
        `net.fetch`, so the system proxy applies), streaming into a `.part` file while hashing; the exact
        size and hash or the file is deleted, then an atomic rename. Progress, cancel and remove; one
        download per model at a time; older versions are removed. Preferences › AI models shows each model
        with its size before download, license and source. Tests fetch models with
        `test/fixtures/models/fetch.mjs` (cached in CI) and E2E serves them through `E2E_MODEL_DIR`. E2E
        green on 3 OSes (run 46182634937).
  - [x] 1b The AI worker (onnxruntime-web: WebGPU, else WASM SIMD with threads), Layer › Remove Background
        (a layer mask, FR-AI-01) and Select › Subject (FR-AI-02/FR-SEL-08), the first-use download prompt,
        T-AI-01 on public-domain fixture photos with stored reference mattes, NFR-PERF-06. As built: the
        registry's main model is now IS-Net (Apache-2.0, 178.6 MB, byte-identical to rembg's; ADR-0006
        amendment). `workers/ai.worker.ts` runs onnxruntime-web 1.31's WebGPU bundle: WebGPU on Windows and
        macOS when the device offers it, else WebAssembly on up to 4 threads (always on Linux, where WebGPU
        gave wrong masks on the laptop's Mesa driver); a WebGPU failure mid-run reloads the model on
        WebAssembly and runs again. The model's bytes come from main once per worker. The image is the
        layer alone (Remove Background) or the visible composite (Select Subject), sampled to the model's
        square with a box filter in the worker (`engine/ai/segment.ts`, pre- and post-processing as in
        rembg); the result comes back as mask tiles (a new layer mask, background hidden, one undo step;
        an earlier mask is replaced) or selection tiles (a new selection). With no model installed, a
        prompt shows both with their sizes and downloads the chosen one, then runs; with both, IS-Net is
        used. T-AI-01: five CC0 photos with reference mattes made by BiRefNet lite offline
        (`test/fixtures/ai/`); IS-Net 0.947–0.993 IoU, U²-Net small 0.928–0.990, both ≥ 0.9, on WebAssembly
        in CI. NFR-PERF-06 on a 12 MP photo on the development laptop: IS-Net 2.4–2.5 s on WebGPU (4.3 s
        the first time, which loads the model) and 5.1–6.2 s on WebAssembly; U²-Net small 1.6–2.5 s and
        2.3 s. The WebAssembly file adds 28.7 MB to the app. E2E green on 3 OSes (run 46258726190).
- [x] Slice 2 ⚑ — batch processing (FR-BAT-01..04), T-BAT-01: the batch window and action chain, a batch
      job in codec-host, progress, cancel, the report, presets, concurrency. As built: File › Automate ›
      Batch… opens the Batch window (the same page with `?window=batch`, the same security baseline; one
      at a time, and closing it stops its run). 1. Inputs from main's dialogs (images, or a folder,
      optionally with subfolders; links and hidden files skipped; up to 10,000), 2. an ordered chain
      (Auto-Orient, Resize fit / fill / exact by px or %, Rotate, Flip, Strip Metadata, Text and Image
      Watermark with position and opacity, Convert format and quality), 3. the output folder, a name
      pattern (`{name}`, `{n}`, `{date}`), skip / replace / keep both, images at once. Main plans the names
      (never two inputs to one output; case-insensitive on Windows and macOS) and codec-host runs the chain
      (`codec-host/batch.ts`): sharp in the user's order, materialising the pixels only when sharp would
      reorder the next action, then the export encoder (sRGB, GPS removed unless Strip Metadata), written
      to a `.part` file renamed into place, so a cancel or a crash never leaves a partial file; files run
      within a 200 MP budget at once. Every output is checked to be directly in the output folder and not
      a link. Per-file status, a summary and Copy Report; presets (actions without watermark images, the
      output settings) in `<userData>/batch-presets.json`. T-BAT-01 (50 images with a corrupt one → 49
      outputs and one error; cancel leaves nothing partial) and FR-BAT-04 (≥ 80 % of plain sharp on 4.3 MP
      photos) run against real sharp; E2E drives the window. E2E green on 3 OSes (run 46261044732).
- [x] Slice 3 — Fade the last filter (FR-FLT-02), Rotate View (R, FR-NAV-03), Distort and Perspective
      (FR-TRF-05), in parts:
  - [x] 3a Edit › Fade… (Shift+Ctrl+F) and Edit › Transform › Distort / Perspective. As built: Fade works
        while the filter's or adjustment's step is the last one; the `fade` job mixes the layer before and
        the result (blended by the mode) by opacity, its preview runs the same job on the visible tiles, and
        OK is one more undo step. Distort and Perspective free the
        box's four corners (Ctrl-drag a corner in Free Transform; Ctrl+Alt+Shift for perspective) and the
        transform becomes a homography: `tile.vert` divides by w, and the commit resamples projectively
        with the kernel widened by the local scale. The history names the step Distort or Perspective.
        E2E green on 3 OSes (run 46287426830).
  - [x] 3b Rotate View (R): the viewport gains an angle, and every overlay and pointer mapping goes through
        it. As built: the R tool (grouped with the Hand) turns the view by dragging about its centre (Shift:
        15° steps) or by the angle in the options bar; Reset View or Esc puts it upright. The viewport turns
        its upright frame about the view's centre, so with no rotation the mapping is exactly the old one and
        scrollbars, rulers and the Navigator are unchanged; the overlays turn as one CSS layer (docs/02
        §5.2). Resize cursors turn with the view. Each document keeps its own rotation. E2E green on 3 OSes
        (run 46293643315).
- [x] Slice 4 — custom keyboard shortcuts (FR-GEN-03), floating panels, in parts:
  - [x] 4a Custom keyboard shortcuts. As built: `shared/keymap.ts` holds every menu command and tool with
        its default shortcuts (the menus' accelerators now come from it); Preferences › Keyboard records
        new ones, refuses reserved keys and reassigns a taken one; settings `keyboard.shortcuts` keeps only
        the changes, and main rebuilds the menu when they change (docs/04 §2.5). E2E green on 3 OSes (run
        46300631023).
  - [x] 4b Floating panels: a panel can be undocked into a floating palette and docked again. As built:
        ⧉ on a panel's header (or dragging the header off the dock) floats it over the window; a palette
        moves by its header (Alt+arrows), resizes by its corner (arrow keys), collapses like a docked
        panel, and docks again with ⇥ or by dropping its header on the dock, before the panel under the
        pointer. Its place is saved with the workspace (`PanelState.float`) and kept inside the window
        when it shrinks; a preset docks everything. E2E green on 3 OSes (run 46303472179).
- [x] Slice 5 ⚑ — selections saved as channels in the document (FR-SEL-07): a new `.iep` entry. As
      built: Select › Save Selection… (named Alpha 1, Alpha 2, …) and Load Selection… (New, Add, Subtract,
      Intersect, Invert; Delete) with `ChannelsCommand` as one undo step each. `Document.channels` holds
      RGBA coverage grids that every canvas edit transforms like layer masks (`#channel:<id>` in the
      geometry paths and pixel jobs). In `.iep`, `document.channels` lists them with one-channel tiles at
      `channels/<n>/tiles.bin`; a missing one opens the file read-only (docs/05 §2.1). E2E green on 3 OSes
      (run 46324626013).
- [x] Slice 6 ⚑ — batch background removal (FR-BAT-05) and the offline installer variant with the models
      bundled (Q3), in parts:
  - [x] 6a Batch Remove Background (FR-BAT-05, ADR-0011 Proposed). As built: a Remove Background action
        with the model to use; codec-host sends the image at the model's input size through main to the
        Batch window's AI worker and puts the mask into the alpha; outputs are PNG unless converted to WebP
        or AVIF (JPEG refused); a missing model is offered for download first. E2E green on 3 OSes (run
        46328076430).
  - [x] 6b The offline installer variant with the models bundled (Q3). As built: `electron-builder.offline.yml`
        (resources/models from `scripts/bundle-models.mjs`, `-Offline-` installers), three more release
        matrix entries that keep installers only, and `ModelStore.seed`, which copies the bundled models in
        on first start (checked, once). docs/08 §2, ADR-0006 amendment. E2E green on 3 OSes (run
        46335254579); the release dry-run built and checked all six installers (run 46332789730).

M4 exit status:

- [x] T-AI-01 (`engine/ai/segment.test.ts`: IS-Net and U²-Net small on the five fixture photos, IoU ≥ 0.9
      on WebAssembly) and T-BAT-01 (`codec-host/batch.test.ts`: 50 images with a corrupt one, and cancel
      leaving nothing partial) green in CI (run 46335254579).
- [x] NFR-PERF-06 on the development laptop (slice 1b): IS-Net 2.4–2.5 s on WebGPU, 5.1–6.2 s on
      WebAssembly for a 12 MP photo. The hardware matrix is M5's performance pass.
- [x] The model license gate (`models.test.ts`: permissive licenses only, every file pinned to a commit,
      SHA-256 and size) passes; the model is chosen (Q2) and recorded in ADR-0006 with its amendment.
- [ ] **Maintainer:** review ADR-0011 (batch background removal, Proposed) and accept or change it.

## M5 — Hardening & v1.0

FR-GEN-06 (Swahili) · accessibility audit (WCAG 2.2 AA on chrome) · codec-host OS sandboxing ([Security §2](06-security.md#2-isolation-design)) ·
external security review · performance pass on every NFR · optional linear-light resampling · distribution
(winget, Homebrew, Flathub)

**Exit:** every "Must" requirement is done. Every NFR is verified on the hardware matrix. No open
Critical/High security findings. v1.0.0.

Slices (planned at the start of M5, 2026-11-30). The maintainer approved the accessibility audit (with
axe-core as a test-only dependency, ADR-0012), codec sandboxing by moving common formats to browser-native
decoding (⚑ codec-host), and the performance pass with linear-light resampling. The interface stays English
only for now: FR-GEN-06 (i18n, Swahili) waits. The external security review, the hardware-matrix runs and
the distribution accounts are the maintainer's.

- [x] Slice 1 — accessibility audit (NFR-UX-01, WCAG 2.2 AA on the chrome). As built: `e2e/a11y.spec.ts`
      runs axe-core over every window, every tool's options bar, Free Transform, the image, adjustment,
      filter, layer style, colour, selection, export and preferences dialogs, a floating panel and the Batch
      window, and fails on any violation. Fixes: the Layers panel is a treegrid (rows with their level,
      selection and expanded state; a cell for the controls); the tab bar holds only tabs (Delete or Ctrl+W
      closes the focused one); every target is at least 24 px (the colour wells, swatches, layer row
      controls, every Button); the brand colour has 5:1 contrast with white text; toggles and the fx button
      are named by their visible text; labelled spans are groups. E2E green on 3 OSes (run 46387570237).
      The screen-reader pass (Narrator, VoiceOver, Orca) stays on the release checklist (docs/07 §8).
- [x] Slice 2 ⚑ — codec sandboxing (NFR-SEC-01, [ADR-0013](adr/0013-browser-native-decoding.md)). As built:
      opened and pasted PNG, JPEG, WebP, AVIF, GIF and BMP files are decoded in a worker of the sandboxed
      renderer (`workers/decode.worker.ts`): our own header readers (`shared/image/`: allow-list, size limits,
      orientation, ICC, EXIF), then `createImageBitmap` and an exact WebGL2 readback. codec-host keeps TIFF,
      CMYK JPEG, ICC conversion (LittleCMS, over a new `codec.convert` port), encoding and batch, and refuses
      any other format. Checked against sharp's import on about 70 generated files: no difference in any
      channel (AVIF: 1 level). Also fixed: 16-bit images with a profile were not converted to sRGB (import and
      batch); pixel chunks cloned the whole image each time (96 MP to the encoder: 8.3 s, now 0.6 s); a dead
      codec-host left an open or export waiting forever; a window whose page crashed stayed blank and could
      not be closed (`main/renderer-gone.ts` offers to reload it). Still outside the sandbox: batch, TIFF, CMYK
      JPEG and ICC profiles. E2E green on 3 OSes (run 51123509124).
- [ ] Slice 3 — performance pass: a benchmark for every NFR (`pnpm bench`), run in CI on Linux and by the
      maintainer on the hardware matrix; results recorded. In parts:
  - [x] 3a — the benchmarks (docs/07 §6), and what they found first: with 20 layers of 24 MP every frame of a
        pan or zoom took 1.7 s (now 60 fps: tile textures the size the zoom needs), destructive adjustments
        ran in one worker (1.7 s for Invert on 24 MP, now 0.25 s), and copies of the pixels stayed in memory
        after a job (653 MB with one photo open, now 461 MB). E2E green on 3 OSes (run 52107860947).
  - [x] 3b — Gaussian blur under 1 s with a margin (NFR-PERF-05). As built: from radius 16 on, blurs are computed
        on a smaller picture (docs/02 §5.5): radius 50 on 24 MP takes 0.47 s instead of 1.06. It is within a
        level of a true Gaussian, also at the canvas edges, where the three boxes were up to 48 levels off.
        E2E green on 3 OSes (run 52115161610).
  - [ ] 3c ⚑ — saving a large project in seconds instead of a minute (the `.iep` writer; same format).
  - [x] 3d — installers under 150 MB (NFR-SIZE-01). As built: 108 to 136 MB (docs/08 §2), from up to 316. Two
        libraries were packed twice, every app carried sharp for both architectures, and Windows had both in one
        installer. `check-packaged.mjs` fails a build that reaches the limit. The AppImage also starts without
        `libfuse2` now, and asks before it starts where the system allows it no sandbox
        (`main/unprotected-start.ts`). E2E green on 3 OSes (run 52115373587).
  - [x] 3e — the benchmarks in CI every night, on Linux. As built: `image-editor-nightly.yml` runs `pnpm bench` in
        the packaged app and fails if a number is over its limit. GitHub's machines have no GPU, so panning, zooming
        and sliders are recorded there but do not count, and what is too slow on them has a limit of its own
        (`ci` in `bench/budgets.ts`). E2E green on 3 OSes (run 52139661500).
- [x] Slice 4 — linear-light resampling ([ADR-0015](adr/0015-linear-light-resizing.md), Proposed). As built: a
      checkbox "Linear light" in the Image Size dialog, off at first and remembered. It works when the image
      gets smaller, and keeps the brightness of fine bright detail: 1-px black and white squares give 188
      instead of 128 at half the size. No slower. Export As and Batch average sRGB values as before (sharp in
      codec-host ⚑: for the maintainer to decide). Also fixed: a filter still running was cancelled when any
      setting changed, even the size of a panel. E2E green on 3 OSes (run 52143267470).
- [x] Slice 6 — what the "Must" requirements still lack, found by comparing each of them with the app. In parts:
  - [x] 6a — a note when the app has to draw without a graphics card (NFR-COMP-01), and a limit for the history on
        disk (FR-GEN-04). As built: `engine/gpu/software.ts` recognizes the software renderers. The Welcome screen
        says that large images will be slow, unless the user turned acceleration off, and the status bar goes on
        saying it. Preferences › Performance › History on disk (5 to 100 GB, 20 by default) caps each window's
        scratch file; beyond it the oldest steps are dropped, as on a full disk.
        Open: a document whose history has met the limit does not go back to the disk when the limit is raised
        (the setting says so); that needs a change in `engine/history`, which a human approves first.
        E2E green on 3 OSes (run 52170950767).
  - [x] 6b — custom gradient presets, with an editor for the colour stops (FR-PNT-04). As built: docs/03 §5.10. E2E
        green on 3 OSes (run 52164562774).
  - [x] 6c — colour profiles in PSD files: converted on import, sRGB on export (docs/09 §3). As built: the file
        worker sends each layer's pixels to codec-host with the profile, as for images, and exported files carry an
        sRGB profile. E2E green on 3 OSes (run 52162984269).

## Future

Healing/spot-healing brush, smart filters, warp text, HEIC and SVG import, 16-bit mode, wide-gamut working
spaces, a plugin/scripting API built on the Command API, animation frames, and generative fill using an
on-device model if a suitably licensed one exists.
