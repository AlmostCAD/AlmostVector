// Shared oracles for the core tests. Nothing here imports the code under test except where a test passes it in:
// the reference maths (circles from centre/radius, Bernstein cubics, shoelace polygons) is written independently.

import assert from 'node:assert/strict';

/** Seeded PRNG (mulberry32): rng() in [0, 1). */
export function prng(seed = 1) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rangeOf = (rng) => (a, b) => a + (b - a) * rng();

export function near(a, b, eps = 1e-9, msg = '') {
  assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b} (eps ${eps})`);
}
export function nearPt(a, b, eps = 1e-9, msg = '') {
  assert.ok(Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps, `${msg} [${a}] != [${b}] (eps ${eps})`);
}

/** Cubic Bezier point by the Bernstein form (reference for the code under test). */
export function cubicAt(p0, c, t) {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [w0 * p0[0] + w1 * c.c1[0] + w2 * c.c2[0] + w3 * c.p[0], w0 * p0[1] + w1 * c.c1[1] + w2 * c.c2[1] + w3 * c.p[1]];
}

/** An arc described from first principles: centre, radius, start angle, signed sweep -> { p0, seg } with bulge tan(sweep/4). */
export function arcFromCircle(c, r, a0, sweep) {
  const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
  const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
  return { p0, seg: { k: 'A', p: p1, b: Math.tan(sweep / 4) } };
}

/** Reference point of an arc made by arcFromCircle at fraction t. */
export function circlePoint(c, r, a0, sweep, t) {
  return [c[0] + r * Math.cos(a0 + sweep * t), c[1] + r * Math.sin(a0 + sweep * t)];
}

/** Shoelace area of a polygon given as points (open list; closed implicitly). */
export function shoelace(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Distance from point q to the polyline `poly` (list of points). */
export function distToPolyline(q, poly) {
  let best = Infinity;
  for (let j = 1; j < poly.length; j++) {
    const a = poly[j - 1];
    const b = poly[j];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]));
  }
  return best;
}

/** Polyline length. */
export function polyLength(poly) {
  let l = 0;
  for (let i = 1; i < poly.length; i++) l += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
  return l;
}

/** Samples any point function f(t) at n+1 parameters. */
export function sample(f, n) {
  const out = [];
  for (let i = 0; i <= n; i++) out.push(f(i / n));
  return out;
}

/** Bounding box of a point list. */
export function boxOf(pts) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pts) b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
  return b;
}

/** Deep clone through JSON. */
export const clone = (x) => JSON.parse(JSON.stringify(x));

/** Recursively freezes an object (to prove code does not mutate its inputs). */
export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

/** A random point in a box. */
export const randPt = (rng, lo = -5, hi = 5) => [lo + (hi - lo) * rng(), lo + (hi - lo) * rng()];

/**
 * A random segment of kind L, A or C starting at a random point, for property tests. `degenerate` mixes in zero-length
 * segments, coincident handles, straight cubics, near-180 degree and tiny arcs and cusps.
 */
export function randomSeg(rng, kind, { degenerate = true } = {}) {
  const p0 = randPt(rng);
  const mode = degenerate ? Math.floor(rng() * 10) : 9;
  if (kind === 'L') return { p0, seg: { k: 'L', p: mode === 0 ? [...p0] : randPt(rng) } };
  if (kind === 'A') {
    let sweep = (rng() * 2 - 1) * 3.1;
    if (mode === 0) sweep = 179.9 * (Math.PI / 180) * (rng() < 0.5 ? 1 : -1);
    if (mode === 1) sweep = 0.01 * (Math.PI / 180) * (rng() < 0.5 ? 1 : -1);
    let p = randPt(rng);
    if (Math.hypot(p[0] - p0[0], p[1] - p0[1]) < 0.2) p = [p0[0] + 1, p0[1] + 0.5];
    return { p0, seg: { k: 'A', p, b: Math.tan(sweep / 4) } };
  }
  let c1 = randPt(rng);
  let c2 = randPt(rng);
  let p = randPt(rng);
  if (mode === 0) c1 = [...p0]; // retracted start handle
  if (mode === 1) c2 = [...p]; // retracted end handle
  if (mode === 2) c1 = c2 = [...p0].map((v, i) => v + (p[i] - v) / 2); // coincident handles
  if (mode === 3) {
    // straight cubic
    c1 = [p0[0] + (p[0] - p0[0]) / 3, p0[1] + (p[1] - p0[1]) / 3];
    c2 = [p0[0] + (2 * (p[0] - p0[0])) / 3, p0[1] + (2 * (p[1] - p0[1])) / 3];
  }
  if (mode === 4) {
    // cusp-ish: handles crossed over
    c1 = [p[0], p[1]];
    c2 = [p0[0], p0[1]];
  }
  return { p0, seg: { k: 'C', c1, c2, p } };
}
