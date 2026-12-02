// Path booleans (src/core/geom/boolean.js): unite, minus front, intersect and exclude on lines, true arcs and cubics.
// The oracles are written here from first principles and do not use the code under test: areas are exact (shoelace, plus the
// circular segment of every arc, Green's theorem for cubics), the circle maths is the textbook lens formula, and "what the
// operation means" is decided point by point with winding numbers of the INPUTS.
// The command (path.boolean) is tested at the end of the file, with undo and redo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanOp, regionOf, BOOLEAN_OPS, SLIVER_AREA } from '../src/core/geom/boolean.js';
import { createSession } from '../src/core/engine.js';
import { getCommand } from '../src/core/commands/index.js';
import { createDoc, makePath, makeShapePath, makeGroup, findItem, validateDoc } from '../src/core/doc/model.js';
import { flattenSubpath, polylineSubpath, subpathWinding } from '../src/core/geom/path.js';
import { arcInfo } from '../src/core/geom/arc.js';
import { segNearest } from '../src/core/geom/seg.js';
import { prng, near, deepFreeze, shoelace } from './helpers.mjs';
import { circle as circleSp, rect as rectSp, polygon, blob, starPolygon } from './spike/shapes.mjs';
import { degenerateCases, randomCase } from './spike/cases.mjs';
import { crossingCount, extentOf } from './spike/measure.mjs';

const PI = Math.PI;
const nz = (...subpaths) => ({ subpaths, fillRule: 'nonzero' });
const eo = (...subpaths) => ({ subpaths, fillRule: 'evenodd' });
const sq = (x0, y0, x1, y1) => polygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

// ------------------------------------------------------------------------------------------------------------- oracles

/** Exact signed area of one closed subpath (counter-clockwise positive). */
function exactArea(sp) {
  const GL = [[0.06943184420297371, 0.1739274225687269], [0.33000947820757187, 0.3260725774312731], [0.6699905217924281, 0.3260725774312731], [0.9305681557970262, 0.1739274225687269]];
  let a = 0;
  let p0 = sp.start;
  for (const s of sp.segs) {
    a += (p0[0] * s.p[1] - s.p[0] * p0[1]) / 2;
    if (s.k === 'A') {
      const theta = 4 * Math.atan(s.b);
      const chord = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      a += (r * r * (theta - Math.sin(theta))) / 2;
    } else if (s.k === 'C') {
      // 1/2 * integral of (x y' - y x') dt, a polynomial of degree 5: four Gauss-Legendre nodes are exact
      a -= (p0[0] * s.p[1] - s.p[0] * p0[1]) / 2; // the chord term is part of the integral below
      for (const [t, w] of GL) {
        const u = 1 - t;
        const b0 = u * u * u;
        const b1 = 3 * u * u * t;
        const b2 = 3 * u * t * t;
        const b3 = t * t * t;
        const x = b0 * p0[0] + b1 * s.c1[0] + b2 * s.c2[0] + b3 * s.p[0];
        const y = b0 * p0[1] + b1 * s.c1[1] + b2 * s.c2[1] + b3 * s.p[1];
        const d0 = 3 * u * u;
        const d1 = 6 * u * t;
        const d2 = 3 * t * t;
        const dx = d0 * (s.c1[0] - p0[0]) + d1 * (s.c2[0] - s.c1[0]) + d2 * (s.p[0] - s.c2[0]);
        const dy = d0 * (s.c1[1] - p0[1]) + d1 * (s.c2[1] - s.c1[1]) + d2 * (s.p[1] - s.c2[1]);
        a += (w * (x * dy - y * dx)) / 2;
      }
    }
    p0 = s.p;
  }
  return a;
}
const areaOfLoops = (loops) => loops.reduce((a, l) => a + exactArea(l), 0);
/** The area a shape (subpaths + fill rule) covers, computed by the code under test with one input (its own cleaning). */
const regionArea = (inp) => areaOfLoops(regionOf(inp.subpaths, inp.fillRule));

/** Area of the lens where two circles of radius r1 and r2 whose centres are d apart overlap (|r1 - r2| < d < r1 + r2). */
function lens(r1, r2, d) {
  return r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1)) + r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2)) - 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
}

/** Area of the overlap of axis-aligned boxes [x0, y0, x1, y1]. */
function boxOverlap(...boxes) {
  const x0 = Math.max(...boxes.map((b) => b[0]));
  const y0 = Math.max(...boxes.map((b) => b[1]));
  const x1 = Math.min(...boxes.map((b) => b[2]));
  const y1 = Math.min(...boxes.map((b) => b[3]));
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

/** Every curved segment of the loops as { c, r } (centre and radius from first principles of the chord and bulge). */
function arcsOf(loops) {
  const out = [];
  for (const l of loops) {
    let p0 = l.start;
    for (const s of l.segs) {
      if (s.k === 'A') {
        const info = arcInfo(p0, s.p, s.b);
        out.push({ c: info.c, r: info.r });
      }
      p0 = s.p;
    }
  }
  return out;
}
const countKinds = (loops) => loops.flatMap((l) => l.segs.map((s) => s.k)).reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {});

/** Asserts every arc of the loops lies on one of the given circles [[cx, cy, r], ...] (to 1e-9). */
function arcsOnCircles(loops, circles, msg = '') {
  for (const a of arcsOf(loops)) {
    const hit = circles.some(([cx, cy, r]) => Math.abs(a.c[0] - cx) < 1e-9 && Math.abs(a.c[1] - cy) < 1e-9 && Math.abs(a.r - r) < 1e-9);
    assert.ok(hit, `${msg} an arc of radius ${a.r} around [${a.c}] is on none of the circles`);
  }
}

/** The result is a list of valid closed subpaths: finite, closed exactly, crossing nothing, nonzero-consistent. */
function assertValid(loops, label = '', extent = 1) {
  assert.ok(Array.isArray(loops), label);
  for (const l of loops) {
    assert.equal(l.closed, true, `${label} loop is closed`);
    assert.ok(l.segs.length >= 1, `${label} loop has segments`);
    assert.ok(l.start.every(Number.isFinite), `${label} start is finite`);
    for (const s of l.segs) {
      assert.ok(s.p.every(Number.isFinite), `${label} end point is finite`);
      if (s.k === 'A') assert.ok(Number.isFinite(s.b) && s.b !== 0, `${label} arc bulge`);
      if (s.k === 'C') assert.ok([...s.c1, ...s.c2].every(Number.isFinite), `${label} handles are finite`);
    }
    const last = l.segs[l.segs.length - 1].p;
    assert.ok(last[0] === l.start[0] && last[1] === l.start[1], `${label} the last segment ends exactly at the start`);
    assert.ok(Math.abs(exactArea(l)) >= SLIVER_AREA * 0.5, `${label} no loop below the sliver limit (${exactArea(l)})`);
  }
  const polys = loops.map((l) => flattenSubpath(l, 1e-6 * extent));
  assert.equal(crossingCount(polys, 2.5e-5 * extent), 0, `${label} the outline does not cross itself`);
}

/** Does the input cover the point (its own fill rule, winding numbers of its subpaths)? */
function covers(inp, pt) {
  let w = 0;
  for (const sp of inp.subpaths) w += subpathWinding(sp, pt);
  return inp.fillRule === 'evenodd' ? Math.abs(w) % 2 === 1 : w !== 0;
}
const meaning = {
  unite: (ins) => ins.some(Boolean),
  intersect: (ins) => ins.every(Boolean),
  minusFront: (ins) => ins[0] && !ins.slice(1).some(Boolean),
  exclude: (ins) => ins.filter(Boolean).length % 2 === 1,
};

/** Random points where the result and the meaning of the operation disagree (points near an input outline are not judged). */
function disagreements(op, inputs, loops, rng, n = 160, margin = 2e-4) {
  let box = [Infinity, Infinity, -Infinity, -Infinity];
  const segs = [];
  for (const inp of inputs) {
    for (const sp of inp.subpaths) {
      let p0 = sp.start;
      for (const s of sp.segs) {
        segs.push([p0, s]);
        box = [Math.min(box[0], p0[0], s.p[0]), Math.min(box[1], p0[1], s.p[1]), Math.max(box[2], p0[0], s.p[0]), Math.max(box[3], p0[1], s.p[1])];
        p0 = s.p;
      }
    }
  }
  const ext = Math.max(box[2] - box[0], box[3] - box[1]);
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const p = [box[0] - 0.05 * ext + rng() * 1.1 * ext, box[1] - 0.05 * ext + rng() * 1.1 * ext];
    if (segs.some(([p0, s]) => segNearest(p0, s, p).d < margin * ext)) continue;
    const want = meaning[op](inputs.map((inp) => covers(inp, p)));
    let w = 0;
    for (const l of loops) w += subpathWinding(l, p);
    if (w !== 0 && w !== 1) bad++; // outer loops counter-clockwise and holes clockwise: the winding number is 0 or 1 everywhere
    else if ((w === 1) !== want) bad++;
  }
  return bad;
}

const ALL = (inputs) => Object.fromEntries(BOOLEAN_OPS.map((op) => [op, booleanOp(op, inputs)]));

// ------------------------------------------------------------------------------------------- the textbook cases

test('two overlapping circles: union, intersection, difference and exclusion have the lens-formula areas and true arcs', () => {
  const c1 = [0, 0, 2];
  const c2 = [3, 1, 1.5];
  const d = Math.hypot(3, 1);
  const L = lens(c1[2], c2[2], d);
  const A = nz(circleSp(...c1));
  const B = nz(circleSp(...c2));
  const out = ALL([A, B]);
  near(areaOfLoops(out.unite), PI * 4 + PI * 2.25 - L, 1e-9, 'union');
  near(areaOfLoops(out.intersect), L, 1e-9, 'intersection');
  near(areaOfLoops(out.minusFront), PI * 4 - L, 1e-9, 'first minus second');
  near(areaOfLoops(out.exclude), PI * 4 + PI * 2.25 - 2 * L, 1e-9, 'exclusion');
  for (const [op, loops] of Object.entries(out)) {
    assertValid(loops, op);
    assert.deepEqual(Object.keys(countKinds(loops)), ['A'], `${op}: nothing but arcs (a circle stays a circle)`);
    arcsOnCircles(loops, [c1, c2], op);
  }
  assert.equal(out.unite.length, 1);
  assert.equal(out.unite[0].segs.length, 2, 'the union outline is two arcs');
  assert.equal(out.intersect.length, 1);
  assert.equal(out.intersect[0].segs.length, 2, 'the lens is two arcs');
  assert.equal(out.minusFront[0].segs.length, 2, 'the crescent is two arcs');
  assert.equal(out.exclude.flatMap((l) => l.segs).length, 4, 'two crescents, two arcs each');
  // the lens is bounded by one arc of each circle
  const radii = arcsOf(out.intersect).map((a) => a.r).sort();
  assert.deepEqual(radii.map((r) => Math.round(r * 1e9) / 1e9), [1.5, 2]);
});

test('rectangle minus circle is the rectangle with a true circular hole', () => {
  const R = sq(0, 0, 10, 6);
  const C = circleSp(4, 3, 2);
  const out = booleanOp('minusFront', [nz(R), nz(C)]);
  assertValid(out, 'rect - circle', 10);
  assert.equal(out.length, 2);
  near(areaOfLoops(out), 60 - 4 * PI, 1e-9);
  const [outer, hole] = [...out].sort((a, b) => exactArea(b) - exactArea(a));
  near(exactArea(outer), 60, 1e-9, 'the outer loop is counter-clockwise and encloses the rectangle');
  near(exactArea(hole), -4 * PI, 1e-9, 'the hole is clockwise');
  assert.deepEqual(outer.segs.map((s) => s.k), ['L', 'L', 'L', 'L'], 'the rectangle is still four lines');
  assert.deepEqual(hole.segs.map((s) => s.k), ['A', 'A'], 'the hole is two arcs');
  arcsOnCircles([hole], [[4, 3, 2]]);
  // the circle poking out through a side: three sides, one true arc
  const poke = booleanOp('minusFront', [nz(R), nz(circleSp(10, 3, 2))]);
  assertValid(poke, 'rect - poking circle', 10);
  near(areaOfLoops(poke), 60 - 2 * PI, 1e-9);
  assert.equal(poke.length, 1);
  assert.equal(countKinds(poke).A, 1, 'a single true arc of the circle');
  arcsOnCircles(poke, [[10, 3, 2]]);
});

test('a square and a circle on its corner: the quarter disc, a true arc of the circle', () => {
  const S = nz(sq(0, 0, 2, 2));
  const C = nz(circleSp(0, 0, 1));
  const i = booleanOp('intersect', [S, C]);
  assertValid(i, 'quarter disc', 2);
  near(areaOfLoops(i), PI / 4, 1e-9);
  assert.deepEqual(i[0].segs.map((s) => s.k).sort(), ['A', 'L', 'L']);
  arcsOnCircles(i, [[0, 0, 1]]);
  near(areaOfLoops(booleanOp('unite', [S, C])), 4 + 0.75 * PI, 1e-9);
  near(areaOfLoops(booleanOp('minusFront', [S, C])), 4 - PI / 4, 1e-9);
  near(areaOfLoops(booleanOp('minusFront', [C, S])), 0.75 * PI, 1e-9);
  near(areaOfLoops(booleanOp('exclude', [S, C])), 4 + PI - PI / 2, 1e-9);
});

test('a circle inscribed in a square touches all four sides: the engines\' hardest tangent case still gives the right areas', () => {
  const S = nz(sq(0, 0, 2, 2));
  const C = nz(circleSp(1, 1, 1));
  const out = ALL([S, C]);
  near(areaOfLoops(out.unite), 4, 1e-9);
  near(areaOfLoops(out.intersect), PI, 1e-9);
  near(areaOfLoops(out.minusFront), 4 - PI, 1e-9);
  near(areaOfLoops(out.exclude), 4 - PI, 1e-9);
  for (const [op, loops] of Object.entries(out)) assertValid(loops, op, 2);
  assert.equal(out.unite.length, 1);
  assert.equal(out.unite[0].segs.length, 4, 'the union is the square again: four lines');
  assert.equal(out.intersect[0].segs.length, 2, 'the intersection is the circle again: two half arcs');
  arcsOnCircles(out.intersect, [[1, 1, 1]]);
  arcsOnCircles(out.minusFront, [[1, 1, 1]]);
});

test('exclude of two overlapping squares leaves the two L-shaped halves', () => {
  const out = booleanOp('exclude', [nz(sq(0, 0, 2, 2)), nz(sq(1, 1, 3, 3))]);
  assertValid(out, 'exclude', 3);
  near(areaOfLoops(out), 6, 1e-12);
  assert.ok(out.every((l) => l.segs.every((s) => s.k === 'L')));
  // the overlap is empty, the rest is filled
  const w = (p) => out.reduce((a, l) => a + subpathWinding(l, p), 0);
  assert.equal(w([1.5, 1.5]), 0, 'the overlap is cut out');
  assert.equal(w([0.5, 0.5]), 1);
  assert.equal(w([2.5, 2.5]), 1);
  assert.equal(w([0.5, 2.5]), 0, 'outside both');
});

// ------------------------------------------------------------------------------------------------- three or more inputs

test('three overlapping unit circles on an equilateral triangle: all four operations against inclusion-exclusion', () => {
  const cs = [[0, 0, 1], [1, 0, 1], [0.5, Math.sqrt(3) / 2, 1]];
  const inputs = cs.map((c) => nz(circleSp(...c)));
  const L = lens(1, 1, 1);
  const T = (PI - Math.sqrt(3)) / 2; // the three discs share a Reuleaux triangle
  const out = ALL(inputs);
  near(areaOfLoops(out.unite), 3 * PI - 3 * L + T, 1e-9, 'unite');
  near(areaOfLoops(out.intersect), T, 1e-9, 'intersect');
  near(areaOfLoops(out.minusFront), PI - 2 * L + T, 1e-9, 'minus front');
  near(areaOfLoops(out.exclude), 3 * PI - 6 * L + 4 * T, 1e-9, 'exclude');
  for (const [op, loops] of Object.entries(out)) {
    assertValid(loops, op);
    arcsOnCircles(loops, cs, op);
  }
  assert.equal(out.intersect[0].segs.length, 3, 'the Reuleaux triangle: three arcs');
  assert.equal(out.unite[0].segs.length, 3, 'the union: three outer arcs');
  // a different order changes the front/back meaning, not the symmetric operations
  const rev = [...inputs].reverse();
  near(areaOfLoops(booleanOp('unite', rev)), areaOfLoops(out.unite), 1e-9);
  near(areaOfLoops(booleanOp('intersect', rev)), areaOfLoops(out.intersect), 1e-9);
  near(areaOfLoops(booleanOp('exclude', rev)), areaOfLoops(out.exclude), 1e-9);
});

test('three overlapping rectangles: exact areas, every outline made of lines only', () => {
  const boxes = [[0, 0, 4, 4], [2, 2, 6, 6], [1, 3, 5, 7]];
  const inputs = boxes.map((b) => nz(sq(...b)));
  const out = ALL(inputs);
  const [ab, ac, bc, abc] = [boxOverlap(boxes[0], boxes[1]), boxOverlap(boxes[0], boxes[2]), boxOverlap(boxes[1], boxes[2]), boxOverlap(...boxes)];
  near(areaOfLoops(out.unite), 48 - (ab + ac + bc) + abc, 1e-12);
  near(areaOfLoops(out.intersect), abc, 1e-12);
  near(areaOfLoops(out.minusFront), 16 - ab - ac + abc, 1e-12);
  near(areaOfLoops(out.exclude), 48 - 2 * (ab + ac + bc) + 4 * abc, 1e-12);
  for (const [op, loops] of Object.entries(out)) {
    assertValid(loops, op, 7);
    assert.deepEqual(Object.keys(countKinds(loops)), ['L'], op);
  }
  assert.equal(disagreements('exclude', inputs, out.exclude, prng(5)), 0);
});

test('four inputs of mixed kinds agree with the meaning of each operation at random points', () => {
  const inputs = [nz(sq(0, 0, 8, 6)), nz(circleSp(3, 3, 2.5)), nz(rectSp(4, 1, 9, 5, 1)), eo(circleSp(6, 3, 2.9), circleSp(6, 3, 1.2))];
  const rng = prng(11);
  for (const op of BOOLEAN_OPS) {
    const loops = booleanOp(op, inputs);
    assertValid(loops, op, 9);
    assert.equal(disagreements(op, inputs, loops, rng, 400), 0, op);
  }
});

test('one input comes back as its own filled region; no input and nothing-shaped inputs are handled', () => {
  const ring = eo(circleSp(0, 0, 2), circleSp(0, 0, 1));
  for (const op of BOOLEAN_OPS) {
    const alone = booleanOp(op, [ring]);
    near(areaOfLoops(alone), 3 * PI, 1e-9, `${op} of one ring`);
    assertValid(alone, op, 4);
    assert.equal(alone.length, 2, 'the ring is its outer circle and its hole');
  }
  assert.deepEqual(booleanOp('unite', []), []);
  assert.deepEqual(booleanOp('unite', [nz()]), []);
  // an empty input empties an intersection and a minus-front whose backmost it is; elsewhere it changes nothing
  const A = nz(sq(0, 0, 1, 1));
  const none = nz();
  assert.deepEqual(booleanOp('intersect', [A, none]), []);
  assert.deepEqual(booleanOp('minusFront', [none, A]), []);
  near(areaOfLoops(booleanOp('minusFront', [A, none])), 1, 1e-12);
  near(areaOfLoops(booleanOp('unite', [none, A])), 1, 1e-12);
  near(areaOfLoops(booleanOp('exclude', [none, A])), 1, 1e-12);
  // a path that is only a point or a zero-width spike covers nothing
  assert.deepEqual(booleanOp('unite', [nz({ closed: true, start: [1, 1], segs: [{ k: 'L', p: [1, 1] }] })]), []);
});

test('disjoint inputs: intersect is empty, the others keep both shapes untouched', () => {
  const A = nz(circleSp(0, 0, 1));
  const B = nz(sq(5, 5, 6, 6));
  assert.deepEqual(booleanOp('intersect', [A, B]), []);
  const u = booleanOp('unite', [A, B]);
  assert.equal(u.length, 2);
  near(areaOfLoops(u), PI + 1, 1e-12);
  const d = booleanOp('minusFront', [A, B]);
  assert.equal(d.length, 1);
  near(areaOfLoops(d), PI, 1e-12);
  arcsOnCircles(d, [[0, 0, 1]]);
  assert.equal(d[0].segs.length, 2, 'the circle is still two half arcs');
  near(areaOfLoops(booleanOp('exclude', [A, B])), PI + 1, 1e-12);
  assert.deepEqual(booleanOp('intersect', [A, B, nz(sq(0, 0, 9, 9))]), [], 'three inputs, two of them disjoint');
});

test('identical inputs: unite and intersect give the shape back, minus front and exclude give nothing', () => {
  for (const shape of [circleSp(1, 2, 3), sq(0, 0, 4, 3), rectSp(0, 0, 4, 3, 0.5)]) {
    const a = nz(shape);
    const b = nz(JSON.parse(JSON.stringify(shape)));
    const want = Math.abs(exactArea(shape));
    near(areaOfLoops(booleanOp('unite', [a, b])), want, 1e-9);
    near(areaOfLoops(booleanOp('intersect', [a, b])), want, 1e-9);
    assert.deepEqual(booleanOp('minusFront', [a, b]), []);
    assert.deepEqual(booleanOp('exclude', [a, b]), []);
    near(areaOfLoops(booleanOp('exclude', [a, b, a])), want, 1e-9, 'three copies are covered an odd number of times');
  }
  const u = booleanOp('unite', [nz(circleSp(1, 2, 3)), nz(circleSp(1, 2, 3, false))]);
  assert.equal(u.length, 1);
  arcsOnCircles(u, [[1, 2, 3]]);
});

// -------------------------------------------------------------------------------------------------------- the result form

test('result form: pieces of one line merge, outer loops run counter-clockwise, holes clockwise, tiny slivers vanish', () => {
  // two squares side by side unite into one rectangle of four sides, not six
  const u = booleanOp('unite', [nz(sq(0, 0, 1, 1)), nz(sq(1, 0, 2, 1))]);
  assert.equal(u.length, 1);
  assert.equal(u[0].segs.length, 4);
  near(exactArea(u[0]), 2, 1e-12);
  // a clockwise input comes out counter-clockwise
  const cw = booleanOp('unite', [nz({ closed: true, start: [0, 0], segs: [{ k: 'L', p: [0, 1] }, { k: 'L', p: [1, 1] }, { k: 'L', p: [1, 0] }, { k: 'L', p: [0, 0] }] })]);
  near(exactArea(cw[0]), 1, 1e-12);
  // a hole comes out clockwise, inside its outer loop
  const ring = booleanOp('minusFront', [nz(sq(0, 0, 4, 4)), nz(sq(1, 1, 3, 3))]);
  assert.deepEqual(ring.map((l) => exactArea(l)).sort((a, b) => a - b).map((a) => Math.round(a)), [-4, 16]);
  // two outer loops with a hairline gap between them (a bar a millionth of an inch thick cut through a square) are two
  // counter-clockwise pieces, not a piece with a hole in it: the nesting is read from the outlines, not from a probe across the gap
  const halves = booleanOp('minusFront', [nz(sq(0, 0, 2, 2)), nz(sq(-1, 1, 3, 1 + 1e-6))]);
  assert.equal(halves.length, 2);
  for (const h of halves) assert.ok(exactArea(h) > 0, 'both halves run counter-clockwise');
  near(areaOfLoops(halves), 4 - 2e-6, 1e-9);
  // a speck below 1e-9 square inches is dropped, a larger piece stays
  const speck = booleanOp('unite', [nz(sq(0, 0, 1, 1)), nz(sq(5, 5, 5 + 1e-5, 5 + 1e-5))]);
  assert.equal(speck.length, 1, 'a 1e-10 square inch speck is gone');
  const small = booleanOp('unite', [nz(sq(0, 0, 1, 1)), nz(sq(5, 5, 5.001, 5.001))]);
  assert.equal(small.length, 2, 'a 1e-6 square inch piece stays');
  // the fill rule of the result is nonzero: windings are 0 and 1 only
  const x = booleanOp('exclude', [nz(sq(0, 0, 4, 4)), nz(sq(1, 1, 3, 3)), nz(sq(2, 2, 6, 6))]);
  assert.equal(disagreements('exclude', [nz(sq(0, 0, 4, 4)), nz(sq(1, 1, 3, 3)), nz(sq(2, 2, 6, 6))], x, prng(2), 300), 0);
});

test('fill rules and open paths: even-odd rings, non-zero solids, open subpaths filled as if closed', () => {
  const outer = sq(0, 0, 4, 4);
  const inner = sq(1, 1, 3, 3); // same direction as outer
  near(areaOfLoops(regionOf([outer, inner], 'evenodd')), 12, 1e-12);
  near(areaOfLoops(regionOf([outer, inner], 'nonzero')), 16, 1e-12);
  const triangleOpen = polylineSubpath([[0, 0], [3, 0], [0, 3]], false);
  near(areaOfLoops(regionOf([triangleOpen])), 4.5, 1e-12);
  // a star with a pentagram's overlapping centre: even-odd leaves the pentagon out, non-zero fills it
  const star = (k) => {
    const pts = Array.from({ length: 5 }, (_, i) => [Math.cos((i * 2 * k * PI) / 5 + PI / 2), Math.sin((i * 2 * k * PI) / 5 + PI / 2)]);
    return polygon(pts);
  };
  const pentagon = Math.abs(shoelace(Array.from({ length: 5 }, (_, i) => [Math.cos((i * 2 * PI) / 5 + PI / 2) * 0.381966, Math.sin((i * 2 * PI) / 5 + PI / 2) * 0.381966])));
  const nzStar = areaOfLoops(regionOf([star(2)], 'nonzero'));
  const eoStar = areaOfLoops(regionOf([star(2)], 'evenodd'));
  near(nzStar - eoStar, pentagon, 1e-3 * pentagon, 'non-zero fills the pentagon at the centre of the pentagram, even-odd leaves it out');
  // the inputs' own fill rules decide how each takes part in an operation
  const ringShape = eo(sq(0, 0, 4, 4), sq(1, 1, 3, 3));
  near(areaOfLoops(booleanOp('intersect', [ringShape, nz(sq(0, 0, 2, 2))])), 3, 1e-12, 'a quarter of the ring and the corner');
});

test('inputs are never changed, results share nothing with them, and bad arguments are refused in plain words', () => {
  const inputs = deepFreeze([nz(circleSp(0, 0, 1)), nz(sq(0.5, -1, 3, 1))]);
  const out = booleanOp('unite', inputs);
  assert.ok(out.length === 1);
  for (const l of out) assert.ok(!Object.isFrozen(l), 'fresh objects');
  assert.throws(() => booleanOp('xor', inputs), /Unknown boolean operation/);
  assert.throws(() => booleanOp('unite', 'nope'), /inputs must be a list/);
  assert.throws(() => booleanOp('unite', [nz({ closed: true, start: [0, 0], segs: [{ k: 'L', p: [NaN, 1] }, { k: 'L', p: [0, 0] }] })]), /not a number/);
  assert.throws(() => booleanOp('unite', [nz({ closed: true, start: [0, 0], segs: [{ k: 'A', p: [1, 0], b: Infinity }, { k: 'L', p: [0, 0] }] })]), /not a number/);
});

test('a drawing far from the origin and a tiny drawing give the same shapes as at the origin', () => {
  const base = [nz(circleSp(0, 0, 2)), nz(circleSp(3, 1, 1.5))];
  const want = ALL(base);
  for (const [dx, dy, k] of [[250, -180, 1], [0, 0, 0.01], [40, 60, 0.05], [-90, 12, 25]]) {
    const move = (sp) => ({ ...sp, start: [sp.start[0] * k + dx, sp.start[1] * k + dy], segs: sp.segs.map((s) => ({ ...s, p: [s.p[0] * k + dx, s.p[1] * k + dy] })) });
    const ins = base.map((b) => ({ ...b, subpaths: b.subpaths.map(move) }));
    const got = ALL(ins);
    for (const op of BOOLEAN_OPS) {
      near(areaOfLoops(got[op]) / (k * k), areaOfLoops(want[op]), 1e-7, `${op} at ${dx},${dy} x${k}`);
      assert.deepEqual(got[op].map((l) => l.segs.length), want[op].map((l) => l.segs.length), `${op}: same outline structure`);
    }
  }
});

// ------------------------------------------------------------------------------------------- cubic curves

test('cubic shapes: a circle drawn with four cubics and a square; areas agree with Green\'s theorem and with the arc version', () => {
  const k = 0.5522847498307936;
  const cubicCircle = (cx, cy, r) => ({
    closed: true,
    start: [cx + r, cy],
    segs: [
      { k: 'C', c1: [cx + r, cy + k * r], c2: [cx + k * r, cy + r], p: [cx, cy + r] },
      { k: 'C', c1: [cx - k * r, cy + r], c2: [cx - r, cy + k * r], p: [cx - r, cy] },
      { k: 'C', c1: [cx - r, cy - k * r], c2: [cx - k * r, cy - r], p: [cx, cy - r] },
      { k: 'C', c1: [cx + k * r, cy - r], c2: [cx + r, cy - k * r], p: [cx + r, cy] },
    ],
  });
  const C = nz(cubicCircle(1, 1, 1));
  const S = nz(sq(1, 1, 3, 3));
  const out = ALL([C, S]);
  const circleArea = exactArea(C.subpaths[0]);
  near(circleArea, PI, 1.2e-3, 'the four-cubic circle is nearly a circle');
  near(areaOfLoops(out.intersect), circleArea / 4, 1e-9, 'a quarter of the cubic circle');
  near(areaOfLoops(out.unite), circleArea + 4 - circleArea / 4, 1e-9);
  near(areaOfLoops(out.minusFront), (circleArea * 3) / 4, 1e-9);
  for (const [op, loops] of Object.entries(out)) assertValid(loops, op, 3);
  assert.ok(out.intersect[0].segs.some((s) => s.k === 'C' || s.k === 'A'), 'the curved side stays curved');
});

// ------------------------------------------------------------------------------- the hand-made degenerate cases of the spike

test('the hand-made degenerate cases of the spike: valid outlines and the exact areas, every operation', () => {
  const failures = [];
  let ran = 0;
  for (const c of degenerateCases()) {
    const [A, B] = c.shapes;
    const a = regionArea(A);
    const b = regionArea(B);
    const exp = c.expected ? c.expected(a, b) : null;
    const area = {};
    for (const op of BOOLEAN_OPS) {
      let loops;
      try {
        loops = booleanOp(op, [A, B]);
      } catch (e) {
        assert.match(e.message, /cannot be combined reliably/, `${c.name} ${op}: only the plain refusal is allowed`);
        failures.push(`${c.name} ${op}: refused`);
        continue;
      }
      ran++;
      assertValid(loops, `${c.name} ${op}`, 4);
      area[op] = areaOfLoops(loops);
      if (exp && exp[op] !== undefined) assert.ok(Math.abs(area[op] - exp[op]) <= 1e-4 * Math.max(exp[op], 0.05), `${c.name} ${op}: area ${area[op]}, exact ${exp[op]}`);
    }
    // the identities between the four operations
    if (BOOLEAN_OPS.some((op) => area[op] === undefined)) continue;
    const { unite: U, intersect: I, minusFront: D, exclude: X } = area;
    const tol = 1e-4 * Math.max(a + b, 0.05);
    assert.ok(Math.abs(U - (a + b - I)) <= tol, `${c.name}: unite = A + B - intersect (${U} vs ${a + b - I})`);
    assert.ok(Math.abs(D - (a - I)) <= tol, `${c.name}: minus = A - intersect (${D} vs ${a - I})`);
    assert.ok(Math.abs(X - (U - I)) <= tol, `${c.name}: exclude = unite - intersect (${X} vs ${U - I})`);
  }
  assert.equal(ran, 59 * 4, `ran ${ran} operations`);
  assert.deepEqual(failures, [], 'no refusals on the hand-made cases');
});

// ------------------------------------------------------------------------------------------------------- property tests

test('property: 150 seeded random pairs, every operation valid, area identities hold, meaning checked at random points', () => {
  const rng = prng(2024);
  let refused = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const c = randomCase(seed);
    const [A, B] = c.shapes;
    const ext = extentOf(c.shapes);
    const res = {};
    for (const op of BOOLEAN_OPS) {
      try {
        res[op] = booleanOp(op, [A, B]);
      } catch (e) {
        assert.match(e.message, /cannot be combined reliably|too many segments/, c.name);
        refused++;
        res[op] = null;
        continue;
      }
      assertValid(res[op], `${c.name} ${op}`, ext);
      assert.equal(disagreements(op, [A, B], res[op], rng, 80), 0, `${c.name} ${op}: the result and the meaning of the operation agree`);
    }
    if (BOOLEAN_OPS.some((op) => !res[op])) continue;
    const a = regionArea(A);
    const b = regionArea(B);
    const [U, I, D, X] = [res.unite, res.intersect, res.minusFront, res.exclude].map(areaOfLoops);
    const tol = 1e-6 * (a + b) + 4e-9;
    assert.ok(Math.abs(U - (a + b - I)) <= tol, `${c.name}: unite ${U} = A ${a} + B ${b} - intersect ${I}`);
    assert.ok(Math.abs(D - (a - I)) <= tol, `${c.name}: minus ${D} = A - intersect`);
    assert.ok(Math.abs(X - (U - I)) <= tol, `${c.name}: exclude ${X} = unite - intersect`);
    assert.ok(I <= Math.min(a, b) + tol && U >= Math.max(a, b) - tol, `${c.name}: bounds`);
  }
  assert.equal(refused, 0, 'none of the random pairs is refused');
});

test('property: a shape combined with itself, with a rotated copy and with its own offset-sized neighbours stays exact', () => {
  const rng = prng(77);
  for (let i = 0; i < 25; i++) {
    const shape = i % 2 ? blob(rng, 0, 0, 2) : starPolygon(rng, 0, 0, 2);
    const A = nz(shape);
    const a = regionArea(A);
    near(areaOfLoops(booleanOp('unite', [A, A])), a, 1e-9 * Math.max(a, 1), 'A + A');
    assert.deepEqual(booleanOp('minusFront', [A, A]), [], 'A - A is nothing');
    // a copy turned by 90 degrees about the centre
    const turned = { closed: true, start: [-shape.start[1], shape.start[0]], segs: shape.segs.map((s) => (s.k === 'C' ? { k: 'C', c1: [-s.c1[1], s.c1[0]], c2: [-s.c2[1], s.c2[0]], p: [-s.p[1], s.p[0]] } : { k: 'L', p: [-s.p[1], s.p[0]] })) };
    const B = nz(turned);
    const I = areaOfLoops(booleanOp('intersect', [A, B]));
    const U = areaOfLoops(booleanOp('unite', [A, B]));
    near(U, 2 * a - I, 1e-6 * a + 1e-8, `shape ${i}: union of a shape and its turned copy`);
  }
});

// --------------------------------------------------------------------------------------------------- big inputs

test('a polygon of 400 edges united with a circle, and the refusal for inputs too big for the engine to be trusted', () => {
  const rng = prng(9);
  const poly = (n) => polygon(Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * PI;
    const r = 1.2 + 0.8 * rng();
    return [r * Math.cos(a), r * Math.sin(a)];
  }));
  const P = poly(400);
  const C = circleSp(0.3, 0.1, 1.5);
  const U = booleanOp('unite', [nz(P), nz(C)]);
  assertValid(U, '400 edges', 4);
  const a = Math.abs(exactArea(P));
  const I = areaOfLoops(booleanOp('intersect', [nz(P), nz(C)]));
  near(areaOfLoops(U), a + PI * 2.25 - I, 1e-6 * a, 'identity');
  // far too many segments: either the right answer or a refusal that says what to do, never a silently wrong shape
  const big = poly(1800);
  let out;
  try {
    out = booleanOp('unite', [nz(big), nz(C)]);
  } catch (e) {
    assert.match(e.message, /too many segments .* Simplify them first/);
  }
  if (out) assert.equal(disagreements('unite', [nz(big), nz(C)], out, prng(3), 200), 0);
});

// ------------------------------------------------------------------------------------------------------------ the command

const FILL = { fill: { color: '#ff0000', opacity: 1 }, stroke: null };
const OTHER = { fill: { color: '#0000ff', opacity: 1 }, stroke: { color: '#00ff00', opacity: 1, width: 0.05, cap: 'butt', join: 'miter', miter: 10, dash: null } };
const circle = (cx, cy, r, style = FILL) => makeShapePath({ kind: 'ellipse', cx, cy, rx: r, ry: r, rot: 0 }, style);
const rect = (x, y, w, h, style = FILL) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style);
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
  const r = s.execute('path.boolean', params);
  assert.equal(r.ok, true, `path.boolean ${JSON.stringify(params)}: ${r.error}`);
  assert.deepEqual(validateDoc(s.doc), [], 'the document stays valid');
  return r;
}

/** run() plus: one history step with this label, undo restores the very same document and selection, redo the later ones. */
function steps(s, params, label) {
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
  const r = s.execute('path.boolean', params);
  assert.equal(r.ok, false, `path.boolean ${JSON.stringify(params)} should be refused`);
  assert.match(r.error, re);
  assert.equal(r.internal, undefined, r.error);
  assert.equal(s.doc, doc, 'a refusal changes nothing');
  assert.equal(s.selection, sel);
  assert.equal(s.journal.length, n);
}

test('path.boolean unite: the inputs become one path where the topmost was, in its style, selected; undo and redo', () => {
  const s = fresh();
  const [a, b, c] = addAll(s, circle(0, 0, 2, OTHER), circle(3, 1, 1.5), rect(20, 20, 2, 2));
  const topStyle = get(s, b).style;
  const r = steps(s, { ids: [a, b], op: 'unite' }, 'Unite');
  assert.equal(r.selection.items.length, 1);
  assert.deepEqual(idsOf(s), [r.selection.items[0], c], 'the result sits where the topmost input was, below the untouched rectangle');
  const res = get(s, r.selection.items[0]);
  assert.equal(res.type, 'path');
  assert.deepEqual(res.style, topStyle, "the topmost input's style");
  assert.equal(res.fillRule, 'nonzero');
  assert.equal(res.shape, null, 'no longer a live shape');
  near(areaOfLoops(res.subpaths), PI * 4 + PI * 2.25 - lens(2, 1.5, Math.hypot(3, 1)), 1e-9);
  assert.equal(res.subpaths[0].segs.length, 2, 'two true arcs');
});

test('path.boolean: every op has its undo text, its place and its style', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 10, 6, OTHER), circle(4, 3, 2));
  const back = get(s, a).style;
  const top = get(s, b).style;
  const area = {};
  for (const [op, label] of [['unite', 'Unite'], ['minusFront', 'Minus front'], ['intersect', 'Intersect'], ['exclude', 'Exclude']]) {
    const before = s.doc;
    const r = steps(s, { ids: [a, b], op }, label);
    const res = get(s, r.selection.items[0]);
    assert.deepEqual(res.style, op === 'minusFront' ? back : top, `${op}: minus front keeps the backmost style, the others the topmost`);
    assert.deepEqual(idsOf(s), [res.id], `${op}: one result path`);
    area[op] = areaOfLoops(res.subpaths);
    assert.equal(s.undo(), true);
    assert.equal(s.doc, before);
    assert.deepEqual(idsOf(s), [a, b]);
  }
  near(area.unite, 60, 1e-9);
  near(area.minusFront, 60 - 4 * PI, 1e-9);
  near(area.intersect, 4 * PI, 1e-9);
  near(area.exclude, 60 - 4 * PI, 1e-9);
});

test('path.boolean minusFront: the backmost minus everything else, placed where the backmost was', () => {
  const s = fresh();
  const [a, x, b, c] = addAll(s, rect(0, 0, 10, 6, OTHER), rect(30, 30, 1, 1), circle(2, 3, 1), circle(7, 3, 1));
  const r = steps(s, { ids: [c, a, b], op: 'minusFront' }, 'Minus front'); // the order of the ids does not matter, the stacking order does
  const res = get(s, r.selection.items[0]);
  assert.deepEqual(idsOf(s), [res.id, x], "the result takes the backmost input's place: at the bottom of the layer");
  near(areaOfLoops(res.subpaths), 60 - 2 * PI, 1e-9);
  assert.equal(res.subpaths.length, 3, 'the outline and two holes');
  assert.equal(res.style.stroke.color, OTHER.stroke.color);
});

test('path.boolean takes the paths inside groups and counts a compound path as one', () => {
  const s = fresh();
  const ring = makePath([circleSp(0, 0, 3), circleSp(0, 0, 1)], FILL, { fillRule: 'evenodd' });
  const group = makeGroup([circle(1, 0, 3), rect(-5, -5, 1, 1)]);
  const [rid, gid] = addAll(s, ring, group);
  assert.equal(getCommandEnabled(s, { ids: [rid] }), false, 'a compound path is one path');
  assert.equal(getCommandEnabled(s, { ids: [gid] }), true, 'a group of two paths is enough');
  const r = steps(s, { ids: [rid, gid], op: 'unite' }, 'Unite');
  const res = get(s, r.selection.items[0]);
  // the ring's hole is covered by the circle; the far square stays a piece of its own
  assert.equal(res.subpaths.length, 2);
  near(areaOfLoops(res.subpaths), 18 * PI - lens(3, 3, 1) + 1, 1e-9);
  assert.equal(findItem(s.doc, res.id).parent.id, gid, 'it sits where the topmost path was: inside the group');
  assert.equal(get(s, gid).items.length, 1);
  assert.deepEqual(idsOf(s), [gid]);
  // a group alone with one path inside is not enough
  const t = fresh();
  const [only] = addAll(t, makeGroup([circle(0, 0, 1)]));
  refuses(t, { ids: [only], op: 'unite' }, /at least two/i);
});

function getCommandEnabled(s, params) {
  return getCommand('path.boolean').enabled(s.doc, s.selection, params);
}

test('path.boolean refuses in plain words: too few paths, locked or hidden ones, nothing left, a bad op or id', () => {
  const s = fresh();
  const [a, b, far] = addAll(s, circle(0, 0, 1), circle(1, 0, 1), circle(50, 50, 1));
  refuses(s, { ids: [a], op: 'unite' }, /at least two/i);
  refuses(s, { ids: [], op: 'unite' }, /nothing is selected/i);
  refuses(s, { ids: [a, b], op: 'xor' }, /op must be one of unite, minusFront, intersect, exclude/);
  refuses(s, { ids: [a, b] }, /op must be one of/);
  refuses(s, { ids: [a, 'nope'], op: 'unite' }, /There is no object with the id "nope"/);
  refuses(s, { ids: [a, far], op: 'intersect' }, /do not overlap/i);
  // locked and hidden ones are not touched
  assert.equal(s.execute('object.setProps', { ids: [b], locked: true }).ok, true);
  refuses(s, { ids: [a, b], op: 'unite' }, /locked/i);
  s.undo();
  assert.equal(s.execute('object.setProps', { ids: [b], hidden: true }).ok, true);
  refuses(s, { ids: [a, b], op: 'unite' }, /hidden/i);
  s.undo();
  // a locked path inside a group counts too
  const g = makeGroup([circle(5, 5, 1), makePath([circleSp(5, 5, 2)], FILL, { locked: true })]);
  const [gid] = addAll(s, g);
  refuses(s, { ids: [a, gid], op: 'unite' }, /locked/i);
  // nothing left
  const t = fresh();
  const [c, d] = addAll(t, circle(0, 0, 1), circle(0, 0, 1));
  refuses(t, { ids: [c, d], op: 'minusFront' }, /nothing would be left/i);
  refuses(t, { ids: [c, d], op: 'exclude' }, /nothing would be left/i);
  // the selection is the default for ids
  const u = fresh();
  const [e, f] = addAll(u, circle(0, 0, 1), circle(1, 0, 1));
  assert.deepEqual(u.selection.items, [e, f]);
  const r = u.execute('path.boolean', { op: 'intersect' });
  assert.equal(r.ok, true, r.error);
  assert.equal(u.doc.layers[0].items.length, 1);
});
