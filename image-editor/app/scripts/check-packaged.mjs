// Release check (docs/08 §2): every packaged app bundles sharp's native binaries for its own platform and
// architecture, outside the asar, and no others. A build that misses them opens no images, so the release must
// stop here. Installers stay under 150 MB (NFR-SIZE-01).
// Usage: node scripts/check-packaged.mjs [dist] [--offline]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isGlibName, linuxBuilds, symbolsOf } from './rename-glib.mjs';

const dist = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'dist';
const resourcesOf = (dir) =>
  dir.startsWith('mac')
    ? join(dist, dir, 'ImageEditor.app', 'Contents', 'Resources')
    : join(dist, dir, 'resources');

/** `win-arm64-unpacked` → win32/arm64, `mac` → darwin/x64, `linux-unpacked` → linux/x64 … */
function targetOf(dir) {
  const platform = dir.startsWith('win') ? 'win32' : dir.startsWith('mac') ? 'darwin' : 'linux';
  const arch = /arm64/.test(dir) ? 'arm64' : 'x64';
  return { platform, arch };
}

const builds = readdirSync(dist).filter((d) => /^(win|linux)(-arm64)?-unpacked$|^mac(-arm64)?$/.test(d));
if (!builds.length) throw new Error(`No packaged app in ${dist}`);
let failed = false;
for (const dir of builds) {
  const { platform, arch } = targetOf(dir);
  const img = join(resourcesOf(dir), 'app.asar.unpacked', 'node_modules', '@img');
  const found = existsSync(img) ? readdirSync(img) : [];
  const want = `sharp-${platform}-${arch}`;
  const foreign = found.filter((name) => name.startsWith('sharp-') && !name.endsWith(`-${platform}-${arch}`));
  const ok = found.includes(want) && !foreign.length;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${dir}: ${found.join(', ') || '(no @img packages)'}`);
  if (!found.includes(want))
    console.error(`  ${dir} lacks @img/${want}: this build could not decode images.`);
  if (foreign.length) console.error(`  ${dir} carries what another system needs: ${foreign.join(', ')}.`);
  if (!ok) failed = true;
  if (platform !== 'linux') continue;
  // ADR-0014: with its glib under the system's names, sharp crashes on newer distributions.
  const files = linuxBuilds(img).flatMap((b) => [b.libvips, b.addon]);
  const symbols = files.flatMap((f) => symbolsOf(readFileSync(f)));
  const renamed = symbols.length > 0 && !symbols.some((s) => isGlibName(s.name));
  console.log(`${renamed ? 'ok  ' : 'FAIL'} ${dir}: sharp's own glib is renamed`);
  if (!renamed) {
    console.error('  scripts/rename-glib.mjs did not run on it ("postinstall").');
    failed = true;
  }
}
// NFR-SIZE-01 counts an installer without AI models. A zip is what an installed app on macOS updates from.
const LIMIT = 150e6;
if (!process.argv.includes('--offline'))
  for (const name of readdirSync(dist).filter((f) => /\.(exe|dmg|AppImage|deb|rpm)$/.test(f))) {
    const { size } = statSync(join(dist, name));
    console.log(`${size < LIMIT ? 'ok  ' : 'FAIL'} ${name}: ${(size / 1e6).toFixed(0)} MB`);
    if (size >= LIMIT) failed = true;
  }
// The offline installer (`--offline`, docs/01 Q3): every build carries every model, named as the app installs it.
if (process.argv.includes('--offline')) {
  const { MODELS } = await import('../src/shared/models.ts');
  for (const dir of builds) {
    const models = join(resourcesOf(dir), 'models');
    const found = existsSync(models) ? readdirSync(models) : [];
    for (const m of MODELS) {
      const want = `${m.id}-${m.sha256.slice(0, 16)}.onnx`;
      const ok = found.includes(want) && statSync(join(models, want)).size === m.bytes;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${dir}: models/${want}`);
      if (!ok) failed = true;
    }
  }
}
if (failed) process.exit(1);
