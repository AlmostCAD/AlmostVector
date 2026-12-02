// Offset Path (src/core/geom/offset.js and the path.offset command): grows or shrinks a shape by a distance, keeping lines
// and true arcs. The oracles are written here from first principles and do not use the code under test:
//   - the distance from a point to a line-and-arc outline (centre and radius from the chord and the bulge, angles by atan2);
//   - what an offset IS: round joins keep the points within d of the outline (or those farther than d, when shrinking);
//     miter and bevel joins are the union (or the difference) of a strip along every edge and a wedge at every corner;
//   - exact areas: the shoelace formula plus the circular segment of every arc, and Steiner's formulas for the area a
//     corner or an arc adds (so the area of an offset polygon is known in closed form);
//   - Clipper2 (another library, on a fine polygon) for the area of a whole result;
//   - the semigroup property: offsetting by a and then by b is offsetting by a + b.
// The command (path.offset) is tested at the end of the file, with undo and redo.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C2 from 'clipper2-js';
import { offsetSubpath, offsetPath, JOINS, OffsetError, DEFAULT_TOL } from '../src/core/geom/offset.js';
import { createSession } from '../src/core/engine.js';
import { getCommand } from '../src/core/commands/index.js';
import { createDoc, makePath, makeShapePath, makeGroup, findItem, validateDoc } from '../src/core/doc/model.js';
import { flattenSubpath, subpathWinding, circleOf, reverseSubpath } from '../src/core/geom/path.js';
import { selfIntersections } from '../src/core/geom/intersect.js';
import { prng, near, nearPt, deepFreeze, clone } from './helpers.mjs';
import { circle as circleSp, rect as rectSp, polygon, blob, starPolygon } from './spike/shapes.mjs';
import { crossingCount } from './spike/measure.mjs';
import { clipperKit } from './spike/engines.mjs';

const PI = Math.PI;
const TAU = 2 * PI;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const left = (v) => [-v[1], v[0]];
const L = (p) => ({ k: 'L', p });

// ------------------------------------------------------------------------------------------------- outlines, first principles

/** The edges of a closed or open subpath of lines and arcs: lines { p0, p1, t0, t1, len }, arcs also { c, r, theta } (signed sweep). */
function edgesOf(sp) {
  const out = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    const len = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
    if (s.k === 'L') {
      const t = [(s.p[0] - p0[0]) / len, (s.p[1] - p0[1]) / len];
      out.push({ k: 'L', p0, p1: s.p, t0: t, t1: t, len });
    } else {
      // chord len, bulge b = tan(sweep / 4): the centre is on the left of the chord for a positive bulge
      const u = [(s.p[0] - p0[0]) / len, (s.p[1] - p0[1]) / len];
      const h = ((len / 2) * (1 - s.b * s.b)) / (2 * s.b);
      const c = [(p0[0] + s.p[0]) / 2 + left(u)[0] * h, (p0[1] + s.p[1]) / 2 + left(u)[1] * h];
      const r = ((len / 2) * (1 + s.b * s.b)) / (2 * Math.abs(s.b));
      const theta = 4 * Math.atan(s.b);
      const sg = Math.sign(theta);
      const tangent = (q) => [(-(q[1] - c[1]) * sg) / r, ((q[0] - c[0]) * sg) / r];
      out.push({ k: 'A', p0, p1: s.p, c, r, theta, t0: tangent(p0), t1: tangent(s.p), len: r * Math.abs(theta) });
    }
    p0 = s.p;
  }
  return out;
}
const edgeList = (subpaths) => subpaths.flatMap(edgesOf);

/** The point at fraction t of an edge. */
function pointOn(e, t) {
  if (e.k === 'L') return [e.p0[0] + (e.p1[0] - e.p0[0]) * t, e.p0[1] + (e.p1[1] - e.p0[1]) * t];
  const a = Math.atan2(e.p0[1] - e.c[1], e.p0[0] - e.c[0]) + e.theta * t;
  return [e.c[0] + e.r * Math.cos(a), e.c[1] + e.r * Math.sin(a)];
}

/** Distance from q to one edge. */
function edgeDist(e, q) {
  if (e.k === 'L') {
    const v = [q[0] - e.p0[0], q[1] - e.p0[1]];
    const t = Math.max(0, Math.min(e.len, dot(v, e.t0)));
    return Math.hypot(v[0] - e.t0[0] * t, v[1] - e.t0[1] * t);
  }
  const sg = Math.sign(e.theta);
  let da = (Math.atan2(q[1] - e.c[1], q[0] - e.c[0]) - Math.atan2(e.p0[1] - e.c[1], e.p0[0] - e.c[0])) * sg;
  da = ((da % TAU) + TAU) % TAU;
  if (da <= Math.abs(e.theta)) return Math.abs(Math.hypot(q[0] - e.c[0], q[1] - e.c[1]) - e.r);
  return Math.min(Math.hypot(q[0] - e.p0[0], q[1] - e.p0[1]), Math.hypot(q[0] - e.p1[0], q[1] - e.p1[1]));
}
const distTo = (edges, q) => edges.reduce((m, e) => Math.min(m, edgeDist(e, q)), Infinity);

/** Box [x0, y0, x1, y1] round the outlines (sampled along every edge). */
function boxOfLoops(subpaths) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const e of edgeList(subpaths)) {
    for (let k = 0; k <= 24; k++) {
      const p = pointOn(e, k / 24);
      b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
    }
  }
  return b;
}
const sizeOf = (b) => Math.max(b[2] - b[0], b[3] - b[1]);

/** Exact signed area of a closed subpath of lines and arcs (counter-clockwise positive): shoelace plus the segment of every arc. */
function exactArea(sp) {
  let a = 0;
  let p0 = sp.start;
  for (const s of sp.segs) {
    a += (p0[0] * s.p[1] - s.p[0] * p0[1]) / 2;
    if (s.k === 'A') {
      const theta = 4 * Math.atan(s.b);
      const chord = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      a += (r * r * (theta - Math.sin(theta))) / 2;
    }
    p0 = s.p;
  }
  return a;
}
const areaOfLoops = (loops) => loops.reduce((a, l) => a + exactArea(l), 0);
const perimeterOf = (loops) => edgeList(loops).reduce((a, e) => a + e.len, 0);
/** The loop turned so that it runs counter-clockwise (material on its left). */
const ccw = (sp) => (exactArea(sp) < 0 ? reverseSubpath(sp) : sp);

const windingAt = (loops, q) => loops.reduce((w, sp) => w + subpathWinding(sp, q), 0);
function covers(subpaths, fillRule, q) {
  const w = windingAt(subpaths, q);
  return fillRule === 'evenodd' ? Math.abs(w) % 2 === 1 : w !== 0;
}
const countKinds = (loops) => loops.flatMap((l) => l.segs.map((s) => s.k)).reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {});

// ------------------------------------------------------------------------------------------- what an offset is, by definition

const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]];

/** Is q in the strip of width D on `side` (+1 left, -1 right) of edge e? */
function inStrip(e, side, D, q) {
  if (e.k === 'L') {
    const v = [q[0] - e.p0[0], q[1] - e.p0[1]];
    const t = dot(v, e.t0);
    if (t < 0 || t > e.len) return false;
    const s = cross(e.t0, v) * side;
    return s >= 0 && s <= D;
  }
  const sg = Math.sign(e.theta);
  let da = (Math.atan2(q[1] - e.c[1], q[0] - e.c[0]) - Math.atan2(e.p0[1] - e.c[1], e.p0[0] - e.c[0])) * sg;
  da = ((da % TAU) + TAU) % TAU;
  if (da > Math.abs(e.theta)) return false;
  const rr = Math.hypot(q[0] - e.c[0], q[1] - e.c[1]);
  // the left of a counter-clockwise arc is towards the centre
  return side * sg > 0 ? rr <= e.r && rr >= e.r - D : rr >= e.r && rr <= e.r + D;
}
function inConvex(poly, q) {
  let sgn = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = cross([b[0] - a[0], b[1] - a[1]], [q[0] - a[0], q[1] - a[1]]);
    if (c !== 0) {
      if (sgn === 0) sgn = Math.sign(c);
      else if (Math.sign(c) !== sgn) return false;
    }
  }
  return true;
}

/** The wedge at corner V (arriving in direction t1, leaving in t2) on `side` at distance D, as a membership function, or null when there is no gap. */
function wedge(V, t1, t2, side, D, join, miter) {
  const phi = Math.atan2(cross(t1, t2), dot(t1, t2));
  if (side === -1 ? phi <= 1e-9 : phi >= -1e-9) return null;
  const n1 = [left(t1)[0] * side, left(t1)[1] * side];
  const n2 = [left(t2)[0] * side, left(t2)[1] * side];
  const P1 = [V[0] + n1[0] * D, V[1] + n1[1] * D];
  const P2 = [V[0] + n2[0] * D, V[1] + n2[1] * D];
  if (join === 'round') {
    const turn = Math.sign(cross(n1, n2));
    return (q) => {
      const v = [q[0] - V[0], q[1] - V[1]];
      return Math.hypot(v[0], v[1]) <= D && cross(n1, v) * turn >= 0 && cross(v, n2) * turn >= 0;
    };
  }
  if (join === 'miter' && 1 / Math.cos(phi / 2) <= miter) {
    const k = D / (1 + dot(n1, n2));
    const T = [V[0] + (n1[0] + n2[0]) * k, V[1] + (n1[1] + n2[1]) * k];
    return (q) => inConvex([V, P1, T, P2], q);
  }
  return (q) => inConvex([V, P1, P2], q);
}

/** Strips along every edge of the loops (material on their left) on the side the offset moves to, and the wedges at the corners. */
function bodyPieces(loops, side, D, join, miter) {
  const pieces = [];
  for (const sp of loops) {
    const es = edgesOf(sp);
    es.forEach((e, i) => {
      pieces.push((q) => inStrip(e, side, D, q));
      const prev = es[(i + es.length - 1) % es.length];
      const w = wedge(e.p0, prev.t1, e.t0, side, D, join, miter);
      if (w) pieces.push(w);
    });
  }
  return pieces;
}
/** The definition of the offset of a region (loops: outer counter-clockwise, holes clockwise) by strips and wedges, as q -> boolean. */
function bodyOracle(loops, d, join, miter) {
  const pieces = bodyPieces(loops, d > 0 ? -1 : 1, Math.abs(d), join, miter);
  const inside = (q) => windingAt(loops, q) !== 0;
  return d > 0 ? (q) => inside(q) || pieces.some((f) => f(q)) : (q) => inside(q) && !pieces.some((f) => f(q));
}
/** The definition for round joins, by distance: points within d of the outline (grown), or inside and farther than d from it (shrunk). */
function roundOracle(subpaths, fillRule, d) {
  const edges = edgeList(subpaths);
  const D = Math.abs(d);
  return (q) => {
    const dist = distTo(edges, q);
    const inside = covers(subpaths, fillRule, q);
    return d > 0 ? inside || dist <= D : inside && dist > D;
  };
}
/** The band of half-width D round an open path: round joins and caps by distance, the others by strips, wedges and butt ends. */
function bandOracle(sp, D, join, miter) {
  const es = edgesOf(sp);
  if (join === 'round') return (q) => distTo(es, q) <= D;
  const pieces = [];
  es.forEach((e, i) => {
    pieces.push((q) => inStrip(e, 1, D, q) || inStrip(e, -1, D, q));
    if (i > 0) {
      const phi = Math.atan2(cross(es[i - 1].t1, e.t0), dot(es[i - 1].t1, e.t0));
      const w = wedge(e.p0, es[i - 1].t1, e.t0, phi > 0 ? -1 : 1, D, join, miter);
      if (w) pieces.push(w);
    }
  });
  return (q) => pieces.some((f) => f(q));
}

/** How many random points in the box the result and the definition disagree on (points near the definition's own edge are not judged). */
function disagreements(result, oracle, box, rng, n = 300, delta = 3e-4) {
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const q = [box[0] + rng() * (box[2] - box[0]), box[1] + rng() * (box[3] - box[1])];
    const want = oracle(q);
    if (NEIGHBOURS.some(([x, y]) => oracle([q[0] + x * delta, q[1] + y * delta]) !== want)) continue;
    const w = windingAt(result, q);
    if (w !== 0 && w !== 1) bad++; // outer loops counter-clockwise and holes clockwise: the winding number is 0 or 1 everywhere
    else if ((w === 1) !== want) bad++;
  }
  return bad;
}
const grown = (b, m) => [b[0] - m, b[1] - m, b[2] + m, b[3] + m];

// ------------------------------------------------------------------------------------------------------ what a result must be

/** The result is a list of valid closed subpaths of lines and arcs: finite, closed exactly, crossing nothing. */
function assertValid(loops, label = '', extent = 1) {
  assert.ok(Array.isArray(loops), label);
  for (const l of loops) {
    assert.equal(l.closed, true, `${label} loop is closed`);
    assert.ok(l.segs.length >= 1, `${label} loop has segments`);
    assert.ok(l.start.every(Number.isFinite), `${label} start is finite`);
    for (const s of l.segs) {
      assert.ok(s.k === 'L' || s.k === 'A', `${label} only lines and arcs (found ${s.k})`);
      assert.ok(s.p.every(Number.isFinite), `${label} end point is finite`);
      if (s.k === 'A') assert.ok(Number.isFinite(s.b) && s.b !== 0, `${label} arc bulge`);
    }
    const last = l.segs[l.segs.length - 1].p;
    assert.ok(last[0] === l.start[0] && last[1] === l.start[1], `${label} the last segment ends exactly at the start`);
    assert.ok(Math.abs(exactArea(l)) >= 5e-10, `${label} no sliver loop (${exactArea(l)})`);
  }
  const polys = loops.map((l) => flattenSubpath(l, 1e-6 * extent));
  assert.equal(crossingCount(polys, 2.5e-5 * extent), 0, `${label} the outline does not cross itself or another loop`);
}

/** Every point of the new outline is `D` from the old one (to `tol`), and the old outline keeps at least D from the new one. */
function assertAtDistance(orig, result, D, tol, label = '', thin = false) {
  const eo = edgeList(orig);
  const er = edgeList(result);
  for (const e of er) {
    for (const t of thin ? [0.3, 0.7] : [0.07, 0.25, 0.5, 0.75, 0.93]) {
      const dist = distTo(eo, pointOn(e, t));
      assert.ok(Math.abs(dist - D) <= tol, `${label} a point of the result is ${dist} from the original, not ${D}`);
    }
  }
  for (const e of eo) {
    for (const t of thin ? [0.5] : [0, 0.2, 0.5, 0.8]) {
      const dist = distTo(er, pointOn(e, t));
      assert.ok(dist >= D - tol, `${label} a point of the original is only ${dist} from the result, under ${D}`);
    }
  }
}

/** Arcs of the loops as { c, r } (radius and centre). */
const arcsOf = (loops) => edgeList(loops).filter((e) => e.k === 'A').map((e) => ({ c: e.c, r: e.r, theta: e.theta }));

// ---------------------------------------------------------------------------------------------- closed-form areas

/**
 * Area of a polygon (lines and tangent-continuous arcs, counter-clockwise) offset by d with the given join, while no two
 * features interact. Steiner: the edges add P d; a convex corner of turning angle phi adds a sector (round: phi / 2, miter:
 * tan(phi / 2) while the miter ratio 1 / cos(phi / 2) is within the limit, else bevel: sin(phi) / 2) times d^2; where the
 * offset edges overlap (a reflex corner when growing, a convex corner when shrinking) a kite of tan(|phi| / 2) d^2 is counted
 * twice; a reflex corner that shrinking cuts adds the same wedge as a convex one grows; an arc of sweep theta adds theta / 2 d^2.
 */
function steinerArea(sp, d, join = 'round', miter = 4) {
  const es = edgesOf(ccw(sp));
  const D = Math.abs(d);
  const wedgeArea = (phi) => {
    if (join === 'round') return phi / 2;
    if (join === 'miter' && 1 / Math.cos(phi / 2) <= miter) return Math.tan(phi / 2);
    return Math.sin(phi) / 2;
  };
  let sum = 0;
  let perimeter = 0;
  es.forEach((e, i) => {
    perimeter += e.len;
    if (e.k === 'A') sum += e.theta / 2;
    const prev = es[(i + es.length - 1) % es.length];
    const phi = Math.atan2(cross(prev.t1, e.t0), dot(prev.t1, e.t0));
    if (Math.abs(phi) < 1e-12) return;
    const convex = phi > 0;
    if (d > 0) sum += convex ? wedgeArea(phi) : -Math.tan(-phi / 2);
    else sum += convex ? Math.tan(phi / 2) : -wedgeArea(-phi);
  });
  return exactArea(ccw(sp)) + (d > 0 ? perimeter * D : -perimeter * D) + D * D * sum;
}

/** Area of the band of half-width D round an open polyline (lines and tangent-continuous arcs), while its parts do not interact. */
function bandArea(sp, D, join = 'round', miter = 4) {
  const es = edgesOf(sp);
  let sum = join === 'round' ? PI : 0; // the two half discs at the ends
  let length = 0;
  es.forEach((e, i) => {
    length += e.len;
    if (i === 0) return;
    const phi = Math.abs(Math.atan2(cross(es[i - 1].t1, e.t0), dot(es[i - 1].t1, e.t0)));
    if (phi < 1e-12) return;
    const w = join === 'round' ? phi / 2 : join === 'miter' && 1 / Math.cos(phi / 2) <= miter ? Math.tan(phi / 2) : Math.sin(phi) / 2;
    sum += w - Math.tan(phi / 2);
  });
  return 2 * length * D + D * D * sum;
}

// ------------------------------------------------------------------------------------------------------ Clipper2 as a witness

const kit = clipperKit(C2);

/** Union of many polygons, two halves at a time (one big Clipper2 union of hundreds of overlapping pieces can stall). */
function unionTree(paths, lo = 0, hi = paths.length) {
  if (hi - lo === 1) {
    const one = new C2.Paths64();
    one.push(paths[lo]);
    return one;
  }
  const mid = (lo + hi) >> 1;
  return C2.Clipper.Union(unionTree(paths, lo, mid), unionTree(paths, mid, hi), C2.FillRule.NonZero);
}

/**
 * Area of `subpaths` offset by d with round joins, from Clipper2 on fine polygons. The band of points within |d| of the outline
 * is the union of a polygon for every piece of it (a rectangle along a line, a ring sector along an arc, a disc at every
 * vertex); the region united with the band (d > 0) or minus it (d < 0) is the offset. Clipper2's own offsetting is not used:
 * the JavaScript port of it moves outlines by half the distance. Thin overlapping slivers confuse its union too, which is why
 * the pieces are big (a few dozen per shape) and not one rectangle per flattened edge.
 */
function clipperArea(subpaths, fillRule, d, { n = 1200, scale = 1e6 } = {}) {
  const D = Math.abs(d);
  const band = [];
  const push = (pts) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) a += cross(pts[i], pts[(i + 1) % pts.length]);
    const path = new C2.Path64();
    for (const q of a < 0 ? [...pts].reverse() : pts) path.push(new C2.Point64(Math.round(q[0] * scale), Math.round(q[1] * scale)));
    band.push(path);
  };
  const disc = (c) => {
    const th = TAU / n;
    const R = D * Math.sqrt(th / Math.sin(th)); // the radius at which the polygon has the area of the disc
    push(Array.from({ length: n }, (_, k) => [c[0] + R * Math.cos(k * th), c[1] + R * Math.sin(k * th)]));
  };
  for (const sp of subpaths) {
    for (const e of edgesOf(sp)) {
      disc(e.p0);
      if (e.k === 'L') {
        const m = [-e.t0[1] * D, e.t0[0] * D];
        push([[e.p0[0] - m[0], e.p0[1] - m[1]], [e.p1[0] - m[0], e.p1[1] - m[1]], [e.p1[0] + m[0], e.p1[1] + m[1]], [e.p0[0] + m[0], e.p0[1] + m[1]]]);
      } else {
        const a0 = Math.atan2(e.p0[1] - e.c[1], e.p0[0] - e.c[0]);
        const steps = Math.max(2, Math.ceil((Math.abs(e.theta) / TAU) * n));
        const rin = Math.max(0, e.r - D);
        const outer = [];
        const inner = [];
        for (let k = 0; k <= steps; k++) {
          const a = a0 + (e.theta * k) / steps;
          outer.push([e.c[0] + (e.r + D) * Math.cos(a), e.c[1] + (e.r + D) * Math.sin(a)]);
          inner.push([e.c[0] + rin * Math.cos(a), e.c[1] + rin * Math.sin(a)]);
        }
        push(rin > 0 ? [...outer, ...inner.reverse()] : [...outer, e.c]);
      }
    }
  }
  const region = kit.region({ subpaths, fillRule }, 5e-6, scale);
  return kit.area(kit.combine(d > 0 ? 'unite' : 'minusFront', region, unionTree(band)), scale);
}

// --------------------------------------------------------------------------------------------------------- shapes to try

/** A random simple closed shape of lines and arcs near the origin (counter-clockwise or clockwise, as it comes). */
function randomLinesArcs(rng, { R = 3, arcs = 0.4, nmin = 3, nmax = 9 } = {}) {
  for (let tries = 0; tries < 200; tries++) {
    const n = nmin + Math.floor(rng() * (nmax - nmin + 1));
    const angs = Array.from({ length: n }, () => rng() * TAU).sort((a, b) => a - b);
    let ok = true;
    for (let i = 0; i < n; i++) if ((angs[(i + 1) % n] - angs[i] + TAU) % TAU < 0.25) ok = false;
    if (!ok) continue;
    const pts = angs.map((a) => {
      const r = R * (0.45 + 0.55 * rng());
      return [r * Math.cos(a), r * Math.sin(a)];
    });
    const segs = pts.map((_, i) => {
      const p = pts[(i + 1) % n];
      if (rng() < arcs) return { k: 'A', p: [p[0], p[1]], b: (rng() < 0.5 ? -1 : 1) * (0.05 + 0.3 * rng()) };
      return L([p[0], p[1]]);
    });
    segs[n - 1].p = [pts[0][0], pts[0][1]];
    const sp = { closed: true, start: [pts[0][0], pts[0][1]], segs };
    if (selfIntersections(sp).length === 0) return sp;
  }
  throw new Error('no random shape');
}

/** A random open path of lines and arcs: a wandering chain of segments. */
function randomOpen(rng, { n = 2 + Math.floor(rng() * 6), arcs = 0.35 } = {}) {
  let p = [rng() * 6, rng() * 4];
  const start = p;
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = rng() * TAU;
    const len = 0.6 + rng() * 2.5;
    const q = [p[0] + Math.cos(a) * len, p[1] + Math.sin(a) * len];
    segs.push(rng() < arcs ? { k: 'A', p: q, b: (rng() < 0.5 ? -1 : 1) * (0.1 + 0.6 * rng()) } : L(q));
    p = q;
  }
  return { closed: false, start, segs };
}

/** A stadium: two straight sides and two half circles, counter-clockwise unless `ccwWise` is false. */
function slot(cx, cy, len, r, ccwWise = true) {
  const s = { closed: true, start: [cx - len / 2, cy - r], segs: [L([cx + len / 2, cy - r]), { k: 'A', p: [cx + len / 2, cy + r], b: 1 }, L([cx - len / 2, cy + r]), { k: 'A', p: [cx - len / 2, cy - r], b: 1 }] };
  return ccwWise ? s : reverseSubpath(s);
}
const open = (start, ...pts) => ({ closed: false, start, segs: pts.map(L) });
const sq = (x0, y0, x1, y1) => polygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const L_SHAPE = polygon([[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]]);
const U_CHANNEL = polygon([[0, 0], [5, 0], [5, 4], [4, 4], [4, 1], [1, 1], [1, 4], [0, 4]]);
const STAR5 = polygon(Array.from({ length: 10 }, (_, i) => [(i % 2 ? 1.2 : 3) * Math.cos((i * PI) / 5 + PI / 2), (i % 2 ? 1.2 : 3) * Math.sin((i * PI) / 5 + PI / 2)]));
const PLUS = polygon([[1, 0], [2, 0], [2, 1], [3, 1], [3, 2], [2, 2], [2, 3], [1, 3], [1, 2], [0, 2], [0, 1], [1, 1]]);

// ------------------------------------------------------------------------------------------------- the textbook cases

test('a circle grows and shrinks into ONE circle of radius r + d about the same centre, exactly', () => {
  for (const wise of [true, false]) {
    const sp = circleSp(1, -1, 2, wise, 0.7);
    for (const d of [0.5, 3, 25, 1e-3, -0.5, -1.5, -1.99]) {
      const out = offsetSubpath(sp, d);
      assert.equal(out.length, 1, `circle by ${d}: one loop`);
      assertValid(out, `circle by ${d}`, 2 * (2 + Math.abs(d)));
      assert.ok(out[0].segs.every((s) => s.k === 'A'), 'nothing but arcs');
      const c = circleOf(out[0], 1e-9);
      assert.ok(c, `circle by ${d}: the result is a whole circle`);
      nearPt(c.c, [1, -1], 1e-9, 'the centre does not move');
      near(c.r, 2 + d, 1e-9, `circle by ${d}: radius`);
      near(exactArea(out[0]), PI * (2 + d) * (2 + d), 1e-8 * Math.max(1, (2 + d) ** 2), 'counter-clockwise, area pi r^2');
    }
    for (const d of [-2, -2.5, -100]) assert.deepEqual(offsetSubpath(sp, d), [], `circle by ${d}: nothing is left`);
  }
});

test('a rectangle grown with round joins is a rounded rectangle: four sides moved out, four true quarter arcs of radius d at the corners', () => {
  for (const sp of [rectSp(0, 0, 4, 3), reverseSubpath(rectSp(0, 0, 4, 3))]) {
    const d = 0.5;
    const out = offsetSubpath(sp, d);
    assert.equal(out.length, 1);
    assertValid(out, 'rounded rectangle', 6);
    assert.deepEqual(countKinds(out), { L: 4, A: 4 });
    const es = edgeList(out);
    const arcs = es.filter((e) => e.k === 'A');
    const corners = [[0, 0], [4, 0], [4, 3], [0, 3]];
    for (const a of arcs) {
      near(a.r, d, 1e-12, 'arc radius is d');
      near(Math.abs(a.theta), PI / 2, 1e-12, 'a quarter turn');
      assert.ok(corners.some((c) => Math.hypot(a.c[0] - c[0], a.c[1] - c[1]) < 1e-12), `an arc is centred on a corner of the rectangle ([${a.c}])`);
    }
    assert.equal(new Set(arcs.map((a) => a.c.map((v) => v.toFixed(9)).join())).size, 4, 'one arc at each corner');
    // the straight sides are the old sides moved out by d
    const sides = es.filter((e) => e.k === 'L').map((e) => [e.p0, e.p1]);
    const hits = (pred) => sides.filter(([p, q]) => pred(p) && pred(q)).length;
    assert.equal(hits((p) => Math.abs(p[0] + 0.5) < 1e-12), 1, 'left side at x = -0.5');
    assert.equal(hits((p) => Math.abs(p[0] - 4.5) < 1e-12), 1, 'right side at x = 4.5');
    assert.equal(hits((p) => Math.abs(p[1] + 0.5) < 1e-12), 1, 'bottom side at y = -0.5');
    assert.equal(hits((p) => Math.abs(p[1] - 3.5) < 1e-12), 1, 'top side at y = 3.5');
    near(areaOfLoops(out), 12 + 14 * d + PI * d * d, 1e-12, 'area w h + P d + pi d^2');
    near(perimeterOf(out), 14 + TAU * d, 1e-12, 'perimeter P + 2 pi d');
    assert.ok(exactArea(out[0]) > 0, 'counter-clockwise whatever way the rectangle was drawn');
  }
});

test('a rounded rectangle keeps its corner centres: the corner arcs change radius by exactly d, and vanish into sharp corners when shrunk past them', () => {
  const sp = rectSp(0, 0, 6, 4, 0.5);
  const centres = [[0.5, 0.5], [5.5, 0.5], [5.5, 3.5], [0.5, 3.5]];
  const check = (d, radius) => {
    const out = offsetSubpath(sp, d);
    assert.equal(out.length, 1);
    assertValid(out, `rounded rect ${d}`, 7);
    const arcs = arcsOf(out);
    assert.equal(arcs.length, 4, `four corner arcs at ${d}`);
    for (const a of arcs) {
      near(a.r, radius, 1e-12, `corner radius at ${d}`);
      assert.ok(centres.some((c) => Math.hypot(a.c[0] - c[0], a.c[1] - c[1]) < 1e-12), 'same corner centre');
    }
    near(areaOfLoops(out), steinerArea(sp, d), 1e-11, `area at ${d}`);
  };
  check(0.25, 0.75);
  check(1.5, 2);
  check(-0.25, 0.25);
  check(-0.4, 0.1);
  // the corner arcs shrink to nothing: four straight sides remain
  for (const d of [-0.5, -0.75, -1.2]) {
    const out = offsetSubpath(sp, d);
    assert.equal(out.length, 1);
    assert.deepEqual(countKinds(out), { L: 4 }, `shrunk by ${-d}: a sharp rectangle`);
    near(areaOfLoops(out), (6 + 2 * d) * (4 + 2 * d), 1e-11, `sharp rectangle at ${d}`);
  }
});

test('shrinking past the half width leaves nothing; just short of it leaves a thin sliver, never a wrong shape', () => {
  const R = rectSp(0, 0, 4, 3);
  for (const d of [-1.5, -1.5000001, -1.6, -2, -10]) assert.deepEqual(offsetSubpath(R, d), [], `4 x 3 rectangle by ${d}`);
  const thin = offsetSubpath(R, -1.4);
  assert.equal(thin.length, 1);
  near(areaOfLoops(thin), 1.2 * 0.2, 1e-12);
  assert.deepEqual(countKinds(thin), { L: 4 });
  const sliver = offsetSubpath(R, -1.4999);
  assert.equal(sliver.length, 1);
  near(areaOfLoops(sliver), (4 - 2 * 1.4999) * (3 - 2 * 1.4999), 1e-9);
  // a slot (two sides, two half circles) dies at its radius
  assert.deepEqual(offsetSubpath(slot(0, 0, 4, 0.5), -0.5), []);
  assert.deepEqual(offsetSubpath(slot(0, 0, 4, 0.5), -0.6), []);
  const inner = offsetSubpath(slot(0, 0, 4, 0.5), -0.3);
  assert.equal(inner.length, 1);
  near(areaOfLoops(inner), 4 * 0.4 + PI * 0.04, 1e-11, 'slot shrunk by 0.3 is a slot of radius 0.2');
  // a ring: shrinking by half its thickness takes it away, growing by its hole radius closes the hole
  const ring = { subpaths: [circleSp(0, 0, 3), circleSp(0, 0, 1, false)], fillRule: 'nonzero' };
  assert.deepEqual(offsetPath(ring, -1), []);
  const closed = offsetPath(ring, 1);
  assert.equal(closed.length, 1, 'the hole closes');
  near(areaOfLoops(closed), PI * 16, 1e-8);
  const open1 = offsetPath(ring, 0.9);
  assert.equal(open1.length, 2);
  near(areaOfLoops(open1), PI * (3.9 ** 2 - 0.1 ** 2), 1e-8);
});

// ----------------------------------------------------------------------------------------------- closed-form areas

test('polygons: the area of the offset is known in closed form (Steiner), for every join, growing and shrinking', () => {
  const shapes = [
    { name: 'L', sp: L_SHAPE, ds: [0.1, 0.3, -0.1, -0.3, -0.45] },
    { name: 'U channel', sp: U_CHANNEL, ds: [0.2, 0.7, -0.2, -0.45] },
    { name: 'plus', sp: PLUS, ds: [0.1, 0.4, -0.1, -0.3] },
    { name: 'triangle', sp: polygon([[0, 0], [6, 0], [0, 4]]), ds: [0.3, 1, -0.3, -0.6] },
    { name: 'hexagon', sp: polygon(Array.from({ length: 6 }, (_, i) => [3 * Math.cos((i * PI) / 3), 3 * Math.sin((i * PI) / 3)])), ds: [0.2, 2, -0.2, -1.5] },
    { name: 'star', sp: STAR5, ds: [0.05, 0.2, -0.05, -0.15] },
  ];
  for (const { name, sp, ds } of shapes) {
    for (const join of JOINS) {
      for (const d of ds) {
        for (const wise of [true, false]) {
          const input = wise ? sp : reverseSubpath(sp);
          const out = offsetSubpath(input, d, { join, miter: 3 });
          assertValid(out, `${name} ${join} ${d}`, 12);
          near(areaOfLoops(out), steinerArea(sp, d, join, 3), 1e-9 * Math.max(1, Math.abs(steinerArea(sp, d, join, 3))), `${name} ${join} ${d}${wise ? '' : ' (drawn clockwise)'}`);
        }
      }
    }
  }
});

test('arcs: a slot, a rounded rectangle and a pie keep exact areas (tangent arcs add theta d^2 / 2)', () => {
  const slotSp = slot(2, 1, 5, 0.8);
  const pie = { closed: true, start: [0, 0], segs: [L([3, 0]), { k: 'A', p: [0, 3], b: Math.tan(PI / 8) }, L([0, 0])] }; // quarter disc, corner arcs not tangent
  for (const d of [0.2, 1.5, -0.3, -0.7]) {
    for (const join of JOINS) {
      const out = offsetSubpath(slotSp, d, { join });
      near(areaOfLoops(out), steinerArea(slotSp, d), 1e-10, `slot ${join} ${d}`);
      assert.equal(out.length, 1);
    }
  }
  // the pie is convex, with three corners where a line meets a line or an arc at an angle: growing it, each corner adds a
  // sector, so the closed form still holds; the arc stays a true arc of radius 3 + d about the same centre
  for (const d of [0.2, 0.5, 4]) {
    const out = offsetSubpath(pie, d);
    assertValid(out, `pie ${d}`, 12);
    const big = arcsOf(out).filter((a) => Math.abs(a.r - (3 + d)) < 1e-9);
    assert.equal(big.length, 1, 'one arc of radius 3 + d');
    nearPt(big[0].c, [0, 0], 1e-12);
    assertAtDistance([pie], out, d, 1e-6, `pie ${d}`);
    near(areaOfLoops(out), steinerArea(pie, d), 1e-10 * Math.max(1, steinerArea(pie, d)), `pie ${d}`);
  }
  for (const d of [-0.2, -0.5]) {
    const out = offsetSubpath(pie, d);
    assertValid(out, `pie ${d}`, 7);
    assertAtDistance([pie], out, -d, 1e-6, `pie ${d}`);
    const big = arcsOf(out).filter((a) => a.r > 1);
    assert.equal(big.length, 1);
    near(big[0].r, 3 + d, 1e-12);
  }
});

// ------------------------------------------------------------------------------------------- concave shapes

test('concave shapes (L, U channel, star, slotted plate) never produce an outline that crosses itself, for any distance and join', () => {
  const plate = { subpaths: [rectSp(0, 0, 10, 6), slot(5, 3, 4, 0.5, false), circleSp(1.5, 3, 0.4, false), circleSp(8.5, 3, 0.4, false)], fillRule: 'nonzero' };
  const shapes = [
    { name: 'L', item: { subpaths: [L_SHAPE], fillRule: 'nonzero' } },
    { name: 'U channel', item: { subpaths: [U_CHANNEL], fillRule: 'nonzero' } },
    { name: 'star', item: { subpaths: [STAR5], fillRule: 'nonzero' } },
    { name: 'slotted plate', item: plate },
  ];
  const ds = [-1.37, -0.93, -0.61, -0.42, -0.27, -0.11, 0.07, 0.19, 0.33, 0.48, 0.74, 1.13, 1.61, 2.9];
  const rng = prng(31);
  let cases = 0;
  for (const { name, item } of shapes) {
    const loops = item.subpaths.map(ccw);
    const region = item.subpaths.length === 1 ? loops : [ccw(item.subpaths[0]), ...item.subpaths.slice(1)];
    const box = boxOfLoops(item.subpaths);
    for (const join of JOINS) {
      for (const d of ds) {
        const out = offsetPath(item, d, { join, miter: 3 });
        cases++;
        const label = `${name} ${join} ${d}`;
        assertValid(out, label, sizeOf(box) + 2 * Math.abs(d));
        const oracle = join === 'round' ? roundOracle(item.subpaths, item.fillRule, d) : bodyOracle(region, d, join, 3);
        assert.equal(disagreements(out, oracle, grown(box, Math.abs(d) + 0.4), rng, 250), 0, `${label}: the outline is where the definition puts it`);
        if (join === 'round') assertAtDistance(item.subpaths, out, Math.abs(d), 1e-6, label);
      }
    }
  }
  assert.equal(cases, 4 * 3 * ds.length);
});

/** Closed-form area of the slotted plate offset by d while nothing interacts: the plate by Steiner, minus each hole taken as a solid moved the other way. */
function plateArea(d) {
  return steinerArea(rectSp(0, 0, 10, 6), d) - steinerArea(slot(5, 3, 4, 0.5), -d) - steinerArea(circleSp(1.5, 3, 0.4), -d) - steinerArea(circleSp(8.5, 3, 0.4), -d);
}

test('the slotted plate: holes shrink and close up as the plate grows, grow and bite into the border as it shrinks', () => {
  const plate = { subpaths: [rectSp(0, 0, 10, 6), slot(5, 3, 4, 0.5, false), circleSp(1.5, 3, 0.4, false), circleSp(8.5, 3, 0.4, false)], fillRule: 'nonzero' };
  const grow = offsetPath(plate, 0.1);
  assertValid(grow, 'plate grown', 11);
  assert.equal(grow.length, 4);
  const holes = grow.filter((l) => exactArea(l) < 0);
  assert.equal(holes.length, 3);
  const radii = holes.flatMap((h) => arcsOf([h]).map((a) => +a.r.toFixed(9)));
  assert.deepEqual([...new Set(radii)].sort(), [0.3, 0.4], 'the slot and the round holes lose d of their radius');
  near(areaOfLoops(grow), plateArea(0.1), 1e-9);
  const shrink = offsetPath(plate, -0.2);
  assert.equal(shrink.length, 4);
  near(areaOfLoops(shrink), plateArea(-0.2), 1e-9);
  // the small holes close at their radius, the slot at its half width (here the same, 0.4 and 0.5)
  assert.equal(offsetPath(plate, 0.45).length, 2, 'the outline and the slot are left');
  assert.equal(offsetPath(plate, 0.6).length, 1, 'only the outline');
  // shrinking grows the holes until they eat the border: one outline with bites out of it
  const bitten = offsetPath(plate, -1.9);
  assertValid(bitten, 'plate bitten', 10);
  assert.equal(disagreements(bitten, roundOracle(plate.subpaths, 'nonzero', -1.9), [-1, -1, 11, 7], prng(5), 400), 0);
});

// -------------------------------------------------------------------------------------------- random property tests

test('property: random line-and-arc shapes at random distances: every point of the new outline is exactly d away, nothing of the old outline is closer, the membership and the area (Clipper2) agree', () => {
  const rng = prng(2024);
  let cases = 0;
  let onSlices = 0;
  let witnessed = 0;
  for (let i = 0; i < 70; i++) {
    const sp = randomLinesArcs(rng);
    const box = boxOfLoops([sp]);
    for (const f of [0.1, -0.1, 0.4, -0.4, 1, -1]) {
      const d = f * (0.5 + rng());
      const D = Math.abs(d);
      const info = {};
      const out = offsetSubpath(sp, d, { info });
      cases++;
      if (info.engine === 'slices') onSlices++;
      const label = `shape ${i} d ${d.toFixed(4)}`;
      assertValid(out, label, sizeOf(box) + 2 * D);
      assertAtDistance([sp], out, D, 1e-6, label);
      assert.equal(disagreements(out, roundOracle([sp], 'nonzero', d), grown(box, D + 0.2), rng, 150), 0, `${label}: membership`);
      if (cases % 5 === 0) {
        const want = clipperArea([sp], 'nonzero', d);
        const got = areaOfLoops(out);
        const slack = 3e-4 * Math.max(1, want);
        assert.ok(Math.abs(got - want) <= slack, `${label}: area ${got} against Clipper2 ${want}`);
        witnessed++;
      }
    }
  }
  assert.ok(witnessed >= 80, `the Clipper2 witness looked at ${witnessed} results`);
  assert.ok(onSlices / cases >= 0.99, `the slicing way did ${onSlices} of ${cases}; the fallback is for rare cases`);
});

test('property: offsetting by a and then by b is offsetting by a + b, outward and inward (round joins stay exact)', () => {
  const rng = prng(808);
  for (let i = 0; i < 45; i++) {
    const sp = randomLinesArcs(rng);
    const sign = i % 2 ? -1 : 1;
    const a = sign * 0.08 * (0.5 + rng());
    const b = sign * 0.15 * (0.5 + rng());
    const once = offsetSubpath(sp, a + b);
    const first = offsetSubpath(sp, a);
    const twice = offsetPath({ subpaths: first, fillRule: 'nonzero' }, b);
    const label = `shape ${i} ${a.toFixed(3)} then ${b.toFixed(3)}`;
    assertValid(twice, label, 8);
    const A1 = areaOfLoops(once);
    const A2 = areaOfLoops(twice);
    assert.ok(Math.abs(A1 - A2) <= 1e-7 * Math.max(1, A1), `${label}: area ${A2} against ${A1}`);
    assert.equal(twice.length, once.length, `${label}: the same number of loops`);
    assert.equal(disagreements(twice, (q) => windingAt(once, q) !== 0, grown(boxOfLoops([sp]), 1.2), rng, 150), 0, `${label}: the same shape`);
  }
});

test('property: miter and bevel are nested with round: growing, bevel is inside round is inside miter; shrinking, the other way', () => {
  const rng = prng(55);
  for (let i = 0; i < 40; i++) {
    const sp = randomLinesArcs(rng);
    const box = boxOfLoops([sp]);
    for (const f of [0.15, -0.15, 0.5]) {
      const d = f * (0.5 + rng());
      const [bevel, round, miter, miter2] = [offsetSubpath(sp, d, { join: 'bevel' }), offsetSubpath(sp, d), offsetSubpath(sp, d, { join: 'miter', miter: 1e4 }), offsetSubpath(sp, d, { join: 'miter', miter: 2 })];
      const [A, B, C, M2] = [bevel, round, miter, miter2].map(areaOfLoops);
      const slack = 1e-9 * Math.max(1, Math.abs(B));
      const label = `shape ${i} d ${d.toFixed(3)}`;
      if (d > 0) assert.ok(A <= B + slack && B <= C + slack && A <= M2 + slack && M2 <= C + slack, `${label}: bevel ${A} <= round ${B} <= miter ${C}, miter(2) ${M2} between bevel and miter`);
      else assert.ok(A >= B - slack && B >= C - slack && A >= M2 - slack && M2 >= C - slack, `${label}: bevel ${A} >= round ${B} >= miter ${C}, miter(2) ${M2} between`);
      for (let k = 0; k < 60; k++) {
        const q = [box[0] - 1 + rng() * (box[2] - box[0] + 2), box[1] - 1 + rng() * (box[3] - box[1] + 2)];
        const [inA, inB, inC] = [bevel, round, miter].map((r) => windingAt(r, q) !== 0);
        if (d > 0) assert.ok(!inA || inB, `${label}: a point of the bevel result is in the round result`);
        if (d > 0) assert.ok(!inB || inC, `${label}: a point of the round result is in the miter result`);
        if (d < 0) assert.ok(!inC || inB, `${label}: a point of the miter result is in the round result`);
        if (d < 0) assert.ok(!inB || inA, `${label}: a point of the round result is in the bevel result`);
      }
    }
  }
});

test('property: miter and bevel results are where the definition (strips and corner wedges) puts them, polygons and arcs, growing and shrinking', () => {
  const rng = prng(909);
  let cases = 0;
  for (let i = 0; i < 40; i++) {
    const sp = ccw(randomLinesArcs(rng));
    const box = boxOfLoops([sp]);
    const minR = Math.min(...edgesOf(sp).filter((e) => e.k === 'A').map((e) => e.r), 10);
    for (const join of ['miter', 'bevel']) {
      for (const d of [0.05, 0.12, -0.05, -0.12].map((x) => x * (0.5 + rng())).filter((x) => Math.abs(x) < 0.45 * minR)) {
        const out = offsetSubpath(sp, d, { join, miter: 3 });
        cases++;
        const label = `shape ${i} ${join} ${d.toFixed(4)}`;
        assertValid(out, label, sizeOf(box) + 1);
        assert.equal(disagreements(out, bodyOracle([sp], d, join, 3), grown(box, 0.6), rng, 250), 0, label);
      }
    }
  }
  assert.ok(cases > 150, `${cases} cases`);
});

test('property: shapes drawn with cubics are followed within the tolerance: result points are d away to 2e-4 + tol, the result is lines and arcs only', () => {
  const rng = prng(404);
  for (let i = 0; i < 10; i++) {
    const sp = blob(rng, 0, 0, 2);
    const fine = flattenSubpath(sp, 5e-5);
    const polyline = { closed: true, start: fine[0], segs: fine.slice(1).map(L) };
    const box = boxOfLoops([polyline]);
    for (const d of [0.15 * (0.5 + rng()), -0.15 * (0.5 + rng()), 0.6 * (0.5 + rng())]) {
      const out = offsetSubpath(sp, d);
      const D = Math.abs(d);
      const label = `blob ${i} d ${d.toFixed(3)}`;
      assertValid(out, label, 8);
      assert.ok(out.every((l) => l.segs.every((s) => s.k !== 'C')), `${label}: no cubics left`);
      assertAtDistance([polyline], out, D, 2e-4 + DEFAULT_TOL, label, true);
      // points within a few thousandths of the exact outline are not judged: the lines and arcs follow the cubics to the tolerance
      assert.equal(disagreements(out, roundOracle([polyline], 'nonzero', d), grown(box, D + 0.2), rng, 100, 2e-3), 0, label);
    }
  }
  // a tighter tolerance follows the cubics more closely
  const sp = blob(prng(3), 0, 0, 2);
  const fine = flattenSubpath(sp, 2e-6);
  const polyline = { closed: true, start: fine[0], segs: fine.slice(1).map(L) };
  assertAtDistance([polyline], offsetSubpath(sp, 0.2, { tol: 2e-5 }), 0.2, 5e-5, 'tol 2e-5');
});

test('the classic four-cubic circle offsets into one circle of the right radius (to the tolerance)', () => {
  const k = 0.5522847498307936;
  const r = 1.5;
  const cub = (c1, c2, p) => ({ k: 'C', c1, c2, p });
  const sp = { closed: true, start: [r, 0], segs: [cub([r, k * r], [k * r, r], [0, r]), cub([-k * r, r], [-r, k * r], [-r, 0]), cub([-r, -k * r], [-k * r, -r], [0, -r]), cub([k * r, -r], [r, -k * r], [r, 0])] };
  for (const d of [0.4, -0.4]) {
    const out = offsetSubpath(sp, d);
    assert.equal(out.length, 1);
    const es = edgeList(out);
    assert.ok(es.every((e) => e.k === 'A'));
    for (const e of es) {
      assert.ok(Math.abs(e.r - (r + d)) < 1e-3, `radius ${e.r} for ${r + d}`);
      assert.ok(Math.hypot(e.c[0], e.c[1]) < 1e-3, 'centre');
    }
  }
});

// -------------------------------------------------------------------------------------------------- compound paths

test('compound paths: holes move the opposite way, overlaps are united, the fill rule decides what is a hole', () => {
  const ringEO = { subpaths: [circleSp(0, 0, 3), circleSp(0, 0, 1)], fillRule: 'evenodd' };
  const out = offsetPath(ringEO, 0.5);
  assert.equal(out.length, 2);
  const [outer, hole] = [...out].sort((a, b) => exactArea(b) - exactArea(a));
  near(circleOf(outer, 1e-9).r, 3.5, 1e-9);
  near(circleOf(hole, 1e-9).r, 0.5, 1e-9);
  assert.ok(exactArea(outer) > 0 && exactArea(hole) < 0, 'the hole runs clockwise');
  const shrunk = offsetPath(ringEO, -0.5);
  const [o2, h2] = [...shrunk].sort((a, b) => exactArea(b) - exactArea(a));
  near(circleOf(o2, 1e-9).r, 2.5, 1e-9);
  near(circleOf(h2, 1e-9).r, 1.5, 1e-9);
  // the same two counter-clockwise circles under the nonzero rule are a solid disc: the inner circle is not a hole
  const solid = offsetPath({ subpaths: ringEO.subpaths, fillRule: 'nonzero' }, 0.5);
  assert.equal(solid.length, 1);
  near(circleOf(solid[0], 1e-9).r, 3.5, 1e-9);
  // two overlapping circles are one shape: its outline is offset, whatever lies inside it does not matter
  const pair = [circleSp(0, 0, 2), circleSp(3, 1, 1.5)];
  const two = offsetPath({ subpaths: pair, fillRule: 'nonzero' }, 0.4);
  assert.equal(two.length, 1);
  assertValid(two, 'two circles', 9);
  assert.deepEqual(Object.keys(countKinds(two)), ['A']);
  arcsOf(two).forEach((a) => assert.ok(Math.abs(a.r - 2.4) < 1e-9 || Math.abs(a.r - 1.9) < 1e-9, `an arc of radius ${a.r}`));
  assertAtDistance(pair, two, 0.4, 1e-6, 'two circles');
  assert.equal(disagreements(two, roundOracle(pair, 'nonzero', 0.4), [-3, -3, 6, 5], prng(9), 400), 0);
  // two separate shapes stay two, and grow into one when they meet (the gap is 1: it closes at 0.5)
  const apart = { subpaths: [sq(0, 0, 2, 2), sq(3, 0, 5, 2)], fillRule: 'nonzero' };
  assert.equal(offsetPath(apart, 0.3).length, 2);
  const joined = offsetPath(apart, 0.7);
  assert.equal(joined.length, 1);
  assertValid(joined, 'joined', 7);
  assert.equal(disagreements(joined, roundOracle(apart.subpaths, 'nonzero', 0.7), [-1.5, -1.5, 6.5, 3.5], prng(4), 400), 0);
  assert.ok(Math.abs(areaOfLoops(joined) - clipperArea(apart.subpaths, 'nonzero', 0.7)) < 2e-4 * 12);
  assert.equal(offsetPath(apart, -0.4).length, 2);
  // an island inside a hole inside a plate: the island grows while the hole narrows, until the ring between them is gone
  const nested = { subpaths: [sq(0, 0, 12, 12), reverseSubpath(sq(2, 2, 10, 10)), sq(4, 4, 8, 8)], fillRule: 'nonzero' };
  for (const [d, loops] of [[0.5, 3], [0.9, 3], [1.2, 1], [-0.5, 3], [-1.5, 1]]) {
    const n = offsetPath(nested, d);
    assertValid(n, `nested ${d}`, 16);
    assert.equal(n.length, loops, `nested by ${d}: ${loops} loops`);
    assert.equal(disagreements(n, roundOracle(nested.subpaths, 'nonzero', d), [-3, -3, 15, 15], prng(2), 300), 0, `nested by ${d}`);
  }
  near(areaOfLoops(offsetPath(nested, -1.5)), 1, 1e-12, 'only the island is left, as a 1 x 1 square');
});

test('a path with closed and open subpaths offsets both; the band round the open one is united with the grown shape', () => {
  const line = open([6, 1.5], [10, 1.5]);
  const item = { subpaths: [sq(0, 0, 4, 3), line], fillRule: 'nonzero' };
  const out = offsetPath(item, 0.5);
  assertValid(out, 'closed + open', 12);
  assert.equal(out.length, 2);
  near(areaOfLoops(out), steinerArea(sq(0, 0, 4, 3), 0.5) + bandArea(line, 0.5), 1e-9);
  // they run into each other once the distance is large enough (the gap is 2): one outline
  const merged = offsetPath(item, 1.3);
  assertValid(merged, 'merged', 14);
  assert.equal(merged.length, 1);
  const oracle = (q) => covers([sq(0, 0, 4, 3)], 'nonzero', q) || distTo(edgeList([sq(0, 0, 4, 3), line]), q) <= 1.3;
  assert.equal(disagreements(merged, oracle, [-2, -2, 12, 5], prng(4), 400), 0);
  // shrinking shrinks the closed one; an open path has no inside, so its band is the same as for a growing distance
  const shrunk = offsetPath(item, -0.5);
  assert.equal(shrunk.length, 2);
  near(areaOfLoops(shrunk), 3 * 2 + bandArea(line, 0.5), 1e-9);
});

// --------------------------------------------------------------------------------------------------------- open paths

test('an open path gives ONE closed outline: a line is a stadium (two sides, two half circles); with miter or bevel the ends are flat', () => {
  const line = open([0, 0], [4, 0]);
  const out = offsetSubpath(line, 0.5);
  assert.equal(out.length, 1);
  assertValid(out, 'stadium', 5);
  assert.deepEqual(countKinds(out), { L: 2, A: 2 });
  near(areaOfLoops(out), 2 * 4 * 0.5 + PI * 0.25, 1e-12);
  near(perimeterOf(out), 8 + PI, 1e-12);
  assert.ok(exactArea(out[0]) > 0, 'counter-clockwise');
  for (const a of arcsOf(out)) {
    near(a.r, 0.5, 1e-12);
    near(Math.abs(a.theta), PI, 1e-12);
  }
  // the same line drawn the other way gives the same stadium; so does a negative distance (an open path has no inside)
  for (const other of [offsetSubpath(open([4, 0], [0, 0]), 0.5), offsetSubpath(line, -0.5)]) {
    assert.equal(other.length, 1);
    near(areaOfLoops(other), areaOfLoops(out), 1e-12);
  }
  for (const join of ['miter', 'bevel']) {
    const flat = offsetSubpath(line, 0.5, { join });
    assert.equal(flat.length, 1);
    assert.deepEqual(countKinds(flat), { L: 4 }, `${join}: a plain 4 x 1 rectangle`);
    near(areaOfLoops(flat), 4, 1e-12);
  }
  // a half circle path: two concentric arcs and two half-disc caps
  const arcPath = { closed: false, start: [2, 0], segs: [{ k: 'A', p: [-2, 0], b: Math.tan(PI / 4) }] };
  const bow = offsetSubpath(arcPath, 0.5);
  assert.equal(bow.length, 1);
  assertValid(bow, 'bow', 6);
  near(areaOfLoops(bow), bandArea(arcPath, 0.5), 1e-11);
  near(areaOfLoops(bow), 2 * PI * 2 * 0.5 + PI * 0.25, 1e-11);
  assert.deepEqual(arcsOf(bow).map((a) => +a.r.toFixed(9)).sort(), [0.5, 0.5, 1.5, 2.5]);
});

test('open polylines: the area of the band is known in closed form for every join', () => {
  const paths = [
    open([0, 0], [4, 0], [4, 3]),
    open([0, 0], [3, 1], [6, 0], [9, 2]),
    open([0, 0], [4, 0], [4, 3], [1, 3], [1, 1.5]),
    { closed: false, start: [0, 0], segs: [L([4, 0]), { k: 'A', p: [7, 3], b: Math.tan(PI / 8) }, L([7, 8])] }, // a line, then a tangent quarter turn (a smooth path), then a line
  ];
  for (const [n, sp] of paths.entries()) {
    for (const join of JOINS) {
      for (const D of [0.05, 0.3]) {
        const out = offsetSubpath(sp, D, { join, miter: 3 });
        assertValid(out, `path ${n} ${join} ${D}`, 12);
        assert.equal(out.length, 1);
        near(areaOfLoops(out), bandArea(sp, D, join, 3), 1e-9, `path ${n} ${join} ${D}`);
      }
    }
  }
});

test('property: random open paths: the outline is closed, every point of it is d from the path, the path keeps d from it, the band is where the definition says', () => {
  const rng = prng(5);
  let cases = 0;
  let onSlices = 0;
  for (let i = 0; i < 60; i++) {
    const sp = randomOpen(rng);
    const box = boxOfLoops([sp]);
    for (const join of JOINS) {
      for (const f of [0.05, 0.2, 0.6]) {
        const D = f * (0.6 + rng());
        const info = {};
        const out = offsetSubpath(sp, D, { join, miter: 3, info });
        cases++;
        if (info.engine === 'slices') onSlices++;
        const label = `path ${i} ${join} ${D.toFixed(3)}`;
        assertValid(out, label, sizeOf(box) + 2 * D);
        if (join === 'round') assertAtDistance([sp], out, D, 1e-6, label);
        assert.equal(disagreements(out, bandOracle(sp, D, join, 3), grown(box, D + 0.2), rng, 220), 0, `${label}: the band`);
      }
    }
  }
  assert.ok(onSlices / cases >= 0.97, `the slicing way did ${onSlices} of ${cases}`);
});

test('open paths that retrace themselves, cross themselves or come back to their start are still bands (one outline, no loops lost)', () => {
  const cases = {
    'there and back': open([0, 0], [4, 0], [0, 0]),
    'out, up, and back down the same side': open([0, 0], [4, 0], [4, 3], [4, 1]),
    'a square traced twice': open([0, 0], [4, 0], [4, 3], [0, 3], [0, 0], [4, 0], [4, 3], [0, 3], [0, 0]),
    zigzag: open([0, 0], [1, 1], [2, 0], [3, 1], [4, 0]),
    'a tight hairpin': open([0, 0], [4, 0], [4, 0.3], [0, 0.3]),
    'a figure X': open([0, 0], [4, 4], [4, 0], [0, 4]),
    'a square outline, open': open([0, 0], [4, 0], [4, 3], [0, 3], [0, 0]),
    'an arc and back': { closed: false, start: [0, 0], segs: [{ k: 'A', p: [3, 0], b: 0.5 }, { k: 'A', p: [0, 0], b: -0.5 }] },
  };
  const rng = prng(12);
  for (const [name, sp] of Object.entries(cases)) {
    const box = boxOfLoops([sp]);
    for (const join of JOINS) {
      for (const D of [0.05, 0.3, 0.8]) {
        const out = offsetSubpath(sp, D, { join, miter: 3 });
        const label = `${name} ${join} ${D}`;
        assert.ok(out.length >= 1, label);
        assertValid(out, label, 6 + 2 * D);
        assert.equal(disagreements(out, bandOracle(sp, D, join, 3), grown(box, D + 0.2), rng, 250), 0, `${label}: the band`);
      }
    }
  }
});

// -------------------------------------------------------------------------------------------------- miter and bevel

test('miter and bevel on a rectangle: a sharp rectangle, an octagon-like cut; shrinking gives the same rectangle for every join', () => {
  const R = rectSp(0, 0, 4, 3);
  const miter = offsetSubpath(R, 0.5, { join: 'miter' });
  assert.deepEqual(countKinds(miter), { L: 4 });
  near(areaOfLoops(miter), 5 * 4, 1e-12);
  const bevel = offsetSubpath(R, 0.5, { join: 'bevel' });
  assert.deepEqual(countKinds(bevel), { L: 8 });
  near(areaOfLoops(bevel), 5 * 4 - 4 * 0.5 * 0.25, 1e-12, 'each corner cut by a right triangle with legs d');
  const round = offsetSubpath(R, 0.5);
  const A = [bevel, round, miter].map(areaOfLoops);
  assert.ok(A[0] < A[1] && A[1] < A[2], `bevel ${A[0]} < round ${A[1]} < miter ${A[2]}`);
  for (const join of JOINS) {
    const small = offsetSubpath(R, -0.5, { join });
    assert.deepEqual(countKinds(small), { L: 4 }, `${join}: shrinking a convex shape needs no join`);
    near(areaOfLoops(small), 3 * 2, 1e-12);
  }
  // the reflex corner of an L: grown, the miter makes a sharp inside corner; shrunk, the join matters there instead
  const grow = (join) => areaOfLoops(offsetSubpath(L_SHAPE, 0.2, { join }));
  const shrink = (join) => areaOfLoops(offsetSubpath(L_SHAPE, -0.2, { join }));
  assert.ok(grow('bevel') < grow('round') && grow('round') < grow('miter'));
  assert.ok(shrink('miter') < shrink('round') && shrink('round') < shrink('bevel'));
});

test('the miter limit: a sharp tip is mitered while its ratio 1 / sin(angle / 2) is within the limit, and bevelled beyond it', () => {
  const tri = polygon([[-1, 0], [1, 0], [0, 3]]); // apex 36.87 degrees: ratio sqrt(10) = 3.1623
  const ratio = Math.sqrt(10);
  const D = 0.1;
  const top = (r) => Math.max(...r.flatMap((l) => [l.start, ...l.segs.map((s) => s.p)]).map((p) => p[1]));
  const tip = offsetSubpath(tri, D, { join: 'miter', miter: 4 });
  near(top(tip), 3 + D * ratio, 1e-12, 'within the limit of 4: the tip is the miter point');
  const cut = offsetSubpath(tri, D, { join: 'miter', miter: 3 });
  near(top(cut), 3 + D / ratio, 1e-12, 'over the limit of 3: bevelled at distance d from the apex along each edge normal');
  assert.equal(cut[0].segs.length, tip[0].segs.length + 1, 'the bevel has one more corner than the miter');
  near(top(offsetSubpath(tri, D, { join: 'miter', miter: ratio + 1e-9 })), 3 + D * ratio, 1e-9, 'right at the limit: mitered');
  near(top(offsetSubpath(tri, D, { join: 'miter', miter: ratio - 1e-9 })), 3 + D / ratio, 1e-9, 'just over the limit: bevelled');
  near(top(offsetSubpath(tri, D, { join: 'miter', miter: 1 })), 3 + D / ratio, 1e-12, 'a limit of 1 bevels everything but straight joins');
  near(top(offsetSubpath(tri, D, { join: 'bevel', miter: 100 })), top(cut), 1e-12, 'the limit is not used by bevel joins');
  // exact areas follow the same rule
  near(areaOfLoops(tip), steinerArea(tri, D, 'miter', 4), 1e-12);
  near(areaOfLoops(cut), steinerArea(tri, D, 'miter', 3), 1e-12);
  assert.ok(areaOfLoops(cut) < areaOfLoops(tip));
  // a stroke-like open path: the same rule at its corners
  const sharp = open([0, 0], [4, 0.6], [0, 1.2]);
  const phi = Math.PI - 2 * Math.atan(0.6 / 4); // turning angle; ratio 1 / cos(phi / 2)
  const r = 1 / Math.cos(phi / 2);
  assert.ok(r > 4, `the sharp corner's ratio is ${r}`);
  const bevelled = offsetSubpath(sharp, 0.2, { join: 'miter', miter: 4 });
  const mitered = offsetSubpath(sharp, 0.2, { join: 'miter', miter: r + 0.01 });
  assert.ok(areaOfLoops(mitered) > areaOfLoops(bevelled));
  near(areaOfLoops(bevelled), bandArea(sharp, 0.2, 'miter', 4), 1e-9);
  near(areaOfLoops(mitered), bandArea(sharp, 0.2, 'miter', r + 0.01), 1e-9);
});

test('smooth shapes do not care about the join: a circle, a slot and a rounded rectangle give the same result for round, miter and bevel', () => {
  for (const sp of [circleSp(0, 0, 2), slot(0, 0, 4, 0.8), rectSp(0, 0, 6, 4, 0.9)]) {
    for (const d of [0.3, -0.3]) {
      const ref = offsetSubpath(sp, d);
      for (const join of ['miter', 'bevel']) {
        const out = offsetSubpath(sp, d, { join });
        assert.equal(out.length, ref.length);
        near(areaOfLoops(out), areaOfLoops(ref), 1e-12, `${join} ${d}`);
        assert.deepEqual(countKinds(out), countKinds(ref), `${join} ${d}: the same kinds of segment`);
      }
    }
  }
});

// -------------------------------------------------------------------------------------------- small things

test('a distance too small to see changes nothing: a closed shape comes back as it is, an open path gives no outline', () => {
  const R = rectSp(0, 0, 4, 3);
  for (const d of [1e-9, -1e-9, 1e-12]) {
    const out = offsetSubpath(R, d);
    assert.equal(out.length, 1);
    near(areaOfLoops(out), 12, 1e-8);
    assert.deepEqual(offsetSubpath(open([0, 0], [4, 0]), d), []);
  }
  // but a small distance that can be seen is done properly, with every join
  for (const join of JOINS) {
    for (const d of [1e-6, 1e-5, 1e-4, -1e-4]) {
      const out = offsetSubpath(rectSp(0, 0, 4, 3, 0.5), d, { join });
      assertValid(out, `${join} ${d}`, 5);
      near(areaOfLoops(out), steinerArea(rectSp(0, 0, 4, 3, 0.5), d), 1e-7, `${join} ${d}`);
    }
  }
});

test('zero distance returns the shape; shapes at any size and place are offset by the same rules', () => {
  const R = rectSp(0, 0, 4, 3);
  const zero = offsetSubpath(R, 0);
  assert.equal(zero.length, 1);
  near(areaOfLoops(zero), 12, 1e-12);
  const scenes = [
    ['tiny shape', rectSp(0, 0, 0.01, 0.01), 0.002],
    ['huge shape', rectSp(0, 0, 5000, 3000), 0.5],
    ['far from the origin', rectSp(100000, 100000, 100004, 100003), 0.5],
    ['huge distance', rectSp(0, 0, 4, 3), 1000],
    ['negative coordinates', rectSp(-80, -60, -76, -57), 0.5],
  ];
  for (const [name, sp, d] of scenes) {
    const out = offsetSubpath(sp, d);
    const b = boxOfLoops([sp]);
    const w = b[2] - b[0];
    const h = b[3] - b[1];
    assert.equal(out.length, 1, name);
    assert.deepEqual(countKinds(out), { L: 4, A: 4 }, name);
    near(areaOfLoops(out), w * h + 2 * (w + h) * d + PI * d * d, 1e-9 * (w * h + 2 * (w + h) * d + PI * d * d), name);
  }
});

test('degenerate input never throws: it gives nothing, or what the clean shape would give', () => {
  const clean = areaOfLoops(offsetSubpath(rectSp(0, 0, 4, 3), 0.5));
  const same = (sp, d = 0.5) => {
    const out = offsetSubpath(sp, d);
    assertValid(out, 'degenerate', 8);
    return out;
  };
  // nothing to offset
  assert.deepEqual(offsetPath({ subpaths: [], fillRule: 'nonzero' }, 1), []);
  assert.deepEqual(offsetPath({ subpaths: undefined, fillRule: 'nonzero' }, 1), []);
  assert.deepEqual(offsetSubpath({ closed: true, start: [0, 0], segs: [] }, 1), []);
  assert.deepEqual(offsetSubpath({ closed: true, start: [0, 0], segs: [L([0, 0])] }, 1), [], 'a single point');
  assert.deepEqual(offsetSubpath({ closed: true, start: [0, 0], segs: [L([2, 0]), L([0, 0])] }, 1), [], 'a closed shape without area');
  assert.deepEqual(offsetSubpath({ closed: false, start: [1, 1], segs: [L([1, 1])] }, 0.5), [], 'an open path of no length');
  assert.deepEqual(offsetSubpath({ closed: false, start: [1, 1], segs: [] }, 0.5), []);
  // noise in an otherwise fine shape
  near(areaOfLoops(same(polygon([[0, 0], [4, 0], [4, 0], [4, 3], [0, 3]]))), clean, 1e-9, 'a zero-length side');
  near(areaOfLoops(same(polygon([[0, 0], [4, 0], [4, 0], [4, 0], [4, 3], [0, 3], [0, 3]]))), clean, 1e-9, 'repeated points');
  near(areaOfLoops(same(polygon([[0, 0], [2, 0], [4, 0], [4, 1.5], [4, 3], [0, 3], [0, 1.5]]))), clean, 1e-9, 'extra points on the sides');
  near(areaOfLoops(same({ closed: true, start: [0, 0], segs: [L([4, 0]), { k: 'A', p: [4, 1e-9], b: 0.3 }, L([4, 3]), L([0, 3]), L([0, 0])] })), clean, 1e-6, 'an arc a billionth of an inch long');
  near(areaOfLoops(same({ closed: true, start: [0, 0], segs: [L([4, 0]), { k: 'A', p: [4, 3], b: 1e-12 }, L([0, 3]), L([0, 0])] })), clean, 1e-9, 'an arc that is a line');
  // the same shape given as an open path that ends where it began is a band, not a region
  const traced = open([0, 0], [4, 0], [4, 3], [0, 3], [0, 0]);
  const band = same(traced, 0.3);
  assert.equal(band.length, 2, 'the outer and the inner outline of the band');
  assert.equal(disagreements(band, bandOracle(traced, 0.3, 'round', 4), [-1, -1, 5, 4], prng(8), 400), 0);
  // inputs are left alone
  const frozen = deepFreeze(clone({ subpaths: [rectSp(0, 0, 4, 3, 0.5), circleSp(2, 1.5, 0.5, false)], fillRule: 'evenodd' }));
  const kept = JSON.stringify(frozen);
  assert.ok(offsetPath(frozen, 0.2).length > 0);
  assert.ok(offsetPath(frozen, -0.2).length > 0);
  assert.equal(JSON.stringify(frozen), kept);
});

test('bad arguments are refused in plain words, never a wrong shape', () => {
  const R = rectSp(0, 0, 4, 3);
  for (const d of [NaN, Infinity, -Infinity, '1', null, undefined]) assert.throws(() => offsetSubpath(R, d), (e) => e instanceof RangeError && /distance must be a number/.test(e.message), `d = ${d}`);
  assert.throws(() => offsetSubpath(R, 1, { join: 'sharp' }), (e) => e instanceof RangeError && /join must be one of round, miter, bevel/.test(e.message));
  for (const miter of [0.5, 0, NaN, -1, '4']) assert.throws(() => offsetSubpath(R, 1, { miter }), (e) => e instanceof RangeError && /miter limit/.test(e.message), `miter ${miter}`);
  for (const tol of [0, -1, NaN, '1']) assert.throws(() => offsetSubpath(R, 1, { tol }), (e) => e instanceof RangeError && /tol/.test(e.message), `tol ${tol}`);
  assert.throws(() => offsetSubpath(R, 1, { engine: 'magic' }), RangeError);
  assert.deepEqual(JOINS, ['round', 'miter', 'bevel']);
  assert.equal(DEFAULT_TOL, 0.0005);
  // a shape with a coordinate that is not a number cannot be offset; the refusal is typed and says so
  const broken = { closed: true, start: [0, 0], segs: [L([4, 0]), L([NaN, 3]), L([0, 3]), L([0, 0])] };
  let err = null;
  try {
    offsetSubpath(broken, 0.5);
  } catch (e) {
    err = e;
  }
  if (err) assert.ok(err instanceof OffsetError && /cannot be offset/.test(err.message), `${err}`);
});

// ------------------------------------------------------------------------------------- the two ways of working

test('the pieces way (strips and wedges united by the Pathfinder engine) agrees with the slicing way, for every join', () => {
  const rng = prng(21);
  let compared = 0;
  for (let i = 0; i < 24; i++) {
    const sp = randomLinesArcs(rng);
    for (const join of i % 4 === 0 ? JOINS : ['round']) {
      for (const d of [0.12, -0.12, 0.5].map((x) => x * (0.6 + rng()))) {
        const a = offsetSubpath(sp, d, { join, miter: 3, engine: 'slices' });
        const b = offsetSubpath(sp, d, { join, miter: 3, engine: 'pieces' });
        const A = areaOfLoops(a);
        const B = areaOfLoops(b);
        assert.equal(a.length, b.length, `shape ${i} ${join} ${d.toFixed(3)}: loops`);
        assert.ok(Math.abs(A - B) <= 5e-5 * Math.max(1, B), `shape ${i} ${join} ${d.toFixed(3)}: ${A} against ${B}`);
        compared++;
      }
    }
  }
  assert.ok(compared >= 70, `${compared} comparisons`);
  // the pieces way refuses distances too small for the Pathfinder engine to tell the strips from the shape
  assert.throws(() => offsetSubpath(rectSp(0, 0, 4, 3), 1e-6, { engine: 'pieces' }), (e) => e instanceof OffsetError && /such a small distance/.test(e.message));
  const info = {};
  offsetSubpath(rectSp(0, 0, 4, 3), 0.5, { info });
  assert.equal(info.engine, 'slices');
});

// ------------------------------------------------------------------------------------------------------ big inputs

test('big inputs: a wavy polygon of 600 edges and a perforated plate of 60 holes offset correctly in a reasonable time', { timeout: 120000 }, () => {
  const n = 600;
  const wavy = polygon(Array.from({ length: n }, (_, k) => {
    const a = (k / n) * TAU;
    const r = 5 + 0.3 * Math.sin(7 * a);
    return [r * Math.cos(a), r * Math.sin(a)];
  }));
  const box = boxOfLoops([wavy]);
  const rng = prng(6);
  for (const d of [0.2, -0.2]) {
    const t0 = performance.now();
    const out = offsetSubpath(wavy, d);
    assert.ok(performance.now() - t0 < 20000, 'a few seconds at most');
    assertValid(out, `wavy ${d}`, sizeOf(box) + 1);
    assertAtDistance([wavy], out, Math.abs(d), 1e-6, `wavy ${d}`);
    near(areaOfLoops(out), steinerArea(wavy, d), 1e-9 * 85, `wavy ${d}: area`);
    assert.equal(disagreements(out, roundOracle([wavy], 'nonzero', d), grown(box, 0.5), rng, 200), 0);
  }
  const subs = [rectSp(0, 0, 30, 20)];
  for (let k = 0; k < 60; k++) subs.push(circleSp(3 + (k % 10) * 2.7, 3 + Math.floor(k / 10) * 2.8, 0.55, false));
  const plate = { subpaths: subs, fillRule: 'nonzero' };
  for (const d of [0.2, -0.2, 0.4]) {
    const out = offsetPath(plate, d);
    assertValid(out, `perforated ${d}`, 32);
    assert.equal(out.length, 61, 'the outline and every hole survive');
    const radius = 0.55 - d;
    for (const l of out.filter((x) => exactArea(x) < 0)) near(circleOf(l, 1e-9).r, radius, 1e-9, `holes by ${d}`);
    near(areaOfLoops(out), steinerArea(rectSp(0, 0, 30, 20), d) - 60 * PI * radius * radius, 1e-8 * 600, `area by ${d}`);
  }
  // more than the Pathfinder engine can be trusted with is refused in plain words, or done right: never a silently wrong shape
  const huge = polygon(Array.from({ length: 1600 }, (_, k) => {
    const a = (k / 1600) * TAU;
    const r = 5 + 0.3 * Math.sin(40 * a);
    return [r * Math.cos(a), r * Math.sin(a)];
  }));
  let out2 = null;
  try {
    out2 = offsetSubpath(huge, 0.15);
  } catch (e) {
    assert.ok(e instanceof OffsetError, `${e}`);
    assert.match(e.message, /too many segments|cannot be offset/);
  }
  if (out2) assert.equal(disagreements(out2, roundOracle([huge], 'nonzero', 0.15), [-6, -6, 6, 6], prng(2), 300), 0);
});

// --------------------------------------------------------------------------------------------- nearly straight corners

/** No loop crosses itself or another by even a hair, and no segment is shorter than a billionth of an inch: what a CAM program trips on. */
function assertClean(loops, label) {
  const polys = loops.map((l) => flattenSubpath(l, 1e-7));
  assert.equal(crossingCount(polys, 1e-10), 0, `${label}: no crossing, however small`);
  for (const l of loops) {
    let p0 = l.start;
    for (const s of l.segs) {
      assert.ok(Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]) >= 1e-9, `${label}: no segment shorter than a billionth of an inch`);
      p0 = s.p;
    }
  }
}

test('nearly straight corners leave no tiny loops: a corner that turns by a few thousandths of a radian, every join, both ways', () => {
  // where two moved edges overlap by a hair the overshoots are closer to the old outline than d by less than any tolerance, and
  // used to be kept: the outline crossed itself in a loop 0.0003 inch across, a thousand of them in a finely drawn curve
  const n = 600;
  const wavy = polygon(Array.from({ length: n }, (_, k) => {
    const a = (k / n) * TAU;
    const r = 5 + 0.3 * Math.sin(7 * a);
    return [r * Math.cos(a), r * Math.sin(a)];
  }));
  for (const join of JOINS) {
    for (const d of [0.2, -0.2]) {
      const out = offsetSubpath(wavy, d, { join });
      assert.equal(out.length, 1);
      assertClean(out, `wavy ${join} ${d}`);
      near(exactArea(out[0]), steinerArea(wavy, d, join), 1e-9 * 85, `wavy ${join} ${d}: area`);
    }
  }
  // the corners of a miter offset of a polygon with n nearly collinear points: one segment per edge, none left over
  assert.equal(offsetSubpath(wavy, 0.2, { join: 'miter' })[0].segs.length, n);
  // random star-shaped polygons, small distances (where the overlap is smallest): none crosses itself
  const rng = prng(21);
  let made = 0;
  for (let i = 0; i < 150; i++) {
    let sp = starPolygon(rng, 0, 0, 3, 4 + Math.floor(rng() * 9));
    if (exactArea(sp) < 0) sp = reverseSubpath(sp);
    if (selfIntersections(sp).length) continue;
    for (const join of JOINS) {
      for (const d of [0.05, -0.05]) {
        assertClean(offsetSubpath(sp, d, { join, miter: 3 }), `star ${i} ${join} ${d}`);
        made++;
      }
    }
  }
  assert.ok(made > 700, `${made} offsets checked`);
});

test('a circle drawn as a many-sided polygon is offset by distances far smaller than its edges, every join, both ways', () => {
  // 90 and 360 sides, radius 3 (edges 0.2 and 0.05 inch, corners turning 0.07 and 0.017 radian), moved by 0.0005 to 0.01 inch: the
  // overshoot of the false slices at such corners is a few 1e-7 of the size, which the miter / bevel test used to take for the
  // outline (the offset of the 90-gon by 0.0005 with a miter or a bevel was refused as "cannot be offset reliably")
  for (const n of [90, 360]) {
    const gon = polygon(Array.from({ length: n }, (_, k) => [3 * Math.cos((k / n) * TAU), 3 * Math.sin((k / n) * TAU)]));
    for (const join of JOINS) {
      for (const d of [0.0005, -0.0005, 0.002, -0.002, 0.01, -0.01]) {
        const label = `${n}-gon ${join} ${d}`;
        const out = offsetSubpath(gon, d, { join });
        assert.equal(out.length, 1, label);
        assertClean(out, label);
        near(areaOfLoops(out), steinerArea(gon, d, join), 1e-9 * 30, `${label}: area`);
      }
    }
  }
});

test('a distance about as big as what the corners overshoot by: a many-sided circle shrunk through every size from a fifth to five times that', () => {
  // shrinking, the two moved edges at a corner overlap by d tan(turn / 2) and the join between them is d x turn long; where that is
  // about 1e-7 of the size (the tolerance for "the same point") the little loops at the corners used to be mistaken for the way
  // home and the stitching failed: 360 sides, radius 3, shrunk by 4e-5 gave "cannot be offset reliably"; so did radius 200
  // shrunk by 0.0025 (and not by 0.002 or 0.005). Growing never had the problem.
  for (const [n, R, steps, joins] of [[90, 3, 24, JOINS], [90, 200, 24, JOINS], [360, 3, 12, ['round', 'miter']]]) {
    const gon = polygon(Array.from({ length: n }, (_, k) => [R * Math.cos((k / n) * TAU), R * Math.sin((k / n) * TAU)]));
    const turn = TAU / n;
    const extent = 2 * R;
    const centre = (1e-7 * extent) / turn; // the distance at which the join is exactly that long
    const apothem = R * Math.cos(PI / n);
    const slack = n * 2 * R * Math.sin(PI / n) * 2e-9 * extent; // the result is tidied to a billionth of the size: that moves the outline by as much
    for (const join of joins) {
      for (let k = 0; k < steps; k++) {
        const D = centre * 10 ** (-0.7 + (1.4 * k) / (steps - 1));
        const label = `${n}-gon R=${R} ${join} -${D.toExponential(3)}`;
        const out = offsetSubpath(gon, -D, { join });
        assert.equal(out.length, 1, label);
        assertClean(out, label);
        near(areaOfLoops(out), n * (apothem - D) ** 2 * Math.tan(PI / n), slack, `${label}: area`);
      }
    }
  }
});

// ------------------------------------------------------------------------------------------------------------ the command

const FILL = { fill: { color: '#ff0000', opacity: 1 }, stroke: null };
const OTHER = { fill: { color: '#0000ff', opacity: 1 }, stroke: { color: '#00ff00', opacity: 1, width: 0.05, cap: 'butt', join: 'miter', miter: 10, dash: null } };
const circle = (cx, cy, r, style = FILL) => makeShapePath({ kind: 'ellipse', cx, cy, rx: r, ry: r, rot: 0 }, style);
const rect = (x, y, w, h, style = FILL, extra = {}) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style, extra);
const fresh = () => createSession({ doc: createDoc({ w: 100, h: 100 }) });
const addAll = (s, ...items) => {
  const r = s.execute('object.add', { items });
  assert.equal(r.ok, true, r.error);
  return r.selection.items;
};
const get = (s, id) => {
  const f = findItem(s.doc, id);
  assert.ok(f, `item ${id} exists`);
  return f.item;
};
const idsOf = (s) => s.doc.layers[0].items.map((i) => i.id);

function run(s, params) {
  const r = s.execute('path.offset', params);
  assert.equal(r.ok, true, `path.offset ${JSON.stringify(params)}: ${r.error}`);
  assert.deepEqual(validateDoc(s.doc), [], 'the document stays valid');
  return r;
}

/** run() plus: one history step with this label, undo restores the very same document and selection, redo the later ones. */
function steps(s, params, label = 'Offset path') {
  const before = s.doc;
  const selBefore = s.selection;
  const n = s.journal.length;
  const r = run(s, params);
  assert.equal(r.changed, true);
  assert.equal(s.journal.length, n + 1, 'one history step');
  assert.equal(s.undoLabel(), label, 'the undo text');
  const after = s.doc;
  const selAfter = s.selection;
  assert.equal(s.undo(), true);
  assert.equal(s.doc, before, 'undo restores the document');
  assert.deepEqual(s.selection, selBefore, 'undo restores the selection');
  assert.equal(s.redo(), true);
  assert.equal(s.doc, after, 'redo restores the document');
  assert.deepEqual(s.selection, selAfter);
  assert.equal(s.redoLabel(), null);
  return r;
}

function refuses(s, params, re) {
  const doc = s.doc;
  const sel = s.selection;
  const n = s.journal.length;
  const r = s.execute('path.offset', params);
  assert.equal(r.ok, false, `path.offset ${JSON.stringify(params)} should be refused`);
  assert.match(r.error, re);
  assert.equal(r.internal, undefined, r.error);
  assert.equal(s.doc, doc, 'a refusal changes nothing');
  assert.equal(s.selection, sel);
  assert.equal(s.journal.length, n);
}

const enabled = (s, params) => getCommand('path.offset').enabled(s.doc, s.selection, params);

test('path.offset: a new path directly above the original, in its style, selected; the original is untouched; undo and redo', () => {
  const s = fresh();
  const [far, a, top] = addAll(s, rect(40, 40, 2, 2), rect(0, 0, 4, 3, OTHER, { name: 'Plate' }), circle(10, 10, 1));
  const original = get(s, a);
  const r = steps(s, { ids: [a], d: 0.5 });
  assert.equal(r.selection.items.length, 1);
  const [id] = r.selection.items;
  assert.deepEqual(idsOf(s), [far, a, id, top], 'directly above the original');
  assert.deepEqual(get(s, a), original, 'the original is untouched');
  const res = get(s, id);
  assert.equal(res.type, 'path');
  assert.notEqual(id, a);
  assert.deepEqual(res.style, original.style, "the original's style");
  assert.equal(res.name, 'Plate');
  assert.equal(res.fillRule, 'nonzero');
  assert.equal(res.shape, null, 'no longer a live shape');
  assert.equal(res.hidden, false);
  assert.equal(res.locked, false);
  assert.equal(res.subpaths.length, 1);
  assert.deepEqual(countKinds(res.subpaths), { L: 4, A: 4 });
  near(areaOfLoops(res.subpaths), 12 + 7 + PI * 0.25, 1e-12);
  assert.equal(s.doc.layers[0].items.length, 4);
});

test('path.offset: negative distances shrink; join and miter limit are used; the selection is the default for ids', () => {
  const s = fresh();
  const [a] = addAll(s, rect(0, 0, 4, 3));
  assert.deepEqual(s.selection.items, [a]);
  let r = run(s, { d: -0.5 });
  near(areaOfLoops(get(s, r.selection.items[0]).subpaths), 3 * 2, 1e-12);
  s.undo();
  const area = (join, miter) => {
    const x = run(s, { ids: [a], d: 0.5, join, miter });
    const v = areaOfLoops(get(s, x.selection.items[0]).subpaths);
    s.undo();
    return v;
  };
  near(area('miter'), 20, 1e-12);
  near(area('bevel'), 19.5, 1e-12);
  near(area('round'), 19 + PI * 0.25, 1e-12);
  near(area(undefined), 19 + PI * 0.25, 1e-12, 'round is the default');
  near(area('miter', 1), 19.5, 1e-12, 'a miter limit of 1 turns every corner into a bevel');
  r = run(s, { ids: [a], d: 0.5, join: 'miter', miter: 1.2 });
  near(areaOfLoops(get(s, r.selection.items[0]).subpaths), 19.5, 1e-12);
});

test('path.offset: every path in a group is offset on its own, each directly above its original, inside the group', () => {
  const s = fresh();
  const group = makeGroup([rect(0, 0, 2, 2), circle(10, 0, 1)]);
  const [other, gid] = addAll(s, rect(30, 30, 1, 1), group);
  const inner = get(s, gid).items.map((i) => i.id);
  const r = steps(s, { ids: [gid], d: 0.25 });
  assert.equal(r.selection.items.length, 2);
  const g = get(s, gid);
  assert.equal(g.items.length, 4);
  assert.deepEqual(g.items.map((i) => i.id), [inner[0], r.selection.items[0], inner[1], r.selection.items[1]]);
  assert.deepEqual(idsOf(s), [other, gid]);
  near(areaOfLoops(get(s, r.selection.items[0]).subpaths), 4 + 8 * 0.25 + PI * 0.0625, 1e-12);
  near(areaOfLoops(get(s, r.selection.items[1]).subpaths), PI * 1.25 ** 2, 1e-12);
  assert.equal(enabled(s, { ids: [gid] }), true);
  assert.equal(findItem(s.doc, r.selection.items[0]).parent.id, gid);
});

test('path.offset: several selected paths, a compound path with a hole, and a shrink that makes one of them disappear', () => {
  const s = fresh();
  const ring = makePath([circleSp(0, 0, 3), circleSp(0, 0, 1)], FILL, { fillRule: 'evenodd' });
  const [rid, small, big] = addAll(s, ring, rect(20, 0, 0.5, 0.5), rect(30, 0, 5, 5));
  const r = steps(s, { ids: [rid], d: 0.5 });
  const res = get(s, r.selection.items[0]);
  assert.equal(res.subpaths.length, 2, 'the outline and the hole');
  assert.equal(res.fillRule, 'nonzero');
  const [outer, hole] = [...res.subpaths].sort((x, y) => exactArea(y) - exactArea(x));
  near(circleOf(outer, 1e-9).r, 3.5, 1e-9);
  near(circleOf(hole, 1e-9).r, 0.5, 1e-9, 'the hole shrinks when the shape grows');
  s.undo();
  // two paths, one of them too small to survive the shrink: the other one is still offset
  const r2 = steps(s, { ids: [small, big], d: -0.5 });
  assert.equal(r2.selection.items.length, 1);
  near(areaOfLoops(get(s, r2.selection.items[0]).subpaths), 16, 1e-12);
  assert.deepEqual(idsOf(s), [rid, small, big, r2.selection.items[0]]);
  // both grow: both are selected, in paint order
  s.undo();
  const r3 = steps(s, { ids: [big, small], d: 0.5 });
  assert.equal(r3.selection.items.length, 2);
  assert.deepEqual(idsOf(s), [rid, small, r3.selection.items[0], big, r3.selection.items[1]]);
});

test('path.offset: an open path becomes the closed outline of its band, in the original style', () => {
  const s = fresh();
  const [line] = addAll(s, makePath([open([0, 0], [4, 0], [4, 3])], OTHER));
  const r = steps(s, { ids: [line], d: 0.3 });
  const res = get(s, r.selection.items[0]);
  assert.equal(res.subpaths.length, 1);
  assert.equal(res.subpaths[0].closed, true);
  near(areaOfLoops(res.subpaths), bandArea(open([0, 0], [4, 0], [4, 3]), 0.3), 1e-9);
  assert.deepEqual(res.style, get(s, line).style);
});

test('path.offset refuses in plain words: zero distance, a bad distance, join or miter limit, nothing selected, locked or hidden paths, nothing left, no path', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 4, 3), circle(20, 20, 1));
  refuses(s, { ids: [a], d: 0 }, /offset of zero changes nothing/i);
  refuses(s, { ids: [a] }, /d must be a number/);
  refuses(s, { ids: [a], d: NaN }, /d must be a number/);
  refuses(s, { ids: [a], d: '0.5' }, /d must be a number/);
  refuses(s, { ids: [a], d: 0.5, join: 'sharp' }, /join must be one of round, miter, bevel/);
  refuses(s, { ids: [a], d: 0.5, miter: 0.5 }, /miter limit must be 1 or more/i);
  refuses(s, { ids: [a], d: 0.5, miter: 'x' }, /miter must be a number/);
  refuses(s, { ids: [], d: 0.5 }, /nothing is selected/i);
  refuses(s, { ids: ['nope'], d: 0.5 }, /There is no object with the id "nope"/);
  // nothing left
  refuses(s, { ids: [a], d: -1.5 }, /nothing would be left/i);
  refuses(s, { ids: [a, b], d: -5 }, /nothing would be left/i);
  // locked and hidden ones are not touched
  assert.equal(s.execute('object.setProps', { ids: [b], locked: true }).ok, true);
  refuses(s, { ids: [b], d: 0.5 }, /locked/i);
  s.undo();
  assert.equal(s.execute('object.setProps', { ids: [b], hidden: true }).ok, true);
  refuses(s, { ids: [a, b], d: 0.5 }, /hidden/i);
  s.undo();
  // a locked path inside a group counts too
  const g = makeGroup([rect(5, 5, 1, 1), makePath([sq(8, 8, 9, 9)], FILL, { locked: true })]);
  const [gid] = addAll(s, g);
  refuses(s, { ids: [gid], d: 0.5 }, /locked/i);
  assert.equal(enabled(s, { ids: [a] }), true);
  assert.equal(enabled(s, { ids: [] }), false);
});
