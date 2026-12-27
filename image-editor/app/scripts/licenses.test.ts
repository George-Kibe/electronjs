import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MODELS } from '../src/shared/models';
import { licenseList, licenseProblem, licensesText, packageFolder } from './licenses';

const app = join(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'ie-licenses-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** An app folder with these files. */
function folder(name: string, files: Record<string, string | object>): string {
  const root = join(temp, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}
const texts = join(app, 'licenses');

describe('the package of a bundled module', () => {
  it.each([
    [
      '/app/node_modules/.pnpm/react@19.3.0/node_modules/react/index.js',
      '/app/node_modules/.pnpm/react@19.3.0/node_modules/react',
    ],
    ['\0/app/node_modules/@img/colour/color.cjs?commonjs-es-import', '/app/node_modules/@img/colour'],
    ['C:\\app\\node_modules\\zod\\index.js?v=1', 'C:/app/node_modules/zod'],
    ['/app/src/renderer/src/main.tsx', null],
    ['\0vite/modulepreload-polyfill.js', null],
  ])('%s', (id, expected) => expect(packageFolder(id)).toBe(expected));
});

describe('which licenses may ship', () => {
  it.each(['MIT', 'ISC', 'Apache-2.0', '(MIT OR GPL-3.0)', 'MIT AND BSD-3-Clause'])('%s may', (license) =>
    expect(licenseProblem('some-package', license)).toBeNull(),
  );
  it.each(['GPL-3.0', 'AGPL-3.0-or-later', 'MIT AND GPL-3.0', 'LGPL-3.0-or-later', 'UNLICENSED', undefined])(
    '%s may not without a decision',
    (license) => expect(licenseProblem('some-package', license)).toContain('some-package'),
  );
  it('a decision is for one package and its license as it was read', () => {
    expect(licenseProblem('sax', 'BlueOak-1.0.0')).toBeNull();
    expect(licenseProblem('sax', 'GPL-3.0')).not.toBeNull();
    expect(licenseProblem('sax-js', 'BlueOak-1.0.0')).not.toBeNull();
  });
});

describe('the list', () => {
  const list = licenseList(app);
  const find = (name: string) => list.components.find((c) => c.name === name);

  it('has what is packed whole, what is inside it, and what is added', () => {
    for (const name of [
      'sharp',
      'electron-updater',
      'lazy-val',
      'tailwindcss',
      'libvips',
      'GLib',
      'Electron',
    ])
      expect(find(name), name).toBeDefined();
    for (const model of MODELS) expect(find(`${model.name} (AI model)`)).toBeDefined();
  });

  it('has every text of every component', () => {
    for (const c of list.components) {
      expect(c.texts.length, c.name).toBeGreaterThan(0);
      for (const key of c.texts) expect(list.texts[key]!.length, `${c.name}: ${key}`).toBeGreaterThan(100);
    }
  });

  it('says for the LGPL and the MPL where the source code is, and has both GNU texts', () => {
    const copyleft = list.components.filter((c) => /GPL|MPL/.test(c.license));
    expect(copyleft.length).toBeGreaterThan(8);
    for (const c of copyleft) {
      expect(c.source, c.name).toMatch(/^https:\/\//);
      if (c.license.includes('LGPL'))
        expect(c.texts.map((t) => list.texts[t]!.split('\n')[0]!.trim())).toEqual(
          expect.arrayContaining(['GNU LESSER GENERAL PUBLIC LICENSE', 'GNU GENERAL PUBLIC LICENSE']),
        );
    }
  });

  it('includes the packages of the bundles', () => {
    const react = join(app, 'node_modules', 'react');
    expect(find('react')).toBeUndefined();
    const withReact = licenseList(app, [react]);
    expect(withReact.components.map((c) => c.name)).toContain('react');
  });

  it('names what each system’s installers add', () => {
    const names = (platform: NodeJS.Platform) => licenseList(app, [], platform).components.map((c) => c.name);
    expect(names('win32')).toEqual(expect.arrayContaining(['NSIS', 'elevate']));
    expect(names('linux')).toContain('AppImage runtime');
    expect(names('darwin')).not.toContain('AppImage runtime');
  });

  it('as text: every component, and each license text once', () => {
    const text = licensesText(list, 'Licenses');
    for (const c of list.components) expect(text).toContain(`\n${c.name}${c.version ? ` ${c.version}` : ''}`);
    for (const t of Object.values(list.texts)) expect(text.split(`\n\n${t}\n`)).toHaveLength(2);
  });
});

describe('what stops the build', () => {
  const pkg = (name: string, more: object = {}) => ({ name, version: '1.0.0', license: 'MIT', ...more });

  it('a package without a license text', () => {
    const root = folder('no-text', {
      'package.json': pkg('app', { dependencies: { bare: '1' } }),
      'node_modules/bare/package.json': pkg('bare'),
    });
    expect(() => licenseList(root, [], 'linux', texts)).toThrow(/bare 1\.0\.0 comes without a license text/);
  });

  it('a dependency of a dependency with a license nobody has looked at', () => {
    const root = folder('gpl', {
      'package.json': pkg('app', { dependencies: { fine: '1' } }),
      'node_modules/fine/package.json': pkg('fine', { dependencies: { strict: '1' } }),
      'node_modules/fine/LICENSE': 'MIT License …',
      'node_modules/fine/node_modules/strict/package.json': pkg('strict', { license: 'GPL-3.0-only' }),
      'node_modules/fine/node_modules/strict/COPYING': 'GNU GENERAL PUBLIC LICENSE …',
    });
    expect(() => licenseList(root, [], 'linux', texts)).toThrow(/strict has the license GPL-3\.0-only/);
  });

  it('a new library in sharp’s binary', () => {
    const root = folder('new-library', {
      'package.json': pkg('app', { dependencies: { '@img/sharp-libvips-linux-x64': '1' } }),
      'node_modules/@img/sharp-libvips-linux-x64/package.json': pkg('@img/sharp-libvips-linux-x64', {
        license: 'LGPL-3.0-or-later',
      }),
      'node_modules/@img/sharp-libvips-linux-x64/versions.json': { glib: '2.90.0', jxl: '0.12.0' },
    });
    expect(() => licenseList(root, [], 'linux', texts)).toThrow(/sharp-libvips-linux-x64 contains jxl/);
  });

  it('an optional dependency that is not installed does not, a required one does', () => {
    const optional = folder('optional', {
      'package.json': pkg('app', { optionalDependencies: { '@img/sharp-darwin-arm64': '1' } }),
    });
    expect(() => licenseList(optional, [], 'linux', texts)).not.toThrow();
    const required = folder('required', { 'package.json': pkg('app', { dependencies: { gone: '1' } }) });
    expect(() => licenseList(required, [], 'linux', texts)).toThrow('gone is not installed');
  });
});

describe('THIRD_PARTY_NOTICES.md', () => {
  it('names every direct dependency', () => {
    const notices = readFileSync(join(app, '..', 'THIRD_PARTY_NOTICES.md'), 'utf8');
    const { dependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    for (const name of Object.keys(dependencies)) expect(notices).toContain(name);
  });
});
