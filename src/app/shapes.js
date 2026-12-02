/**
 * The shapes the drawing tools make from a drag, as pure functions (document inches, Y up), so Node tests can run them. A drag has a
 * start `a` (a corner, or the centre with Alt), the pointer `b`, and the modifier keys:
 *
 *   Rectangle  corner to corner; Alt = from the centre; Shift = a square
 *   Ellipse    the box it fills, the same way; Shift = a circle
 *   Polygon    from the centre out; the first corner follows the pointer; Shift = upright
 *   Star       the same, with the inner radius a fraction of the outer one (Ctrl keeps it, Alt makes the sides straight)
 *   Line       from the start to the pointer; Alt = through the start (it is the middle); Shift = steps of 45 degrees
 *
 * Each function answers a shape record (core/doc/shapes.js) or null when the drag has no size yet. `constrainFor` answers the straight
 * line Shift holds the pointer to, so the snapper can slide along it (src/app/snap.js `along`).
 */

import { compose, translate, rotate, scale } from '../core/geom/mat.js';

const sign = (v) => (v < 0 ? -1 : 1);

/** The pointer's move from the start, as the box of a rectangle or an ellipse wants it: { cx, cy, w, h } (w and h can be 0). */
export function boxFromDrag(a, b, { alt = false, shift = false } = {}) {
  let dx = b[0] - a[0];
  let dy = b[1] - a[1];
  if (shift) {
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    dx = sign(dx) * s;
    dy = sign(dy) * s;
  }
  if (alt) return { cx: a[0], cy: a[1], w: 2 * Math.abs(dx), h: 2 * Math.abs(dy) };
  return { cx: a[0] + dx / 2, cy: a[1] + dy / 2, w: Math.abs(dx), h: Math.abs(dy) };
}

export function rectFromDrag(a, b, mods, { r = 0 } = {}) {
  const { cx, cy, w, h } = boxFromDrag(a, b, mods);
  if (!(w > 0 && h > 0)) return null;
  return { kind: 'rect', cx, cy, w, h, r, rot: 0 };
}

export function ellipseFromDrag(a, b, mods) {
  const { cx, cy, w, h } = boxFromDrag(a, b, mods);
  if (!(w > 0 && h > 0)) return null;
  return { kind: 'ellipse', cx, cy, rx: w / 2, ry: h / 2, rot: 0 };
}

/** The turn that puts the first corner of a polygon or star on the pointer (its corner 0 points straight up at rot 0). */
const turnTo = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;

export function polygonFromDrag(a, b, { shift = false } = {}, { n = 6 } = {}) {
  const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(r > 0)) return null;
  return { kind: 'polygon', cx: a[0], cy: a[1], r, n, rot: shift ? 0 : turnTo(a, b) };
}

/** The inner / outer ratio of a star whose sides run straight from tip to tip through the inner corners (the sides of neighbouring tips lie on one line); null for fewer than 5 points, where there is none. */
export function straightRatio(n) {
  const q = Math.cos((2 * Math.PI) / n) / Math.cos(Math.PI / n);
  return q > 0.01 && q < 1 ? q : null;
}

/**
 * The star for a drag from the centre. Ctrl (`fixedR2` given) keeps the inner radius at that length while the outer one follows the
 * pointer; Alt makes the sides of neighbouring tips straight (straightRatio); otherwise the inner radius is `ratio` of the outer one.
 */
export function starFromDrag(a, b, { shift = false, alt = false, fixedR2 = null } = {}, { n = 5, ratio = 0.382 } = {}) {
  const r1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(r1 > 0)) return null;
  let r2 = r1 * ratio;
  if (fixedR2 !== null && fixedR2 > 0) r2 = fixedR2;
  else if (alt && straightRatio(n)) r2 = r1 * straightRatio(n);
  return { kind: 'star', cx: a[0], cy: a[1], r1, r2, n, rot: shift ? 0 : turnTo(a, b) };
}

/** The pointer held to the nearest of the eight 45 degree directions from `a`: [x, y]. */
export function snap45(a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (!dx && !dy) return [a[0], a[1]];
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = dx * Math.cos(ang) + dy * Math.sin(ang);
  return [a[0] + len * Math.cos(ang), a[1] + len * Math.sin(ang)];
}

export function lineFromDrag(a, b, { alt = false, shift = false } = {}) {
  const e = shift ? snap45(a, b) : b;
  if (!(Math.hypot(e[0] - a[0], e[1] - a[1]) > 0)) return null;
  if (alt) return { kind: 'line', x1: 2 * a[0] - e[0], y1: 2 * a[1] - e[1], x2: e[0], y2: e[1] };
  return { kind: 'line', x1: a[0], y1: a[1], x2: e[0], y2: e[1] };
}

/**
 * With Shift held, the straight line the pointer is held to, as { point, u }: the pointer pulled onto it and its direction (a unit
 * vector from `a`); null when Shift does not hold it to a line for this kind of shape (polygon and star: the radius is free).
 */
export function constrainFor(kind, a, b, { shift = false } = {}) {
  if (!shift) return null;
  if (kind === 'rect' || kind === 'ellipse') {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    if (!(s > 0)) return null;
    const ux = sign(dx) * Math.SQRT1_2;
    const uy = sign(dy) * Math.SQRT1_2;
    return { point: [a[0] + sign(dx) * s, a[1] + sign(dy) * s], u: [ux, uy] };
  }
  if (kind === 'line') {
    const point = snap45(a, b);
    const l = Math.hypot(point[0] - a[0], point[1] - a[1]);
    return l > 0 ? { point, u: [(point[0] - a[0]) / l, (point[1] - a[1]) / l] } : null;
  }
  return null;
}

/** The shape a size dialog asks for, placed by `at`: the click is the top left of a rectangle or an ellipse, the centre of a polygon or star, the start of a line (with `centered`, Alt held: the middle of a rectangle, an ellipse or a line). */
export function shapeFromSizes(kind, at, v, { centered = false } = {}) {
  switch (kind) {
    case 'rect': {
      const cx = centered ? at[0] : at[0] + v.w / 2;
      const cy = centered ? at[1] : at[1] - v.h / 2;
      return { kind: 'rect', cx, cy, w: v.w, h: v.h, r: v.r || 0, rot: 0 };
    }
    case 'ellipse': {
      const cx = centered ? at[0] : at[0] + v.w / 2;
      const cy = centered ? at[1] : at[1] - v.h / 2;
      return { kind: 'ellipse', cx, cy, rx: v.w / 2, ry: v.h / 2, rot: 0 };
    }
    case 'polygon':
      return { kind: 'polygon', cx: at[0], cy: at[1], r: v.r, n: v.n, rot: 0 };
    case 'star':
      return { kind: 'star', cx: at[0], cy: at[1], r1: v.r1, r2: v.r2, n: v.n, rot: 0 };
    case 'line': {
      // the length typed is the length of the line, whichever end the click is (centred: the click is the middle, half the line each side)
      const dx = v.length * Math.cos(v.angle);
      const dy = v.length * Math.sin(v.angle);
      return centered
        ? { kind: 'line', x1: at[0] - dx / 2, y1: at[1] - dy / 2, x2: at[0] + dx / 2, y2: at[1] + dy / 2 }
        : { kind: 'line', x1: at[0], y1: at[1], x2: at[0] + dx, y2: at[1] + dy };
    }
    default:
      return null;
  }
}

/**
 * The own sides of a live rectangle or ellipse that is turned by something other than a quarter turn: { w, h, rot } (an ellipse's
 * width and height are twice its radii), else null. The Properties panel shows these as W and H for such a shape: the box of a turned
 * rectangle is not its width and height, and stretching that box would skew the rectangle into a plain path.
 */
export function ownFrame(shape) {
  if (!shape || (shape.kind !== 'rect' && shape.kind !== 'ellipse')) return null;
  const rot = shape.rot || 0;
  const q = Math.abs(rot / (Math.PI / 2) - Math.round(rot / (Math.PI / 2)));
  if (q < 1e-9) return null;
  return shape.kind === 'rect' ? { w: shape.w, h: shape.h, rot } : { w: shape.rx * 2, h: shape.ry * 2, rot };
}

/**
 * The matrix that makes the own width (`which` 'w') or height ('h') of a turned rectangle / ellipse `value`, along its own sides,
 * keeping the document point `ref` where it is. The shape stays live (its sides stay at right angles); null when ownFrame says no.
 */
export function ownResizeMatrix(shape, which, value, ref) {
  const f = ownFrame(shape);
  if (!f || !(value > 0)) return null;
  const k = value / (which === 'w' ? f.w : f.h);
  return compose(translate(ref[0], ref[1]), rotate(f.rot), which === 'w' ? scale(k, 1) : scale(1, k), rotate(-f.rot), translate(-ref[0], -ref[1]));
}
