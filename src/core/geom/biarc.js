// L0 · Cubic Bezier -> lines and circular arcs within a tolerance (biarc fitting). Shared by the DXF writer (CNC
// profile wants LINE / ARC) and Offset Path.
//
// Method: split the cubic where its tangent folds back (cusps, straight overshoots) and at inflections; fit each piece
// with a single line, a single arc, or the equal-tangent-length biarc through its end points and end tangents (two arcs
// that meet with a common tangent); check the fit by sampling in both directions; if it is off by more than tol, halve
// the piece and try again. Every piece keeps the cubic's own tangent at its ends, so neighbouring pieces join smoothly.

import { segPoint, segTangent, segTangentDir, segNearest } from './seg.js';
import { arcThrough } from './arc.js';

const MAX_DEPTH = 18;
const SAFETY = 0.9; // accept a piece at this fraction of the tolerance (sampling can miss the exact peak)

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dotp = (a, b) => a[0] * b[0] + a[1] * b[1];
const crossp = (a, b) => a[0] * b[1] - a[1] * b[0];
const len = (a) => Math.hypot(a[0], a[1]);

// ---- cubic helpers ----

/** Power-basis coefficients [k0, k1, k2, k3] (each [x, y]) of the cubic starting at p0. */
function coeffs(p0, c) {
  const k = [[], [], [], []];
  for (let i = 0; i < 2; i++) {
    k[0][i] = p0[i];
    k[1][i] = 3 * (c.c1[i] - p0[i]);
    k[2][i] = 3 * (c.c2[i] - 2 * c.c1[i] + p0[i]);
    k[3][i] = c.p[i] - 3 * c.c2[i] + 3 * c.c1[i] - p0[i];
  }
  return k;
}

function quadRoots(a, b, c) {
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  if (!(scale > 0)) return [];
  if (Math.abs(a) <= 1e-13 * scale) return b !== 0 ? [-c / b] : [];
  const disc = b * b - 4 * a * c;
  if (disc < 0) return [];
  const sd = Math.sqrt(disc);
  const q = -0.5 * (b + (b >= 0 ? sd : -sd));
  const out = [q / a];
  if (q !== 0) out.push(c / q);
  return out;
}

/** Splits the cubic at t into two cubics (de Casteljau). */
function splitAt(p0, c, t) {
  const l = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const a = l(p0, c.c1);
  const b = l(c.c1, c.c2);
  const cc = l(c.c2, c.p);
  const d = l(a, b);
  const e = l(b, cc);
  const m = l(d, e);
  return [
    { k: 'C', c1: a, c2: d, p: m },
    { k: 'C', c1: e, c2: cc, p: [c.p[0], c.p[1]] },
  ];
}

/** Parameters in (0, 1) where the tangent vanishes (cusps and the turning points of a straight overshoot). */
function cuspParams(p0, c) {
  const k = coeffs(p0, c);
  const scale = Math.max(len(k[1]), len(k[2]), len(k[3]), 1e-300);
  const out = [];
  for (const axis of [0, 1]) {
    for (const t of quadRoots(3 * k[3][axis], 2 * k[2][axis], k[1][axis])) {
      if (!(t > 1e-9 && t < 1 - 1e-9)) continue;
      const other = 1 - axis;
      const v = (3 * k[3][other] * t + 2 * k[2][other]) * t + k[1][other];
      if (Math.abs(v) <= 1e-7 * scale) out.push(t);
    }
  }
  out.sort((a, b) => a - b);
  return out.filter((t, i) => i === 0 || t - out[i - 1] > 1e-9);
}

/** Parameters in (0, 1) of the inflections (curvature changes sign). */
function inflectionParams(p0, c) {
  const k = coeffs(p0, c);
  const scale = Math.max(len(k[1]) * len(k[2]), len(k[1]) * len(k[3]), len(k[2]) * len(k[3]), 1e-300);
  const a2 = 6 * crossp(k[2], k[3]);
  const a1 = 6 * crossp(k[1], k[3]);
  const a0 = 2 * crossp(k[1], k[2]);
  if (Math.max(Math.abs(a0), Math.abs(a1), Math.abs(a2)) <= 1e-12 * scale) return [];
  return quadRoots(a2, a1, a0)
    .filter((t) => t > 1e-6 && t < 1 - 1e-6)
    .sort((a, b) => a - b);
}

// ---- error measurement ----

const cubicPoint = (p0, c, t) => segPoint(p0, c, t);

/** Distance from q to the cubic, found by a local Newton search from the best of a few samples (an upper bound of the true distance). */
function distToCubicLocal(q, p0, c, samplePts) {
  let bt = 0;
  let bd = Infinity;
  for (let i = 0; i < samplePts.length; i++) {
    const d = Math.hypot(samplePts[i][0] - q[0], samplePts[i][1] - q[1]);
    if (d < bd) {
      bd = d;
      bt = i / (samplePts.length - 1);
    }
  }
  let t = bt;
  for (let it = 0; it < 8; it++) {
    const p = cubicPoint(p0, c, t);
    const d1 = segTangent(p0, c, t);
    const h = 1e-6;
    const d1b = segTangent(p0, c, Math.min(1, t + h));
    const d1a = segTangent(p0, c, Math.max(0, t - h));
    const d2 = [(d1b[0] - d1a[0]) / (Math.min(1, t + h) - Math.max(0, t - h)), (d1b[1] - d1a[1]) / (Math.min(1, t + h) - Math.max(0, t - h))];
    const f = (p[0] - q[0]) * d1[0] + (p[1] - q[1]) * d1[1];
    const df = d1[0] * d1[0] + d1[1] * d1[1] + (p[0] - q[0]) * d2[0] + (p[1] - q[1]) * d2[1];
    if (!(Math.abs(df) > 1e-30)) break;
    const tn = Math.max(0, Math.min(1, t - f / df));
    if (Math.abs(tn - t) < 1e-14) {
      t = tn;
      break;
    }
    t = tn;
  }
  const p = cubicPoint(p0, c, t);
  return Math.min(bd, Math.hypot(p[0] - q[0], p[1] - q[1]));
}

/** Largest sampled distance between the cubic and the line/arc chain `approx` (both directions). */
function approxError(p0, c, approx) {
  const M = 12;
  const pts = [];
  for (let i = 0; i <= M; i++) pts.push(cubicPoint(p0, c, i / M));
  let err = 0;
  for (const q of pts) {
    let best = Infinity;
    let st = p0;
    for (const s of approx) {
      best = Math.min(best, segNearest(st, s, q).d);
      st = s.p;
    }
    if (best > err) err = best;
  }
  let st = p0;
  for (const s of approx) {
    const K = s.k === 'L' ? 4 : 10;
    for (let j = 1; j <= K; j++) {
      const q = segPoint(st, s, j / K);
      const d = distToCubicLocal(q, p0, c, pts);
      if (d > err) err = d;
    }
    st = s.p;
  }
  return err;
}

// ---- candidates ----

/** Signed angle from vector a to vector b, in (-pi, pi]. */
const angleTo = (a, b) => Math.atan2(crossp(a, b), dotp(a, b));

/** Bulge of the arc from p to q that leaves p along unit tangent t. */
const bulgeFromStartTangent = (p, q, t) => Math.tan(angleTo(t, sub(q, p)) / 2);

/**
 * Biarc through p0, p1 with unit end tangents t0, t1: two arcs that meet with a common tangent at J. The tangent lengths
 * from the ends to the corner points of the control polygon are alpha (at p0) and beta = rho * alpha (at p1); rho = 1 is
 * the classic equal-tangent biarc. Returns [arc1, arc2] segments (lines where an arc is straight), or null.
 */
function biarc(p0, p1, t0, t1, rho = 1) {
  const D = sub(p1, p0);
  const d2 = dotp(D, D);
  if (!(d2 > 0)) return null;
  const v = [t0[0] + rho * t1[0], t0[1] + rho * t1[1]];
  const k = 1 - dotp(t0, t1);
  const dv = dotp(D, v);
  let alpha;
  if (rho * k > 1e-12) alpha = (-dv + Math.sqrt(dv * dv + 2 * rho * k * d2)) / (2 * rho * k);
  else if (dv > 0) alpha = d2 / (2 * dv);
  else return null;
  if (!(alpha > 0) || !Number.isFinite(alpha)) return null;
  const beta = rho * alpha;
  const w1 = [p0[0] + alpha * t0[0], p0[1] + alpha * t0[1]];
  const w2 = [p1[0] - beta * t1[0], p1[1] - beta * t1[1]];
  // the joint sits on the segment w1-w2 at distance alpha from w1 (and beta from w2)
  const f = alpha / (alpha + beta);
  const J = [w1[0] + (w2[0] - w1[0]) * f, w1[1] + (w2[1] - w1[1]) * f];
  const out = [];
  const d1 = sub(J, p0);
  const dd2 = sub(p1, J);
  if (len(d1) > 1e-12) {
    const b = bulgeFromStartTangent(p0, J, t0);
    if (!Number.isFinite(b)) return null;
    out.push(Math.abs(b) < 1e-9 ? { k: 'L', p: J } : { k: 'A', p: J, b });
  }
  if (len(dd2) > 1e-12) {
    // end tangent t1 at p1: the angle from the chord J->p1 to t1 is half the sweep
    const b = Math.tan(angleTo(dd2, t1) / 2);
    if (!Number.isFinite(b)) return null;
    out.push(Math.abs(b) < 1e-9 ? { k: 'L', p: [p1[0], p1[1]] } : { k: 'A', p: [p1[0], p1[1]], b });
  } else if (out.length) out[out.length - 1].p = [p1[0], p1[1]];
  return out.length ? out : null;
}

/** Fits one cubic piece (no cusps or inflections inside) and appends L/A segments to `out`. */
function fitPiece(p0, c, tol, depth, out) {
  const lim = tol * SAFETY;
  const chord = sub(c.p, p0);
  const cl = len(chord);
  const t0 = segTangentDir(p0, c, 0);
  const t1 = segTangentDir(p0, c, 1);
  // 1. a straight line
  const ctl = Math.max(distLine(p0, c.p, c.c1), distLine(p0, c.p, c.c2));
  if (cl > 0 && ctl <= 2.5 * tol) {
    const line = [{ k: 'L', p: [c.p[0], c.p[1]] }];
    if (approxError(p0, c, line) <= lim) return void out.push(line[0]);
  } else if (!(cl > 0) && Math.max(len(sub(c.c1, p0)), len(sub(c.c2, p0))) <= lim) {
    return void out.push({ k: 'L', p: [c.p[0], c.p[1]] });
  }
  if (cl > 0 && (t0[0] !== 0 || t0[1] !== 0) && (t1[0] !== 0 || t1[1] !== 0)) {
    // 2. one arc, when the end tangents are those of the arc (a circle piece, e.g. from arcToCubics)
    const mid = cubicPoint(p0, c, 0.5);
    const b = arcThrough(p0, mid, c.p);
    if (Number.isFinite(b) && b !== 0 && Math.abs(b) < 1e3) {
      const tStart = arcStartTangent(p0, c.p, b);
      const tEnd = arcEndTangent(p0, c.p, b);
      if (Math.abs(angleTo(tStart, t0)) < 1e-6 && Math.abs(angleTo(tEnd, t1)) < 1e-6) {
        const one = [{ k: 'A', p: [c.p[0], c.p[1]], b }];
        if (approxError(p0, c, one) <= lim) return void out.push(one[0]);
      }
    }
    // 3. a biarc: equal tangent lengths first, then lengths in the ratio of the cubic's own handles
    const h0 = len(sub(c.c1, p0));
    const h1 = len(sub(c.p, c.c2));
    const ratios = [1];
    if (h0 > 0 && h1 > 0 && Math.abs(Math.log(h1 / h0)) > 0.05) ratios.push(Math.min(4, Math.max(0.25, h1 / h0)));
    for (const rho of ratios) {
      const two = biarc(p0, c.p, t0, t1, rho);
      if (two && approxError(p0, c, two) <= lim) {
        for (const s of two) out.push(s);
        return;
      }
    }
  }
  if (depth >= MAX_DEPTH) {
    out.push({ k: 'L', p: [c.p[0], c.p[1]] });
    return;
  }
  const [a, b2] = splitAt(p0, c, 0.5);
  fitPiece(p0, a, tol, depth + 1, out);
  fitPiece(a.p, b2, tol, depth + 1, out);
}

function distLine(a, b, q) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  return l > 0 ? Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / l : Math.hypot(q[0] - a[0], q[1] - a[1]);
}

function arcStartTangent(p0, p1, b) {
  const chord = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  const ang = chord - 2 * Math.atan(b);
  return [Math.cos(ang), Math.sin(ang)];
}
function arcEndTangent(p0, p1, b) {
  const chord = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  const ang = chord + 2 * Math.atan(b);
  return [Math.cos(ang), Math.sin(ang)];
}

/**
 * Replaces one cubic (c = { k: 'C', c1, c2, p }, starting at p0) by line and arc segments { k: 'L', p } /
 * { k: 'A', p, b } that end exactly at c.p and never stray more than `tol` from the cubic (measured both ways by
 * sampling). A straight cubic becomes one L; a cubic that is a circle piece becomes one A; folds (cusps) and
 * inflections are split first; neighbouring pieces share the cubic's tangent at their join. Always returns at least
 * one segment.
 */
export function cubicToArcs(p0, c, tol) {
  tol = Math.max(Number(tol) || 0, 1e-9);
  const same = (q) => Math.abs(q[0] - p0[0]) <= 1e-12 && Math.abs(q[1] - p0[1]) <= 1e-12;
  if (same(c.c1) && same(c.c2) && same(c.p)) return [{ k: 'L', p: [c.p[0], c.p[1]] }];
  const cuts = [...new Set([...cuspParams(p0, c), ...inflectionParams(p0, c)])].sort((a, b) => a - b);
  const out = [];
  let rest = { k: 'C', c1: c.c1, c2: c.c2, p: c.p };
  let start = p0;
  let consumed = 0;
  for (const t of cuts) {
    const local = (t - consumed) / (1 - consumed);
    if (!(local > 1e-9 && local < 1 - 1e-9)) continue;
    const [a, b] = splitAt(start, rest, local);
    fitPiece(start, a, tol, 0, out);
    start = a.p;
    rest = b;
    consumed = t;
  }
  fitPiece(start, rest, tol, 0, out);
  out[out.length - 1].p = [c.p[0], c.p[1]];
  return out;
}

/**
 * The subpath with every cubic replaced by lines and arcs within `tol` (inches); lines and arcs are copied. Closed
 * subpaths stay exactly closed; dangling handles (head / tail) are dropped; zero-length pieces are removed.
 */
export function subpathToLinesArcs(sp, tol) {
  const out = { closed: !!sp.closed, start: [sp.start[0], sp.start[1]], segs: [] };
  let p0 = sp.start;
  let last = sp.start;
  for (const s of sp.segs) {
    const pieces = s.k === 'C' ? cubicToArcs(p0, s, tol) : [s.k === 'L' ? { k: 'L', p: [s.p[0], s.p[1]] } : { k: 'A', p: [s.p[0], s.p[1]], b: s.b }];
    for (const q of pieces) {
      if (q.p[0] === last[0] && q.p[1] === last[1]) continue; // zero length
      out.segs.push(q);
      last = q.p;
    }
    p0 = s.p;
  }
  return out;
}
