import { TILE_SIZE, type Tile } from '../tiles/tile';
import { createProgram, type Program } from './program';
import reduceFrag from './shaders/reduce.frag?raw';
import reduceVert from './shaders/reduce.vert?raw';

/** The smallest a tile gets: 8×8, for views below 3 %. */
const MAX_LEVEL = 5;
/** What textures out of view shrink to when memory is short: 64×64, enough for views up to 25 %. */
const SMALL_LEVEL = 2;
/** Tiles that may be sharpened in one frame while the view moves (about 7 ms), and when it rests. */
const SHARPEN = { moving: 32, resting: 256 };
/** Full-size textures that take turns receiving the tiles to reduce. Metal waits for the GPU before it fills one again. */
const UPLOADS = 16;

/** GPU memory of a tile's texture at 1/2^level of its size, with its mipmaps down to 1×1. */
export const textureBytes = (level: number) => (4 * (4 * (TILE_SIZE >> level) ** 2 - 1)) / 3;

/** How often a tile can be halved and still have a pixel for every screen pixel, `scale` of them per document pixel. */
export const levelFor = (scale: number) =>
  Math.min(MAX_LEVEL, Math.max(0, Math.floor(Math.log2(1 / scale) + 1e-6)));

type Entry = {
  texture: WebGLTexture;
  level: number;
  /** The last frame that drew it, and the finest level it was drawn at then. */
  frame: number;
  wanted: number;
};

type FrameOptions = {
  /** Screen pixels per document pixel. */
  scale?: number;
  /** The most tiles the frame can draw. */
  tiles?: number;
  /** Layers under Free Transform: they draw all their tiles, and may show them larger than the view does. */
  enlarged?: { scale: number; tiles: number } | null;
  /** The view changed since the last frame. */
  moving?: boolean;
};

/**
 * GPU cache of tile textures keyed by immutable tile id (ADR-0003: the GPU is a cache, CPU tiles are the
 * source of truth). Textures hold premultiplied alpha with mipmaps so zoomed-out views filter correctly.
 *
 * Below 50 % zoom, tiles are only as large as the screen can show (docs/02 §5.2): 1/2^level of their size, as the
 * mipmap that would be drawn. Otherwise 20 layers of 24 MP, all in view, would need 2.7 GB in every frame. When
 * the view zooms in, a tile is drawn from the texture it has until it is its turn for a sharper one.
 *
 * Beyond `keepBytes`, after a frame, the textures that it did not draw shrink and then go, the oldest first. A frame
 * that would need more than `frameBytes` is drawn from smaller textures.
 *
 * Every edit makes new tiles. Of those that are no longer in an open document (`openTiles`), only the newest
 * `keepReplaced` keep their textures, for a quick undo. This limit is a number, because small textures cost the
 * system about as much as large ones: macOS in a virtual machine ran out of memory at 3,000, whatever their size.
 */
export class TextureCache {
  private readonly textures = new Map<number, Entry>();
  private used = 0;
  private frame = 0;
  private level = 0;
  /** How many levels below what they should be this frame's textures stay, to fit into memory. */
  private coarser = 0;
  private allowance = 0;
  private blurred = false;
  private reduce: { program: Program; uploads: WebGLTexture[]; framebuffer: WebGLFramebuffer } | null = null;
  /** With more textures than this, some may belong to replaced tiles beyond the limit. */
  private lookAgain: number;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly keepBytes = 512 * 1024 ** 2,
    private readonly frameBytes = 1024 ** 3,
    private readonly keepReplaced = 512,
  ) {
    this.lookAgain = keepReplaced;
  }

  /** The tiles of all open documents, in view or not. The owner sets it. */
  openTiles: () => Iterable<Tile> = () => [];

  /** A frame starts: the textures it draws are kept by endFrame. */
  beginFrame({ scale = 1, tiles = 0, enlarged, moving = false }: FrameOptions = {}): void {
    this.frame++;
    this.blurred = false;
    this.allowance = moving ? SHARPEN.moving : SHARPEN.resting;
    this.level = levelFor(scale);
    const own = enlarged ?? { scale, tiles: 0 };
    const bytes = () =>
      tiles * textureBytes(this.fitting(this.level)) +
      own.tiles * textureBytes(this.fitting(levelFor(own.scale)));
    this.coarser = 0;
    while (this.coarser < MAX_LEVEL && bytes() > this.frameBytes) this.coarser++;
  }

  private fitting(level: number): number {
    return Math.min(MAX_LEVEL, level + this.coarser);
  }

  /** A frame ended: over a limit, make room. */
  endFrame(): void {
    if (this.textures.size > this.lookAgain) this.dropReplaced();
    if (this.used > this.keepBytes) this.trim();
  }

  /** The last frame drew some tiles less sharp than it should: another one is needed. */
  get refining(): boolean {
    return this.blurred;
  }

  /**
   * The texture to draw `tile` with; `level` if not the frame's (0 = full size). Making one changes the drawing
   * state (the active unit, and for a small one also the program, framebuffer, viewport and blending): `resume`
   * puts the caller's back.
   */
  get(tile: Tile, resume?: () => void, level = this.level): WebGLTexture {
    level = this.fitting(level);
    const entry = this.textures.get(tile.id);
    if (!entry) return this.add(tile, level, resume).texture;
    entry.wanted = entry.frame === this.frame ? Math.min(entry.wanted, level) : level;
    entry.frame = this.frame;
    if (entry.level <= level) return entry.texture;
    if (this.allowance === 0) {
      this.blurred = true;
      return entry.texture;
    }
    this.allowance--;
    this.remove(tile.id, entry);
    return this.add(tile, level, resume).texture;
  }

  get size(): number {
    return this.textures.size;
  }

  /** GPU memory in use. */
  get bytes(): number {
    return this.used;
  }

  private add(tile: Tile, level: number, resume?: () => void): Entry {
    const gl = this.gl;
    const data = new Uint8Array(tile.data.buffer, tile.data.byteOffset, tile.data.byteLength);
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE8); // a unit of its own: the others hold what the caller is drawing with
    if (level === 0) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      const { RGBA8, RGBA, UNSIGNED_BYTE, TEXTURE_2D } = gl;
      gl.texImage2D(TEXTURE_2D, 0, RGBA8, TILE_SIZE, TILE_SIZE, 0, RGBA, UNSIGNED_BYTE, data);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    } else {
      const { program, uploads, framebuffer } = (this.reduce ??= this.reducer());
      const source = uploads.shift()!;
      uploads.push(source);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE_SIZE, TILE_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, data);
      this.allocate(texture, level);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.useProgram(program.program);
      gl.uniform1i(program.uniform('u_tile'), 8);
      gl.uniform1i(program.uniform('u_size'), 1 << level);
      gl.disable(gl.BLEND);
      gl.viewport(0, 0, TILE_SIZE >> level, TILE_SIZE >> level);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    resume?.();
    const entry = { texture, level, frame: this.frame, wanted: level };
    this.textures.set(tile.id, entry);
    this.used += textureBytes(level);
    return entry;
  }

  /** Storage for a tile at `level`. Leaves the texture bound to unit 8. */
  private allocate(texture: WebGLTexture, level: number): void {
    const gl = this.gl;
    const size = TILE_SIZE >> level;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, Math.log2(size) + 1, gl.RGBA8, size, size);
  }

  private reducer() {
    const gl = this.gl;
    const uploads = Array.from({ length: UPLOADS }, () => {
      const texture = gl.createTexture()!;
      this.allocate(texture, 0);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      return texture;
    });
    return {
      program: createProgram(gl, reduceVert, reduceFrag),
      uploads,
      framebuffer: gl.createFramebuffer()!,
    };
  }

  /** Replaces a texture by one of its own mipmaps: on the GPU alone, without the tile. */
  private shrink(entry: Entry, level: number): void {
    const gl = this.gl;
    const { framebuffer } = (this.reduce ??= this.reducer());
    const small = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE8);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    const mipmap = level - entry.level;
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, entry.texture, mipmap);
    this.allocate(small, level);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, TILE_SIZE >> level, TILE_SIZE >> level);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteTexture(entry.texture);
    this.used += textureBytes(level) - textureBytes(entry.level);
    entry.texture = small;
    entry.level = level;
  }

  private remove(id: number, entry: Entry): void {
    this.gl.deleteTexture(entry.texture);
    this.textures.delete(id);
    this.used -= textureBytes(entry.level);
  }

  /** Drops the textures of replaced tiles, but not the newest ones. */
  private dropReplaced(): void {
    const open = new Set<number>();
    for (const tile of this.openTiles()) open.add(tile.id);
    const replaced = [...this.textures]
      .filter(([id, e]) => e.frame !== this.frame && !open.has(id))
      .sort(([, a], [, b]) => a.frame - b.frame);
    for (const [id, e] of replaced.slice(0, Math.max(0, replaced.length - this.keepReplaced)))
      this.remove(id, e);
    // Not in every frame: going through the tiles of a large document takes a moment.
    this.lookAgain = this.textures.size + this.keepReplaced / 2;
  }

  /** Makes room, some more than needed so that not every frame has to. */
  private trim(): void {
    const enough = () => this.used <= this.keepBytes * 0.9;
    const old = [...this.textures]
      .filter(([, e]) => e.frame !== this.frame)
      .sort(([, a], [, b]) => a.frame - b.frame);
    for (const [, e] of old) if (!enough() && e.level < SMALL_LEVEL) this.shrink(e, SMALL_LEVEL);
    for (const [id, e] of old) if (!enough()) this.remove(id, e);
    // All that is left was drawn. After zooming out, some of it is finer than this view needs.
    for (const e of this.textures.values()) if (!enough() && e.level < e.wanted) this.shrink(e, e.wanted);
  }

  dispose(): void {
    for (const entry of this.textures.values()) this.gl.deleteTexture(entry.texture);
    this.textures.clear();
    this.used = 0;
    if (!this.reduce) return;
    for (const texture of this.reduce.uploads) this.gl.deleteTexture(texture);
    this.gl.deleteFramebuffer(this.reduce.framebuffer);
    this.gl.deleteProgram(this.reduce.program.program);
    this.reduce = null;
  }
}
