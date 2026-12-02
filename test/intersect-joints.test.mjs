// Joints: where two segments of a path follow each other. Their shared vertex is not a crossing however smoothly they meet (a
// circle drawn as four cubics, a line that runs into a tiny arc, a computed outline), and a crossing right next to it is still a
// crossing (a tight loop, a cusp, a figure eight through the vertex). The code decides from the segments' own directions (see
// adjacentIntersections in src/core/geom/intersect.js), so the tests are built from things that are true without running it:
//   * chains whose every tangent points into one open half-plane cannot cross themselves (x only grows along them);
//   * a rounded convex polygon, a circle, an ellipse offset outwards are simple;
//   * a crossing planted at a known place: pick the point X on one segment, solve a control point of the other so that it passes
//     through X, and ask for X;
//   * flattened polylines (checked by plain segment crossing) as an independent oracle for random neighbours.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adjacentIntersections, segIntersections, selfIntersections } from '../src/core/geom/intersect.js';
import { offsetSubpath } from '../src/core/geom/offset.js';
import { segPoint, segTangent, segTangentDir } from '../src/core/geom/seg.js';
import { subpathToCubics } from '../src/core/geom/path.js';
import { prng, rangeOf } from './helpers.mjs';
import { blob, circle, polygon } from './spike/shapes.mjs';

const unit = (a) => [Math.cos(a), Math.sin(a)];
const add = (p, v, k = 1) => [p[0] + v[0] * k, p[1] + v[1] * k];
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const endAngle = (p0, s) => {
  const t = segTangentDir(p0, s, 1);
  return Math.atan2(t[1], t[0]);
};
const KINDS = ['L', 'A', 'C'];
const startOf = (sp, i) => (i === 0 ? sp.start : sp.segs[i - 1].p);

/** A segment of the given kind from p0 that leaves in direction dirIn (radians), about `scale` long; arcs turn by up to 2.5 radians. */
function randomSeg(R, rng, kind, p0, dirIn, scale) {
  if (kind === 'L') return { k: 'L', p: add(p0, unit(dirIn), R(0.3, 1) * scale) };
  if (kind === 'A') {
    const sweep = (rng() < 0.5 ? -1 : 1) * R(0.05, 2.5);
    return { k: 'A', p: add(p0, unit(dirIn + sweep / 2), R(0.3, 1) * scale), b: Math.tan(sweep / 4) };
  }
  const p = add(p0, unit(dirIn + R(-1, 1)), R(0.4, 1.2) * scale);
  return { k: 'C', c1: add(p0, unit(dirIn), R(0.1, 0.5) * scale), c2: add(p, unit(dirIn + R(-1.2, 1.2)), -R(0.1, 0.5) * scale), p };
}

/** The circle of radius r as n cubics (handle length 4/3 tan(theta/4) r), starting at angle a0. */
function cubicCircle(cx, cy, r, n, a0 = 0) {
  const th = (2 * Math.PI) / n;
  const k = (4 / 3) * Math.tan(th / 4) * r;
  const pt = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const tan = (a) => [-Math.sin(a), Math.cos(a)];
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + i * th;
    const b = a + th;
    segs.push({ k: 'C', c1: add(pt(a), tan(a), k), c2: add(pt(b), tan(b), -k), p: i === n - 1 ? pt(a0) : pt(b) });
  }
  return { closed: true, start: pt(a0), segs };
}

/**
 * Crossings of two neighbouring segments found the dumb way, by the crossing of flattened polylines (uniform samples plus samples
 * that pile up towards the shared vertex V), leaving out the two chords at V: [{ p }]. Independent of the code under test but for
 * the point evaluation of a segment.
 */
function polylineCrossings(p0a, a, b) {
  const V = a.p;
  const grid = (n) => Array.from({ length: n + 1 }, (_, i) => i / n);
  const near = Array.from({ length: 60 }, (_, k) => 0.7 ** k);
  const tsA = [...new Set([...grid(160), ...near.map((e) => 1 - e)])].filter((t) => t >= 0 && t <= 1).sort((x, y) => x - y);
  const tsB = [...new Set([...grid(160), ...near])].filter((t) => t >= 0 && t <= 1).sort((x, y) => x - y);
  const pa = tsA.map((t) => segPoint(p0a, a, t));
  const pb = tsB.map((t) => segPoint(V, b, t));
  const out = [];
  for (let i = 1; i < pa.length; i++) {
    for (let j = 1; j < pb.length; j++) {
      if (i === pa.length - 1 && j === 1) continue; // both chords at V
      const dx = pa[i][0] - pa[i - 1][0];
      const dy = pa[i][1] - pa[i - 1][1];
      const ex = pb[j][0] - pb[j - 1][0];
      const ey = pb[j][1] - pb[j - 1][1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) <= 1e-9 * Math.hypot(dx, dy) * Math.hypot(ex, ey)) continue; // parallel: no stable crossing (and rounding would invent one)
      const fx = pb[j - 1][0] - pa[i - 1][0];
      const fy = pb[j - 1][1] - pa[i - 1][1];
      const u = (fx * ey - fy * ex) / den;
      const v = (fx * dy - fy * dx) / den;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) out.push({ p: [pa[i - 1][0] + dx * u, pa[i - 1][1] + dy * u] });
    }
  }
  return out;
}

/** Number of proper crossings between non-neighbouring chords of the polyline through a closed subpath (a slow independent check). */
function closedPolylineCrossings(sp, perSeg = 90) {
  const pts = [];
  sp.segs.forEach((s, i) => {
    for (let k = 0; k < perSeg; k++) pts.push(segPoint(startOf(sp, i), s, k / perSeg));
  });
  const n = pts.length;
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  let crossings = 0;
  for (let i = 0; i < n; i++) {
    const a0 = pts[i];
    const a1 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours round the end
      const b0 = pts[j];
      const b1 = pts[(j + 1) % n];
      if (Math.max(a0[0], a1[0]) < Math.min(b0[0], b1[0]) || Math.max(b0[0], b1[0]) < Math.min(a0[0], a1[0])) continue;
      if (Math.max(a0[1], a1[1]) < Math.min(b0[1], b1[1]) || Math.max(b0[1], b1[1]) < Math.min(a0[1], a1[1])) continue;
      if (side(a0, a1, b0) * side(a0, a1, b1) < 0 && side(b0, b1, a0) * side(b0, b1, a1) < 0) crossings++;
    }
  }
  return crossings;
}

// ---------------------------------------------------------------------------------------------------------------------------
// shapes that are known to be simple

test('joints: circles written as 2 to 36 cubics are simple at every size and place', () => {
  let tried = 0;
  for (const n of [2, 3, 4, 8, 12, 36]) {
    for (const r of [1e-3, 0.37, 1, 25, 1e3]) {
      for (const [cx, cy] of [[0, 0], [12.5, -80.25]]) {
        for (const a0 of [0, 0.7]) {
          tried++;
          const hits = selfIntersections(cubicCircle(cx, cy, r, n, a0));
          assert.deepEqual(hits, [], `n=${n} r=${r} centre=${cx},${cy} a0=${a0}: ${hits.length} crossings, first at ${hits[0]?.p}`);
        }
      }
    }
  }
  assert.equal(tried, 120);
  assert.deepEqual(selfIntersections(subpathToCubics(circle(3, 4, 2))), []);
  assert.deepEqual(selfIntersections(subpathToCubics(circle(3, 4, 2, false))), []);
});

test('joints: smooth closed blobs (Catmull-Rom cubics) are simple, and the verdict agrees with a flattened polyline for wild ones too', () => {
  const rng = prng(2026);
  let wild = 0;
  for (let i = 0; i < 60; i++) {
    const jitter = i < 30 ? 0.35 : 0.55 + 0.4 * rng(); // the second half is lumpy enough to cross itself sometimes
    const sp = blob(rng, 40 * (rng() - 0.5), 40 * (rng() - 0.5), 10 ** (3 * rng() - 2), 5 + Math.floor(rng() * 9), jitter);
    const hits = selfIntersections(sp);
    const oracle = closedPolylineCrossings(sp);
    if (i < 30) assert.deepEqual(hits, [], `blob ${i}`);
    assert.equal(hits.length > 0, oracle > 0, `blob ${i}: ${hits.length} reported, ${oracle} polyline crossings`);
    if (hits.length) wild++;
  }
  assert.ok(wild > 0, 'the generator must produce some crossing blobs, or the second half tests nothing');
});

test('joints: the round-join offset of a wavy outline (arcs a rounding error off the neighbouring lines) is a simple loop', () => {
  let loops = 0;
  for (const [n, rx, ry, d] of [[600, 3, 2, 0.25], [300, 3, 2, 0.05], [200, 1, 1, 0.3], [400, 5, 3, 0.1]]) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      const wobble = 1 + 0.02 * Math.sin(7 * a);
      pts.push([rx * Math.cos(a) * wobble, ry * Math.sin(a) * wobble]);
    }
    for (const loop of offsetSubpath(polygon(pts), d, { join: 'round' })) {
      loops++;
      assert.ok(loop.segs.length >= n, 'the loop keeps a segment for every edge');
      assert.deepEqual(selfIntersections(loop), [], `${n} edges, offset ${d}`);
    }
  }
  assert.ok(loops >= 4);
});

test('joints: rounded convex polygons (lines and arcs that meet tangentially) are simple, either way round', () => {
  const rng = prng(31);
  const R = rangeOf(rng);
  for (let c = 0; c < 80; c++) {
    const scale = 10 ** Math.floor(R(-3, 4));
    const n = 3 + Math.floor(rng() * 7);
    // corners of a convex polygon: points of an ellipse at sorted angles at least 0.4 apart
    const angles = [];
    while (angles.length < n) {
      const a = R(0, 2 * Math.PI);
      if (angles.every((b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) > 0.4)) angles.push(a);
    }
    angles.sort((x, y) => x - y);
    const rx = scale * R(0.5, 1.5);
    const ry = scale * R(0.5, 1.5);
    const V = angles.map((a) => [rx * Math.cos(a), ry * Math.sin(a)]);
    const dir = (p, q) => {
      const l = dist(p, q);
      return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
    };
    // fillet at every corner: tangent length t = f * (the shorter side) / 2, radius from the turn
    const info = V.map((v, k) => {
      const prev = V[(k + n - 1) % n];
      const next = V[(k + 1) % n];
      const ein = dir(prev, v);
      const eout = dir(v, next);
      const turn = Math.atan2(ein[0] * eout[1] - ein[1] * eout[0], ein[0] * eout[0] + ein[1] * eout[1]);
      const t = R(0.2, 0.95) * 0.5 * Math.min(dist(prev, v), dist(v, next));
      return { ein, eout, turn, from: add(v, ein, -t), to: add(v, eout, t) };
    });
    assert.ok(info.every((f) => f.turn > 0), 'convex, counter-clockwise');
    const segs = [];
    for (let k = 1; k <= n; k++) {
      const f = info[k % n];
      segs.push({ k: 'L', p: f.from }, { k: 'A', p: k === n ? [...info[0].to] : f.to, b: Math.tan(f.turn / 4) });
    }
    const shape = { closed: true, start: [...info[0].to], segs };
    const mirror = (pt) => [pt[0], -pt[1]];
    const flipped = {
      closed: true,
      start: mirror(shape.start),
      segs: shape.segs.map((s) => (s.k === 'L' ? { k: 'L', p: mirror(s.p) } : { k: 'A', p: mirror(s.p), b: -s.b })),
    };
    for (const sp of [shape, flipped]) {
      const hits = selfIntersections(sp);
      assert.deepEqual(hits, [], `case ${c}, ${n} corners, scale ${scale}: ${hits.length} crossings, first at ${hits[0]?.p}`);
    }
  }
});

/**
 * A chain of segments whose every tangent lies within 75 degrees of +x (control polygons of cubics and the ends of arcs inside the
 * half-plane x' > 0): x only grows along it, so it cannot cross itself, whatever mixture of smooth joints and corners it has. Then
 * rotated and moved. `tiny` makes the arcs turn by a thousandth of a radian or less.
 */
function monotoneChain(rng, count, scale, tiny) {
  const R = rangeOf(rng);
  const LIM = 1.3;
  let p = [0, 0];
  let th = R(-LIM, LIM);
  const segs = [];
  for (let i = 0; i < count; i++) {
    if (i > 0 && rng() < 0.3) th = R(-LIM, LIM); // a corner
    const kind = KINDS[Math.floor(rng() * 3)];
    if (kind === 'L') {
      p = add(p, unit(th), R(0.2, 1) * scale);
      segs.push({ k: 'L', p });
    } else if (kind === 'A') {
      let sweep = tiny ? R(-1, 1) * 1e-3 : rng() < 0.3 ? R(-0.3, 0.3) : R(-2, 2);
      if (Math.abs(th + sweep) >= LIM) sweep = -sweep;
      if (Math.abs(th + sweep) >= LIM) sweep = 0.5 * (R(-LIM, LIM) - th);
      p = add(p, unit(th + sweep / 2), R(0.2, 1) * scale);
      segs.push({ k: 'A', p, b: Math.tan(sweep / 4) });
      th += sweep;
    } else {
      const h1 = R(0.1, 0.5) * scale;
      const h2 = R(0.1, 0.5) * scale;
      const out = R(-LIM, LIM);
      const end = [p[0] + h1 * Math.cos(th) + h2 * Math.cos(out) + R(0.05, 0.5) * scale, p[1] + R(-1, 1) * scale];
      segs.push({ k: 'C', c1: add(p, unit(th), h1), c2: add(end, unit(out), -h2), p: end });
      p = end;
      th = out;
    }
  }
  const rot = R(-Math.PI, Math.PI);
  const move = (q) => [q[0] * Math.cos(rot) - q[1] * Math.sin(rot) + 3 * scale, q[0] * Math.sin(rot) + q[1] * Math.cos(rot) - 2 * scale];
  return {
    closed: false,
    start: move([0, 0]),
    segs: segs.map((s) => (s.k === 'C' ? { k: 'C', c1: move(s.c1), c2: move(s.c2), p: move(s.p) } : s.k === 'A' ? { k: 'A', p: move(s.p), b: s.b } : { k: 'L', p: move(s.p) })),
  };
}

test('joints: random chains of lines, arcs and cubics that never turn back cross nowhere (smooth joints, corners, tiny arcs, any size)', () => {
  const rng = prng(5150);
  let joints = 0;
  for (let c = 0; c < 400; c++) {
    const scale = 10 ** Math.floor(-3 + 7 * rng());
    const sp = monotoneChain(rng, 2 + Math.floor(rng() * 7), scale, c % 5 === 0);
    const hits = selfIntersections(sp);
    assert.deepEqual(hits, [], `chain ${c} (scale ${scale}): ${hits.length} crossings, first i=${hits[0]?.i} j=${hits[0]?.j} at ${hits[0]?.p}`);
    for (let i = 0; i + 1 < sp.segs.length; i++) {
      joints++;
      assert.deepEqual(adjacentIntersections(startOf(sp, i), sp.segs[i], sp.segs[i + 1]), [], `chain ${c} joint ${i}`);
    }
  }
  assert.ok(joints > 1000);
});

// ---------------------------------------------------------------------------------------------------------------------------
// random neighbours against the polyline oracle

test('joints: random neighbours - every hit is a true intersection, none sits on the vertex of a smooth joint, and no polyline crossing is missed', () => {
  const rng = prng(5);
  const R = rangeOf(rng);
  const seen = { smooth: 0, corner: 0, hits: 0, crossingPairs: 0 };
  for (let n = 0; n < 5000; n++) {
    const ka = KINDS[Math.floor(rng() * 3)];
    const kb = KINDS[Math.floor(rng() * 3)];
    const smooth = rng() < 0.5;
    const scale = [1e-3, 1, 100][Math.floor(rng() * 3)];
    const p0 = [R(-2, 2), R(-2, 2)];
    const a = randomSeg(R, rng, ka, p0, R(-3, 3), scale);
    const b = randomSeg(R, rng, kb, a.p, endAngle(p0, a) + (smooth ? 0 : R(-2.5, 2.5)), scale);
    const hits = adjacentIntersections(p0, a, b);
    const label = `${ka}${kb} ${smooth ? 'smooth' : 'corner'} scale ${scale} case ${n}`;
    seen[smooth ? 'smooth' : 'corner']++;
    for (const h of hits) {
      seen.hits++;
      const onA = segPoint(p0, a, h.ta);
      const onB = segPoint(a.p, b, h.tb);
      assert.ok(dist(onA, onB) <= 1e-8 * Math.max(1, scale), `${label}: hit ${h.ta}, ${h.tb} is not a common point (${dist(onA, onB)})`);
      if (smooth) assert.ok(dist(h.p, a.p) > 1e-6 * scale, `${label}: hit ${dist(h.p, a.p)} from the smooth vertex`);
    }
    const oracle = polylineCrossings(p0, a, b);
    if (oracle.length) seen.crossingPairs++;
    for (const q of oracle) {
      assert.ok(hits.some((h) => dist(h.p, q.p) < 1e-3 * scale), `${label}: polyline crossing at ${q.p} not reported (${JSON.stringify(hits.map((h) => h.p))})`);
    }
  }
  assert.ok(seen.smooth > 2000 && seen.corner > 2000 && seen.crossingPairs > 80, JSON.stringify(seen));
});

// ---------------------------------------------------------------------------------------------------------------------------
// real crossings next to the vertex are found

/**
 * Two cubics that follow each other: a ends at V (smooth, or with a corner), b leaves V and passes through the point X of a that
 * lies `delta` of a's parameter before V. Returns null when the two cross too flatly at X to call it a crossing.
 */
function plantedCubics(rng, scale, delta, corner) {
  const R = rangeOf(rng);
  const V = [R(-1, 1), R(-1, 1)];
  const dir = R(-3, 3);
  const P0 = add(V, unit(dir + Math.PI + R(-0.5, 0.5)), R(0.6, 1) * scale);
  const a = { k: 'C', c1: add(P0, unit(dir + R(-0.4, 0.4)), R(0.2, 0.5) * scale), c2: add(V, unit(dir), -R(0.2, 0.5) * scale), p: V };
  const s = 1 - delta;
  const X = segPoint(P0, a, s);
  const turn = corner ? R(-2.2, 2.2) : 0;
  const u = R(0.35, 0.65);
  const c1 = add(V, unit(dir + turn + R(-0.3, 0.3)), R(0.3, 1) * scale);
  const p = add(V, unit(R(-3, 3)), R(0.5, 1.5) * scale);
  const w = [(1 - u) ** 3, 3 * (1 - u) ** 2 * u, 3 * (1 - u) * u * u, u ** 3];
  const c2 = [(X[0] - w[0] * V[0] - w[1] * c1[0] - w[3] * p[0]) / w[2], (X[1] - w[0] * V[1] - w[1] * c1[1] - w[3] * p[1]) / w[2]];
  const b = { k: 'C', c1, c2, p };
  const ta = segTangent(P0, a, s);
  const tb = segTangent(V, b, u);
  if (Math.abs(ta[0] * tb[1] - ta[1] * tb[0]) / (Math.hypot(...ta) * Math.hypot(...tb)) < 0.15) return null;
  return { p0: P0, a, b, X, V };
}

test('joints: a cubic crossing planted a given distance from the vertex is found, from a tenth of the segment down to a ten-millionth', () => {
  const rng = prng(101);
  let planted = 0;
  for (const corner of [false, true]) {
    for (const delta of [1e-1, 1e-2, 1e-3, 1e-4, 1e-5, 1e-6, 1e-7]) {
      let found = 0;
      let tried = 0;
      for (let k = 0; k < 40; k++) {
        const c = plantedCubics(rng, 1, delta, corner);
        if (!c) continue;
        tried++;
        const reach = dist(c.X, c.V);
        const hits = adjacentIntersections(c.p0, c.a, c.b);
        if (hits.some((h) => dist(h.p, c.X) < 1e-6 * Math.max(reach, 1e-3) + 1e-9)) found++;
        for (const h of hits) assert.ok(dist(segPoint(c.p0, c.a, h.ta), segPoint(c.a.p, c.b, h.tb)) < 1e-8, 'every hit is a common point');
      }
      planted += tried;
      assert.ok(tried >= 25, `corner=${corner} delta=${delta}: only ${tried} usable cases`);
      assert.equal(found, tried, `corner=${corner} delta=${delta}: ${found} of ${tried} planted crossings found`);
    }
  }
  assert.ok(planted > 350, `${planted} usable planted crossings`);
});

test('joints: the same at other sizes - a crossing a ten-thousandth of the segment from the vertex, at 1e-3 and 1e3 inches', () => {
  const rng = prng(88);
  for (const scale of [1e-3, 1e3]) {
    for (const corner of [false, true]) {
      let tried = 0;
      for (let k = 0; k < 40; k++) {
        const c = plantedCubics(rng, scale, 1e-4, corner);
        if (!c) continue;
        tried++;
        const hits = adjacentIntersections(c.p0, c.a, c.b);
        assert.ok(hits.some((h) => dist(h.p, c.X) < 1e-5 * scale), `scale ${scale} corner ${corner}: crossing at ${c.X} not found among ${JSON.stringify(hits.map((h) => h.p))}`);
      }
      assert.ok(tried >= 25);
    }
  }
});

test('joints: a line that leaves an arc back across it (a hairpin of an arc and a line) is found down to a millionth of the radius', () => {
  const rng = prng(404);
  const R = rangeOf(rng);
  let tried = 0;
  for (const delta of [1e-1, 1e-2, 1e-3, 1e-4, 1e-5, 1e-6]) {
    for (let k = 0; k < 25; k++) {
      // the arc of radius r about the origin, sweeping `sweep` counter-clockwise (or clockwise) to V at angle phi
      const r = 10 ** R(-1, 1);
      const sweep = (rng() < 0.5 ? -1 : 1) * R(0.5, 2.5);
      const phi = R(-3, 3);
      const sign = Math.sign(sweep);
      const P = (ang) => [r * Math.cos(ang), r * Math.sin(ang)];
      const V = P(phi);
      const a = { k: 'A', p: V, b: Math.tan(sweep / 4) };
      const p0 = P(phi - sweep);
      const X = P(phi - (sign * delta * r) / r); // the point `delta * r` of arc length before V
      const chord = dist(V, X);
      const b = { k: 'L', p: add(V, [(X[0] - V[0]) / chord, (X[1] - V[1]) / chord], chord + 0.3 * r) };
      tried++;
      const hits = adjacentIntersections(p0, a, b);
      assert.ok(hits.some((h) => dist(h.p, X) < 1e-6 * r), `delta ${delta} r ${r}: crossing at ${X} not found among ${JSON.stringify(hits.map((h) => h.p))}`);
      assert.equal(hits.length, 1, `delta ${delta}: a line meets a circle twice, once at the vertex`);
    }
  }
  assert.equal(tried, 150);
});

test('joints: a loop that closes at the start of a closed subpath (the last segment crossing the first just before the start point) is found', () => {
  const rng = prng(909);
  let tried = 0;
  for (const delta of [1e-1, 1e-3, 1e-5]) {
    for (let k = 0; k < 30; k++) {
      const c = plantedCubics(rng, 1, delta, k % 2 === 0);
      if (!c) continue;
      tried++;
      // start at V: b first, then a line home to a's start, then a (which ends at V)
      const sp = { closed: true, start: [...c.V], segs: [c.b, { k: 'L', p: [...c.p0] }, { ...c.a, p: [...c.V] }] };
      const hits = selfIntersections(sp);
      assert.ok(hits.some((h) => dist(h.p, c.X) < 1e-6 && h.i === 0 && h.j === 2), `delta ${delta} case ${k}: ${JSON.stringify(hits.map((h) => [h.i, h.j, h.p]))}`);
    }
  }
  assert.ok(tried >= 60);
});

test('joints: a figure eight whose crossing is the shared vertex of smooth neighbours is reported once, at the vertex', () => {
  // right lobe: start X, out over the top, round the end R and home along the diagonal; left lobe the same on the other side. Every
  // vertex is smooth, and the two strands (the "/" and the "\") cross at X, which is a vertex of the path twice over.
  const lobes = [
    { k: 'C', c1: [1, 1], c2: [2, 0.8], p: [2, 0] },
    { k: 'C', c1: [2, -0.8], c2: [1, -1], p: [0, 0] },
    { k: 'C', c1: [-1, 1], c2: [-2, 0.8], p: [-2, 0] },
    { k: 'C', c1: [-2, -0.8], c2: [-1, -1], p: [0, 0] },
  ];
  const atX = { closed: true, start: [0, 0], segs: lobes };
  const hits = selfIntersections(atX);
  assert.equal(hits.length, 1);
  assert.deepEqual([hits[0].i, hits[0].j, hits[0].ta, hits[0].tb], [0, 2, 0, 0], 'reported on the segments that start at the crossing');
  assert.deepEqual(hits[0].p, [0, 0]);
  // the same curve started at R: X is now in the middle of the path
  const atR = { closed: true, start: [2, 0], segs: [lobes[1], lobes[2], lobes[3], lobes[0]] };
  const hitsR = selfIntersections(atR);
  assert.equal(hitsR.length, 1);
  assert.deepEqual([hitsR[0].i, hitsR[0].j, hitsR[0].ta, hitsR[0].tb], [1, 3, 0, 0]);
  // turned, scaled and moved: still one crossing, wherever the start is
  const rot = 0.83;
  const f = (q) => [1e-2 * (q[0] * Math.cos(rot) - q[1] * Math.sin(rot)) + 7, 1e-2 * (q[0] * Math.sin(rot) + q[1] * Math.cos(rot)) - 3];
  const moved = { closed: true, start: f(atX.start), segs: lobes.map((s) => ({ k: 'C', c1: f(s.c1), c2: f(s.c2), p: f(s.p) })) };
  for (let r = 0; r < 4; r++) {
    const spin = { closed: true, start: startOf(moved, r), segs: [...moved.segs.slice(r), ...moved.segs.slice(0, r)] };
    const found = selfIntersections(spin);
    assert.equal(found.length, 1, `started at vertex ${r}`);
    assert.ok(dist(found[0].p, f([0, 0])) < 1e-9);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------
// cusps, overlaps, degenerate neighbours

test('joints: a segment that doubles back over its predecessor (a cusp) is reported by the far end of the overlap, not by the vertex', () => {
  const line = (x) => ({ k: 'L', p: [x, 0] });
  const shorter = adjacentIntersections([0, 0], line(1), line(0.4));
  assert.equal(shorter.length, 1);
  assert.ok(Math.abs(shorter[0].ta - 0.4) < 1e-9 && shorter[0].tb === 1 && dist(shorter[0].p, [0.4, 0]) < 1e-9);
  const longer = adjacentIntersections([0, 0], line(1), line(-1));
  assert.equal(longer.length, 1);
  assert.ok(longer[0].ta === 0 && Math.abs(longer[0].tb - 0.5) < 1e-9 && dist(longer[0].p, [0, 0]) < 1e-9);
  assert.deepEqual(adjacentIntersections([0, 0], line(1), line(2)), [], 'a line that goes on is nothing');
  // a cubic followed by itself backwards
  const c = { k: 'C', c1: [1, 2], c2: [3, 2], p: [4, 0] };
  const back = adjacentIntersections([0, 0], c, { k: 'C', c1: [3, 2], c2: [1, 2], p: [0, 0] });
  assert.equal(back.length, 1);
  assert.ok(back[0].ta < 1e-9 && back[0].tb > 1 - 1e-9 && dist(back[0].p, [0, 0]) < 1e-9);
  // ... and a half circle followed by the same half circle backwards
  const arc = { k: 'A', p: [2, 0], b: 0.5 };
  const arcBack = adjacentIntersections([0, 0], arc, { k: 'A', p: [0, 0], b: -0.5 });
  assert.equal(arcBack.length, 1);
  assert.ok(arcBack[0].ta < 1e-9 && arcBack[0].tb > 1 - 1e-9);
  // a segment that leaves backwards and crosses its predecessor further along: a real crossing that is found
  const hook = adjacentIntersections([0, 0], line(1), { k: 'C', c1: [0.2, 0.2], c2: [0.5, -0.5], p: [0.6, -1] });
  assert.equal(hook.length, 1);
  assert.ok(Math.abs(hook[0].p[0] - 0.588842) < 1e-5 && Math.abs(hook[0].p[1]) < 1e-9);
});

test('joints: a duplicated vertex (a segment of no length between two neighbours) is no crossing, and a crossing next to it still is', () => {
  const sq = (...pts) => ({ closed: true, start: [0, 0], segs: pts.map((p) => ({ k: 'L', p })) });
  assert.deepEqual(selfIntersections(sq([1, 0], [1, 0], [1, 1], [0, 1], [0, 0])), []);
  assert.deepEqual(selfIntersections(sq([1, 0], [1, 0], [1, 0], [1, 1], [0, 1], [0, 0])), [], 'twice');
  assert.deepEqual(selfIntersections(sq([1, 0], [1, 1], [0, 1], [0, 0], [0, 0])), [], 'a segment of no length at the end');
  assert.deepEqual(selfIntersections(sq([0, 0], [1, 0], [1, 1], [0, 1], [0, 0])), [], 'and at the beginning');
  assert.deepEqual(selfIntersections(sq([1, 0], [1, 0], [0, 1], [0, 1], [0, 0], [0, 0])), [], 'a triangle with every corner doubled');
  assert.deepEqual(selfIntersections({ closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 0] }, { k: 'L', p: [1, 0] }, { k: 'L', p: [2, 1] }] }), []);
  const smoothDup = { closed: true, start: [1, 0], segs: [{ k: 'A', p: [-1, 0], b: 1 }, { k: 'L', p: [-1, 0] }, { k: 'A', p: [1, 0], b: 1 }] };
  assert.deepEqual(selfIntersections(smoothDup), []);
  // the bow tie of test/intersect.test.mjs with one corner doubled still crosses exactly once
  const bow = selfIntersections(sq([2, 2], [2, 2], [2, 0], [0, 2], [0, 0]));
  assert.equal(bow.length, 1);
  assert.ok(dist(bow[0].p, [1, 1]) < 1e-12);
});

test('joints: closed subpaths of one or two segments', () => {
  assert.deepEqual(selfIntersections(circle(0, 0, 1)), [], 'two half arcs');
  const lens = { closed: true, start: [0, 0], segs: [{ k: 'A', p: [4, 0], b: -0.5 }, { k: 'A', p: [0, 0], b: -0.5 }] };
  assert.deepEqual(selfIntersections(lens), [], 'two arcs that meet at both ends');
  const two = { closed: true, start: [0, 0], segs: [{ k: 'C', c1: [2, 2], c2: [4, 2], p: [4, 0] }, { k: 'C', c1: [4, -2], c2: [2, -2], p: [0, 0] }] };
  assert.deepEqual(selfIntersections(two), [], 'two cubics that meet at both ends');
  const crossing = { closed: true, start: [0, 0], segs: [{ k: 'C', c1: [2, 3], c2: [4, 3], p: [4, 0] }, { k: 'C', c1: [3, 3], c2: [1, 3], p: [0, 0] }] };
  assert.equal(selfIntersections(crossing).length, 1, 'two cubics that cross between their ends');
  assert.deepEqual(selfIntersections({ closed: true, start: [0, 0], segs: [{ k: 'C', c1: [3, 3], c2: [-3, 3], p: [0, 0] }] }), [], 'a single cubic back to its start');
});

test('joints: the real crossings of other tests are unchanged (bow tie, pentagram, stadium over itself) and inputs are not modified', () => {
  const bowTie = polygon([[0, 0], [2, 2], [2, 0], [0, 2]]);
  const frozen = JSON.parse(JSON.stringify(bowTie));
  const deepFreeze = (o) => (Object.values(o).forEach((v) => typeof v === 'object' && v !== null && deepFreeze(v)), Object.freeze(o));
  deepFreeze(bowTie);
  const hits = selfIntersections(bowTie);
  assert.equal(hits.length, 1);
  assert.deepEqual(bowTie, frozen);
  const star = polygon([0, 1, 2, 3, 4].map((i) => unit(Math.PI / 2 + (i * 4 * Math.PI) / 5)));
  assert.equal(selfIntersections(star).length, 5, 'a pentagram crosses itself five times');
  // a vertex that lies on another segment is still a hit between those two
  const touch = polygon([[0, 0], [4, 0], [4, 3], [2, 0], [0, 3]]);
  const t = selfIntersections(touch);
  assert.ok(t.some((h) => dist(h.p, [2, 0]) < 1e-9), 'the corner (2, 0) rests on the bottom edge');
  // the exact answer of segIntersections for neighbours is unchanged: the vertex is reported as before
  const v = segIntersections([0, 0], { k: 'L', p: [1, 0] }, [1, 0], { k: 'L', p: [1, 1] });
  assert.deepEqual(v.map((h) => [h.ta, h.tb]), [[1, 0]]);
});
