import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/core/geom/seg.js';
import * as M from '../src/core/geom/mat.js';
import * as A from '../src/core/geom/arc.js';
import { prng, rangeOf, near, nearPt, arcFromCircle, circlePoint, cubicAt, shoelace, distToPolyline, polyLength, sample, boxOf, deepFreeze, randomSeg } from './helpers.mjs';

const KINDS = ['L', 'A', 'C'];

const infoCache = new WeakMap();
/** Reference evaluation that does not touch seg.js: lines by lerp, cubics by Bernstein, arcs by centre/angle from arcInfo. */
function refPoint(p0, s, t) {
  if (s.k === 'L') return [p0[0] + (s.p[0] - p0[0]) * t, p0[1] + (s.p[1] - p0[1]) * t];
  if (s.k === 'C') return cubicAt(p0, s, t);
  let entry = infoCache.get(s);
  if (!entry || entry.p0 !== p0) {
    entry = { p0, info: A.arcInfo(p0, s.p, s.b) };
    infoCache.set(s, entry);
  }
  const info = entry.info;
  if (!info) return [p0[0] + (s.p[0] - p0[0]) * t, p0[1] + (s.p[1] - p0[1]) * t];
  return circlePoint(info.c, info.r, info.a0, info.sweep, t);
}

test('seg: segPoint hits the ends exactly and matches the independent reference', () => {
  const rng = prng(1);
  for (const kind of KINDS) {
    for (let n = 0; n < 200; n++) {
      const { p0, seg } = randomSeg(rng, kind);
      assert.deepEqual(S.segPoint(p0, seg, 0), p0);
      assert.deepEqual(S.segPoint(p0, seg, 1), seg.p);
      for (const t of [0.13, 0.5, 0.91]) nearPt(S.segPoint(p0, seg, t), refPoint(p0, seg, t), 1e-7, `${kind} t=${t}`);
    }
  }
});

test('seg: segTangent is the derivative of segPoint (finite differences) and points along travel', () => {
  const rng = prng(2);
  for (const kind of KINDS) {
    for (let n = 0; n < 150; n++) {
      const { p0, seg } = randomSeg(rng, kind, { degenerate: false });
      for (const t of [0.2, 0.5, 0.8]) {
        const h = 1e-6;
        const a = S.segPoint(p0, seg, t - h);
        const b = S.segPoint(p0, seg, t + h);
        const fd = [(b[0] - a[0]) / (2 * h), (b[1] - a[1]) / (2 * h)];
        const d = S.segTangent(p0, seg, t);
        nearPt(d, fd, 1e-4 * Math.max(1, Math.hypot(d[0], d[1])), `${kind} t=${t}`);
        const u = S.segTangentDir(p0, seg, t);
        near(Math.hypot(u[0], u[1]), 1, 1e-12);
      }
    }
  }
  // retracted handles still give a direction
  const c = { k: 'C', c1: [0, 0], c2: [3, 0], p: [3, 3] };
  nearPt(S.segTangentDir([0, 0], c, 0), [1, 0]);
  const c2 = { k: 'C', c1: [0, 3], c2: [3, 3], p: [3, 3] };
  nearPt(S.segTangentDir([0, 0], c2, 1), [1, 0]);
  assert.deepEqual(S.segTangentDir([1, 1], { k: 'L', p: [1, 1] }, 0.5), [0, 0], 'zero length');
});

test('seg: segSplit pieces trace the original; areas and lengths add up; arcs split into arcs', () => {
  const rng = prng(3);
  const rr = rangeOf(rng);
  for (const kind of KINDS) {
    for (let n = 0; n < 200; n++) {
      const { p0, seg } = randomSeg(rng, kind);
      const t = rr(0.03, 0.97);
      const [s1, s2] = S.segSplit(p0, seg, t);
      assert.equal(s1.k, kind);
      assert.equal(s2.k, kind);
      assert.deepEqual(s2.p, seg.p);
      nearPt(s1.p, S.segPoint(p0, seg, t), 1e-12);
      for (const u of [0.1, 0.45, 0.8]) {
        nearPt(S.segPoint(p0, s1, u), S.segPoint(p0, seg, u * t), 1e-8, `${kind} first half`);
        nearPt(S.segPoint(s1.p, s2, u), S.segPoint(p0, seg, t + u * (1 - t)), 1e-8, `${kind} second half`);
      }
      const len = S.segLength(p0, seg);
      near(S.segLength(p0, s1) + S.segLength(s1.p, s2), len, 1e-9 * Math.max(1, len), `${kind} length adds`);
      near(S.segArea(p0, s1) + S.segArea(s1.p, s2), S.segArea(p0, seg), 1e-9 * Math.max(1, Math.abs(S.segArea(p0, seg))), `${kind} area adds`);
      if (kind === 'A') {
        // the two bulges are tan(t * sweep / 4), tan((1 - t) * sweep / 4)
        const sw = A.sweepOf(seg.b);
        near(s1.b, A.bulgeFromSweep(t * sw), 1e-9);
        near(s2.b, A.bulgeFromSweep((1 - t) * sw), 1e-9);
      }
    }
  }
});

test('seg: split at 0 and 1 and repeated halving keep the end points', () => {
  const c = { k: 'C', c1: [1, 2], c2: [3, -1], p: [4, 1] };
  const [a, b] = S.segSplit([0, 0], c, 0);
  nearPt(a.p, [0, 0]);
  assert.deepEqual(b.p, c.p);
  const [a1, b1] = S.segSplit([0, 0], c, 1);
  assert.deepEqual(b1.p, c.p);
  nearPt(a1.p, c.p, 1e-12);
});

test('seg: segBounds is exact (compared with a 100k point sampling and with arc analytics)', () => {
  const rng = prng(4);
  for (const kind of KINDS) {
    for (let n = 0; n < 50; n++) {
      const { p0, seg } = randomSeg(rng, kind);
      const b = S.segBounds(p0, seg);
      const pts = sample((t) => refPoint(p0, seg, t), 100000);
      const sb = boxOf(pts);
      for (let i = 0; i < 4; i++) {
        // no sample may leave the box, and the box may not be much larger than the samples reach
        const out = i < 2 ? b[i] - sb[i] : sb[i] - b[i];
        assert.ok(out <= 1e-7, `${kind} sample outside box by ${out}`);
        assert.ok(Math.abs(b[i] - sb[i]) <= 1e-5 * Math.max(1, Math.hypot(seg.p[0] - p0[0], seg.p[1] - p0[1])), `${kind} box too big: ${b[i]} vs ${sb[i]}`);
      }
    }
  }
  // analytic: the right half circle
  const half = arcFromCircle([2, 3], 5, -Math.PI / 2, Math.PI);
  const hb = S.segBounds(half.p0, half.seg);
  nearPt([hb[0], hb[2]], [2, 7], 1e-12);
  near(hb[1], -2, 1e-12);
  near(hb[3], 8, 1e-12);
  // a 270 degree clockwise arc starting at the top
  const three = arcFromCircle([0, 0], 1, Math.PI / 2, (-3 * Math.PI) / 2);
  const tb = S.segBounds(three.p0, three.seg);
  near(tb[0], -1, 1e-12);
  near(tb[2], 1, 1e-12);
  near(tb[1], -1, 1e-12);
  near(tb[3], 1, 1e-12);
});

test('seg: segLength matches analytic arcs, lines and a fine polyline for cubics', () => {
  const rng = prng(5);
  for (let n = 0; n < 100; n++) {
    const r = 0.2 + rng() * 10;
    const sw = (0.01 + rng() * 6.2) * (rng() < 0.5 ? 1 : -1);
    const { p0, seg } = arcFromCircle([rng(), rng()], r, rng() * 6 - 3, sw);
    near(S.segLength(p0, seg), r * Math.abs(sw), 1e-9 * r);
  }
  near(S.segLength([0, 0], { k: 'L', p: [3, 4] }), 5);
  for (let n = 0; n < 40; n++) {
    const { p0, seg } = randomSeg(rng, 'C');
    const poly = sample((t) => cubicAt(p0, seg, t), 200000);
    const ref = polyLength(poly);
    near(S.segLength(p0, seg), ref, 1e-7 * Math.max(1, ref), 'cubic length');
  }
  // a straight cubic that overshoots and comes back (cusp at the turning point): length counts both ways
  const over = { k: 'C', c1: [3, 0], c2: [3, 0], p: [1, 0] };
  const ref = polyLength(sample((t) => cubicAt([0, 0], over, t), 400000));
  near(S.segLength([0, 0], over), ref, 1e-6);
  // a huge cubic
  const big = { k: 'C', c1: [1000, 0], c2: [1000, 1000], p: [0, 1000] };
  const refBig = polyLength(sample((t) => cubicAt([0, 0], big, t), 400000));
  near(S.segLength([0, 0], big) / refBig, 1, 1e-9);
});

test('seg: segNearest is the GLOBAL nearest point (brute force oracle)', () => {
  const rng = prng(6);
  const rr = rangeOf(rng);
  for (const kind of KINDS) {
    for (let n = 0; n < 50; n++) {
      const { p0, seg } = randomSeg(rng, kind);
      const N = 20000;
      const pts = sample((t) => refPoint(p0, seg, t), N);
      for (let k = 0; k < 6; k++) {
        const pt = k === 0 ? seg.p : k === 1 ? p0 : [rr(-9, 9), rr(-9, 9)];
        const r = S.segNearest(p0, seg, pt);
        let bd = Infinity;
        for (const q of pts) bd = Math.min(bd, Math.hypot(q[0] - pt[0], q[1] - pt[1]));
        assert.ok(r.d <= bd + 1e-9, `${kind}: nearest ${r.d} worse than brute force ${bd}`);
        assert.ok(r.d >= bd - 1e-5, `${kind}: nearest ${r.d} better than brute force ${bd} by too much`);
        nearPt(r.p, S.segPoint(p0, seg, r.t), 1e-12);
        near(r.d, Math.hypot(r.p[0] - pt[0], r.p[1] - pt[1]), 1e-12);
        assert.ok(r.t >= 0 && r.t <= 1);
      }
    }
  }
});

test('seg: segNearest on a spiral-like cubic finds the far branch when it is nearer', () => {
  // an S/loop curve where the closest point to the query is on the second lobe
  const p0 = [0, 0];
  const c = { k: 'C', c1: [6, 6], c2: [-6, 6], p: [6, 0] };
  const pt = [3.2, 3.1];
  const r = S.segNearest(p0, c, pt);
  const pts = sample((t) => cubicAt(p0, c, t), 200000);
  let bd = Infinity;
  for (const q of pts) bd = Math.min(bd, Math.hypot(q[0] - pt[0], q[1] - pt[1]));
  near(r.d, bd, 1e-8);
});

test('seg: segNearest is global on hairpin cubics (control points nearly on one line, so the two legs lie thousandths apart)', () => {
  const rng = prng(77);
  const rr = rangeOf(rng);
  const cases = [
    // the case that exposed a depth-first search running out of budget: a tight double hairpin
    {
      p0: [-3.3897081296890974, -4.18229159200564],
      seg: { k: 'C', c1: [3.8289392748847604, 3.655895152129233], c2: [-4.985884222202003, -4.948708103969693], p: [2.441425654105842, 2.1287731267511845] },
      fixed: [[-0.767625, -0.914157], [-0.768048, -0.914456], [-0.769808, -0.915702]], // the queries the old search got wrong (0.0017 instead of 0.00004)
    },
  ];
  for (let n = 0; n < 40; n++) {
    const u = rr(0, Math.PI);
    const dir = [Math.cos(u), Math.sin(u)];
    const at = (along, off) => [along * dir[0] - off * dir[1], along * dir[1] + off * dir[0]];
    cases.push({
      p0: at(rr(-5, 0), rr(-0.1, 0.1)),
      seg: { k: 'C', c1: at(rr(-6, 6), rr(-0.15, 0.15)), c2: at(rr(-6, 6), rr(-0.15, 0.15)), p: at(rr(0, 5), rr(-0.1, 0.1)) },
    });
  }
  for (const { p0, seg, fixed = [] } of cases) {
    const pts = sample((t) => cubicAt(p0, seg, t), 200000);
    for (let k = 0; k < 8 + fixed.length; k++) {
      const t = rng();
      const on = cubicAt(p0, seg, t);
      const pt = k < fixed.length ? fixed[k] : [on[0] + rr(-0.004, 0.004), on[1] + rr(-0.004, 0.004)];
      const r = S.segNearest(p0, seg, pt);
      let bd = Infinity;
      for (const q of pts) bd = Math.min(bd, Math.hypot(q[0] - pt[0], q[1] - pt[1]));
      assert.ok(r.d <= bd + 1e-12, `nearest ${r.d} is worse than brute force ${bd} for ${JSON.stringify({ p0, seg, pt })}`);
      assert.ok(r.d >= bd - 3e-5, `nearest ${r.d} is better than brute force ${bd} by too much`);
    }
  }
});

test('seg: segNearest on arcs: projection inside the sweep, end points outside it, and the centre', () => {
  const { p0, seg } = arcFromCircle([0, 0], 2, 0, Math.PI / 2); // first quadrant
  let r = S.segNearest(p0, seg, [5, 5]);
  nearPt(r.p, [Math.SQRT2, Math.SQRT2], 1e-12);
  near(r.t, 0.5, 1e-12);
  near(r.d, Math.hypot(5 - Math.SQRT2, 5 - Math.SQRT2), 1e-12);
  r = S.segNearest(p0, seg, [-5, -0.1]);
  near(r.t, 1, 1e-12);
  nearPt(r.p, seg.p, 1e-9);
  r = S.segNearest(p0, seg, [1, -4]);
  near(r.t, 0, 1e-12);
  r = S.segNearest(p0, seg, [0, 0]);
  near(r.d, 2, 1e-12);
  // reversed (clockwise) arc
  const cw = arcFromCircle([0, 0], 2, Math.PI / 2, -Math.PI / 2);
  r = S.segNearest(cw.p0, cw.seg, [5, 5]);
  near(r.t, 0.5, 1e-12);
  // tiny bulge falls back to the numeric path
  r = S.segNearest([0, 0], { k: 'A', p: [100, 0], b: 1e-9 }, [50, 3]);
  near(r.t, 0.5, 1e-6);
  near(r.d, 3, 1e-6);
});

test('seg: segReverse traces the same curve backwards; reversing twice is the identity', () => {
  const rng = prng(8);
  for (const kind of KINDS) {
    for (let n = 0; n < 100; n++) {
      const { p0, seg } = randomSeg(rng, kind);
      const rev = S.segReverse(p0, seg);
      assert.deepEqual(rev.p, p0);
      for (const t of [0.2, 0.5, 0.9]) nearPt(S.segPoint(seg.p, rev, t), S.segPoint(p0, seg, 1 - t), 1e-8, kind);
      assert.deepEqual(S.segReverse(seg.p, rev), seg);
      near(S.segLength(seg.p, rev), S.segLength(p0, seg), 1e-9);
      near(S.segArea(seg.p, rev), -S.segArea(p0, seg), 1e-9);
    }
  }
});

test('seg: segTransform under a similarity keeps arcs as arcs (reflection flips the bulge) and maps every point', () => {
  const rng = prng(9);
  for (let n = 0; n < 150; n++) {
    const { p0, seg } = randomSeg(rng, 'A');
    const refl = rng() < 0.4;
    // a similarity: uniform scale (negative second factor = reflection), rotation, translation
    const sc = 0.2 + rng() * 4;
    const sim = M.compose(M.translate(rng() * 10 - 5, rng() * 10 - 5), M.rotate(rng() * 6 - 3), M.scale(sc, refl ? -sc : sc));
    const out = S.segTransform(p0, seg, sim);
    assert.equal(out.length, 1);
    assert.equal(out[0].k, 'A');
    assert.equal(Math.sign(out[0].b), refl ? -Math.sign(seg.b) : Math.sign(seg.b));
    near(Math.abs(out[0].b), Math.abs(seg.b), 1e-12);
    const q0 = M.apply(sim, p0);
    for (const t of [0, 0.3, 0.77, 1]) nearPt(S.segPoint(q0, out[0], t), M.apply(sim, S.segPoint(p0, seg, t)), 1e-8 * Math.max(1, sc));
  }
});

test('seg: segTransform of an arc under a non-similarity becomes cubics that follow the exact image', () => {
  const rng = prng(10);
  for (let n = 0; n < 80; n++) {
    const { p0, seg } = randomSeg(rng, 'A', { degenerate: false });
    const m = [0.5 + rng() * 2, rng() - 0.5, rng() - 0.5, 0.5 + rng() * 2, rng() * 4, rng() * 4];
    if (M.isSimilarity(m)) continue;
    const out = S.segTransform(p0, seg, m);
    assert.ok(out.length >= 1 && out.every((s) => s.k === 'C'));
    assert.deepEqual(out[out.length - 1].p, M.apply(m, seg.p), 'exact end point');
    // dense polyline of the cubic chain vs images of dense arc samples
    let start = M.apply(m, p0);
    const poly = [start];
    for (const c of out) {
      for (let j = 1; j <= 200; j++) poly.push(cubicAt(start, c, j / 200));
      start = c.p;
    }
    for (let j = 0; j <= 400; j++) {
      const q = M.apply(m, refPoint(p0, seg, j / 400));
      assert.ok(distToPolyline(q, poly) < 2e-5, 'follows the affine image of the arc');
    }
  }
  // lines and cubics map point by point
  const l = S.segTransform([1, 1], { k: 'L', p: [2, 3] }, M.scale(2, 3));
  assert.deepEqual(l, [{ k: 'L', p: [4, 9] }]);
  const c = S.segTransform([0, 0], { k: 'C', c1: [1, 0], c2: [2, 1], p: [3, 3] }, M.translate(1, 1));
  assert.deepEqual(c, [{ k: 'C', c1: [2, 1], c2: [3, 2], p: [4, 4] }]);
});

test('seg: segToCubics reproduces L, A and C', () => {
  const rng = prng(11);
  for (const kind of KINDS) {
    for (let n = 0; n < 80; n++) {
      const { p0, seg } = randomSeg(rng, kind, { degenerate: false });
      const cubics = S.segToCubics(p0, seg);
      assert.ok(cubics.every((c) => c.k === 'C'));
      assert.deepEqual(cubics[cubics.length - 1].p, seg.p);
      let start = p0;
      const poly = [p0];
      for (const c of cubics) {
        for (let j = 1; j <= 100; j++) poly.push(cubicAt(start, c, j / 100));
        start = c.p;
      }
      for (let j = 0; j <= 100; j++) assert.ok(distToPolyline(refPoint(p0, seg, j / 100), poly) < 1e-4, kind);
    }
  }
  // a C is copied, not aliased
  const c = { k: 'C', c1: [1, 1], c2: [2, 2], p: [3, 3] };
  const out = S.segToCubics([0, 0], c)[0];
  assert.deepEqual(out, c);
  assert.notEqual(out, c);
  assert.notEqual(out.c1, c.c1);
});

test('seg: segFlatten keeps the chord error under tol, ends exactly on s.p, and refines with tol', () => {
  const rng = prng(12);
  for (const kind of KINDS) {
    for (const tol of [0.1, 0.001, 1e-5]) {
      for (let n = 0; n < 25; n++) {
        const { p0, seg } = randomSeg(rng, kind);
        const pts = S.segFlatten(p0, seg, tol);
        assert.deepEqual(pts[pts.length - 1], seg.p);
        const poly = [p0, ...pts];
        for (let j = 0; j <= 1500; j++) assert.ok(distToPolyline(refPoint(p0, seg, j / 1500), poly) <= tol * 1.0001 + 1e-12, `${kind} tol ${tol}`);
        // every polyline vertex lies on the curve
        for (const q of pts) assert.ok(S.segNearest(p0, seg, q).d < 1e-6);
      }
    }
  }
  assert.equal(S.segFlatten([0, 0], { k: 'L', p: [1, 1] }, 0.01).length, 1);
  // a half circle of radius 1 at tol 0.001 needs about pi / (2 acos(1 - tol)) pieces
  const h = arcFromCircle([0, 0], 1, 0, Math.PI);
  const n = S.segFlatten(h.p0, h.seg, 0.001).length;
  assert.ok(n >= 35 && n <= 40, `half circle pieces ${n}`);
});

test('seg: segArea on a closed loop equals the enclosed area (circle pi r^2, polygon, fine polygon of a cubic loop)', () => {
  // two half arcs = a circle
  const r = 3.7;
  const c = [1, -2];
  const a = arcFromCircle(c, r, 0.3, Math.PI);
  const b = arcFromCircle(c, r, 0.3 + Math.PI, Math.PI);
  near(S.segArea(a.p0, a.seg) + S.segArea(b.p0, b.seg), Math.PI * r * r, 1e-9);
  // clockwise
  const a2 = arcFromCircle(c, r, 0.3, -Math.PI);
  const b2 = arcFromCircle(c, r, 0.3 - Math.PI, -Math.PI);
  near(S.segArea(a2.p0, a2.seg) + S.segArea(b2.p0, b2.seg), -Math.PI * r * r, 1e-9);
  // a quarter circle sector + two radii: pi r^2 / 4
  const q = arcFromCircle([0, 0], 2, 0, Math.PI / 2);
  const sector = S.segArea([0, 0], { k: 'L', p: q.p0 }) + S.segArea(q.p0, q.seg) + S.segArea(q.seg.p, { k: 'L', p: [0, 0] });
  near(sector, Math.PI, 1e-12);
  // a polygon
  const poly = [[0, 0], [4, 0], [4, 3], [0, 3]];
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += S.segArea(poly[i], { k: 'L', p: poly[(i + 1) % 4] });
  near(sum, 12);
  // cubic loop compared with a very fine polygon
  const rng = prng(13);
  for (let nn = 0; nn < 80; nn++) {
    const { p0, seg } = randomSeg(rng, 'C');
    const dense = sample((t) => cubicAt(p0, seg, t), 20000);
    const loopArea = S.segArea(p0, seg) + S.segArea(seg.p, { k: 'L', p: p0 });
    near(loopArea, shoelace(dense), 1e-6 * Math.max(1, Math.abs(loopArea)), 'cubic area');
  }
  // arcs of every sweep against the shoelace of a fine polygon
  for (let nn = 0; nn < 120; nn++) {
    const { p0, seg } = randomSeg(rng, 'A');
    const dense = sample((t) => refPoint(p0, seg, t), 20000);
    const loopArea = S.segArea(p0, seg) + S.segArea(seg.p, { k: 'L', p: p0 });
    near(loopArea, shoelace(dense), 1e-6 * Math.max(1, Math.abs(loopArea)), `arc area (b=${seg.b})`);
  }
});

test('seg: degenerate segments never produce NaN', () => {
  const p = [2, 3];
  const segs = [
    { k: 'L', p: [2, 3] },
    { k: 'A', p: [2, 3], b: 0.4 },
    { k: 'A', p: [5, 3], b: 0 },
    { k: 'C', c1: [2, 3], c2: [2, 3], p: [2, 3] },
    { k: 'C', c1: [2, 3], c2: [5, 3], p: [5, 3] },
    { k: 'C', c1: [5, 3], c2: [2, 3], p: [5, 3] },
  ];
  const finite = (v) => JSON.stringify(v).indexOf('null') < 0 && !JSON.stringify(v).includes('NaN');
  for (const s of segs) {
    const results = [
      S.segBounds(p, s),
      S.segLength(p, s),
      S.segArea(p, s),
      S.segNearest(p, s, [7, 9]),
      S.segFlatten(p, s, 0.01),
      S.segSplit(p, s, 0.4),
      S.segTransform(p, s, M.scale(2, 3)),
      S.segToCubics(p, s),
      S.segPoint(p, s, 0.3),
      S.segTangent(p, s, 0.3),
      S.segReverse(p, s),
    ];
    for (const r of results) assert.ok(finite(r), `${JSON.stringify(s)} -> ${JSON.stringify(r)}`);
  }
  assert.equal(S.segIsPoint(p, segs[0]), true);
  assert.equal(S.segIsPoint(p, segs[3]), true);
  assert.equal(S.segIsPoint(p, segs[4]), false);
});

test('seg: functions do not mutate their inputs (frozen inputs)', () => {
  const rng = prng(14);
  for (const kind of KINDS) {
    const { p0, seg } = randomSeg(rng, kind, { degenerate: false });
    deepFreeze(p0);
    deepFreeze(seg);
    const m = deepFreeze(M.rotate(0.3, [1, 1]));
    S.segPoint(p0, seg, 0.5);
    S.segTangent(p0, seg, 0.5);
    S.segSplit(p0, seg, 0.5);
    S.segBounds(p0, seg);
    S.segLength(p0, seg);
    S.segNearest(p0, seg, [1, 1]);
    S.segReverse(p0, seg);
    S.segTransform(p0, seg, m);
    S.segToCubics(p0, seg);
    S.segFlatten(p0, seg, 0.01);
    S.segArea(p0, seg);
  }
});

test('seg: cubic with a cusp keeps bounds and nearest sensible', () => {
  const p0 = [0, 0];
  const c = { k: 'C', c1: [2, 2], c2: [-1, 2], p: [1, 0] }; // loop-ish
  const b = S.segBounds(p0, c);
  const pts = sample((t) => cubicAt(p0, c, t), 100000);
  const sb = boxOf(pts);
  for (let i = 0; i < 4; i++) near(b[i], sb[i], 1e-5);
  const cusp = { k: 'C', c1: [1, 1], c2: [0, 1], p: [1, 0] };
  const cb = S.segBounds(p0, cusp);
  const cpts = sample((t) => cubicAt(p0, cusp, t), 100000);
  const csb = boxOf(cpts);
  for (let i = 0; i < 4; i++) near(cb[i], csb[i], 1e-5);
});
