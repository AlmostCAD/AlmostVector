// L0 · 2-D affine matrices m = [a, b, c, d, e, f]:   x' = a*x + c*y + e,   y' = b*x + d*y + f   (Y up, radians, CCW+).
//
// Composition order: mul(m, n) = m after n. Apply n FIRST, then m, exactly like the matrix product M * N applied to
// a column vector:  apply(mul(m, n), p) === apply(m, apply(n, p)).  So to "scale, then rotate, then move" write
// compose(translate(..), rotate(..), scale(..)) (rightmost acts first).

/** @typedef {[number, number, number, number, number, number]} Mat */

/** The identity matrix. */
export const identity = () => [1, 0, 0, 1, 0, 0];

/** m after n (n is applied first). */
export function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** compose(a, b, c) = a after b after c (the rightmost matrix is applied first). compose() = identity. */
export function compose(...ms) {
  let r = identity();
  for (const m of ms) r = mul(r, m);
  return r;
}

/** Determinant of the linear part (a*d - b*c). Negative = the matrix reflects. */
export const det = (m) => m[0] * m[3] - m[1] * m[2];

/** sqrt(|det m|): the factor by which lengths scale on average (used for stroke widths). */
export const meanScale = (m) => Math.sqrt(Math.abs(det(m)));

/** Inverse matrix, or null when m is singular (a flat or non-finite matrix). */
export function inv(m) {
  const dt = det(m);
  const scale = Math.max(Math.abs(m[0] * m[3]), Math.abs(m[1] * m[2]));
  if (!Number.isFinite(dt) || Math.abs(dt) <= 1e-14 * scale || dt === 0) return null;
  return [m[3] / dt, -m[1] / dt, -m[2] / dt, m[0] / dt, (m[2] * m[5] - m[3] * m[4]) / dt, (m[1] * m[4] - m[0] * m[5]) / dt];
}

/** Maps the point p through m. */
export const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

/** Maps the vector v through the linear part of m (no translation). */
export const applyVec = (m, v) => [m[0] * v[0] + m[2] * v[1], m[1] * v[0] + m[3] * v[1]];

/** Move by (dx, dy). */
export const translate = (dx, dy) => [1, 0, 0, 1, dx, dy];

/** About-a-point helper: the matrix with linear part [a b c d] that leaves `origin` fixed. */
function about(a, b, c, d, origin) {
  const ox = origin ? origin[0] : 0;
  const oy = origin ? origin[1] : 0;
  return [a, b, c, d, ox - a * ox - c * oy, oy - b * ox - d * oy];
}

/** Scale by (sx, sy) (sy defaults to sx) about `origin` (default [0, 0]). */
export const scale = (sx, sy = sx, origin) => about(sx, 0, 0, sy, origin);

/** Rotate by theta radians counter-clockwise about `origin` (default [0, 0]). */
export function rotate(theta, origin) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return about(c, s, -s, c, origin);
}

/** Reflect across the line through `origin` (default [0, 0]) whose direction is `axisAngle` radians from +X. */
export function reflect(axisAngle, origin) {
  const c = Math.cos(2 * axisAngle);
  const s = Math.sin(2 * axisAngle);
  return about(c, s, s, -c, origin);
}

/** Shear: x' = x + tan(ax) * y, y' = y + tan(ay) * x (angles in radians) about `origin` (default [0, 0]). */
export const skew = (ax, ay = 0, origin) => about(1, Math.tan(ay), Math.tan(ax), 1, origin);

/** True when every entry differs by at most eps. */
export const eq = (m, n, eps = 1e-9) => {
  for (let i = 0; i < 6; i++) if (!(Math.abs(m[i] - n[i]) <= eps)) return false;
  return true;
};

/** True when m is the identity within eps. */
export const isIdentity = (m, eps = 1e-12) => eq(m, [1, 0, 0, 1, 0, 0], eps);

/**
 * Is m a similarity (uniform scale + rotation + optional reflection + translation)? Those are the transforms under
 * which a circular arc stays a circular arc. Returns { scale, rotation, reflect } or null.
 *   scale    > 0, the uniform scale factor
 *   rotation radians, atan2(b, a): m's linear part = Rot(rotation) * diag(scale, reflect ? -scale : scale)
 *   reflect  true when det < 0 (an arc's bulge changes sign)
 * `eps` is relative to the scale (default 1e-9).
 */
export function isSimilarity(m, eps = 1e-9) {
  const [a, b, c, d] = m;
  const dt = a * d - b * c;
  const s = Math.hypot(a, b);
  if (!Number.isFinite(dt) || !(s > 1e-300)) return null;
  const tol = eps * s;
  if (dt > 0) {
    if (Math.abs(a - d) <= tol && Math.abs(b + c) <= tol) return { scale: s, rotation: Math.atan2(b, a), reflect: false };
    return null;
  }
  if (dt < 0) {
    if (Math.abs(a + d) <= tol && Math.abs(b - c) <= tol) return { scale: s, rotation: Math.atan2(b, a), reflect: true };
  }
  return null;
}

/**
 * Splits m into translation, rotation, shear and scale:
 *   linear part = Rot(rotation) * [[1, skew], [0, 1]] * diag(sx, sy)      translation = (tx, ty)
 * sx is negative when m reflects. sx, sy are 0 for a flat matrix (skew is then 0).
 */
export function decompose(m) {
  let [a, b, c, d] = m;
  let sx = Math.hypot(a, b);
  let sk = 0;
  let sy = 0;
  if (sx > 0) {
    a /= sx;
    b /= sx;
    sk = a * c + b * d;
    c -= a * sk;
    d -= b * sk;
    sy = Math.hypot(c, d);
    if (sy > 0) sk /= sy;
    else sk = 0;
    if (a * d - b * c < 0 && sy > 0) {
      a = -a;
      b = -b;
      sk = -sk;
      sx = -sx;
    }
  } else {
    // first column is zero: the picture is a squashed line; report the second column's length as sy
    sy = Math.hypot(c, d);
  }
  return { tx: m[4], ty: m[5], rotation: Math.atan2(b, a), sx, sy, skew: sk };
}
