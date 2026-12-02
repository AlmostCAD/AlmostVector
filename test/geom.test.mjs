import test from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../src/core/geom/vec.js';
import * as M from '../src/core/geom/mat.js';
import * as A from '../src/core/geom/arc.js';
import { prng, near, nearPt, arcFromCircle, circlePoint, cubicAt } from './helpers.mjs';

test('vec: basic operations', () => {
  assert.deepEqual(V.add([1, 2], [3, 4]), [4, 6]);
  assert.deepEqual(V.sub([1, 2], [3, 4]), [-2, -2]);
  assert.deepEqual(V.mul([1, 2], 3), [3, 6]);
  assert.equal(V.dot([1, 2], [3, 4]), 11);
  assert.equal(V.cross([1, 0], [0, 1]), 1);
  assert.equal(V.cross([0, 1], [1, 0]), -1);
  assert.equal(V.len([3, 4]), 5);
  assert.equal(V.dist([1, 1], [4, 5]), 5);
  assert.deepEqual(V.norm([0, 5]), [0, 1]);
  assert.deepEqual(V.norm([0, 0]), [0, 0], 'zero vector stays zero');
  assert.deepEqual(V.perp([1, 0]), [-0, 1]);
  nearPt(V.rot([1, 0], Math.PI / 2), [0, 1]);
  nearPt(V.rot([2, 1], Math.PI, [1, 1]), [0, 1]);
  assert.deepEqual(V.lerp([0, 0], [10, 20], 0.25), [2.5, 5]);
  assert.ok(V.eq([1, 1], [1 + 1e-10, 1]));
  assert.ok(!V.eq([1, 1], [1 + 1e-6, 1]));
  assert.ok(V.eq([1, 1], [1.5, 1], 1));
  near(V.angle([0, 1]), Math.PI / 2);
  near(V.angle([1, 1], [0, 1]), Math.PI);
  near(V.angleBetween([1, 0], [0, -1]), -Math.PI / 2);
});

test('vec: functions never mutate or alias their inputs', () => {
  const a = Object.freeze([1, 2]);
  const b = Object.freeze([3, 4]);
  for (const f of [V.add, V.sub, V.dot, V.cross, V.dist]) f(a, b);
  const r = V.lerp(a, b, 0);
  r[0] = 99;
  assert.equal(a[0], 1);
});

test('mat: composition order, apply, inverse', () => {
  const t = M.translate(10, 0);
  const r = M.rotate(Math.PI / 2);
  // mul(m, n): n acts first
  nearPt(M.apply(M.mul(t, r), [1, 0]), [10, 1]);
  nearPt(M.apply(M.mul(r, t), [1, 0]), [0, 11]);
  nearPt(M.apply(M.compose(t, r), [1, 0]), [10, 1]);
  nearPt(M.apply(M.compose(r, t, M.scale(2)), [1, 0]), [0, 12]);
  assert.deepEqual(M.compose(), M.identity());
  const rng = prng(7);
  for (let i = 0; i < 200; i++) {
    const m = [rng() * 4 - 2, rng() * 4 - 2, rng() * 4 - 2, rng() * 4 - 2, rng() * 20 - 10, rng() * 20 - 10];
    const n = [rng() * 4 - 2, rng() * 4 - 2, rng() * 4 - 2, rng() * 4 - 2, rng() * 20 - 10, rng() * 20 - 10];
    const p = [rng() * 10 - 5, rng() * 10 - 5];
    nearPt(M.apply(M.mul(m, n), p), M.apply(m, M.apply(n, p)), 1e-9, 'mul = apply(apply)');
    const mi = M.inv(m);
    if (mi) {
      nearPt(M.apply(mi, M.apply(m, p)), p, 1e-6, 'inverse round trip');
      assert.ok(M.eq(M.mul(m, mi), M.identity(), 1e-6));
    }
  }
  assert.equal(M.inv([1, 2, 2, 4, 0, 0]), null, 'singular');
  assert.equal(M.inv([0, 0, 0, 0, 3, 4]), null, 'flat');
});

test('mat: applyVec ignores translation', () => {
  assert.deepEqual(M.applyVec(M.translate(5, 5), [1, 2]), [1, 2]);
  nearPt(M.applyVec(M.rotate(Math.PI / 2, [7, 7]), [1, 0]), [0, 1]);
});

test('mat: scale, rotate, reflect, skew about an origin keep the origin fixed', () => {
  const o = [3, -2];
  for (const m of [M.scale(2, 3, o), M.rotate(0.7, o), M.reflect(0.4, o), M.skew(0.3, 0.2, o)]) nearPt(M.apply(m, o), o);
  nearPt(M.apply(M.scale(2, 3, [1, 1]), [2, 2]), [3, 4]);
  nearPt(M.apply(M.scale(2), [1, 1]), [2, 2]);
  nearPt(M.apply(M.rotate(Math.PI / 2, [1, 1]), [2, 1]), [1, 2]);
  // reflect across the X axis, the Y axis, the diagonal
  nearPt(M.apply(M.reflect(0), [3, 4]), [3, -4]);
  nearPt(M.apply(M.reflect(Math.PI / 2), [3, 4]), [-3, 4]);
  nearPt(M.apply(M.reflect(Math.PI / 4), [3, 4]), [4, 3]);
  nearPt(M.apply(M.reflect(0, [0, 5]), [3, 4]), [3, 6]);
  nearPt(M.apply(M.skew(Math.PI / 4), [0, 2]), [2, 2]);
  nearPt(M.apply(M.skew(0, Math.PI / 4), [2, 0]), [2, 2]);
  assert.ok(M.det(M.reflect(1)) < 0);
  near(M.det(M.rotate(1)), 1);
  near(M.meanScale(M.scale(2, 8)), 4);
});

test('mat: isSimilarity recognises exactly the arc-preserving transforms', () => {
  const s = M.isSimilarity(M.compose(M.translate(5, 6), M.rotate(0.3), M.scale(2.5)));
  assert.ok(s);
  near(s.scale, 2.5);
  near(s.rotation, 0.3);
  assert.equal(s.reflect, false);
  const rf = M.isSimilarity(M.compose(M.translate(1, 1), M.rotate(0.3), M.scale(2, -2)));
  assert.ok(rf);
  assert.equal(rf.reflect, true);
  near(rf.scale, 2);
  assert.ok(M.isSimilarity(M.reflect(0.9)));
  assert.equal(M.isSimilarity(M.scale(2, 3)), null);
  assert.equal(M.isSimilarity(M.skew(0.2)), null);
  assert.equal(M.isSimilarity(M.compose(M.rotate(1), M.scale(1, 1.0001))), null);
  assert.equal(M.isSimilarity([0, 0, 0, 0, 1, 2]), null);
  assert.ok(M.isSimilarity(M.identity()));
  // a long chain of similarities stays one
  let m = M.identity();
  for (let i = 0; i < 200; i++) m = M.mul(M.rotate(0.1 * i, [i, 1]), M.mul(M.scale(1.01), m));
  assert.ok(M.isSimilarity(m), 'rounding noise is tolerated');
  // rotation is the linear part's atan2(b, a) in the reflecting case too
  const m2 = M.compose(M.rotate(0.8), M.scale(1, -1));
  near(M.isSimilarity(m2).rotation, 0.8);
});

test('mat: decompose round trips', () => {
  const rng = prng(11);
  for (let i = 0; i < 200; i++) {
    const tx = rng() * 10 - 5;
    const ty = rng() * 10 - 5;
    const rot = (rng() * 2 - 1) * 3;
    const sx = (rng() * 3 + 0.2) * (rng() < 0.3 ? -1 : 1);
    const sy = rng() * 3 + 0.2;
    const sk = rng() * 2 - 1;
    // build from the documented factorisation
    const m = M.compose(M.translate(tx, ty), M.rotate(rot), [1, 0, sk, 1, 0, 0], M.scale(sx, sy));
    const d = M.decompose(m);
    nearPt([d.tx, d.ty], [tx, ty]);
    const back = M.compose(M.translate(d.tx, d.ty), M.rotate(d.rotation), [1, 0, d.skew, 1, 0, 0], M.scale(d.sx, d.sy));
    assert.ok(M.eq(back, m, 1e-9), `decompose ${JSON.stringify(m)} -> ${JSON.stringify(d)}`);
  }
  const flat = M.decompose([0, 0, 0, 0, 3, 4]);
  assert.equal(flat.sx, 0);
});

test('arc: bulge and sweep', () => {
  near(A.bulgeFromSweep(Math.PI / 2), Math.tan(Math.PI / 8));
  near(A.sweepOf(1), Math.PI);
  near(A.sweepOf(-1), -Math.PI);
  near(A.bulgeFromSweep(A.sweepOf(0.37)), 0.37);
  near(A.wrapAngle(3 * Math.PI), Math.PI);
  near(A.wrapAngle(-3 * Math.PI), Math.PI);
  near(A.wrapAngle(0.5), 0.5);
  near(A.ccwDelta(0.1, -0.1), 2 * Math.PI - 0.2);
});

test('arc: arcInfo recovers centre, radius and angles from first principles', () => {
  const rng = prng(5);
  for (let i = 0; i < 500; i++) {
    const c = [rng() * 20 - 10, rng() * 20 - 10];
    const r = 0.05 + rng() * 30;
    const a0 = (rng() * 2 - 1) * Math.PI;
    let sweep = (0.001 + rng() * 6.2) * (rng() < 0.5 ? 1 : -1);
    if (i % 7 === 0) sweep = Math.sign(sweep) * (Math.PI - 0.002 * rng()); // near 180
    const { p0, seg } = arcFromCircle(c, r, a0, sweep);
    const info = A.arcInfo(p0, seg.p, seg.b);
    assert.ok(info, 'arc exists');
    nearPt(info.c, c, 1e-6 * Math.max(1, r), `centre i=${i} sweep=${sweep}`);
    near(info.r, r, 1e-6 * Math.max(1, r), 'radius');
    near(info.sweep, sweep, 1e-9, 'sweep');
    near(info.a1 - info.a0, sweep, 1e-12, 'a1 - a0 = sweep');
    near(A.wrapAngle(info.a0 - a0), 0, 1e-8, 'a0');
  }
  assert.equal(A.arcInfo([0, 0], [1, 0], 0), null, 'bulge 0 is a line');
  assert.equal(A.arcInfo([1, 1], [1, 1], 0.5), null, 'coincident ends');
  assert.equal(A.arcInfo([0, 0], [1, 0], NaN), null);
});

test('arc: arcPoint lies on the circle at the right angle, ends exact, and is stable for nearly straight arcs', () => {
  const rng = prng(9);
  for (let i = 0; i < 300; i++) {
    const c = [rng() * 10 - 5, rng() * 10 - 5];
    const r = 0.1 + rng() * 10;
    const a0 = (rng() * 2 - 1) * Math.PI;
    const sweep = (0.0005 + rng() * 6) * (rng() < 0.5 ? 1 : -1);
    const { p0, seg } = arcFromCircle(c, r, a0, sweep);
    for (const t of [0, 0.1, 0.5, 0.77, 1]) nearPt(A.arcPoint(p0, seg.p, seg.b, t), circlePoint(c, r, a0, sweep, t), 1e-9 * Math.max(1, r), `t=${t}`);
  }
  const p0 = [0, 0];
  const p1 = [100, 0];
  assert.deepEqual(A.arcPoint(p0, p1, 0.3, 0), p0);
  assert.deepEqual(A.arcPoint(p0, p1, 0.3, 1), p1);
  // 1e-9 bulge: the centre would be 2.5e10 away, but the chord based formula stays accurate to ~1e-9
  const q = A.arcPoint(p0, p1, 1e-9, 0.5);
  near(q[0], 50, 1e-9);
  near(q[1], (-100 * 1e-9) / 2, 1e-12, 'sagitta = chord * b / 2, below the chord for a CCW arc on the +x chord');
  // exactly straight
  nearPt(A.arcPoint(p0, p1, 0, 0.25), [25, 0]);
});

test('arc: a counter-clockwise arc bulges to the right of its chord (DXF convention)', () => {
  const m = A.arcPoint([0, 0], [10, 0], 0.5, 0.5);
  assert.ok(m[1] < 0, 'CCW arc along +x dips below the chord');
  const n = A.arcPoint([0, 0], [10, 0], -0.5, 0.5);
  assert.ok(n[1] > 0, 'CW arc rises above the chord');
});

test('arc: length and derivative', () => {
  const { p0, seg } = arcFromCircle([1, 2], 3, 0.4, 2.2);
  near(A.arcLength(p0, seg.p, seg.b), 3 * 2.2, 1e-12);
  const { p0: q0, seg: qs } = arcFromCircle([1, 2], 3, 0.4, -2.2);
  near(A.arcLength(q0, qs.p, qs.b), 3 * 2.2, 1e-12);
  // derivative: length = arc length, direction = tangent of the circle
  for (const t of [0, 0.3, 1]) {
    const d = A.arcDerivative(p0, seg.p, seg.b, t);
    near(Math.hypot(d[0], d[1]), 3 * 2.2, 1e-12);
    const ang = 0.4 + 2.2 * t;
    nearPt(d, [-Math.sin(ang) * 3 * 2.2, Math.cos(ang) * 3 * 2.2], 1e-12);
    const dn = A.arcDerivative(q0, qs.p, qs.b, t);
    const angn = 0.4 - 2.2 * t;
    nearPt(dn, [Math.sin(angn) * 3 * 2.2, -Math.cos(angn) * 3 * 2.2], 1e-12);
  }
  near(A.arcLength([0, 0], [4, 3], 0), 5);
});

test('arc: arcThrough picks the bulge of the arc through three points', () => {
  const rng = prng(21);
  for (let i = 0; i < 400; i++) {
    const c = [rng() * 6 - 3, rng() * 6 - 3];
    const r = 0.2 + rng() * 5;
    const a0 = (rng() * 2 - 1) * Math.PI;
    const sweep = (0.05 + rng() * 6.1) * (rng() < 0.5 ? 1 : -1);
    const f = 0.1 + rng() * 0.8;
    const { p0, seg } = arcFromCircle(c, r, a0, sweep);
    const pm = circlePoint(c, r, a0, sweep, f);
    const b = A.arcThrough(p0, pm, seg.p);
    near(b, seg.b, 1e-6 * Math.max(1, Math.abs(seg.b)), `sweep ${sweep}`);
  }
  assert.equal(A.arcThrough([0, 0], [1, 0], [2, 0]), 0);
  assert.ok(Number.isNaN(A.arcThrough([0, 0], [3, 0], [2, 0])), 'collinear but outside');
  assert.ok(Number.isNaN(A.arcThrough([0, 0], [0, 0], [2, 0])));
  assert.ok(Number.isNaN(A.arcThrough([0, 0], [1, 1], [0, 0])));
  // semicircle
  near(A.arcThrough([-1, 0], [0, -1], [1, 0]), 1, 1e-12);
  near(A.arcThrough([-1, 0], [0, 1], [1, 0]), -1, 1e-12);
});

test('arc: bulgeFromCenter', () => {
  near(A.bulgeFromCenter([1, 0], [0, 1], [0, 0], true), Math.tan(Math.PI / 8));
  near(A.bulgeFromCenter([1, 0], [0, 1], [0, 0], false), -Math.tan((3 * Math.PI) / 8));
  near(A.bulgeFromCenter([0, 1], [1, 0], [0, 0], false), -Math.tan(Math.PI / 8));
  near(A.bulgeFromCenter([2, 0], [-2, 0], [0, 0], true), 1);
  near(A.bulgeFromCenter([2, 0], [-2, 0], [0, 0], false), -1);
  assert.ok(Number.isNaN(A.bulgeFromCenter([1, 0], [2, 0], [0, 0], true)), 'same direction = full circle');
  assert.ok(Number.isNaN(A.bulgeFromCenter([0, 0], [2, 0], [0, 0], true)));
  // round trip with arcInfo
  const rng = prng(33);
  for (let i = 0; i < 100; i++) {
    const c = [rng() * 4, rng() * 4];
    const r = 0.5 + rng() * 4;
    const a0 = (rng() * 2 - 1) * Math.PI;
    const sweep = (0.1 + rng() * 5.8) * (rng() < 0.5 ? 1 : -1);
    const { p0, seg } = arcFromCircle(c, r, a0, sweep);
    near(A.bulgeFromCenter(p0, seg.p, c, sweep > 0), seg.b, 1e-9);
  }
});

test('arc: arcParamAt', () => {
  near(A.arcParamAt(0, Math.PI, Math.PI / 2), 0.5);
  near(A.arcParamAt(0, -Math.PI, -Math.PI / 2), 0.5);
  near(A.arcParamAt(3, 1, 3 + 1 - 2 * Math.PI), 1, 1e-12);
  assert.ok(Number.isNaN(A.arcParamAt(0, 1, 2)));
  assert.ok(Number.isNaN(A.arcParamAt(0, -1, 0.5)));
  near(A.arcParamAt(0, 1, -1e-14), 0);
});

test('arc: arcToCubics stays within 1e-6 r of the circle, joins up, has <= 90 degree pieces and exact ends', () => {
  const rng = prng(77);
  for (let i = 0; i < 300; i++) {
    const c = [rng() * 6 - 3, rng() * 6 - 3];
    const r = 0.1 + rng() * 20;
    const a0 = (rng() * 2 - 1) * Math.PI;
    let sweep = (0.0005 + rng() * 6.28) * (rng() < 0.5 ? 1 : -1);
    if (i % 11 === 0) sweep = Math.sign(sweep) * (Math.PI - 0.01);
    const { p0, seg } = arcFromCircle(c, r, a0, sweep);
    const cubics = A.arcToCubics(p0, seg.p, seg.b);
    assert.ok(cubics.length >= Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9), 'at least one piece per quarter turn');
    assert.deepEqual(cubics[cubics.length - 1].p, seg.p, 'exact end');
    let start = p0;
    let covered = 0;
    for (const cu of cubics) {
      assert.equal(cu.k, 'C');
      for (let j = 0; j <= 40; j++) {
        const q = cubicAt(start, cu, j / 40);
        const rad = Math.hypot(q[0] - c[0], q[1] - c[1]);
        assert.ok(Math.abs(rad - r) < 1e-6 * r, `radial error ${Math.abs(rad - r) / r} at sweep ${sweep}`);
      }
      const a = Math.atan2(start[1] - c[1], start[0] - c[0]);
      const b2 = Math.atan2(cu.p[1] - c[1], cu.p[0] - c[0]);
      covered += Math.abs(A.wrapAngle(b2 - a));
      assert.ok(Math.abs(A.wrapAngle(b2 - a)) <= Math.PI / 2 + 1e-9, 'piece sweep <= 90 degrees');
      start = cu.p;
    }
    near(covered, Math.abs(sweep), 1e-6, 'pieces add up to the sweep');
  }
});

test('arc: arcToCubics with the classic 90 degree pieces has the known 2.7e-4 error', () => {
  const { p0, seg } = arcFromCircle([0, 0], 1, 0, Math.PI / 2);
  const cu = A.arcToCubics(p0, seg.p, seg.b, Math.PI / 2);
  assert.equal(cu.length, 1);
  // handle length is 4/3 tan(pi/8) = 0.5523
  near(Math.hypot(cu[0].c1[0] - p0[0], cu[0].c1[1] - p0[1]), (4 / 3) * Math.tan(Math.PI / 8), 1e-12);
  let worst = 0;
  for (let j = 0; j <= 200; j++) {
    const q = cubicAt(p0, cu[0], j / 200);
    worst = Math.max(worst, Math.abs(Math.hypot(q[0], q[1]) - 1));
  }
  assert.ok(worst > 2e-4 && worst < 3e-4, `known error ${worst}`);
  // midpoint of the piece is exactly on the circle
  nearPt(cubicAt(p0, cu[0], 0.5), [Math.SQRT1_2, Math.SQRT1_2], 1e-12);
});

test('arc: arcToCubics of a straight (bulge 0) arc is one straight cubic', () => {
  const cu = A.arcToCubics([0, 0], [3, 0], 0);
  assert.equal(cu.length, 1);
  nearPt(cu[0].c1, [1, 0]);
  nearPt(cu[0].c2, [2, 0]);
});
