import test from 'node:test';
import assert from 'node:assert/strict';
import { recognizeArcs, fitCircle } from '../src/core/geom/arcfit.js';
import * as A from '../src/core/geom/arc.js';
import * as S from '../src/core/geom/seg.js';
import * as P from '../src/core/geom/path.js';
import { prng, rangeOf, near, nearPt, deepFreeze, clone } from './helpers.mjs';

const KAPPA = 0.5522847498307936;

/** Samples every segment of a subpath: the list of segment start points is rebuilt independently of the code under test. */
function starts(sp) {
  const out = [sp.start];
  for (const s of sp.segs) out.push(s.p);
  return out;
}

/** One-way deviation: the largest distance from n sample points of each segment of `from` to the subpath `to`. */
function oneWay(from, to, n = 60) {
  const fs = starts(from);
  const ts = starts(to);
  let worst = 0;
  for (let i = 0; i < from.segs.length; i++) {
    for (let j = 0; j <= n; j++) {
      const q = S.segPoint(fs[i], from.segs[i], j / n);
      let best = Infinity;
      for (let k = 0; k < to.segs.length; k++) best = Math.min(best, S.segNearest(ts[k], to.segs[k], q).d);
      worst = Math.max(worst, best);
    }
  }
  return worst;
}

const twoWay = (a, b, n) => Math.max(oneWay(a, b, n), oneWay(b, a, n));

/** Open subpath from an arc given by centre / radius / start angle / sweep, as cubics of at most maxSweep each. */
function arcAsCubics(c, r, a0, sweep, maxSweep) {
  const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
  const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
  return { sp: { closed: false, start: p0, segs: A.arcToCubics(p0, p1, Math.tan(sweep / 4), maxSweep) }, p0, p1 };
}

/** A circle as four classic kappa cubics, starting at angle a0, counter-clockwise or clockwise. */
function kappaCircle(c, r, a0, ccw = true) {
  const dir = ccw ? 1 : -1;
  const at = (a, rad = r) => [c[0] + rad * Math.cos(a), c[1] + rad * Math.sin(a)];
  const segs = [];
  for (let q = 0; q < 4; q++) {
    const t0 = a0 + dir * q * (Math.PI / 2);
    const t1 = t0 + dir * (Math.PI / 2);
    const p0 = at(t0);
    const p1 = at(t1);
    // handles are tangent to the circle: length KAPPA * r
    const h0 = [-Math.sin(t0) * dir * KAPPA * r, Math.cos(t0) * dir * KAPPA * r];
    const h1 = [-Math.sin(t1) * dir * KAPPA * r, Math.cos(t1) * dir * KAPPA * r];
    segs.push({ k: 'C', c1: [p0[0] + h0[0], p0[1] + h0[1]], c2: [p1[0] - h1[0], p1[1] - h1[1]], p: q === 3 ? at(a0) : p1 });
  }
  return { closed: true, start: at(a0), segs };
}

test('fitCircle: exact circles are found to 1e-9 from any arc of points; noisy points to the noise level', () => {
  const rng = prng(11);
  const rr = rangeOf(rng);
  for (let n = 0; n < 60; n++) {
    const c = [rr(-20, 20), rr(-20, 20)];
    const r = rr(0.05, 40);
    const a0 = rr(-3, 3);
    const span = rr(0.4, 6.2);
    const pts = [];
    for (let i = 0; i < 25; i++) pts.push([c[0] + r * Math.cos(a0 + (span * i) / 24), c[1] + r * Math.sin(a0 + (span * i) / 24)]);
    const f = fitCircle(pts);
    assert.ok(f);
    nearPt(f.c, c, 1e-7 * Math.max(1, r) * 10, 'centre');
    near(f.r, r, 1e-7 * Math.max(1, r) * 10, 'radius');
    assert.ok(f.max < 1e-7 * Math.max(1, r));
    // noise
    const noisy = pts.map((p) => [p[0] + rr(-1, 1) * 0.001 * r, p[1] + rr(-1, 1) * 0.001 * r]);
    const g = fitCircle(noisy);
    assert.ok(g);
    near(g.r, r, 0.05 * r + 1e-6, 'noisy radius');
    assert.ok(g.max < 0.003 * r + 1e-9);
  }
  assert.equal(fitCircle([[0, 0], [1, 1]]), null);
  assert.equal(fitCircle([[0, 0], [1, 1], [2, 2], [3, 3]]), null, 'collinear');
  assert.equal(fitCircle([]), null);
});

test('arcfit: arcToCubics output comes back as the arc it came from (property test, both directions, every sweep)', () => {
  const rng = prng(31);
  const rr = rangeOf(rng);
  for (let n = 0; n < 200; n++) {
    const c = [rr(-30, 30), rr(-30, 30)];
    const r = rr(0.1, 60);
    const a0 = rr(-3.1, 3.1);
    const sweep = (rr(0.15, 6.2)) * (rng() < 0.5 ? 1 : -1);
    const maxSweep = [Math.PI / 6, Math.PI / 4, Math.PI / 2][n % 3];
    const { sp, p0, p1 } = arcAsCubics(c, r, a0, sweep, maxSweep);
    // the cubic approximation of a piece deviates from the circle by < 2.7e-4 * r (90 degrees) so allow that and a bit more
    const tol = 4e-4 * r + 1e-6;
    const out = recognizeArcs(sp, tol);
    assert.equal(out.closed, false);
    assert.equal(out.segs.length, 1, `one arc (r=${r}, sweep=${sweep}, maxSweep=${maxSweep}, pieces=${sp.segs.length})`);
    assert.equal(out.segs[0].k, 'A');
    assert.deepEqual(out.start, p0);
    assert.deepEqual(out.segs[0].p, p1);
    const info = A.arcInfo(p0, p1, out.segs[0].b);
    assert.ok(info);
    const slack = maxSweep === Math.PI / 2 ? 6e-4 : 1e-5;
    nearPt(info.c, c, slack * r + 1e-9, 'centre');
    near(info.r, r, slack * r + 1e-9, 'radius');
    near(info.sweep, sweep, slack * 4, 'sweep');
    assert.ok(twoWay(sp, out, 30) <= tol + 1e-9);
  }
});

test('arcfit: the default 30 degree pieces are recognised to the last digit (bulge to 1e-6, ends exact)', () => {
  const p0 = [1, 2];
  const p1 = [5, 3];
  const b = 0.37;
  const sp = { closed: false, start: p0, segs: A.arcToCubics(p0, p1, b) };
  assert.ok(sp.segs.length >= 2);
  const out = recognizeArcs(sp, 0.001);
  assert.equal(out.segs.length, 1);
  assert.deepEqual(out.segs[0].p, p1);
  near(out.segs[0].b, b, 1e-6);
  // the other way round
  const rev = { closed: false, start: p1, segs: A.arcToCubics(p1, p0, -b) };
  const o2 = recognizeArcs(rev, 0.001);
  assert.equal(o2.segs.length, 1);
  near(o2.segs[0].b, -b, 1e-6);
});

test('arcfit: the classic four-cubic circle becomes two half arcs on one circle (circleOf works), any start, either direction', () => {
  const rng = prng(5);
  const rr = rangeOf(rng);
  for (let n = 0; n < 40; n++) {
    const c = [rr(-10, 10), rr(-10, 10)];
    const r = rr(0.2, 3.2); // 2.7e-4 * r stays under tol 0.001
    const a0 = rr(-3.1, 3.1);
    const ccw = n % 2 === 0;
    const sp = kappaCircle(c, r, a0, ccw);
    const out = recognizeArcs(sp, 0.001);
    assert.equal(out.closed, true);
    assert.equal(out.segs.length, 2, `two halves (r=${r})`);
    assert.ok(out.segs.every((s) => s.k === 'A' && s.b === (ccw ? 1 : -1)), 'exact half arcs, sign = direction');
    assert.deepEqual(out.start, sp.start);
    assert.deepEqual(out.segs[1].p, out.start, 'closed exactly');
    const circ = P.circleOf(out);
    assert.ok(circ, 'circleOf');
    nearPt(circ.c, c, 1e-3);
    near(circ.r, r, 1e-3);
    assert.ok(twoWay(sp, out, 40) <= 0.001 + 1e-9);
    assert.ok(Math.abs(P.subpathArea(out)) > 0);
    assert.equal(Math.sign(P.subpathArea(out)), ccw ? 1 : -1);
  }
});

test('arcfit: a classic circle too big for tol stays cubic, and is recognised once tol allows its 2.7e-4 * r error', () => {
  const sp = kappaCircle([0, 0], 10, 0.3, true);
  const tight = recognizeArcs(sp, 0.001);
  assert.deepEqual(tight, sp, 'unchanged');
  const loose = recognizeArcs(sp, 0.01);
  assert.equal(loose.segs.length, 2);
  assert.ok(P.circleOf(loose));
  assert.ok(twoWay(sp, loose, 40) <= 0.01);
});

test('arcfit: small and huge circles', () => {
  for (const r of [0.012, 0.05, 1, 250, 4000]) {
    const sp = { closed: true, start: [r, 0], segs: [] };
    const halves = [
      { k: 'A', p: [-r, 0], b: 1 },
      { k: 'A', p: [r, 0], b: 1 },
    ];
    let st = sp.start;
    for (const h of halves) {
      sp.segs.push(...A.arcToCubics(st, h.p, h.b));
      st = h.p;
    }
    assert.equal(sp.segs.length, 12);
    const out = recognizeArcs(sp, Math.max(1e-4, 1e-6 * r));
    assert.equal(out.segs.length, 2, `r=${r}`);
    near(P.circleOf(out).r, r, 1e-5 * r + 1e-9);
  }
});

test('arcfit: a rounded rectangle written with cubic corners gets true corner arcs; the lines stay lines', () => {
  const w = 6;
  const h = 4;
  const rad = 0.75;
  const k = KAPPA * rad;
  const sp = {
    closed: true,
    start: [rad, 0],
    segs: [
      { k: 'L', p: [w - rad, 0] },
      { k: 'C', c1: [w - rad + k, 0], c2: [w, rad - k], p: [w, rad] },
      { k: 'L', p: [w, h - rad] },
      { k: 'C', c1: [w, h - rad + k], c2: [w - rad + k, h], p: [w - rad, h] },
      { k: 'L', p: [rad, h] },
      { k: 'C', c1: [rad - k, h], c2: [0, h - rad + k], p: [0, h - rad] },
      { k: 'L', p: [0, rad] },
      { k: 'C', c1: [0, rad - k], c2: [rad - k, 0], p: [rad, 0] },
    ],
  };
  const out = recognizeArcs(sp, 0.001);
  assert.deepEqual(
    out.segs.map((s) => s.k),
    ['L', 'A', 'L', 'A', 'L', 'A', 'L', 'A'],
  );
  for (const [i, s] of out.segs.entries()) {
    assert.deepEqual(s.p, sp.segs[i].p, 'same end points');
    if (s.k === 'A') near(s.b, Math.tan(Math.PI / 8), 2e-4);
  }
  // the exact area of a rounded rectangle: w*h - (4 - pi) * rad^2
  near(P.subpathArea(out), w * h - (4 - Math.PI) * rad * rad, 1e-12);
});

test('arcfit: adjacent arcs of the same circle merge; arcs of other circles, opposite direction or with a corner do not', () => {
  const c = [3, -2];
  const r = 2.5;
  const at = (a) => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
  const quarter = (a) => ({ k: 'A', p: at(a + Math.PI / 2), b: Math.tan(Math.PI / 8) });
  // three quarters -> one 270 degree arc
  let sp = { closed: false, start: at(0.4), segs: [quarter(0.4), quarter(0.4 + Math.PI / 2), quarter(0.4 + Math.PI)] };
  let out = recognizeArcs(sp, 1e-6);
  assert.equal(out.segs.length, 1);
  near(A.sweepOf(out.segs[0].b), 1.5 * Math.PI, 1e-9);
  assert.deepEqual(out.segs[0].p, sp.segs[2].p);
  // four quarters, open (almost a full turn is not representable as one segment: stays at least two arcs)
  sp = { closed: false, start: at(0.4), segs: [0, 1, 2, 3].map((q) => quarter(0.4 + (q * Math.PI) / 2)) };
  sp.segs[3].p = at(0.4 + 2 * Math.PI);
  out = recognizeArcs(sp, 1e-6);
  assert.ok(out.segs.length >= 2 && out.segs.every((s) => s.k === 'A'));
  assert.ok(out.segs.every((s) => Math.abs(A.sweepOf(s.b)) < 2 * Math.PI));
  near(out.segs.reduce((a, s) => a + A.sweepOf(s.b), 0), 2 * Math.PI, 1e-9);
  // closed four quarters: one circle, two halves
  const closed = { closed: true, start: at(0.4), segs: sp.segs.map((s) => ({ ...s, p: [...s.p] })) };
  closed.segs[3].p = [...closed.start];
  out = recognizeArcs(closed, 1e-6);
  assert.equal(out.segs.length, 2);
  assert.ok(out.segs.every((s) => s.b === 1));
  // idempotent: two halves stay two halves with the same numbers
  assert.deepEqual(recognizeArcs(out, 1e-6), out);
  // a different centre (0.05 off) does not merge
  const q1 = quarter(0);
  const shifted = { k: 'A', p: [q1.p[0] + 1.2, q1.p[1] + 1.2], b: q1.b };
  out = recognizeArcs({ closed: false, start: at(0), segs: [q1, shifted] }, 0.001);
  assert.equal(out.segs.length, 2);
  // opposite direction does not merge
  out = recognizeArcs({ closed: false, start: at(0), segs: [q1, { k: 'A', p: at(0), b: -q1.b }] }, 0.001);
  assert.equal(out.segs.length, 2);
  assert.deepEqual(out.segs[1].p, at(0));
  // an S-curve of two equal-radius arcs does not merge
  const s1 = { k: 'A', p: [1, 1], b: Math.tan(Math.PI / 8) };
  const s2 = { k: 'A', p: [2, 0], b: -Math.tan(Math.PI / 8) };
  out = recognizeArcs({ closed: false, start: [0, 0], segs: [s1, s2] }, 0.001);
  assert.deepEqual(out.segs, [s1, s2]);
  // the same circle but with a line between: still three segments
  const l = { k: 'L', p: [q1.p[0] + 1, q1.p[1]] };
  out = recognizeArcs({ closed: false, start: at(0), segs: [q1, l] }, 0.001);
  assert.equal(out.segs.length, 2);
});

test('arcfit: collinear consecutive lines merge (same direction, within tol, never across a reversal or a corner)', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 0] }, { k: 'L', p: [2.5, 0.0004] }, { k: 'L', p: [4, 0] }, { k: 'L', p: [4, 3] }, { k: 'L', p: [4, 5] }] };
  let out = recognizeArcs(sp, 0.001);
  assert.deepEqual(out.segs, [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 5] }]);
  // beyond tol: kept
  out = recognizeArcs(sp, 0.0001);
  assert.equal(out.segs.length, 4);
  assert.deepEqual(out.segs[0], { k: 'L', p: [1, 0] });
  // spike: goes out and comes back along itself
  const spike = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [3, 0] }, { k: 'L', p: [1, 0] }] };
  assert.deepEqual(recognizeArcs(spike, 0.001).segs, spike.segs);
  // a straight but sloped chain is one line
  const sloped = { closed: false, start: [0, 0], segs: [] };
  for (let i = 1; i <= 10; i++) sloped.segs.push({ k: 'L', p: [i, i * 0.0006] });
  out = recognizeArcs(sloped, 0.001);
  assert.deepEqual(out.segs, [{ k: 'L', p: sloped.segs[9].p }], 'ends exactly on the last input vertex');
  // slowly bending chain: every vertex is near its neighbours' chord but the chord to the far end is not
  const drift = { closed: false, start: [0, 0], segs: [] };
  for (let i = 1; i <= 10; i++) drift.segs.push({ k: 'L', p: [i, 0.0003 * i * i] });
  out = recognizeArcs(drift, 0.001);
  assert.ok(out.segs.length >= 2 && out.segs.length < 10, `${out.segs.length} lines`);
  assert.ok(oneWay(drift, out, 4) <= 0.001 + 1e-9 && oneWay(out, drift, 4) <= 0.001 + 1e-9);
  // closed polygon with extra vertices on its edges: the start vertex stays, the closing segment still ends there
  const sq = {
    closed: true,
    start: [0, 0],
    segs: [{ k: 'L', p: [2, 0] }, { k: 'L', p: [4, 0] }, { k: 'L', p: [4, 2] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 4] }, { k: 'L', p: [0, 2] }, { k: 'L', p: [0, 0] }],
  };
  out = recognizeArcs(sq, 0.001);
  assert.deepEqual(out.segs, [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 4] }, { k: 'L', p: [0, 0] }]);
  assert.equal(out.start[0], 0);
});

test('arcfit: everything that is not a circle piece or a collinear run is returned unchanged (random mixed paths)', () => {
  const rng = prng(77);
  const rr = rangeOf(rng);
  for (let n = 0; n < 60; n++) {
    const sp = { closed: n % 2 === 0, start: [rr(-5, 5), rr(-5, 5)], segs: [] };
    const len = 1 + Math.floor(rng() * 8);
    for (let i = 0; i < len; i++) {
      const p = i === len - 1 && sp.closed ? sp.start : [rr(-5, 5), rr(-5, 5)];
      const kind = rng();
      if (kind < 0.35) sp.segs.push({ k: 'L', p });
      else if (kind < 0.55) sp.segs.push({ k: 'A', p, b: rr(0.05, 1.5) * (rng() < 0.5 ? 1 : -1) });
      else sp.segs.push({ k: 'C', c1: [rr(-6, 6), rr(-6, 6)], c2: [rr(-6, 6), rr(-6, 6)], p });
    }
    deepFreeze(sp);
    const out = recognizeArcs(sp, 0.001);
    assert.deepEqual(out, clone(sp));
    assert.notEqual(out, sp);
    for (let i = 0; i < out.segs.length; i++) assert.notEqual(out.segs[i].p, sp.segs[i].p, 'no shared arrays');
    assert.notEqual(out.start, sp.start);
  }
});

test('arcfit: head / tail of an open subpath survive; an empty subpath is fine', () => {
  const r = 2;
  const arc = arcAsCubics([0, 0], r, 0, 1.2, Math.PI / 6);
  const sp = { ...arc.sp, head: [-1, -1], tail: [9, 9] };
  const out = recognizeArcs(sp, 0.001);
  assert.deepEqual(out.head, [-1, -1]);
  assert.deepEqual(out.tail, [9, 9]);
  assert.notEqual(out.head, sp.head);
  const empty = recognizeArcs({ closed: false, start: [3, 4], segs: [] }, 0.001);
  assert.deepEqual(empty, { closed: false, start: [3, 4], segs: [] });
});

test('arcfit: ellipses, S-curves and cubics that are off a circle by more than tol stay cubics (unchanged)', () => {
  // an ellipse (rx 4, ry 2) as four cubics
  const rx = 4;
  const ry = 2;
  const k = KAPPA;
  const ellipse = {
    closed: true,
    start: [rx, 0],
    segs: [
      { k: 'C', c1: [rx, k * ry], c2: [k * rx, ry], p: [0, ry] },
      { k: 'C', c1: [-k * rx, ry], c2: [-rx, k * ry], p: [-rx, 0] },
      { k: 'C', c1: [-rx, -k * ry], c2: [-k * rx, -ry], p: [0, -ry] },
      { k: 'C', c1: [k * rx, -ry], c2: [rx, -k * ry], p: [rx, 0] },
    ],
  };
  assert.deepEqual(recognizeArcs(ellipse, 0.001), ellipse);
  // an S curve and a cubic loop
  const s = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [2, 3], c2: [4, -3], p: [6, 0] }] };
  assert.deepEqual(recognizeArcs(s, 0.001), s);
  const loop = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [4, 4], c2: [-3, 4], p: [1, 0] }] };
  assert.deepEqual(recognizeArcs(loop, 0.001), loop);
  // quarter circle with the handles pulled out by 5 percent: 0.05 * r off the circle, far more than tol
  const r = 2;
  const pulled = { closed: false, start: [r, 0], segs: [{ k: 'C', c1: [r, KAPPA * r * 1.05], c2: [KAPPA * r * 1.05, r], p: [0, r] }] };
  assert.deepEqual(recognizeArcs(pulled, 0.001), pulled);
  // a circle whose last quarter is replaced by an off-circle cubic: the first three quarters still become arcs, the rest stays
  const cir = kappaCircle([0, 0], 2, 0, true);
  const tweaked = clone(cir);
  tweaked.segs[3].c1 = [tweaked.segs[3].c1[0] + 0.05, tweaked.segs[3].c1[1]];
  const out = recognizeArcs(tweaked, 0.001);
  assert.deepEqual(out.segs.map((x) => x.k), ['A', 'C']);
  assert.deepEqual(out.segs[1], tweaked.segs[3]);
  near(A.sweepOf(out.segs[0].b), 1.5 * Math.PI, 1e-3);
  // The threshold itself: find by brute force the smallest worst-case distance m of ANY arc through the end points to the
  // cubic (scan of the bulge), then tol = 1.3 m must recognise it and tol = 0.7 m must not.
  const rng = prng(404);
  const rr = rangeOf(rng);
  for (let n = 0; n < 12; n++) {
    const q = {
      closed: false,
      start: [r, 0],
      segs: [{ k: 'C', c1: [r + rr(-0.05, 0.05), KAPPA * r + rr(-0.05, 0.05)], c2: [KAPPA * r + rr(-0.05, 0.05), r + rr(-0.05, 0.05)], p: [0, r] }],
    };
    const cubicPts = [];
    for (let j = 0; j <= 300; j++) cubicPts.push(S.segPoint(q.start, q.segs[0], j / 300));
    const worst = (b) => {
      const seg = { k: 'A', p: [0, r], b };
      let m = 0;
      for (const pt of cubicPts) m = Math.max(m, S.segNearest(q.start, seg, pt).d);
      return m;
    };
    let lo = 0.05;
    let hi = 0.9;
    let mStar = Infinity;
    for (let round = 0; round < 3; round++) {
      let best = Infinity;
      let bestB = lo;
      for (let j = 0; j <= 120; j++) {
        const b = lo + ((hi - lo) * j) / 120;
        const w = worst(b);
        if (w < best) {
          best = w;
          bestB = b;
        }
      }
      const span = (hi - lo) / 120;
      lo = bestB - 2 * span;
      hi = bestB + 2 * span;
      mStar = best;
    }
    assert.ok(mStar > 1e-4, `the perturbed piece is not a circle (m* ${mStar})`);
    assert.equal(recognizeArcs(q, mStar * 1.3).segs[0].k, 'A', `m*=${mStar}: 1.3 m* recognises`);
    assert.equal(recognizeArcs(q, mStar * 0.7).segs[0].k, 'C', `m*=${mStar}: 0.7 m* does not`);
  }
});

test('arcfit: a cubic piece that is only straight within tol is not turned into an arc', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 0.0003], c2: [2, 0.0003], p: [3, 0] }] };
  assert.deepEqual(recognizeArcs(sp, 0.001), sp);
});

test('arcfit: noisy circle pieces (control points off by 2e-4) are still recognised within tol', () => {
  const rng = prng(9);
  const rr = rangeOf(rng);
  for (let n = 0; n < 40; n++) {
    const r = rr(1, 8);
    const arc = arcAsCubics([rr(-3, 3), rr(-3, 3)], r, rr(-3, 3), rr(1.0, 4.5) * (rng() < 0.5 ? 1 : -1), Math.PI / 6);
    const sp = clone(arc.sp);
    for (const s of sp.segs) {
      s.c1 = [s.c1[0] + rr(-2e-4, 2e-4), s.c1[1] + rr(-2e-4, 2e-4)];
      s.c2 = [s.c2[0] + rr(-2e-4, 2e-4), s.c2[1] + rr(-2e-4, 2e-4)];
    }
    const out = recognizeArcs(sp, 0.001);
    assert.equal(out.segs.length, 1, `one arc (r=${r})`);
    assert.ok(twoWay(sp, out, 30) <= 0.001 + 1e-9);
  }
});

test('arcfit: output stays within tol of the input for mixed paths of arcs, cubic arcs, lines and corners (property test)', () => {
  const rng = prng(101);
  const rr = rangeOf(rng);
  for (let n = 0; n < 40; n++) {
    const segs = [];
    let cur = [rr(-5, 5), rr(-5, 5)];
    const start = cur;
    const parts = 2 + Math.floor(rng() * 6);
    for (let i = 0; i < parts; i++) {
      const kind = rng();
      if (kind < 0.3) {
        const p = [cur[0] + rr(-4, 4), cur[1] + rr(-4, 4)];
        segs.push({ k: 'L', p });
        cur = p;
      } else if (kind < 0.8) {
        const p = [cur[0] + rr(-4, 4), cur[1] + rr(-4, 4)];
        if (Math.hypot(p[0] - cur[0], p[1] - cur[1]) < 0.3) continue;
        const b = rr(0.05, 2) * (rng() < 0.5 ? 1 : -1);
        segs.push(...A.arcToCubics(cur, p, b, [Math.PI / 6, Math.PI / 2][i % 2]));
        cur = p;
      } else {
        const p = [cur[0] + rr(-4, 4), cur[1] + rr(-4, 4)];
        segs.push({ k: 'C', c1: [cur[0] + rr(-3, 3), cur[1] + rr(-3, 3)], c2: [p[0] + rr(-3, 3), p[1] + rr(-3, 3)], p });
        cur = p;
      }
    }
    if (!segs.length) continue;
    const sp = { closed: false, start, segs };
    const tol = 0.002;
    const out = recognizeArcs(sp, tol);
    assert.ok(out.segs.length <= sp.segs.length);
    assert.deepEqual(out.segs[out.segs.length - 1].p, segs[segs.length - 1].p);
    // every output vertex is an input vertex (nothing is moved)
    const inVerts = starts(sp).map((p) => p.join(','));
    for (const p of starts(out)) assert.ok(inVerts.includes(p.join(',')), `vertex ${p} comes from the input`);
    assert.ok(twoWay(sp, out, 40) <= tol + 1e-9, `deviation ${twoWay(sp, out, 40)}`);
  }
});

test('arcfit: a spiral that goes round twice is never one circle (no full turn arcs, still within tol)', () => {
  const c = [0, 0];
  const r = 3;
  const segs = [];
  let cur = [r, 0];
  for (let q = 1; q <= 8; q++) {
    const p = [c[0] + r * Math.cos((q * Math.PI) / 2), c[1] + r * Math.sin((q * Math.PI) / 2)];
    segs.push(...A.arcToCubics(cur, p, Math.tan(Math.PI / 8)));
    cur = p;
  }
  segs[segs.length - 1].p = [r, 0];
  const sp = { closed: true, start: [r, 0], segs };
  const out = recognizeArcs(sp, 0.001);
  assert.ok(out.segs.every((s) => s.k === 'A' && Math.abs(A.sweepOf(s.b)) < 2 * Math.PI));
  // 24 pieces of 30 degrees: arcs of at most 330 degrees (12 pieces would close the circle), so 330 + 330 + 60
  assert.equal(out.segs.length, 3);
  near(Math.abs(A.sweepOf(out.segs[0].b)), (11 * Math.PI) / 6, 1e-9);
  near(out.segs.reduce((a, s) => a + A.sweepOf(s.b), 0), 4 * Math.PI, 1e-6);
  assert.ok(twoWay(sp, out, 20) <= 0.001 + 1e-9);
});

test('arcfit: a circle made of a thousand tiny arcs merges quickly into two halves', () => {
  const r = 7;
  const n = 1000;
  const segs = [];
  for (let i = 1; i <= n; i++) {
    const a = (2 * Math.PI * i) / n;
    const p = i === n ? [r, 0] : [r * Math.cos(a), r * Math.sin(a)];
    segs.push({ k: 'A', p, b: Math.tan(Math.PI / (2 * n)) });
  }
  const t0 = Date.now();
  const out = recognizeArcs({ closed: true, start: [r, 0], segs }, 1e-5);
  assert.equal(out.segs.length, 2);
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  // the same thing open and as 999 steps: merged into few big arcs
  const open = recognizeArcs({ closed: false, start: [r, 0], segs: segs.slice(0, 600) }, 1e-5);
  assert.equal(open.segs.length, 1);
  near(A.sweepOf(open.segs[0].b), (2 * Math.PI * 600) / n, 1e-9);
});

test('arcfit: inputs are never mutated (frozen inputs) and tol defaults to 0.001', () => {
  const sp = deepFreeze(kappaCircle([1, 1], 2, 0.5, true));
  const a = recognizeArcs(sp);
  assert.equal(a.segs.length, 2);
  const c = deepFreeze(arcAsCubics([0, 0], 4, 0.2, 1.4, Math.PI / 6).sp);
  assert.equal(recognizeArcs(c).segs.length, 1);
  // bad tolerances fall back to a tiny positive one instead of throwing
  assert.doesNotThrow(() => recognizeArcs(sp, 0));
  assert.doesNotThrow(() => recognizeArcs(sp, NaN));
  assert.doesNotThrow(() => recognizeArcs(sp, -1));
});
