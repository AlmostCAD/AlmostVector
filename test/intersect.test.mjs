import test from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../src/core/geom/intersect.js';
import * as S from '../src/core/geom/seg.js';
import * as P from '../src/core/geom/path.js';
import { prng, rangeOf, near, nearPt, cubicAt, arcFromCircle, sample, deepFreeze } from './helpers.mjs';

/** Segment-segment crossing of two polyline edges (independent of the module under test). */
function edgeCross(a0, a1, b0, b1) {
  const dx = a1[0] - a0[0];
  const dy = a1[1] - a0[1];
  const ex = b1[0] - b0[0];
  const ey = b1[1] - b0[1];
  const den = dx * ey - dy * ex;
  if (den === 0) return null;
  const fx = b0[0] - a0[0];
  const fy = b0[1] - a0[1];
  const u = (fx * ey - fy * ex) / den;
  const v = (fx * dy - fy * dx) / den;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return [a0[0] + dx * u, a0[1] + dy * u];
}

/** Brute-force crossing points of two dense polylines. */
function oracleCrossings(pa, pb) {
  const out = [];
  for (let i = 1; i < pa.length; i++) {
    const minx = Math.min(pa[i - 1][0], pa[i][0]);
    const maxx = Math.max(pa[i - 1][0], pa[i][0]);
    const miny = Math.min(pa[i - 1][1], pa[i][1]);
    const maxy = Math.max(pa[i - 1][1], pa[i][1]);
    for (let j = 1; j < pb.length; j++) {
      if (Math.max(pb[j - 1][0], pb[j][0]) < minx || Math.min(pb[j - 1][0], pb[j][0]) > maxx) continue;
      if (Math.max(pb[j - 1][1], pb[j][1]) < miny || Math.min(pb[j - 1][1], pb[j][1]) > maxy) continue;
      const c = edgeCross(pa[i - 1], pa[i], pb[j - 1], pb[j]);
      if (c) out.push(c);
    }
  }
  return out;
}

const hitsOk = (p0a, a, p0b, b, hits) => {
  for (const h of hits) {
    assert.ok(h.ta >= 0 && h.ta <= 1 && h.tb >= 0 && h.tb <= 1, `params in range ${h.ta} ${h.tb}`);
    const pa = S.segPoint(p0a, a, h.ta);
    const pb = S.segPoint(p0b, b, h.tb);
    assert.ok(Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 1e-8, `hit is on both curves (gap ${Math.hypot(pa[0] - pb[0], pa[1] - pb[1])})`);
    nearPt(h.p, pa, 1e-8);
  }
};

test('intersect: line / line - crossing, T, touching ends, parallel, collinear overlap', () => {
  let h = I.segIntersections([0, 0], { k: 'L', p: [4, 4] }, [0, 4], { k: 'L', p: [4, 0] });
  assert.equal(h.length, 1);
  near(h[0].ta, 0.5);
  near(h[0].tb, 0.5);
  nearPt(h[0].p, [2, 2]);
  // T junction: the end of b lies on a
  h = I.segIntersections([0, 0], { k: 'L', p: [10, 0] }, [3, 5], { k: 'L', p: [3, 0] });
  assert.equal(h.length, 1);
  assert.equal(h[0].tb, 1);
  near(h[0].ta, 0.3);
  // end to end
  h = I.segIntersections([0, 0], { k: 'L', p: [1, 0] }, [1, 0], { k: 'L', p: [1, 1] });
  assert.equal(h.length, 1);
  assert.equal(h[0].ta, 1);
  assert.equal(h[0].tb, 0);
  // disjoint (lines would cross outside)
  assert.deepEqual(I.segIntersections([0, 0], { k: 'L', p: [1, 0] }, [2, -1], { k: 'L', p: [2, 1] }), []);
  // parallel
  assert.deepEqual(I.segIntersections([0, 0], { k: 'L', p: [4, 0] }, [0, 1], { k: 'L', p: [4, 1] }), []);
  // collinear overlap: the ends of the overlap
  h = I.segIntersections([0, 0], { k: 'L', p: [4, 0] }, [2, 0], { k: 'L', p: [6, 0] });
  assert.equal(h.length, 2);
  near(h[0].ta, 0.5);
  near(h[0].tb, 0);
  near(h[1].ta, 1);
  near(h[1].tb, 0.5);
  // collinear but disjoint, and collinear touching at one point
  assert.deepEqual(I.segIntersections([0, 0], { k: 'L', p: [1, 0] }, [2, 0], { k: 'L', p: [3, 0] }), []);
  h = I.segIntersections([0, 0], { k: 'L', p: [1, 0] }, [1, 0], { k: 'L', p: [3, 0] });
  assert.equal(h.length, 1);
  // collinear, one inside the other
  h = I.segIntersections([0, 0], { k: 'L', p: [10, 0] }, [2, 0], { k: 'L', p: [3, 0] });
  assert.equal(h.length, 2);
  near(h[0].ta, 0.2);
  near(h[1].ta, 0.3);
  near(h[0].tb, 0);
  near(h[1].tb, 1);
});

test('intersect: line / line random pairs match the algebraic solution; swapping a and b swaps ta and tb', () => {
  const rng = prng(1);
  const rr = rangeOf(rng);
  for (let n = 0; n < 500; n++) {
    const a0 = [rr(-5, 5), rr(-5, 5)];
    const a1 = [rr(-5, 5), rr(-5, 5)];
    const b0 = [rr(-5, 5), rr(-5, 5)];
    const b1 = [rr(-5, 5), rr(-5, 5)];
    const c = edgeCross(a0, a1, b0, b1);
    const h = I.segIntersections(a0, { k: 'L', p: a1 }, b0, { k: 'L', p: b1 });
    assert.equal(h.length, c ? 1 : 0);
    if (c) {
      nearPt(h[0].p, c, 1e-9);
      const g = I.segIntersections(b0, { k: 'L', p: b1 }, a0, { k: 'L', p: a1 });
      near(g[0].ta, h[0].tb, 1e-12);
      near(g[0].tb, h[0].ta, 1e-12);
    }
  }
});

test('intersect: line / arc - through the centre, chords, tangent, arc range and end hits', () => {
  const circ = arcFromCircle([0, 0], 5, 0, Math.PI); // upper half circle, CCW
  // vertical line x = 3 crosses the upper half at (3, 4)
  let h = I.segIntersections([3, -10], { k: 'L', p: [3, 10] }, circ.p0, circ.seg);
  assert.equal(h.length, 1);
  nearPt(h[0].p, [3, 4], 1e-9);
  near(h[0].ta, 14 / 20, 1e-9);
  near(h[0].tb, Math.acos(3 / 5) / Math.PI, 1e-9);
  // swapped argument order
  h = I.segIntersections(circ.p0, circ.seg, [3, -10], { k: 'L', p: [3, 10] });
  assert.equal(h.length, 1);
  near(h[0].tb, 14 / 20, 1e-9);
  // horizontal chord y = 3 crosses twice
  h = I.segIntersections([-10, 3], { k: 'L', p: [10, 3] }, circ.p0, circ.seg);
  assert.equal(h.length, 2);
  nearPt(h[0].p, [-4, 3], 1e-9);
  nearPt(h[1].p, [4, 3], 1e-9);
  // y = -3 misses the upper half
  assert.deepEqual(I.segIntersections([-10, -3], { k: 'L', p: [10, -3] }, circ.p0, circ.seg), []);
  // tangent line y = 5 touches at the top: one hit
  h = I.segIntersections([-3, 5], { k: 'L', p: [3, 5] }, circ.p0, circ.seg);
  assert.equal(h.length, 1);
  near(h[0].tb, 0.5, 1e-6);
  // a line that stops short does not hit
  assert.deepEqual(I.segIntersections([3, -10], { k: 'L', p: [3, 1] }, circ.p0, circ.seg), []);
  // a line ending exactly on the arc
  h = I.segIntersections([3, 0], { k: 'L', p: [3, 4] }, circ.p0, circ.seg);
  assert.equal(h.length, 1);
  assert.equal(h[0].ta, 1);
  // line through the arc's start point
  h = I.segIntersections([5, -3], { k: 'L', p: [5, 3] }, circ.p0, circ.seg);
  assert.equal(h.length, 1);
  assert.equal(h[0].tb, 0);
  // clockwise arc, same geometry: parameters count from the other end
  const cw = arcFromCircle([0, 0], 5, Math.PI, -Math.PI);
  h = I.segIntersections([3, -10], { k: 'L', p: [3, 10] }, cw.p0, cw.seg);
  near(h[0].tb, 1 - Math.acos(3 / 5) / Math.PI, 1e-9);
});

test('intersect: arc / arc - circles, tangency, same circle overlap, concentric', () => {
  const a = arcFromCircle([0, 0], 1, -Math.PI / 2, Math.PI * 1.5); // 270 degree arc
  const b = arcFromCircle([1, 0], 1, Math.PI / 2, Math.PI * 1.5);
  const h = I.segIntersections(a.p0, a.seg, b.p0, b.seg);
  hitsOk(a.p0, a.seg, b.p0, b.seg, h);
  assert.ok(h.length >= 1 && h.length <= 2);
  for (const x of h) near(Math.hypot(x.p[0], x.p[1]), 1, 1e-9);
  // full-ish circles: the two classical points (0.5, +-sqrt3/2)
  const c1 = arcFromCircle([0, 0], 1, 0.1, Math.PI * 1.9);
  const c2 = arcFromCircle([1, 0], 1, Math.PI + 0.1, Math.PI * 1.9);
  const hh = I.segIntersections(c1.p0, c1.seg, c2.p0, c2.seg);
  hitsOk(c1.p0, c1.seg, c2.p0, c2.seg, hh);
  const ys = hh.map((x) => x.p[1]).sort((p, q) => p - q);
  assert.equal(hh.length, 2);
  near(ys[0], -Math.sqrt(3) / 2, 1e-9);
  near(ys[1], Math.sqrt(3) / 2, 1e-9);
  near(hh[0].p[0], 0.5, 1e-9);
  // external tangency: circles (0,0,r1) and (3,0,r2) touch at (1,0)
  const t1 = arcFromCircle([0, 0], 1, -1, 2);
  const t2 = arcFromCircle([3, 0], 2, Math.PI - 1, 2);
  const ht = I.segIntersections(t1.p0, t1.seg, t2.p0, t2.seg);
  assert.equal(ht.length, 1);
  nearPt(ht[0].p, [1, 0], 1e-8);
  // internal tangency: (0,0,r=2) and (1,0,r=1) touch at (2, 0)
  const i1 = arcFromCircle([0, 0], 2, -1, 2);
  const i2 = arcFromCircle([1, 0], 1, -1, 2);
  const hi = I.segIntersections(i1.p0, i1.seg, i2.p0, i2.seg);
  assert.equal(hi.length, 1);
  nearPt(hi[0].p, [2, 0], 1e-8);
  // separate circles
  const far = arcFromCircle([10, 0], 1, 0, 3);
  assert.deepEqual(I.segIntersections(c1.p0, c1.seg, far.p0, far.seg), []);
  // concentric
  const conc = arcFromCircle([0, 0], 2, 0, 3);
  assert.deepEqual(I.segIntersections(c1.p0, c1.seg, conc.p0, conc.seg), []);
  // same circle, overlapping arcs: the two ends of the overlap
  const o1 = arcFromCircle([2, 2], 3, 0, 2);
  const o2 = arcFromCircle([2, 2], 3, 1, 2);
  const ho = I.segIntersections(o1.p0, o1.seg, o2.p0, o2.seg);
  assert.equal(ho.length, 2);
  nearPt(ho[0].p, [2 + 3 * Math.cos(1), 2 + 3 * Math.sin(1)], 1e-8);
  nearPt(ho[1].p, [2 + 3 * Math.cos(2), 2 + 3 * Math.sin(2)], 1e-8);
  // identical arcs
  assert.equal(I.segIntersections(o1.p0, o1.seg, o1.p0, o1.seg).length, 2);
  // same circle, disjoint
  const o3 = arcFromCircle([2, 2], 3, 3, 1);
  assert.deepEqual(I.segIntersections(o1.p0, o1.seg, o3.p0, o3.seg), []);
});

test('intersect: cubic cases with known answers (parabola y = x^2 as an exact cubic)', () => {
  const para = { p0: [0, 0], seg: { k: 'C', c1: [1 / 3, 0], c2: [2 / 3, 1 / 3], p: [1, 1] } }; // y = x^2
  let h = I.segIntersections(para.p0, para.seg, [0, 0.25], { k: 'L', p: [1, 0.25] });
  assert.equal(h.length, 1);
  nearPt(h[0].p, [0.5, 0.25], 1e-9);
  near(h[0].ta, 0.5, 1e-9);
  near(h[0].tb, 0.5, 1e-9);
  // the chord y = x touches at both ends: parameters snap to 0 and 1
  h = I.segIntersections(para.p0, para.seg, [0, 0], { k: 'L', p: [1, 1] });
  assert.equal(h.length, 2);
  assert.equal(h[0].ta, 0);
  assert.equal(h[1].ta, 1);
  // y = 0.5 x meets it at the start and at x = 0.5
  h = I.segIntersections(para.p0, para.seg, [0, 0], { k: 'L', p: [1, 0.5] });
  assert.equal(h.length, 2);
  near(h[1].p[0], 0.5, 1e-9);
  // symmetric parabola, tangent at the vertex and two hits just above it
  const sym = { p0: [-1, 1], seg: { k: 'C', c1: [-1 / 3, -1 / 3], c2: [1 / 3, -1 / 3], p: [1, 1] } };
  h = I.segIntersections(sym.p0, sym.seg, [-2, 0], { k: 'L', p: [2, 0] });
  assert.equal(h.length, 1, 'tangent line = one hit');
  nearPt(h[0].p, [0, 0], 1e-6);
  near(h[0].ta, 0.5, 1e-4);
  h = I.segIntersections(sym.p0, sym.seg, [-2, 0.0001], { k: 'L', p: [2, 0.0001] });
  assert.equal(h.length, 2);
  near(h[0].p[0], -0.01, 1e-8);
  near(h[1].p[0], 0.01, 1e-8);
  h = I.segIntersections(sym.p0, sym.seg, [-2, -0.0001], { k: 'L', p: [2, -0.0001] });
  assert.equal(h.length, 0);
  // two parabolas crossing: y = x^2 against its mirror image y = 1 - x^2 at x = +-sqrt(1/2)
  const up = { p0: [-1, 1], seg: { k: 'C', c1: [-1 / 3, -1 / 3], c2: [1 / 3, -1 / 3], p: [1, 1] } };
  const down = { p0: [-1, 0], seg: { k: 'C', c1: [-1 / 3, 4 / 3], c2: [1 / 3, 4 / 3], p: [1, 0] } };
  h = I.segIntersections(up.p0, up.seg, down.p0, down.seg);
  hitsOk(up.p0, up.seg, down.p0, down.seg, h);
  assert.equal(h.length, 2);
  near(Math.abs(h[0].p[0]), Math.SQRT1_2, 1e-9);
  near(h[0].p[1], 0.5, 1e-9);
  // cubic against an arc: circle radius 0.5 around (0.5, 0.25)... the parabola passes x = 0.5 at y = 0.25
  const circ = arcFromCircle([0.5, 0.25], 0.1, 0, Math.PI * 1.99);
  h = I.segIntersections(para.p0, para.seg, circ.p0, circ.seg);
  hitsOk(para.p0, para.seg, circ.p0, circ.seg, h);
  assert.equal(h.length, 2);
  // identical cubics: only the two ends, not a whole curve of hits
  h = I.segIntersections(para.p0, para.seg, para.p0, para.seg);
  assert.deepEqual(
    h.map((x) => [x.ta, x.tb]),
    [[0, 0], [1, 1]],
  );
  const rev = S.segReverse(para.p0, para.seg);
  h = I.segIntersections(para.p0, para.seg, para.seg.p, rev);
  assert.deepEqual(
    h.map((x) => [x.ta, x.tb]),
    [[0, 1], [1, 0]],
  );
});

test('intersect: random pairs of L, A and C: every hit is sound and every brute-force crossing has a hit', () => {
  const rng = prng(42);
  const rr = rangeOf(rng);
  const kinds = ['L', 'A', 'C'];
  let total = 0;
  for (let n = 0; n < 220; n++) {
    const ka = kinds[Math.floor(rng() * 3)];
    const kb = kinds[Math.floor(rng() * 3)];
    const mk = (kind) => {
      const p0 = [rr(-5, 5), rr(-5, 5)];
      if (kind === 'L') return { p0, seg: { k: 'L', p: [rr(-5, 5), rr(-5, 5)] } };
      if (kind === 'A') {
        let p = [rr(-5, 5), rr(-5, 5)];
        if (Math.hypot(p[0] - p0[0], p[1] - p0[1]) < 0.5) p = [p0[0] + 1, p0[1]];
        return { p0, seg: { k: 'A', p, b: Math.tan(rr(-1.5, 1.5)) } };
      }
      return { p0, seg: { k: 'C', c1: [rr(-6, 6), rr(-6, 6)], c2: [rr(-6, 6), rr(-6, 6)], p: [rr(-5, 5), rr(-5, 5)] } };
    };
    const A = mk(ka);
    const B = mk(kb);
    const hits = I.segIntersections(A.p0, A.seg, B.p0, B.seg);
    hitsOk(A.p0, A.seg, B.p0, B.seg, hits);
    total += hits.length;
    const pa = sample((t) => S.segPoint(A.p0, A.seg, t), 500);
    const pb = sample((t) => S.segPoint(B.p0, B.seg, t), 500);
    for (const c of oracleCrossings(pa, pb)) {
      const near1 = hits.some((h) => Math.hypot(h.p[0] - c[0], h.p[1] - c[1]) < 0.02);
      assert.ok(near1, `missed crossing at ${c} (${ka}/${kb}) hits=${JSON.stringify(hits.map((h) => h.p))}`);
    }
    // symmetry
    const sw = I.segIntersections(B.p0, B.seg, A.p0, A.seg);
    assert.equal(sw.length, hits.length, `swap count ${ka}/${kb}`);
    // reversing a flips ta
    const ra = S.segReverse(A.p0, A.seg);
    const rh = I.segIntersections(A.seg.p, ra, B.p0, B.seg);
    assert.equal(rh.length, hits.length, `reverse count ${ka}/${kb}`);
    for (const h of hits) assert.ok(rh.some((g) => Math.abs(g.ta - (1 - h.ta)) < 1e-6 && Math.abs(g.tb - h.tb) < 1e-6), 'reversed parameters');
  }
  assert.ok(total > 60, `property test saw ${total} intersections`);
});

test('intersect: degenerate inputs (points, retracted handles, huge and tiny curves) do not blow up', () => {
  const point = { k: 'L', p: [1, 1] };
  assert.deepEqual(I.segIntersections([1, 1], point, [0, 0], { k: 'L', p: [2, 2] }).map((h) => h.tb), [0.5]);
  assert.deepEqual(I.segIntersections([0, 0], { k: 'L', p: [2, 2] }, [1, 1], point).map((h) => h.ta), [0.5]);
  assert.deepEqual(I.segIntersections([1, 1], point, [1, 1], point).length, 1);
  assert.deepEqual(I.segIntersections([1, 1], point, [5, 5], { k: 'L', p: [6, 6] }), []);
  const cubicPoint = { k: 'C', c1: [1, 1], c2: [1, 1], p: [1, 1] };
  assert.equal(I.segIntersections([1, 1], cubicPoint, [0, 0], { k: 'L', p: [2, 2] }).length, 1);
  // straight cubic against a crossing line
  const straight = { k: 'C', c1: [1, 0], c2: [2, 0], p: [3, 0] };
  let h = I.segIntersections([0, 0], straight, [1.5, -1], { k: 'L', p: [1.5, 1] });
  assert.equal(h.length, 1);
  near(h[0].ta, 0.5, 1e-9);
  // straight cubic overlapping a collinear line: terminates, ends of the overlap among the hits
  h = I.segIntersections([0, 0], straight, [1, 0], { k: 'L', p: [2, 0] });
  assert.ok(h.length >= 1 && h.length <= 6, `collinear overlap gives ${h.length} hits`);
  // huge curve, tiny curve
  const big = { k: 'C', c1: [1000, 0], c2: [1000, 1000], p: [0, 1000] };
  h = I.segIntersections([0, 0], big, [0, 500], { k: 'L', p: [2000, 500] });
  hitsOk([0, 0], big, [0, 500], { k: 'L', p: [2000, 500] }, h);
  assert.equal(h.length, 1);
  const tiny = { k: 'C', c1: [1e-4, 0], c2: [1e-4, 1e-4], p: [0, 1e-4] };
  h = I.segIntersections([0, 0], tiny, [0, 5e-5], { k: 'L', p: [1, 5e-5] });
  assert.equal(h.length, 1);
  // two nearly coincident cubics must finish fast
  const c1 = { k: 'C', c1: [1, 2], c2: [3, 2], p: [4, 0] };
  const c2 = { k: 'C', c1: [1, 2 + 1e-7], c2: [3, 2 + 1e-7], p: [4, 1e-7] };
  const t0 = Date.now();
  I.segIntersections([0, 0], c1, [0, 1e-7], c2);
  assert.ok(Date.now() - t0 < 3000, 'near-coincident cubics are bounded in time');
  // cusp
  const cusp = { k: 'C', c1: [2, 2], c2: [-1, 2], p: [1, 0] };
  h = I.segIntersections([0, 0], cusp, [-3, 1], { k: 'L', p: [3, 1] });
  hitsOk([0, 0], cusp, [-3, 1], { k: 'L', p: [3, 1] }, h);
  assert.ok(h.length >= 2);
});

test('intersect: cubic self intersection (loop) in closed form', () => {
  const p0 = [0, 0];
  const loop = { k: 'C', c1: [3, 3], c2: [-2, 3], p: [1, 0] };
  const r = I.cubicSelfIntersection(p0, loop);
  assert.equal(r.length, 1);
  const q1 = cubicAt(p0, loop, r[0].t1);
  const q2 = cubicAt(p0, loop, r[0].t2);
  nearPt(q1, q2, 1e-9);
  assert.ok(r[0].t1 > 0 && r[0].t2 < 1 && r[0].t1 < r[0].t2);
  // brute force: the loop's crossing found on a dense polyline
  const pts = sample((t) => cubicAt(p0, loop, t), 4000);
  let found = null;
  for (let i = 1; i < pts.length && !found; i++) {
    for (let j = i + 3; j < pts.length; j++) {
      const c = edgeCross(pts[i - 1], pts[i], pts[j - 1], pts[j]);
      if (c) {
        found = c;
        break;
      }
    }
  }
  nearPt(r[0].p, found, 2e-3);
  // no loop
  assert.deepEqual(I.cubicSelfIntersection([0, 0], { k: 'C', c1: [1, 2], c2: [3, 2], p: [4, 0] }), []);
  assert.deepEqual(I.cubicSelfIntersection([0, 0], { k: 'C', c1: [1, 0], c2: [2, 0], p: [3, 0] }), []);
  // random loop-free (convex-ish) cubics never report, random ones agree with brute force
  const rng = prng(9);
  const rr = rangeOf(rng);
  let loops = 0;
  for (let n = 0; n < 300; n++) {
    const c = { k: 'C', c1: [rr(-4, 4), rr(-4, 4)], c2: [rr(-4, 4), rr(-4, 4)], p: [rr(-4, 4), rr(-4, 4)] };
    const o = [rr(-4, 4), rr(-4, 4)];
    const res = I.cubicSelfIntersection(o, c);
    const poly = sample((t) => cubicAt(o, c, t), 1500);
    let bf = false;
    for (let i = 1; i < poly.length && !bf; i++) for (let j = i + 2; j < poly.length; j++) if (edgeCross(poly[i - 1], poly[i], poly[j - 1], poly[j])) { bf = true; break; }
    if (res.length) {
      loops++;
      nearPt(cubicAt(o, c, res[0].t1), cubicAt(o, c, res[0].t2), 1e-8);
    }
    if (bf) assert.equal(res.length, 1, 'brute force found a loop');
  }
  assert.ok(loops > 5);
});

const rectSub = (x, y, w, h) => P.polylineSubpath([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);
const circleSub = (c, r) => ({ closed: true, start: [c[0] + r, c[1]], segs: [{ k: 'A', p: [c[0] - r, c[1]], b: 1 }, { k: 'A', p: [c[0] + r, c[1]], b: 1 }] });

test('intersect: subpathIntersections - rectangle and circle, vertex hits reported once', () => {
  // a circle of radius 2.5 around the centre of a 4 x 4 square crosses each side twice: 8 crossings
  const sq = rectSub(-2, -2, 4, 4);
  const circ = circleSub([0, 0], 2.5);
  const h = I.subpathIntersections(sq, circ);
  assert.equal(h.length, 8);
  for (const x of h) {
    near(Math.hypot(x.p[0], x.p[1]), 2.5, 1e-9);
    assert.ok(Math.abs(Math.abs(x.p[0]) - 2) < 1e-9 || Math.abs(Math.abs(x.p[1]) - 2) < 1e-9);
  }
  // a circle through the square's corners: 4 vertex hits, each reported once
  const through = circleSub([0, 0], Math.SQRT2 * 2);
  const hv = I.subpathIntersections(sq, through);
  assert.equal(hv.length, 4);
  for (const x of hv) assert.equal(x.ta, 0, 'reported at the start of the following segment');
  // disjoint
  assert.deepEqual(I.subpathIntersections(sq, circleSub([20, 20], 1)), []);
  // sorted by (i, ta)
  for (let k = 1; k < h.length; k++) assert.ok(h[k].i > h[k - 1].i || (h[k].i === h[k - 1].i && h[k].ta >= h[k - 1].ta));
  // open subpath: a hit exactly at the end stays on the last segment with ta = 1
  const open = P.polylineSubpath([[0, 0], [2, 0]]);
  const crossing = P.polylineSubpath([[2, -1], [2, 1]]);
  const ho = I.subpathIntersections(open, crossing);
  assert.equal(ho.length, 1);
  assert.equal(ho[0].i, 0);
  assert.equal(ho[0].ta, 1);
  near(ho[0].tb, 0.5);
});

test('intersect: selfIntersections - bow tie, pentagram, loops, clean shapes, vertex touches', () => {
  const bow = P.polylineSubpath([[0, 0], [2, 2], [2, 0], [0, 2]], true);
  let h = I.selfIntersections(bow);
  assert.equal(h.length, 1);
  nearPt(h[0].p, [1, 1], 1e-9);
  assert.deepEqual([h[0].i, h[0].j], [0, 2]);
  // pentagram
  const star = [0, 2, 4, 1, 3].map((i) => [Math.cos(Math.PI / 2 + (i * 2 * Math.PI) / 5), Math.sin(Math.PI / 2 + (i * 2 * Math.PI) / 5)]);
  h = I.selfIntersections(P.polylineSubpath(star, true));
  assert.equal(h.length, 5);
  // a clean rectangle, a circle, a rounded shape
  assert.deepEqual(I.selfIntersections(rectSub(0, 0, 3, 2)), []);
  assert.deepEqual(I.selfIntersections(circleSub([0, 0], 1)), []);
  assert.deepEqual(I.selfIntersections(P.polylineSubpath([[0, 0], [1, 0], [1, 1], [0, 1]])), []);
  // a cubic with a loop inside one segment
  const loop = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [3, 3], c2: [-2, 3], p: [1, 0] }] };
  h = I.selfIntersections(loop);
  assert.equal(h.length, 1);
  assert.equal(h[0].i, 0);
  assert.equal(h[0].j, 0);
  assert.ok(h[0].ta < h[0].tb);
  // an open path whose end touches an earlier vertex: reported (not a shared joint)
  const touch = P.polylineSubpath([[0, 0], [2, 0], [2, 2], [0, 2], [0, 0], [-1, -1]]);
  h = I.selfIntersections(touch);
  assert.ok(h.length >= 1);
  // a simple closed curve made of two cubics reports nothing
  const eight = {
    closed: true,
    start: [0, 0],
    segs: [
      { k: 'C', c1: [2, 2], c2: [4, 2], p: [4, 0] },
      { k: 'C', c1: [4, -2], c2: [2, -2], p: [0, 0] },
    ],
  };
  assert.deepEqual(I.selfIntersections(eight), [], 'a simple closed curve');
  // frozen input
  I.selfIntersections(deepFreeze(JSON.parse(JSON.stringify(bow))));
});

test('intersect: self intersections of a closed path made of arcs and lines (stadium crossing itself)', () => {
  // two arcs that cross each other like a lens
  const lens = {
    closed: true,
    start: [0, 0],
    segs: [
      { k: 'A', p: [4, 0], b: -0.5 },
      { k: 'A', p: [0, 0], b: -0.5 },
    ],
  };
  assert.deepEqual(I.selfIntersections(lens), [], 'two arcs meeting only at the joints');
  const x = {
    closed: false,
    start: [0, 0],
    segs: [
      { k: 'A', p: [4, 0], b: -0.5 },
      { k: 'L', p: [4, 3] },
      { k: 'A', p: [1, -1], b: 0.4 },
    ],
  };
  const h = I.selfIntersections(x);
  for (const g of h) {
    const pa = S.segPoint(P.segStart(x, g.i), x.segs[g.i], g.ta);
    const pb = S.segPoint(P.segStart(x, g.j), x.segs[g.j], g.tb);
    nearPt(pa, pb, 1e-8);
  }
});
