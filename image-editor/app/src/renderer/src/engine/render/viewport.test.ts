import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, nextZoomStep, scrollGeometry, uprightBounds, Viewport } from './viewport';

describe('Viewport', () => {
  it('round-trips screen and document coordinates', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.05, max: 32, noNaN: true }),
        fc.integer({ min: -5000, max: 5000 }),
        (zoom, pan) => {
          const v = new Viewport();
          v.zoom = zoom;
          v.panX = pan;
          v.panY = -pan;
          const [sx, sy] = v.docToScreen(123.5, 456.25);
          const [x, y] = v.screenToDoc(sx, sy);
          expect(x).toBeCloseTo(123.5, 6);
          expect(y).toBeCloseTo(456.25, 6);
        },
      ),
    );
  });

  it('zooms around the cursor and clamps', () => {
    const v = new Viewport();
    v.panX = 10;
    v.panY = 20;
    const before = v.screenToDoc(300, 200);
    v.zoomAt(2, 300, 200);
    expect(v.screenToDoc(300, 200)[0]).toBeCloseTo(before[0]);
    expect(v.screenToDoc(300, 200)[1]).toBeCloseTo(before[1]);
    v.zoomAt(1e9, 0, 0);
    expect(v.zoom).toBe(MAX_ZOOM);
  });

  it('fits a large document and centres a small one at 100 %', () => {
    const v = new Viewport();
    v.fit(6000, 4000, 1248, 848);
    expect(v.zoom).toBeCloseTo(0.2);
    v.fit(100, 100, 1000, 800);
    expect(v.zoom).toBe(1);
    expect([v.panX, v.panY]).toEqual([450, 350]);
  });

  it('maps the document origin to the top-left corner in clip space', () => {
    const v = new Viewport();
    const m = v.docToClip(800, 600);
    const clip = (x: number, y: number) => [m[0]! * x + m[6]!, m[4]! * y + m[7]!];
    const close = ([x, y]: number[], [ex, ey]: [number, number]) => {
      expect(x).toBeCloseTo(ex, 5);
      expect(y).toBeCloseTo(ey, 5);
    };
    close(clip(0, 0), [-1, 1]);
    close(clip(800, 600), [1, -1]);
  });
});

describe('Rotate View (FR-NAV-03)', () => {
  const close = ([x, y]: readonly number[], [ex, ey]: readonly number[], digits = 6) => {
    expect(x).toBeCloseTo(ex!, digits);
    expect(y).toBeCloseTo(ey!, digits);
  };
  const turned = (deg: number) => {
    const v = new Viewport();
    v.resize(800, 600);
    v.zoom = 2;
    v.panX = 100;
    v.panY = 50;
    v.rotateTo((deg * Math.PI) / 180);
    return v;
  };

  it('turns about the view centre, round-trips, and leaves the upright frame alone', () => {
    fc.assert(
      fc.property(fc.double({ min: -720, max: 720, noNaN: true }), (deg) => {
        const v = turned(deg);
        close(v.screenToDoc(...v.docToScreen(123.5, 456.25)), [123.5, 456.25]);
        // The doc point at the centre stays at the centre whatever the angle.
        close(v.docToScreen(150, 125), [400, 300]);
        expect(v.rotation).toBeGreaterThan(-Math.PI - 1e-9);
        expect(v.rotation).toBeLessThanOrEqual(Math.PI);
      }),
    );
    // A quarter turn clockwise: right of the centre on the document is below it on screen.
    close(turned(90).docToScreen(160, 125), [400, 320]);
  });

  it('zooms at the cursor and pans along the screen when turned', () => {
    const v = turned(30);
    const before = v.screenToDoc(500, 200);
    v.zoomAt(1.7, 500, 200);
    close(v.screenToDoc(500, 200), before);
    const at = v.docToScreen(10, 20);
    v.panBy(15, -8);
    close(v.docToScreen(10, 20), [at[0] + 15, at[1] - 8]);
  });

  it('the screen ↔ document affine and the clip matrix agree with the mapping', () => {
    const v = turned(-50);
    const [a, b, c, d, e, f] = v.screenToDocAffine();
    close([a * 321 + c * 123 + e, b * 321 + d * 123 + f], v.screenToDoc(321, 123));
    const m = v.docToClip(800, 600);
    const [sx, sy] = v.docToScreen(70, 40);
    close(
      [m[0]! * 70 + m[3]! * 40 + m[6]!, m[1]! * 70 + m[4]! * 40 + m[7]!],
      [sx / 400 - 1, 1 - sy / 300],
      5,
    );
  });

  it('the visible rectangle and the upright bounds cover the turned view', () => {
    const v = turned(45);
    const r = v.visibleDocRect(800, 600);
    for (const [x, y] of [
      [0, 0],
      [800, 0],
      [0, 600],
      [800, 600],
    ] as const) {
      const [dx, dy] = v.screenToDoc(x, y);
      expect(dx).toBeGreaterThanOrEqual(r.x0 - 1e-9);
      expect(dx).toBeLessThanOrEqual(r.x1 + 1e-9);
      expect(dy).toBeGreaterThanOrEqual(r.y0 - 1e-9);
      expect(dy).toBeLessThanOrEqual(r.y1 + 1e-9);
    }
    expect(uprightBounds({ width: 800, height: 600, rotation: 0 })).toEqual({
      x0: 0,
      y0: 0,
      x1: 800,
      y1: 600,
    });
    const u = uprightBounds({ width: 800, height: 600, rotation: Math.PI / 2 });
    close([u.x0, u.y0], [100, -100]);
    close([u.x1, u.y1], [700, 700]);
  });

  it('fits the turned document; a full turn is no turn', () => {
    const v = new Viewport();
    v.resize(1248, 848);
    v.rotateTo(Math.PI / 2);
    v.fit(6000, 4000, 1248, 848);
    expect(v.zoom).toBeCloseTo(800 / 6000); // its 6000 px now run up the screen
    v.rotateTo(2 * Math.PI);
    expect(v.rotation).toBe(0);
  });
});

describe('zoom steps (FR-NAV-01)', () => {
  it('steps through the presets and snaps from in-between zooms', () => {
    expect(nextZoomStep(1, 1)).toBe(2);
    expect(nextZoomStep(1, -1)).toBe(0.6667);
    expect(nextZoomStep(0.7, -1)).toBe(0.6667);
    expect(nextZoomStep(0.7, 1)).toBe(1);
    expect(nextZoomStep(64, 1)).toBe(64);
    expect(nextZoomStep(0.01, -1)).toBe(0.01);
  });
});

describe('scrollGeometry (FR-NAV-02)', () => {
  it('maps the view onto the document plus half a view of margin each side', () => {
    // 1000 px document in a 400 px view, document left edge at the view centre: scrolled to the start.
    expect(scrollGeometry(1000, 200, 400)).toMatchObject({
      total: 1400,
      offset: 0,
      start: 0,
      thumb: 400 / 1400,
    });
    // Right edge at the view centre: scrolled to the end.
    const end = scrollGeometry(1000, 200 - 1000, 400);
    expect(end.offset).toBe(1000);
    expect(end.start + end.thumb).toBeCloseTo(1);
    // Panned beyond the range: clamped.
    expect(scrollGeometry(1000, 900, 400).offset).toBe(0);
  });
});
