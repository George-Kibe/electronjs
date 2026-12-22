# ADR-0014: On Linux, the glib inside sharp's libvips gets names of its own

- **Status:** Proposed (implemented; for the maintainer to approve before it is merged)
- **Date:** 2026-12-22
- **Deciders:** maintainer (to confirm), Claude Code (author)
- **Related requirements:** NFR-COMP-01, FR-DOC-02, FR-BAT-01; ADR-0008, ADR-0013

## Context

On newer Linux systems codec-host crashes as soon as sharp reads an image (exit code 139). On Ubuntu 26.04 this
happens every time, in development and in the packaged app. TIFF and CMYK JPEG files do not open, every Batch run
fails, and colour profiles are converted by Chromium instead of LittleCMS. Before ADR-0013 no image opened at all.
NFR-COMP-01 asks for Ubuntu 22.04 and later.

The cause is two copies of glib in one process. Electron loads the system's, which GTK and D-Bus need. sharp's
libvips has its own inside and exports about 1,800 of its symbols, nearly all under names the system's copy uses
too. libvips' own calls stay inside. But sharp's addon calls seven functions by name, `g_object_ref` among them,
and the loader finds the system's first, which is then handed objects that the other copy made. Whether that
crashes depends on the system's version: 2.88 on Ubuntu 26.04 does, 2.80 on Ubuntu 24.04 (our CI) mostly does not.

It will not be fixed for us. Electron closed the report on 2026-12-07 ([electron#46323][e]): a module that brings
its own glib has to keep it apart, for example by renaming its symbols. sharp's official builds cannot rename them,
because sharp also works with a libvips installed on the system ([sharp#4522][s]).

[e]: https://github.com/electron/electron/issues/46323
[s]: https://github.com/lovell/sharp/issues/4522

## Options considered

1. **Rename the symbols in the installed files (chosen).** The same native code at the same speed. We change a
   third-party binary, which needs care and a licence notice.
2. **sharp's WebAssembly build on Linux.** Nothing to change, and it works in codec-host on Ubuntu 26.04. But JPEG,
   PNG and WebP export take 1.2 to 2.3 times as long, and AVIF 4 to 6 times (16 s instead of 2.5 s for one
   megapixel).
3. **A community build with renamed symbols** (`@janhapke/sharp-electron`). The same idea, but native code compiled
   by one person outside both projects, in the process that reads untrusted files.
4. **The system's own libvips.** sharp would have to be compiled on each user's machine.
5. **codec-host as a plain Node process.** Only one glib then, but the app would ship a second Node and lose the
   MessagePorts that carry the pixels.
6. **`RTLD_DEEPBIND` or `LD_PRELOAD`.** Tried here and by sharp's maintainers: it still crashes.

## Decision

`app/scripts/rename-glib.mjs` runs after every install (`postinstall`) and turns `g_*` into `v_*`: every such symbol
that libvips exports, and the seven that the addon calls. The new names are as long as the old ones, so the files
are edited in place. In libvips about 21 KB of 18.7 MB change: letters in the list of names, and the table that
finds a symbol by its name. In the addon 7 bytes change. No code changes.

- Development, tests and packages use the same files. Both x64 and arm64 are changed when both are installed.
- pnpm's store, which other projects share, is not touched.
- If the files do not look as expected, the install fails. `check-packaged.mjs` refuses a Linux package in which
  the glib is not renamed.
- The E2E tests also run on Ubuntu 26.04, on the built and on the packaged app.

**Licence.** libvips is LGPL-3.0-or-later and glib LGPL-2.1-or-later. Both allow a changed copy if we say what we
changed and give its source, and users must be able to replace the library. `THIRD_PARTY_NOTICES.md` describes the
change and the script is its source. Whoever puts in another build of libvips can run the script on it.

## Consequences

- Positive: TIFF, CMYK JPEG, colour profiles and Batch work on newer systems, as fast as elsewhere.
- Negative: an update of sharp can change how the files look. The install or the tests then fail, and the script
  has to be adapted. The WebAssembly build is the fallback if that ever becomes too much work.
- Follow-up, before the first release: the packages have to carry `THIRD_PARTY_NOTICES.md` and the text of the LGPL.
  They do not yet, on any system, with or without this change (the licence bundle in docs/08 §3).
- Follow-up: remove the script if sharp's own builds stop exporting glib.

## For review

1. The licence point above: we would distribute a modified LGPL library.
2. Changing the names in a binary at all, rather than accepting the slower WebAssembly build.
