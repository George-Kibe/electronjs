# Architecture Decision Records: ImageEditor

Format and process: see [`0000-template.md`](0000-template.md) and the root [CONTRIBUTING.md](../../../CONTRIBUTING.md#architecture-changes).

| # | Title | Status |
| --- | --- | --- |
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-app-stack-electron-react.md) | Rebuild as Electron + electron-vite + React + TypeScript | Accepted |
| [0003](0003-tiled-document-webgl2-engine.md) | Sparse immutable tiles + WebGL2 compositor, CPU as source of truth | Accepted (to be validated by the M0 spike) |
| [0004](0004-colour-management-srgb-8bit.md) | 8-bit sRGB working space, ICC conversion on import, gamma-space blending | Accepted |
| [0005](0005-non-destructive-model-and-history.md) | Adjustment layers + masks; command history over immutable tiles with OPFS spill | Accepted |
| [0006](0006-on-device-ai-models.md) | On-device AI with onnxruntime-web and permissively licensed models | Accepted (IS-Net + U²-Net small, pinned upstream; amended) |
| [0007](0007-native-project-format-iep.md) | Native project format `.iep` (zip + JSON manifest + sparse tiles) | Accepted |
| [0008](0008-codec-host-utility-process.md) | Decode/encode with sharp in an isolated utilityProcess; PSD and zip in workers | Accepted (amended by 0013: which decoder runs where) |
| [0009](0009-opt-in-crash-reports.md) | Opt-in crash reports with a small in-app reporter (Sentry envelope format, no minidumps) | Accepted |
| [0010](0010-update-feed-in-a-monorepo.md) | Find this product's release through the GitHub API (update feed in a monorepo) | Accepted |
| [0011](0011-batch-background-removal.md) | Batch background removal runs the model in the Batch window | Proposed |
| [0012](0012-axe-core-for-accessibility-tests.md) | axe-core checks accessibility in the E2E tests (MPL-2.0, test-only) | Accepted |
| [0013](0013-browser-native-decoding.md) | Chromium decodes the common image formats, in a sandboxed worker | Accepted (three points for review) |
| [0014](0014-rename-bundled-glib-on-linux.md) | On Linux, the glib inside sharp's libvips gets names of its own | Proposed (two points for review) |
| [0015](0015-linear-light-resizing.md) | Image Size can average light when it makes an image smaller | Proposed (amends 0004) |
