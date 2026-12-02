/**
 * The numbers behind Object > Transform (Move, Rotate, Reflect, Scale) and Transform Again: pure functions, no DOM, so Node can test
 * them. The dialogs (src/app/dialogs/transform.js) read their fields, ask for a matrix here, and run ONE `object.transform`.
 *
 * Everything is in document inches, Y up, radians; the dialogs show the display unit and degrees. A vertical distance the person types
 * follows the coordinate style of the preferences (in the "Y down" style a positive number is down), the way the Properties panel's
 * Y field does; an angle is always counter-clockwise from the right, as it looks on the screen.
 */
import * as M from '../core/geom/mat.js';
import { toDisplayDelta, fromDisplayDelta } from '../core/units.js';
import { refPointIn } from './refpoint.js';

/** What the dialogs start from the first time (and what a memory that lost a field falls back to). */
export const TRANSFORM_DEFAULTS = Object.freeze({
  moveDx: 0, moveDy: 0, // the last move, in document inches (Y up)
  angle: 90, // Rotate, degrees (counter-clockwise is positive)
  scaleUniform: true, scalePct: 100, scaleH: 100, scaleV: 100, // Scale, percent
  reflectAxis: 'v', reflectAngle: 0, // Reflect: 'h' (a horizontal axis), 'v' (a vertical axis) or 'angle', and that angle in degrees
  shearAngle: 30, shearAxis: 'h', shearAxisAngle: 0, // Shear: the slant in degrees, along 'h' (horizontal), 'v' (vertical) or 'angle' (that many degrees from the right)
  preview: true, // the Preview box of the Move, Rotate, Scale, Reflect, Shear and Transform Each dialogs
  each: { scaleH: 100, scaleV: 100, moveDx: 0, moveDy: 0, angle: 0, reflectX: false, reflectY: false, ref: 'c', random: false }, // Transform Each
});

export const REFLECT_AXES = ['h', 'v', 'angle'];
export const SHEAR_AXES = ['h', 'v', 'angle'];

/** [dx, dy] in document inches for what the person typed: Horizontal and Vertical in the style of `prefs`. */
export const vectorFromFields = (h, v, prefs) => fromDisplayDelta([h, v], prefs);

/** [Horizontal, Vertical] as they are shown for a document vector. */
export const fieldsFromVector = ([dx, dy], prefs) => toDisplayDelta([dx, dy], prefs);

/** [dx, dy] for a distance and an angle (radians, counter-clockwise from the right, as it looks on the screen). */
export const vectorFromPolar = (distance, angle) => [distance * Math.cos(angle), distance * Math.sin(angle)];

/** { distance, angle } of a document vector (the angle of a zero vector is 0). */
export function polarFromVector([dx, dy]) {
  const distance = Math.hypot(dx, dy);
  return { distance, angle: distance < 1e-12 ? 0 : Math.atan2(dy, dx) };
}

export const moveMatrix = (dx, dy) => M.translate(dx, dy);
export const rotateMatrix = (angle, origin) => M.rotate(angle, origin);
export const scaleMatrix = (sx, sy, origin) => M.scale(sx, sy, origin);

/**
 * The matrix of a Reflect: the mirror line goes through `origin` and is horizontal ('h': what is above and below swap places), vertical
 * ('v': left and right swap) or at `angle` radians from the right.
 */
export function reflectMatrix(axis, angle, origin) {
  if (!REFLECT_AXES.includes(axis)) throw new Error(`Reflect: unknown axis ${String(axis)}`);
  const a = axis === 'h' ? 0 : axis === 'v' ? Math.PI / 2 : angle;
  return M.reflect(a, origin);
}

/**
 * The matrix of a Shear about `origin`: every point slides along the axis (the line through `origin` at `axisAngle` radians from the
 * right) by tan(angle) times its distance from the axis, the side counter-clockwise of the axis going the way the axis points. So a
 * horizontal axis (axisAngle 0) with a positive angle leans the top to the right, and a rectangle keeps its height and its area.
 */
export function shearMatrix(axisAngle, angle, origin) {
  const o = origin || [0, 0];
  return M.compose(M.translate(o[0], o[1]), M.rotate(axisAngle), M.skew(angle), M.rotate(-axisAngle), M.translate(-o[0], -o[1]));
}

/** The axis angle (radians) the Shear dialog's choice names: 'h' 0, 'v' 90 degrees, 'angle' the angle given. */
export const shearAxisAngle = (axis, angle = 0) => {
  if (!SHEAR_AXES.includes(axis)) throw new Error(`Shear: unknown axis ${String(axis)}`);
  return axis === 'h' ? 0 : axis === 'v' ? Math.PI / 2 : angle;
};

/** The reference point of the selection (document inches): the point of the box around `ids` that `ref` names, or null with nothing. */
export const referenceOf = (box, ref) => (box ? refPointIn(box, ref) : null);

/** Is the matrix a no-op (nothing would move)? Used to say so instead of closing a dialog that did nothing. */
export const isNothing = (m) => M.isIdentity(m, 1e-9);

// ───────────────────────────── Transform Again ─────────────────────────────

const REPEATABLE = new Set(['object.move', 'object.transform', 'object.transformEach']);

/**
 * What Transform Again keeps of a command that has just run: the move or the matrix (with its Copy, Scale Strokes and Scale corners choices), not the
 * objects. Run again it acts on whatever is selected then. A move, a rotation about a fixed point, a Copy: all repeat exactly, so
 * Copy + Transform Again makes an even row (or a ring) of copies. Returns null for any other command.
 */
export function repeatOf(id, params) {
  if (!REPEATABLE.has(id) || !params) return null;
  const copy = params.copy ? { copy: true } : {};
  if (id === 'object.move') return { id, params: { dx: params.dx, dy: params.dy, ...copy } };
  if (id === 'object.transformEach') { const { ids, ...rest } = params; return { id, params: JSON.parse(JSON.stringify(rest)) }; } // every setting, not the objects
  const label = typeof params.label === 'string' && params.label ? { label: params.label } : {}; // the repeat is named like the first: Rotate, not Transform
  return { id, params: { m: [...params.m], ...label, ...copy, ...(params.scaleStrokes === undefined ? {} : { scaleStrokes: !!params.scaleStrokes }), ...(params.scaleCorners === undefined ? {} : { scaleCorners: !!params.scaleCorners }) } };
}

// ───────────────────────────── the tools' drags (Rotate, Reflect, Scale, Shear) ─────────────────────────────

const STEP_45 = Math.PI / 4;
const snapTo = (v, step) => Math.round(v / step) * step;

/** The angle (radians) of the vector from `a` to `b`. */
export const angleOf = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);

/**
 * Rotate tool: the turn from where the drag began to where the pointer is, about `origin`; Shift in whole 45 degree steps. Returns 0 while
 * the pointer is on the origin (no direction yet).
 */
export function rotateFromDrag(origin, start, p, { shift = false } = {}) {
  if (Math.hypot(p[0] - origin[0], p[1] - origin[1]) < 1e-9 || Math.hypot(start[0] - origin[0], start[1] - origin[1]) < 1e-9) return 0;
  let delta = angleOf(origin, p) - angleOf(origin, start);
  if (shift) delta = snapTo(delta, STEP_45);
  return delta;
}

/**
 * Reflect tool: the angle of the mirror line, which runs from the origin through the pointer; Shift puts it on the nearest 45 degree line
 * (so horizontal, vertical and the two diagonals). Returns null while the pointer is on the origin.
 */
export function reflectFromDrag(origin, p, { shift = false } = {}) {
  if (Math.hypot(p[0] - origin[0], p[1] - origin[1]) < 1e-9) return null;
  const a = angleOf(origin, p);
  return shift ? snapTo(a, STEP_45) : a;
}

/** Scale limits: a drag never makes a scale of exactly 0 (the command refuses it) and never beyond this many times. */
export const MIN_SCALE = 0.001;
const limitScale = (s) => (Math.abs(s) < MIN_SCALE ? MIN_SCALE * (s < 0 ? -1 : 1) : Math.max(-1e4, Math.min(1e4, s)));

/**
 * Scale tool: how far the pointer is from the origin now compared with where the drag began, across and up separately; Shift keeps the
 * proportions (one factor, the pointer's distance along the line from the origin to where it began). An axis where the drag began on the
 * origin's own line (within `minGap` inches) keeps its size. Returns { sx, sy }.
 */
export function scaleFromDrag(origin, start, p, { shift = false, minGap = 1e-9 } = {}) {
  const ax = start[0] - origin[0];
  const ay = start[1] - origin[1];
  if (shift) {
    const len2 = ax * ax + ay * ay;
    if (len2 < minGap * minGap) return { sx: 1, sy: 1 };
    const k = limitScale(((p[0] - origin[0]) * ax + (p[1] - origin[1]) * ay) / len2);
    return { sx: k, sy: k };
  }
  return {
    sx: Math.abs(ax) <= minGap ? 1 : limitScale((p[0] - origin[0]) / ax),
    sy: Math.abs(ay) <= minGap ? 1 : limitScale((p[1] - origin[1]) / ay),
  };
}

const MAX_SHEAR = (85 * Math.PI) / 180;
const SHEAR_MAGNET = (10 * Math.PI) / 180;
/**
 * Shear tool (spec 6.4): the point pressed follows the pointer along the shear axis, and the axis is the line the drag follows: a sideways
 * drag gives a horizontal shear (the height stays), an up-and-down drag a vertical one (the width stays), and a drag within 10 degrees of
 * either counts as exactly that; a clearly slanted drag gives a slanted axis. Shift always puts the axis on the nearest horizontal or
 * vertical line, so the object keeps its height (or its width). The axis runs through `origin`. Returns { axisAngle, angle } (radians) or
 * null while nothing is decided: the pointer has not moved, or the press lies on the axis (a point on the axis does not move).
 */
export function shearFromDrag(origin, start, p, { shift = false } = {}) {
  const mx = p[0] - start[0];
  const my = p[1] - start[1];
  if (Math.hypot(mx, my) < 1e-9) return null;
  let axisAngle = Math.atan2(my, mx);
  const near = snapTo(axisAngle, Math.PI / 2);
  if (shift || Math.abs(axisAngle - near) <= SHEAR_MAGNET) axisAngle = near;
  const u = [Math.cos(axisAngle), Math.sin(axisAngle)];
  const v = [-u[1], u[0]];
  const dist = (start[0] - origin[0]) * v[0] + (start[1] - origin[1]) * v[1]; // how far the press is from the axis, on the v side
  if (Math.abs(dist) < 1e-9) return null;
  const slide = mx * u[0] + my * u[1];
  const angle = Math.max(-MAX_SHEAR, Math.min(MAX_SHEAR, Math.atan(slide / dist)));
  return { axisAngle, angle };
}
