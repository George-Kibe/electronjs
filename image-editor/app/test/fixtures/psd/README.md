# PSD fixtures

Synthetic files written by `make-fixtures.mjs` with ag-psd's own writer, so they contain no third-party
artwork (docs/07 §5). They are committed; regenerate them (`node test/fixtures/psd/make-fixtures.mjs` from
`image-editor/app`) only to add a case, and list it here. License: CC0, like the rest of the generated test
data.

| File | Contents |
| --- | --- |
| `layered.psd` | 128×96, 300 ppi, global light 90°, one vertical and one horizontal guide. Bottom → top: white "Background"; hidden "Hidden"; "Group" (pass-through, collapsed) with "Red" (multiply, opacity 0.5, fill 0.8, a mask ramping left → right) and "Clipped" (clipped, Vivid Light); "Isolated" (Screen, opacity 0.75, open) with "Green" (position locked; drop shadow using global light, inside stroke, inner shadow); "Levels 1", "Curves 1" (opacity 0.5), "Gradient Map 1" (not supported); text "Hello" (point, ArialMT 20 px, "world" bold red underlined, leading 30); "Box" (paragraph text, ×2 transform, Georgia-Italic, centred, two lines); "Rotated text" (rotated 30°). |
| `text.psd` | 200×80: white "Background" and point text "Hello" in `sans-serif` 32 px (a CSS generic family, as this app writes its default text), so it stays editable on every OS (journey 5). |
| `flat.psd` | 64×48 with no layers of its own (ag-psd writes one empty placeholder): the image is the composite. |

Hand-made headers (16-bit, oversized, too many layers, truncated) are built inside `psd.test.ts`, and its
fuzz test mutates `layered.psd`.

Files made in Photoshop, GIMP and Photopea (docs/07 §5) are still to be added, with their origin noted.
