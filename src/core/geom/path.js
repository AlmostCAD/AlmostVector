// L0 · Subpath and path-item helpers. A Subpath is { closed, start: [x, y], segs: [Seg], head?, tail? } (see
// the Seg shapes in src/core/geom/seg.js): anchor 0 = start, anchor i = segs[i-1].p; a closed subpath's last segment ends exactly at start
// (so it has segs.length anchors), an open one has segs.length + 1 anchors. `head` / `tail` of an open subpath are the
// dangling in-handle of its first anchor and out-handle of its last anchor. All functions are pure.

import { segPoint, segBounds, segLength, segArea, segReverse, segTransform, segToCubics, segFlatten, segTangentDir, segNearest, segClone } from './seg.js';
import { arcInfo, TWO_PI } from './arc.js';
import { apply } from './mat.js';

const cp = (p) => [p[0], p[1]];

/** Number of anchors of the subpath (closed: segs.length, open: segs.length + 1). */
export const anchorCount = (sp) => (sp.closed ? sp.segs.length : sp.segs.length + 1);

/** Start point of segment i (anchor i). */
export const segStart = (sp, i) => (i === 0 ? sp.start : sp.segs[i - 1].p);

/** Last point of the subpath (for a closed one this equals start). */
export const subpathEnd = (sp) => (sp.segs.length ? sp.segs[sp.segs.length - 1].p : sp.start);

/** Deep copy of a subpath. */
export function subpathClone(sp) {
  const out = { closed: !!sp.closed, start: cp(sp.start), segs: sp.segs.map(segClone) };
  if (sp.head) out.head = cp(sp.head);
  if (sp.tail) out.tail = cp(sp.tail);
  return out;
}

/** A subpath of straight segments through `points` ([[x, y], ...]); closed adds the explicit closing line back to the first point. */
export function polylineSubpath(points, closed = false) {
  const segs = [];
  for (let i = 1; i < points.length; i++) segs.push({ k: 'L', p: cp(points[i]) });
  if (closed && points.length > 1) segs.push({ k: 'L', p: cp(points[0]) });
  return { closed: !!closed, start: cp(points[0]), segs };
}

/** Calls fn(p0, seg, i) for every segment with its start point. */
export function forEachSeg(sp, fn) {
  let p0 = sp.start;
  for (let i = 0; i < sp.segs.length; i++) {
    fn(p0, sp.segs[i], i);
    p0 = sp.segs[i].p;
  }
}

/** The anchor points of the subpath, in order ([[x, y], ...], copies). */
export function subpathAnchors(sp) {
  const n = anchorCount(sp);
  const out = [];
  for (let a = 0; a < n; a++) out.push(anchorPoint(sp, a));
  return out;
}

/** Anchor a's point (a copy). */
export function anchorPoint(sp, a) {
  return cp(a === 0 ? sp.start : sp.segs[a - 1].p);
}

/**
 * Handles of anchor a as absolute points: { in, out }. `in` is the c2 of the segment arriving at the anchor, `out` the
 * c1 of the segment leaving it; null when that side is not a cubic (a line, an arc, or nothing). An open subpath's first
 * anchor reports `head` as its in-handle and its last anchor reports `tail` as its out-handle.
 */
export function anchorHandles(sp, a) {
  const n = sp.segs.length;
  let inSeg = null;
  let outSeg = null;
  let inP = null;
  let outP = null;
  if (sp.closed) {
    if (n === 0) return { in: null, out: null };
    inSeg = sp.segs[(a - 1 + n) % n];
    outSeg = sp.segs[a % n];
  } else {
    if (a > 0) inSeg = sp.segs[a - 1];
    else if (sp.head) inP = sp.head;
    if (a < n) outSeg = sp.segs[a];
    else if (sp.tail) outP = sp.tail;
  }
  if (inSeg && inSeg.k === 'C') inP = inSeg.c2;
  if (outSeg && outSeg.k === 'C') outP = outSeg.c1;
  return { in: inP ? cp(inP) : null, out: outP ? cp(outP) : null };
}

/**
 * Is anchor a smooth: tangent continuous, the incoming and outgoing directions parallel and pointing the same way
 * (angle within `tol` radians, default 1e-6)? A cubic side needs a handle of non-zero length (a retracted handle makes a
 * corner); lines and arcs count with their tangent, so an arc that meets a line tangentially is smooth. The ends of an
 * open subpath are never smooth.
 */
export function isSmoothAnchor(sp, a, tol = 1e-6) {
  const n = sp.segs.length;
  if (n === 0) return false;
  let ia;
  let io;
  if (sp.closed) {
    ia = (a - 1 + n) % n;
    io = a % n;
  } else {
    if (a <= 0 || a >= n) return false;
    ia = a - 1;
    io = a;
  }
  const u = sideDir(sp, ia, true);
  const v = sideDir(sp, io, false);
  if (!u || !v) return false;
  const cr = u[0] * v[1] - u[1] * v[0];
  const dt = u[0] * v[0] + u[1] * v[1];
  return dt > 0 && Math.abs(cr) <= tol;
}

/** Unit direction of travel at the end (atEnd) or start of segment i; null when undefined (zero-length handle / segment). */
function sideDir(sp, i, atEnd) {
  const s = sp.segs[i];
  const p0 = segStart(sp, i);
  let v;
  if (s.k === 'C') v = atEnd ? [s.p[0] - s.c2[0], s.p[1] - s.c2[1]] : [s.c1[0] - p0[0], s.c1[1] - p0[1]];
  else return unit(segTangentDir(p0, s, atEnd ? 1 : 0));
  return unit(v);
}

function unit(v) {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : null;
}

/** Exact bounding box [minx, miny, maxx, maxy] of the subpath's geometry (handles are not included). */
export function subpathBounds(sp) {
  let b = [sp.start[0], sp.start[1], sp.start[0], sp.start[1]];
  forEachSeg(sp, (p0, s) => {
    const sb = segBounds(p0, s);
    b = [Math.min(b[0], sb[0]), Math.min(b[1], sb[1]), Math.max(b[2], sb[2]), Math.max(b[3], sb[3])];
  });
  return b;
}

/** Bounding box of every subpath of a path item (geometry only, no stroke); null when it has no subpaths. */
export function pathBounds(item) {
  let b = null;
  for (const sp of item.subpaths || []) {
    const sb = subpathBounds(sp);
    b = b ? [Math.min(b[0], sb[0]), Math.min(b[1], sb[1]), Math.max(b[2], sb[2]), Math.max(b[3], sb[3])] : sb;
  }
  return b;
}

/**
 * Signed area enclosed by the subpath (counter-clockwise positive, square inches), exact for lines, arcs and cubics. An
 * open subpath is closed by a straight line back to its start, like the fill does.
 */
export function subpathArea(sp) {
  let a = 0;
  let last = sp.start;
  forEachSeg(sp, (p0, s) => {
    a += segArea(p0, s);
    last = s.p;
  });
  a += 0.5 * (last[0] * sp.start[1] - sp.start[0] * last[1]);
  return a;
}

/** Length along the segments (an open subpath's implicit closing line is not counted). */
export function subpathLength(sp) {
  let l = 0;
  forEachSeg(sp, (p0, s) => {
    l += segLength(p0, s);
  });
  return l;
}

// ---------------------------------------------------------------------------------------------------------------
// winding number (exact for lines, arcs and cubics)

/** Splits the open parameter range (0, 1) at the given parameters, returns sorted [0, ..., 1]. */
function pieces(ts) {
  return [0, ...ts.filter((t) => t > 0 && t < 1).sort((a, b) => a - b), 1];
}

/** Parameters where y'(t) = 0 inside (0, 1). */
function yExtremes(p0, s) {
  if (s.k === 'L' || (s.k === 'A' && !(Math.abs(s.b) >= 1e-12))) return [];
  if (s.k === 'A') {
    const th = 4 * Math.atan(s.b);
    const psi = Math.atan2(s.p[1] - p0[1], s.p[0] - p0[0]);
    const f0 = psi - th / 2;
    const lo = Math.min(f0, f0 + th);
    const hi = Math.max(f0, f0 + th);
    const out = [];
    for (let k = Math.ceil(lo / Math.PI + 1e-12); k <= Math.floor(hi / Math.PI - 1e-12); k++) out.push((k * Math.PI - f0) / th);
    return out;
  }
  const a = -p0[1] + 3 * s.c1[1] - 3 * s.c2[1] + s.p[1];
  const b = 2 * (p0[1] - 2 * s.c1[1] + s.c2[1]);
  const c = s.c1[1] - p0[1];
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
  return out;
}

/** Winding contribution of one segment for a ray from pt towards +X (counter-clockwise loops give +1 around pt). */
function segWinding(p0, s, pt) {
  const px = pt[0];
  const py = pt[1];
  if (s.k === 'L') {
    const a = p0;
    const b = s.p;
    if (a[1] <= py) {
      if (b[1] > py && (b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1]) > 0) return 1;
    } else if (b[1] <= py && (b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1]) < 0) return -1;
    return 0;
  }
  // quick reject with the exact bounds
  const bb = segBounds(p0, s);
  if (py < bb[1] || py > bb[3] || px > bb[2]) return 0;
  const ts = pieces(yExtremes(p0, s));
  let w = 0;
  let ya = p0[1];
  for (let i = 0; i + 1 < ts.length; i++) {
    const ta = ts[i];
    const tb = ts[i + 1];
    const yb = tb === 1 ? s.p[1] : segPoint(p0, s, tb)[1];
    const up = ya <= py && py < yb;
    const down = yb <= py && py < ya;
    if (up || down) {
      let lo = ta;
      let hi = tb;
      for (let it = 0; it < 80; it++) {
        const mid = (lo + hi) / 2;
        const ym = segPoint(p0, s, mid)[1];
        if ((ym < py) === up) lo = mid;
        else hi = mid;
        if (hi - lo < 1e-15) break;
      }
      const x = segPoint(p0, s, (lo + hi) / 2)[0];
      if (x > px) w += up ? 1 : -1;
    }
    ya = yb;
  }
  return w;
}

/** Winding number of one subpath around pt (open subpaths are closed by a straight line, as fills do). */
export function subpathWinding(sp, pt) {
  let w = 0;
  let last = sp.start;
  forEachSeg(sp, (p0, s) => {
    w += segWinding(p0, s, pt);
    last = s.p;
  });
  if (last[0] !== sp.start[0] || last[1] !== sp.start[1]) w += segWinding(last, { k: 'L', p: sp.start }, pt);
  return w;
}

/**
 * Is pt inside the filled area of the path item, using the item's fillRule ('nonzero' | 'evenodd')? All subpaths count
 * together (compound paths). Exact: lines, arcs and cubics are solved, not flattened. Points exactly on the outline may
 * go either way.
 */
export function pathContains(item, pt) {
  let w = 0;
  for (const sp of item.subpaths || []) w += subpathWinding(sp, pt);
  return item.fillRule === 'evenodd' ? Math.abs(w) % 2 === 1 : w !== 0;
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * The same curve running the other way. Closed subpaths keep their start point; open ones start at the old end, and
 * head / tail swap places.
 */
export function reverseSubpath(sp) {
  const n = sp.segs.length;
  const out = { closed: !!sp.closed, start: cp(sp.closed ? sp.start : subpathEnd(sp)), segs: [] };
  for (let i = n - 1; i >= 0; i--) out.segs.push(segReverse(segStart(sp, i), sp.segs[i]));
  if (sp.closed && n > 0) out.segs[n - 1].p = cp(sp.start);
  if (!sp.closed) {
    if (sp.tail) out.head = cp(sp.tail);
    if (sp.head) out.tail = cp(sp.head);
  }
  return out;
}

/**
 * Maps the subpath through the affine matrix m. Arcs stay arcs under a similarity and become cubics (so the segment
 * count can grow) under any other transform. Handles head / tail are mapped too.
 */
export function transformSubpath(sp, m) {
  const out = { closed: !!sp.closed, start: apply(m, sp.start), segs: [] };
  forEachSeg(sp, (p0, s) => {
    for (const t of segTransform(p0, s, m)) out.segs.push(t);
  });
  if (sp.head) out.head = apply(m, sp.head);
  if (sp.tail) out.tail = apply(m, sp.tail);
  return out;
}

/**
 * Polyline through the subpath: [start, ...points], every point within `tol` (chord error) of the true curve. A closed
 * subpath's last point repeats its first.
 */
export function flattenSubpath(sp, tol) {
  const pts = [cp(sp.start)];
  forEachSeg(sp, (p0, s) => {
    for (const q of segFlatten(p0, s, tol)) pts.push(q);
  });
  return pts;
}

/** The subpath with every segment as a cubic (lines and arcs converted); head / tail kept. */
export function subpathToCubics(sp) {
  const out = { closed: !!sp.closed, start: cp(sp.start), segs: [] };
  forEachSeg(sp, (p0, s) => {
    for (const c of segToCubics(p0, s)) out.segs.push(c);
  });
  if (sp.head) out.head = cp(sp.head);
  if (sp.tail) out.tail = cp(sp.tail);
  return out;
}

/**
 * If the subpath is a whole circle, { c, r }, else null. Whole circle = closed, made only of arcs, all turning the same
 * way, all on one centre and radius (within `tol`, default 1e-6) and together sweeping 360 degrees (within 1e-6 rad).
 */
export function circleOf(sp, tol = 1e-6) {
  if (!sp.closed || sp.segs.length < 2) return null;
  let c0 = null;
  let r0 = 0;
  let total = 0;
  let sign = 0;
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (s.k !== 'A') return null;
    const info = arcInfo(p0, s.p, s.b);
    if (!info) return null;
    if (!c0) {
      c0 = info.c;
      r0 = info.r;
      sign = Math.sign(info.sweep);
    } else {
      if (Math.sign(info.sweep) !== sign) return null;
      if (Math.hypot(info.c[0] - c0[0], info.c[1] - c0[1]) > tol || Math.abs(info.r - r0) > tol) return null;
    }
    total += info.sweep;
    p0 = s.p;
  }
  if (Math.abs(Math.abs(total) - TWO_PI) > 1e-6) return null;
  return { c: cp(c0), r: r0 };
}

/**
 * Closes an open subpath with a straight line back to its start (when the end already sits on the start, within 1e-9, the
 * last segment is snapped onto it instead). Returns a new closed subpath without head / tail; a subpath that is already
 * closed, or has no segment, comes back as a copy.
 */
export function closeSubpath(sp) {
  const out = subpathClone(sp);
  if (sp.closed || sp.segs.length === 0) return out;
  delete out.head;
  delete out.tail;
  const end = subpathEnd(sp);
  if (Math.abs(end[0] - sp.start[0]) <= 1e-9 && Math.abs(end[1] - sp.start[1]) <= 1e-9) out.segs[out.segs.length - 1].p = cp(sp.start);
  else out.segs.push({ k: 'L', p: cp(sp.start) });
  out.closed = true;
  return out;
}

/** True when the subpath is closed or its end lies within `tol` of its start (and it has at least one segment). */
export function isClosedEnough(sp, tol) {
  if (sp.closed) return true;
  if (sp.segs.length === 0) return false;
  const e = subpathEnd(sp);
  return Math.hypot(e[0] - sp.start[0], e[1] - sp.start[1]) <= tol;
}

/**
 * Nearest point of the subpath's outline to pt (the implicit closing line of an open subpath is not part of it):
 * { i, t, p, d } = segment index, parameter on it, the point and the distance. Null when the subpath has no segment.
 */
export function subpathNearest(sp, pt) {
  let best = null;
  forEachSeg(sp, (p0, s, i) => {
    const r = segNearest(p0, s, pt);
    if (!best || r.d < best.d) best = { i, t: r.t, p: r.p, d: r.d };
  });
  return best;
}
