// L0 · Per-segment geometry. A segment s is { k: 'L', p } | { k: 'A', p, b } | { k: 'C', c1, c2, p } and always
// needs the point p0 where it STARTS, so every function takes (p0, s, ...). Parameter t runs 0..1 along the segment
// (proportional to angle on arcs, Bezier parameter on cubics). Results are fresh arrays/objects; inputs are never
// modified or aliased.

import { arcPoint, arcDerivative, arcLength, arcInfo, arcToCubics, arcParamAt, LINE_BULGE } from './arc.js';
import { apply, isSimilarity } from './mat.js';

const sq = (x) => x * x;
const cp = (p) => [p[0], p[1]];

/** A segment whose bulge is so small that it is treated as a straight line. */
const isFlatArc = (s) => s.k === 'A' && !(Math.abs(s.b) >= LINE_BULGE);

// ---------------------------------------------------------------------------------------------------------------
// cubic helpers (power basis: P(t) = k0 + k1 t + k2 t^2 + k3 t^3, componentwise)

function cubicCoeffs(p0, s) {
  const c = [[], [], [], []];
  for (let i = 0; i < 2; i++) {
    const a = p0[i];
    const b = s.c1[i];
    const cc = s.c2[i];
    const d = s.p[i];
    c[0][i] = a;
    c[1][i] = 3 * (b - a);
    c[2][i] = 3 * (cc - 2 * b + a);
    c[3][i] = d - 3 * cc + 3 * b - a;
  }
  return c;
}

const evalCubic = (c, t) => [
  ((c[3][0] * t + c[2][0]) * t + c[1][0]) * t + c[0][0],
  ((c[3][1] * t + c[2][1]) * t + c[1][1]) * t + c[0][1],
];
const evalCubicD = (c, t) => [(3 * c[3][0] * t + 2 * c[2][0]) * t + c[1][0], (3 * c[3][1] * t + 2 * c[2][1]) * t + c[1][1]];
const evalCubicDD = (c, t) => [6 * c[3][0] * t + 2 * c[2][0], 6 * c[3][1] * t + 2 * c[2][1]];

/** Real roots of a t^2 + b t + c = 0 strictly inside (lo, hi). */
function quadRootsIn(a, b, c, lo = 0, hi = 1) {
  const out = [];
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  if (scale === 0) return out;
  if (Math.abs(a) <= 1e-14 * scale) {
    if (b !== 0) out.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sd = Math.sqrt(disc);
      const q = -0.5 * (b + (b >= 0 ? sd : -sd));
      out.push(q / a);
      if (q !== 0) out.push(c / q);
    }
  }
  return out.filter((t) => t > lo && t < hi);
}

// ---------------------------------------------------------------------------------------------------------------

/** Point of the segment at t (t = 0 gives p0 exactly, t = 1 gives s.p exactly). */
export function segPoint(p0, s, t) {
  if (s.k === 'L') {
    const u = 1 - t;
    return [u * p0[0] + t * s.p[0], u * p0[1] + t * s.p[1]];
  }
  if (s.k === 'A') return arcPoint(p0, s.p, s.b, t);
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * p0[0] + w1 * s.c1[0] + w2 * s.c2[0] + w3 * s.p[0],
    w0 * p0[1] + w1 * s.c1[1] + w2 * s.c2[1] + w3 * s.p[1],
  ];
}

/** Derivative dP/dt at t (a vector in the direction of travel; its length is speed per unit t, NOT normalised). */
export function segTangent(p0, s, t) {
  if (s.k === 'L') return [s.p[0] - p0[0], s.p[1] - p0[1]];
  if (s.k === 'A') return arcDerivative(p0, s.p, s.b, t);
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return [
    a * (s.c1[0] - p0[0]) + b * (s.c2[0] - s.c1[0]) + c * (s.p[0] - s.c2[0]),
    a * (s.c1[1] - p0[1]) + b * (s.c2[1] - s.c1[1]) + c * (s.p[1] - s.c2[1]),
  ];
}

/**
 * Unit direction of travel at t. Where the derivative vanishes (a retracted handle at an end of a cubic, or an interior
 * cusp) it falls back to the next control point / the second derivative, so a retracted handle still gives the true
 * tangent. Returns [0, 0] for a segment with no length at all.
 */
export function segTangentDir(p0, s, t) {
  const tiny = 1e-12;
  let v = segTangent(p0, s, t);
  let l = Math.hypot(v[0], v[1]);
  if (l > tiny) return [v[0] / l, v[1] / l];
  if (s.k !== 'C') return [0, 0];
  if (t <= 0 || t >= 1) {
    const cands =
      t <= 0
        ? [[s.c1[0] - p0[0], s.c1[1] - p0[1]], [s.c2[0] - p0[0], s.c2[1] - p0[1]], [s.p[0] - p0[0], s.p[1] - p0[1]]]
        : [[s.p[0] - s.c2[0], s.p[1] - s.c2[1]], [s.p[0] - s.c1[0], s.p[1] - s.c1[1]], [s.p[0] - p0[0], s.p[1] - p0[1]]];
    for (const w of cands) {
      const lw = Math.hypot(w[0], w[1]);
      if (lw > tiny) return [w[0] / lw, w[1] / lw];
    }
    return [0, 0];
  }
  v = evalCubicDD(cubicCoeffs(p0, s), t);
  l = Math.hypot(v[0], v[1]);
  return l > 0 ? [v[0] / l, v[1] / l] : [0, 0];
}

/** Splits the segment at t into [first, second]; arcs give two arcs, cubics are split by de Casteljau, lines two lines. */
export function segSplit(p0, s, t) {
  if (s.k === 'L') return [{ k: 'L', p: segPoint(p0, s, t) }, { k: 'L', p: cp(s.p) }];
  if (s.k === 'A') {
    const m = arcPoint(p0, s.p, s.b, t);
    const a = Math.atan(s.b);
    return [
      { k: 'A', p: m, b: Math.tan(t * a) },
      { k: 'A', p: cp(s.p), b: Math.tan((1 - t) * a) },
    ];
  }
  const lerp2 = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const a = lerp2(p0, s.c1);
  const b = lerp2(s.c1, s.c2);
  const c = lerp2(s.c2, s.p);
  const d = lerp2(a, b);
  const e = lerp2(b, c);
  const m = lerp2(d, e);
  return [
    { k: 'C', c1: a, c2: d, p: m },
    { k: 'C', c1: e, c2: c, p: cp(s.p) },
  ];
}

/** Exact bounding box [minx, miny, maxx, maxy] of the segment (arc extremes, cubic derivative roots). */
export function segBounds(p0, s) {
  let minx = Math.min(p0[0], s.p[0]);
  let maxx = Math.max(p0[0], s.p[0]);
  let miny = Math.min(p0[1], s.p[1]);
  let maxy = Math.max(p0[1], s.p[1]);
  const ext = (q) => {
    if (q[0] < minx) minx = q[0];
    if (q[0] > maxx) maxx = q[0];
    if (q[1] < miny) miny = q[1];
    if (q[1] > maxy) maxy = q[1];
  };
  if (s.k === 'A' && !isFlatArc(s)) {
    const th = 4 * Math.atan(s.b);
    const psi = Math.atan2(s.p[1] - p0[1], s.p[0] - p0[0]);
    const f0 = psi - th / 2; // tangent angle at t = 0
    const lo = Math.min(f0, f0 + th);
    const hi = Math.max(f0, f0 + th);
    const k0 = Math.ceil(lo / (Math.PI / 2) + 1e-12);
    const k1 = Math.floor(hi / (Math.PI / 2) - 1e-12);
    for (let k = k0; k <= k1; k++) {
      const t = (k * (Math.PI / 2) - f0) / th;
      if (t > 0 && t < 1) ext(arcPoint(p0, s.p, s.b, t));
    }
  } else if (s.k === 'C') {
    for (let i = 0; i < 2; i++) {
      const a = -p0[i] + 3 * s.c1[i] - 3 * s.c2[i] + s.p[i];
      const b = 2 * (p0[i] - 2 * s.c1[i] + s.c2[i]);
      const c = s.c1[i] - p0[i];
      for (const t of quadRootsIn(a, b, c)) ext(segPoint(p0, s, t));
    }
  }
  return [minx, miny, maxx, maxy];
}

// 8-point Gauss-Legendre on [-1, 1]
const GL_X = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const GL_W = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

function gl8(f, a, b) {
  const h = (b - a) / 2;
  const m = (a + b) / 2;
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += GL_W[i] * (f(m - h * GL_X[i]) + f(m + h * GL_X[i]));
  return sum * h;
}

function adaptiveGL(f, a, b, whole, depth) {
  const m = (a + b) / 2;
  const l = gl8(f, a, m);
  const r = gl8(f, m, b);
  const both = l + r;
  if (depth <= 0 || Math.abs(both - whole) <= 1e-13 * Math.max(1, Math.abs(both))) return both + (both - whole) / 65535;
  return adaptiveGL(f, a, m, l, depth - 1) + adaptiveGL(f, m, b, r, depth - 1);
}

/** Exact length for L and A; adaptive Gauss-Legendre (relative error about 1e-12) for C. */
export function segLength(p0, s) {
  if (s.k === 'L') return Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
  if (s.k === 'A') return arcLength(p0, s.p, s.b);
  const c = cubicCoeffs(p0, s);
  const speed = (t) => {
    const d = evalCubicD(c, t);
    return Math.hypot(d[0], d[1]);
  };
  // start from a few panels so a long wiggly curve is not judged by one coarse panel
  let total = 0;
  const panels = 4;
  for (let i = 0; i < panels; i++) {
    const a = i / panels;
    const b = (i + 1) / panels;
    total += adaptiveGL(speed, a, b, gl8(speed, a, b), 22);
  }
  return total;
}

// ---------------------------------------------------------------------------------------------------------------
// nearest point

function clamp01(t) {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/**
 * Global nearest point of a smooth parametric curve P(t), t in [0, 1], to pt. P, dP evaluate the curve and its
 * derivative. Samples N parameters, then refines every sampled local minimum of the distance (and the end points).
 */
function nearestNumeric(P, dP, pt, N) {
  const ts = new Array(N + 1);
  const d2 = new Array(N + 1);
  for (let i = 0; i <= N; i++) {
    ts[i] = i / N;
    const q = P(ts[i]);
    d2[i] = sq(q[0] - pt[0]) + sq(q[1] - pt[1]);
  }
  const g = (t) => {
    const q = P(t);
    return sq(q[0] - pt[0]) + sq(q[1] - pt[1]);
  };
  const f = (t) => {
    const q = P(t);
    const d = dP(t);
    return (q[0] - pt[0]) * d[0] + (q[1] - pt[1]) * d[1];
  };
  let bestT = 0;
  let bestD = d2[0];
  const consider = (t) => {
    const v = g(t);
    if (v < bestD) {
      bestD = v;
      bestT = t;
    }
  };
  if (d2[N] < bestD) {
    bestD = d2[N];
    bestT = 1;
  }
  for (let i = 0; i <= N; i++) {
    const left = i > 0 ? d2[i - 1] : Infinity;
    const right = i < N ? d2[i + 1] : Infinity;
    if (!(d2[i] <= left && d2[i] <= right)) continue;
    let a = ts[Math.max(0, i - 1)];
    let b = ts[Math.min(N, i + 1)];
    // safeguarded root finding of f on [a, b] when it brackets a minimum, else golden section search
    const fa = f(a);
    const fb = f(b);
    if (fa < 0 && fb > 0) {
      let t = (a + b) / 2;
      for (let it = 0; it < 80; it++) {
        const ft = f(t);
        if (ft === 0) break;
        if (ft < 0) a = t;
        else b = t;
        // Newton step using a numerical derivative of f
        const h = Math.max(1e-7, (b - a) * 0.5) * 1e-3;
        const fd = (f(Math.min(1, t + h)) - f(Math.max(0, t - h))) / (Math.min(1, t + h) - Math.max(0, t - h));
        let tn = fd > 0 ? t - ft / fd : (a + b) / 2;
        if (!(tn > a && tn < b)) tn = (a + b) / 2;
        if (Math.abs(tn - t) < 1e-15) {
          t = tn;
          break;
        }
        t = tn;
        if (b - a < 1e-15) break;
      }
      consider(t);
    } else {
      const gr = 0.6180339887498949;
      let x1 = b - gr * (b - a);
      let x2 = a + gr * (b - a);
      let g1 = g(x1);
      let g2 = g(x2);
      for (let it = 0; it < 100 && b - a > 1e-14; it++) {
        if (g1 < g2) {
          b = x2;
          x2 = x1;
          g2 = g1;
          x1 = b - gr * (b - a);
          g1 = g(x1);
        } else {
          a = x1;
          x1 = x2;
          g1 = g2;
          x2 = a + gr * (b - a);
          g2 = g(x2);
        }
      }
      consider((a + b) / 2);
    }
  }
  consider(0);
  consider(1);
  return { t: bestT, d2: bestD };
}

/**
 * Nearest point of the segment to pt (global over the whole segment): { t, p, d }, d = distance.
 * Lines and arcs are exact; cubics are found by sampling plus root refinement (t good to about 1e-12).
 */
export function segNearest(p0, s, pt) {
  if (s.k === 'L' || isFlatArc(s)) {
    const dx = s.p[0] - p0[0];
    const dy = s.p[1] - p0[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? clamp01(((pt[0] - p0[0]) * dx + (pt[1] - p0[1]) * dy) / l2) : 0;
    const p = segPoint(p0, s, t);
    return { t, p, d: Math.hypot(p[0] - pt[0], p[1] - pt[1]) };
  }
  if (s.k === 'A') {
    if (Math.abs(s.b) >= 1e-6) {
      const info = arcInfo(p0, s.p, s.b);
      if (info) {
        const cand = [0, 1];
        const ang = Math.atan2(pt[1] - info.c[1], pt[0] - info.c[0]);
        const ta = Math.hypot(pt[0] - info.c[0], pt[1] - info.c[1]) > 0 ? arcParamAt(info.a0, info.sweep, ang) : NaN;
        if (Number.isFinite(ta)) cand.push(ta);
        let best = null;
        for (const t of cand) {
          const p = segPoint(p0, s, t);
          const d = Math.hypot(p[0] - pt[0], p[1] - pt[1]);
          if (!best || d < best.d) best = { t, p, d };
        }
        return best;
      }
    }
    const r = nearestNumeric((t) => arcPoint(p0, s.p, s.b, t), (t) => arcDerivative(p0, s.p, s.b, t), pt, 24);
    const p = segPoint(p0, s, r.t);
    return { t: r.t, p, d: Math.sqrt(r.d2) };
  }
  const c = cubicCoeffs(p0, s);
  const P = (t) => evalCubic(c, t);
  const dP = (t) => evalCubicD(c, t);
  let r = nearestNumeric(P, dP, pt, 64);
  r = certifyCubicNearest(p0, s, pt, r);
  const t = polishNearest(P, dP, (t2) => evalCubicDD(c, t2), pt, r.t);
  const p = segPoint(p0, s, t);
  return { t, p, d: Math.hypot(p[0] - pt[0], p[1] - pt[1]) };
}

/**
 * Lower bound for the distance from pt to the cubic piece with control points a, b, c, d: the larger of the distances to
 * the axis-aligned box of the four points and to their box in the frame of the chord a->d (tight for long thin pieces).
 */
function pieceLowerBound(a, b, c, d, pt) {
  const minx = Math.min(a[0], b[0], c[0], d[0]);
  const maxx = Math.max(a[0], b[0], c[0], d[0]);
  const miny = Math.min(a[1], b[1], c[1], d[1]);
  const maxy = Math.max(a[1], b[1], c[1], d[1]);
  const lbAxis = Math.hypot(Math.max(minx - pt[0], 0, pt[0] - maxx), Math.max(miny - pt[1], 0, pt[1] - maxy));
  let ux = d[0] - a[0];
  let uy = d[1] - a[1];
  const l = Math.hypot(ux, uy);
  if (!(l > 1e-12)) return lbAxis;
  ux /= l;
  uy /= l;
  const ub = (b[0] - a[0]) * ux + (b[1] - a[1]) * uy;
  const uc = (c[0] - a[0]) * ux + (c[1] - a[1]) * uy;
  const vb = (b[1] - a[1]) * ux - (b[0] - a[0]) * uy;
  const vc = (c[1] - a[1]) * ux - (c[0] - a[0]) * uy;
  const qu = (pt[0] - a[0]) * ux + (pt[1] - a[1]) * uy;
  const qv = (pt[1] - a[1]) * ux - (pt[0] - a[0]) * uy;
  const du = Math.max(Math.min(0, ub, uc) - qu, 0, qu - Math.max(l, ub, uc));
  const dv = Math.max(Math.min(0, vb, vc) - qv, 0, qv - Math.max(0, vb, vc));
  return Math.max(lbAxis, Math.hypot(du, dv));
}

/**
 * Best-first branch and bound over de Casteljau pieces: starting from the sampled answer, pieces are taken in order of
 * their distance lower bound and halved; the search stops when no remaining piece can beat the best distance found (to
 * 1e-9). This is what makes the answer global (hairpins, cusps and two close local minima cannot fool it). A pop budget
 * stops pathological "every point is equally near" cases.
 */
function certifyCubicNearest(p0, s, pt, start) {
  let bestT = start.t;
  let bestD = Math.sqrt(start.d2);
  const heap = [];
  const push = (node) => {
    let i = heap.length;
    heap.push(node);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].lb <= node.lb) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = node;
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= heap.length) break;
        if (child + 1 < heap.length && heap[child + 1].lb < heap[child].lb) child++;
        if (heap[child].lb >= last.lb) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    return top;
  };
  const consider = (q, t) => {
    const d = Math.hypot(q[0] - pt[0], q[1] - pt[1]);
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  };
  const make = (a, b, c, d, ta, tb) => ({ lb: pieceLowerBound(a, b, c, d, pt), a, b, c, d, ta, tb });
  push(make(p0, s.c1, s.c2, s.p, 0, 1));
  let budget = 800;
  while (heap.length && budget-- > 0) {
    const { lb, a, b, c, d, ta, tb } = pop();
    if (lb >= bestD - 1e-9) break; // every remaining piece is at least as far
    consider(a, ta);
    consider(d, tb);
    if (tb - ta < 1e-15 || Math.hypot(Math.max(a[0], b[0], c[0], d[0]) - Math.min(a[0], b[0], c[0], d[0]), Math.max(a[1], b[1], c[1], d[1]) - Math.min(a[1], b[1], c[1], d[1])) < 1e-9) continue;
    const mid = (x, y) => [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2];
    const ab = mid(a, b);
    const bc = mid(b, c);
    const cd = mid(c, d);
    const abc = mid(ab, bc);
    const bcd = mid(bc, cd);
    const m = mid(abc, bcd);
    const tm = (ta + tb) / 2;
    consider(m, tm);
    push(make(a, ab, abc, m, ta, tm));
    push(make(m, bcd, cd, d, tm, tb));
  }
  return { t: bestT, d2: bestD * bestD };
}

/** A few Newton steps on f(t) = (P(t) - pt) . P'(t) from t, kept only while the distance does not grow. */
function polishNearest(P, dP, ddP, pt, t) {
  const dist2 = (u) => {
    const q = P(u);
    return sq(q[0] - pt[0]) + sq(q[1] - pt[1]);
  };
  let best = dist2(t);
  for (let it = 0; it < 8; it++) {
    const q = P(t);
    const d1 = dP(t);
    const d2 = ddP(t);
    const f = (q[0] - pt[0]) * d1[0] + (q[1] - pt[1]) * d1[1];
    const df = d1[0] * d1[0] + d1[1] * d1[1] + (q[0] - pt[0]) * d2[0] + (q[1] - pt[1]) * d2[1];
    if (!(Math.abs(df) > 1e-30)) break;
    const tn = t - f / df;
    if (!(tn >= 0 && tn <= 1)) break;
    const v = dist2(tn);
    if (v <= best) {
      best = v;
      t = tn;
    } else break;
  }
  return t;
}

// ---------------------------------------------------------------------------------------------------------------

/** The segment that runs back from s.p to p0 (same curve, opposite direction). */
export function segReverse(p0, s) {
  if (s.k === 'L') return { k: 'L', p: cp(p0) };
  if (s.k === 'A') return { k: 'A', p: cp(p0), b: -s.b };
  return { k: 'C', c1: cp(s.c2), c2: cp(s.c1), p: cp(p0) };
}

/** Segment copy with every point copied (no shared arrays). */
export function segClone(s) {
  if (s.k === 'L') return { k: 'L', p: cp(s.p) };
  if (s.k === 'A') return { k: 'A', p: cp(s.p), b: s.b };
  return { k: 'C', c1: cp(s.c1), c2: cp(s.c2), p: cp(s.p) };
}

/**
 * Applies the affine matrix m to the segment (p0 is its UNtransformed start). Returns an array of segments that start
 * at apply(m, p0): one segment for L and C; for A one arc under a similarity (a reflection flips the bulge's sign), but
 * several cubics (arcToCubics, then mapped) under any other transform.
 */
export function segTransform(p0, s, m) {
  if (s.k === 'L') return [{ k: 'L', p: apply(m, s.p) }];
  if (s.k === 'C') return [{ k: 'C', c1: apply(m, s.c1), c2: apply(m, s.c2), p: apply(m, s.p) }];
  const sim = isSimilarity(m);
  if (sim) return [{ k: 'A', p: apply(m, s.p), b: sim.reflect ? -s.b : s.b }];
  if (isFlatArc(s)) return [{ k: 'L', p: apply(m, s.p) }];
  return arcToCubics(p0, s.p, s.b).map((c) => ({ k: 'C', c1: apply(m, c.c1), c2: apply(m, c.c2), p: apply(m, c.p) }));
}

/** The segment as cubic Bezier segments: L gives one cubic with handles at the thirds, A gives arcToCubics, C a copy. */
export function segToCubics(p0, s) {
  if (s.k === 'C') return [segClone(s)];
  if (s.k === 'L') {
    const dx = s.p[0] - p0[0];
    const dy = s.p[1] - p0[1];
    return [{ k: 'C', c1: [p0[0] + dx / 3, p0[1] + dy / 3], c2: [s.p[0] - dx / 3, s.p[1] - dy / 3], p: cp(s.p) }];
  }
  return arcToCubics(p0, s.p, s.b);
}

/**
 * Polyline approximation: the points AFTER p0 (the last one is s.p exactly) such that no point of the segment is farther
 * than `tol` from the polyline (chord error <= tol). Arcs use equal angle steps; cubics use equal t steps sized by the
 * bound error <= max|P''| * dt^2 / 8.
 */
export function segFlatten(p0, s, tol) {
  tol = Math.max(tol, 1e-12);
  if (s.k === 'L') return [cp(s.p)];
  if (s.k === 'A') {
    if (isFlatArc(s)) return [cp(s.p)];
    const th = 4 * Math.atan(s.b);
    const d = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
    const r = d / (2 * Math.sin(Math.abs(th) / 2));
    const x = tol / (2 * r);
    const step = x >= 1 ? Math.PI / 2 : Math.min(Math.PI / 2, 4 * Math.asin(Math.sqrt(x)));
    const n = Math.min(100000, Math.max(1, Math.ceil(Math.abs(th) / step)));
    const out = [];
    for (let i = 1; i < n; i++) out.push(arcPoint(p0, s.p, s.b, i / n));
    out.push(cp(s.p));
    return out;
  }
  const c = cubicCoeffs(p0, s);
  const m0 = Math.hypot(s.c2[0] - 2 * s.c1[0] + p0[0], s.c2[1] - 2 * s.c1[1] + p0[1]);
  const m1 = Math.hypot(s.p[0] - 2 * s.c2[0] + s.c1[0], s.p[1] - 2 * s.c2[1] + s.c1[1]);
  const ddMax = 6 * Math.max(m0, m1);
  const n = Math.min(20000, Math.max(1, Math.ceil(Math.sqrt(ddMax / (8 * tol)))));
  const out = [];
  for (let i = 1; i < n; i++) out.push(evalCubic(c, i / n));
  out.push(cp(s.p));
  return out;
}

/**
 * This segment's contribution to the signed (shoelace) area of a polygon/path: the integral of (x dy - y dx) / 2 along
 * the segment. Exact for L, A (chord triangle + circular segment) and C (polynomial integration). Counter-clockwise
 * loops add up to a positive area.
 */
export function segArea(p0, s) {
  const tri = 0.5 * (p0[0] * s.p[1] - s.p[0] * p0[1]);
  if (s.k === 'L') return tri;
  if (s.k === 'A') {
    if (isFlatArc(s)) return tri;
    const th = 4 * Math.atan(s.b);
    const d = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
    const sh = Math.sin(th / 2);
    // circular segment area = r^2 (th - sin th) / 2 with r = d / (2 sin(th/2))
    const num = Math.abs(th) < 1e-2 ? seriesThMinusSin(th) : th - Math.sin(th);
    return tri + (d * d * num) / (8 * sh * sh);
  }
  const c = cubicCoeffs(p0, s);
  let sum = 0;
  for (let i = 0; i <= 3; i++) {
    for (let j = 1; j <= 3; j++) {
      sum += (j * (c[i][0] * c[j][1] - c[i][1] * c[j][0])) / (i + j);
    }
  }
  return sum / 2;
}

/** th - sin(th) for small th without cancellation. */
function seriesThMinusSin(th) {
  const t2 = th * th;
  return (th * t2) / 6 * (1 - t2 / 20 * (1 - t2 / 42 * (1 - t2 / 72 * (1 - t2 / 110))));
}

/** True when the segment has no length at all (every control point equals p0 within eps). */
export function segIsPoint(p0, s, eps = 1e-12) {
  const same = (q) => Math.abs(q[0] - p0[0]) <= eps && Math.abs(q[1] - p0[1]) <= eps;
  if (s.k === 'C') return same(s.c1) && same(s.c2) && same(s.p);
  return same(s.p);
}
