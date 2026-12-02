import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeSubpaths, shapeProblem, normalizeShape, transformShape, SHAPE_KINDS, SHAPE_FIELDS, KAPPA } from '../src/core/doc/shapes.js';
import { makeShapePath, createDoc, validateDoc } from '../src/core/doc/model.js';
import * as P from '../src/core/geom/path.js';
import * as S from '../src/core/geom/seg.js';
import * as M from '../src/core/geom/mat.js';
import * as A from '../src/core/geom/arc.js';
import { prng, rangeOf, near, nearPt, shoelace, deepFreeze, clone } from './helpers.mjs';

const TAN8 = Math.tan(Math.PI / 8);

/** Rotation about a centre, written out (independent of the code under test). */
const rotPt = (c, rot, x, y) => [c[0] + x * Math.cos(rot) - y * Math.sin(rot), c[1] + x * Math.sin(rot) + y * Math.cos(rot)];

/** Dense polyline of every subpath of a list (used to compare outlines as point sets). */
function outlinePoints(subpaths, per = 60) {
  const pts = [];
  for (const sp of subpaths) {
    let p0 = sp.start;
    for (const s of sp.segs) {
      for (let j = 0; j < per; j++) pts.push(S.segPoint(p0, s, j / per));
      p0 = s.p;
    }
  }
  return pts;
}

/** Largest distance from the points of A to the outline B, and back. */
function hausdorff(subA, subB) {
  const one = (from, to) => {
    const pts = outlinePoints(from);
    let worst = 0;
    for (const q of pts) {
      let best = Infinity;
      for (const sp of to) {
        const r = P.subpathNearest(sp, q);
        if (r) best = Math.min(best, r.d);
      }
      worst = Math.max(worst, best);
    }
    return worst;
  };
  return Math.max(one(subA, subB), one(subB, subA));
}

const verts = (sp) => [sp.start, ...sp.segs.map((s) => s.p)];

test('shapes: kinds, fields and shapeProblem', () => {
  assert.deepEqual([...SHAPE_KINDS], ['rect', 'ellipse', 'polygon', 'star', 'line']);
  assert.deepEqual([...SHAPE_FIELDS.rect], ['cx', 'cy', 'w', 'h', 'r', 'rot']);
  near(KAPPA, (4 / 3) * (Math.SQRT2 - 1), 1e-15);
  const ok = [
    { kind: 'rect', cx: 0, cy: 0, w: 2, h: 1, r: 0, rot: 0 },
    { kind: 'rect', cx: 0, cy: 0, w: 2, h: 1 },
    { kind: 'ellipse', cx: 1, cy: 1, rx: 2, ry: 1, rot: 0.3 },
    { kind: 'ellipse', cx: 1, cy: 1, rx: 2, ry: 1 },
    { kind: 'polygon', cx: 0, cy: 0, r: 3, n: 5, rot: 0 },
    { kind: 'star', cx: 0, cy: 0, r1: 3, r2: 1, n: 5, rot: 0 },
    { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 },
    { kind: 'line', x1: 1, y1: 1, x2: 1, y2: 1 },
  ];
  for (const s of ok) assert.equal(shapeProblem(s), null, JSON.stringify(s));
  const bad = [
    null,
    undefined,
    'rect',
    {},
    { kind: 'blob' },
    { kind: 'rect', cx: 0, cy: 0, w: 0, h: 1, r: 0, rot: 0 },
    { kind: 'rect', cx: 0, cy: 0, w: 1, h: -1, r: 0, rot: 0 },
    { kind: 'rect', cx: 0, cy: 0, w: 1, h: 1, r: -1, rot: 0 },
    { kind: 'rect', cx: NaN, cy: 0, w: 1, h: 1, r: 0, rot: 0 },
    { kind: 'rect', cx: 0, cy: 0, w: 1, h: 1, r: 'x' },
    { kind: 'rect', cx: 0, cy: 0, w: 1 },
    { kind: 'ellipse', cx: 0, cy: 0, rx: 0, ry: 1 },
    { kind: 'ellipse', cx: 0, cy: 0, rx: 1 },
    { kind: 'polygon', cx: 0, cy: 0, r: 1, n: 2, rot: 0 },
    { kind: 'polygon', cx: 0, cy: 0, r: 1, n: 3.5, rot: 0 },
    { kind: 'polygon', cx: 0, cy: 0, r: 0, n: 5, rot: 0 },
    { kind: 'star', cx: 0, cy: 0, r1: 3, r2: 0, n: 5, rot: 0 },
    { kind: 'star', cx: 0, cy: 0, r1: 3, r2: 1, n: 2, rot: 0 },
    { kind: 'line', x1: 0, y1: 0, x2: 1 },
    { kind: 'line', x1: 0, y1: 0, x2: 1, y2: Infinity },
  ];
  for (const s of bad) {
    assert.equal(typeof shapeProblem(s), 'string', JSON.stringify(s));
    assert.deepEqual(shapeSubpaths(s), [], 'an invalid shape generates nothing');
    assert.equal(normalizeShape(s), null);
  }
});

test('shapes: normalizeShape keeps only the shape fields and defaults r / rot to 0', () => {
  assert.deepEqual(normalizeShape({ kind: 'rect', cx: 1, cy: 2, w: 3, h: 4, extra: 9 }), { kind: 'rect', cx: 1, cy: 2, w: 3, h: 4, r: 0, rot: 0 });
  assert.deepEqual(normalizeShape({ kind: 'ellipse', cx: 1, cy: 2, rx: 3, ry: 4 }), { kind: 'ellipse', cx: 1, cy: 2, rx: 3, ry: 4, rot: 0 });
  assert.deepEqual(normalizeShape({ kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4, rot: 5 }), { kind: 'line', x1: 1, y1: 2, x2: 3, y2: 4 });
  const s = { kind: 'star', cx: 0, cy: 0, r1: 3, r2: 1, n: 5, rot: 0.5 };
  assert.deepEqual(normalizeShape(s), s);
  assert.notEqual(normalizeShape(s), s);
});

test('shapes: a plain rectangle - corners top-left first, clockwise on screen, exact area', () => {
  const sh = { kind: 'rect', cx: 10, cy: 5, w: 6, h: 4, r: 0, rot: 0 };
  const [sp] = shapeSubpaths(sh);
  assert.equal(shapeSubpaths(sh).length, 1);
  assert.equal(sp.closed, true);
  assert.deepEqual(sp.start, [7, 7], 'top-left');
  assert.deepEqual(
    sp.segs.map((s) => [s.k, ...s.p]),
    [['L', 13, 7], ['L', 13, 3], ['L', 7, 3], ['L', 7, 7]],
  );
  near(P.subpathArea(sp), -24, 1e-12);
  assert.deepEqual(sp.segs[3].p, sp.start, 'closed exactly');
  assert.deepEqual(P.subpathBounds(sp), [7, 3, 13, 7]);
  // anchors: 4, top-left first
  assert.equal(P.anchorCount(sp), 4);
  // missing r and rot are fine
  assert.deepEqual(shapeSubpaths({ kind: 'rect', cx: 10, cy: 5, w: 6, h: 4 }), [sp]);
});

test('shapes: a rotated rectangle is the plain one turned about its centre', () => {
  const rng = prng(3);
  const rr = rangeOf(rng);
  for (let n = 0; n < 50; n++) {
    const c = [rr(-5, 5), rr(-5, 5)];
    const w = rr(0.5, 9);
    const h = rr(0.5, 9);
    const rot = rr(-6, 6);
    const [sp] = shapeSubpaths({ kind: 'rect', cx: c[0], cy: c[1], w, h, r: 0, rot });
    const want = [rotPt(c, rot, -w / 2, h / 2), rotPt(c, rot, w / 2, h / 2), rotPt(c, rot, w / 2, -h / 2), rotPt(c, rot, -w / 2, -h / 2)];
    verts(sp).slice(0, 4).forEach((p, i) => nearPt(p, want[i], 1e-12));
    near(P.subpathArea(sp), -w * h, 1e-9);
  }
});

test('shapes: rounded rectangle - true quarter arcs, exact area and perimeter, radius clamped', () => {
  const rng = prng(8);
  const rr = rangeOf(rng);
  for (let n = 0; n < 60; n++) {
    const w = rr(1, 12);
    const h = rr(1, 12);
    const r = rr(0.01, Math.min(w, h) / 2 - 0.001);
    const c = [rr(-5, 5), rr(-5, 5)];
    const [sp] = shapeSubpaths({ kind: 'rect', cx: c[0], cy: c[1], w, h, r, rot: 0 });
    assert.deepEqual(sp.segs.map((s) => s.k), ['L', 'A', 'L', 'A', 'L', 'A', 'L', 'A']);
    near(P.subpathArea(sp), -(w * h - (4 - Math.PI) * r * r), 1e-9);
    near(P.subpathLength(sp), 2 * (w + h - 4 * r) + 2 * Math.PI * r, 1e-9);
    nearPt(sp.start, [c[0] - w / 2 + r, c[1] + h / 2], 1e-12, 'starts where the top edge starts');
    assert.deepEqual(sp.segs[7].p, sp.start);
    // each corner is a clockwise quarter circle of radius r about the corner's inner point
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
    sp.segs.filter((s) => s.k === 'A').forEach((s, i) => {
      assert.equal(s.b, -TAN8, 'clockwise quarter');
      const prev = sp.segs[sp.segs.indexOf(s) - 1];
      const info = A.arcInfo(prev.p, s.p, s.b);
      near(info.r, r, 1e-12);
      nearPt(info.c, [c[0] + corners[i][0] * (w / 2 - r), c[1] + corners[i][1] * (h / 2 - r)], 1e-12);
      near(info.sweep, -Math.PI / 2, 1e-12);
    });
  }
  // r larger than half the short side is clamped to it
  const [a] = shapeSubpaths({ kind: 'rect', cx: 0, cy: 0, w: 10, h: 4, r: 50, rot: 0 });
  const [b] = shapeSubpaths({ kind: 'rect', cx: 0, cy: 0, w: 10, h: 4, r: 2, rot: 0 });
  assert.deepEqual(a, b);
  assert.deepEqual(a.segs.map((s) => s.k), ['L', 'A', 'A', 'L', 'A', 'A'], 'a pill: the zero-length sides are left out');
  near(P.subpathArea(a), -(40 - (4 - Math.PI) * 4), 1e-12);
  // a square with r = half the side is a circle of four quarter arcs
  const [sq] = shapeSubpaths({ kind: 'rect', cx: 3, cy: 4, w: 6, h: 6, r: 3, rot: 0 });
  assert.deepEqual(sq.segs.map((s) => s.k), ['A', 'A', 'A', 'A']);
  const circ = P.circleOf(sq);
  assert.ok(circ);
  nearPt(circ.c, [3, 4], 1e-12);
  near(circ.r, 3, 1e-12);
});

test('shapes: the stored rectangle radius is the drawn one - no larger than half the shorter side (so the Corner radius field never lies)', () => {
  // 2 x 1 asked for r 5: stored 1/2, the radius of the corners on the screen
  assert.equal(normalizeShape({ kind: 'rect', cx: 0, cy: 0, w: 2, h: 1, r: 5, rot: 0 }).r, 0.5);
  assert.equal(normalizeShape({ kind: 'rect', cx: 0, cy: 0, w: 1, h: 2, r: 5 }).r, 0.5, 'whichever side is shorter');
  assert.equal(normalizeShape({ kind: 'rect', cx: 0, cy: 0, w: 2, h: 2, r: 1 }).r, 1, 'exactly half is kept');
  assert.equal(normalizeShape({ kind: 'rect', cx: 0, cy: 0, w: 2, h: 2, r: 0.25 }).r, 0.25, 'a smaller radius is left alone');
  assert.equal(normalizeShape({ kind: 'rect', cx: 0, cy: 0, w: 2, h: 2 }).r, 0);
  // the outline is the same as before: clamping changes the number, not the drawing
  const big = { kind: 'rect', cx: 1, cy: 2, w: 2, h: 1, r: 5, rot: 0.3 };
  assert.deepEqual(shapeSubpaths(big), shapeSubpaths(normalizeShape(big)));
  // makeShapePath stores it too
  const item = makeShapePath(big, { fill: null, stroke: { color: '#000000', width: 0.1 } });
  assert.equal(item.shape.r, 0.5);
  assert.deepEqual(validateDoc(createDoc()), []);
  // a rectangle that follows a uniform scale keeps its radius (LS7 / AT-58: Scale corners is off); with Scale corners the radius scales in step
  const scaled = transformShape(normalizeShape(big), M.scale(3, 3));
  near(scaled.r, 0.5, 1e-12);
  near(scaled.h, 3, 1e-12);
  near(transformShape(normalizeShape(big), M.scale(3, 3), { scaleCorners: true }).r, 1.5, 1e-12);
});

test('shapes: a rotated rounded rectangle keeps its arcs (turned, not converted)', () => {
  const sh = { kind: 'rect', cx: 2, cy: 3, w: 8, h: 4, r: 1, rot: 0.7 };
  const [sp] = shapeSubpaths(sh);
  assert.equal(sp.segs.filter((s) => s.k === 'A').length, 4);
  near(P.subpathArea(sp), -(32 - (4 - Math.PI)), 1e-9);
  const [flat] = shapeSubpaths({ ...sh, rot: 0 });
  // same shape: the turned copy of the flat one
  const turned = P.transformSubpath(flat, M.rotate(0.7, [2, 3]));
  assert.ok(hausdorff([sp], [turned]) < 1e-12);
  assert.deepEqual(turned.segs.map((s) => s.k), sp.segs.map((s) => s.k));
});

test('shapes: ellipse - a circle is two true half arcs; any other ellipse is four cubics close to the real ellipse', () => {
  const [c] = shapeSubpaths({ kind: 'ellipse', cx: 5, cy: -2, rx: 3, ry: 3, rot: 0 });
  assert.deepEqual(c.start, [8, -2]);
  assert.deepEqual(c.segs, [{ k: 'A', p: [2, -2], b: 1 }, { k: 'A', p: [8, -2], b: 1 }]);
  const circ = P.circleOf(c);
  nearPt(circ.c, [5, -2], 1e-12);
  near(circ.r, 3, 1e-12);
  near(P.subpathArea(c), Math.PI * 9, 1e-12);
  // the circle's start follows rot
  const [c2] = shapeSubpaths({ kind: 'ellipse', cx: 0, cy: 0, rx: 2, ry: 2, rot: Math.PI / 2 });
  nearPt(c2.start, [0, 2], 1e-12);
  const rng = prng(4);
  const rr = rangeOf(rng);
  for (let n = 0; n < 40; n++) {
    const rx = rr(0.5, 9);
    const ry = rx * rr(0.2, 0.95);
    const rot = rr(-3, 3);
    const ctr = [rr(-4, 4), rr(-4, 4)];
    const [sp] = shapeSubpaths({ kind: 'ellipse', cx: ctr[0], cy: ctr[1], rx, ry, rot });
    assert.equal(sp.segs.length, 4);
    assert.ok(sp.segs.every((s) => s.k === 'C'));
    nearPt(sp.start, rotPt(ctr, rot, rx, 0), 1e-12);
    assert.deepEqual(sp.segs[3].p, sp.start);
    // every point is on the ellipse (x/rx)^2 + (y/ry)^2 = 1 to the 2.8e-4 of the classic four-cubic approximation
    for (const q of outlinePoints([sp], 40)) {
      const dx = q[0] - ctr[0];
      const dy = q[1] - ctr[1];
      const x = dx * Math.cos(rot) + dy * Math.sin(rot);
      const y = -dx * Math.sin(rot) + dy * Math.cos(rot);
      const f = Math.sqrt((x / rx) ** 2 + (y / ry) ** 2);
      assert.ok(Math.abs(f - 1) < 2.9e-4, `radial error ${f - 1}`);
    }
    near(P.subpathArea(sp) / (Math.PI * rx * ry), 1, 6e-4);
    assert.ok(P.subpathArea(sp) > 0, 'counter-clockwise');
  }
});

test('shapes: regular polygon - first corner straight up, clockwise, equal sides, exact area', () => {
  for (const n of [3, 4, 5, 6, 8, 12, 50]) {
    const r = 3.5;
    const [sp] = shapeSubpaths({ kind: 'polygon', cx: 2, cy: -1, r, n, rot: 0 });
    assert.equal(sp.segs.length, n);
    assert.equal(sp.closed, true);
    nearPt(sp.start, [2, -1 + r], 1e-12);
    const v = verts(sp).slice(0, n);
    v.forEach((p, k) => {
      near(Math.hypot(p[0] - 2, p[1] + 1), r, 1e-12);
      const ang = Math.PI / 2 - (2 * Math.PI * k) / n; // clockwise from straight up
      nearPt(p, [2 + r * Math.cos(ang), -1 + r * Math.sin(ang)], 1e-12);
    });
    const side = 2 * r * Math.sin(Math.PI / n);
    sp.segs.forEach((s, i) => near(Math.hypot(s.p[0] - verts(sp)[i][0], s.p[1] - verts(sp)[i][1]), side, 1e-12));
    near(P.subpathArea(sp), -(n * r * r * Math.sin((2 * Math.PI) / n)) / 2, 1e-9);
    assert.deepEqual(sp.segs[n - 1].p, sp.start);
  }
  // rot turns it counter-clockwise about the centre
  const [a] = shapeSubpaths({ kind: 'polygon', cx: 0, cy: 0, r: 2, n: 4, rot: 0 });
  const [b] = shapeSubpaths({ kind: 'polygon', cx: 0, cy: 0, r: 2, n: 4, rot: Math.PI / 4 });
  nearPt(a.start, [0, 2], 1e-12);
  nearPt(b.start, [-Math.SQRT2, Math.SQRT2], 1e-12);
});

test('shapes: star - 2n corners alternating outer and inner, first point up, clockwise', () => {
  for (const n of [3, 5, 7, 12]) {
    const r1 = 4;
    const r2 = 1.5;
    const [sp] = shapeSubpaths({ kind: 'star', cx: -3, cy: 2, r1, r2, n, rot: 0.3 });
    assert.equal(sp.segs.length, 2 * n);
    const v = verts(sp).slice(0, 2 * n);
    v.forEach((p, k) => {
      const ang = 0.3 + Math.PI / 2 - (k * Math.PI) / n;
      const r = k % 2 === 0 ? r1 : r2;
      nearPt(p, [-3 + r * Math.cos(ang), 2 + r * Math.sin(ang)], 1e-12);
    });
    assert.ok(P.subpathArea(sp) < 0);
    // area of a star = sum of the 2n triangles centre / corner / next corner
    near(P.subpathArea(sp), shoelace(v), 1e-9);
    assert.deepEqual(sp.segs[2 * n - 1].p, sp.start);
  }
});

test('shapes: a line is one open subpath of two anchors', () => {
  const [sp] = shapeSubpaths({ kind: 'line', x1: 1, y1: 2, x2: 5, y2: -3 });
  assert.deepEqual(sp, { closed: false, start: [1, 2], segs: [{ k: 'L', p: [5, -3] }] });
  assert.equal(P.anchorCount(sp), 2);
});

test('shapes: shapeSubpaths returns fresh data (mutating it never touches the shape) and accepts frozen shapes', () => {
  const sh = deepFreeze({ kind: 'rect', cx: 0, cy: 0, w: 2, h: 2, r: 0.5, rot: 0.1 });
  const a = shapeSubpaths(sh);
  const b = shapeSubpaths(sh);
  assert.deepEqual(a, b);
  assert.notEqual(a[0], b[0]);
  assert.notEqual(a[0].start, b[0].start);
  a[0].start[0] = 99;
  assert.notEqual(shapeSubpaths(sh)[0].start[0], 99);
});

// ---------------------------------------------------------------------------------------------------------------
// transformShape

const ALL = [
  { kind: 'rect', cx: 2, cy: 3, w: 6, h: 4, r: 0, rot: 0 },
  { kind: 'rect', cx: 2, cy: 3, w: 6, h: 4, r: 1, rot: 0.4 },
  { kind: 'rect', cx: -1, cy: 0, w: 3, h: 7, r: 0, rot: -1.1 },
  { kind: 'ellipse', cx: 1, cy: -2, rx: 3, ry: 3, rot: 0 },
  { kind: 'ellipse', cx: 1, cy: -2, rx: 3, ry: 1.5, rot: 0.8 },
  { kind: 'polygon', cx: 0, cy: 1, r: 2.5, n: 5, rot: 0.2 },
  { kind: 'polygon', cx: 0, cy: 1, r: 2.5, n: 6, rot: 0 },
  { kind: 'star', cx: 4, cy: 4, r1: 3, r2: 1.2, n: 5, rot: 0 },
  { kind: 'star', cx: 4, cy: 4, r1: 3, r2: 1.2, n: 7, rot: -0.7 },
  { kind: 'line', x1: 0, y1: 0, x2: 4, y2: 3 },
];

test('transformShape: a pure move changes only the position and keeps every other number exactly', () => {
  for (const sh of ALL) {
    const moved = transformShape(sh, M.translate(2.5, -1.25));
    assert.ok(moved);
    const want = { ...sh };
    if (sh.kind === 'line') {
      want.x1 += 2.5;
      want.x2 += 2.5;
      want.y1 -= 1.25;
      want.y2 -= 1.25;
    } else {
      want.cx += 2.5;
      want.cy -= 1.25;
    }
    assert.deepEqual(moved, normalizeShape(want), sh.kind);
  }
  // identity and a repeated move never drift
  let s = ALL[1];
  for (let i = 0; i < 100; i++) s = transformShape(s, M.translate(0.1, 0.1));
  assert.equal(s.w, 6);
  assert.equal(s.rot, 0.4);
  assert.equal(s.r, 1);
});

test('transformShape: similarities (move, turn, scale, flip) - every shape follows and its outline is the transformed outline (property test)', () => {
  const rng = prng(13);
  const rr = rangeOf(rng);
  for (let n = 0; n < 120; n++) {
    const sh = ALL[n % ALL.length];
    const refl = rng() < 0.4;
    const k = rr(0.3, 3);
    const m = M.compose(M.translate(rr(-5, 5), rr(-5, 5)), M.rotate(rr(-3.1, 3.1)), M.scale(k, refl ? -k : k));
    const out = transformShape(sh, m, { scaleCorners: true }); // the outline is the transformed outline only when the corners scale too (LS7 / AT-58: off keeps the radius)
    assert.ok(out, `${sh.kind} follows a similarity`);
    assert.equal(out.kind, sh.kind);
    const was = shapeSubpaths(sh);
    const want = was.map((sp) => P.transformSubpath(sp, m));
    const got = shapeSubpaths(out);
    // the classic ellipse approximation is the same under a similarity, so the outlines agree to rounding
    const h = hausdorff(got, want);
    assert.ok(h < 1e-9 * Math.max(1, k * 10), `${sh.kind} outline off by ${h}`);
    if (sh.kind === 'rect') near(out.r, sh.r * k, 1e-9);
    // a similarity also keeps arcs as arcs
    assert.equal(got[0].segs.filter((s) => s.k === 'A').length, was[0].segs.filter((s) => s.k === 'A').length);
  }
});

test('transformShape: rectangles follow moves along their sides but not skews or uneven scaling of rounded or turned ones', () => {
  const r0 = { kind: 'rect', cx: 0, cy: 0, w: 4, h: 2, r: 0, rot: 0 };
  assert.deepEqual(transformShape(r0, M.scale(3, 0.5)), { kind: 'rect', cx: 0, cy: 0, w: 12, h: 1, r: 0, rot: 0 });
  const rounded = { ...r0, r: 0.5 };
  // pass 1 (LS7): an uneven scale keeps the corner radius (held to half the new shorter side) and the shape live; it used to give null
  assert.deepEqual(transformShape(rounded, M.scale(3, 0.5)), { kind: 'rect', cx: 0, cy: 0, w: 12, h: 1, r: 0.5, rot: 0 });
  assert.ok(transformShape(rounded, M.scale(2, 2)));
  const turned = { ...r0, rot: 0.5 };
  assert.equal(transformShape(turned, M.scale(3, 0.5)), null, 'uneven scale of a turned rectangle');
  assert.equal(transformShape(r0, M.skew(0.4, 0)), null);
  assert.equal(transformShape(r0, M.scale(0, 1)), null, 'flattened');
  // turning a rectangle 90 degrees and scaling along the new axes follows
  const m = M.compose(M.scale(2, 1), M.rotate(Math.PI / 2));
  const out = transformShape(r0, m);
  assert.ok(out);
  const want = [P.transformSubpath(shapeSubpaths(r0)[0], m)];
  assert.ok(hausdorff(shapeSubpaths(out), want) < 1e-12);
});

test('transformShape: an ellipse follows any affine transform (a circle scaled unevenly becomes an ellipse, a skew gives the principal axes)', () => {
  const circle = { kind: 'ellipse', cx: 1, cy: 1, rx: 2, ry: 2, rot: 0 };
  const out = transformShape(circle, M.scale(3, 1));
  assert.deepEqual(out, { kind: 'ellipse', cx: 3, cy: 1, rx: 6, ry: 2, rot: 0 });
  const [sp] = shapeSubpaths(out);
  assert.equal(sp.segs[0].k, 'C', 'now an ellipse');
  // skewed turned ellipse: the regenerated outline matches the exact image of the true ellipse
  const el = { kind: 'ellipse', cx: 0, cy: 0, rx: 4, ry: 2, rot: 0.6 };
  const m = M.compose(M.translate(1, 2), M.skew(0.5, 0.1), M.rotate(0.2));
  const sk = transformShape(el, m);
  assert.ok(sk);
  // sample the true image: M applied to the exact ellipse points
  for (let j = 0; j < 400; j++) {
    const t = (j / 400) * 2 * Math.PI;
    const x = 4 * Math.cos(t);
    const y = 2 * Math.sin(t);
    const q = M.apply(m, rotPt([0, 0], 0.6, x, y));
    // the true image point must lie on the transformed shape's ellipse: invert into its frame
    const dx = q[0] - sk.cx;
    const dy = q[1] - sk.cy;
    const lx = dx * Math.cos(sk.rot) + dy * Math.sin(sk.rot);
    const ly = -dx * Math.sin(sk.rot) + dy * Math.cos(sk.rot);
    near(Math.sqrt((lx / sk.rx) ** 2 + (ly / sk.ry) ** 2), 1, 1e-9);
  }
  assert.equal(transformShape(el, M.scale(0, 1)), null);
});

test('transformShape: polygons and stars follow similarities only; lines always follow', () => {
  const poly = { kind: 'polygon', cx: 0, cy: 0, r: 2, n: 5, rot: 0 };
  assert.equal(transformShape(poly, M.scale(2, 1)), null);
  assert.equal(transformShape(poly, M.skew(0.3, 0)), null);
  assert.ok(transformShape(poly, M.rotate(1)));
  const star = { kind: 'star', cx: 0, cy: 0, r1: 3, r2: 1, n: 5, rot: 0 };
  assert.equal(transformShape(star, M.scale(1, 3)), null);
  const line = { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 };
  assert.deepEqual(transformShape(line, M.skew(0.3, 0.2)), { kind: 'line', x1: 0, y1: 0, ...(() => { const q = M.apply(M.skew(0.3, 0.2), [1, 1]); return { x2: q[0], y2: q[1] }; })() });
  assert.deepEqual(transformShape(line, M.scale(0, 0)), { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 0 });
});

test('transformShape: bad input gives null and nothing is mutated', () => {
  assert.equal(transformShape(null, M.identity()), null);
  assert.equal(transformShape({ kind: 'blob' }, M.identity()), null);
  assert.equal(transformShape(ALL[0], [1, 0, 0, 1]), null);
  assert.equal(transformShape(ALL[0], [1, 0, 0, 1, NaN, 0]), null);
  assert.equal(transformShape(ALL[0], null), null);
  const frozen = deepFreeze(clone(ALL[1]));
  assert.ok(transformShape(frozen, M.rotate(0.3)));
});

test('transformShape: round trip - transform then inverse gives the shape back (similarities)', () => {
  const rng = prng(21);
  const rr = rangeOf(rng);
  for (let n = 0; n < 80; n++) {
    const sh = ALL[n % ALL.length];
    const k = rr(0.3, 3);
    const m = M.compose(M.translate(rr(-5, 5), rr(-5, 5)), M.rotate(rr(-3, 3)), M.scale(k, n % 3 === 0 ? -k : k));
    const there = transformShape(sh, m, { scaleCorners: true }); // with Scale corners on the radius goes there and back (off: it stays, LS7)
    const back = transformShape(there, M.inv(m), { scaleCorners: true });
    const a = normalizeShape(sh);
    for (const f of Object.keys(a)) {
      if (typeof a[f] !== 'number') continue;
      if (f === 'rot') {
        // rotation compared as an angle; polygons and stars repeat every full step, rectangles and ellipses every half turn
        const period = sh.kind === 'polygon' || sh.kind === 'star' ? (2 * Math.PI) / sh.n : sh.kind === 'rect' || sh.kind === 'ellipse' ? Math.PI : 2 * Math.PI;
        const d = ((back.rot - a.rot) % period + period) % period;
        assert.ok(Math.min(d, period - d) < 1e-9, `${sh.kind} rot ${a.rot} vs ${back.rot}`);
        continue;
      }
      near(back[f], a[f], 1e-8, `${sh.kind}.${f}`);
    }
  }
});
