// Release check (docs/08 §2): every packaged app bundles sharp's native binaries for its own platform and
// architecture, outside the asar, and no others. A build that misses them opens no images, so the release must
// stop here. Installers stay under 150 MB (NFR-SIZE-01). Every package in an app is in its list of licenses.
// Usage: node scripts/check-packaged.mjs [dist] [--offline]
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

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
}
// The licenses (scripts/licenses.ts, docs/08 §2): the app's own list names every package that was packed, and the
// file with Chromium's is there for Help › Third-Party Licenses.
for (const dir of builds) {
  const { packages, licenses } = readAsar(join(resourcesOf(dir), 'app.asar'));
  const listed = new Set(licenses.components.map((c) => c.name));
  const missing = [...packages].filter((name) => !listed.has(name));
  const chromium = join(dir.startsWith('mac') ? resourcesOf(dir) : join(dist, dir), 'LICENSES.chromium.html');
  const ok = packages.size > 0 && !missing.length && existsSync(chromium);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${dir}: licenses of ${packages.size} packages`);
  if (missing.length) console.error(`  not in licenses.json: ${missing.join(', ')}`);
  if (!existsSync(chromium)) console.error(`  ${chromium} is missing`);
  if (!ok) failed = true;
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

/** The packages in an app.asar and its licenses.json. The archive is a JSON header, then the files. */
function readAsar(path) {
  const file = openSync(path, 'r');
  const read = (length, at) => {
    const bytes = Buffer.alloc(length);
    readSync(file, bytes, 0, length, at);
    return bytes;
  };
  const sizes = read(16, 0);
  const header = JSON.parse(read(sizes.readUInt32LE(12), 16).toString('utf8'));
  const packages = new Set();
  // `scope` is null outside node_modules, '' in it, and '@img/' in the folder of a scope.
  const visit = (folder, scope) => {
    for (const [name, entry] of Object.entries(folder.files ?? {})) {
      if (name === 'node_modules') visit(entry, '');
      else if (scope === '' && name.startsWith('@')) visit(entry, `${name}/`);
      else {
        if (scope !== null && entry.files && !name.startsWith('.')) packages.add(scope + name);
        visit(entry, null);
      }
    }
  };
  visit(header, null);
  const { size, offset } = header.files.out.files.renderer.files['licenses.json'];
  const licenses = JSON.parse(read(size, 8 + sizes.readUInt32LE(4) + Number(offset)).toString('utf8'));
  closeSync(file);
  return { packages, licenses };
}
