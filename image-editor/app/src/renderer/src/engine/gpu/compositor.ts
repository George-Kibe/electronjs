import type { BrushSettings } from '../brush/brush';
import { GRAIN_SIZE, tipGrain, type BrushTip } from '../brush/tips';
import { blendModeIndex, DISSOLVE } from '../doc/blend';
import { isNeutral, preparedFor, type Adjustment } from '../ops/adjust';
import {
  hasPixels,
  hasStyles,
  type Document,
  type Layer,
  type RasterLayer,
  type VectorLayer,
} from '../doc/document';
import type { EffectPass, EffectPasses, StyledLayer } from '../doc/effects-cache';
import type { Mask, MaskTile } from '../doc/selection';
import { PIXEL_GRID_ZOOM, type Viewport } from '../render/viewport';
import { parseTileKey, TILE_SIZE, tileKey, type Tile, type TileKey } from '../tiles/tile';
import { createProgram, createUnitQuad, type Program } from './program';
import blendGlsl from './shaders/blend.glsl?raw';
import adjustFrag from './shaders/adjust.frag?raw';
import checkerFrag from './shaders/checker.frag?raw';
import gridFrag from './shaders/grid.frag?raw';
import groupFrag from './shaders/group.frag?raw';
import layerFrag from './shaders/layer.frag?raw';
import quadVert from './shaders/quad.vert?raw';
import quickMaskFrag from './shaders/quickmask.frag?raw';
import screenVert from './shaders/screen.vert?raw';
import tileVert from './shaders/tile.vert?raw';
import { StrokeBuffer, type StrokeFormat } from './stroke-buffer';
import { levelFor, TextureCache } from './texture-cache';

export type StrokePreview = {
  buffer: StrokeBuffer;
  layerId: string;
  settings: BrushSettings;
  /** Transparency lock: the preview keeps each pixel's alpha (FR-LAY-02). */
  preserveAlpha: boolean;
  /** The stroke only reaches selected pixels (FR-SEL-06); null or absent = everywhere. */
  selection?: Mask | null;
  /** The stroke paints the layer's mask toward `maskTarget` (0..1) instead of its pixels (FR-LAY-04). */
  onMask?: { target: number } | null;
};

/**
 * Quick Mask (FR-SEL-06): the selection shown as a red overlay on unselected pixels (null selection = all
 * selected), and a stroke painting it toward `target` (0..1).
 */
export type QuickMaskOverlay = {
  selection: Mask | null;
  stroke?: { buffer: StrokeBuffer; settings: BrushSettings; target: number } | null;
};

/** Free Transform in progress (FR-TRF-04): these raster layers are drawn under `matrix` (doc → doc). */
export type TransformPreview = { layerIds: ReadonlySet<string>; matrix: readonly number[] };

const IDENTITY3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** An affine [a, b, c, d, e, f], or a row-major homography (9 values), as a column-major mat3. */
function mat3(m: readonly number[]): Float32Array {
  if (m.length === 9)
    return new Float32Array([m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!]);
  return new Float32Array([m[0]!, m[1]!, 0, m[2]!, m[3]!, 0, m[4]!, m[5]!, 1]);
}

/** The most a transform enlarges anything (an upper bound); endless with a perspective. */
const enlargement = (m: readonly number[]) =>
  m.length === 9 && (m[6] !== 0 || m[7] !== 0)
    ? Infinity
    : m.length === 9
      ? Math.hypot(m[0]!, m[1]!, m[3]!, m[4]!)
      : Math.hypot(m[0]!, m[1]!, m[2]!, m[3]!);

/** The most tiles `layers` can draw with `visible` of them in view. A layer style adds up to three more passes. */
function tilesOf(layers: readonly Layer[], visible: number): number {
  let count = 0;
  for (const l of layers) {
    if (!l.visible) continue;
    if (l.type === 'group') count += tilesOf(l.children, visible);
    else if (l.mask?.enabled) count += Math.min(visible, l.mask.grid.size);
    if (hasPixels(l)) count += Math.min(visible, l.tiles.size) * (hasStyles(l.styles) ? 4 : 1);
  }
  return count;
}

/** Move tool drag in progress (FR-TRF-07): these raster layers are drawn shifted by whole pixels. */
export type MovePreview = { layerIds: ReadonlySet<string>; dx: number; dy: number };

/** A tile to draw: its key, and its corner in document px. */
type Place = { key: TileKey; x: number; y: number };
const placeOf = (key: TileKey): Place => {
  const [tx, ty] = parseTileKey(key);
  return { key, x: tx * TILE_SIZE, y: ty * TILE_SIZE };
};

type DrawContext = {
  docToClip: Float32Array;
  visible: Place[];
  /** Visible part of the canvas, in document px. */
  rect: { x0: number; y0: number; x1: number; y1: number };
  viewport: Viewport;
  size: Size;
  stroke?: StrokePreview;
  move?: MovePreview;
  transform?: TransformPreview;
  effects?: (layer: StyledLayer) => EffectPasses | null;
};

type Size = { cssWidth: number; cssHeight: number; width: number; height: number; dpr: number };
type Target = { texture: WebGLTexture; framebuffer: WebGLFramebuffer };

/** Neutral grey around the canvas (FR-GEN-02); the editor sets it from the theme or Preferences. */
export const DEFAULT_SURROUND: [number, number, number] = [0x3a, 0x3a, 0x3a];
const withBlend = (source: string) => source.replace('//#include blend', blendGlsl);

/**
 * WebGL2 compositor (docs/02 §5.2): the layer tree is composited bottom → top into a screen-space buffer
 * (RGBA16F when the driver supports it), then presented over the transparency checkerboard.
 * - Normal layers use fixed-function premultiplied source-over (fast path).
 * - Other blend modes copy the current buffer to a backdrop texture and apply the W3C formula in-shader.
 * - Pass-through groups composite their children inline; other groups render into their own buffer first.
 * The CPU reference is doc/flatten.ts (compositeSpan); gpu.gpu.test.ts checks they agree.
 */
export class Compositor {
  readonly gl: WebGL2RenderingContext;
  readonly quad: WebGLBuffer;
  readonly textures: TextureCache;
  /** Format of the screen-space buffers; set from the stroke buffer's self-test (same capability). */
  targetFormat: StrokeFormat = 'rgba8';
  /** Colour around the canvas, sRGB 0..255. */
  surround: [number, number, number] = DEFAULT_SURROUND;
  private readonly layerProgram: Program;
  private readonly groupProgram: Program;
  private readonly checkerProgram: Program;
  private readonly presentProgram: Program;
  private readonly gridProgram: Program;
  private readonly quickMaskProgram: Program;
  private readonly adjustProgram: Program;
  /** Screen px → document px for this frame (Dissolve in group buffers). */
  private screenToDoc: [number, number, number, number] = [1, 0, -1, 0];
  /** The cross terms of screenToDoc under Rotate View (FR-NAV-03): doc.x += frag.y·[0], doc.y += frag.x·[1]. */
  private screenToDocShear: [number, number] = [0, 0];
  /** Each adjustment layer's lookup table, re-uploaded when its adjustment object is replaced. */
  private readonly luts = new Map<string, { adjustment: Adjustment; texture: WebGLTexture }>();
  private readonly grains = new Map<BrushTip, WebGLTexture>();
  /** Selection mask textures (R8) of the stroke preview, for the selection in `maskOwner`. */
  private readonly masks = new Map<MaskTile, WebGLTexture>();
  private maskOwner: Mask | null = null;
  /** What the last frame showed: while it changes, tiles sharpen a few at a time (texture-cache.ts). */
  private lastView = '';
  private readonly vao: WebGLVertexArrayObject;
  private readonly linearSampler: WebGLSampler;
  private readonly nearestSampler: WebGLSampler;
  private pool: Target[] = [];
  private free: Target[] = [];
  private poolSize = { width: 0, height: 0, format: '' };

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.quad = createUnitQuad(gl);
    this.textures = new TextureCache(gl);
    this.layerProgram = createProgram(gl, tileVert, withBlend(layerFrag));
    this.groupProgram = createProgram(gl, screenVert, withBlend(groupFrag));
    this.checkerProgram = createProgram(gl, quadVert, checkerFrag);
    // The final composite is drawn as a document-rect quad, so pixels kept outside the canvas (moved layers)
    // never show, with exactly the same edge as the checkerboard.
    this.presentProgram = createProgram(gl, quadVert, withBlend(groupFrag));
    this.gridProgram = createProgram(gl, quadVert, gridFrag);
    this.quickMaskProgram = createProgram(gl, tileVert, quickMaskFrag);
    this.adjustProgram = createProgram(gl, tileVert, withBlend(adjustFrag));
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.linearSampler = this.sampler(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    this.nearestSampler = this.sampler(gl.NEAREST, gl.NEAREST);
  }

  private sampler(min: number, mag: number): WebGLSampler {
    const gl = this.gl;
    const s = gl.createSampler()!;
    gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, min);
    gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, mag);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return s;
  }

  // ---- screen-space buffers --------------------------------------------------------------------

  private resizePool(width: number, height: number): void {
    const format = this.targetFormat;
    if (this.poolSize.width === width && this.poolSize.height === height && this.poolSize.format === format)
      return;
    this.disposePool();
    this.poolSize = { width, height, format };
  }

  /** A cleared buffer the size of the canvas. Return it with release(). */
  private acquire(): Target {
    const gl = this.gl;
    // A buffer is read on units 0 and 2. One that is used again may still be bound there, and WebGL leaves out
    // every draw into a texture that the program could also read, even when its shader does not.
    for (const unit of [gl.TEXTURE2, gl.TEXTURE0]) {
      gl.activeTexture(unit);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    let t = this.free.pop();
    if (!t) {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      const { width, height } = this.poolSize;
      if (this.targetFormat === 'rgba16f') gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
      else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const framebuffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      t = { texture, framebuffer };
      this.pool.push(t);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return t;
  }

  private release(t: Target): void {
    this.free.push(t);
  }

  /** A copy of `target` to read the backdrop from while drawing into `target`. */
  private backdropOf(target: Target): Target {
    const gl = this.gl;
    const copy = this.acquire();
    const { width, height } = this.poolSize;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, copy.framebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    return copy;
  }

  // ---- rendering -------------------------------------------------------------------------------

  /** Draws the document into the canvas (default framebuffer) of size (width × height) device pixels. */
  render(
    doc: Document,
    viewport: Viewport,
    size: Size,
    stroke?: StrokePreview,
    move?: MovePreview,
    overlays: {
      pixelGrid?: boolean;
      quickMask?: QuickMaskOverlay | null;
      transform?: TransformPreview | null;
      /** Each styled layer's effect passes (FR-LAY-07), as last computed. */
      effects?: (layer: StyledLayer) => EffectPasses | null;
    } = {},
  ): void {
    const gl = this.gl;
    const visible = this.visibleTiles(doc, viewport, size);
    const view = [
      viewport.zoom,
      viewport.panX,
      viewport.panY,
      viewport.rotation,
      size.width,
      size.height,
    ].join();
    const scale = viewport.zoom * size.dpr;
    const { transform: turned } = overlays;
    this.textures.beginFrame({
      scale,
      tiles: tilesOf(doc.layers, visible.length),
      enlarged: turned && {
        scale: scale * enlargement(turned.matrix),
        tiles: tilesOf(
          [...doc.allLayers()].filter((l) => turned.layerIds.has(l.id)),
          Infinity,
        ),
      },
      moving: view !== this.lastView && this.lastView !== '',
    });
    this.lastView = view;
    this.resizePool(size.width, size.height);
    gl.viewport(0, 0, size.width, size.height);
    gl.bindVertexArray(this.vao);
    const docToClip = viewport.docToClip(size.cssWidth, size.cssHeight);

    const main = this.acquire();
    const r = viewport.visibleDocRect(size.cssWidth, size.cssHeight);
    const rect = {
      x0: Math.max(0, r.x0),
      y0: Math.max(0, r.y0),
      x1: Math.min(doc.width, r.x1),
      y1: Math.min(doc.height, r.y1),
    };
    const transform = overlays.transform ?? undefined;
    // Dissolve in a group buffer needs the document pixel under each screen pixel (GL y points up).
    if (viewport.rotation === 0) {
      const k = 1 / (size.dpr * viewport.zoom);
      this.screenToDoc = [
        k,
        -viewport.panX / viewport.zoom,
        -k,
        (size.cssHeight - viewport.panY) / viewport.zoom,
      ];
      this.screenToDocShear = [0, 0];
    } else {
      // css = (frag.x, H − frag.y) / dpr, then the view's screen → document affine.
      const [a, b, c, d, e, f] = viewport.screenToDocAffine();
      this.screenToDoc = [a / size.dpr, c * size.cssHeight + e, -d / size.dpr, d * size.cssHeight + f];
      this.screenToDocShear = [-c / size.dpr, b / size.dpr];
    }
    const effects = overlays.effects;
    this.drawLayers(doc.layers, main, {
      docToClip,
      visible,
      rect,
      viewport,
      size,
      stroke,
      move,
      transform,
      effects,
    });

    // Present: surround, checkerboard under the document, then the composite (premultiplied source-over).
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.clearColor(this.surround[0] / 255, this.surround[1] / 255, this.surround[2] / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.checkerProgram.program);
    gl.uniformMatrix3fv(this.checkerProgram.uniform('u_docToClip'), false, docToClip);
    gl.uniform4f(this.checkerProgram.uniform('u_rect'), 0, 0, doc.width, doc.height);
    gl.uniform1f(this.checkerProgram.uniform('u_cell'), 8 * size.dpr);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const present = this.presentProgram;
    gl.useProgram(present.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniformMatrix3fv(present.uniform('u_docToClip'), false, docToClip);
    gl.uniform4f(present.uniform('u_rect'), 0, 0, doc.width, doc.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, main.texture);
    gl.uniform1i(present.uniform('u_src'), 0);
    gl.uniform1i(present.uniform('u_backdrop'), 2);
    gl.uniform1f(present.uniform('u_opacity'), 1);
    gl.uniform1i(present.uniform('u_blendMode'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    this.release(main);
    if (overlays.quickMask) this.drawQuickMask(overlays.quickMask, doc, visible, docToClip);
    if (overlays.pixelGrid && viewport.zoom >= PIXEL_GRID_ZOOM) {
      const grid = this.gridProgram;
      gl.useProgram(grid.program);
      gl.uniformMatrix3fv(grid.uniform('u_docToClip'), false, docToClip);
      gl.uniform4f(grid.uniform('u_rect'), 0, 0, doc.width, doc.height);
      gl.uniform1f(grid.uniform('u_zoom'), viewport.zoom);
      gl.uniform2f(grid.uniform('u_pan'), viewport.panX, viewport.panY);
      gl.uniform1f(grid.uniform('u_dpr'), size.dpr);
      gl.uniform1f(grid.uniform('u_height'), size.height);
      gl.uniform1i(grid.uniform('u_turned'), viewport.rotation === 0 ? 0 : 1);
      gl.uniform4f(grid.uniform('u_screenToDoc'), ...this.screenToDoc);
      gl.uniform2f(grid.uniform('u_screenToDocShear'), ...this.screenToDocShear);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    this.textures.endFrame();
  }

  /** Some tiles are less sharp than they should be: draw another frame. */
  get refining(): boolean {
    return this.textures.refining;
  }

  /**
   * Binds textures while `program` draws tiles into `target`. With thousands of tiles in view every call counts, so
   * the unit is only changed when it has to be. `level`: as in TextureCache.get.
   */
  private binder(program: Program, target: Target, blend: boolean, level?: number) {
    const gl = this.gl;
    let active = -1;
    const activate = (unit: number) => {
      if (unit !== active) gl.activeTexture(gl.TEXTURE0 + unit);
      active = unit;
    };
    const bind = (unit: number, texture: WebGLTexture | null) => {
      activate(unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    };
    // Making a tile's texture uses the GPU too: this puts back what that changed.
    const resume = () => {
      active = -1;
      gl.useProgram(program.program);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.viewport(0, 0, this.poolSize.width, this.poolSize.height);
      if (blend) gl.enable(gl.BLEND);
    };
    const bindTile = (unit: number, tile: Tile) => bind(unit, this.textures.get(tile, resume, level));
    return { activate, bind, bindTile };
  }

  /** Setters for integer uniforms that skip a value already set: most are the same for every tile. */
  private flags<Name extends string>(program: Program, ...names: Name[]) {
    const setters = names.map((name) => {
      const location = program.uniform(name);
      let last = NaN;
      const set = (value: number) => {
        if (value !== last) this.gl.uniform1i(location, value);
        last = value;
      };
      return [name, set] as const;
    });
    return Object.fromEntries(setters) as Record<Name, (value: number) => void>;
  }

  /** Quick Mask: 50 % red over unselected pixels, on screen after the composite (FR-SEL-06). */
  private drawQuickMask(
    qm: QuickMaskOverlay,
    doc: Document,
    visible: readonly Place[],
    docToClip: Float32Array,
  ): void {
    const gl = this.gl;
    const p = this.quickMaskProgram;
    gl.useProgram(p.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniformMatrix3fv(p.uniform('u_docToClip'), false, docToClip);
    gl.uniformMatrix3fv(p.uniform('u_transform'), false, IDENTITY3);
    gl.uniform1f(p.uniform('u_tileSize'), TILE_SIZE);
    gl.uniform2f(p.uniform('u_docSize'), doc.width, doc.height);
    gl.uniform1i(p.uniform('u_mask'), 4);
    gl.uniform1i(p.uniform('u_stroke'), 1);
    gl.uniform1i(p.uniform('u_grain'), 3);
    const stroke = qm.stroke ?? null;
    const grain = stroke && !stroke.settings.aliased ? this.grainTexture(stroke.settings.tip) : null;
    gl.uniform1i(p.uniform('u_hasGrain'), grain ? 1 : 0);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, grain);
    gl.uniform1f(p.uniform('u_brushOpacity'), stroke?.settings.opacity ?? 1);
    gl.uniform1f(p.uniform('u_target'), stroke?.target ?? 1);
    for (const { key, x, y } of visible) {
      const sel = qm.selection;
      const tile = sel?.tile(key);
      const strokeTex = stroke?.buffer.texture(key);
      const mode = !sel || tile?.full ? 0 : tile ? 1 : 2;
      if (mode === 0 && !strokeTex) continue; // fully selected and untouched: nothing to tint
      gl.uniform2f(p.uniform('u_tileOrigin'), x, y);
      gl.uniform1i(p.uniform('u_maskMode'), mode);
      gl.uniform1i(p.uniform('u_hasStroke'), strokeTex ? 1 : 0);
      if (mode === 1) {
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.maskTexture(sel!, tile!));
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, strokeTex ?? null);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
  }

  private drawLayers(layers: readonly Layer[], target: Target, ctx: DrawContext): void {
    /** The clipping base for the layers above it: the last unclipped layer (FR-LAY-05, as flatten.ts). */
    let base: Layer | null = null;
    for (const layer of layers) {
      const clipped = layer.type !== 'group' && layer.clipped && base !== null;
      if (!clipped) base = layer;
      if (!layer.visible) continue;
      if (clipped && !base!.visible) continue;
      if (layer.type === 'group') {
        if (layer.passThrough && layer.opacity === 1) {
          this.drawLayers(layer.children, target, ctx);
          continue;
        }
        if (layer.opacity === 0) continue;
        const buffer = this.acquire();
        this.drawLayers(layer.children, buffer, ctx);
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, target.framebuffer);
        const mode = layer.passThrough ? 0 : blendModeIndex(layer.blendMode);
        const backdrop = mode === 0 || mode === DISSOLVE ? null : this.backdropOf(target);
        this.drawBuffer(buffer, layer.opacity, mode, backdrop);
        if (backdrop) this.release(backdrop);
        this.release(buffer);
        continue;
      }
      if (layer.type === 'adjustment') {
        const clip = clipped && hasPixels(base!) ? base! : null;
        const preview = ctx.stroke?.layerId === layer.id && ctx.stroke.onMask ? ctx.stroke : undefined;
        this.drawAdjustment(layer, target, ctx, clip, preview);
        continue;
      }
      const opacity = layer.opacity * layer.fillOpacity;
      const preview = ctx.stroke && ctx.stroke.layerId === layer.id ? ctx.stroke : undefined;
      const clip = clipped && hasPixels(base!) ? base! : null;
      // Layer styles (FR-LAY-07): shadow and glow beneath the pixels, the stroke above; fill opacity does
      // not apply to them (docs/05 §1).
      const fx = ctx.effects?.(layer) ?? null;
      for (const pass of fx?.below ?? []) this.drawEffect(layer, pass, target, ctx, clip);
      if (opacity > 0) {
        const mode = blendModeIndex(layer.blendMode);
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, target.framebuffer);
        const backdrop = mode === 0 || mode === DISSOLVE ? null : this.backdropOf(target);
        this.drawRaster(layer, target, opacity, mode, backdrop, ctx, preview, clip);
        if (backdrop) this.release(backdrop);
      }
      for (const pass of fx?.above ?? []) this.drawEffect(layer, pass, target, ctx, clip);
    }
  }

  /**
   * One effect of a styled layer: its tiles drawn like the layer's own (moved and transformed with it,
   * clipped to the same base), with the layer's opacity × the effect's and the effect's blend mode. The
   * layer's mask already shaped the effect, so it is not applied again.
   */
  private drawEffect(
    layer: RasterLayer | VectorLayer,
    pass: EffectPass,
    target: Target,
    ctx: DrawContext,
    clip: RasterLayer | VectorLayer | null,
  ): void {
    const opacity = layer.opacity * pass.opacity;
    if (opacity === 0) return;
    const mode = blendModeIndex(pass.blendMode);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, target.framebuffer);
    const backdrop = mode === 0 || mode === DISSOLVE ? null : this.backdropOf(target);
    const effect = { ...layer, tiles: pass.tiles, mask: null } as RasterLayer;
    this.drawRaster(effect, target, opacity, mode, backdrop, ctx, undefined, clip);
    if (backdrop) this.release(backdrop);
  }

  /** Draws the layer's tiles into `target`, which the caller has bound. */
  private drawRaster(
    layer: RasterLayer | VectorLayer,
    target: Target,
    opacity: number,
    mode: number,
    backdrop: Target | null,
    ctx: DrawContext,
    preview: StrokePreview | undefined,
    clip: RasterLayer | VectorLayer | null = null,
  ): void {
    const gl = this.gl;
    const p = this.layerProgram;
    gl.useProgram(p.program);
    // Dissolve is drawn with Normal's blending; the shader keeps or drops each pixel.
    const blend = mode === 0 || mode === DISSOLVE;
    if (blend) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, backdrop!.texture);
    }
    gl.uniformMatrix3fv(p.uniform('u_docToClip'), false, ctx.docToClip);
    // A layer under Free Transform draws all its tiles through the matrix (the viewport culling does not apply).
    const transformed = ctx.transform?.layerIds.has(layer.id) ? ctx.transform : undefined;
    gl.uniformMatrix3fv(p.uniform('u_transform'), false, transformed ? mat3(transformed.matrix) : IDENTITY3);
    // Enlarged, it shows more of its own pixels than the rest of the view.
    const level = transformed
      ? levelFor(ctx.viewport.zoom * ctx.size.dpr * enlargement(transformed.matrix))
      : undefined;
    gl.uniform1f(p.uniform('u_tileSize'), TILE_SIZE);
    gl.uniform1i(p.uniform('u_tile'), 0);
    gl.uniform1i(p.uniform('u_stroke'), 1);
    gl.uniform1i(p.uniform('u_backdrop'), 2);
    gl.uniform1i(p.uniform('u_blendMode'), mode);
    gl.uniform1f(p.uniform('u_layerOpacity'), opacity);
    gl.bindSampler(0, ctx.viewport.zoom * ctx.size.dpr >= 2 ? this.nearestSampler : this.linearSampler);
    if (preview) {
      const [r, g, b] = preview.settings.color;
      gl.uniform3f(p.uniform('u_color'), r / 255, g / 255, b / 255);
      gl.uniform1f(p.uniform('u_brushOpacity'), preview.settings.opacity);
      gl.uniform1i(p.uniform('u_mode'), preview.settings.mode === 'erase' ? 1 : 0);
      gl.uniform1i(p.uniform('u_paintBlend'), blendModeIndex(preview.settings.blendMode ?? 'normal'));
      gl.uniform1i(p.uniform('u_preserveAlpha'), preview.preserveAlpha ? 1 : 0);
      const grain = preview.settings.aliased ? null : this.grainTexture(preview.settings.tip);
      gl.uniform1i(p.uniform('u_hasGrain'), grain ? 1 : 0);
      gl.uniform1i(p.uniform('u_grain'), 3);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, grain);
    } else {
      gl.uniform1i(p.uniform('u_hasGrain'), 0);
    }
    gl.uniform1i(p.uniform('u_mask'), 4);
    gl.uniform1i(p.uniform('u_hasMask'), 0);
    const selection = preview?.selection ?? null;
    // The layer mask (FR-LAY-04): sampled with the layer's sampler on unit 5, so filtering matches.
    const layerMask = layer.mask?.enabled || preview?.onMask ? (layer.mask ?? null) : null;
    gl.uniform1i(p.uniform('u_layerMaskTile'), 5);
    gl.uniform1f(p.uniform('u_layerMaskBackground'), (layerMask?.background ?? 255) / 255);
    gl.uniform1i(p.uniform('u_strokeOnMask'), preview?.onMask ? 1 : 0);
    gl.uniform1f(p.uniform('u_maskTarget'), preview?.onMask?.target ?? 1);
    gl.bindSampler(5, ctx.viewport.zoom * ctx.size.dpr >= 2 ? this.nearestSampler : this.linearSampler);
    // Clipping base (FR-LAY-05) on units 6 and 7, sampled like the layer.
    const clipMask = clip?.mask?.enabled ? clip.mask : null;
    gl.uniform1i(p.uniform('u_clip'), clip ? 1 : 0);
    gl.uniform1i(p.uniform('u_clipTile'), 6);
    gl.uniform1i(p.uniform('u_clipMaskTile'), 7);
    gl.uniform1f(p.uniform('u_clipMaskBackground'), (clipMask?.background ?? 255) / 255);
    gl.uniform1f(p.uniform('u_clipOpacity'), clip ? clip.opacity * clip.fillOpacity : 1);
    for (const unit of [6, 7])
      gl.bindSampler(unit, ctx.viewport.zoom * ctx.size.dpr >= 2 ? this.nearestSampler : this.linearSampler);
    const moving = ctx.move?.layerIds.has(layer.id) ? ctx.move : undefined;
    const [ox, oy] = moving ? [moving.dx, moving.dy] : [0, 0];
    const places = transformed
      ? Array.from(layer.tiles.keys(), placeOf)
      : moving
        ? this.movedTiles(layer, moving, ctx.rect)
        : ctx.visible;
    const { activate, bind, bindTile } = this.binder(p, target, blend, level);
    const set = this.flags(p, 'u_layerMask', 'u_clipMask', 'u_hasMask', 'u_hasTile', 'u_hasStroke');
    const origin = p.uniform('u_tileOrigin');
    for (const { key, x, y } of places) {
      const tile = layer.tiles.get(key);
      const mask = selection?.tile(key);
      // Outside the selection the stroke shows nothing; fully selected tiles need no mask.
      const strokeTex = selection && !mask ? undefined : preview?.buffer.texture(key);
      if (!tile && !strokeTex) continue;
      // Mask painting changes how the layer's own pixels show: nothing to draw without pixels.
      if (!tile && preview?.onMask) continue;
      const maskTileOf = layerMask?.grid.get(key);
      // A hidden tile (hide-all background, no mask tile) draws nothing unless a mask stroke reaches it.
      if (layerMask && !maskTileOf && layerMask.background === 0 && !(strokeTex && preview?.onMask)) continue;
      set.u_layerMask(!layerMask ? 0 : maskTileOf ? 1 : 2);
      if (clip) {
        // Where the base has no pixels the clipped layer shows nothing.
        const clipTile = clip.tiles.get(key);
        if (!clipTile) continue;
        bindTile(6, clipTile);
        const clipMaskTile = clipMask?.grid.get(key);
        set.u_clipMask(!clipMask ? 0 : clipMaskTile ? 1 : 2);
        if (clipMaskTile) bindTile(7, clipMaskTile);
      }
      if (maskTileOf) bindTile(5, maskTileOf);
      const partial = strokeTex && mask && !mask.full ? mask : null;
      set.u_hasMask(partial ? 1 : 0);
      if (partial) {
        activate(4); // a new mask texture is bound where it is made
        bind(4, this.maskTexture(selection!, partial));
      }
      gl.uniform2f(origin, x + ox, y + oy);
      set.u_hasTile(tile ? 1 : 0);
      set.u_hasStroke(strokeTex ? 1 : 0);
      if (strokeTex) bind(1, strokeTex);
      if (tile) bindTile(0, tile);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    if (preview) bind(1, null); // the next dabs are drawn into it
    gl.bindSampler(0, null);
    for (const unit of [5, 6, 7]) gl.bindSampler(unit, null);
  }

  /**
   * An adjustment layer (FR-ADJ-01): adjust.frag rewrites each visible tile of `target` from a copy of it,
   * mixing the adjusted colour in by opacity × mask (× the clipping base). Alpha is unchanged.
   */
  private drawAdjustment(
    layer: Extract<Layer, { type: 'adjustment' }>,
    target: Target,
    ctx: DrawContext,
    clip: RasterLayer | VectorLayer | null,
    preview?: StrokePreview,
  ): void {
    const opacity = layer.opacity * layer.fillOpacity;
    if (opacity === 0 || isNeutral(layer.adjustment)) return;
    const gl = this.gl;
    const prepared = preparedFor(layer.adjustment);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    const backdrop = this.backdropOf(target);
    const p = this.adjustProgram;
    gl.useProgram(p.program);
    gl.disable(gl.BLEND);
    gl.uniformMatrix3fv(p.uniform('u_docToClip'), false, ctx.docToClip);
    gl.uniformMatrix3fv(p.uniform('u_transform'), false, IDENTITY3);
    gl.uniform1f(p.uniform('u_tileSize'), TILE_SIZE);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, backdrop.texture);
    gl.uniform1i(p.uniform('u_backdrop'), 2);
    gl.uniform1i(p.uniform('u_hasLut'), prepared.lut ? 1 : 0);
    gl.uniform1i(p.uniform('u_lut'), 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(
      gl.TEXTURE_2D,
      prepared.lut ? this.lutTexture(layer.id, layer.adjustment, prepared.lut) : null,
    );
    gl.uniform1i(p.uniform('u_stage'), prepared.stage);
    gl.uniform4fv(p.uniform('u_p[0]'), prepared.params);
    gl.uniform1i(p.uniform('u_blendMode'), blendModeIndex(layer.blendMode));
    gl.uniform1f(p.uniform('u_opacity'), opacity);
    const sampler = ctx.viewport.zoom * ctx.size.dpr >= 2 ? this.nearestSampler : this.linearSampler;
    const mask = layer.mask?.enabled ? layer.mask : null;
    gl.uniform1i(p.uniform('u_layerMaskTile'), 5);
    gl.uniform1f(p.uniform('u_layerMaskBackground'), (mask?.background ?? 255) / 255);
    const clipMask = clip?.mask?.enabled ? clip.mask : null;
    gl.uniform1i(p.uniform('u_clip'), clip ? 1 : 0);
    gl.uniform1i(p.uniform('u_clipTile'), 6);
    gl.uniform1i(p.uniform('u_clipMaskTile'), 7);
    gl.uniform1f(p.uniform('u_clipMaskBackground'), (clipMask?.background ?? 255) / 255);
    gl.uniform1f(p.uniform('u_clipOpacity'), clip ? clip.opacity * clip.fillOpacity : 1);
    for (const unit of [5, 6, 7]) gl.bindSampler(unit, sampler);
    // A stroke on the mask (painting an adjustment layer), clipped by the selection as on raster layers.
    const selection = preview?.selection ?? null;
    gl.uniform1i(p.uniform('u_stroke'), 1);
    gl.uniform1i(p.uniform('u_grain'), 3);
    gl.uniform1i(p.uniform('u_mask'), 4);
    gl.uniform1f(p.uniform('u_maskTarget'), preview?.onMask?.target ?? 1);
    gl.uniform1f(p.uniform('u_brushOpacity'), preview?.settings.opacity ?? 1);
    const grain = preview && !preview.settings.aliased ? this.grainTexture(preview.settings.tip) : null;
    gl.uniform1i(p.uniform('u_hasGrain'), grain ? 1 : 0);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, grain);
    gl.bindSampler(1, sampler);
    const { activate, bind, bindTile } = this.binder(p, target, false);
    const set = this.flags(p, 'u_layerMask', 'u_clipMask', 'u_hasMask', 'u_hasStroke');
    const origin = p.uniform('u_tileOrigin');
    for (const { key, x, y } of ctx.visible) {
      const maskTile = mask?.grid.get(key);
      const selected = selection?.tile(key);
      const strokeTex = !preview || (selection && !selected) ? undefined : preview.buffer.texture(key);
      if (mask && !maskTile && mask.background === 0 && !strokeTex) continue;
      set.u_hasStroke(strokeTex ? 1 : 0);
      if (strokeTex) bind(1, strokeTex);
      const partial = strokeTex && selected && !selected.full ? selected : null;
      set.u_hasMask(partial ? 1 : 0);
      if (partial) {
        activate(4);
        bind(4, this.maskTexture(selection!, partial));
      }
      set.u_layerMask(!mask ? 0 : maskTile ? 1 : 2);
      if (maskTile) bindTile(5, maskTile);
      if (clip) {
        const clipTile = clip.tiles.get(key);
        if (!clipTile) continue;
        bindTile(6, clipTile);
        const clipMaskTile = clipMask?.grid.get(key);
        set.u_clipMask(!clipMask ? 0 : clipMaskTile ? 1 : 2);
        if (clipMaskTile) bindTile(7, clipMaskTile);
      }
      gl.uniform2f(origin, x, y);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    if (preview) bind(1, null);
    for (const unit of [1, 5, 6, 7]) gl.bindSampler(unit, null);
    this.release(backdrop);
  }

  /** The 256×1 RGBA8 lookup table of an adjustment layer (red, green and blue tables). */
  private lutTexture(id: string, adjustment: Adjustment, lut: Uint8Array): WebGLTexture {
    const gl = this.gl;
    let entry = this.luts.get(id);
    if (!entry) {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      entry = { adjustment: adjustment, texture };
      this.luts.set(id, entry);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    } else if (entry.adjustment !== adjustment) {
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, lut);
      entry.adjustment = adjustment;
    }
    return entry.texture;
  }

  /** Composites a screen-space buffer onto the bound framebuffer. */
  private drawBuffer(src: Target, opacity: number, mode: number, backdrop: Target | null = null): void {
    const gl = this.gl;
    const p = this.groupProgram;
    gl.useProgram(p.program);
    // Dissolve is drawn with Normal's blending; the shader keeps or drops each pixel.
    if (mode === 0 || mode === DISSOLVE) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, backdrop!.texture);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.texture);
    gl.uniform1i(p.uniform('u_src'), 0);
    gl.uniform1i(p.uniform('u_backdrop'), 2);
    gl.uniform1f(p.uniform('u_opacity'), opacity);
    gl.uniform1i(p.uniform('u_blendMode'), mode);
    gl.uniform4f(p.uniform('u_screenToDoc'), ...this.screenToDoc);
    gl.uniform2f(p.uniform('u_screenToDocShear'), ...this.screenToDocShear);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** The layer's tiles that land in the visible canvas `rect` once shifted by the move offset. */
  private movedTiles(layer: RasterLayer | VectorLayer, move: MovePreview, rect: DrawContext['rect']) {
    return Array.from(layer.tiles.keys(), placeOf).filter((place) => {
      const x = place.x + move.dx;
      const y = place.y + move.dy;
      return x < rect.x1 && x + TILE_SIZE > rect.x0 && y < rect.y1 && y + TILE_SIZE > rect.y0;
    });
  }

  /** R8 grain map of a textured brush tip (null for round), uploaded once. */
  /** R8 texture of a partly selected tile; the cache belongs to one selection and is dropped with it. */
  private maskTexture(selection: Mask, tile: MaskTile): WebGLTexture {
    if (this.maskOwner !== selection) {
      for (const tex of this.masks.values()) this.gl.deleteTexture(tex);
      this.masks.clear();
      this.maskOwner = selection;
    }
    let tex = this.masks.get(tile);
    if (tex) return tex;
    const gl = this.gl;
    tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, TILE_SIZE, TILE_SIZE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE_SIZE, TILE_SIZE, gl.RED, gl.UNSIGNED_BYTE, tile.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.masks.set(tile, tex);
    return tex;
  }

  private grainTexture(tip: BrushTip): WebGLTexture | null {
    const data = tipGrain(tip);
    if (!data) return null;
    let tex = this.grains.get(tip);
    if (tex) return tex;
    const gl = this.gl;
    tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, GRAIN_SIZE, GRAIN_SIZE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRAIN_SIZE, GRAIN_SIZE, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.grains.set(tip, tex);
    return tex;
  }

  /** The tiles inside both the document and the visible viewport. */
  private visibleTiles(
    doc: Document,
    viewport: Viewport,
    size: { cssWidth: number; cssHeight: number },
  ): Place[] {
    const r = viewport.visibleDocRect(size.cssWidth, size.cssHeight);
    const tx0 = Math.max(0, Math.floor(r.x0 / TILE_SIZE));
    const ty0 = Math.max(0, Math.floor(r.y0 / TILE_SIZE));
    const tx1 = Math.min(Math.ceil(doc.width / TILE_SIZE), Math.ceil(r.x1 / TILE_SIZE));
    const ty1 = Math.min(Math.ceil(doc.height / TILE_SIZE), Math.ceil(r.y1 / TILE_SIZE));
    const places: Place[] = [];
    for (let ty = ty0; ty < ty1; ty++)
      for (let tx = tx0; tx < tx1; tx++)
        places.push({ key: tileKey(tx, ty), x: tx * TILE_SIZE, y: ty * TILE_SIZE });
    return places;
  }

  private disposePool(): void {
    const gl = this.gl;
    for (const t of this.pool) {
      gl.deleteTexture(t.texture);
      gl.deleteFramebuffer(t.framebuffer);
    }
    this.pool = [];
    this.free = [];
  }

  dispose(): void {
    for (const tex of this.grains.values()) this.gl.deleteTexture(tex);
    this.grains.clear();
    for (const tex of this.masks.values()) this.gl.deleteTexture(tex);
    this.masks.clear();
    for (const { texture } of this.luts.values()) this.gl.deleteTexture(texture);
    this.luts.clear();
    this.disposePool();
    this.textures.dispose();
  }
}
