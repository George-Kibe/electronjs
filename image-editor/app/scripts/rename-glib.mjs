// Linux only (ADR-0014). sharp's libvips contains a glib of its own and exports it. Electron has the system's glib
// loaded under the same names, and the loader finds that one first: sharp's addon then hands it objects made by the
// other, which crashes if their versions do not agree. This gives the bundled one names of its own, g_* → v_*, in
// libvips and where the addon calls it.
//
// Nothing else changes. The new names are as long as the old ones, so both files are edited in place; only the
// table that finds a symbol by its name is written anew. Runs after every install (package.json, "postinstall"), so
// development, tests and packages all use the same files.
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

// ELF constants (man 5 elf): a loaded and a dynamic segment, entries of the dynamic table, kinds of section.
const PT = { LOAD: 1, DYNAMIC: 2 };
const DT = { HASH: 4, STRTAB: 5, GNU_HASH: 0x6ffffef5 };
const SHT = { HASH: 5, DYNSYM: 11 };

/** g_free, _g_log_abort, glib_major_version, __glib_assert_msg: the underscores, then the letter to change. */
const GLIB_NAME = /^(_*)g(?=_|lib_)/;

/** The dynamic symbols of an ELF file, with what is needed to edit their names. */
function readElf(file) {
  if (file.readUInt32BE(0) !== 0x7f454c46 || file[4] !== 2 || file[5] !== 1)
    throw new Error('Not a 64-bit little-endian ELF file.');
  const u64 = (at) => Number(file.readBigUInt64LE(at));
  const table = (at, count, size, entry) => Array.from({ length: count }, (_, i) => entry(at + i * size));
  const segments = table(u64(32), file.readUInt16LE(56), file.readUInt16LE(54), (at) => ({
    type: file.readUInt32LE(at),
    offset: u64(at + 8),
    address: u64(at + 16),
    size: u64(at + 32),
  }));
  const sections = table(u64(40), file.readUInt16LE(60), file.readUInt16LE(58), (at) => ({
    at,
    type: file.readUInt32LE(at + 4),
    address: u64(at + 16),
    offset: u64(at + 24),
    size: u64(at + 32),
  }));
  const offsetOf = (address) => {
    const s = segments.find(
      (x) => x.type === PT.LOAD && address >= x.address && address < x.address + x.size,
    );
    return address - s.address + s.offset;
  };
  const dynamic = segments.find((s) => s.type === PT.DYNAMIC);
  const entries = table(dynamic.offset, dynamic.size / 16, 16, (at) => ({
    at,
    tag: u64(at),
    value: u64(at + 8),
  }));
  const entry = (tag) => entries.find((e) => e.tag === tag);
  const strings = offsetOf(entry(DT.STRTAB).value);
  const symbolTable = sections.find((s) => s.type === SHT.DYNSYM);
  const symbols = table(symbolTable.offset, symbolTable.size / 24, 24, (at) => ({
    nameAt: strings + file.readUInt32LE(at),
    defined: file.readUInt16LE(at + 6) !== 0,
  }));
  const names = () => symbols.map((s) => file.toString('latin1', s.nameAt, file.indexOf(0, s.nameAt)));
  return { file, sections, offsetOf, entry, symbols, names };
}

/** The symbols that a file exports or needs. */
export function symbolsOf(file) {
  const { symbols, names } = readElf(file);
  return names().map((name, i) => ({ name, defined: symbols[i].defined }));
}

export const isGlibName = (name) => GLIB_NAME.test(name);

/** The classic hash of a symbol's name. */
export function elfHash(name) {
  let h = 0;
  for (const c of Buffer.from(name, 'latin1')) {
    h = (h << 4) + c;
    h = (h ^ ((h >>> 28) << 4)) & 0x0fffffff;
  }
  return h;
}

/**
 * Puts a classic hash table in the place of the GNU one, for the new names. The loader takes either. The GNU one
 * needs the symbols sorted by hash, so every reference to one, which goes by its number, would have to change.
 */
function rebuildHashTable({ file, sections, offsetOf, entry, symbols, names }) {
  const { at: entryAt, value: address } = entry(DT.GNU_HASH);
  const section = sections.find((s) => s.address === address);
  const buckets = Math.min(1021, section.size / 4 - 2 - symbols.length);
  if (buckets < 100) throw new Error('There is no room for the new hash table.');
  const table = new Uint32Array(2 + buckets + symbols.length);
  table.set([buckets, symbols.length]);
  names().forEach((name, i) => {
    if (!symbols[i].defined) return;
    const bucket = 2 + (elfHash(name) % buckets);
    table[2 + buckets + i] = table[bucket]; // the chain goes on with what was first in the bucket
    table[bucket] = i;
  });
  const at = offsetOf(address);
  file.fill(0, at, at + section.size);
  Buffer.from(table.buffer).copy(file, at);
  file.writeBigUInt64LE(BigInt(DT.HASH), entryAt);
  // The section header, for tools: the kind, the size and the size of an entry.
  file.writeUInt32LE(SHT.HASH, section.at + 4);
  file.writeBigUInt64LE(BigInt(table.byteLength), section.at + 32);
  file.writeBigUInt64LE(4n, section.at + 56);
}

/** A name as it was in the downloaded file: with a g again wherever a v may stand for one. */
const original = (name) => name.replace(/v(?=_|lib_)/g, 'g');

/** Renames the glib in `libvips`, and what `addon` calls in it. Edits both; returns how many names changed. */
export function renameGlib(libvips, addon) {
  const library = readElf(libvips);
  const before = library.names();
  before.forEach((name, i) => {
    const match = GLIB_NAME.exec(name);
    if (match) libvips.write('v', library.symbols[i].nameAt + match[1].length, 'latin1');
  });
  const after = library.names();
  const now = new Map(after.map((name) => [original(name), name]));
  if (now.size !== new Set(before).size) throw new Error('Two symbols would get the same name.');
  const changed = after.filter((name, i) => name !== before[i]).length;
  if (changed) rebuildHashTable(library);

  // A name can be stored as the end of a longer one (g_free in g_string_free), which then changed with it. Inside
  // libvips that is fine: references go by number, not by name. The addon has to ask for what the names became.
  const user = readElf(addon);
  const names = user.names();
  const wanted = names.map((name) => now.get(original(name)) ?? name);
  if (wanted.some(isGlibName)) throw new Error('The addon calls a glib function that libvips does not have.');
  user.symbols.forEach((s, i) => addon.write(wanted[i], s.nameAt, 'latin1'));
  if (user.names().some((name, i) => name !== wanted[i])) throw new Error('The addon’s names overlap.');
  return changed + wanted.filter((name, i) => name !== names[i]).length;
}

/** The installed builds of sharp for Linux: usually one, both architectures when a release is packaged. */
export function linuxBuilds(img) {
  const file = (name, pattern) => {
    const lib = join(img, name, 'lib');
    const found = existsSync(lib) && readdirSync(lib).find((f) => pattern.test(f));
    return found && realpathSync(join(lib, found));
  };
  return ['x64', 'arm64'].flatMap((arch) => {
    const libvips = file(`sharp-libvips-linux-${arch}`, /^libvips-cpp\.so/);
    const addon = file(`sharp-linux-${arch}`, /\.node$/);
    return libvips && addon ? [{ arch, libvips, addon }] : [];
  });
}

export const installedSharp = () => join(dirname(realpathSync('node_modules/sharp')), '@img');

/** A new file instead of a changed one: pnpm links the installed one to its store, which other projects share. */
function replace(path, bytes) {
  writeFileSync(`${path}.new`, bytes, { mode: statSync(path).mode });
  renameSync(`${path}.new`, path);
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  for (const { arch, libvips, addon } of linuxBuilds(installedSharp())) {
    const files = [readFileSync(libvips), readFileSync(addon)];
    const count = renameGlib(...files);
    if (count) replace(libvips, files[0]);
    if (count) replace(addon, files[1]);
    console.log(
      `sharp (linux-${arch}): ${count ? `gave its glib ${count} names of its own` : 'already done'}`,
    );
  }
}
