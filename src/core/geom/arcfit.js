// L0 · Recognise circles in imported geometry. Other programs (and the SVG / DXF readers) describe a circle or a rounded
// corner as cubic Beziers; the plasma table wants a true arc. recognizeArcs() finds runs of cubic (and arc) segments that
// follow one circle within a tolerance and replaces each run by ONE arc segment with the same end points, merges
// neighbouring arcs of the same circle, and merges collinear consecutive lines. Everything else is returned unchanged.
//
// Import-time cleanup, not something to run on a path the user is editing: it deliberately throws away the handles of
// a cubic that is "close enough" to a circle.

import { segPoint, segNearest } from './seg.js';
import { arcThrough, arcLength, wrapAngle, TWO_PI } from './arc.js';

const SAFETY = 0.97; // sampling can miss the exact peak, so accept at this fraction of the tolerance
const MAX_SWEEP = TWO_PI - 0.01; // a single arc segment never closes the circle (that stays two halves)
const B_LIMIT = Math.tan(MAX_SWEEP / 4);
const SAMPLES_PER_CUBIC = 16;
const MISSES = 3; // how many leading pieces may fail on their own (nearly straight pieces) before a run is given up

const hyp = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cp = (p) => [p[0], p[1]];

function cloneSeg(s) {
  if (s.k === 'L') return { k: 'L', p: cp(s.p) };
  if (s.k === 'A') return { k: 'A', p: cp(s.p), b: s.b };
  return { k: 'C', c1: cp(s.c1), c2: cp(s.c2), p: cp(s.p) };
}

/**
 * Least-squares circle through points (algebraic fit, then Gauss-Newton on the true distances).
 * Returns { c, r, max } (centre, radius, largest |distance - r|) or null for fewer than 3 points / collinear points.
 */
export function fitCircle(points) {
  const n = points.length;
  if (n < 3) return null;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p[0];
    my += p[1];
  }
  mx /= n;
  my /= n;
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;
  for (const p of points) {
    const u = p[0] - mx;
    const v = p[1] - my;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (!(Math.abs(det) > 1e-14 * (suu + svv) * (suu + svv))) return null;
  const rhs1 = (suuu + suvv) / 2;
  const rhs2 = (svvv + svuu) / 2;
  let cx = (rhs1 * svv - rhs2 * suv) / det;
  let cy = (suu * rhs2 - suv * rhs1) / det;
  let r = Math.sqrt(cx * cx + cy * cy + (suu + svv) / n);
  cx += mx;
  cy += my;
  // Gauss-Newton on the geometric residual |p - c| - r
  for (let it = 0; it < 6; it++) {
    let a11 = 0;
    let a12 = 0;
    let a13 = 0;
    let a22 = 0;
    let a23 = 0;
    let a33 = 0;
    let g1 = 0;
    let g2 = 0;
    let g3 = 0;
    for (const p of points) {
      const dx = p[0] - cx;
      const dy = p[1] - cy;
      const d = Math.hypot(dx, dy);
      if (!(d > 0)) continue;
      const jx = -dx / d;
      const jy = -dy / d;
      const res = d - r;
      a11 += jx * jx;
      a12 += jx * jy;
      a13 += -jx;
      a22 += jy * jy;
      a23 += -jy;
      a33 += 1;
      g1 += jx * res;
      g2 += jy * res;
      g3 += -res;
    }
    // solve [a11 a12 a13; a12 a22 a23; a13 a23 a33] x = -g
    const m = [
      [a11, a12, a13, -g1],
      [a12, a22, a23, -g2],
      [a13, a23, a33, -g3],
    ];
    const x = solve3(m);
    if (!x) break;
    cx += x[0];
    cy += x[1];
    r += x[2];
    if (Math.abs(x[0]) + Math.abs(x[1]) + Math.abs(x[2]) < 1e-14 * Math.max(1, r)) break;
  }
  if (!(r > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  let max = 0;
  for (const p of points) max = Math.max(max, Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r));
  return { c: [cx, cy], r, max };
}

function solve3(m) {
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(m[row][col]) > Math.abs(m[piv][col])) piv = row;
    if (!(Math.abs(m[piv][col]) > 1e-18)) return null;
    [m[col], m[piv]] = [m[piv], m[col]];
    for (let row = col + 1; row < 3; row++) {
      const f = m[row][col] / m[col][col];
      for (let k = col; k < 4; k++) m[row][k] -= f * m[col][k];
    }
  }
  const x = [0, 0, 0];
  for (let row = 2; row >= 0; row--) {
    let v = m[row][3];
    for (let k = row + 1; k < 3; k++) v -= m[row][k] * x[k];
    x[row] = v / m[row][row];
  }
  return x;
}

/** Sample points of one segment (excluding its start, including its end). */
function segSamples(p0, s) {
  let n = 1;
  if (s.k === 'C') n = SAMPLES_PER_CUBIC;
  else if (s.k === 'A') n = Math.max(2, Math.ceil(Math.abs(4 * Math.atan(s.b)) / (Math.PI / 24)));
  const out = [];
  for (let m = 1; m <= n; m++) out.push(m === n ? s.p : segPoint(p0, s, m / n));
  return out;
}

/**
 * Deviation of the sample points from the arc p0 -> p1 (bulge b), and whether the samples travel along it in one
 * direction (a run that doubles back on itself is not a single arc). Infinity when they do not.
 */
function arcDeviation(p0, p1, b, pts, tol) {
  const seg = { k: 'A', p: p1, b };
  const len = arcLength(p0, p1, b);
  let dev = 0;
  let prevT = 0;
  for (let m = 0; m < pts.length; m++) {
    const q = pts[m];
    const r = segNearest(p0, seg, q);
    if (r.d > dev) dev = r.d;
    if (m > 0) {
      const step = hyp(q, pts[m - 1]);
      if (r.t < prevT - (step + 2 * tol) / len) return Infinity;
    }
    prevT = r.t;
  }
  return dev;
}

/**
 * Bulge of the single arc from the first to the last sample that follows all the samples within tol, or null (the run is
 * not a circle piece, is straight within tol, or would need an arc of almost a full turn).
 */
function fitRun(pts, tol) {
  const p0 = pts[0];
  const p1 = pts[pts.length - 1];
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const chord = Math.hypot(dx, dy);
  if (!(chord > 1e-9)) return null;
  let bd = 0;
  let apex = null;
  for (const q of pts) {
    const d = Math.abs((dx * (q[1] - p0[1]) - dy * (q[0] - p0[0])) / chord);
    if (d > bd) {
      bd = d;
      apex = q;
    }
  }
  if (!(bd > tol)) return null; // within tol of the straight chord: not an arc
  const b0 = arcThrough(p0, apex, p1);
  if (!Number.isFinite(b0) || b0 === 0 || Math.abs(b0) > B_LIMIT) return null;
  const lim = tol * SAFETY;
  const dev0 = arcDeviation(p0, p1, b0, pts, tol);
  if (dev0 <= lim) return b0;
  if (!(dev0 <= 6 * tol)) return null;
  // The arc through the apex is slightly off for noisy data: search the one bulge that minimises the worst deviation.
  const gr = 0.6180339887498949;
  let lo = Math.min(b0 * 0.6, b0 * 1.5);
  let hi = Math.max(b0 * 0.6, b0 * 1.5);
  const f = (b) => (Math.abs(b) > B_LIMIT ? Infinity : arcDeviation(p0, p1, b, pts, tol));
  let x1 = hi - gr * (hi - lo);
  let x2 = lo + gr * (hi - lo);
  let f1 = f(x1);
  let f2 = f(x2);
  for (let it = 0; it < 40; it++) {
    if (f1 < f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - gr * (hi - lo);
      f1 = f(x1);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + gr * (hi - lo);
      f2 = f(x2);
    }
  }
  const bb = f1 < f2 ? x1 : x2;
  return Math.min(f1, f2) <= lim ? bb : null;
}

/**
 * Longest run starting at i (up to index maxJ) for which test(j) is truthy. The first few pieces may fail on their own;
 * after the first success the run is grown by doubling steps and then bisected, so a circle of n pieces costs O(n log n).
 * Returns { j, value } or null.
 */
function longestRun(i, maxJ, test, misses) {
  let s = -1;
  let val = null;
  for (let off = 0; off <= misses && i + off <= maxJ; off++) {
    const v = test(i + off);
    if (v) {
      s = off;
      val = v;
      break;
    }
  }
  if (s < 0) return null;
  let step = 1;
  let fail = -1;
  while (i + s < maxJ) {
    const o = Math.min(maxJ - i, s + step);
    const v = test(i + o);
    if (v) {
      s = o;
      val = v;
      step *= 2;
    } else {
      fail = o;
      break;
    }
  }
  if (fail > 0) {
    let lo = s;
    let hi = fail;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const v = test(i + mid);
      if (v) {
        lo = mid;
        val = v;
      } else hi = mid;
    }
    s = lo;
  }
  return { j: i + s, value: val };
}

/**
 * Whole closed subpath of cubics / arcs that is one circle turned once: returns the two half arcs (b = +-1) starting at
 * the subpath's start, or null.
 */
function fullCircle(sp, tol, samp) {
  const segs = sp.segs;
  if (segs.length < 2 || segs.some((s) => s.k === 'L')) return null;
  const pts = [sp.start];
  for (const arr of samp) for (const q of arr) pts.push(q);
  const fit = fitCircle(pts.slice(0, -1));
  if (!fit) return null;
  const c = fit.c;
  const p0 = sp.start;
  const r0 = hyp(p0, c);
  if (!(r0 > 1e-9)) return null;
  let dev = 0;
  for (const q of pts) dev = Math.max(dev, Math.abs(hyp(q, c) - r0));
  if (dev > tol * SAFETY) return null;
  let total = 0;
  let prev = Math.atan2(pts[0][1] - c[1], pts[0][0] - c[0]);
  const deltas = [];
  for (let m = 1; m < pts.length; m++) {
    const a = Math.atan2(pts[m][1] - c[1], pts[m][0] - c[0]);
    const d = wrapAngle(a - prev);
    deltas.push([d, hyp(pts[m], pts[m - 1])]);
    total += d;
    prev = a;
  }
  if (Math.abs(Math.abs(total) - TWO_PI) > 0.05) return null;
  const dir = total > 0 ? 1 : -1;
  for (const [d, step] of deltas) if (d * dir < -(step + 2 * tol) / r0) return null; // doubles back
  const pm = [2 * c[0] - p0[0], 2 * c[1] - p0[1]];
  return [
    { k: 'A', p: pm, b: dir },
    { k: 'A', p: cp(p0), b: dir },
  ];
}

/** True when the vertices between the start of segs[i] and the end of segs[j] (all lines) lie on that chord within tol, in order. */
function collinearRun(starts, segs, i, j, tol) {
  const p0 = starts[i];
  const p1 = segs[j].p;
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const L = Math.hypot(dx, dy);
  if (!(L > 1e-12)) return false;
  const ux = dx / L;
  const uy = dy / L;
  let prev = 0;
  for (let k = i; k < j; k++) {
    const v = segs[k].p;
    const along = (v[0] - p0[0]) * ux + (v[1] - p0[1]) * uy;
    const across = Math.abs((v[1] - p0[1]) * ux - (v[0] - p0[0]) * uy);
    if (across > tol * SAFETY || !(along > prev) || !(along < L)) return false;
    prev = along;
  }
  return true;
}

/**
 * Recognises true arcs (and straight lines) in a subpath, returning a NEW subpath (the input is not touched):
 * - a run of consecutive C (and A) segments that follows one circle within tol becomes one A segment with the same end
 *   points (arcToCubics output comes back as the arc it came from); a single cubic that is a circle piece too;
 * - a closed subpath that is one full circle becomes exactly two half arcs (b = +-1) starting at its start point;
 * - consecutive A segments on the same circle merge into one (up to just under a full turn);
 * - consecutive L segments that lie on one straight line (within tol, same direction) merge into one L;
 * - everything else, and the start point, closing segment, head and tail, is copied unchanged.
 * Cubic pieces that are straight within tol are left alone (they are not circles). Classic 4-cubic circles deviate by
 * 2.7e-4 * r from the true circle, so tol 0.001 recognises them up to a radius of about 3.7 in; pass a larger tol for
 * bigger ones. tol defaults to 0.001 (inches).
 */
export function recognizeArcs(sp, tol = 0.001) {
  const t = Number.isFinite(tol) && tol > 1e-9 ? tol : 1e-9;
  const segs = sp.segs;
  const n = segs.length;
  const out = { closed: !!sp.closed, start: cp(sp.start), segs: [] };
  if (!sp.closed) {
    if (sp.head) out.head = cp(sp.head);
    if (sp.tail) out.tail = cp(sp.tail);
  }
  if (n === 0) return out;
  const starts = new Array(n);
  const samp = new Array(n);
  for (let k = 0; k < n; k++) {
    starts[k] = k === 0 ? sp.start : segs[k - 1].p;
    samp[k] = segSamples(starts[k], segs[k]);
  }
  if (sp.closed) {
    const circle = fullCircle(sp, t, samp);
    if (circle) {
      out.segs = circle;
      return out;
    }
  }
  // last index of the stretch of C / A segments (or L segments) that begins at k
  const stretchEnd = new Array(n);
  for (let k = n - 1; k >= 0; k--) {
    const curved = segs[k].k !== 'L';
    const same = k + 1 < n && (segs[k + 1].k !== 'L') === curved;
    stretchEnd[k] = same ? stretchEnd[k + 1] : k;
  }
  let i = 0;
  while (i < n) {
    const s = segs[i];
    if (s.k === 'L') {
      const run = longestRun(i, stretchEnd[i], (j) => (j === i ? true : collinearRun(starts, segs, i, j, t)), 0);
      const j = run ? run.j : i;
      out.segs.push({ k: 'L', p: cp(segs[j].p) });
      i = j + 1;
      continue;
    }
    const run = longestRun(
      i,
      stretchEnd[i],
      (j) => {
        const pts = [starts[i]];
        for (let k = i; k <= j; k++) for (const q of samp[k]) pts.push(q);
        const b = fitRun(pts, t);
        return b === null ? false : { b };
      },
      MISSES,
    );
    if (run && !(run.j === i && s.k === 'A')) {
      out.segs.push({ k: 'A', p: cp(segs[run.j].p), b: run.value.b });
      i = run.j + 1;
    } else {
      out.segs.push(cloneSeg(s));
      i++;
    }
  }
  return out;
}
