// L2 · Path booleans ("Pathfinder"): unite, minus front, intersect, exclude on any number of shapes made of lines, true
// arcs and cubics. The engine is path-bool (MIT, Adam Platkevic: https://github.com/r-flash/PathBool.js), which takes circular
// arcs as they are and returns them as arcs, so a circle stays a circle through any number of operations. Around it:
//   - the drawing is moved to the origin first (path-bool loses accuracy on small arcs far away from it);
//   - every result is CHECKED against the inputs (points just inside and just outside the outline of the result, and just
//     either side of the outlines of the inputs, are tested with exact winding numbers); a result that fails is computed again
//     with the arcs written as cubics and then with the inputs nudged by a few millionths of their size, and when nothing
//     passes the call throws instead of handing back a wrong shape;
//   - the result is tidied: pieces of one straight line or one circle are merged, slivers below 1e-9 square inches dropped,
//     orientation made consistent (outer loops counter-clockwise, holes clockwise: fill rule 'nonzero').
// test/spike/ compares this engine with others and shows where the engine alone fails.

import { PathBoolean, PathBooleanOperation, FillRule } from 'path-bool';
import { arcInfo, arcToCubics, LINE_BULGE } from './arc.js';
import { closeSubpath, reverseSubpath, subpathArea, subpathBounds, subpathWinding } from './path.js';
import { recognizeArcs } from './arcfit.js';
import { segBounds, segNearest, segPoint, segTangentDir } from './seg.js';

const cp = (p) => [p[0], p[1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const BOOLEAN_OPS = ['unite', 'minusFront', 'intersect', 'exclude'];

/** The shapes cannot be combined (reliably); the message is in plain words and is meant to be shown as it stands. */
export class BooleanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BooleanError';
  }
}

/** Loops enclosing less than this many square inches are dropped from every result. */
export const SLIVER_AREA = 1e-9;

const CODE = {
  unite: PathBooleanOperation.Union,
  minusFront: PathBooleanOperation.Difference,
  intersect: PathBooleanOperation.Intersection,
  exclude: PathBooleanOperation.Exclusion,
};

// ------------------------------------------------------------------------------------------------------- input handling

const finitePt = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function finiteSeg(s) {
  if (!s || !finitePt(s.p)) return false;
  if (s.k === 'C') return finitePt(s.c1) && finitePt(s.c2);
  if (s.k === 'A') return Number.isFinite(s.b);
  return s.k === 'L';
}

/** The larger side of the box around every end point and control point of the inputs (throws when a number is not finite). */
function pointExtent(inputs) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p) => {
    b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
  };
  for (const inp of inputs) {
    for (const sp of inp.subpaths || []) {
      if (!sp || !Array.isArray(sp.segs)) continue;
      if (!finitePt(sp.start) || !sp.segs.every(finiteSeg)) throw new BooleanError('A shape has a coordinate that is not a number');
      add(sp.start);
      for (const s of sp.segs) {
        add(s.p);
        if (s.k === 'C') {
          add(s.c1);
          add(s.c2);
        }
      }
    }
  }
  const e = Math.max(b[2] - b[0], b[3] - b[1]);
  return Number.isFinite(e) && e > 0 ? e : 1;
}

/**
 * Closed, cleaned copies of the subpaths: open ones closed by a line, zero-length segments gone, arcs too flat to matter turned
 * into lines. Subpaths with nothing left are dropped.
 */
function cleanSubpaths(subpaths, eps) {
  const out = [];
  for (const raw of subpaths || []) {
    if (!raw || !Array.isArray(raw.segs) || !raw.segs.length) continue;
    const sp = raw.closed ? raw : closeSubpath(raw);
    const segs = [];
    let prev = sp.start;
    for (const s of sp.segs) {
      if (s.k === 'L') {
        if (dist(prev, s.p) > eps) segs.push({ k: 'L', p: cp(s.p) });
      } else if (s.k === 'A') {
        const chord = dist(prev, s.p);
        if (chord > eps) {
          // a bulge arc cannot be a whole circle, so a zero chord means nothing; a very flat arc is a line
          if (Math.abs(s.b) < LINE_BULGE || (Math.abs(s.b) * chord) / 2 < eps * 1e-3) segs.push({ k: 'L', p: cp(s.p) });
          else segs.push({ k: 'A', p: cp(s.p), b: s.b });
        }
      } else if (dist(prev, s.p) > eps || dist(prev, s.c1) > eps || dist(prev, s.c2) > eps) {
        segs.push({ k: 'C', c1: cp(s.c1), c2: cp(s.c2), p: cp(s.p) });
      }
      prev = s.p;
    }
    if (!segs.length) continue;
    segs[segs.length - 1].p = cp(sp.start); // closed means the last segment ends exactly at the start
    out.push({ closed: true, start: cp(sp.start), segs });
  }
  return out;
}

/** The drawing's box: { cx, cy, extent } over every subpath of every input. */
function frameOf(inputs) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const inp of inputs) {
    for (const sp of inp.subpaths) {
      const q = subpathBounds(sp);
      b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])];
    }
  }
  const extent = Math.max(b[2] - b[0], b[3] - b[1]);
  return { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, extent: extent > 0 ? extent : 1 };
}

function shiftSubpath(sp, dx, dy) {
  const mv = (p) => [p[0] + dx, p[1] + dy];
  const out = {
    closed: true,
    start: mv(sp.start),
    segs: sp.segs.map((s) => (s.k === 'C' ? { k: 'C', c1: mv(s.c1), c2: mv(s.c2), p: mv(s.p) } : s.k === 'A' ? { k: 'A', p: mv(s.p), b: s.b } : { k: 'L', p: mv(s.p) })),
  };
  out.segs[out.segs.length - 1].p = cp(out.start);
  return out;
}

/** The subpath turned by `theta` radians about the origin (arcs keep their bulge). */
function turnSubpath(sp, theta) {
  if (!theta) return sp;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const mv = (p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
  const out = {
    closed: true,
    start: mv(sp.start),
    segs: sp.segs.map((q) => (q.k === 'C' ? { k: 'C', c1: mv(q.c1), c2: mv(q.c2), p: mv(q.p) } : q.k === 'A' ? { k: 'A', p: mv(q.p), b: q.b } : { k: 'L', p: mv(q.p) })),
  };
  out.segs[out.segs.length - 1].p = cp(out.start);
  return out;
}

/** path-bool's form of the subpaths: a flat list of ['L' | 'C' | 'A', ...] segments. `arcs: false` writes arcs as cubics. */
function toEngine(subpaths, arcs) {
  const path = [];
  for (const sp of subpaths) {
    let p0 = sp.start;
    for (const s of sp.segs) {
      if (s.k === 'L') path.push(['L', cp(p0), cp(s.p)]);
      else if (s.k === 'C') path.push(['C', cp(p0), cp(s.c1), cp(s.c2), cp(s.p)]);
      else {
        const info = arcs ? arcInfo(p0, s.p, s.b) : null;
        if (info) path.push(['A', cp(p0), info.r, info.r, 0, Math.abs(info.sweep) > Math.PI, info.sweep > 0, cp(s.p)]);
        else {
          let q = p0;
          for (const c of arcToCubics(p0, s.p, s.b)) {
            path.push(['C', cp(q), cp(c.c1), cp(c.c2), cp(c.p)]);
            q = c.p;
          }
        }
      }
      p0 = s.p;
    }
  }
  return path;
}

// ------------------------------------------------------------------------------------------------------ output handling

/** Bulge of an SVG arc (radius r, large and sweep flags) from p0 to p1; 0 when it cannot be one. */
function bulgeOfEngineArc(p0, p1, r, large, sweep) {
  const chord = dist(p0, p1);
  if (!(chord > 0) || !(r > 0)) return 0;
  const half = Math.asin(Math.min(1, chord / (2 * r)));
  const theta = large ? 2 * Math.PI - 2 * half : 2 * half;
  const b = Math.tan(theta / 4);
  return sweep ? b : -b;
}

/**
 * The engine's concatenated path cut into closed loops (subpaths of the core form). Consecutive segments of a loop meet only
 * to within the engine's own vertex tolerance (about 1e-6 for a drawing 50 inches across, less for smaller ones), so `eps` is
 * that tolerance: a segment starting within eps of the previous end continues the loop, a loop is complete when it returns to
 * within eps of its start. Returns null when one does not close.
 */
function loopsFromEngine(paths, eps) {
  const loops = [];
  let cur = null;
  let ok = true;
  const finish = () => {
    if (!cur) return;
    if (dist(cur.end, cur.start) > eps) ok = false;
    else {
      cur.segs[cur.segs.length - 1].p = cp(cur.start);
      loops.push({ closed: true, start: cp(cur.start), segs: cur.segs });
    }
    cur = null;
  };
  for (const seg of paths.flat()) {
    const a = seg[1];
    const b = seg[seg.length - 1];
    if (cur && dist(cur.end, a) > eps) finish();
    if (!cur) cur = { start: cp(a), end: cp(a), segs: [] };
    let out;
    if (seg[0] === 'L') out = { k: 'L', p: cp(b) };
    else if (seg[0] === 'C') out = { k: 'C', c1: cp(seg[2]), c2: cp(seg[3]), p: cp(b) };
    else if (seg[0] === 'Q') {
      const q = seg[2];
      out = { k: 'C', c1: [a[0] + (2 / 3) * (q[0] - a[0]), a[1] + (2 / 3) * (q[1] - a[1])], c2: [b[0] + (2 / 3) * (q[0] - b[0]), b[1] + (2 / 3) * (q[1] - b[1])], p: cp(b) };
    } else {
      const bulge = bulgeOfEngineArc(a, b, (seg[2] + seg[3]) / 2, seg[5], seg[6]);
      out = bulge === 0 || !Number.isFinite(bulge) ? { k: 'L', p: cp(b) } : { k: 'A', p: cp(b), b: bulge };
    }
    cur.segs.push(out);
    cur.end = cp(b);
    if (dist(b, cur.start) <= eps) finish(); // back at the start: the loop is complete
  }
  finish();
  return ok ? loops : null;
}

/** Drops zero-length segments of a closed loop (the last segment keeps ending exactly at the start); null when none is left. */
function dropTinySegs(loop, eps) {
  const segs = [];
  let prev = loop.start;
  for (const s of loop.segs) {
    if (s.k !== 'C' && dist(prev, s.p) <= eps) continue;
    segs.push(s);
    prev = s.p;
  }
  if (!segs.length) return null;
  segs[segs.length - 1] = { ...segs[segs.length - 1], p: cp(loop.start) };
  return { closed: true, start: cp(loop.start), segs };
}

/** recognizeArcs, then once more with the loop started one vertex earlier so that a run crossing the start is merged too. */
export function mergePieces(loop, tol) {
  let sp = recognizeArcs(loop, tol);
  const n = sp.segs.length;
  if (n >= 3) {
    const startOfLast = sp.segs[n - 2].p;
    const rotated = { closed: true, start: cp(startOfLast), segs: [{ ...sp.segs[n - 1] }, ...sp.segs.slice(0, n - 1)] };
    const merged = recognizeArcs(rotated, tol);
    if (merged.segs.length < n) sp = merged;
  }
  return sp;
}

/**
 * Nesting depth of every loop: the number of other loops that contain it. The loops of a result never cross, so points ON the
 * outline of a loop (the middles of its longest segments) are tested against each of the others and the majority decides. A
 * probe a little way off the outline would jump across a hairline gap: two halves of a square cut by a bar a millionth of an
 * inch thick are two outer loops, not a loop inside a loop.
 */
function nestingDepths(loops) {
  const probes = loops.map((lp) => {
    const ranked = [];
    let p0 = lp.start;
    lp.segs.forEach((s, k) => {
      ranked.push([dist(p0, s.p), segPoint(p0, s, 0.5)]);
      p0 = s.p;
    });
    ranked.sort((a, b) => b[0] - a[0]);
    return ranked.slice(0, 5).map((r) => r[1]);
  });
  return loops.map((lp, i) => {
    let d = 0;
    loops.forEach((other, j) => {
      if (j === i) return;
      let inside = 0;
      for (const q of probes[i]) if (subpathWinding(other, q) !== 0) inside++;
      if (2 * inside > probes[i].length) d++;
    });
    return d;
  });
}

/** Outer loops counter-clockwise, holes clockwise (alternating with the nesting depth). */
function orient(loops) {
  if (loops.length <= 1) return loops.map((l) => (subpathArea(l) < 0 ? reverseSubpath(l) : l));
  if (loops.length > 64) return loops.map(reverseSubpath); // path-bool writes outer loops clockwise and holes counter-clockwise
  const depth = nestingDepths(loops);
  return loops.map((l, i) => ((subpathArea(l) > 0) === (depth[i] % 2 === 0) ? l : reverseSubpath(l)));
}

/** Loops tidied for the caller (still in the centred frame): tiny pieces gone, slivers dropped, pieces merged, orientation fixed. */
function tidy(loops, frame) {
  const eps = 1e-12 * frame.extent;
  const tol = Math.max(1e-9, 1e-5 * frame.extent);
  const kept = [];
  for (const raw of loops) {
    const loop = dropTinySegs(raw, eps);
    const area = loop ? Math.abs(subpathArea(loop)) : 0;
    if (!loop || area < SLIVER_AREA) continue;
    // merging works to a tolerance of a few millionths of the size: a strip thinner than that must not be merged into nothing
    const merged = mergePieces(loop, tol);
    kept.push(Math.abs(Math.abs(subpathArea(merged)) - area) <= 0.01 * area ? merged : loop);
  }
  return orient(kept);
}

// ---------------------------------------------------------------------------------------------------------- checking

/** Is `pt` inside the filled area of an input, by its fill rule? */
function insideInput(inp, pt) {
  let w = 0;
  for (const sp of inp.subpaths) w += subpathWinding(sp, pt);
  return inp.fillRule === 'evenodd' ? Math.abs(w) % 2 === 1 : w !== 0;
}

/** What the operation says about a point, from the inputs' own answers. */
function expectedInside(op, inputs, pt) {
  if (op === 'intersect') return inputs.every((inp) => insideInput(inp, pt));
  if (op === 'unite') return inputs.some((inp) => insideInput(inp, pt));
  if (op === 'minusFront') return insideInput(inputs[0], pt) && !inputs.slice(1).some((inp) => insideInput(inp, pt));
  let n = 0;
  for (const inp of inputs) if (insideInput(inp, pt)) n++;
  return n % 2 === 1;
}

function insideLoops(loops, pt) {
  let w = 0;
  for (const l of loops) w += subpathWinding(l, pt);
  return w !== 0;
}

/** Index of the segments of the inputs: near(pt, r, limit) counts the ones that pass within r of the point (stops at limit). */
function segmentIndex(inputs) {
  const items = [];
  for (const inp of inputs) {
    for (const sp of inp.subpaths) {
      let p0 = sp.start;
      for (const s of sp.segs) {
        items.push({ p0, s, box: segBounds(p0, s) });
        p0 = s.p;
      }
    }
  }
  return (pt, r, limit) => {
    let n = 0;
    for (const it of items) {
      const b = it.box;
      if (pt[0] < b[0] - r || pt[0] > b[2] + r || pt[1] < b[1] - r || pt[1] > b[3] + r) continue;
      if (segNearest(it.p0, it.s, pt).d < r && ++n >= limit) break;
    }
    return n;
  };
}

const MAX_SAMPLES = 48;

/** Above this many segments in all the inputs a failed check is put down to the engine's pair limit (see booleanOp). */
const BIG = 1500;

/** Every [p0, seg] of the loops. */
function segsOf(subpaths) {
  const out = [];
  for (const sp of subpaths) {
    let p0 = sp.start;
    for (const s of sp.segs) {
      out.push([p0, s]);
      p0 = s.p;
    }
  }
  return out;
}

/**
 * Checks the result (same frame as the inputs) against the inputs with exact winding numbers at points a little way (delta) to
 * each side of an outline:
 *   - along the outlines of the inputs the result must say what the operation says. A point is judged when no outline of an
 *     input passes closer to it than half of delta (the engine is accurate to far less), so two outlines that nearly coincide
 *     cannot hide a wrong answer: the points are judged against both of them at once;
 *   - along the outline of the result the operation must hold on the left and fail on the right, except where a second input
 *     outline passes near (a region thinner than delta has no room for both points).
 */
function resultHolds(op, inputs, loops, extent) {
  const delta = Math.max(2e-5 * extent, 4e-5); // 4e-5 in: a sliver the size of SLIVER_AREA can never contain a judged point
  const near = segmentIndex(inputs);
  const judged = (q) => near(q, 0.5 * delta, 1) === 0;
  const sample = (pairs, test) => {
    const step = Math.max(1, Math.ceil(pairs.length / MAX_SAMPLES));
    for (let i = 0; i < pairs.length; i += step) {
      const [p0, s] = pairs[i];
      if (dist(p0, s.p) < 8 * delta && s.k !== 'A') continue;
      const m = segPoint(p0, s, 0.5);
      const t = segTangentDir(p0, s, 0.5);
      if (!t[0] && !t[1]) continue;
      const n = [-t[1], t[0]];
      if (!test(m, [m[0] + n[0] * delta, m[1] + n[1] * delta], [m[0] - n[0] * delta, m[1] - n[1] * delta])) return false;
    }
    return true;
  };
  const resultOk = sample(segsOf(loops), (m, left, right) => near(m, 2.5 * delta, 2) >= 2 || (expectedInside(op, inputs, left) && !expectedInside(op, inputs, right)));
  if (!resultOk) return false;
  const agrees = (q) => !judged(q) || expectedInside(op, inputs, q) === insideLoops(loops, q);
  return sample(segsOf(inputs.flatMap((inp) => inp.subpaths)), (m, left, right) => agrees(left) && agrees(right));
}

// ------------------------------------------------------------------------------------------------------------- the call

function runEngine(op, inputs, arcs) {
  const eng = inputs.map((inp) => ({ path: toEngine(inp.subpaths, arcs), fillRule: inp.fillRule === 'evenodd' ? FillRule.EvenOdd : FillRule.NonZero }));
  return new PathBoolean(eng).get(inputs.length === 1 ? PathBooleanOperation.Union : CODE[op]);
}

/**
 * The attempts in order: as given; turned by an odd angle (the engine decides some faces by casting rays, and what fails for
 * one direction of the rays works for another); arcs as cubics; the inputs after the first nudged by a few millionths of the
 * size, which changes the geometry a little and is the last resort.
 */
const ATTEMPTS = [
  { arcs: true, nudge: 0, turn: 0 },
  { arcs: true, nudge: 0, turn: 0.3827 },
  { arcs: false, nudge: 0, turn: 0 },
  { arcs: true, nudge: 0, turn: 1.1071 },
  { arcs: false, nudge: 0, turn: 2.0944 },
  { arcs: true, nudge: 1, turn: 0 },
  { arcs: false, nudge: 2, turn: 0.7 },
  { arcs: true, nudge: 3, turn: 1.5 },
];

function nudged(inputs, nudge, extent) {
  if (!nudge) return inputs;
  const d = 3e-6 * extent * (1 + nudge * 0.5);
  return inputs.map((inp, k) => {
    if (k === 0) return inp;
    const a = nudge * 2.399963 + k * 1.3;
    return { fillRule: inp.fillRule, subpaths: inp.subpaths.map((sp) => shiftSubpath(sp, d * Math.cos(a), d * Math.sin(a))) };
  });
}

/**
 * Combines shapes.
 *   op      'unite' (everything covered by any input), 'minusFront' (the backmost input minus all the others), 'intersect'
 *           (covered by ALL inputs), 'exclude' (covered an odd number of times)
 *   inputs  [{ subpaths, fillRule }] in paint order, back to front (open subpaths count as closed, like a fill does)
 * Returns the subpaths of the result (fill rule 'nonzero': outer loops counter-clockwise, holes clockwise; empty when nothing
 * is left). Lines, arcs and cubics come out as lines, arcs and cubics; pieces of one line or one circle are merged.
 * Throws a BooleanError in plain words when a coordinate is not a number, or when the shapes cannot be combined reliably (their
 * edges nearly touch in a way the engine cannot settle even after the retries).
 * `options.check: false` skips the checking of the result and the retries (tests use it to see the engine alone).
 */
export function booleanOp(op, inputs, options = {}) {
  if (!BOOLEAN_OPS.includes(op)) throw new RangeError(`Unknown boolean operation "${String(op)}"`);
  if (!Array.isArray(inputs)) throw new RangeError('inputs must be a list of { subpaths, fillRule }');
  const eps0 = 1e-13 * pointExtent(inputs);
  let cleaned = inputs.map((inp) => ({ subpaths: cleanSubpaths(inp.subpaths, eps0), fillRule: inp.fillRule === 'evenodd' ? 'evenodd' : 'nonzero' }));
  // an input that covers nothing: it empties an intersection and a minus-front with it as the backmost, else it is ignored
  if (op === 'intersect' && cleaned.some((c) => !c.subpaths.length)) return [];
  if (op === 'minusFront' && cleaned.length && !cleaned[0].subpaths.length) return [];
  cleaned = cleaned.filter((c) => c.subpaths.length);
  if (!cleaned.length) return [];
  const frame = frameOf(cleaned);
  const centred = cleaned.map((inp) => ({ fillRule: inp.fillRule, subpaths: inp.subpaths.map((sp) => shiftSubpath(sp, -frame.cx, -frame.cy)) }));
  const check = options.check !== false;
  const segCount = centred.reduce((n, inp) => n + inp.subpaths.reduce((m, sp) => m + sp.segs.length, 0), 0);
  // path-bool stops looking for crossings after 20000 candidate pairs of edges and then answers wrongly without a word: with
  // this many segments a failed check is probably that, and trying again would only take longer
  const attempts = check && segCount <= BIG ? ATTEMPTS : ATTEMPTS.slice(0, 1);
  for (const at of attempts) {
    const moved = nudged(centred, at.nudge, frame.extent);
    const ins = at.turn ? moved.map((inp) => ({ fillRule: inp.fillRule, subpaths: inp.subpaths.map((sp) => turnSubpath(sp, at.turn)) })) : moved;
    let loops = null;
    try {
      loops = loopsFromEngine(runEngine(op, ins, at.arcs), 2e-6 * Math.min(1, frame.extent / 50) + 1e-12 * frame.extent);
    } catch (e) {
      loops = null; // the engine gave up (or tripped over its own checks): try the next way
    }
    if (!loops) continue;
    const done = tidy(loops, frame);
    if (!check || resultHolds(op, ins, done, frame.extent)) return done.map((l) => shiftSubpath(turnSubpath(l, -at.turn), frame.cx, frame.cy));
  }
  if (segCount > BIG) throw new BooleanError(`These shapes have too many segments (${segCount}) to combine in one step. Simplify them first, or combine smaller parts`);
  throw new BooleanError('These shapes cannot be combined reliably: some of their edges almost touch. Move one of them a little and try again');
}

/**
 * The region a set of subpaths fills, as clean loops (outer counter-clockwise, holes clockwise, no overlaps): the same as
 * uniting the subpaths with themselves under their fill rule.
 */
export function regionOf(subpaths, fillRule = 'nonzero') {
  return booleanOp('unite', [{ subpaths, fillRule }]);
}
