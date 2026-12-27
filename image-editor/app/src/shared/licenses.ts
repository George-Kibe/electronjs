/**
 * What the app contains from others. The build makes the list (scripts/licenses.ts, docs/08 §2) and puts it beside
 * the page; Help › Third-Party Licenses shows it.
 */
export const LICENSES_FILE = 'licenses.json';

/** Chromium's own list, which comes with Electron: Chromium, Node.js, V8, FFmpeg and what they contain. */
export const CHROMIUM_LICENSES_FILE = 'LICENSES.chromium.html';

export type LicensedComponent = {
  name: string;
  /** Not known for what electron-builder adds to the installers. */
  version?: string;
  /** An SPDX expression, or the license's own name where SPDX has none. */
  license: string;
  url?: string;
  /** What it came with, for a library inside another component's binary. */
  partOf?: string;
  /** Where its source code is, for the licenses that ask for that (LGPL, MPL). */
  source?: string;
  note?: string;
  /** Keys of `LicenseList.texts`. */
  texts: string[];
};

export type LicenseList = {
  components: LicensedComponent[];
  /** Each license text once: many components share one. */
  texts: Record<string, string>;
};
