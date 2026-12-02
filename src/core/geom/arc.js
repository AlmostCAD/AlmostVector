// L0 · Bulge arc maths. An arc segment is stored as (start point p0, end point p1, bulge b) with b = tan(sweep / 4),
// sweep signed (counter-clockwise positive, the DXF convention), |sweep| < 2*pi. A full circle is two arcs.
//
// The point / tangent formulas here are "chord based" (they never go through the circle centre), so they stay accurate
// for nearly straight arcs whose centre is millions of inches away.

import { add, sub, len, norm, perp, dot, cross } from './vec.js';

export const TWO_PI = Math.PI * 2;

/** Below this |bulge| an arc is treated as a straight line by the segment functions (sagitta < 5e-13 * chord). */
export const LINE_BULGE = 1e-12;

/** Wraps an angle into (-pi, pi]. */
export function wrapAngle(a) {
  let r = a % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  else if (r <= -Math.PI) r += TWO_PI;
  return r;
}

/** Counter-clockwise angle from a0 to a1 in [0, 2*pi). */
export function ccwDelta(a0, a1) {
  let r = (a1 - a0) % TWO_PI;
  if (r < 0) r += TWO_PI;
  return r;
}

/** Signed sweep (radians) of a bulge: 4 * atan(b). */
export const sweepOf = (b) => 4 * Math.atan(b);

/** Bulge of a signed sweep (radians, |sweep| < 2*pi): tan(sweep / 4). */
export const bulgeFromSweep = (sweep) => Math.tan(sweep / 4);

/**
 * Centre, radius and angles of the arc from p0 to p1 with bulge b.
 * Returns { c, r, a0, a1, sweep } with a0 = angle of p0 about c, a1 = a0 + sweep (not wrapped), sweep signed.
 * Returns null when there is no arc: b = 0 (a line), non-finite b, or p0 = p1.
 * For |b| below about 1e-7 the centre is very far away and loses precision; use arcPoint for such arcs.
 */
export function arcInfo(p0, p1, b) {
  if (!(b !== 0) || !Number.isFinite(b)) return null;
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const d = Math.hypot(dx, dy);
  if (!(d > 0)) return null;
  const sweep = 4 * Math.atan(b);
  const r = (d * (1 + b * b)) / (4 * Math.abs(b));
  const h = ((d / 2) * (1 - b * b)) / (2 * b); // signed distance from the chord midpoint to the centre, along the left normal
  const c = [(p0[0] + p1[0]) / 2 - (dy / d) * h, (p0[1] + p1[1]) / 2 + (dx / d) * h];
  const psi = Math.atan2(dy, dx);
  const a0 = wrapAngle(psi - sweep / 2 - Math.sign(b) * (Math.PI / 2));
  return { c, r, a0, a1: a0 + sweep, sweep };
}

/**
 * Point on the arc at parameter t (0 at p0, 1 at p1, proportional to angle). Accurate for any bulge, including 0 (a
 * straight line).
 */
export function arcPoint(p0, p1, b, t) {
  if (t === 0) return [p0[0], p0[1]];
  if (t === 1) return [p1[0], p1[1]];
  const th = 4 * Math.atan(b);
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  if (Math.abs(b) < LINE_BULGE) return [p0[0] + dx * t, p0[1] + dy * t];
  const k = Math.sin((t * th) / 2) / Math.sin(th / 2);
  const ang = ((t - 1) * th) / 2;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return [p0[0] + k * (c * dx - s * dy), p0[1] + k * (s * dx + c * dy)];
}

/** (th/2) / sin(th/2), stable near 0: arc length = chord * sincInv(sweep). */
export function sincInv(th) {
  const x = th / 2;
  if (Math.abs(x) < 1e-4) {
    const x2 = x * x;
    return 1 + x2 / 6 + (7 * x2 * x2) / 360;
  }
  return x / Math.sin(x);
}

/**
 * Derivative of arcPoint with respect to t (a vector whose length is the arc length). Direction of travel at t.
 */
export function arcDerivative(p0, p1, b, t) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const th = 4 * Math.atan(b);
  const d = Math.hypot(dx, dy);
  if (Math.abs(b) < LINE_BULGE || !(d > 0)) return [dx, dy];
  const l = d * sincInv(th);
  const ang = Math.atan2(dy, dx) + (t - 0.5) * th;
  return [l * Math.cos(ang), l * Math.sin(ang)];
}

/** Arc length of the arc from p0 to p1 with bulge b (exact). */
export function arcLength(p0, p1, b) {
  const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  if (Math.abs(b) < LINE_BULGE) return d;
  return d * sincInv(4 * Math.atan(b));
}

/**
 * Bulge of the arc that starts at p0, passes through pm and ends at p1. NaN when no such arc exists (coincident points,
 * or the three points are collinear with pm outside the segment p0-p1). pm exactly between p0 and p1 on the line gives 0.
 */
export function arcThrough(p0, pm, p1) {
  const u = sub(p0, pm);
  const v = sub(p1, pm);
  const lu = len(u);
  const lv = len(v);
  const cr = cross(u, v);
  const dt = dot(u, v);
  const cd = len(sub(p1, p0));
  if (!(lu > 0) || !(lv > 0) || !(cd > 0)) return NaN;
  if (Math.abs(cr) <= 1e-14 * lu * lv) {
    // collinear: only a straight line when pm lies between p0 and p1
    return dt < 0 ? 0 : NaN;
  }
  // pm to the right of the directed chord p0 -> p1 means counter-clockwise (positive bulge)
  const sign = cross(sub(p1, p0), sub(pm, p0)) < 0 ? 1 : -1;
  return (sign * (lu * lv + dt)) / Math.abs(cr);
}

/**
 * Bulge of the arc from p0 to p1 around the centre c, running counter-clockwise when `ccw` is true, else clockwise.
 * Only the directions of p0 and p1 as seen from c matter (radii that differ a little are tolerated). NaN when p0 and p1
 * are the same direction from c (a full circle cannot be one segment) or one of them is c.
 */
export function bulgeFromCenter(p0, p1, c, ccw) {
  const u = sub(p0, c);
  const v = sub(p1, c);
  if (!(len(u) > 0) || !(len(v) > 0)) return NaN;
  const a0 = Math.atan2(u[1], u[0]);
  const a1 = Math.atan2(v[1], v[0]);
  let sweep = ccw ? ccwDelta(a0, a1) : -ccwDelta(a1, a0);
  if (Math.abs(sweep) < 1e-15) return NaN;
  if (Math.abs(sweep) > TWO_PI - 1e-12) return NaN;
  return Math.tan(sweep / 4);
}

/**
 * The fraction t in [0, 1] at which an arc that starts at angle a0 and sweeps `sweep` (signed) passes the angle a, or
 * NaN when a is outside the sweep (eps radians of slack at both ends are snapped to 0 / 1).
 */
export function arcParamAt(a0, sweep, a, eps = 1e-12) {
  const s = Math.abs(sweep);
  const delta = sweep >= 0 ? ccwDelta(a0, a) : ccwDelta(a, a0);
  if (delta <= s + eps) return Math.min(1, delta / s);
  if (TWO_PI - delta <= eps) return 0;
  return NaN;
}

/**
 * Converts an arc into cubic Bezier segments (an array of { k: 'C', c1, c2, p }). Each piece sweeps at most `maxSweep`
 * radians (default 30 degrees, which keeps the radial error under 4e-7 * r; the classic 90 degree pieces with the
 * 4/3 * tan(phi/4) handle are off by 2.7e-4 * r). Handles use the standard 4/3 * tan(phi/4) * r length, so the
 * piece's mid point lies exactly on the circle. The pieces end exactly at p1.
 */
export function arcToCubics(p0, p1, b, maxSweep = Math.PI / 6) {
  const th = 4 * Math.atan(b);
  const D = sub(p1, p0);
  if (Math.abs(b) < LINE_BULGE || !(len(D) > 0)) {
    return [{ k: 'C', c1: add(p0, [D[0] / 3, D[1] / 3]), c2: sub(p1, [D[0] / 3, D[1] / 3]), p: [p1[0], p1[1]] }];
  }
  const n = Math.max(1, Math.ceil(Math.abs(th) / maxSweep - 1e-9));
  const phi = th / n;
  const psi = Math.atan2(D[1], D[0]);
  const out = [];
  let a = [p0[0], p0[1]];
  for (let i = 0; i < n; i++) {
    const b1 = i === n - 1 ? [p1[0], p1[1]] : arcPoint(p0, p1, b, (i + 1) / n);
    const ch = Math.hypot(b1[0] - a[0], b1[1] - a[1]);
    const k = ch / (3 * Math.cos(phi / 4) ** 2);
    const t0 = psi + ((i / n) - 0.5) * th;
    const t1 = psi + (((i + 1) / n) - 0.5) * th;
    out.push({
      k: 'C',
      c1: [a[0] + k * Math.cos(t0), a[1] + k * Math.sin(t0)],
      c2: [b1[0] - k * Math.cos(t1), b1[1] - k * Math.sin(t1)],
      p: b1,
    });
    a = b1;
  }
  return out;
}

/** Unit tangent direction of the arc at t (direction of travel). */
export function arcTangent(p0, p1, b, t) {
  return norm(arcDerivative(p0, p1, b, t));
}

/** Unit left normal of the arc's chord, handy for sagitta direction. */
export const chordNormal = (p0, p1) => norm(perp(sub(p1, p0)));
