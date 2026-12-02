// L1 · Live shapes. A PathItem can carry `shape` (rect, ellipse, polygon, star, line): its geometry is generated from the
// parameters here, so editing a number rebuilds the path and rounded corners / circles stay true arcs.
//
//   rect    { kind, cx, cy, w, h, r, rot }   corners are true quarter arcs of radius r (stored no larger than min(w, h) / 2)
//   ellipse { kind, cx, cy, rx, ry, rot }    rx == ry: a circle as two true half arcs; else four cubics
//   polygon { kind, cx, cy, r, n, rot }      n sides, r = center to corner, first corner straight up at rot 0
//   star    { kind, cx, cy, r1, r2, n, rot } n points, outer radius r1, inner radius r2, first point straight up at rot 0
//   line    { kind, x1, y1, x2, y2 }
//
// Inches, Y up, rot in radians counter-clockwise about (cx, cy). Closed shapes run clockwise as seen on screen (the way the
// usual programs draw them) except the ellipse, which runs counter-clockwise from its right-most point.

import * as M from '../geom/mat.js';
import { wrapAngle } from '../geom/arc.js';

export const SHAPE_KINDS = Object.freeze(['rect', 'ellipse', 'polygon', 'star', 'line']);

/** The parameter names of each kind (kind itself excluded). */
export const SHAPE_FIELDS = Object.freeze({
  rect: Object.freeze(['cx', 'cy', 'w', 'h', 'r', 'rot']),
  ellipse: Object.freeze(['cx', 'cy', 'rx', 'ry', 'rot']),
  polygon: Object.freeze(['cx', 'cy', 'r', 'n', 'rot']),
  star: Object.freeze(['cx', 'cy', 'r1', 'r2', 'n', 'rot']),
  line: Object.freeze(['x1', 'y1', 'x2', 'y2']),
});

/** Bezier handle length factor for a quarter ellipse: 4/3 * (sqrt(2) - 1). */
export const KAPPA = 0.5522847498307936;

const TAN_EIGHTH = Math.tan(Math.PI / 8); // bulge of a quarter arc
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * What is wrong with a shape, in plain words, or null when it is fine: unknown kind, a number missing or not finite,
 * a size that is zero or negative, fewer than 3 sides. (rect r and every rot may be anything finite; a too large r is cut down to fit.)
 */
export function shapeProblem(shape) {
  if (!shape || typeof shape !== 'object') return 'The shape is missing';
  const fields = SHAPE_FIELDS[shape.kind];
  if (!fields) return `"${String(shape.kind)}" is not a shape kind (use ${SHAPE_KINDS.join(', ')})`;
  for (const f of fields) {
    if (f === 'r' && shape.kind === 'rect' && shape.r === undefined) continue;
    if (f === 'rot' && shape.rot === undefined) continue;
    if (!isNum(shape[f])) return `Shape ${shape.kind}: ${f} must be a number`;
  }
  switch (shape.kind) {
    case 'rect':
      if (!(shape.w > 0 && shape.h > 0)) return 'A rectangle needs a width and a height above zero';
      if (shape.r !== undefined && shape.r < 0) return 'Corner radius cannot be negative';
      break;
    case 'ellipse':
      if (!(shape.rx > 0 && shape.ry > 0)) return 'An ellipse needs both radii above zero';
      break;
    case 'polygon':
      if (!(shape.r > 0)) return 'A polygon needs a radius above zero';
      if (!Number.isInteger(shape.n) || shape.n < 3) return 'A polygon needs at least 3 sides';
      break;
    case 'star':
      if (!(shape.r1 > 0 && shape.r2 > 0)) return 'A star needs both radii above zero';
      if (!Number.isInteger(shape.n) || shape.n < 3) return 'A star needs at least 3 points';
      break;
    default:
      break;
  }
  return null;
}

/**
 * A clean copy of a valid shape: only its own fields, `r` and `rot` defaulting to 0. A rectangle's corner radius is stored as it
 * is drawn, no larger than half the shorter side (a 2 x 1 rectangle asked for r 5 keeps r 1/2), so the number a field shows is the
 * radius on the screen. null when the shape is invalid.
 */
export function normalizeShape(shape) {
  if (shapeProblem(shape)) return null;
  const out = { kind: shape.kind };
  for (const f of SHAPE_FIELDS[shape.kind]) out[f] = f === 'r' && shape.kind === 'rect' ? (shape.r ?? 0) : f === 'rot' ? (shape.rot ?? 0) : shape[f];
  if (shape.kind === 'rect') out.r = Math.min(out.r, shape.w / 2, shape.h / 2);
  return out;
}

/** Local-to-document point mapper for a shape centered at (cx, cy) and turned by rot. */
function placer(cx, cy, rot) {
  const c = Math.cos(rot || 0);
  const s = Math.sin(rot || 0);
  return (x, y) => [cx + c * x - s * y, cy + s * x + c * y];
}

function rectSubpath(shape) {
  const { cx, cy, w, h } = shape;
  const at = placer(cx, cy, shape.rot);
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.min(Math.max(shape.r || 0, 0), hw, hh);
  if (!(r > 1e-12 * Math.max(w, h))) {
    const tl = at(-hw, hh);
    return { closed: true, start: tl, segs: [{ k: 'L', p: at(hw, hh) }, { k: 'L', p: at(hw, -hh) }, { k: 'L', p: at(-hw, -hh) }, { k: 'L', p: at(-hw, hh) }] };
  }
  const segs = [];
  const eps = 1e-12 * Math.max(w, h);
  const line = (x, y, fromX, fromY) => {
    if (Math.abs(x - fromX) > eps || Math.abs(y - fromY) > eps) segs.push({ k: 'L', p: at(x, y) });
  };
  const arc = (x, y) => segs.push({ k: 'A', p: at(x, y), b: -TAN_EIGHTH });
  const start = at(-hw + r, hh);
  line(hw - r, hh, -hw + r, hh);
  arc(hw, hh - r);
  line(hw, -hh + r, hw, hh - r);
  arc(hw - r, -hh);
  line(-hw + r, -hh, hw - r, -hh);
  arc(-hw, -hh + r);
  line(-hw, hh - r, -hw, -hh + r);
  segs.push({ k: 'A', p: at(-hw + r, hh), b: -TAN_EIGHTH });
  return { closed: true, start, segs };
}

function ellipseSubpath(shape) {
  const { cx, cy, rx, ry } = shape;
  const at = placer(cx, cy, shape.rot);
  const start = at(rx, 0);
  if (Math.abs(rx - ry) <= 1e-12 * Math.max(rx, ry)) {
    return { closed: true, start, segs: [{ k: 'A', p: at(-rx, 0), b: 1 }, { k: 'A', p: at(rx, 0), b: 1 }] };
  }
  const kx = KAPPA * rx;
  const ky = KAPPA * ry;
  return {
    closed: true,
    start,
    segs: [
      { k: 'C', c1: at(rx, ky), c2: at(kx, ry), p: at(0, ry) },
      { k: 'C', c1: at(-kx, ry), c2: at(-rx, ky), p: at(-rx, 0) },
      { k: 'C', c1: at(-rx, -ky), c2: at(-kx, -ry), p: at(0, -ry) },
      { k: 'C', c1: at(kx, -ry), c2: at(rx, -ky), p: at(rx, 0) },
    ],
  };
}

function ringSubpath(shape, radii) {
  // vertices alternate through `radii` (one entry for a polygon, outer + inner for a star), first one straight up, clockwise
  const { cx, cy } = shape;
  const count = shape.n * radii.length;
  const step = (2 * Math.PI) / count;
  const pts = [];
  for (let k = 0; k < count; k++) {
    const ang = (shape.rot || 0) + Math.PI / 2 - k * step;
    const r = radii[k % radii.length];
    pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
  }
  const segs = [];
  for (let k = 1; k < count; k++) segs.push({ k: 'L', p: pts[k] });
  segs.push({ k: 'L', p: [pts[0][0], pts[0][1]] });
  return { closed: true, start: pts[0], segs };
}

/**
 * The subpaths a shape generates (fresh objects): rect and polygon / star give one closed subpath of lines and (rect) true
 * quarter arcs; an ellipse gives two true half arcs when rx == ry, else four cubics; a line gives one open subpath.
 * An invalid shape gives [].
 */
export function shapeSubpaths(shape) {
  if (shapeProblem(shape)) return [];
  switch (shape.kind) {
    case 'rect':
      return [rectSubpath(shape)];
    case 'ellipse':
      return [ellipseSubpath(shape)];
    case 'polygon':
      return [ringSubpath(shape, [shape.r])];
    case 'star':
      return [ringSubpath(shape, [shape.r1, shape.r2])];
    case 'line':
      return [{ closed: false, start: [shape.x1, shape.y1], segs: [{ k: 'L', p: [shape.x2, shape.y2] }] }];
    default:
      return [];
  }
}

const dotv = (a, b) => a[0] * b[0] + a[1] * b[1];
const lenv = (a) => Math.hypot(a[0], a[1]);

/**
 * The shape after the affine transform m, or null when the shape cannot follow it (the caller then turns the item into a
 * plain path). Pure moves keep every other number exactly.
 *  - line: always follows;
 *  - ellipse: always follows (an affine image of an ellipse is an ellipse; a circle scaled unevenly becomes an ellipse);
 *  - rect: follows when the transform keeps its sides at right angles (a move, rotation, reflection, scale along its own
 *    sides). The corner radius STAYS what it was in every case (held to half the new shorter side), so the corners stay true quarter
 *    arcs and are never stretched into ellipses: a 10 x 6 plate with 1/2 corners made 20 x 6, or 200% of it, still has 1/2 corners.
 *    With `scaleCorners` (the "Scale corners" preference, default off) the radius scales with the shape instead: by the factor along
 *    the sides when they agree, by the one that changes the size more when they do not (an east-handle drag that doubles the width doubles
 *    the radius, spec AT-58), then held to half the new shorter side as normalizeShape does;
 *  - polygon, star: follow similarities only.
 */
export function transformShape(shape, m, { scaleCorners = false } = {}) {
  const s = normalizeShape(shape);
  if (!s || !Array.isArray(m) || m.length !== 6 || !m.every(isNum)) return null;
  const c = M.apply(m, s.kind === 'line' ? [0, 0] : [s.cx, s.cy]);
  const moveOnly = m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1;
  if (s.kind === 'line') {
    const p = M.apply(m, [s.x1, s.y1]);
    const q = M.apply(m, [s.x2, s.y2]);
    return { kind: 'line', x1: p[0], y1: p[1], x2: q[0], y2: q[1] };
  }
  if (moveOnly) return { ...s, cx: c[0], cy: c[1] };
  const u = M.applyVec(m, [Math.cos(s.rot), Math.sin(s.rot)]);
  const v = M.applyVec(m, [-Math.sin(s.rot), Math.cos(s.rot)]);
  const lu = lenv(u);
  const lv = lenv(v);
  if (!(lu > 1e-12) || !(lv > 1e-12)) return null; // flattened
  const square = Math.abs(dotv(u, v)) <= 1e-9 * lu * lv; // sides stay at right angles
  const rot = wrapAngle(Math.atan2(u[1], u[0]));
  switch (s.kind) {
    case 'rect': {
      if (!square) return null;
      return normalizeShape({ kind: 'rect', cx: c[0], cy: c[1], w: s.w * lu, h: s.h * lv, r: scaleCorners ? s.r * (Math.abs(Math.log(lu)) >= Math.abs(Math.log(lv)) ? lu : lv) : s.r, rot });
    }
    case 'ellipse': {
      const p = [u[0] * s.rx, u[1] * s.rx];
      const q = [v[0] * s.ry, v[1] * s.ry];
      if (square) return { kind: 'ellipse', cx: c[0], cy: c[1], rx: lu * s.rx, ry: lv * s.ry, rot };
      // principal axes of the image ellipse c + p cos t + q sin t
      const t0 = 0.5 * Math.atan2(2 * dotv(p, q), dotv(p, p) - dotv(q, q));
      const a1 = [p[0] * Math.cos(t0) + q[0] * Math.sin(t0), p[1] * Math.cos(t0) + q[1] * Math.sin(t0)];
      const a2 = [-p[0] * Math.sin(t0) + q[0] * Math.cos(t0), -p[1] * Math.sin(t0) + q[1] * Math.cos(t0)];
      if (!(lenv(a1) > 1e-12) || !(lenv(a2) > 1e-12)) return null;
      return { kind: 'ellipse', cx: c[0], cy: c[1], rx: lenv(a1), ry: lenv(a2), rot: wrapAngle(Math.atan2(a1[1], a1[0])) };
    }
    case 'polygon':
    case 'star': {
      const sim = M.isSimilarity(m, 1e-9);
      if (!sim) return null;
      // the first corner points along rot + 90 degrees; its image gives the new rotation
      const w = M.applyVec(m, [Math.cos(s.rot + Math.PI / 2), Math.sin(s.rot + Math.PI / 2)]);
      const out = { ...s, cx: c[0], cy: c[1], rot: wrapAngle(Math.atan2(w[1], w[0]) - Math.PI / 2) };
      if (s.kind === 'polygon') out.r = s.r * sim.scale;
      else {
        out.r1 = s.r1 * sim.scale;
        out.r2 = s.r2 * sim.scale;
      }
      return out;
    }
    default:
      return null;
  }
}
