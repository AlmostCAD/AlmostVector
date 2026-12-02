// L0 · 2-D point / vector helpers on plain [x, y] arrays. Pure functions, nothing is mutated, every call returns a
// fresh array. Units are whatever the caller uses (document space = inches, Y up).

/** @typedef {[number, number]} Pt */

/** a + b */
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
/** a - b */
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
/** a * k (scalar) */
export const mul = (a, k) => [a[0] * k, a[1] * k];
/** -a */
export const neg = (a) => [-a[0], -a[1]];
/** dot product a . b */
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
/** z component of the 3-D cross product, a x b = ax*by - ay*bx (positive when b is counter-clockwise of a) */
export const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
/** Euclidean length of a vector. */
export const len = (a) => Math.hypot(a[0], a[1]);
/** Squared length. */
export const len2 = (a) => a[0] * a[0] + a[1] * a[1];
/** Distance between two points. */
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Squared distance between two points. */
export const dist2 = (a, b) => (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]);
/** Unit vector in the direction of a; [0, 0] when a has no length. */
export const norm = (a) => {
  const l = Math.hypot(a[0], a[1]);
  return l > 0 ? [a[0] / l, a[1] / l] : [0, 0];
};
/** a rotated +90 degrees (counter-clockwise, Y up): [-y, x]. */
export const perp = (a) => [-a[1], a[0]];
/** a rotated by theta radians counter-clockwise about `origin` (default [0, 0]). */
export const rot = (a, theta, origin = [0, 0]) => {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const x = a[0] - origin[0];
  const y = a[1] - origin[1];
  return [origin[0] + c * x - s * y, origin[1] + s * x + c * y];
};
/** a + (b - a) * t (t = 0 gives a, t = 1 gives b; not clamped). */
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
/** Midpoint of a and b. */
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
/** True when both coordinates differ by at most eps (default 1e-9). */
export const eq = (a, b, eps = 1e-9) => Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
/**
 * Direction angle in radians, counter-clockwise from +X, in (-pi, pi].
 * `angle(v)` = angle of the vector v; `angle(a, b)` = angle of the vector from point a to point b.
 */
export const angle = (a, b) => (b === undefined ? Math.atan2(a[1], a[0]) : Math.atan2(b[1] - a[1], b[0] - a[0]));
/** Unit vector at `theta` radians. */
export const fromAngle = (theta, r = 1) => [r * Math.cos(theta), r * Math.sin(theta)];
/** Copy of the point. */
export const copy = (a) => [a[0], a[1]];
/** Signed angle (radians, in (-pi, pi]) that turns vector a onto vector b, counter-clockwise positive. */
export const angleBetween = (a, b) => Math.atan2(cross(a, b), dot(a, b));
/** Projection of the point p onto the infinite line through a and b: { t, p } with p = a + (b - a) * t. */
export function project(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  return { t, p: [a[0] + dx * t, a[1] + dy * t] };
}
