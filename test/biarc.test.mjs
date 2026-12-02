import test from 'node:test';
import assert from 'node:assert/strict';
import { cubicToArcs, subpathToLinesArcs } from '../src/core/geom/biarc.js';
import * as S from '../src/core/geom/seg.js';
import * as A from '../src/core/geom/arc.js';
import * as P from '../src/core/geom/path.js';
import { prng, rangeOf, near, nearPt, cubicAt, deepFreeze, clone } from './helpers.mjs';

/** Two-way deviation between a cubic and an L/A chain, by dense sampling of both. */
function deviation(p0, c, chain, nCubic = 1500, nArc = 250) {
  let worst = 0;
  for (let i = 0; i <= nCubic; i++) {
    const q = cubicAt(p0, c, i / nCubic);
    let best = Infinity;
    let st = p0;
    for (const s of chain) {
      best = Math.min(best, S.segNearest(st, s, q).d);
      st = s.p;
    }
    worst = Math.max(worst, best);
  }
  let st = p0;
  for (const s of chain) {
    for (let j = 0; j <= nArc; j++) worst = Math.max(worst, S.segNearest(p0, c, S.segPoint(st, s, j / nArc)).d);
    st = s.p;
  }
  return worst;
}

const angleBetween = (u, v) => Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));

/**
 * Tangent break at every join of a chain that starts at p0: { kink (rad), lineLen } where lineLen is the length of the
 * shortest adjacent line piece (Infinity when both neighbours are arcs).
 */
function joinKinks(p0, chain) {
  const out = [];
  let st = p0;
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = S.segTangentDir(st, chain[i], 1);
    const b = S.segTangentDir(chain[i].p, chain[i + 1], 0);
    let lineLen = Infinity;
    if (chain[i].k === 'L') lineLen = Math.min(lineLen, Math.hypot(chain[i].p[0] - st[0], chain[i].p[1] - st[1]));
    if (chain[i + 1].k === 'L') lineLen = Math.min(lineLen, Math.hypot(chain[i + 1].p[0] - chain[i].p[0], chain[i + 1].p[1] - chain[i].p[1]));
    out.push({ kink: angleBetween(a, b), lineLen });
    st = chain[i].p;
  }
  return out;
}

/** Largest tangent break in a chain (all kinds). */
const worstKink = (p0, chain) => joinKinks(p0, chain).reduce((m, j) => Math.max(m, j.kink), 0);

/**
 * True when the cubic has a turn tighter than 10 * tol somewhere (minimum radius of curvature by the textbook formula
 * |x'y'' - y'x''| / |B'|^3 on a dense sample, or a vanishing derivative): there a tangent break is not a defect, because the
 * whole hairpin fits inside the tolerance band.
 */
function hasTightTurn(p0, c, tol) {
  const N = 6000;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    const dx = 3 * u * u * (c.c1[0] - p0[0]) + 6 * u * t * (c.c2[0] - c.c1[0]) + 3 * t * t * (c.p[0] - c.c2[0]);
    const dy = 3 * u * u * (c.c1[1] - p0[1]) + 6 * u * t * (c.c2[1] - c.c1[1]) + 3 * t * t * (c.p[1] - c.c2[1]);
    const ddx = 6 * u * (c.c2[0] - 2 * c.c1[0] + p0[0]) + 6 * t * (c.p[0] - 2 * c.c2[0] + c.c1[0]);
    const ddy = 6 * u * (c.c2[1] - 2 * c.c1[1] + p0[1]) + 6 * t * (c.p[1] - 2 * c.c2[1] + c.c1[1]);
    const sp = Math.hypot(dx, dy);
    if (sp < 1e-9) return true;
    const radius = (sp * sp * sp) / Math.abs(dx * ddy - dy * ddx);
    if (radius < 10 * tol) return true;
  }
  return false;
}

const valid = (chain) => chain.every((s) => (s.k === 'L' || s.k === 'A') && s.p.every(Number.isFinite) && (s.k === 'L' || (Number.isFinite(s.b) && s.b !== 0)));

test('biarc: a straight cubic becomes exactly one line, whatever the handles', () => {
  const lineThirds = { k: 'C', c1: [1, 1], c2: [2, 2], p: [3, 3] };
  assert.deepEqual(cubicToArcs([0, 0], lineThirds, 0.001), [{ k: 'L', p: [3, 3] }]);
  const uneven = { k: 'C', c1: [0.5, 0.5], c2: [2.9, 2.9], p: [3, 3] };
  assert.deepEqual(cubicToArcs([0, 0], uneven, 0.001), [{ k: 'L', p: [3, 3] }]);
  const retracted = { k: 'C', c1: [0, 0], c2: [3, 3], p: [3, 3] };
  assert.deepEqual(cubicToArcs([0, 0], retracted, 0.001), [{ k: 'L', p: [3, 3] }]);
  // nearly straight (bow of 0.0002 with tol 0.001)
  const nearly = { k: 'C', c1: [1, 0.0002], c2: [2, 0.0002], p: [3, 0] };
  const r = cubicToArcs([0, 0], nearly, 0.001);
  assert.equal(r.length, 1);
  assert.equal(r[0].k, 'L');
  // tiny cubic
  const tiny = { k: 'C', c1: [1e-6, 0], c2: [1e-6, 1e-6], p: [0, 1e-6] };
  assert.equal(cubicToArcs([0, 0], tiny, 0.001).length, 1);
});

test('biarc: zero-length and retracted-handle cubics are handled', () => {
  assert.deepEqual(cubicToArcs([2, 2], { k: 'C', c1: [2, 2], c2: [2, 2], p: [2, 2] }, 0.01), [{ k: 'L', p: [2, 2] }]);
  // handles at the end points only (a straight line in disguise)
  assert.deepEqual(cubicToArcs([0, 0], { k: 'C', c1: [0, 0], c2: [5, 0], p: [5, 0] }, 0.01), [{ k: 'L', p: [5, 0] }]);
  // one retracted handle on a curve
  const c = { k: 'C', c1: [0, 0], c2: [4, 3], p: [4, 0] };
  const chain = cubicToArcs([0, 0], c, 0.005);
  assert.ok(valid(chain));
  assert.ok(deviation([0, 0], c, chain) <= 0.005 + 1e-9);
  // both handles equal
  const d = { k: 'C', c1: [2, 3], c2: [2, 3], p: [4, 0] };
  const chain2 = cubicToArcs([0, 0], d, 0.005);
  assert.ok(deviation([0, 0], d, chain2) <= 0.005 + 1e-9);
  // tol of zero or less is clamped
  assert.ok(cubicToArcs([0, 0], d, 0).length >= 1);
});

test('biarc: a circle piece cubic (from arcToCubics) comes back as ONE arc on the same circle', () => {
  const rng = prng(3);
  for (let n = 0; n < 60; n++) {
    const c = [rng() * 10 - 5, rng() * 10 - 5];
    const r = 0.3 + rng() * 8;
    const a0 = rng() * 6 - 3;
    const sweep = (0.2 + rng() * 1.3) * (rng() < 0.5 ? 1 : -1); // up to ~90 degrees: one piece
    const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
    const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
    const b = Math.tan(sweep / 4);
    const cubics = A.arcToCubics(p0, p1, b, Math.PI / 2);
    assert.equal(cubics.length, 1);
    const chain = cubicToArcs(p0, cubics[0], 0.001 * Math.max(1, r) * 0.5 + 3e-4 * r);
    assert.equal(chain.length, 1, `one arc (r=${r}, sweep=${sweep})`);
    assert.equal(chain[0].k, 'A');
    const info = A.arcInfo(p0, chain[0].p, chain[0].b);
    nearPt(info.c, c, 1e-5 * Math.max(1, r));
    near(info.r, r, 1e-5 * Math.max(1, r));
    near(info.sweep, sweep, 1e-5);
  }
});

test('biarc: the classic four-cubic circle becomes four arcs of one circle (circleOf works)', () => {
  const k = 0.5522847498307936;
  const r = 2.5;
  const cu = [
    { k: 'C', c1: [r, k * r], c2: [k * r, r], p: [0, r] },
    { k: 'C', c1: [-k * r, r], c2: [-r, k * r], p: [-r, 0] },
    { k: 'C', c1: [-r, -k * r], c2: [-k * r, -r], p: [0, -r] },
    { k: 'C', c1: [k * r, -r], c2: [r, -k * r], p: [r, 0] },
  ];
  const sp = { closed: true, start: [r, 0], segs: cu };
  const out = subpathToLinesArcs(sp, 0.001);
  assert.equal(out.segs.length, 4);
  assert.ok(out.segs.every((s) => s.k === 'A'));
  const circ = P.circleOf(out);
  assert.ok(circ, 'four arcs on one circle');
  near(circ.r, r, 1e-9);
  nearPt(circ.c, [0, 0], 1e-9);
  assert.deepEqual(out.segs[3].p, out.start, 'exactly closed');
});

test('biarc: random cubics stay within tol (dense two-way check), keep their ends and join smoothly (property test)', () => {
  const rng = prng(2024);
  const rr = rangeOf(rng);
  let arcs = 0;
  let lines = 0;
  for (let n = 0; n < 120; n++) {
    const p0 = [rr(-5, 5), rr(-5, 5)];
    const c = { k: 'C', c1: [rr(-6, 6), rr(-6, 6)], c2: [rr(-6, 6), rr(-6, 6)], p: [rr(-5, 5), rr(-5, 5)] };
    const tol = [0.1, 0.01, 0.001, 0.0001][n % 4];
    const chain = cubicToArcs(p0, c, tol);
    assert.ok(valid(chain), JSON.stringify(chain));
    assert.deepEqual(chain[chain.length - 1].p, c.p, 'ends exactly on the cubic end');
    const dev = deviation(p0, c, chain);
    assert.ok(dev <= tol + 1e-9, `deviation ${dev} > tol ${tol} for ${JSON.stringify({ p0, c })}`);
    for (const s of chain) s.k === 'A' ? arcs++ : lines++;
    // Joins between two arcs (the biarc construction) are G1; a join next to a line piece may break by about tol / length
    // (the line is a chord within tol of the cubic). Only a hairpin in the cubic itself may break more than that.
    let cusp = null;
    for (const j of joinKinks(p0, chain)) {
      const allowed = (j.lineLen === Infinity ? 0 : 20 * tol / j.lineLen) + 1e-5;
      if (j.kink > allowed) {
        cusp ??= hasTightTurn(p0, c, tol);
        assert.ok(cusp, `tangent break of ${j.kink} rad (allowed ${allowed}) without a tight turn in ${JSON.stringify({ p0, c })}`);
      }
    }
    // the start and end tangents of the chain are the cubic's tangents (exact for arcs, within tol / length for a line)
    const first = chain[0];
    const last = chain[chain.length - 1];
    const firstLen = Math.hypot(first.p[0] - p0[0], first.p[1] - p0[1]);
    const prevEnd = chain.length > 1 ? chain[chain.length - 2].p : p0;
    const lastLen = Math.hypot(last.p[0] - prevEnd[0], last.p[1] - prevEnd[1]);
    const dStart = angleBetween(S.segTangentDir(p0, first, 0), S.segTangentDir(p0, c, 0));
    const dEnd = angleBetween(S.segTangentDir(prevEnd, last, 1), S.segTangentDir(p0, c, 1));
    if (dStart > (first.k === 'L' ? 20 * tol / firstLen : 0) + 1e-5) assert.ok((cusp ??= hasTightTurn(p0, c, tol)), `start tangent off by ${dStart}`);
    if (dEnd > (last.k === 'L' ? 20 * tol / lastLen : 0) + 1e-5) assert.ok((cusp ??= hasTightTurn(p0, c, tol)), `end tangent off by ${dEnd}`);
  }
  assert.ok(arcs > 100 && lines >= 0);
});

test('biarc: S-curves (inflection) are split at the inflection and still fit', () => {
  const p0 = [0, 0];
  const c = { k: 'C', c1: [2, 3], c2: [4, -3], p: [6, 0] };
  for (const tol of [0.05, 0.005, 0.0005]) {
    const chain = cubicToArcs(p0, c, tol);
    assert.ok(valid(chain));
    assert.ok(deviation(p0, c, chain) <= tol + 1e-9);
    // arcs on both sides: positive and negative bulges
    assert.ok(chain.some((s) => s.k === 'A' && s.b > 0) && chain.some((s) => s.k === 'A' && s.b < 0));
    assert.ok(worstKink(p0, chain) < 1e-6, 'G1 across the inflection');
  }
});

test('biarc: straight overshoot (cusp on a line) and cusps are handled', () => {
  const over = { k: 'C', c1: [4, 0], c2: [4, 0], p: [1, 0] };
  const chain = cubicToArcs([0, 0], over, 0.001);
  assert.ok(chain.every((s) => s.k === 'L'));
  assert.ok(chain.length >= 2, 'goes out and comes back');
  assert.ok(deviation([0, 0], over, chain) <= 0.001 + 1e-9);
  // true cusp: handles crossed over
  const cusp = { k: 'C', c1: [3, 3], c2: [-1, 3], p: [2, 0] };
  const ch2 = cubicToArcs([0, 0], cusp, 0.002);
  assert.ok(valid(ch2));
  assert.ok(deviation([0, 0], cusp, ch2) <= 0.002 + 1e-9);
  // self-intersecting loop
  const loop = { k: 'C', c1: [4, 4], c2: [-3, 4], p: [1, 0] };
  const ch3 = cubicToArcs([0, 0], loop, 0.002);
  assert.ok(deviation([0, 0], loop, ch3) <= 0.002 + 1e-9);
});

test('biarc: huge and tiny cubics', () => {
  const big = { k: 'C', c1: [4000, 0], c2: [4000, 6000], p: [0, 6000] };
  const cb = cubicToArcs([0, 0], big, 0.001);
  assert.ok(valid(cb));
  assert.ok(deviation([0, 0], big, cb, 600, 60) <= 0.001 + 1e-6);
  assert.ok(cb.length < 400, `${cb.length} pieces`);
  const small = { k: 'C', c1: [0.002, 0.0], c2: [0.004, 0.003], p: [0.006, 0.003] };
  const cs = cubicToArcs([0, 0], small, 1e-5);
  assert.ok(valid(cs));
  assert.ok(deviation([0, 0], small, cs) <= 1e-5 + 1e-12);
});

test('biarc: pieces get smaller as the tolerance tightens, and never worse than the tolerance', () => {
  const c = { k: 'C', c1: [1, 5], c2: [5, 5], p: [6, 0] };
  let last = 0;
  for (const tol of [0.5, 0.05, 0.005, 0.0005]) {
    const chain = cubicToArcs([0, 0], c, tol);
    assert.ok(chain.length >= last, 'count does not shrink as tol tightens');
    last = chain.length;
    assert.ok(deviation([0, 0], c, chain) <= tol + 1e-9);
  }
  assert.ok(last <= 60, `${last} pieces at 0.0005`);
});

test('biarc: subpathToLinesArcs keeps lines and arcs, converts cubics, closes exactly, drops handles and zero-length pieces', () => {
  const sp = {
    closed: true,
    start: [0, 0],
    segs: [
      { k: 'L', p: [4, 0] },
      { k: 'A', p: [6, 2], b: Math.tan(Math.PI / 8) },
      { k: 'C', c1: [6, 5], c2: [3, 6], p: [1, 4] },
      { k: 'L', p: [1, 4] }, // zero length
      { k: 'C', c1: [0.3, 3], c2: [0, 2], p: [0, 0] },
    ],
  };
  const out = subpathToLinesArcs(sp, 0.002);
  assert.equal(out.closed, true);
  assert.deepEqual(out.segs[0], sp.segs[0]);
  assert.deepEqual(out.segs[1], sp.segs[1]);
  assert.ok(out.segs.every((s) => s.k === 'L' || s.k === 'A'));
  assert.deepEqual(out.segs[out.segs.length - 1].p, out.start);
  assert.equal(out.head, undefined);
  // no zero-length pieces
  let st = out.start;
  for (const s of out.segs) {
    assert.ok(s.p[0] !== st[0] || s.p[1] !== st[1]);
    st = s.p;
  }
  // area and length agree with the cubic version to within perimeter * tol
  const perim = P.subpathLength(sp);
  near(P.subpathLength(out), perim, perim * 0.002 * 2, 'length');
  near(P.subpathArea(out), P.subpathArea(sp), perim * 0.002 * 1.5, 'area');
  // open subpath with dangling handles
  const open = { closed: false, start: [0, 0], head: [-1, 0], tail: [9, 9], segs: [{ k: 'C', c1: [1, 2], c2: [2, 2], p: [3, 0] }] };
  const o2 = subpathToLinesArcs(open, 0.01);
  assert.equal(o2.closed, false);
  assert.equal(o2.head, undefined);
  assert.equal(o2.tail, undefined);
  // inputs untouched
  subpathToLinesArcs(deepFreeze(clone(sp)), 0.01);
});

test('biarc: an ellipse made of four cubics (a real non-circle) fits within tol with arcs', () => {
  const k = 0.5522847498307936;
  const rx = 4;
  const ry = 2;
  const cu = [
    { k: 'C', c1: [rx, k * ry], c2: [k * rx, ry], p: [0, ry] },
    { k: 'C', c1: [-k * rx, ry], c2: [-rx, k * ry], p: [-rx, 0] },
    { k: 'C', c1: [-rx, -k * ry], c2: [-k * rx, -ry], p: [0, -ry] },
    { k: 'C', c1: [k * rx, -ry], c2: [rx, -k * ry], p: [rx, 0] },
  ];
  const sp = { closed: true, start: [rx, 0], segs: cu };
  const out = subpathToLinesArcs(sp, 0.001);
  assert.ok(out.segs.every((s) => s.k === 'A'));
  assert.ok(out.segs.length > 4 && out.segs.length < 80, `${out.segs.length} arcs`);
  // every arc point lies within tol of the ellipse (x/rx)^2 + (y/ry)^2 = 1 (the cubic itself is off the ellipse by 2.7e-4 * r)
  let st = out.start;
  for (const s of out.segs) {
    for (let j = 0; j <= 20; j++) {
      const q = S.segPoint(st, s, j / 20);
      const f = Math.sqrt((q[0] / rx) ** 2 + (q[1] / ry) ** 2);
      assert.ok(Math.abs(f - 1) * Math.min(rx, ry) < 0.001 + 0.0006, 'near the ellipse');
    }
    st = s.p;
  }
});

test('biarc: speed - a thousand random cubics at 0.001 in a few seconds', () => {
  const rng = prng(5);
  const rr = rangeOf(rng);
  const t0 = Date.now();
  let pieces = 0;
  for (let n = 0; n < 1000; n++) {
    const p0 = [rr(-50, 50), rr(-50, 50)];
    const c = { k: 'C', c1: [p0[0] + rr(-20, 20), p0[1] + rr(-20, 20)], c2: [p0[0] + rr(-20, 20), p0[1] + rr(-20, 20)], p: [p0[0] + rr(-20, 20), p0[1] + rr(-20, 20)] };
    pieces += cubicToArcs(p0, c, 0.001).length;
  }
  assert.ok(Date.now() - t0 < 15000, `took ${Date.now() - t0} ms`);
  assert.ok(pieces > 1000);
});
