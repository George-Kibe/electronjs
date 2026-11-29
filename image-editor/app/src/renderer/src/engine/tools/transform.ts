import {
  applyH,
  homographyFromQuads,
  invert,
  invertH,
  multiply,
  toHomography,
  type Affine,
  type Transform2D,
} from '../ops/affine';

/**
 * Free Transform (Ctrl+T, FR-TRF-04): the box around the layers' content, transformed by scale, skew and
 * rotation about its centre, then moved. Pure geometry; the editor tracks the gesture and the options bar
 * edits the same parameters.
 */
export type Box = { x0: number; y0: number; x1: number; y1: number };

export type TransformParams = {
  /** Movement of the box centre, document px. */
  tx: number;
  ty: number;
  /** Scale factors; negative = flipped. */
  sx: number;
  sy: number;
  /** Rotation, radians, clockwise on screen. */
  angle: number;
  /** Horizontal and vertical skew, radians. */
  skewX: number;
  skewY: number;
  /**
   * Distort / Perspective (FR-TRF-05): where the box's corners go (nw, ne, se, sw, document px). When set,
   * the transform is the homography from the box to them, and the other parameters are not used.
   */
  corners?: Quad | null;
};

export type Point = readonly [number, number];
export type Quad = readonly [Point, Point, Point, Point];

export const NO_TRANSFORM: TransformParams = { tx: 0, ty: 0, sx: 1, sy: 1, angle: 0, skewX: 0, skewY: 0 };

export const centre = (b: Box): [number, number] => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

/** The rotation × skew part (no scale, no translation). */
function rotateSkew(p: TransformParams): Affine {
  const cos = Math.cos(p.angle);
  const sin = Math.sin(p.angle);
  const rotate: Affine = [cos, sin, -sin, cos, 0, 0];
  const skew: Affine = [1, Math.tan(p.skewY), Math.tan(p.skewX), 1, 0, 0];
  return multiply(rotate, skew);
}

/** Source document px → destination document px: affine, or a homography once the corners are moved. */
export function transformMatrix(box: Box, p: TransformParams): Transform2D {
  if (p.corners) return homographyFromQuads(boxCorners(box), p.corners);
  return affineMatrix(box, p);
}

const boxCorners = (b: Box): Quad => [
  [b.x0, b.y0],
  [b.x1, b.y0],
  [b.x1, b.y1],
  [b.x0, b.y1],
];

/** Where the box's corners are now (nw, ne, se, sw). */
export function cornersOf(box: Box, p: TransformParams): Quad {
  if (p.corners) return p.corners;
  const m = affineMatrix(box, p);
  return boxCorners(box).map((c) => map(m, c)) as unknown as Quad;
}

/** A quad the corners may form: convex, turning one way, not too small (no folds, no flat shapes). */
export function validQuad(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i]!;
    const [bx, by] = q[(i + 1) % 4]!;
    const [cx, cy] = q[(i + 2) % 4]!;
    const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(cross) < 1e-6) return false;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

function affineMatrix(box: Box, p: TransformParams): Affine {
  const [cx, cy] = centre(box);
  const toOrigin: Affine = [1, 0, 0, 1, -cx, -cy];
  const scale: Affine = [p.sx, 0, 0, p.sy, 0, 0];
  const back: Affine = [1, 0, 0, 1, cx + p.tx, cy + p.ty];
  return multiply(back, multiply(rotateSkew(p), multiply(scale, toOrigin)));
}

export type TransformHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

/** Box-relative position (0..1) of each handle. */
export const HANDLE_AT: Record<TransformHandle, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};

const at = (box: Box, u: number, v: number): [number, number] => [
  box.x0 + (box.x1 - box.x0) * u,
  box.y0 + (box.y1 - box.y0) * v,
];

const map = (m: Transform2D, [x, y]: Point): [number, number] =>
  m.length === 6
    ? [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
    : applyH(m as ReturnType<typeof toHomography>, x, y);

const inverse = (m: Transform2D): Transform2D =>
  m.length === 6 ? invert(m as Affine) : invertH(toHomography(m));

/** Where the transformed box's corners and handles are, in document px. */
export function transformedHandles(box: Box, p: TransformParams): Record<TransformHandle, [number, number]> {
  const m = transformMatrix(box, p);
  return Object.fromEntries(
    (Object.keys(HANDLE_AT) as TransformHandle[]).map((h) => [h, map(m, at(box, ...HANDLE_AT[h]))]),
  ) as Record<TransformHandle, [number, number]>;
}

export type TransformHit = TransformHandle | 'move' | 'rotate';

/**
 * What a press at document point `pt` grabs: a handle within `slop` document px, inside the box (move), or
 * outside it (rotate).
 */
export function hitTransform(box: Box, p: TransformParams, pt: [number, number], slop: number): TransformHit {
  const handles = transformedHandles(box, p);
  for (const h of Object.keys(handles) as TransformHandle[]) {
    const [x, y] = handles[h];
    if (Math.hypot(pt[0] - x, pt[1] - y) <= slop) return h;
  }
  try {
    const [lx, ly] = map(inverse(transformMatrix(box, p)), pt);
    if (lx >= box.x0 && lx <= box.x1 && ly >= box.y0 && ly <= box.y1) return 'move';
  } catch {
    // a flat box: nothing is inside
  }
  return 'rotate';
}

/**
 * The parameters after dragging `hit` from `from` to `to` (document px), starting at `start` (docs/03 §5.4).
 * Corners scale proportionally unless `shift` is held (as in current Photoshop); edges scale one axis. `alt`
 * scales about the centre instead of the opposite handle. `shift` also gives 15° rotation steps and
 * horizontal/vertical moves; `ctrl` on an edge skews.
 */
export function dragTransform(
  box: Box,
  start: TransformParams,
  hit: TransformHit,
  from: [number, number],
  to: [number, number],
  mods: { shift: boolean; ctrl: boolean; alt?: boolean; mode?: 'distort' | 'perspective' },
): TransformParams {
  const corner = hit === 'nw' || hit === 'ne' || hit === 'se' || hit === 'sw';
  // The usual keys: Ctrl on a corner distorts, Ctrl+Alt+Shift drags it into perspective.
  const mode =
    mods.mode ?? (corner && mods.ctrl ? (mods.alt && mods.shift ? 'perspective' : 'distort') : undefined);
  if (start.corners || (mode && hit !== 'rotate')) return dragCorners(box, start, hit, from, to, mods, mode);
  const [cx, cy] = centre(box);
  if (hit === 'move') {
    let dx = to[0] - from[0];
    let dy = to[1] - from[1];
    if (mods.shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    return { ...start, tx: start.tx + Math.round(dx), ty: start.ty + Math.round(dy) };
  }
  const c: [number, number] = [cx + start.tx, cy + start.ty];
  if (hit === 'rotate') {
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
    const a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
    let angle = start.angle + (a1 - a0);
    if (mods.shift) angle = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12);
    return { ...start, angle };
  }
  const [hu, hv] = HANDLE_AT[hit];
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  // The pointer in the box's own frame (rotation and skew undone), relative to its centre.
  const rs = invert(rotateSkew(start));
  const [lx, ly] = map(rs, [to[0] - c[0], to[1] - c[1]]);
  if (mods.ctrl && (hit === 'n' || hit === 's' || hit === 'e' || hit === 'w')) {
    // Skew: an edge slides along itself.
    const [fx, fy] = map(rs, [from[0] - c[0], from[1] - c[1]]);
    if (hit === 'n' || hit === 's') {
      const lever = (hv - 0.5) * h * start.sy || 1;
      return { ...start, skewX: start.skewX + Math.atan2(lx - fx, lever) * Math.sign(lever) };
    }
    const lever = (hu - 0.5) * w * start.sx || 1;
    return { ...start, skewY: start.skewY + Math.atan2(ly - fy, lever) * Math.sign(lever) };
  }
  // Scale: the opposite handle (or with Alt the centre) stays where it is.
  const ou = mods.alt ? 0.5 : 1 - hu;
  const ov = mods.alt ? 0.5 : 1 - hv;
  const anchor = map(transformMatrix(box, start), at(box, ou, ov));
  const [ax, ay] = map(rs, [anchor[0] - c[0], anchor[1] - c[1]]);
  let sx = hu === 0.5 ? start.sx : (lx - ax) / ((hu - ou) * w || 1);
  let sy = hv === 0.5 ? start.sy : (ly - ay) / ((hv - ov) * h || 1);
  if (!mods.shift && hu !== 0.5 && hv !== 0.5) {
    const k = Math.max(Math.abs(sx / start.sx), Math.abs(sy / start.sy));
    sx = Math.sign(sx || 1) * Math.abs(start.sx) * k;
    sy = Math.sign(sy || 1) * Math.abs(start.sy) * k;
  }
  const next = { ...start, sx, sy };
  // Re-centre so the anchor stays fixed.
  const moved = map(transformMatrix(box, next), at(box, ou, ov));
  return { ...next, tx: next.tx + anchor[0] - moved[0], ty: next.ty + anchor[1] - moved[1] };
}

/** The corners' order (nw, ne, se, sw), and which corners each edge handle moves. */
const CORNER: Partial<Record<TransformHit, number>> = { nw: 0, ne: 1, se: 2, sw: 3 };
const EDGE: Partial<Record<TransformHit, [number, number]>> = { n: [0, 1], e: [1, 2], s: [2, 3], w: [3, 0] };

/**
 * Dragging once the corners are free (Distort, Perspective; FR-TRF-05): a corner moves alone (distort) or
 * with its neighbour on the same edge mirrored (perspective, along the drag's main axis); an edge moves its
 * two corners; the inside moves them all; outside rotates them about their middle. A drag that would fold
 * the shape or make it concave is not taken.
 */
function dragCorners(
  box: Box,
  start: TransformParams,
  hit: TransformHit,
  from: Point,
  to: Point,
  mods: { shift: boolean },
  mode: 'distort' | 'perspective' | undefined,
): TransformParams {
  const q = cornersOf(box, start).map((c) => [c[0], c[1]] as [number, number]);
  let dx = to[0] - from[0];
  let dy = to[1] - from[1];
  if (hit === 'move') {
    if (mods.shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    for (const c of q) {
      c[0] += dx;
      c[1] += dy;
    }
  } else if (hit === 'rotate') {
    const mx = q.reduce((n, c) => n + c[0], 0) / 4;
    const my = q.reduce((n, c) => n + c[1], 0) / 4;
    let a = Math.atan2(to[1] - my, to[0] - mx) - Math.atan2(from[1] - my, from[0] - mx);
    if (mods.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    for (const c of q) {
      const [x, y] = [c[0] - mx, c[1] - my];
      c[0] = mx + x * cos - y * sin;
      c[1] = my + x * sin + y * cos;
    }
  } else if (CORNER[hit] !== undefined) {
    const i = CORNER[hit]!;
    if (mode === 'perspective') {
      // The neighbour on the same horizontal edge (nw↔ne, sw↔se) or vertical edge (nw↔sw, ne↔se).
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      const j = horizontal ? [1, 0, 3, 2][i]! : [3, 2, 1, 0][i]!;
      if (horizontal) {
        q[i]![0] += dx;
        q[j]![0] -= dx;
      } else {
        q[i]![1] += dy;
        q[j]![1] -= dy;
      }
    } else {
      q[i]![0] += dx;
      q[i]![1] += dy;
    }
  } else {
    const [a, b] = EDGE[hit]!;
    for (const c of [q[a]!, q[b]!]) {
      c[0] += dx;
      c[1] += dy;
    }
  }
  const corners = q as unknown as Quad;
  if (!validQuad(corners)) return start;
  // The position fields show the corners' middle: keep tx, ty in step with it.
  const [cx, cy] = centre(box);
  const tx = q.reduce((n, c) => n + c[0], 0) / 4 - cx;
  const ty = q.reduce((n, c) => n + c[1], 0) / 4 - cy;
  return { ...start, corners, tx, ty };
}

const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const;

/** A curved double arrow (CSS has no rotate cursor). */
const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'>" +
    "<g fill='none' stroke-linecap='round'><path d='M6 17A8 8 0 0 1 17 6' stroke='white' stroke-width='4'/>" +
    "<path d='M6 17A8 8 0 0 1 17 6' stroke='black' stroke-width='1.5'/></g>" +
    "<path d='M14 2l6 4-6 4z M2 14l4 6 4-6z' fill='black' stroke='white' stroke-width='1'/></svg>",
)}") 12 12, crosshair`;

/** The CSS cursor for what a press would grab: resize arrows follow the box's rotation. */
export function transformCursor(box: Box, p: TransformParams, hit: TransformHit, viewRotation = 0): string {
  if (hit === 'move') return 'move';
  if (hit === 'rotate') return ROTATE_CURSOR;
  const [hx, hy] = transformedHandles(box, p)[hit];
  const [cx, cy] = centre(box);
  const octant = Math.round((Math.atan2(hy - cy - p.ty, hx - cx - p.tx) + viewRotation) / (Math.PI / 4));
  return RESIZE_CURSORS[((octant % 4) + 4) % 4]!;
}

/** A resize cursor as it points once the view is turned by `radians` (Rotate View, FR-NAV-03). */
export function turnResizeCursor(cursor: string, radians: number): string {
  const i = (RESIZE_CURSORS as readonly string[]).indexOf(cursor);
  if (i < 0 || radians === 0) return cursor;
  const steps = Math.round(radians / (Math.PI / 4));
  return RESIZE_CURSORS[(((i + steps) % 4) + 4) % 4]!;
}
