import test from 'node:test';
import assert from 'node:assert/strict';
import { fitPoints } from '../src/core/geom/fit.js';
import * as S from '../src/core/geom/seg.js';
import * as P from '../src/core/geom/path.js';
import { prng, rangeOf, near, nearPt, deepFreeze, distToPolyline } from './helpers.mjs';

/** Largest distance from the input points to the fitted path (start + segs). */
function maxPointError(points, start, segs) {
  const boxes = [];
  let p0 = start;
  for (const s of segs) {
    boxes.push(S.segBounds(p0, s));
    p0 = s.p;
  }
  let worst = 0;
  for (const q of points) {
    let best = Infinity;
    p0 = start;
    segs.forEach((s, i) => {
      const b = boxes[i];
      const boxDist = Math.hypot(Math.max(b[0] - q[0], 0, q[0] - b[2]), Math.max(b[1] - q[1], 0, q[1] - b[3]));
      if (boxDist <= best) best = Math.min(best, S.segNearest(p0, s, q).d);
      p0 = s.p;
    });
    worst = Math.max(worst, best);
  }
  return worst;
}

/** Largest distance from the fitted path (sampled densely) to the polyline of the input. */
function maxCurveError(points, start, segs, closed) {
  const poly = closed ? [...points, points[0]] : points;
  let worst = 0;
  let p0 = start;
  for (const s of segs) {
    for (let i = 0; i <= 40; i++) worst = Math.max(worst, distToPolyline(S.segPoint(p0, s, i / 40), poly));
    p0 = s.p;
  }
  return worst;
}

const circlePts = (n, r = 5, c = [0, 0], a0 = 0, sweep = 2 * Math.PI) =>
  Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos(a0 + (sweep * i) / n), c[1] + r * Math.sin(a0 + (sweep * i) / n)]);

const angleBetweenDirs = (u, v) => Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));

test('fit: collinear points give one line, noise below tol too', () => {
  const pts = Array.from({ length: 50 }, (_, i) => [i * 0.1, i * 0.05]);
  const segs = fitPoints(pts, 0.01);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].k, 'L');
  nearPt(segs[0].p, pts[49]);
  const rng = prng(1);
  const noisy = pts.map((p) => [p[0] + (rng() - 0.5) * 0.008, p[1] + (rng() - 0.5) * 0.008]);
  const s2 = fitPoints(noisy, 0.01);
  assert.equal(s2.length, 1);
  assert.equal(s2[0].k, 'L');
});

test('fit: tiny and odd inputs', () => {
  assert.deepEqual(fitPoints([], 0.01), []);
  assert.deepEqual(fitPoints([[1, 1]], 0.01), []);
  assert.deepEqual(fitPoints([[1, 1], [1, 1], [1, 1]], 0.01), [], 'duplicates collapse');
  assert.deepEqual(fitPoints([[0, 0], [3, 4]], 0.01), [{ k: 'L', p: [3, 4] }]);
  assert.deepEqual(fitPoints([[0, 0], [3, 4]], 0.01, { closed: true }), [{ k: 'L', p: [3, 4] }, { k: 'L', p: [0, 0] }]);
  assert.deepEqual(fitPoints([[0, 0], [NaN, 1], [3, 4], null, [Infinity, 0]], 0.01), [{ k: 'L', p: [3, 4] }]);
  const three = fitPoints([[0, 0], [1, 0.5], [2, 0]], 0.001);
  assert.ok(three.length >= 1);
  nearPt(three[three.length - 1].p, [2, 0]);
  // zero or negative tolerance is clamped, not an error
  assert.ok(fitPoints(circlePts(30), 0).length > 0);
  assert.ok(fitPoints(circlePts(30), -1).length > 0);
});

test('fit: a polyline with sharp turns becomes lines with corners exactly at the vertices', () => {
  const verts = [[0, 0], [4, 0], [4, 3], [1, 5], [0, 0.5]];
  const pts = [];
  for (let k = 0; k + 1 < verts.length; k++) {
    for (let i = 0; i < 40; i++) {
      const t = i / 40;
      pts.push([verts[k][0] + (verts[k + 1][0] - verts[k][0]) * t, verts[k][1] + (verts[k + 1][1] - verts[k][1]) * t]);
    }
  }
  pts.push(verts[verts.length - 1]);
  const segs = fitPoints(pts, 0.01);
  assert.ok(segs.every((s) => s.k === 'L'), 'all straight');
  assert.equal(segs.length, 4);
  for (let k = 0; k < 4; k++) nearPt(segs[k].p, verts[k + 1], 0.03);
  // closed
  const poly = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const cpts = [];
  for (let k = 0; k < 4; k++) for (let i = 0; i < 30; i++) cpts.push([poly[k][0] + ((poly[(k + 1) % 4][0] - poly[k][0]) * i) / 30, poly[k][1] + ((poly[(k + 1) % 4][1] - poly[k][1]) * i) / 30]);
  const cs = fitPoints(cpts, 0.01, { closed: true });
  assert.equal(cs.length, 4);
  assert.ok(cs.every((s) => s.k === 'L'));
  assert.deepEqual(cs[3].p, [0, 0], 'closed ends exactly at points[0]');
});

test('fit: cornerAngle decides what is a corner', () => {
  // two straight legs meeting at 90 degrees, 40 points each: two lines either way, always within tol
  const legs = [];
  for (let i = 0; i < 40; i++) legs.push([i * 0.1, 0]);
  for (let i = 0; i <= 40; i++) legs.push([3.9, i * 0.1]);
  for (const cornerAngle of [1, 1.7]) {
    const segs = fitPoints(legs, 0.01, { cornerAngle });
    assert.ok(segs.every((s) => s.k === 'L'));
    assert.equal(segs.length, 2);
    nearPt(segs[0].p, [3.9, 0], 0.011);
  }
  // two curved pieces meeting in an 80 degree kink at (3, 3)
  const arc1 = Array.from({ length: 40 }, (_, i) => {
    const a = -Math.PI / 2 + (Math.PI / 2) * (i / 40);
    return [3 * Math.cos(a), 3 + 3 * Math.sin(a)];
  });
  const dir = (170 * Math.PI) / 180;
  const c2 = [3 + 3 * Math.cos(dir - Math.PI / 2), 3 + 3 * Math.sin(dir - Math.PI / 2)];
  const a2 = dir - Math.PI / 2 + Math.PI;
  const arc2 = Array.from({ length: 41 }, (_, i) => {
    const a = a2 - (Math.PI / 2) * (i / 40);
    return [c2[0] + 3 * Math.cos(a), c2[1] + 3 * Math.sin(a)];
  });
  nearPt(arc2[0], [3, 3], 1e-9);
  const kink = [...arc1, ...arc2];
  const junctionAngles = (segs, start) => {
    const angles = [];
    let p0 = start;
    for (let i = 0; i + 1 < segs.length; i++) {
      if (segs[i].k === 'C' && segs[i + 1].k === 'C') angles.push(angleBetweenDirs(S.segTangentDir(p0, segs[i], 1), S.segTangentDir(segs[i].p, segs[i + 1], 0)));
      p0 = segs[i].p;
    }
    return angles;
  };
  const withCorner = fitPoints(kink, 0.01);
  assert.ok(maxPointError(kink, kink[0], withCorner) <= 0.01 + 1e-9);
  assert.ok(junctionAngles(withCorner, kink[0]).some((a) => a > 1.2 && a < 1.6), 'the 80 degree kink survives as a corner');
  const smoothed = fitPoints(kink, 0.01, { cornerAngle: 1.6 });
  assert.ok(maxPointError(kink, kink[0], smoothed) <= 0.01 + 1e-9);
  assert.ok(junctionAngles(smoothed, kink[0]).every((a) => a < 1e-9), 'with a high cornerAngle every join between curves is smooth');
  // a gentle 20 degree bend is not a corner at the default
  const bend = [];
  for (let i = 0; i < 30; i++) bend.push([i * 0.1, 0]);
  for (let i = 0; i <= 30; i++) bend.push([2.9 + i * 0.1 * Math.cos(0.35), i * 0.1 * Math.sin(0.35)]);
  const b = fitPoints(bend, 0.005);
  assert.ok(maxPointError(bend, bend[0], b) <= 0.005 + 1e-9);
});

test('fit: points on a circle arc fit within tol, with few cubics and G1 joins', () => {
  for (const tol of [0.05, 0.01, 0.001]) {
    const pts = circlePts(200, 5, [1, 2], 0.3, Math.PI * 1.5);
    const segs = fitPoints(pts, tol);
    assert.ok(segs.every((s) => s.k === 'C'));
    assert.ok(segs.length <= 6, `segments at tol ${tol}: ${segs.length}`);
    assert.ok(maxPointError(pts, pts[0], segs) <= tol + 1e-9, 'every input point within tol');
    assert.ok(maxCurveError(pts, pts[0], segs, false) <= tol * 1.5 + 1e-3, 'curve stays near the polyline');
    // tangent continuity between pieces
    let p0 = pts[0];
    for (let i = 0; i + 1 < segs.length; i++) {
      const a = S.segTangentDir(p0, segs[i], 1);
      const b = S.segTangentDir(segs[i].p, segs[i + 1], 0);
      assert.ok(angleBetweenDirs(a, b) < 1e-9, `G1 at join ${i}`);
      p0 = segs[i].p;
    }
    nearPt(segs[segs.length - 1].p, pts[pts.length - 1]);
  }
});

test('fit: a closed circle closes smoothly (ends exactly at the start, G1 at the wrap) and keeps its area', () => {
  const pts = circlePts(120, 3);
  const segs = fitPoints(pts, 0.005, { closed: true });
  assert.deepEqual(segs[segs.length - 1].p, pts[0]);
  assert.ok(segs.every((s) => s.k === 'C'));
  const a = S.segTangentDir(segs.length > 1 ? segs[segs.length - 2].p : pts[0], segs[segs.length - 1], 1);
  const b = S.segTangentDir(pts[0], segs[0], 0);
  assert.ok(angleBetweenDirs(a, b) < 1e-9, 'smooth wrap-around');
  assert.ok(maxPointError(pts, pts[0], segs) <= 0.005 + 1e-9);
  const sp = { closed: true, start: pts[0], segs };
  near(P.subpathArea(sp) / (Math.PI * 9), 1, 0.01);
  // the same input with the closing point repeated gives the same fit
  const withDup = fitPoints([...pts, [...pts[0]]], 0.005, { closed: true });
  assert.deepEqual(withDup, segs);
});

test('fit: a rounded rectangle gives lines on the flats and curves on the corners', () => {
  const r = 1;
  const w = 8;
  const h = 5;
  const pts = [];
  const line = (a, b, n) => {
    for (let i = 0; i < n; i++) pts.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  };
  const arc = (c, a0, n) => {
    for (let i = 0; i < n; i++) pts.push([c[0] + r * Math.cos(a0 + ((Math.PI / 2) * i) / n), c[1] + r * Math.sin(a0 + ((Math.PI / 2) * i) / n)]);
  };
  line([r, 0], [w - r, 0], 40);
  arc([w - r, r], -Math.PI / 2, 12);
  line([w, r], [w, h - r], 25);
  arc([w - r, h - r], 0, 12);
  line([w - r, h], [r, h], 40);
  arc([r, h - r], Math.PI / 2, 12);
  line([0, h - r], [0, r], 25);
  arc([r, r], Math.PI, 12);
  const segs = fitPoints(pts, 0.01, { closed: true });
  const lines = segs.filter((s) => s.k === 'L').length;
  assert.ok(lines >= 4, `lines ${lines}`);
  assert.ok(segs.filter((s) => s.k === 'C').length >= 4);
  assert.ok(maxPointError(pts, pts[0], segs) <= 0.01 + 1e-9);
});

test('fit: sine wave and a spiral fit within tol (both directions)', () => {
  const sine = Array.from({ length: 300 }, (_, i) => [i * 0.05, Math.sin(i * 0.05)]);
  for (const tol of [0.05, 0.005]) {
    const segs = fitPoints(sine, tol);
    assert.ok(maxPointError(sine, sine[0], segs) <= tol + 1e-9);
    assert.ok(maxCurveError(sine, sine[0], segs, false) <= tol + 2e-3);
    assert.ok(segs.length < 40, `${segs.length} pieces for tol ${tol}`);
  }
  const spiral = Array.from({ length: 400 }, (_, i) => {
    const a = i * 0.05;
    return [(0.3 + 0.1 * a) * Math.cos(a), (0.3 + 0.1 * a) * Math.sin(a)];
  });
  const sp = fitPoints(spiral, 0.002);
  assert.ok(maxPointError(spiral, spiral[0], sp) <= 0.002 + 1e-9);
});

test('fit: noisy hand-drawn circle (jitter below tol) stays inside tol and does not explode into pieces', () => {
  const rng = prng(5);
  const tol = 0.05;
  const pts = circlePts(400, 4).map((p) => [p[0] + (rng() - 0.5) * tol * 0.5, p[1] + (rng() - 0.5) * tol * 0.5]);
  const segs = fitPoints(pts, tol, { closed: true });
  assert.ok(maxPointError(pts, pts[0], segs) <= tol + 1e-9);
  assert.ok(segs.length <= 40, `${segs.length} pieces`);
  assert.ok(segs.every((s) => s.k === 'C'));
});

test('fit: random walks and random polylines - every point within tol, contract of the ends (property test)', () => {
  const rng = prng(77);
  const rr = rangeOf(rng);
  for (let n = 0; n < 150; n++) {
    const count = 3 + Math.floor(rng() * 80);
    let p = [rr(-5, 5), rr(-5, 5)];
    let heading = rr(0, 6.28);
    const pts = [p];
    const step = rr(0.02, 0.4);
    for (let i = 1; i < count; i++) {
      heading += rr(-0.9, 0.9) * (rng() < 0.15 ? 3 : 1);
      p = [p[0] + step * Math.cos(heading), p[1] + step * Math.sin(heading)];
      pts.push(p);
    }
    const tol = [0.001, 0.01, 0.05, 0.2][n % 4];
    const closed = n % 3 === 0;
    const segs = fitPoints(pts, tol, { closed });
    assert.ok(segs.length >= 1);
    assert.ok(maxPointError(pts, pts[0], segs) <= tol + 1e-8, `n=${n} tol=${tol} closed=${closed}`);
    if (closed) assert.deepEqual(segs[segs.length - 1].p, pts[0]);
    else nearPt(segs[segs.length - 1].p, pts[pts.length - 1], 1e-12);
    for (const s of segs) {
      assert.ok(s.k === 'L' || s.k === 'C');
      assert.ok(Number.isFinite(s.p[0]) && Number.isFinite(s.p[1]));
      if (s.k === 'C') assert.ok([...s.c1, ...s.c2].every(Number.isFinite));
    }
  }
});

test('fit: deterministic, does not mutate or alias its input', () => {
  const pts = deepFreeze(circlePts(60, 2).map((p) => Object.freeze(p)));
  const a = fitPoints(pts, 0.01, { closed: true });
  const b = fitPoints(pts, 0.01, { closed: true });
  assert.deepEqual(a, b);
  a[0].p[0] = 123;
  assert.notEqual(pts[0][0], 123);
  assert.notEqual(pts[1], a[0].p);
});

test('fit: a stroke with repeated stops (duplicate points) and a tight kink is handled', () => {
  const pts = [];
  for (let i = 0; i < 20; i++) {
    pts.push([i * 0.1, 0]);
    pts.push([i * 0.1, 0]);
  }
  for (let i = 0; i < 20; i++) pts.push([1.9, i * 0.1]);
  const segs = fitPoints(pts, 0.01);
  assert.ok(maxPointError(pts, pts[0], segs) <= 0.01 + 1e-9);
  assert.ok(segs.length <= 3);
});
