import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../src/core/geom/path.js';
import * as M from '../src/core/geom/mat.js';
import { prng, rangeOf, near, nearPt, shoelace, deepFreeze, clone, distToPolyline } from './helpers.mjs';

/** A circle as two true half arcs, counter-clockwise (ccw = false: clockwise), starting at angle a0. */
function circleSub(c, r, a0 = 0, ccw = true) {
  const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
  const p1 = [c[0] - r * Math.cos(a0), c[1] - r * Math.sin(a0)];
  const b = ccw ? 1 : -1;
  return { closed: true, start: p0, segs: [{ k: 'A', p: p1, b }, { k: 'A', p: [...p0], b }] };
}

const rect = (x, y, w, h) => P.polylineSubpath([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);

/** Standard even-odd crossing test on a polygon (independent of path.js). */
function polyContains(poly, q) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a[1] > q[1] !== b[1] > q[1] && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

test('path: anchors, counts and points for open and closed subpaths', () => {
  const open = P.polylineSubpath([[0, 0], [1, 0], [1, 1]]);
  assert.equal(P.anchorCount(open), 3);
  assert.deepEqual(P.subpathAnchors(open), [[0, 0], [1, 0], [1, 1]]);
  const closed = rect(0, 0, 2, 1);
  assert.equal(closed.segs.length, 4);
  assert.equal(P.anchorCount(closed), 4);
  assert.deepEqual(P.subpathAnchors(closed), [[0, 0], [2, 0], [2, 1], [0, 1]]);
  assert.deepEqual(P.anchorPoint(closed, 0), [0, 0]);
  assert.deepEqual(P.anchorPoint(closed, 3), [0, 1]);
  assert.deepEqual(P.subpathEnd(closed), [0, 0]);
  assert.deepEqual(P.subpathEnd(open), [1, 1]);
  assert.equal(P.anchorCount({ closed: false, start: [5, 5], segs: [] }), 1);
  assert.deepEqual(P.segStart(open, 0), [0, 0]);
  assert.deepEqual(P.segStart(open, 1), [1, 0]);
  const pts = [];
  P.forEachSeg(open, (p0, s, i) => pts.push([i, p0, s.p]));
  assert.deepEqual(pts, [[0, [0, 0], [1, 0]], [1, [1, 0], [1, 1]]]);
  // copies, not aliases
  const a = P.anchorPoint(open, 1);
  a[0] = 99;
  assert.equal(open.segs[0].p[0], 1);
});

test('path: anchorHandles for open (head / tail) and closed subpaths', () => {
  const open = {
    closed: false,
    start: [0, 0],
    head: [-1, 0],
    tail: [4, 3],
    segs: [{ k: 'C', c1: [1, 0], c2: [2, 1], p: [3, 1] }, { k: 'L', p: [3, 3] }],
  };
  assert.deepEqual(P.anchorHandles(open, 0), { in: [-1, 0], out: [1, 0] });
  assert.deepEqual(P.anchorHandles(open, 1), { in: [2, 1], out: null });
  assert.deepEqual(P.anchorHandles(open, 2), { in: null, out: [4, 3] });
  const noDangling = { ...open, head: undefined, tail: undefined };
  assert.deepEqual(P.anchorHandles(noDangling, 0), { in: null, out: [1, 0] });
  assert.deepEqual(P.anchorHandles(noDangling, 2), { in: null, out: null });
  const closed = {
    closed: true,
    start: [0, 0],
    segs: [{ k: 'C', c1: [1, -1], c2: [2, -1], p: [3, 0] }, { k: 'A', p: [3, 3], b: 0.3 }, { k: 'C', c1: [2, 5], c2: [-1, 5], p: [0, 0] }],
  };
  assert.deepEqual(P.anchorHandles(closed, 0), { in: [-1, 5], out: [1, -1] });
  assert.deepEqual(P.anchorHandles(closed, 1), { in: [2, -1], out: null });
  assert.deepEqual(P.anchorHandles(closed, 2), { in: null, out: [2, 5] });
  assert.deepEqual(P.anchorHandles({ closed: false, start: [1, 1], segs: [], tail: [2, 2] }, 0), { in: null, out: [2, 2] });
});

test('path: isSmoothAnchor from geometry', () => {
  // symmetric S: handles collinear at anchor 1
  const sp = {
    closed: false,
    start: [0, 0],
    segs: [{ k: 'C', c1: [1, 0], c2: [2, 1], p: [3, 1] }, { k: 'C', c1: [4, 1], c2: [5, 0], p: [6, 0] }],
  };
  assert.equal(P.isSmoothAnchor(sp, 1), true);
  sp.segs[1].c1 = [4, 1.5];
  assert.equal(P.isSmoothAnchor(sp, 1), false, 'bent handles');
  sp.segs[1].c1 = [2, 1];
  assert.equal(P.isSmoothAnchor(sp, 1), false, 'handle pointing back is a cusp');
  sp.segs[1].c1 = [3, 1];
  assert.equal(P.isSmoothAnchor(sp, 1), false, 'retracted handle = corner');
  assert.equal(P.isSmoothAnchor(sp, 0), false, 'open ends are never smooth');
  assert.equal(P.isSmoothAnchor(sp, 2), false);
  // tolerance 1e-6 rad
  sp.segs[1].c1 = [4, 1 + 5e-7];
  assert.equal(P.isSmoothAnchor(sp, 1), true);
  sp.segs[1].c1 = [4, 1 + 5e-5];
  assert.equal(P.isSmoothAnchor(sp, 1), false);
  // an arc that meets a line tangentially is smooth; a corner is not
  const rounded = {
    closed: false,
    start: [0, 0],
    segs: [{ k: 'L', p: [4, 0] }, { k: 'A', p: [5, 1], b: Math.tan(Math.PI / 8) }, { k: 'L', p: [5, 5] }],
  };
  assert.equal(P.isSmoothAnchor(rounded, 1), true, 'line into arc');
  assert.equal(P.isSmoothAnchor(rounded, 2), true, 'arc into line');
  const corner = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }] };
  assert.equal(P.isSmoothAnchor(corner, 1), false);
  // a circle is smooth everywhere, including the wrap-around
  const circ = circleSub([0, 0], 2);
  assert.equal(P.isSmoothAnchor(circ, 0), true);
  assert.equal(P.isSmoothAnchor(circ, 1), true);
  assert.equal(P.isSmoothAnchor(rect(0, 0, 1, 1), 0), false);
  assert.equal(P.isSmoothAnchor({ closed: false, start: [0, 0], segs: [] }, 0), false);
});

test('path: bounds of subpaths and items', () => {
  const circ = circleSub([3, -2], 5, 0.7);
  const b = P.subpathBounds(circ);
  nearPt([b[0], b[1]], [-2, -7], 1e-12);
  nearPt([b[2], b[3]], [8, 3], 1e-12);
  assert.deepEqual(P.subpathBounds({ closed: false, start: [2, 3], segs: [] }), [2, 3, 2, 3]);
  const item = { subpaths: [rect(0, 0, 2, 1), circleSub([10, 10], 1)], fillRule: 'nonzero' };
  const ib = P.pathBounds(item);
  nearPt([ib[0], ib[1], ib[2], ib[3]].slice(0, 2), [0, 0]);
  nearPt([ib[2], ib[3]], [11, 11], 1e-12);
  assert.equal(P.pathBounds({ subpaths: [] }), null);
  // cubic bounds use the derivative roots
  const cub = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [0, 4], c2: [4, 4], p: [4, 0] }] };
  const cb = P.subpathBounds(cub);
  near(cb[3], 3, 1e-12);
});

test('path: subpathArea is exact (circle, rectangle, arcs, cubic circle, open paths)', () => {
  near(P.subpathArea(rect(0, 0, 4, 3)), 12);
  near(P.subpathArea(P.reverseSubpath(rect(0, 0, 4, 3))), -12);
  near(P.subpathArea(circleSub([5, 5], 2.5)), Math.PI * 2.5 * 2.5, 1e-12);
  near(P.subpathArea(circleSub([5, 5], 2.5, 1, false)), -Math.PI * 2.5 * 2.5, 1e-12);
  // open path is closed by a line, like a fill
  near(P.subpathArea(P.polylineSubpath([[0, 0], [4, 0], [4, 3]])), 6);
  // half circle (open) = half the disc
  near(P.subpathArea({ closed: false, start: [-1, 0], segs: [{ k: 'A', p: [1, 0], b: 1 }] }), Math.PI / 2, 1e-12); // via the bottom: counter-clockwise loop
  near(P.subpathArea({ closed: false, start: [-1, 0], segs: [{ k: 'A', p: [1, 0], b: -1 }] }), -Math.PI / 2, 1e-12); // over the top: clockwise
  // rounded rectangle: w*h - (4 - pi) r^2
  const w = 6;
  const h = 4;
  const r = 0.75;
  const k = Math.tan(Math.PI / 8);
  const rr = {
    closed: true,
    start: [r, 0],
    segs: [
      { k: 'L', p: [w - r, 0] },
      { k: 'A', p: [w, r], b: k },
      { k: 'L', p: [w, h - r] },
      { k: 'A', p: [w - r, h], b: k },
      { k: 'L', p: [r, h] },
      { k: 'A', p: [0, h - r], b: k },
      { k: 'L', p: [0, r] },
      { k: 'A', p: [r, 0], b: k },
    ],
  };
  near(P.subpathArea(rr), w * h - (4 - Math.PI) * r * r, 1e-12);
  // a cubic circle (4 pieces) has area within 2.7e-4 relative of pi r^2; 30 degree pieces: within 1e-6
  const cc = P.subpathToCubics(circleSub([0, 0], 3));
  near(P.subpathArea(cc) / (Math.PI * 9), 1, 1e-6);
  // compare with a polygon of a fine flattening for random closed cubic paths
  const rng = prng(3);
  for (let n = 0; n < 30; n++) {
    const pts = [0, 1, 2, 3].map(() => [rng() * 8 - 4, rng() * 8 - 4]);
    const sp = {
      closed: true,
      start: pts[0],
      segs: [
        { k: 'C', c1: [rng() * 8 - 4, rng() * 8 - 4], c2: [rng() * 8 - 4, rng() * 8 - 4], p: pts[1] },
        { k: 'A', p: pts[2], b: Math.tan((rng() * 2 - 1) * 1.5) },
        { k: 'L', p: pts[3] },
        { k: 'C', c1: [rng() * 8 - 4, rng() * 8 - 4], c2: [rng() * 8 - 4, rng() * 8 - 4], p: pts[0] },
      ],
    };
    const fine = P.flattenSubpath(sp, 1e-5).slice(0, -1);
    const a = P.subpathArea(sp);
    near(a, shoelace(fine), 1e-3 + 1e-4 * Math.abs(a), 'exact area vs flattened');
  }
});

test('path: subpathLength', () => {
  near(P.subpathLength(circleSub([0, 0], 3)), 6 * Math.PI, 1e-12);
  near(P.subpathLength(rect(0, 0, 2, 5)), 14);
  near(P.subpathLength(P.polylineSubpath([[0, 0], [3, 4]])), 5);
  near(P.subpathLength(P.polylineSubpath([[0, 0], [3, 4], [3, 8]])), 9);
  near(P.subpathLength({ closed: false, start: [0, 0], segs: [] }), 0);
});

test('path: pathContains - fill rules, holes, arcs exactly', () => {
  const donut = { subpaths: [circleSub([0, 0], 5), circleSub([0, 0], 2)], fillRule: 'nonzero' };
  // same direction, nonzero -> the hole is filled; evenodd -> hole
  assert.equal(P.pathContains(donut, [0, 0]), true);
  assert.equal(P.pathContains({ ...donut, fillRule: 'evenodd' }, [0, 0]), false);
  assert.equal(P.pathContains({ ...donut, fillRule: 'evenodd' }, [3.5, 0]), true);
  const donut2 = { subpaths: [circleSub([0, 0], 5), circleSub([0, 0], 2, 0, false)], fillRule: 'nonzero' };
  assert.equal(P.pathContains(donut2, [0, 0]), false, 'opposite direction cuts a hole');
  assert.equal(P.pathContains(donut2, [3.5, 0]), true);
  assert.equal(P.pathContains(donut2, [5.5, 0]), false);
  // exactness near the circle: radius 5, points 1e-9 inside / outside
  const c = { subpaths: [circleSub([1, 2], 5, 0.4)], fillRule: 'nonzero' };
  for (const a of [0, 0.7, 1.9, 3.1, -2.2, 4.4]) {
    assert.equal(P.pathContains(c, [1 + (5 - 1e-9) * Math.cos(a), 2 + (5 - 1e-9) * Math.sin(a)]), true, `inside at ${a}`);
    assert.equal(P.pathContains(c, [1 + (5 + 1e-9) * Math.cos(a), 2 + (5 + 1e-9) * Math.sin(a)]), false, `outside at ${a}`);
  }
  // pentagram: nonzero fills the centre, evenodd does not
  const star = [0, 2, 4, 1, 3].map((i) => [Math.cos(Math.PI / 2 + (i * 2 * Math.PI) / 5), Math.sin(Math.PI / 2 + (i * 2 * Math.PI) / 5)]);
  const sp = P.polylineSubpath(star, true);
  assert.equal(P.pathContains({ subpaths: [sp], fillRule: 'nonzero' }, [0, 0]), true);
  assert.equal(P.pathContains({ subpaths: [sp], fillRule: 'evenodd' }, [0, 0]), false);
  assert.equal(P.pathContains({ subpaths: [sp], fillRule: 'evenodd' }, [0, 0.8]), true);
  // open subpaths fill as if closed
  const open = { subpaths: [P.polylineSubpath([[0, 0], [4, 0], [4, 4]])], fillRule: 'nonzero' };
  assert.equal(P.pathContains(open, [3, 1]), true);
  assert.equal(P.pathContains(open, [1, 3]), false);
  assert.equal(P.pathContains({ subpaths: [], fillRule: 'nonzero' }, [0, 0]), false);
  // winding numbers
  const double = { closed: true, start: [2, 0], segs: [{ k: 'A', p: [-2, 0], b: 1 }, { k: 'A', p: [2, 0], b: 1 }] };
  assert.equal(P.subpathWinding(double, [0, 0]), 1);
  assert.equal(P.subpathWinding(P.reverseSubpath(double), [0, 0]), -1);
  assert.equal(P.subpathWinding(double, [3, 0]), 0);
});

test('path: pathContains agrees with a polygon test for random shapes with arcs and cubics (away from the edge)', () => {
  const rng = prng(5);
  const rr = rangeOf(rng);
  for (let n = 0; n < 60; n++) {
    const pts = [0, 1, 2, 3, 4].map(() => [rr(-4, 4), rr(-4, 4)]);
    const segs = [];
    for (let i = 1; i <= 5; i++) {
      const p = pts[i % 5];
      const kind = ['L', 'A', 'C'][Math.floor(rng() * 3)];
      if (kind === 'L') segs.push({ k: 'L', p });
      else if (kind === 'A') segs.push({ k: 'A', p, b: Math.tan(rr(-1.4, 1.4)) });
      else segs.push({ k: 'C', c1: [rr(-5, 5), rr(-5, 5)], c2: [rr(-5, 5), rr(-5, 5)], p });
    }
    const sp = { closed: true, start: pts[0], segs };
    for (const rule of ['nonzero', 'evenodd']) {
      const item = { subpaths: [sp], fillRule: rule };
      const poly = P.flattenSubpath(sp, 1e-7);
      // winding by the polygon: sum of signed crossings
      for (let k = 0; k < 40; k++) {
        const q = [rr(-6, 6), rr(-6, 6)];
        if (distToPolyline(q, poly) < 1e-4) continue;
        let w = 0;
        for (let i = 1; i < poly.length; i++) {
          const a = poly[i - 1];
          const b = poly[i];
          const left = (b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1]);
          if (a[1] <= q[1] && b[1] > q[1] && left > 0) w++;
          else if (a[1] > q[1] && b[1] <= q[1] && left < 0) w--;
        }
        const expect = rule === 'evenodd' ? Math.abs(w) % 2 === 1 : w !== 0;
        assert.equal(P.pathContains(item, q), expect, `${rule} at ${q}`);
        if (rule === 'evenodd') assert.equal(polyContains(poly, q), expect);
      }
    }
  }
});

test('path: reverseSubpath twice is the identity; area flips; length and ends are kept', () => {
  const rng = prng(6);
  const rr = rangeOf(rng);
  for (let n = 0; n < 50; n++) {
    const pts = [0, 1, 2, 3].map(() => [rr(-4, 4), rr(-4, 4)]);
    const segs = [
      { k: 'C', c1: [rr(-5, 5), rr(-5, 5)], c2: [rr(-5, 5), rr(-5, 5)], p: pts[1] },
      { k: 'A', p: pts[2], b: Math.tan(rr(-1.4, 1.4)) },
      { k: 'L', p: pts[3] },
    ];
    const open = { closed: false, start: pts[0], segs, head: [rr(-5, 5), rr(-5, 5)], tail: [rr(-5, 5), rr(-5, 5)] };
    const rev = P.reverseSubpath(open);
    assert.deepEqual(rev.start, pts[3]);
    assert.deepEqual(rev.head, open.tail);
    assert.deepEqual(rev.tail, open.head);
    assert.deepEqual(P.reverseSubpath(rev), open);
    near(P.subpathLength(rev), P.subpathLength(open), 1e-9);
    near(P.subpathArea(rev), -P.subpathArea(open), 1e-9);
    const closed = { closed: true, start: pts[0], segs: [...segs.slice(0, 2), { k: 'L', p: pts[0] }] };
    const rc = P.reverseSubpath(closed);
    assert.deepEqual(rc.start, closed.start, 'closed keeps its start');
    assert.deepEqual(rc.segs[rc.segs.length - 1].p, closed.start, 'still ends exactly on start');
    assert.deepEqual(P.reverseSubpath(rc), closed);
    near(P.subpathArea(rc), -P.subpathArea(closed), 1e-9);
  }
  const single = { closed: false, start: [1, 1], segs: [] };
  assert.deepEqual(P.reverseSubpath(single), single);
});

test('path: transformSubpath - similarity keeps arcs, others turn them into cubics; inverse round trips', () => {
  const circ = circleSub([2, 3], 4, 0.5);
  const sim = M.compose(M.translate(10, -5), M.rotate(0.8), M.scale(1.5));
  const t = P.transformSubpath(circ, sim);
  assert.ok(t.segs.every((s) => s.k === 'A'));
  const info = P.circleOf(t);
  assert.ok(info);
  near(info.r, 6, 1e-9);
  nearPt(info.c, M.apply(sim, [2, 3]), 1e-9);
  const back = P.transformSubpath(t, M.inv(sim));
  nearPt(back.start, circ.start, 1e-9);
  near(back.segs[0].b, 1, 1e-9);
  // reflection flips bulge sign
  const refl = P.transformSubpath(circ, M.reflect(0.3));
  near(refl.segs[0].b, -1, 1e-9);
  near(P.subpathArea(refl), -P.subpathArea(circ), 1e-9);
  // non-uniform scale: cubics, area scales by det
  const ns = P.transformSubpath(circ, M.scale(2, 0.5, [1, 1]));
  assert.ok(ns.segs.every((s) => s.k === 'C'));
  near(P.subpathArea(ns) / P.subpathArea(circ), 1, 1e-6);
  const ns2 = P.transformSubpath(circ, M.scale(3, 0.5));
  near(P.subpathArea(ns2) / P.subpathArea(circ), 1.5, 1e-6);
  assert.deepEqual(ns.segs[ns.segs.length - 1].p, ns.start, 'closed stays exactly closed');
  // head / tail follow
  const open = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 0] }], head: [-1, 0], tail: [2, 0] };
  const to = P.transformSubpath(open, M.translate(1, 1));
  assert.deepEqual(to.head, [0, 1]);
  assert.deepEqual(to.tail, [3, 1]);
  // frozen input is fine
  P.transformSubpath(deepFreeze(clone(circ)), sim);
});

test('path: flattenSubpath keeps the tolerance and repeats the first point on closed subpaths', () => {
  const circ = circleSub([0, 0], 10);
  for (const tol of [0.1, 0.01, 0.0005]) {
    const poly = P.flattenSubpath(circ, tol);
    assert.deepEqual(poly[0], poly[poly.length - 1]);
    for (const q of poly) near(Math.hypot(q[0], q[1]), 10, 1e-9);
    // every circle point is within tol of the polygon
    for (let i = 0; i < 400; i++) {
      const a = (i / 400) * 2 * Math.PI;
      assert.ok(distToPolyline([10 * Math.cos(a), 10 * Math.sin(a)], poly) <= tol * 1.0001);
    }
  }
  const open = P.polylineSubpath([[0, 0], [1, 1]]);
  assert.deepEqual(P.flattenSubpath(open, 0.1), [[0, 0], [1, 1]]);
});

test('path: subpathToCubics keeps geometry; closed stays closed; head / tail kept', () => {
  const rng = prng(7);
  const rr = rangeOf(rng);
  const pts = [0, 1, 2, 3].map(() => [rr(-4, 4), rr(-4, 4)]);
  const sp = {
    closed: true,
    start: pts[0],
    segs: [{ k: 'A', p: pts[1], b: 0.7 }, { k: 'L', p: pts[2] }, { k: 'C', c1: [1, 1], c2: [2, 2], p: pts[3] }, { k: 'A', p: pts[0], b: -1.3 }],
  };
  const cc = P.subpathToCubics(sp);
  assert.ok(cc.segs.every((s) => s.k === 'C'));
  assert.deepEqual(cc.segs[cc.segs.length - 1].p, sp.start);
  near(P.subpathArea(cc), P.subpathArea(sp), 1e-5);
  near(P.subpathLength(cc), P.subpathLength(sp), 1e-5);
  const open = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 0] }], head: [-1, 0], tail: [2, 0] };
  const oc = P.subpathToCubics(open);
  assert.deepEqual(oc.head, [-1, 0]);
  assert.deepEqual(oc.tail, [2, 0]);
});

test('path: circleOf recognises full circles of arcs only', () => {
  const info = P.circleOf(circleSub([3, 4], 2.5, 0.9));
  nearPt(info.c, [3, 4], 1e-12);
  near(info.r, 2.5, 1e-12);
  assert.ok(P.circleOf(circleSub([3, 4], 2.5, 0.9, false)), 'clockwise too');
  // four quarter arcs
  const k = Math.tan(Math.PI / 8);
  const quarters = { closed: true, start: [2, 0], segs: [{ k: 'A', p: [0, 2], b: k }, { k: 'A', p: [-2, 0], b: k }, { k: 'A', p: [0, -2], b: k }, { k: 'A', p: [2, 0], b: k }] };
  near(P.circleOf(quarters).r, 2, 1e-12);
  // three quarters only
  assert.equal(P.circleOf({ ...quarters, segs: quarters.segs.slice(0, 3).concat([{ k: 'L', p: [2, 0] }]) }), null);
  // different radius for the second half
  assert.equal(P.circleOf({ closed: true, start: [2, 0], segs: [{ k: 'A', p: [-2, 0], b: 1 }, { k: 'A', p: [2, 0], b: 0.9 }] }), null);
  // opposite directions
  assert.equal(P.circleOf({ closed: true, start: [2, 0], segs: [{ k: 'A', p: [-2, 0], b: 1 }, { k: 'A', p: [2, 0], b: -1 }] }), null);
  // open
  assert.equal(P.circleOf({ ...circleSub([0, 0], 1), closed: false }), null);
  // cubics, lines, a single arc
  assert.equal(P.circleOf(P.subpathToCubics(circleSub([0, 0], 1))), null);
  assert.equal(P.circleOf(rect(0, 0, 1, 1)), null);
  assert.equal(P.circleOf({ closed: true, start: [0, 0], segs: [{ k: 'A', p: [0, 0], b: 1 }] }), null);
  // two arcs on the same circle but only 270 degrees in total
  assert.equal(P.circleOf({ closed: true, start: [2, 0], segs: [{ k: 'A', p: [0, 2], b: k }, { k: 'A', p: [2, 0], b: 1 }] }), null);
  // tolerance can be loosened
  const sloppy = { closed: true, start: [2, 0], segs: [{ k: 'A', p: [-2, 0], b: 1 }, { k: 'A', p: [2, 0.0000001], b: 1 }] };
  assert.equal(P.circleOf({ ...sloppy, segs: [sloppy.segs[0], { k: 'A', p: [2, 0], b: 1.0000001 }] }, 1e-9), null);
  assert.ok(P.circleOf({ ...sloppy, segs: [sloppy.segs[0], { k: 'A', p: [2, 0], b: 1.0000001 }] }, 1e-4));
});

test('path: closeSubpath and isClosedEnough', () => {
  const open = P.polylineSubpath([[0, 0], [4, 0], [4, 3]]);
  const c = P.closeSubpath(open);
  assert.equal(c.closed, true);
  assert.equal(c.segs.length, 3);
  assert.deepEqual(c.segs[2], { k: 'L', p: [0, 0] });
  assert.equal(open.closed, false, 'input untouched');
  // the end already sits on the start: snap instead of adding a zero-length line
  const almost = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'C', c1: [4, 4], c2: [0, 4], p: [1e-12, -1e-12] }], head: [-1, 0], tail: [0, 0] };
  const c2 = P.closeSubpath(almost);
  assert.equal(c2.segs.length, 2);
  assert.deepEqual(c2.segs[1].p, [0, 0]);
  assert.equal(c2.head, undefined);
  assert.equal(c2.tail, undefined);
  assert.deepEqual(P.closeSubpath({ closed: false, start: [1, 1], segs: [] }), { closed: false, start: [1, 1], segs: [] });
  const already = rect(0, 0, 1, 1);
  assert.deepEqual(P.closeSubpath(already), already);
  assert.equal(P.isClosedEnough(already, 0), true);
  assert.equal(P.isClosedEnough(open, 0.1), false);
  assert.equal(P.isClosedEnough(P.polylineSubpath([[0, 0], [4, 0], [0.0005, 0]]), 0.001), true);
  assert.equal(P.isClosedEnough({ closed: false, start: [0, 0], segs: [] }, 5), false);
});

test('path: subpathNearest finds the closest outline point over all segments', () => {
  const sp = rect(0, 0, 4, 2);
  const r = P.subpathNearest(sp, [2, 5]);
  assert.equal(r.i, 2);
  nearPt(r.p, [2, 2]);
  near(r.d, 3);
  const r2 = P.subpathNearest(circleSub([0, 0], 3), [10, 0]);
  near(r2.d, 7, 1e-12);
  assert.equal(P.subpathNearest({ closed: false, start: [0, 0], segs: [] }, [1, 1]), null);
});

test('path: functions leave frozen inputs alone', () => {
  const sp = deepFreeze(clone(circleSub([0, 0], 2)));
  P.subpathAnchors(sp);
  P.anchorHandles(sp, 0);
  P.isSmoothAnchor(sp, 0);
  P.subpathBounds(sp);
  P.subpathArea(sp);
  P.subpathLength(sp);
  P.pathContains({ subpaths: [sp], fillRule: 'nonzero' }, [0, 0]);
  P.reverseSubpath(sp);
  P.flattenSubpath(sp, 0.01);
  P.subpathToCubics(sp);
  P.circleOf(sp);
  P.closeSubpath(sp);
  P.subpathNearest(sp, [1, 1]);
});
