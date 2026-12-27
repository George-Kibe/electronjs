# License texts

Texts for parts of the app that come without one: the libraries inside sharp's libvips, onnxruntime, npm packages
without a license file, the AI models, and what electron-builder adds to the installers. All other texts are taken
from the npm packages during the build. [`scripts/licenses.ts`](../scripts/licenses.ts) says which text is for which
part, and stops the build when one is missing.

The files are copies from the projects themselves (only line ends and spaces at line ends were made the same):

| File                                     | From                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `aom`, `aom-patents`                     | libaom 3.15.1, `LICENSE` and `PATENTS`                                                |
| `apache-2.0`                             | apache.org                                                                            |
| `appimage-runtime`                       | AppImage/type2-runtime, `LICENSE`                                                     |
| `cairo`                                  | cairo 1.18.6, `COPYING-MPL-1.1` (cairo may be used under the LGPL 2.1 or the MPL 1.1) |
| `cgif`                                   | cgif 0.5.4                                                                            |
| `elevate`                                | jpassing/elevate: its MIT license leaves the name open, so the author's is filled in  |
| `expat`                                  | Expat 2.8.5                                                                           |
| `fontconfig`                             | Fontconfig 2.15.0                                                                     |
| `freetype`                               | FreeType 2.14.3, `FTL.TXT`                                                            |
| `gpl-3.0`, `lgpl-2.1`, `lgpl-3.0`        | gnu.org                                                                               |
| `harfbuzz`                               | HarfBuzz 14.5.0                                                                       |
| `highway`                                | Highway 1.4.0                                                                         |
| `lazy-val`                               | The package names the MIT license and its author, but has no text                     |
| `lcms`                                   | Little CMS 2.19.1                                                                     |
| `libarchive`                             | libarchive 3.8.9                                                                      |
| `libffi`                                 | libffi 3.8.0                                                                          |
| `libimagequant`                          | lovell/libimagequant 2.4.1                                                            |
| `libnsgif`                               | libvips 8.18.7, `libvips/foreign/libnsgif`                                            |
| `libpng`                                 | libpng 1.6.58                                                                         |
| `libtiff`                                | libtiff 4.7.2                                                                         |
| `libultrahdr`                            | libultrahdr 2.0.2                                                                     |
| `libwebp`, `libwebp-patents`             | libwebp 1.6.0, `COPYING` and `PATENTS`                                                |
| `libxml2`                                | libxml2 2.15.4                                                                        |
| `mozjpeg`, `mozjpeg-ijg`                 | MozJPEG 0826579, `LICENSE.md` and `README.ijg`                                        |
| `nsis`                                   | NSIS, `COPYING`                                                                       |
| `onnxruntime`, `onnxruntime-third-party` | onnxruntime 1.31.1, `LICENSE` and `ThirdPartyNotices.txt`                             |
| `pixman`                                 | pixman 0.46.4                                                                         |
| `zlib-ng`                                | zlib-ng 2.3.3                                                                         |
