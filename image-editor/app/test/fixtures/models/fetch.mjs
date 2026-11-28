// Downloads the AI models that tests use into test/fixtures/models/.cache/<sha256>.onnx (git-ignored), and
// checks each file's size and SHA-256 against the registry (src/shared/models.ts). CI caches the folder.
// Usage, from image-editor/app: `node test/fixtures/models/fetch.mjs [model-id …]` (default: all).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { MODELS } from '../../../src/shared/models.ts';

const dir = join(import.meta.dirname, '.cache');
mkdirSync(dir, { recursive: true });
const wanted = process.argv.slice(2);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

for (const m of MODELS.filter((x) => wanted.length === 0 || wanted.includes(x.id))) {
  const file = join(dir, `${m.sha256}.onnx`);
  if (existsSync(file) && sha(readFileSync(file)) === m.sha256) {
    process.stdout.write(`${m.id}: cached\n`);
    continue;
  }
  process.stdout.write(`${m.id}: downloading ${(m.bytes / 1e6).toFixed(1)} MB…\n`);
  const res = await globalThis.fetch(m.url);
  if (!res.ok) throw new Error(`${m.id}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length !== m.bytes || sha(bytes) !== m.sha256) throw new Error(`${m.id}: size or SHA-256 mismatch`);
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  process.stdout.write(`${m.id}: ok\n`);
}
