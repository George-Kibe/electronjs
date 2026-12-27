# Changelog

All notable changes to ImageEditor are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Selections: Rectangular and Elliptical Marquee (M, Shift+M) with New, Add (Shift), Subtract (Alt) and
  Intersect (Shift+Alt), Shift for a square or circle, Alt to draw from the centre, a fixed ratio or size,
  and smooth ellipse edges. Select › All (Ctrl+A), Deselect (Ctrl+D), Reselect (Ctrl+Shift+D) and Inverse
  (Ctrl+Shift+I). The selection shows as marching ants. Brush, pencil and eraser paint only inside it, and
  Delete clears the selected pixels.
- Lasso (L) and Polygonal Lasso (Shift+L): draw around an area, or click its corners and press Enter. Magic
  Wand (W) selects similar colours, touching the click or anywhere in the image, from the active layer or
  all layers, with an adjustable tolerance.
- Select › Modify: Feather (Shift+F6), Expand, Contract, Border and Smooth. Select › Color Range selects
  colours close to the foreground colour. Copy, Copy Merged and Cut (Ctrl+X) take only the selection, and
  Image › Crop crops to it.
- Layer masks: Layer › Layer Mask › Reveal All, Hide All, Reveal Selection or Hide Selection (or the Add
  layer mask button), then click the mask thumbnail and paint: black hides, white shows. Shift-click the
  thumbnail to turn the mask off, Ctrl+I inverts it, and Apply bakes it into the layer. Masks move, crop,
  rotate and resize with their layers and are saved in the project.
- Select several layers with Ctrl/⌘-click or Shift-click in the Layers panel, then move, nudge, align,
  distribute (Layer › Distribute), group (Ctrl+G) or delete them together.
- Quick Mask (Q): the selection shows as a red overlay on what is not selected, and painting changes it:
  white adds, black removes. Press Q again to see the selection as marching ants.
- Clipping masks: Layer › Create Clipping Mask (Ctrl+Alt+G) shows a layer only where the layer below it has
  pixels; Release Clipping Mask undoes it.
- Free Transform (Ctrl+T): drag inside the box to move the layer, drag a corner to scale it in proportion
  (Shift scales freely, Alt scales from the centre) or an edge to stretch it, drag outside to rotate it
  (Shift: 15° steps), or Ctrl-drag an edge to skew it. You can also
  type the position, size, angle and skew in the options bar. Enter applies and Esc cancels. It works on
  several selected layers at once, and masks follow their layers. Edit › Transform rotates by 180° or 90° and
  flips the layer straight away. With a selection, only the selected pixels are transformed, and the
  selection moves with them.
- Adjustment layers: Layer › New Adjustment Layer (or the ◑ button in Layers) adds Brightness/Contrast,
  Levels, Curves, Exposure, Vibrance, Hue/Saturation, Color Balance, Black & White, Photo Filter, Invert,
  Posterize or Threshold above the active layer. They change everything below without touching its pixels.
  Their settings are in the new Properties panel. Paint on an adjustment layer to hide it in places, or
  make a selection first so it applies only there. They have opacity and blend modes, can be clipped to the
  layer below, and are saved in projects.
- Image › Adjustments applies the same adjustments directly to the active layer, or to the selection. A
  dialog shows the result on the canvas as you change it (Preview turns that off), and OK applies it.
  Shortcuts: Ctrl+L Levels, Ctrl+M Curves, Ctrl+U Hue/Saturation, Ctrl+B Color Balance, Ctrl+Alt+Shift+B
  Black & White, and Ctrl+I to invert. Alt-click an item in the Layers panel's ◑ menu to apply it
  directly. Minimize Window is now Ctrl+Alt+M.
- Image › Auto Tone, Auto Contrast and Auto Color fix a dull or tinted photo in one step, from the layer's
  histogram (Shift+Ctrl+L, Alt+Shift+Ctrl+L, Shift+Ctrl+B).
- Histogram panel (Window › Histogram, shown in the Photography workspace): the image's or the layer's
  RGB, luminosity or single-channel histogram, with mean, standard deviation, median and pixel count.
  Levels shows the histogram too, and its Auto button sets the levels for you.
- Filter menu: Gaussian Blur, Box Blur, Sharpen and Unsharp Mask. The dialog shows the result on the
  canvas as you change it, and OK applies it to the layer, or only to the selection (soft edges blend).
  Filter › Last Filter (Ctrl+Alt+F) repeats the last one. Also Motion Blur, Add Noise, Reduce Noise,
  Mosaic, Emboss, Find Edges and Vignette.
- Rulers and guides: View › Rulers (Ctrl+R), then drag from a ruler to place a guide. Drag a guide with
  the Move tool, or drag it off the canvas to remove it. Right-click a ruler to switch between pixels,
  inches, centimetres and percent. With View › Snap (Ctrl+Shift+;), layers, selections and guides line
  up with guides, the canvas edges and centre, and other layers' edges.
- View › Grid (Ctrl+') shows a grid that things snap to. The Navigator panel (Window › Navigator) shows
  the whole image with the part in view outlined; click or drag in it to move around, and use its slider
  to zoom.
- Edit › Fade… (Shift+Ctrl+F) right after a filter or an adjustment blends its result back over the
  pixels it changed, with an opacity and a blend mode, shown on the canvas as you change them. It is one
  more undo step.
- Edit › Transform › Distort and Perspective: drag a corner of the transform box anywhere (Distort), or
  drag a corner and its neighbour moves the opposite way (Perspective). In Free Transform, Ctrl-drag a
  corner to distort and Ctrl+Alt+Shift-drag to add perspective. The preview shows it live; Enter applies.
- Accessibility: every window and dialog meets WCAG 2.2 AA. The Layers panel reads as a tree of rows to
  screen readers, a focused document tab closes with Delete, every button and swatch is at least 24 px,
  and the green buttons have stronger contrast.
- An offline installer is available next to the regular ones: it includes both background-removal
  models, so Remove Background and Select Subject work without downloading anything.
- Batch: a Remove Background action keeps the subject of every image and makes the rest transparent
  (PNG, or WebP and AVIF when converted). It runs on your computer with the model you choose, downloaded
  once if needed.
- Select › Save Selection… keeps the selection in the document under a name, and Select › Load
  Selection… brings it back as a new selection, or adds it to, subtracts it from or intersects it with
  the current one (optionally inverted). Saved selections follow crops, rotations and resizes, and are
  saved in the project.
- Floating panels: click ⧉ on a panel (or drag its header off the dock) to float it over the window.
  Drag it by its header, resize it by its corner, and dock it again with ⇥ or by dropping it on the
  dock. Where it floats is remembered.
- Preferences › Keyboard: change any shortcut. Search for a command, press its new shortcut, remove or
  reset one, or reset them all. If another command already has that shortcut, you can move it. The menus
  show the shortcuts you chose.
- Rotate View (R, with the Hand tool): drag to turn the canvas about its centre (Shift for 15° steps), or
  type the angle in the options bar; Reset View or Esc puts it upright. Only the view turns: the pixels
  stay as they are, and you can paint, select and transform while it is turned.
- Batch (File › Automate › Batch…): resize, convert, rotate, flip, auto-orient, strip metadata and
  watermark (text or image) many images at once, from files or whole folders, into a folder you choose,
  named by a pattern. Each image's progress is shown, one broken file doesn't stop the rest, Cancel
  leaves no half-written files, and a report can be copied. Save the settings as presets.
- Layer › Remove Background hides the background of a layer with a layer mask you can paint on, and
  Select › Subject selects the main subject. Both run on your computer: no image ever leaves it. The first
  time, you choose a model to download once (IS-Net, 179 MB, best edges; or U²-Net small, 4.6 MB, fast).
- Preferences › AI models: download the background-removal models when you choose, with the size shown
  first and a progress bar; cancel or remove them at any time. Each file is checked before it is kept.
- File › Export as PSD… saves a copy as a Photoshop file: layers, groups, masks, blend modes, opacity,
  adjustment layers, layer styles and text (still editable) go with it, plus the flattened image. Shapes
  are saved as pixels.
- Open Photoshop files (.psd, .psb): layers, groups, masks, clipping, blend modes, opacity, adjustment
  layers, drop shadow, outer glow and stroke, guides and resolution come in. Text stays editable when its
  fonts are installed. Smart objects and shapes open as pixels. A note lists anything that was changed or
  left out. Save keeps your work as a project.
- Layer styles: Layer › Layer Style › Layer Style… (or the fx button in the Layers panel) adds a drop
  shadow, an outer glow or a stroke to a pixel, text or shape layer: colour, blend mode, opacity, and the
  shadow's angle and distance, spread and size. The canvas shows each change as you make it; OK keeps them
  as one step. They follow the layer's pixels as you paint, stay when Fill is 0, are saved in the project
  and become pixels when the layer is merged. Layers with styles show fx; Clear Layer Style removes them.
- Text: select some characters to give them their own colour, weight or size. The font field lists the
  fonts installed on your computer, each shown in its own face. Right-to-left scripts and emoji work.
- Shapes (U): rectangles, rounded rectangles, ellipses, lines with arrowheads, polygons and stars, each
  on its own layer that stays editable: change its fill, stroke (width, position, dashes) or corners later
  from the options bar. Layer › Rasterize Shape turns it into pixels.
- Text (T): click to type on the canvas, or drag a box for text that wraps. Choose the font, size, weight,
  italic, colour, alignment, spacing, underline and strikethrough. Click the text later to edit it; it moves
  with the Move tool and is saved in the project. Layer › Rasterize Type turns it into pixels.
- Brush and pencil blend modes: the options bar's Mode paints with any of the 18 blend modes, for example
  Multiply to darken or Color to tint what is already on the layer.
- Clone Stamp (S): Alt-click where to copy from, then paint to copy that part of the image. Aligned keeps
  the same offset for every stroke; Sample all layers copies the whole image.
- Gradient (Shift+G): drag across the image for a linear, radial, angle, reflected or diamond gradient from
  the foreground to the background colour (or to transparent, black to white, a spectrum), with a blend
  mode, opacity, reverse and dither. It stays inside the selection.
- Your own gradients: Edit Gradient… in the Gradient tool's options adds, moves, recolours and removes colour
  stops, each with its own opacity, and saves the result under a name for all documents.
- Paint Bucket (G): click to fill the area of similar colour with the foreground colour. It has the Magic
  Wand's options (tolerance, contiguous, anti-alias, sample all layers) and stays inside the selection.
- Long history on big images: steps beyond the memory budget (Preferences › Performance) are kept on disk
  instead of being dropped, and undo brings them back. The status bar shows how much history is on disk.
- All 18 blend modes in the Layers panel: Dissolve, Color Burn, Color Dodge, Linear Dodge (Add),
  Exclusion, Hue, Saturation, Color and Luminosity join the nine from before. Dissolve's speckle stays in
  place while you pan, zoom or paint.
- Image › Trim… removes transparent edges, or edges of the same colour as the top-left or bottom-right
  pixel, from the sides you choose. Image › Reveal All enlarges the canvas so that everything moved off the
  edge is visible again.
- Automatic updates: new versions download in the background and install when you quit, or straight away
  with Restart Now. An update never restarts the app while a document has unsaved changes. Help › Check for
  Updates, and a Stable or Beta channel in Preferences › Updates.
- Optional crash reports (Preferences › Privacy, off by default). A report holds the error and where it
  happened in the code, the app version and your operating system. It never holds images, file names or
  anything from your documents. The app collects no usage statistics.
- Save and open projects (`.iep`) with every layer, its opacity, blend mode and locks; Save, Save As and
  Revert. Saving is atomic, so a crash never damages the previous file.
- Export As (PNG, JPEG, WebP, AVIF, GIF, BMP, TIFF) with quality and format options, resize on export, a live
  file-size estimate and a before/after preview. Quick Export as PNG.
- Location data (GPS) is removed from exported JPEG and PNG files by default; choose "Keep metadata" or
  "Remove all" instead. Exported images are always upright and tagged sRGB.
- "Save changes?" prompt when closing, quitting, opening another file, creating a new document or reverting
  with unsaved changes. The window title shows the document name and a dot for unsaved changes.
- Open BMP images (they previously failed to open).
- File, Edit, Layer and View menus with the standard shortcuts.
- Layer groups (drag layers in and out, collapse, pass-through or isolated), duplicate (Ctrl+J), group
  (Ctrl+G) and ungroup, bring forward/send backward (Ctrl+] / Ctrl+[), merge down (Ctrl+E), merge visible,
  flatten, rename by double-click, and layer thumbnails.
- Blend modes Darken, Multiply, Lighten, Screen, Overlay, Soft Light, Hard Light and Difference; fill
  opacity; layer locks (lock all, lock pixels, lock transparent pixels).
- Brush options: spacing, smoothing, pen pressure for size and opacity, and textured tips (Chalk, Charcoal,
  Sponge). Each painting tool keeps its own settings; "Reset tool" restores them.
- Pencil (Shift+B): hard-edged, down to single pixels. The eraser has a pencil mode, and paints the
  background colour on layers with locked transparency.
- Eyedropper (I): point, 3×3 or 5×5 average, from the current layer or all layers. Hold Alt with the brush or
  pencil to pick a colour; Alt+click with the eyedropper sets the background colour.
- Foreground and background colours with a colour picker (HSB, RGB and hex), swap (X), default black and
  white (D), recently used colours and a Swatches panel.
- Move tool (V): drag a layer or a whole group, auto-select the layer under the pointer, nudge with the arrow
  keys (Shift for 10 px), align to the canvas (Layer › Align to Canvas), and hold Ctrl/⌘ with a painting
  tool to move. Pixels moved off the canvas are kept, so moving them back restores them. The position lock
  is enforced.
- Crop tool (C): drag the box or its handles, ratio presets (1:1, 4:5, 16:9…), exact X/Y/W/H fields, a
  rule-of-thirds grid while dragging, Straighten (draw along the horizon) and "Delete cropped pixels" (off
  keeps the hidden pixels). Enter crops, Esc resets the box.
- Image › Image Size (Ctrl+Alt+I) with bicubic, bilinear, nearest-neighbour or Lanczos resampling, and Canvas
  Size (Ctrl+Alt+C) with an anchor. Image › Image Rotation: 180°, 90° either way, any angle, and flip
  horizontal/vertical. Large images are processed in the background with progress.
- Zoom In/Out step through standard levels (1 %–6400 %), and the zoom can be typed in the status bar. A pixel
  grid appears from 800 % (View › Pixel Grid). Scrollbars pan the canvas.
- The status bar shows the colour under the pointer, memory use (amber when nearly full) and the progress
  of long operations.
- History snapshots: keep a state with the camera button and return to it later; the document as opened
  is always available. Ctrl+Alt+Z steps backward.
- Panels can be collapsed, reordered (drag the title, or Alt+↑/↓), resized and hidden (Window menu);
  Window › Workspace › Essentials / Photography / Reset Workspace. Press Tab to hide the toolbar, options
  bar and panels. Your layout is remembered.
- Drag a tab out of the window (or Window › Move Tab to New Window) to work on it in its own window.
- Document tabs: open several images and projects at once. Ctrl+Tab switches, Ctrl+W closes (asking about
  unsaved changes), and closing the window asks about each unsaved document. New documents are numbered
  (Untitled-1, Untitled-2…).
- Crash recovery: while a document has unsaved changes it is saved in the background every 2 minutes
  (Preferences › Files). If the app or computer crashes, the Welcome screen offers to recover it.
- Clipboard: paste an image as a new layer (or as a new document when none is open), Edit › Paste as New
  Document, copy the active layer (Ctrl+C) or the visible image (Copy Merged, Ctrl+Shift+C) with
  transparency.
- Welcome screen with your recent files as thumbnails, and File › Open Recent. Clear the list or remove a
  file at any time.
- New document: presets (Instagram, A4 at 300 ppi, 1080p, 4K), your own saved presets, resolution and
  background (white, black, transparent or the background colour).
- Preferences (Ctrl+, or ⌘,): light, dark or system theme; interface scale; the grey around the canvas;
  brush-outline or precise cursor; number of history steps and memory for history; turn graphics
  acceleration off.
- The brush shows its outline at the actual size on the canvas. Opacity presets with 1…0 while painting.
- M0 app (`app/`): open images (PNG, JPEG, WebP, AVIF, GIF, BMP, TIFF) with EXIF orientation and ICC → sRGB
  conversion, or create a new document. Brush and eraser with size, hardness, opacity, flow and colour.
  Layers (add, delete, show/hide, opacity), undo/redo with a History panel, pan/zoom, Photoshop-style shortcuts.
- WebGL2 tile engine with GPU preview and exact CPU commit. The codec runs in an isolated process. The app
  is served from a cross-origin-isolated `app://` origin with a strict CSP.
- Tests: engine unit and property tests, GPU conformance tests (shaders vs CPU reference), Electron E2E on
  Linux, Windows and macOS against the built and the packaged app.
- The canvas recovers when the graphics driver resets (WebGL context loss) without losing the document or
  history.
- Preferences › Performance › History on disk limits how much space older history steps may take (20 GB unless
  you change it).
- If the app cannot use the graphics card, it says that large images will be slow.
- Graphics acceleration can no longer be turned off on a Mac, where the app could not start without it. On other
  computers that draw nothing without it, the app now offers to turn it on again.
- Image Size has a Linear light option for smaller sizes: stars, lights and other fine bright detail stay as bright
  as they were.

### Fixed
- PSD files in another colour space, such as Adobe RGB or Display P3, open in the right colours. Exported PSD files say
  that their colours are sRGB.
- Dialogs: the arrow keys move the colour in the colour picker's square, and Enter after a preset's name in New
  Document saves the preset instead of creating the document. After a click on plain text in a dialog, or when the
  button in use goes away, Escape still closes the dialog, and shortcuts no longer reach the document behind it.
- A filter, adjustment or resize that was still running no longer stops when you change a setting or move a panel.
- On a transparent document a brush stroke did not show until you let go of the mouse button, and layers in a group
  could be missing on screen after a layer with a blend mode or an adjustment.
- Dialog fields no longer lose focus while you type.
- In the dark theme, scrollbars and checkboxes are dark, too. They were white.
- On displays with fractional scaling, the canvas could grow beyond the window and hide the document.
- On Linux the Batch window sometimes did not appear.
- 16-bit images with a colour profile opened, and came out of Batch, in the wrong colours.
- Opening or exporting no longer waits forever if the image codec stops. The app says what happened.
- A filter or gradient no longer waits forever if one of the workers computing it stops. The app says so.
- Some TIFF files (tiled ones) opened with their old picture after another program had saved them again. On
  Windows they also stayed locked, so they could not be replaced or deleted until the app closed.
- The AppImage did not start on Ubuntu 22.04 and later unless `libfuse2` was installed.
- If a window stops working, the app now offers to reload it, and your unsaved documents can be recovered. The
  window used to stay blank and could not be closed.
- When the graphics card ran out of memory, an error message could replace the whole window, with your unsaved
  work behind it. Now the document stays open and can be saved, and the picture comes back by itself.
- A filter that was running while the graphics card was reset could cover the changes you made after that.
- If you switched to another tab while a project was being saved, that tab got the file's name, and saving it
  then replaced the file with the wrong document. Closing a tab with Save, and Revert, could affect the wrong
  tab in the same way. Every document now keeps its own file.
- After the graphics card was reset, an export could contain an older state of the picture.
- An error in the app's background process left no trace in its log file, so problems were hard to find.
- Painting right after the graphics card was reset did nothing, without a word. Now the app says that the graphics
  are restarting.
- On Windows, saving or exporting over a file could fail for lack of permission because another program, such as a
  virus scanner, was just looking at it. The app now tries again for up to two seconds.
- At its first start on Windows and Linux the app fetched a spelling dictionary from Google, which it never used. It
  no longer does: without update checks, model downloads and crash reports it contacts nobody on the internet.
- If the settings or the list of recent files could not be saved once, for example because the disk was full, later
  changes were not saved either until the app was started again.

### Changed
- The PNG, JPEG, WebP, AVIF, GIF and BMP images you open or paste are now decoded inside the app's sandbox, so
  a file made to attack the app can do much less harm. TIFF and CMYK JPEG files, colour profiles and Batch are
  still handled outside it. Images look the same as before, with one exception: what the first frame of a GIF
  leaves uncovered is transparent instead of black.
- Updated Electron to 44.13.3 and sharp to 0.35.6, with three months of security fixes for the parts that open and
  draw images.
- Downloads are smaller: every installer without AI models is under 150 MB. Windows has one installer for each
  processor type, x64 and arm64, instead of a single one of 316 MB.
- The AppImage asks before it starts on a system that does not let it isolate the part that opens your files, such
  as Ubuntu 24.04 and later. The .deb and .rpm packages are not affected.
- Exporting large images takes less time: the pixels of a 96-megapixel image reach the encoder in 0.6 seconds
  instead of 8.
- Large images with many layers move smoothly when zoomed out. With 20 layers of 24 megapixels, every step of
  panning or zooming used to take more than a second.
- Image › Adjustments take about a sixth of the time on large images, and with a selection only the part it
  touches is worked on.
- Gaussian Blur and Unsharp Mask with a radius of 16 pixels or more take half the time: a radius of 50 on
  24 megapixels about half a second instead of one. They are now also right up to the edge of the canvas, where
  a narrow frame around an image used to come out up to a fifth too bright or too dark.
- The app gives memory back as soon as an image is opened or changed. With a 24-megapixel photo open it takes
  460 MB instead of 650.
- Renamed the project from `image-resizer` to `image-editor`. Removed the legacy plain-JS resizer
  (available in git history at `3eadc27`). Its batch-resize purpose lives on as the Batch feature.

### Added
- Project documentation: requirements, architecture, UI/UX design, IPC & command API, data model,
  security, testing, CI/CD, file formats & colour, roadmap, ADRs 0001–0008.
