// The offline installer (docs/01 Q3, docs/08 §2): copies the AI models into build/models, named as the app
// installs them (<id>-<first 16 hex of the SHA-256>.onnx), after checking each against the registry
// (src/shared/models.ts). electron-builder.offline.yml packs that folder as resources/models; on first start
// the app copies them into the user's models folder (ModelStore.seed).
// Usage, from image-editor/app: `node test/fixtures/models/fetch.mjs && node scripts/bundle-models.mjs`.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { MODELS } from '../src/shared/models.ts';

const cache = join(import.meta.dirname, '..', 'test', 'fixtures', 'models', '.cache');
const out = join(import.meta.dirname, '..', 'build', 'models');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const m of MODELS) {
  const src = join(cache, `${m.sha256}.onnx`);
  if (!existsSync(src)) throw new Error(`${m.id}: not fetched (run test/fixtures/models/fetch.mjs first)`);
  const bytes = readFileSync(src);
  if (bytes.length !== m.bytes || createHash('sha256').update(bytes).digest('hex') !== m.sha256)
    throw new Error(`${m.id}: size or SHA-256 mismatch`);
  copyFileSync(src, join(out, `${m.id}-${m.sha256.slice(0, 16)}.onnx`));
  process.stdout.write(`${m.id}: bundled (${(m.bytes / 1e6).toFixed(1)} MB)\n`);
}
