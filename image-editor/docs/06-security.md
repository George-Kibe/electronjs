# 06 — Security, Privacy & Threat Model: ImageEditor

| | |
| --- | --- |
| Status | Draft v0.1 |
| Last updated | 2026-12-22 |
| Related | [Architecture](02-architecture.md) · [SECURITY.md](../../SECURITY.md) · [ADR-0008](adr/0008-codec-host-utility-process.md) · [ADR-0013](adr/0013-browser-native-decoding.md) |

## 1. Assets & threats

| Asset | Threat |
| --- | --- |
| The user's machine | Code execution through a crafted image (decoder memory-safety bugs in libvips/libjpeg/libpng/libwebp/libtiff/libheif, or PSD/zip parser bugs) |
| The user's files | Arbitrary write via IPC abuse. Overwriting the original on export by accident. |
| Privacy | Leaking location via EXIF GPS on export. Images or AI inputs leaving the device. |
| Stability | Decompression bombs (a 1 KB PNG that declares 100,000 × 100,000). Huge PSDs. Zip bombs in `.iep`. |
| Update/model integrity | Malicious update or tampered AI model |

Adversary: anyone who can get the user to open an image (web download, email, chat). They fully control
file bytes and metadata.

Real-world context: libwebp CVE-2023-4863 (heap overflow, exploited in the wild through images), libtiff
and ImageMagick parser CVEs, and PSD parser crashes in many tools. **Image decoding is our main attack surface.**

## 2. Isolation design

```
              file bytes, not parsed   ┌──────────────────────────────────────────────┐
┌──────────┐ ─────────────────────────▶│ Renderer, in Chromium's sandbox              │
│ Main     │                           │  decode worker, one per image: our header    │
│ (parses  │                           │    checks, then Chromium's decoders          │
│ no image)│                           │  file worker: PSD, .iep                      │
└────┬─────┘                           └──────────────────────▲───────────────────────┘
     │ path only                                              │ pixels, ICC profiles
     ▼                                                        ▼ (MessagePort set up by main)
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ codec-host: a utilityProcess with sharp. Its own process, but not in a sandbox.     │
│ TIFF, CMYK JPEG, colour conversion, encoding, batch. No IPC to main except status.  │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

| Parser | Where | Containment |
| --- | --- | --- |
| PNG, JPEG, WebP, AVIF, GIF, BMP: opened or pasted ([ADR-0013](adr/0013-browser-native-decoding.md)) | Decode worker in the renderer: header readers and a BMP decoder in JavaScript (`shared/image/`), Chromium's decoders for the rest | Chromium's sandbox. The content must match a format on our list, the size is checked before decoding, and Chromium gets only the parts of a PNG, JPEG or WebP that hold the picture. A file Chromium refuses is an error: it is never passed on to sharp. Each file has its own worker. If a decoder crash takes the page down, main offers to reload the window, and autosave has the unsaved work. |
| TIFF and CMYK JPEG, and every input of a batch run (libvips via sharp) | codec-host `utilityProcess` | Separate OS process, but **not sandboxed**. It checks the content itself and refuses any other format, whatever the renderer asks for (libvips would also open SVG, for example). A crash kills only codec-host, and main starts a new one for the next request. It receives no user settings and holds no secrets. |
| ICC profiles (LittleCMS via sharp) | codec-host `utilityProcess` | As above. It receives pixels and the profile, not the file. If it fails, Chromium converts the colours. |
| PSD (ag-psd, pure JS) | Renderer worker | Memory-safe JS. Resource limits enforced (below). A worker crash or hang is terminated after a timeout. |
| `.iep` zip (fflate, pure JS) | Renderer worker | Memory-safe JS + limits ([05 §2.4](05-data-model.md#24-safety-limits-on-load)) |
| AI model (ONNX) | Renderer AI worker | Only loads hash-verified models from our pinned list |

**What is left outside the sandbox.** Electron's `utilityProcess` does not run with Chromium's full sandbox
when native modules are loaded, so a memory-safety bug in what sharp still parses (TIFF, CMYK JPEG, ICC
profiles, and every format in a batch run) would run code with the user's rights. Possible next steps: (a)
decode batch images in the Batch window, as background removal does (batch is the largest part that is left),
or (b) apply OS sandboxing to codec-host (AppContainer / seatbelt / seccomp-bpf).

**The AppImage on systems that block the sandbox.** Ubuntu since 24.04 lets a program make a sandbox only if an
AppArmor profile allows it. The deb and rpm packages install one. An AppImage cannot, and its start script then
passes `--no-sandbox`, because Chromium would not start otherwise. The page and its decoders have the user's
rights there, against NFR-SEC-01. So the app asks before it starts that way (`main/unprotected-start.ts`), names
the other packages, and quits by default. Where the sandbox works (Fedora, for example) nothing is asked.

## 3. Resource limits (decompression bombs)

| Limit | Value | Enforcement |
| --- | --- | --- |
| Max input pixels | 400 MP (e.g. 20,000 × 20,000) | `checkSize` (`shared/image/header.ts`) on the header before decoding, and again on what was decoded; sharp's `limitInputPixels` in codec-host |
| Max document size | 20,000 × 20,000 | Engine refuses larger ones and offers to downscale on import |
| ICC profile | 8 MB, and for the image's own colour space (RGB or grey) | Others are ignored, as when a file has no profile. A PNG's profile is inflated into a buffer of that size. |
| PSD | Declared dimensions ≤ 20,000², layers ≤ 1,000, total declared channel bytes ≤ memory budget | Checked from headers before allocating. *As built:* `scanPsd` reads the header and every layer record (bounds-checked) before ag-psd runs, and ag-psd's `totalMemoryLimit` is the same budget. |
| `.iep` | Same, plus zip entry size checks | [05 §2.4](05-data-model.md#24-safety-limits-on-load) |
| Worker timeouts | Image decode 120 s, PSD parse 60 s (and 60 s more to convert its colours), zip 60 s, AI 120 s | Terminated. The user sees an error with a retry option. *As built (PSD):* the page ends the file worker; the next request starts a new one. |
| SVG | Not supported in v1 | (If added later: rasterize via librsvg in codec-host with external resource loading disabled.) |

## 4. Electron hardening

Same baseline as the other projects ([WhatsappClone §4](../../whatsapp-clone/docs/06-security.md#4-electron-hardening)),
with these specifics:

- The renderer loads from `app://editor/` (a privileged custom scheme), not `file://`. The protocol handler
  serves only files from the packaged app directory (asar), plus `app://models/*` from `<userData>/models`
  (with a name allowlist). It sets COOP/COEP (for cross-origin isolation) and CSP:
  `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
  `wasm-unsafe-eval` is needed for onnxruntime-web WASM. `blob:` workers are for the ORT bundling pattern.
- `--enable-unsafe-swiftshader` is set so machines without a usable GPU get software WebGL instead of a
  broken canvas (NFR-COMP-01). Chromium calls it "unsafe" because SwiftShader JIT-compiles shaders from
  untrusted websites. Our renderer only loads our own bundled code from `app://`, never remote content.
- `app.disableDomainBlockingFor3DAPIs()` is called for the same reason. When the GPU process has crashed, for lack
  of memory for example, Chromium refuses WebGL to the page until the app restarts, against websites that crash it
  on purpose. Here a restart would cost the open documents (NFR-REL-02).
- **IPC sender check compares scheme, host and port explicitly.** Node's `URL` reports origin `"null"` for
  both `app://` and `file://`, so an origin comparison would accept any local file page. (Found by the M0
  unit tests; regression-tested in `security.test.ts`.)
- Permission handler grants only: `local-fonts` (text tool), `clipboard-read` (paste, after a user
  gesture), `clipboard-sanitized-write`. Everything else is denied (camera, mic, geolocation…).
- The session has no spelling languages (`setSpellCheckerLanguages([])`). With one, Chromium fetches a dictionary
  from Google at the first start on Windows and Linux, even with `spellcheck: false` on every window and with the
  checker switched off, against NFR-SEC-02. `e2e/offline.spec.ts` reads Chromium's own network log after a session of
  opening, painting, saving and exporting, and fails if anything was contacted. One exception: where the system is set to detect a proxy (the default on
  Windows), Chromium asks the local network for a computer called `wpad`.
- Navigation and window.open are denied. Help links open in the external browser after an `https:` check.
- Fuses: `RunAsNode=false`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`,
  `OnlyLoadAppFromAsar=true`, `EnableEmbeddedAsarIntegrityValidation=true`, `GrantFileProtocolExtraPrivileges=false`.
- IPC: refs instead of paths. `writeAtomic` only accepts refs created by a save dialog (or the document's
  own file ref for "Save"), so a compromised renderer cannot write arbitrary paths.
- Batch output directory is chosen through a dialog in main. codec-host validates that every output path
  is inside it (normalised, no symlink escape) before writing. *As built (M4):* the renderer holds only
  ids for inputs, the output folder and watermark images; main plans file names (no folders, no
  characters a file system rejects); codec-host resolves the folder through links once and refuses any
  output that is not directly in it, starts with a dot, or is a link, writes to an exclusive `.part`
  file and renames it into place.

## 5. Privacy

- **No telemetry by default.** Opt-in crash reports scrub file paths, image data and EXIF. As built
  ([ADR-0009](adr/0009-opt-in-crash-reports.md)): off until Preferences › Privacy › "Send crash reports" is on,
  and never sent by a build without a DSN. A report holds the error type, a scrubbed message (home folder,
  user and host name, paths, image/project file names, data URLs, e-mail addresses and non-identifier quoted
  values removed), bundle-relative stack frames, the app version and channel, and the OS and architecture.
  No minidumps, breadcrumbs, user/install ids or host names; at most 10 per session, never stored.
- **Metadata on export:** default "Remove location (GPS)". "Remove all" strips EXIF/XMP/IPTC except the ICC
  profile and orientation-normalised pixels. The policy is shown in the export dialog every time.
- **AI stays local:** the model runs in-process. The only network call is the model download (which sends
  no image data), with explicit consent, and it can be avoided with the offline installer variant.
  *As built (M4):* main downloads only the registry's pinned URLs (`shared/models.ts`: a Hugging Face file
  at a fixed commit, its size and SHA-256), when the user asks, into `<userData>/models/`; a file that is
  not exactly those bytes is deleted. The renderer's CSP keeps `connect-src 'self'`: it never fetches.
- Recent-file thumbnails and recovery snapshots stay in `<userData>`. "Clear recent" and
  "Discard recovery" are available. Uninstall can remove all user data.

## 6. Integrity: updates & models

- Code-signed builds. electron-updater verifies signatures and hashes: the SHA-512 from the release manifest
  for every download, the installer's Authenticode publisher on Windows, and the app signature via
  Squirrel.Mac on macOS (an unsigned Mac build cannot update, by design).
- AI models: the URL, version, size and SHA-256 are pinned in `app/src/shared/models.json` (reviewed like
  code). Main downloads over HTTPS to a temp file, verifies the hash, then moves it into `models/`. The
  renderer loads models only via `app://models/` after a hash check at startup (cached).
- A model's license is recorded next to its hash. CI fails if a model's license is not in the allowlist
  (MIT, Apache-2.0, BSD-2/3-Clause).

## 7. Supply chain

- pnpm frozen lockfile, `onlyBuiltDependencies` (sharp, electron) for install scripts, Renovate, CodeQL,
  `pnpm audit`, gitleaks, SBOM per release, and Actions pinned by SHA.
- **sharp/libvips updates are security updates.** Track libvips CVEs and ship within 14 days of a critical
  fix in a bundled codec (for example a libwebp-class bug).

## 8. Security testing

| Activity | Frequency |
| --- | --- |
| Fuzzing: the PSD, `.iep`, image header, BMP and EXIF readers (fast-check), and damaged TIFFs through libvips (`codec-host/decode.test.ts`; a crash fails the test) | Every PR, in the unit tests. *Not yet:* a longer nightly run on a larger corpus (Jazzer.js) |
| Limits tests: bomb PNG, huge-dimension JPEG header, zip bomb `.iep`, PSD with absurd layer counts | Every PR |
| IPC abuse tests: calling `writeAtomic`/`batch.run` with forged refs or paths is rejected | Every PR |
| Electronegativity, CodeQL, dependency audit | Every PR |
| External review of isolation + protocol handler | Before v1.0 |
