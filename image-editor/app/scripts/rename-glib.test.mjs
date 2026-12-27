import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { installedSharp, isGlibName, linuxBuilds, renameGlib, symbolsOf } from './rename-glib.mjs';

// `pnpm install` has already run the script. That sharp then works in Electron is for the E2E tests on a system
// whose glib clashes with the bundled one (Ubuntu 26.04).
describe.runIf(process.platform === 'linux')('the glib inside sharp’s libvips (ADR-0014)', () => {
  const builds = linuxBuilds(installedSharp()).map((b) => [readFileSync(b.libvips), readFileSync(b.addon)]);

  it('shares no name with the system’s, and has what the addon calls', () => {
    expect(builds.length).toBeGreaterThan(0);
    for (const [libvips, addon] of builds) {
      const symbols = [symbolsOf(libvips), symbolsOf(addon)];
      expect(symbols.flat().filter((s) => isGlibName(s.name))).toEqual([]);
      const exported = new Set(symbols[0].filter((s) => s.defined).map((s) => s.name));
      const called = symbols[1].filter((s) => !s.defined && s.name.startsWith('v_')).map((s) => s.name);
      expect(called).toContain('v_object_unref');
      expect(called.filter((name) => !exported.has(name))).toEqual([]);
    }
  });

  it('is renamed only once, also when an update brings only a new addon', () => {
    for (const files of builds) {
      const [libvips, addon] = files.map((f) => Buffer.from(f));
      expect(renameGlib(libvips, addon)).toBe(0);
      for (const name of ['v_free', 'v_object_unref']) {
        const at = addon.indexOf(`\0${name}\0`, 0, 'latin1');
        expect(at).toBeGreaterThan(0);
        addon.write('g', at + 1, 'latin1'); // as downloaded
      }
      expect(renameGlib(libvips, addon)).toBe(2);
      expect([libvips.equals(files[0]), addon.equals(files[1])]).toEqual([true, true]);
    }
  });

  it('loads with every name looked up at once, by the system’s own loader', () => {
    const load = "process.stdout.write(require('sharp').versions.vips)";
    const env = { ...process.env, LD_BIND_NOW: '1' };
    expect(execFileSync(process.execPath, ['-e', load], { env, encoding: 'utf8' })).toMatch(/^8\./);
  });
});
