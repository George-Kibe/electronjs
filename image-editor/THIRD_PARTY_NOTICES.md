# Third-Party Notices — ImageEditor

ImageEditor's own source code is MIT-licensed. The app also contains the work of others. This page is an overview.
The complete list has every part with its version, its license text and, for the LGPL and the MPL, the address of its
source code:

- in the app, under **Help › Third-Party Licenses** (on macOS in the ImageEditor menu);
- on each release page, as `ImageEditor-<version>-licenses-<system>.txt`.

Every build makes that list from what it really packs ([`app/scripts/licenses.ts`](app/scripts/licenses.ts)). It stops
when a part has no license text, or a license that nobody has looked at.

| Component | Purpose | License | Notes |
| --- | --- | --- | --- |
| [Electron](https://www.electronjs.org/) | Runtime: Chromium, Node.js, V8, FFmpeg | MIT, BSD-3-Clause, LGPL-2.1 and others | Chromium's own list, `LICENSES.chromium.html`, is installed with the app |
| [sharp](https://sharp.pixelplumbing.com/) | TIFF and CMYK JPEG, ICC conversion, encoding, batch | Apache-2.0 | Its binaries contain **libvips** and 27 more libraries: LGPL (see below), MPL-1.1 (cairo), MIT, BSD and similar |
| [electron-updater](https://github.com/electron-userland/electron-builder) | Auto-update | MIT | Its dependencies are MIT or ISC, except `argparse` (Python-2.0) and `sax` (BlueOak-1.0.0) |
| [electron-log](https://github.com/megahertz/electron-log) | Log files | MIT | |
| [zod](https://zod.dev/) | Checks of messages and files | MIT | |
| [fflate](https://github.com/101arrowz/fflate) | The `.iep` zip container | MIT | |
| [ag-psd](https://github.com/Agamnentzar/ag-psd) | PSD files | MIT | Uses `pako` (MIT and Zlib) |
| [onnxruntime-web](https://onnxruntime.ai/) | On-device AI | MIT | |
| [React](https://react.dev/), [Tailwind CSS](https://tailwindcss.com/) | User interface | MIT | |
| [IS-Net](https://github.com/xuebinqin/DIS), [U²-Net small](https://github.com/xuebinqin/U-2-Net) | AI models | Apache-2.0 | Downloaded when the user asks, or part of the offline installer ([ADR-0006](docs/adr/0006-on-device-ai-models.md)) |
| [AppImage runtime](https://github.com/AppImage/type2-runtime) | Start of the AppImage | MIT | Contains libfuse (LGPL-2.1) |
| [NSIS](https://nsis.sourceforge.io/) | Windows installer | Zlib and others | Contains the plug-ins StdUtils and Nsis7z (LGPL-2.1-or-later) |

## Libraries under the LGPL

libvips and seven libraries in it (GLib, Pango, GNU FriBidi, librsvg, libheif, libexif, proxy-libintl) are used under
the LGPL, version 3 or later. They are linked dynamically: sharp loads them from a shared library in a file of its
own, in `resources/app.asar.unpacked/node_modules/@img/`, which can be replaced with a changed version. The list in
the app has the address of the source code of each, and of the scripts that sharp's libvips was built with.

## Licenses that needed a look

[AGENTS.md](../AGENTS.md) names the licenses that need no decision: MIT, Apache-2.0, BSD, ISC, and the LGPL for
dynamic linking. Three packages in the app have another one: `argparse` (Python-2.0), `sax` (BlueOak-1.0.0) and `pako`
(MIT and Zlib). All three are permissive: they ask only that their text is kept.
