# ADR-0013: Chromium decodes the common image formats, in a sandboxed worker

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** maintainer (chose browser-native decoding at the start of M5, 2026-11-30), Claude Code (the
  details; the ones worth a second look are under [For review](#for-review))
- **Related requirements:** NFR-SEC-01, FR-DOC-02, FR-DOC-09, FR-DOC-12, NFR-PERF-01
- **Amends:** [ADR-0008](0008-codec-host-utility-process.md) (which decoder runs where).
  [ADR-0004](0004-colour-management-srgb-8bit.md) is unchanged: LittleCMS still converts colours.

## Context

Decoding images is our main attack surface (docs/06 §1). ADR-0008 put sharp in its own process, so a crash
there is contained. But a `utilityProcess` that loads native modules does not run in Chromium's sandbox: a
memory-safety bug in libjpeg, libpng, libwebp, libaom or cgif would run code with the user's full rights.
Our renderer does run in the sandbox, and Chromium's own decoders are fuzzed continuously and patched with
every Electron release.

## Options considered

1. **Chromium's decoders in a renderer worker (chosen).** The common formats move into the sandbox. No new
   dependency. TIFF is not supported by Chromium.
2. **An OS sandbox around codec-host** (AppContainer, seatbelt, seccomp-bpf). Covers every format, but it is
   native code for three operating systems, and libvips needs a wide allowance.
3. **A hidden window only for decoding.** The strongest version of option 1: a crash would not close the
   editor, and a hijacked decoder would have no IPC bridge. It costs a second renderer process and a copy of
   the pixels between processes. The decode code would be the same, so it can still be added.

## Decision

PNG, JPEG, WebP, AVIF, GIF and BMP are decoded in a worker of the sandboxed renderer. Main reads the bytes and
parses nothing, as for `.iep` and PSD.

| Step | Where | What |
| --- | --- | --- |
| Recognise | renderer | The first bytes must match a format on our list. The file name is ignored. |
| Read the header | decode worker, our own JavaScript | Size, orientation, ICC profile, EXIF. Refuses more than 20,000 px a side or 400 MP before any decoder runs. |
| Decode | decode worker, Chromium | `createImageBitmap` on a file rebuilt from only the parts that hold the picture. BMP uses our own JavaScript decoder. |
| Read the pixels | decode worker, WebGL2 | In 2048 px tiles, straight alpha. |
| Convert colours | codec-host, LittleCMS | Only when the file has an ICC profile. It receives pixels and the profile, not the file. |

- **What Chromium sees.** For PNG, JPEG and WebP, metadata and colour tags are left out, and so is a PNG's
  animation. (An animated WebP keeps its frames: the picture is in them.) That keeps Chromium's parsers for
  those parts out of reach, and it makes orientation ours to apply for all three, so a Chromium update cannot
  change or double it. (Chromium ignores EXIF orientation in WebP; `imageOrientation: 'none'` no longer turns
  it off elsewhere.) For AVIF, Chromium applies the container's rotation.
- **sharp still decodes** TIFF, which Chromium cannot, and CMYK JPEG, which Chromium converts very differently
  (up to 135 levels off). codec-host checks the content itself and refuses anything else.
- **No fallback to sharp.** A file Chromium rejects is an error. Otherwise a deliberately broken PNG would be
  a way back to the decoder we are moving away from.
- **A fallback for colour only.** If codec-host dies while converting, Chromium converts instead.
- **Clipboard images** take the same path.

Rejected ways to read the pixels, because they change them: a 2D canvas and `VideoFrame.copyTo` premultiply
(errors up to 255 at low alpha), and `ImageDecoder` converts JPEG and WebP chroma differently (up to 11).

### Measured (Electron 44, this decoder against sharp's import)

| Input | Largest difference in any channel |
| --- | --- |
| PNG: 1 to 16 bits, grey, palette, tRNS, interlaced, random alpha | 0 |
| JPEG: 4:4:4, 4:2:0, progressive, grey, all eight orientations | 0 |
| WebP: lossless, lossy, alpha, animated (first frame). GIF | 0 |
| AVIF | 1 (10-bit: 2), rounding in YUV to RGB |
| Any of these with an ICC profile, converted in codec-host | 0 (AVIF as above) |
| The colour fallback, 30 RGB and grey profiles | 3 or less for ordinary ones; more for unusual ones and for AVIF |

24 MP JPEG: about 330 ms to pixels (sharp: 150 ms), within NFR-PERF-01's 1.5 s. The largest document allowed,
20,000 × 20,000: 4.4 s and 3.2 GB at the peak.

## Consequences

- Positive: a crafted PNG, JPEG, WebP, AVIF or GIF now meets a sandboxed decoder instead of one with the user's
  rights. Opening them no longer starts codec-host unless they carry a profile.
- Positive: 16-bit PNGs with a profile open in the right colours. sharp left them in Display P3 values. The
  same bug is fixed for 16-bit TIFF and for batch.
- Changed: the area a GIF's first frame leaves uncovered is transparent, as in browsers. It was black.
- Negative: a decoder crash, or running out of memory, now takes down the editor's page instead of codec-host.
  Main then offers to reload the window (`main/renderer-gone.ts`; before this change it stayed blank, and with
  unsaved changes it could not even be closed), and autosave recovery (FR-DOC-10) brings unsaved work back.
- Remaining risk: **batch still decodes every format with sharp**, as do TIFF and CMYK JPEG, and LittleCMS
  still parses ICC profiles, all outside the sandbox. sharp updates stay security updates (docs/06 §7).

## For review

1. CMYK JPEG stays with sharp. The plan named only TIFF.
2. The colour fallback uses Chromium's converter, not the LittleCMS that ADR-0004 names. It runs only where the
   open would otherwise fail.
3. Batch could decode the same way from the Batch window, as background removal already does (ADR-0011). It is
   the largest remaining risk, and would be its own slice.
