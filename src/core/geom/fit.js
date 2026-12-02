// L0 · Curve fitting for the Pencil: points -> lines and cubic Beziers within a tolerance.
//
// The cubic fit is Philip J. Schneider's "An Algorithm for Automatically Fitting Digitized Curves" (Graphics Gems,
// Academic Press, 1990): chord-length parameterisation, least-squares handle lengths along estimated end tangents,
// Newton-Raphson re-parameterisation, and splitting at the worst point with a shared centre tangent. This file is an
// independent implementation from the published description (no code copied). On top of it: straight runs become
// lines, sharp turns (corner angle) become corners, closed outlines close smoothly.

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function unit(v) {
  const l = Math.hypot(v[0], v[1]);
  return l > 0 ? [v[0] / l, v[1] / l] : [0, 0];
}

// ---- Bezier helpers (control points q[0..3]) ----

function bez(q, t) {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * q[0][0] + b * q[1][0] + c * q[2][0] + d * q[3][0], a * q[0][1] + b * q[1][1] + c * q[2][1] + d * q[3][1]];
}
function bez1(q, t) {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return [
    a * (q[1][0] - q[0][0]) + b * (q[2][0] - q[1][0]) + c * (q[3][0] - q[2][0]),
    a * (q[1][1] - q[0][1]) + b * (q[2][1] - q[1][1]) + c * (q[3][1] - q[2][1]),
  ];
}
function bez2(q, t) {
  const u = 1 - t;
  const a = 6 * u;
  const b = 6 * t;
  return [
    a * (q[2][0] - 2 * q[1][0] + q[0][0]) + b * (q[3][0] - 2 * q[2][0] + q[1][0]),
    a * (q[2][1] - 2 * q[1][1] + q[0][1]) + b * (q[3][1] - 2 * q[2][1] + q[1][1]),
  ];
}

/** Distance from p to the segment a-b. */
function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
}

// ---- Schneider's algorithm on d[first..last] ----

function chordLengthParams(d, first, last) {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[i - first - 1] + dist(d[i], d[i - 1]));
  const total = u[last - first];
  for (let i = 1; i <= last - first; i++) u[i] = total > 0 ? u[i] / total : i / (last - first);
  return u;
}

function generateBezier(d, first, last, u, t1, t2) {
  const n = last - first + 1;
  const q = [d[first], null, null, d[last]];
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  for (let i = 0; i < n; i++) {
    const t = u[i];
    const s = 1 - t;
    const b0 = s * s * s;
    const b1 = 3 * t * s * s;
    const b2 = 3 * t * t * s;
    const b3 = t * t * t;
    const a0 = [t1[0] * b1, t1[1] * b1];
    const a1 = [t2[0] * b2, t2[1] * b2];
    c00 += a0[0] * a0[0] + a0[1] * a0[1];
    c01 += a0[0] * a1[0] + a0[1] * a1[1];
    c11 += a1[0] * a1[0] + a1[1] * a1[1];
    const tmp = [
      d[first + i][0] - (d[first][0] * (b0 + b1) + d[last][0] * (b2 + b3)),
      d[first + i][1] - (d[first][1] * (b0 + b1) + d[last][1] * (b2 + b3)),
    ];
    x0 += a0[0] * tmp[0] + a0[1] * tmp[1];
    x1 += a1[0] * tmp[0] + a1[1] * tmp[1];
  }
  const det = c00 * c11 - c01 * c01;
  const detX = c00 * x1 - c01 * x0;
  const detY = x0 * c11 - x1 * c01;
  const alphaL = det === 0 ? 0 : detY / det;
  const alphaR = det === 0 ? 0 : detX / det;
  const segLen = dist(d[last], d[first]);
  const eps = 1e-6 * segLen;
  if (alphaL < eps || alphaR < eps) {
    const dd = segLen / 3;
    q[1] = [q[0][0] + t1[0] * dd, q[0][1] + t1[1] * dd];
    q[2] = [q[3][0] + t2[0] * dd, q[3][1] + t2[1] * dd];
  } else {
    q[1] = [q[0][0] + t1[0] * alphaL, q[0][1] + t1[1] * alphaL];
    q[2] = [q[3][0] + t2[0] * alphaR, q[3][1] + t2[1] * alphaR];
  }
  return q;
}

function reparameterize(d, first, last, u, q) {
  const out = [];
  for (let i = first; i <= last; i++) {
    const t = u[i - first];
    const p = bez(q, t);
    const d1 = bez1(q, t);
    const d2 = bez2(q, t);
    const dx = p[0] - d[i][0];
    const dy = p[1] - d[i][1];
    const num = dx * d1[0] + dy * d1[1];
    const den = d1[0] * d1[0] + d1[1] * d1[1] + dx * d2[0] + dy * d2[1];
    out.push(den === 0 ? t : Math.max(0, Math.min(1, t - num / den)));
  }
  return out;
}

/** Largest distance of d[first+1..last-1] from the curve at its parameter, and where it happens. */
function maxError(d, first, last, q, u) {
  let split = Math.floor((last - first + 1) / 2) + first;
  let worst = 0;
  for (let i = first + 1; i < last; i++) {
    const p = bez(q, u[i - first]);
    const e = Math.hypot(p[0] - d[i][0], p[1] - d[i][1]);
    if (e >= worst) {
      worst = e;
      split = i;
    }
  }
  return { err: worst, split };
}

/** All of d[first..last] within tol of the straight segment between its ends. */
function isStraight(d, first, last, tol) {
  for (let i = first + 1; i < last; i++) if (distToSegment(d[i], d[first], d[last]) > tol) return false;
  return true;
}

/**
 * Points met walking from index i in direction `step`, nearest first: at least 2 (when they exist), and more until the
 * walk is 4 * w long (dense noisy input is smoothed over about 4 tolerances; well spaced input uses just 2 neighbours).
 * With `ring` the index wraps around that many points; otherwise it stays inside [lo, hi].
 */
function neighbours(d, i, step, lo, hi, ring, w) {
  const out = [];
  let acc = 0;
  let prev = d[i];
  let k = i;
  for (let c = 0; c < 40; c++) {
    k += step;
    if (ring) {
      k = ((k % ring) + ring) % ring;
      if (k === i) break;
    } else if (k < lo || k > hi) break;
    acc += dist(d[k], prev);
    prev = d[k];
    out.push(d[k]);
    if (out.length >= 2 && acc >= 4 * w) break;
  }
  return out;
}

/**
 * Unit direction of FORWARD travel at d[i], from a least-squares quadratic through d[i] and its neighbours on the
 * chosen side (side +1: the points after it, -1: before it, 0: both), parameterised by chord length. Second order
 * accurate on clean data (the 3-point one-sided / central derivative), smoothed on noisy data.
 */
function forwardDir(d, i, side, lo, hi, ring, w) {
  const pts = [[0, d[i]]];
  if (side >= 0) {
    let acc = 0;
    let prev = d[i];
    for (const q of neighbours(d, i, 1, lo, hi, ring, w)) {
      acc += dist(q, prev);
      prev = q;
      pts.push([acc, q]);
    }
  }
  if (side <= 0) {
    let acc = 0;
    let prev = d[i];
    for (const q of neighbours(d, i, -1, lo, hi, ring, w)) {
      acc += dist(q, prev);
      prev = q;
      pts.push([-acc, q]);
    }
  }
  if (pts.length < 2) return [0, 0];
  const quad = pts.length >= 3;
  // normal equations for P(s) = a + b s + c s^2 (c = 0 when only two points)
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  const t0 = [0, 0];
  const t1 = [0, 0];
  const t2 = [0, 0];
  for (const [s, q] of pts) {
    s0 += 1;
    s1 += s;
    s2 += s * s;
    s3 += s * s * s;
    s4 += s * s * s * s;
    for (let a = 0; a < 2; a++) {
      t0[a] += q[a];
      t1[a] += s * q[a];
      t2[a] += s * s * q[a];
    }
  }
  const b = [0, 0];
  if (quad) {
    const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2);
    if (Math.abs(det) > 1e-300) {
      for (let a = 0; a < 2; a++) {
        // Cramer for the b unknown (column 2)
        b[a] = (s0 * (t1[a] * s4 - s3 * t2[a]) - t0[a] * (s1 * s4 - s3 * s2) + s2 * (s1 * t2[a] - t1[a] * s2)) / det;
      }
      const l = Math.hypot(b[0], b[1]);
      if (l > 0) return [b[0] / l, b[1] / l];
    }
  }
  // two points (or a degenerate fit): the chord to the farthest neighbour on the forward side, else the backward one
  const far = pts.reduce((m, e) => (Math.abs(e[0]) > Math.abs(m[0]) ? e : m), pts[0]);
  return unit([(far[1][0] - d[i][0]) * Math.sign(far[0]), (far[1][1] - d[i][1]) * Math.sign(far[0])]);
}

function fitRec(d, first, last, t1, t2, tol, w, out) {
  const n = last - first + 1;
  if (n <= 2 || isStraight(d, first, last, tol)) {
    out.push({ k: 'L', p: [d[last][0], d[last][1]] });
    return;
  }
  let u = chordLengthParams(d, first, last);
  let q = generateBezier(d, first, last, u, t1, t2);
  let { err, split } = maxError(d, first, last, q, u);
  if (err <= tol) return emit(out, q);
  // Newton-Raphson re-parameterisation, as long as it keeps helping
  for (let it = 0; it < 6; it++) {
    const u2 = reparameterize(d, first, last, u, q);
    const q2 = generateBezier(d, first, last, u2, t1, t2);
    const r = maxError(d, first, last, q2, u2);
    if (r.err <= tol) return emit(out, q2);
    const progress = r.err < err * 0.98;
    q = q2;
    u = u2;
    err = r.err;
    split = r.split;
    if (!progress) break;
  }
  // a poor fit says little about WHERE the shape needs splitting (its worst point tends to sit at the far end and
  // peels the stretch off one sliver at a time), so split at the point farthest from the chord instead
  if (err >= tol * 4) split = farthestFromChord(d, first, last);
  // split with a shared tangent there
  let centre = forwardDir(d, split, 0, first, last, 0, w);
  if (centre[0] === 0 && centre[1] === 0) centre = unit([d[last][0] - d[first][0], d[last][1] - d[first][1]]);
  fitRec(d, first, split, t1, [-centre[0], -centre[1]], tol, w, out);
  fitRec(d, split, last, centre, t2, tol, w, out);
}

/** Interior index of d[first..last] farthest from the chord between its ends (the Douglas-Peucker split). */
function farthestFromChord(d, first, last) {
  let best = first + 1;
  let worst = -1;
  for (let i = first + 1; i < last; i++) {
    const e = distToSegment(d[i], d[first], d[last]);
    if (e > worst) {
      worst = e;
      best = i;
    }
  }
  return best;
}

function emit(out, q) {
  out.push({ k: 'C', c1: q[1], c2: q[2], p: [q[3][0], q[3][1]] });
}

// ---- corners ----

/** Turn angle (radians, 0..pi) at index i using neighbours at least w away on both sides (cyclic when closed). */
function turnAt(d, i, w, closed) {
  const n = d.length;
  const pick = (step) => {
    let k = i;
    for (let s = 0; s < n; s++) {
      k += step;
      if (closed) k = (k + n) % n;
      else if (k < 0 || k >= n) return null;
      if (dist(d[k], d[i]) >= w) return k;
      if (!closed && (k === 0 || k === n - 1)) return k;
    }
    return null;
  };
  const a = pick(-1);
  const b = pick(1);
  if (a === null || b === null) return 0;
  const u = unit([d[i][0] - d[a][0], d[i][1] - d[a][1]]);
  const v = unit([d[b][0] - d[i][0], d[b][1] - d[i][1]]);
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
}

function findCorners(d, w, closed, cornerAngle) {
  const n = d.length;
  const turns = new Array(n).fill(0);
  const lo = closed ? 0 : 1;
  const hi = closed ? n - 1 : n - 2;
  for (let i = lo; i <= hi; i++) turns[i] = turnAt(d, i, w, closed);
  const corners = [];
  for (let i = lo; i <= hi; i++) {
    if (!(turns[i] > cornerAngle)) continue;
    // keep only the sharpest of a run of consecutive candidates (a rounded corner has several)
    let best = i;
    let j = i;
    while (j + 1 <= hi && turns[j + 1] > cornerAngle && dist(d[j + 1], d[i]) < 2 * w + 1e-12) {
      j++;
      if (turns[j] > turns[best]) best = j;
    }
    corners.push(best);
    i = j;
  }
  return corners;
}

// ---- public ----

/**
 * Fits lines and cubic Beziers through `points` ([[x, y], ...], document inches) so that every point is within `tol` of
 * the result. Returns the segments that follow points[0]; for `closed` the last segment ends exactly at points[0].
 * Straight runs give L segments, curved runs give C segments. A turn sharper than `cornerAngle` (radians, default 1)
 * makes a corner (no tangent continuity there); everywhere else neighbouring pieces share their tangent. Consecutive
 * duplicate points are ignored. Fewer than 2 distinct points give [].
 */
export function fitPoints(points, tol, { closed = false, cornerAngle = 1 } = {}) {
  tol = Math.max(Number(tol) || 0, 1e-9);
  const d = [];
  for (const p of points || []) {
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (!d.length || dist(d[d.length - 1], p) > 1e-10) d.push([p[0], p[1]]);
  }
  if (closed && d.length > 3 && dist(d[0], d[d.length - 1]) <= Math.max(tol, 1e-9)) d.pop();
  else if (closed && d.length > 1 && dist(d[0], d[d.length - 1]) <= 1e-10) d.pop();
  const n = d.length;
  if (n < 2) return [];
  if (n === 2) return closed ? [{ k: 'L', p: [d[1][0], d[1][1]] }, { k: 'L', p: [d[0][0], d[0][1]] }] : [{ k: 'L', p: [d[1][0], d[1][1]] }];
  const w = tol;
  const corners = findCorners(d, w, closed, cornerAngle);
  const out = [];
  if (!closed) {
    const breaks = [0, ...corners, n - 1];
    for (let b = 0; b + 1 < breaks.length; b++) {
      const lo = breaks[b];
      const hi = breaks[b + 1];
      const t1 = forwardDir(d, lo, 1, lo, hi, 0, w);
      const f2 = forwardDir(d, hi, -1, lo, hi, 0, w);
      fitRec(d, lo, hi, t1, [-f2[0], -f2[1]], tol, w, out);
    }
    return out;
  }
  // closed: index 0 is always a break (the output must start and end at points[0]); it is smooth unless it is a corner
  const cornerSet = new Set(corners);
  const breaks = [0, ...corners.filter((c) => c !== 0)].sort((a, b) => a - b);
  const smoothAt0 = !cornerSet.has(0);
  for (let b = 0; b < breaks.length; b++) {
    const lo = breaks[b];
    const hiIdx = b + 1 < breaks.length ? breaks[b + 1] : n; // n = back to index 0
    const stretch = [];
    for (let i = lo; i <= hiIdx; i++) stretch.push(d[i % n]);
    const m = stretch.length - 1;
    let t1;
    let t2;
    if (lo === 0 && smoothAt0) t1 = forwardDir(d, 0, 0, 0, n - 1, n, w);
    else t1 = forwardDir(stretch, 0, 1, 0, m, 0, w);
    if (hiIdx === n && smoothAt0) {
      const c = forwardDir(d, 0, 0, 0, n - 1, n, w);
      t2 = [-c[0], -c[1]];
    } else {
      const f2 = forwardDir(stretch, m, -1, 0, m, 0, w);
      t2 = [-f2[0], -f2[1]];
    }
    fitRec(stretch, 0, m, t1, t2, tol, w, out);
  }
  out[out.length - 1].p = [d[0][0], d[0][1]];
  return out;
}
