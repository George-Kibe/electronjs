import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Plugin, Rollup } from 'vite';
import { LICENSES_FILE, type LicensedComponent, type LicenseList } from '../src/shared/licenses';
import { MODELS } from '../src/shared/models';

/**
 * The list of everything from others that the app contains, with its licenses (docs/08 §2). The build makes it from
 * what it really packs: the packages with a module in a bundle, the production dependencies (packed whole), the
 * libraries inside sharp's binaries, Electron, the AI models, and what electron-builder adds. A component without
 * a license text, or with a license nobody has looked at, stops the build.
 */

type PackageJson = {
  name: string;
  version: string;
  license?: string;
  homepage?: string;
  repository?: string | { url?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

/** The licenses that need no decision (AGENTS.md). */
const ALLOWED = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC']);

/** Packages with another license, each one read: permissive, or the LGPL for a library that is linked dynamically. */
const ACCEPTED: ReadonlyArray<[name: RegExp, license: string]> = [
  [/^argparse$/, 'Python-2.0'],
  [/^pako$/, '(MIT AND Zlib)'],
  [/^sax$/, 'BlueOak-1.0.0'],
  [/^@img\/sharp-libvips-/, 'LGPL-3.0-or-later'],
  [/^@img\/sharp-win32-/, 'Apache-2.0 AND LGPL-3.0-or-later'],
];

/** Packages that end up in a bundle without a module of their own: Tailwind's base styles are in the CSS. */
const WITHOUT_MODULES = ['tailwindcss'];

/** Texts (in licenses/) for packages that come without one. */
const PACKAGE_TEXTS: Record<string, string[]> = {
  'lazy-val': ['lazy-val'],
  // Its files also contain the native onnxruntime, compiled to WebAssembly, and with it what that is made of.
  'onnxruntime-web': ['onnxruntime', 'onnxruntime-third-party'],
};

const LGPL = ['lgpl-3.0', 'gpl-3.0'];
const REPLACEABLE =
  'A shared library in a file of its own: you may replace it with a version you have changed.';
const minor = (version: string) => version.split('.').slice(0, 2).join('.');

type Part = Omit<LicensedComponent, 'version' | 'source' | 'partOf'> & {
  source?: (version: string) => string;
};

/**
 * The libraries inside sharp's libvips, by their names in its versions.json. Licenses as in sharp-libvips'
 * THIRD-PARTY-NOTICES.md; sources as in its build script.
 */
const LIBVIPS_PARTS: Record<string, Part> = {
  aom: {
    name: 'libaom',
    license: 'BSD-2-Clause',
    url: 'https://aomedia.googlesource.com/aom',
    texts: ['aom', 'aom-patents'],
  },
  archive: {
    name: 'libarchive',
    license: 'BSD-2-Clause',
    url: 'https://www.libarchive.org',
    texts: ['libarchive'],
  },
  cairo: {
    name: 'cairo',
    license: 'MPL-1.1',
    url: 'https://www.cairographics.org',
    source: (v) => `https://cairographics.org/releases/cairo-${v}.tar.xz`,
    texts: ['cairo'],
  },
  cgif: { name: 'cgif', license: 'MIT', url: 'https://github.com/dloebl/cgif', texts: ['cgif'] },
  exif: {
    name: 'libexif',
    license: 'LGPL-3.0-or-later',
    url: 'https://libexif.github.io',
    source: (v) => `https://github.com/libexif/libexif/releases/download/v${v}/libexif-${v}.tar.xz`,
    texts: LGPL,
  },
  expat: { name: 'Expat', license: 'MIT', url: 'https://libexpat.github.io', texts: ['expat'] },
  ffi: { name: 'libffi', license: 'MIT', url: 'https://sourceware.org/libffi', texts: ['libffi'] },
  fontconfig: {
    name: 'Fontconfig',
    license: 'Fontconfig License (permissive)',
    url: 'https://www.freedesktop.org/wiki/Software/fontconfig',
    texts: ['fontconfig'],
  },
  freetype: {
    name: 'FreeType',
    license: 'FTL',
    url: 'https://freetype.org',
    texts: ['freetype'],
  },
  fribidi: {
    name: 'GNU FriBidi',
    license: 'LGPL-3.0-or-later',
    url: 'https://github.com/fribidi/fribidi',
    source: (v) => `https://github.com/fribidi/fribidi/releases/download/v${v}/fribidi-${v}.tar.xz`,
    texts: LGPL,
  },
  glib: {
    name: 'GLib',
    license: 'LGPL-3.0-or-later',
    url: 'https://docs.gtk.org/glib',
    source: (v) => `https://download.gnome.org/sources/glib/${minor(v)}/glib-${v}.tar.xz`,
    texts: LGPL,
  },
  harfbuzz: {
    name: 'HarfBuzz',
    license: 'MIT-Modern-Variant',
    url: 'https://harfbuzz.github.io',
    texts: ['harfbuzz'],
  },
  heif: {
    name: 'libheif',
    license: 'LGPL-3.0-or-later',
    url: 'https://github.com/strukturag/libheif',
    source: (v) => `https://github.com/strukturag/libheif/releases/download/v${v}/libheif-${v}.tar.gz`,
    texts: LGPL,
  },
  highway: {
    name: 'Highway',
    license: 'Apache-2.0 OR BSD-3-Clause',
    url: 'https://github.com/google/highway',
    texts: ['highway'],
  },
  imagequant: {
    name: 'libimagequant',
    license: 'BSD-2-Clause',
    url: 'https://github.com/lovell/libimagequant',
    texts: ['libimagequant'],
  },
  lcms: { name: 'Little CMS', license: 'MIT', url: 'https://www.littlecms.com', texts: ['lcms'] },
  mozjpeg: {
    name: 'MozJPEG',
    license: 'IJG AND BSD-3-Clause AND Zlib',
    url: 'https://github.com/mozilla/mozjpeg',
    note: 'This software is based in part on the work of the Independent JPEG Group.',
    texts: ['mozjpeg', 'mozjpeg-ijg'],
  },
  pango: {
    name: 'Pango',
    license: 'LGPL-3.0-or-later',
    url: 'https://www.gtk.org/docs/architecture/pango',
    source: (v) => `https://download.gnome.org/sources/pango/${minor(v)}/pango-${v}.tar.xz`,
    texts: LGPL,
  },
  pixman: { name: 'pixman', license: 'MIT', url: 'https://www.pixman.org', texts: ['pixman'] },
  png: { name: 'libpng', license: 'libpng-2.0', url: 'http://www.libpng.org', texts: ['libpng'] },
  'proxy-libintl': {
    name: 'proxy-libintl',
    license: 'LGPL-3.0-or-later',
    url: 'https://github.com/frida/proxy-libintl',
    source: (v) => `https://github.com/frida/proxy-libintl/archive/${v}.tar.gz`,
    texts: LGPL,
  },
  rsvg: {
    name: 'librsvg',
    license: 'LGPL-3.0-or-later',
    url: 'https://gitlab.gnome.org/GNOME/librsvg',
    source: (v) => `https://download.gnome.org/sources/librsvg/${minor(v)}/librsvg-${v}.tar.xz`,
    note: 'Contains Rust libraries under the MIT or Apache-2.0 license; Cargo.lock in its source code lists them.',
    texts: LGPL,
  },
  tiff: {
    name: 'libtiff',
    license: 'libtiff',
    url: 'https://libtiff.gitlab.io/libtiff',
    texts: ['libtiff'],
  },
  uhdr: {
    name: 'libultrahdr',
    license: 'Apache-2.0 AND MIT',
    url: 'https://github.com/google/libultrahdr',
    texts: ['libultrahdr'],
  },
  vips: {
    name: 'libvips',
    license: 'LGPL-3.0-or-later',
    url: 'https://www.libvips.org',
    source: (v) => `https://github.com/libvips/libvips/releases/download/v${v}/vips-${v}.tar.xz`,
    note: 'Contains libnsgif (MIT).',
    texts: [...LGPL, 'libnsgif'],
  },
  webp: {
    name: 'libwebp',
    license: 'BSD-3-Clause',
    url: 'https://developers.google.com/speed/webp',
    texts: ['libwebp', 'libwebp-patents'],
  },
  xml2: {
    name: 'libxml2',
    license: 'MIT',
    url: 'https://gitlab.gnome.org/GNOME/libxml2',
    texts: ['libxml2'],
  },
  'zlib-ng': {
    name: 'zlib-ng',
    license: 'Zlib',
    url: 'https://github.com/zlib-ng/zlib-ng',
    texts: ['zlib-ng'],
  },
};

/** What electron-builder adds to the packages of a system. */
const INSTALLER_PARTS: Partial<Record<NodeJS.Platform, LicensedComponent[]>> = {
  linux: [
    {
      name: 'AppImage runtime',
      license: 'MIT',
      url: 'https://github.com/AppImage/type2-runtime',
      source: 'https://github.com/AppImage/type2-runtime',
      note: 'In the AppImage only. Contains musl, libfuse (LGPL-2.1), squashfuse, zstd and zlib.',
      texts: ['appimage-runtime', 'lgpl-2.1'],
    },
  ],
  win32: [
    {
      name: 'NSIS',
      license: 'Zlib AND bzip2-1.0.6 AND CPL-1.0',
      url: 'https://nsis.sourceforge.io',
      note: 'The installer and the uninstaller. Contains the plug-ins StdUtils and Nsis7z (LGPL-2.1-or-later).',
      source: 'https://github.com/electron-userland/electron-builder-binaries',
      texts: ['nsis', 'lgpl-2.1'],
    },
    {
      name: 'elevate',
      license: 'MIT',
      url: 'https://github.com/jpassing/elevate',
      note: 'Starts the installer of an update for all users.',
      texts: ['elevate'],
    },
  ],
};

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as PackageJson;

/** The folder of the package that a bundled module is from; null for the app's own files and generated code. */
export function packageFolder(moduleId: string): string | null {
  // `\0` marks a module that a plugin wraps, and `?…` how it is loaded; the file is the same.
  const file = moduleId.replace(/^\0/, '').replace(/\?.*$/, '').replaceAll('\\', '/');
  return /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? null;
}

/** A package as `from` would load it, looked for in each node_modules folder on the way up. */
function findPackage(from: string, name: string): string | null {
  for (let folder = from; ; folder = dirname(folder)) {
    const found = join(folder, 'node_modules', name);
    if (existsSync(join(found, 'package.json'))) return realpathSync(found);
    if (folder === dirname(folder)) return null;
  }
}

/** The production dependencies with all of theirs: electron-builder packs exactly these folders. */
export function productionPackages(root: string): Set<string> {
  const found = new Set<string>();
  const visit = (folder: string) => {
    const { dependencies = {}, optionalDependencies = {} } = readJson(join(folder, 'package.json'));
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
      const next = findPackage(folder, name);
      // Optional: sharp's binaries for the other systems are not installed here.
      if (!next && !(name in optionalDependencies)) throw new Error(`${name} is not installed`);
      if (!next || found.has(next)) continue;
      found.add(next);
      visit(next);
    }
  };
  visit(root);
  return found;
}

/** Why a package may not ship, or null. `A OR B` needs one license that is allowed, `A AND B` both. */
export function licenseProblem(name: string, license: string | undefined): string | null {
  if (!license) return `${name} names no license`;
  if (ACCEPTED.some(([pattern, accepted]) => pattern.test(name) && license === accepted)) return null;
  const allowed = license
    .replace(/^\((.*)\)$/, '$1')
    .split(' OR ')
    .some((choice) => choice.split(' AND ').every((one) => ALLOWED.has(one)));
  return allowed ? null : `${name} has the license ${license}, which nobody has looked at yet`;
}

function addressOf({ homepage, repository }: PackageJson): string | undefined {
  const url = homepage ?? (typeof repository === 'string' ? repository : repository?.url);
  if (!url) return undefined;
  if (/^[\w.-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url}`;
  return url
    .replace(/^git\+/, '')
    .replace(/^(git|ssh):\/\/(git@)?/, 'https://')
    .replace(/\.git$/, '');
}

/**
 * The list for a build. `bundled` are the package folders with a module in a bundle; `ownTexts` is the folder with
 * the license texts that the packages lack.
 */
export function licenseList(
  root: string,
  bundled: Iterable<string> = [],
  platform: NodeJS.Platform = process.platform,
  ownTexts = join(root, 'licenses'),
): LicenseList {
  const list: LicenseList = { components: [], texts: {} };
  const problems: string[] = [];
  const keys = new Map<string, string>(); // text → its key
  const addText = (key: string, text: string): string => {
    const clean = text.replace(/\r\n?/g, '\n').trim();
    if (!clean) problems.push(`${key} is empty`);
    if (!keys.has(clean)) {
      keys.set(clean, key);
      list.texts[key] = clean;
    }
    return keys.get(clean)!;
  };
  const ownText = (name: string) => addText(name, readFileSync(join(ownTexts, `${name}.txt`), 'utf8'));
  const seen = new Set<string>();
  const add = (component: LicensedComponent) => {
    const key = `${component.name}@${component.version}`;
    // sharp's binaries for two architectures contain the same libraries.
    if (seen.has(key)) return;
    seen.add(key);
    list.components.push(component);
  };

  const folders = new Set([...bundled].map((folder) => realpathSync(folder)));
  for (const name of WITHOUT_MODULES) {
    const folder = findPackage(root, name);
    if (folder) folders.add(folder);
  }
  for (const folder of productionPackages(root)) folders.add(folder);

  for (const folder of folders) {
    const json = readJson(join(folder, 'package.json'));
    const { name, version, license } = json;
    const problem = licenseProblem(name, license);
    if (problem) problems.push(problem);
    const lgpl = license?.includes('LGPL') ?? false;
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((f) => f.isFile() && /^(licen[cs]e|copying|copyright|notice|patents)/i.test(f.name))
      .map((f) => addText(`${name} ${version} ${f.name}`, readFileSync(join(folder, f.name), 'utf8')));
    const texts = [...files, ...(PACKAGE_TEXTS[name] ?? []).map(ownText), ...(lgpl ? LGPL.map(ownText) : [])];
    if (!texts.length) problems.push(`${name} ${version} comes without a license text: add it to licenses/`);
    const url = addressOf(json);
    add({
      name,
      version,
      license: license ?? '',
      ...(url ? { url } : {}),
      ...(lgpl ? { note: REPLACEABLE, source: libvipsSource(root, json) } : {}),
      texts,
    });
    // sharp's binaries: the libraries that are in them.
    const parts = join(folder, 'versions.json');
    if (!name.startsWith('@img/') || !existsSync(parts)) continue;
    for (const [key, partVersion] of Object.entries(
      JSON.parse(readFileSync(parts, 'utf8')) as Record<string, string>,
    )) {
      const part = LIBVIPS_PARTS[key];
      if (!part) {
        problems.push(`${name} contains ${key}: add its license to LIBVIPS_PARTS`);
        continue;
      }
      const { source, ...rest } = part;
      add({
        ...rest,
        version: partVersion,
        partOf: 'sharp',
        ...(source ? { source: source(partVersion) } : {}),
        texts: part.texts.map(ownText),
      });
    }
  }

  const electron = findPackage(root, 'electron');
  if (electron) {
    const json = readJson(join(electron, 'package.json'));
    add({
      name: 'Electron',
      version: json.version,
      license: json.license ?? '',
      url: 'https://www.electronjs.org',
      source: `https://github.com/electron/electron/tree/v${json.version}`,
      note: 'Contains Chromium, Node.js, V8, FFmpeg (LGPL-2.1-or-later) and more, whose licenses are in a file of their own.',
      texts: [addText('Electron', readFileSync(join(electron, 'LICENSE'), 'utf8'))],
    });
  }
  for (const model of MODELS)
    add({
      name: `${model.name} (AI model)`,
      version: /\/resolve\/([0-9a-f]{8})/.exec(model.url)?.[1] ?? '',
      license: model.license,
      url: model.source,
      note: 'Downloaded only when you choose it, or part of the offline installer.',
      texts: [ownText('apache-2.0')],
    });
  for (const part of INSTALLER_PARTS[platform] ?? []) add({ ...part, texts: part.texts.map(ownText) });

  if (problems.length) throw new Error(`Third-party licenses:\n- ${problems.join('\n- ')}`);
  list.components.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return list;
}

/** The scripts that sharp's libvips was built with, which name the source code of every library in it. */
function libvipsSource(root: string, binary: PackageJson): string {
  const sharp = findPackage(root, 'sharp');
  const { optionalDependencies = {} } = sharp ? readJson(join(sharp, 'package.json')) : {};
  // On Windows the libraries are in sharp's own package, whose version is not theirs.
  const version = binary.name.includes('libvips')
    ? binary.version
    : optionalDependencies['@img/sharp-libvips-linux-x64'];
  return `https://github.com/lovell/sharp-libvips/tree/v${version}`;
}

/** The same list as one text file, for the release page. */
export function licensesText({ components, texts }: LicenseList, title: string): string {
  const keys = Object.keys(texts);
  const number = new Map(keys.map((key, i) => [key, i + 1]));
  const line = '='.repeat(80);
  const entry = (c: LicensedComponent) =>
    [
      `${c.name}${c.version ? ` ${c.version}` : ''}${c.partOf ? ` (in ${c.partOf})` : ''}`,
      `  License: ${c.license} (text ${c.texts.map((t) => number.get(t)).join(', ')})`,
      ...(c.url ? [`  ${c.url}`] : []),
      ...(c.source ? [`  Source code: ${c.source}`] : []),
      ...(c.note ? [`  ${c.note}`] : []),
    ].join('\n');
  return [
    title,
    '',
    'The components, then the license texts they refer to. The licenses of Chromium, Node.js and what they contain',
    'are in LICENSES.chromium.html, which is installed with the app.',
    '',
    components.map(entry).join('\n\n'),
    ...keys.map((key) => `\n${line}\nText ${number.get(key)}\n${line}\n\n${texts[key]}`),
    '',
  ].join('\n');
}

/**
 * Build plugins: `collect()` notes the packages in a bundle, and goes into each of them. `write()` goes into the
 * page's, which is made last: it puts the list beside the page, and the same as a text file into the build folder.
 */
export function licensePlugins(root: string): { collect: () => Plugin; write: () => Plugin } {
  const bundled = new Set<string>();
  const note = (bundle: Rollup.OutputBundle) => {
    for (const file of Object.values(bundle))
      for (const id of file.type === 'chunk' ? file.moduleIds : []) {
        const folder = packageFolder(id);
        if (folder) bundled.add(folder);
      }
  };
  let list: LicenseList | null = null;
  return {
    collect: () => ({
      name: 'licenses:collect',
      apply: 'build',
      generateBundle: (_options, bundle) => note(bundle),
    }),
    write: () => ({
      name: 'licenses:write',
      apply: 'build',
      generateBundle(_options, bundle) {
        note(bundle);
        list = licenseList(root, bundled);
        this.emitFile({ type: 'asset', fileName: LICENSES_FILE, source: JSON.stringify(list) });
      },
      writeBundle(options) {
        if (!list || !options.dir) return;
        const { version } = readJson(join(root, 'package.json'));
        writeFileSync(
          join(dirname(options.dir), 'licenses.txt'),
          licensesText(list, `Third-party licenses of ImageEditor ${version}`),
        );
      },
    }),
  };
}
