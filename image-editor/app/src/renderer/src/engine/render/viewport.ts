export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 64;

/** Zoom In / Zoom Out steps (FR-NAV-01), as in Photoshop: 1 % … 6400 %. */
export const ZOOM_STEPS = [
  0.01, 0.02, 0.03, 0.04, 0.05, 0.0625, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667, 1, 2, 3, 4, 5, 6, 7,
  8, 12, 16, 32, 64,
];

/** The next zoom step above (+1) or below (−1) `zoom`; a zoom between steps snaps to the neighbour. */
export function nextZoomStep(zoom: number, dir: 1 | -1): number {
  const eps = 1e-6;
  if (dir > 0) return ZOOM_STEPS.find((z) => z > zoom * (1 + eps)) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((z) => z < zoom * (1 - eps)) ?? MIN_ZOOM;
}

/** Zoom at which the pixel grid appears (FR-NAV-01: ≥ 800 %). */
export const PIXEL_GRID_ZOOM = 8;

/**
 * Maps document pixels to canvas CSS pixels (FR-NAV-01/02/03). Zoom and pan place the document in an
 * upright frame, u = doc · zoom + pan; Rotate View then turns that frame about the view's centre:
 * screen = C + R(rotation) · (u − C). Scrollbars, rulers and the Navigator work in the upright frame, which
 * the turn leaves alone, and the overlays are drawn in it and turned as a whole (CSS, about the centre).
 * With no rotation, screen = u exactly. Pure, so it is unit-tested without a GPU.
 */
export class Viewport {
  zoom = 1;
  panX = 0;
  panY = 0;
  /** Rotate View (R, FR-NAV-03): radians, clockwise on screen, in (−π, π]. */
  rotation = 0;
  /** The view's CSS size (its centre is the pivot of the rotation). */
  width = 0;
  height = 0;

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  /** Upright frame → screen. */
  private turn(ux: number, uy: number): [number, number] {
    if (this.rotation === 0) return [ux, uy];
    const c = Math.cos(this.rotation);
    const s = Math.sin(this.rotation);
    const cx = this.width / 2;
    const cy = this.height / 2;
    return [cx + c * (ux - cx) - s * (uy - cy), cy + s * (ux - cx) + c * (uy - cy)];
  }

  /** Screen → upright frame. */
  upright(sx: number, sy: number): [number, number] {
    if (this.rotation === 0) return [sx, sy];
    const c = Math.cos(this.rotation);
    const s = Math.sin(this.rotation);
    const cx = this.width / 2;
    const cy = this.height / 2;
    return [cx + c * (sx - cx) + s * (sy - cy), cy - s * (sx - cx) + c * (sy - cy)];
  }

  docToScreen(x: number, y: number): [number, number] {
    return this.turn(x * this.zoom + this.panX, y * this.zoom + this.panY);
  }

  screenToDoc(sx: number, sy: number): [number, number] {
    const [ux, uy] = this.upright(sx, sy);
    return [(ux - this.panX) / this.zoom, (uy - this.panY) / this.zoom];
  }

  /**
   * Screen CSS px → document px as an affine [a, b, c, d, e, f]: doc = (a·sx + c·sy + e, b·sx + d·sy + f).
   */
  screenToDocAffine(): [number, number, number, number, number, number] {
    const [e, f] = this.screenToDoc(0, 0);
    const [x1, y1] = this.screenToDoc(1, 0);
    const [x2, y2] = this.screenToDoc(0, 1);
    if (this.rotation === 0) return [1 / this.zoom, 0, 0, 1 / this.zoom, e, f];
    return [x1 - e, y1 - f, x2 - e, y2 - f, e, f];
  }

  /** Zooms by `factor` keeping the document point under (sx, sy) fixed. */
  zoomAt(factor: number, sx: number, sy: number): void {
    const [ux, uy] = this.upright(sx, sy);
    const dx = (ux - this.panX) / this.zoom;
    const dy = (uy - this.panY) / this.zoom;
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    this.panX = ux - dx * this.zoom;
    this.panY = uy - dy * this.zoom;
  }

  setZoomCentered(zoom: number, viewW: number, viewH: number): void {
    this.zoomAt(zoom / this.zoom, viewW / 2, viewH / 2);
  }

  /** Pans by a screen-space drag (the hand tool, the wheel). */
  panBy(dx: number, dy: number): void {
    if (this.rotation !== 0) {
      const c = Math.cos(this.rotation);
      const s = Math.sin(this.rotation);
      [dx, dy] = [c * dx + s * dy, -s * dx + c * dy];
    }
    this.panX += dx;
    this.panY += dy;
  }

  /** Rotate View: turns the view about its centre to `radians` (normalised to (−π, π]). */
  rotateTo(radians: number): void {
    let a = radians % (2 * Math.PI);
    if (a > Math.PI) a -= 2 * Math.PI;
    if (a <= -Math.PI) a += 2 * Math.PI;
    this.rotation = Math.abs(a) < 1e-9 ? 0 : a;
  }

  /** Fits the document (turned, if the view is) inside the view with padding, never enlarging above 100 %. */
  fit(docW: number, docH: number, viewW: number, viewH: number, padding = 24): void {
    const c = Math.abs(Math.cos(this.rotation));
    const s = Math.abs(Math.sin(this.rotation));
    const [w, h] = this.rotation === 0 ? [docW, docH] : [c * docW + s * docH, s * docW + c * docH];
    const scale = Math.min((viewW - padding * 2) / w, (viewH - padding * 2) / h, 1);
    this.zoom = Math.max(MIN_ZOOM, scale);
    // The document's centre at the view's centre, which the rotation turns about.
    this.panX = Math.round((viewW - docW * this.zoom) / 2);
    this.panY = Math.round((viewH - docH * this.zoom) / 2);
  }

  /**
   * Column-major 3×3 matrix mapping document pixels to clip space for a canvas of viewW×viewH CSS pixels
   * (y flipped: screen y grows down, clip y grows up).
   */
  docToClip(viewW: number, viewH: number): Float32Array {
    if (this.rotation === 0) {
      const sx = (2 * this.zoom) / viewW;
      const sy = (-2 * this.zoom) / viewH;
      const tx = (2 * this.panX) / viewW - 1;
      const ty = 1 - (2 * this.panY) / viewH;
      return new Float32Array([sx, 0, 0, 0, sy, 0, tx, ty, 1]);
    }
    // screen = A · doc + b, then to clip.
    const [bx, by] = this.docToScreen(0, 0);
    const [x1, y1] = this.docToScreen(1, 0);
    const [x2, y2] = this.docToScreen(0, 1);
    const kx = 2 / viewW;
    const ky = -2 / viewH;
    return new Float32Array([
      (x1 - bx) * kx,
      (y1 - by) * ky,
      0,
      (x2 - bx) * kx,
      (y2 - by) * ky,
      0,
      bx * kx - 1,
      by * ky + 1,
      1,
    ]);
  }

  /** Document-space rectangle currently visible (for culling tiles): the bounds of the turned view. */
  visibleDocRect(viewW: number, viewH: number): { x0: number; y0: number; x1: number; y1: number } {
    if (this.rotation === 0) {
      const [x0, y0] = this.screenToDoc(0, 0);
      const [x1, y1] = this.screenToDoc(viewW, viewH);
      return { x0, y0, x1, y1 };
    }
    const corners = [
      this.screenToDoc(0, 0),
      this.screenToDoc(viewW, 0),
      this.screenToDoc(0, viewH),
      this.screenToDoc(viewW, viewH),
    ];
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
}

/**
 * The part of the upright frame the turned view shows (CSS px): the view itself without rotation, else its
 * bounding box. Overlays that draw across the whole view (guides, grid lines, the crop shade) span this.
 */
export function uprightBounds(view: { width: number; height: number; rotation: number }): {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
} {
  const { width: w, height: h, rotation } = view;
  if (rotation === 0) return { x0: 0, y0: 0, x1: w, y1: h };
  const c = Math.abs(Math.cos(rotation));
  const s = Math.abs(Math.sin(rotation));
  const bw = c * w + s * h;
  const bh = s * w + c * h;
  return { x0: (w - bw) / 2, y0: (h - bh) / 2, x1: (w + bw) / 2, y1: (h + bh) / 2 };
}

/**
 * Scrollbar geometry for one axis (FR-NAV-02), CSS px: the document (`size` px at the current zoom) can scroll
 * until its edge reaches the middle of the view. `offset` ∈ [0, size]; `thumb` and `start` are fractions of
 * the track.
 */
export function scrollGeometry(size: number, pan: number, viewSize: number) {
  const total = size + viewSize;
  const max = size;
  const offset = Math.min(max, Math.max(0, viewSize / 2 - pan));
  return { total, max, offset, thumb: viewSize / total, start: offset / total };
}
