/**
 * Compresses the pixels of a tile as raw deflate (RFC 1951), the form `.iep` files hold them in (docs/05 §2.2).
 *
 * A general compressor looks for repeats at every byte, several times over. In a tile a repeat begins with a pixel, and
 * a photo has few of them. So whole pixels are compared, each with the last places that began with the same pixel or
 * the same two, and the tile becomes a single block with codes of its own. That takes a sixth to a fifteenth of the time
 * fflate's level 6 takes. Any inflater reads the result.
 *
 * One-channel tiles go through the same way, four values at a time.
 */

/** How far back a repeat may lie, in pixels: 32 KB, as far as deflate can point. */
const WINDOW = 8192;
/** The longest repeat in pixels: 256 bytes. Deflate could say 258, but the next one would then begin inside a pixel. */
const LONGEST = 64;
/** After every 2⁶ pixels in a row without a repeat, the search takes steps one pixel longer. */
const PATIENCE = 6;
/** Two codes this long, and up to 7 bits that wait to be written, fit into the 32 bits of an integer. */
const LONGEST_CODE = 12;
const LONGEST_DISTANCE_CODE = 15;
const LONGEST_RUN_CODE = 7;
/** The symbol that ends a block. */
const END = 256;

const MAX_PIXELS = 256 * 256;
const HASH_BITS = 13;
const hash = (v: number) => Math.imul(v, 0x9e3779b1) >>> (32 - HASH_BITS);

// Working memory, used again for every tile. Places are stored plus one: 0 means none yet.
const lastPixel = new Uint16Array(1 << HASH_BITS);
const lastPair = new Uint16Array(1 << HASH_BITS);
const repeatAt = new Uint16Array(MAX_PIXELS);
const repeatLength = new Uint8Array(MAX_PIXELS);
const repeatDistance = new Uint16Array(MAX_PIXELS);
/** How often each literal (0..255), the end and each length symbol occur, and each distance symbol. */
const literalCount = new Uint32Array(286);
const distanceCount = new Uint32Array(30);

// For a repeat of so many pixels: its symbol, how many bits follow it, and their value (RFC 1951 §3.2.5).
const lengthSymbol = new Uint16Array(LONGEST + 1);
const lengthExtraBits = new Uint8Array(LONGEST + 1);
const lengthExtra = new Uint8Array(LONGEST + 1);
for (let pixels = 1; pixels <= LONGEST; pixels++) {
  const v = pixels * 4 - 3;
  const extra = v < 8 ? 0 : 29 - Math.clz32(v);
  lengthExtraBits[pixels] = extra;
  lengthSymbol[pixels] = 257 + 4 * extra + (v >> extra);
  lengthExtra[pixels] = v & ((1 << extra) - 1);
}

/** The most room `deflatePixels` needs for so many bytes. */
export const deflateBound = (bytes: number): number => bytes + 5 * Math.ceil(bytes / 65535) + 4;

/**
 * Writes `data` (at most one tile, its length a multiple of 4) compressed to `out`, from `at`. Returns where it ends.
 */
export function deflatePixels(data: Uint8Array, out: Uint8Array, at: number): number {
  const px = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >> 2);
  const repeats = findRepeats(px);

  const literalLengths = codeLengths(literalCount, LONGEST_CODE);
  const distanceLengths = codeLengths(distanceCount, LONGEST_DISTANCE_CODE);
  if (repeats.count === 0) distanceLengths[0] = 1; // there must be one, also when none is used
  const literals = usedLength(literalLengths, 257);
  const distances = usedLength(distanceLengths, 1);
  const runs = runsOf([...literalLengths.subarray(0, literals), ...distanceLengths.subarray(0, distances)]);
  const runCount = new Uint32Array(19);
  for (const [symbol] of runs) runCount[symbol]!++;
  const runLengths = codeLengths(runCount, LONGEST_RUN_CODE);
  const runLengthsInOrder = RUN_ORDER.map((symbol) => runLengths[symbol]!);
  const shown = usedLength(runLengthsInOrder, 4);

  let size = 17 + 3 * shown + repeats.extraBits;
  for (const [symbol] of runs) size += runLengths[symbol]! + runExtraBits(symbol);
  for (let s = 0; s < literals; s++) size += literalCount[s]! * literalLengths[s]!;
  for (let s = 0; s < distances; s++) size += distanceCount[s]! * distanceLengths[s]!;
  if (size >= data.byteLength * 8) return store(data, out, at);

  const bits = new BitWriter(out, at);
  bits.put(1, 1); // the last block
  bits.put(2, 2); // with codes of its own
  bits.put(literals - 257, 5);
  bits.put(distances - 1, 5);
  bits.put(shown - 4, 4);
  for (let i = 0; i < shown; i++) bits.put(runLengthsInOrder[i]!, 3);
  const runCodes = codesOf(runLengths);
  for (const [symbol, extra] of runs) {
    bits.putCode(runCodes[symbol]!);
    bits.put(extra, runExtraBits(symbol));
  }
  const literalCodes = codesOf(literalLengths);
  writePixels(px, repeats.count, literalCodes, codesOf(distanceLengths), bits);
  bits.putCode(literalCodes[END]!);
  return bits.end();
}

/** Fills the repeat tables and counts the symbols. `extraBits` is what lengths and distances need beside their codes. */
function findRepeats(px: Uint32Array): { count: number; extraBits: number } {
  lastPixel.fill(0);
  lastPair.fill(0);
  literalCount.fill(0);
  distanceCount.fill(0);
  literalCount[END] = 1;
  const last = px.length - 1;
  let count = 0;
  let extraBits = 0;
  let literalsFrom = 0;
  let i = 0;
  while (i < last) {
    const a = px[i]!;
    const b = px[i + 1]!;
    const pixelSlot = hash(a);
    const pairSlot = hash(a ^ ((b << 11) | (b >>> 21)));
    const pixel = lastPixel[pixelSlot]! - 1;
    const pair = lastPair[pairSlot]! - 1;
    lastPixel[pixelSlot] = lastPair[pairSlot] = i + 1;
    let from: number;
    let length: number;
    // The pixels are compared first: in noise they nearly always differ, while the distance is a coin toss.
    if (pair >= 0 && px[pair] === a && px[pair + 1] === b && i - pair <= WINDOW) {
      from = pair;
      length = 2;
      const most = Math.min(LONGEST, px.length - i);
      while (length < most && px[from + length] === px[i + length]) length++;
      // Later repeats may begin inside this one.
      for (let k = i + 1, to = Math.min(i + length, last); k < to; k++) {
        const next = px[k + 1]!;
        lastPair[hash(px[k]! ^ ((next << 11) | (next >>> 21)))] = k + 1;
        lastPixel[hash(px[k]!)] = k + 1;
      }
    } else if (pixel >= 0 && px[pixel] === a && i - pixel <= WINDOW) {
      from = pixel;
      length = 1;
    } else {
      // The longer nothing repeats, the more pixels are passed over: noise takes half the time that way.
      i += 1 + ((i - literalsFrom) >> PATIENCE);
      continue;
    }
    // The repeat may have begun among the pixels that were passed over.
    while (i > literalsFrom && from > 0 && length < LONGEST && px[i - 1] === px[from - 1]) {
      i--;
      from--;
      length++;
    }
    countLiterals(px, literalsFrom, i);
    repeatAt[count] = i;
    repeatLength[count] = length;
    repeatDistance[count++] = i - from;
    literalCount[lengthSymbol[length]!]!++;
    const d = (i - from) * 4 - 1;
    const extra = 30 - Math.clz32(d);
    distanceCount[2 * extra + (d >> extra)]!++;
    extraBits += extra + lengthExtraBits[length]!;
    i += length;
    literalsFrom = i;
  }
  countLiterals(px, literalsFrom, px.length);
  return { count, extraBits };
}

function countLiterals(px: Uint32Array, from: number, to: number): void {
  for (let i = from; i < to; i++) {
    const v = px[i]!;
    literalCount[v & 255]!++;
    literalCount[(v >>> 8) & 255]!++;
    literalCount[(v >>> 16) & 255]!++;
    literalCount[v >>> 24]!++;
  }
}

/** The pixels as codes. `acc` holds up to 7 bits that wait; whole bytes are written four at a time and overlap. */
function writePixels(
  px: Uint32Array,
  repeats: number,
  literalCodes: Uint32Array,
  distanceCodes: Uint32Array,
  bits: BitWriter,
): void {
  const { view } = bits;
  let { at, acc, waiting } = bits;
  let i = 0;
  for (let r = 0; r <= repeats; r++) {
    const to = r < repeats ? repeatAt[r]! : px.length;
    for (; i < to; i++) {
      const v = px[i]!;
      let code = literalCodes[v & 255]!;
      acc |= (code & 0xffff) << waiting;
      waiting += code >>> 16;
      code = literalCodes[(v >>> 8) & 255]!;
      acc |= (code & 0xffff) << waiting;
      waiting += code >>> 16;
      view.setUint32(at, acc, true);
      at += waiting >>> 3;
      acc >>>= waiting & 24;
      waiting &= 7;
      code = literalCodes[(v >>> 16) & 255]!;
      acc |= (code & 0xffff) << waiting;
      waiting += code >>> 16;
      code = literalCodes[v >>> 24]!;
      acc |= (code & 0xffff) << waiting;
      waiting += code >>> 16;
      view.setUint32(at, acc, true);
      at += waiting >>> 3;
      acc >>>= waiting & 24;
      waiting &= 7;
    }
    if (r === repeats) break;
    const length = repeatLength[r]!;
    let code = literalCodes[lengthSymbol[length]!]!;
    acc |= (code & 0xffff) << waiting;
    waiting += code >>> 16;
    acc |= lengthExtra[length]! << waiting;
    waiting += lengthExtraBits[length]!;
    view.setUint32(at, acc, true);
    at += waiting >>> 3;
    acc >>>= waiting & 24;
    waiting &= 7;
    const d = repeatDistance[r]! * 4 - 1;
    const extra = 30 - Math.clz32(d);
    code = distanceCodes[2 * extra + (d >> extra)]!;
    acc |= (code & 0xffff) << waiting;
    waiting += code >>> 16;
    view.setUint32(at, acc, true);
    at += waiting >>> 3;
    acc >>>= waiting & 24;
    waiting &= 7;
    acc |= (d & ((1 << extra) - 1)) << waiting;
    waiting += extra;
    view.setUint32(at, acc, true);
    at += waiting >>> 3;
    acc >>>= waiting & 24;
    waiting &= 7;
    i += length;
  }
  Object.assign(bits, { at, acc, waiting });
}

/** The bytes as they are: for noise, which would only grow. */
function store(data: Uint8Array, out: Uint8Array, at: number): number {
  for (let from = 0; from < data.byteLength; from += 65535) {
    const part = data.subarray(from, from + 65535);
    out[at++] = from + part.length === data.byteLength ? 1 : 0;
    out[at++] = part.length;
    out[at++] = part.length >> 8;
    out[at++] = ~part.length;
    out[at++] = ~part.length >> 8;
    out.set(part, at);
    at += part.length;
  }
  return at;
}

/** Values of a few bits each, one after another, the lowest bit first. */
class BitWriter {
  readonly view: DataView;
  acc = 0;
  waiting = 0;

  constructor(
    private readonly out: Uint8Array,
    public at: number,
  ) {
    this.view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  }

  put(value: number, count: number): void {
    this.acc |= value << this.waiting;
    this.waiting += count;
    while (this.waiting >= 8) {
      this.out[this.at++] = this.acc;
      this.acc >>>= 8;
      this.waiting -= 8;
    }
  }

  putCode(code: number): void {
    this.put(code & 0xffff, code >>> 16);
  }

  end(): number {
    if (this.waiting > 0) this.out[this.at++] = this.acc;
    return this.at;
  }
}

/** How many entries there are up to the last one in use, at least `least`. */
function usedLength(lengths: ArrayLike<number>, least: number): number {
  let n = lengths.length;
  while (n > least && lengths[n - 1] === 0) n--;
  return n;
}

const sorting = new Float64Array(286);

/** Huffman's code lengths for symbols that occur so often, none over `longest`. Symbols that do not occur get 0. */
function codeLengths(counts: Uint32Array, longest: number): Uint8Array {
  const lengths = new Uint8Array(counts.length);
  // The symbols in use, the rarest first. Count and symbol share a number, which sorts without a comparison function.
  let n = 0;
  for (let s = 0; s < counts.length; s++) if (counts[s]! > 0) sorting[n++] = counts[s]! * 512 + s;
  const used = sorting.subarray(0, n).sort();
  if (n < 2) {
    if (n === 1) lengths[used[0]! % 512] = 1;
    return lengths;
  }
  // The two rarest become one node, until only the root is left. Nodes come in rising order, so two queues will do.
  const weight = new Float64Array(2 * n - 1);
  const parent = new Uint16Array(2 * n - 1);
  for (let i = 0; i < n; i++) weight[i] = Math.floor(used[i]! / 512);
  let leaf = 0;
  let node = n;
  for (let next = n; next < weight.length; next++)
    for (let k = 0; k < 2; k++) {
      const rarest = leaf < n && (node === next || weight[leaf]! <= weight[node]!) ? leaf++ : node++;
      weight[next] = weight[next]! + weight[rarest]!;
      parent[rarest] = next;
    }
  const depth = new Uint16Array(weight.length);
  const perLength = new Uint16Array(longest + 1);
  for (let i = weight.length - 2; i >= 0; i--) {
    depth[i] = depth[parent[i]!]! + 1;
    if (i < n) perLength[Math.min(longest, depth[i]!)]!++;
  }
  // Codes cut to `longest` take more room than there is. Each step makes a code one longer, and beside it, in the room
  // that frees, one of the longest finds a place.
  let over = -(2 ** longest);
  for (let l = 1; l <= longest; l++) over += perLength[l]! * 2 ** (longest - l);
  for (; over > 0; over--) {
    let l = longest - 1;
    while (perLength[l] === 0) l--;
    perLength[l]!--;
    perLength[l + 1]! += 2;
    perLength[longest]!--;
  }
  let i = 0;
  for (let l = longest; l > 0; l--) for (let k = perLength[l]!; k > 0; k--) lengths[used[i++]! % 512] = l;
  return lengths;
}

/** The codes for these lengths, turned round as deflate writes them, each with its length in the upper 16 bits. */
function codesOf(lengths: Uint8Array): Uint32Array {
  const next = new Uint32Array(17);
  for (let s = 0; s < lengths.length; s++) if (lengths[s]! > 0) next[lengths[s]! + 1]!++;
  for (let l = 1; l < 17; l++) next[l] = (next[l]! + next[l - 1]!) << 1;
  const codes = new Uint32Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s]!;
    if (l === 0) continue;
    let code = next[l]!++;
    let turned = 0;
    for (let bit = 0; bit < l; bit++, code >>= 1) turned = (turned << 1) | (code & 1);
    codes[s] = (l << 16) | turned;
  }
  return codes;
}

/** The order in which a block lists the code lengths of the run symbols (RFC 1951 §3.2.7). */
const RUN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const runExtraBits = (symbol: number) => (symbol === 16 ? 2 : symbol === 17 ? 3 : symbol === 18 ? 7 : 0);

/** Code lengths with runs shortened: 16 = the last one again, 17 and 18 = zeros, with how many in the second value. */
function runsOf(lengths: readonly number[]): Array<[symbol: number, extra: number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < lengths.length;) {
    const l = lengths[i]!;
    let run = 1;
    while (lengths[i + run] === l) run++;
    i += run;
    if (l > 0) {
      out.push([l, 0]);
      run--;
    }
    while (run >= 3) {
      const n = Math.min(run, l > 0 ? 6 : 138);
      out.push(l > 0 ? [16, n - 3] : n > 10 ? [18, n - 11] : [17, n - 3]);
      run -= n;
    }
    while (run-- > 0) out.push([l, 0]);
  }
  return out;
}
