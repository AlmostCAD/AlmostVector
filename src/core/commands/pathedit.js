// L2 · Editing one subpath: pure functions from a subpath to a new subpath (the input is only read, so an immer draft is
// fine). The path.* commands use them. A Subpath is { closed, start, segs, head?, tail? } (see src/core/geom/path.js): anchor 0 is
// `start`, anchor i is segs[i-1].p; a closed subpath has segs.length anchors and its last segment ends exactly at `start`.
// Throw-free: a function that cannot do what was asked returns null and the command explains.

import { subpathClone, anchorCount, anchorPoint, anchorHandles, isSmoothAnchor, segStart, subpathEnd } from '../geom/path.js';
import { segPoint, segSplit, segTangentDir, segClone } from '../geom/seg.js';
import { arcInfo, arcToCubics, TWO_PI } from '../geom/arc.js';

const cp = (p) => [p[0], p[1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const unit = (v) => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : null;
};

/** Where the handle of anchor a lives: { seg, field } (a cubic's c1 / c2) or { dangling: 'head' | 'tail' }; null when there is none. */
export function handleSlot(sp, a, which) {
  const n = sp.segs.length;
  if (which === 'out') {
    if (sp.closed) return n ? { seg: a % n, field: 'c1' } : null;
    return a < n ? { seg: a, field: 'c1' } : { dangling: 'tail' };
  }
  if (sp.closed) return n ? { seg: (a - 1 + n) % n, field: 'c2' } : null;
  return a > 0 ? { seg: a - 1, field: 'c2' } : { dangling: 'head' };
}

/**
 * Makes segment i a cubic in place (a line becomes a cubic with both handles retracted; an arc becomes cubics of at most
 * 90 degrees). Returns how many segments now stand where it was (1 when it already was a cubic). Changes `sp`.
 */
function ensureCubic(sp, i) {
  const s = sp.segs[i];
  if (s.k === 'C') return 1;
  const p0 = segStart(sp, i);
  const pieces = s.k === 'L' ? [{ k: 'C', c1: cp(p0), c2: cp(s.p), p: cp(s.p) }] : arcToCubics(p0, s.p, s.b, Math.PI / 2);
  sp.segs.splice(i, 1, ...pieces);
  return pieces.length;
}

// ---------------------------------------------------------------------------------------------------------------
// moving

/** The subpath with the listed anchors moved by (dx, dy), their handles with them. */
export function moveAnchors(sp, indices, dx, dy) {
  const out = subpathClone(sp);
  const n = out.segs.length;
  const shift = (p) => {
    p[0] += dx;
    p[1] += dy;
  };
  for (const a of new Set(indices)) {
    if (a === 0) shift(out.start);
    else shift(out.segs[a - 1].p);
    if (out.closed) {
      const inSeg = out.segs[(a - 1 + n) % n];
      const outSeg = out.segs[a % n];
      if (inSeg.k === 'C') shift(inSeg.c2);
      if (outSeg.k === 'C') shift(outSeg.c1);
    } else {
      if (a > 0) {
        if (out.segs[a - 1].k === 'C') shift(out.segs[a - 1].c2);
      } else if (out.head) shift(out.head);
      if (a < n) {
        if (out.segs[a].k === 'C') shift(out.segs[a].c1);
      } else if (out.tail) shift(out.tail);
    }
  }
  if (out.closed && n > 0) out.segs[n - 1].p = cp(out.start); // the closing point stays exactly on start
  return out;
}

/**
 * The subpath with the handle `which` ('in' | 'out') of anchor a put at the point `to`. A line or arc on that side becomes a
 * cubic first (arcs may become several, so anchors after it get new numbers). With `linked` and a smooth anchor (the two
 * handles collinear) the opposite handle turns to stay collinear and keeps its length; an anchor that is not smooth moves
 * only the one handle.
 */
export function moveHandle(sp, a, which, to, linked) {
  const out = subpathClone(sp);
  const opp = which === 'out' ? 'in' : 'out';
  const smooth = !!linked && isSmoothAnchor(out, a);
  let oppLen = 0;
  if (smooth) {
    const h = anchorHandles(out, a)[opp];
    if (h) oppLen = dist(h, anchorPoint(out, a));
  }
  const slot = handleSlot(out, a, which);
  let aNew = a;
  if (slot.dangling) {
    if (dist(to, anchorPoint(out, a)) < 1e-12) delete out[slot.dangling];
    else out[slot.dangling] = cp(to);
  } else {
    const m = ensureCubic(out, slot.seg);
    if (which === 'in') {
      out.segs[slot.seg + m - 1].c2 = cp(to);
      aNew = out.closed && a === 0 ? 0 : a + (m - 1);
    } else {
      out.segs[slot.seg].c1 = cp(to);
    }
  }
  if (smooth && oppLen > 1e-9) {
    const ap = anchorPoint(out, aNew);
    const d = unit([ap[0] - to[0], ap[1] - to[1]]);
    if (d) setHandle(out, aNew, opp, [ap[0] + d[0] * oppLen, ap[1] + d[1] * oppLen]);
  }
  return out;
}

/** Sets an existing handle (a cubic's control point, or head / tail) of the subpath `sp` (changed in place). */
function setHandle(sp, a, which, q) {
  const slot = handleSlot(sp, a, which);
  if (!slot) return;
  if (slot.dangling) sp[slot.dangling] = cp(q);
  else if (sp.segs[slot.seg].k === 'C') sp.segs[slot.seg][slot.field] = cp(q);
}

/**
 * Anchor a made a corner (handles retracted onto the anchor) or smooth. Smooth puts the out-handle at `outH` (the in-handle
 * is its mirror image), or, without outH, along the tangent that runs between the two neighbours (perpendicular to the
 * bisector of the corner), a third of the way to each neighbour. Lines and arcs next to a smooth anchor become cubics.
 * Returns { sp, a } (a = the anchor's number afterwards), or null when it cannot be done (an end point needs outH to be
 * made smooth, or the neighbours are on the anchor).
 */
export function convertAnchor(sp, a, to, outH) {
  const out = subpathClone(sp);
  const ap = anchorPoint(out, a);
  if (to === 'corner') {
    for (const which of ['in', 'out']) {
      const slot = handleSlot(out, a, which);
      if (!slot) continue;
      if (slot.dangling) delete out[slot.dangling];
      else if (out.segs[slot.seg].k === 'C') out.segs[slot.seg][slot.field] = cp(ap);
    }
    return { sp: out, a };
  }
  if (outH && dist(outH, ap) < 1e-12) return convertAnchor(sp, a, 'corner');
  let outP;
  let inP;
  if (outH) {
    outP = cp(outH);
    inP = [2 * ap[0] - outH[0], 2 * ap[1] - outH[1]];
  } else {
    const n = out.segs.length;
    const count = anchorCount(out);
    const prevI = out.closed ? (a - 1 + count) % count : a > 0 ? a - 1 : -1;
    const nextI = out.closed ? (a + 1) % count : a < n ? a + 1 : -1;
    if (prevI < 0 || nextI < 0) return null;
    const prev = anchorPoint(out, prevI);
    const next = anchorPoint(out, nextI);
    const u1 = unit([prev[0] - ap[0], prev[1] - ap[1]]);
    const u2 = unit([next[0] - ap[0], next[1] - ap[1]]);
    if (!u1 || !u2) return null;
    let t = unit([u2[0] - u1[0], u2[1] - u1[1]]) || [-u1[1], u1[0]];
    if (t[0] * (next[0] - ap[0]) + t[1] * (next[1] - ap[1]) < 0) t = [-t[0], -t[1]];
    const lo = dist(next, ap) / 3;
    const li = dist(prev, ap) / 3;
    outP = [ap[0] + t[0] * lo, ap[1] + t[1] * lo];
    inP = [ap[0] - t[0] * li, ap[1] - t[1] * li];
  }
  let aNew = a;
  const outSlot = handleSlot(out, aNew, 'out');
  if (outSlot) {
    if (outSlot.dangling) out[outSlot.dangling] = outP;
    else {
      ensureCubic(out, outSlot.seg);
      out.segs[outSlot.seg].c1 = outP;
    }
  }
  const inSlot = handleSlot(out, aNew, 'in');
  if (inSlot) {
    if (inSlot.dangling) out[inSlot.dangling] = inP;
    else {
      const m = ensureCubic(out, inSlot.seg);
      out.segs[inSlot.seg + m - 1].c2 = inP;
      aNew = out.closed && aNew === 0 ? 0 : aNew + (m - 1);
    }
  }
  return { sp: out, a: aNew };
}

// ---------------------------------------------------------------------------------------------------------------
// splitting and deleting

/** The subpath with segment i cut in two at parameter t (arcs give two arcs); the new anchor is number i + 1. */
export function insertAnchor(sp, i, t) {
  const out = subpathClone(sp);
  const [first, second] = segSplit(segStart(sp, i), sp.segs[i], t);
  out.segs.splice(i, 1, first, second);
  return out;
}

/**
 * Cuts the subpath at segment i, parameter t. A closed subpath comes back as ONE open subpath that starts and ends at the cut;
 * an open one as TWO open subpaths [before, after]. Returns { parts, ends } (ends: [subpath index, anchor index] of every new
 * end point), or null when the cut is at an end of an open subpath (nothing to cut).
 */
export function splitSubpath(sp, i, t) {
  const EPS = 1e-9;
  let work = sp;
  let c;
  if (t <= EPS) c = i;
  else if (t >= 1 - EPS) c = sp.closed ? (i + 1) % sp.segs.length : i + 1;
  else {
    work = insertAnchor(sp, i, t);
    c = i + 1;
  }
  const n = work.segs.length;
  if (work.closed) {
    const open = { closed: false, start: anchorPoint(work, c), segs: [] };
    for (let k = 0; k < n; k++) open.segs.push(segClone(work.segs[(c + k) % n]));
    return { parts: [open], ends: [[0, 0], [0, n]] };
  }
  if (c <= 0 || c >= n) return null;
  const first = subpathClone({ closed: false, start: work.start, segs: work.segs.slice(0, c) });
  if (work.head) first.head = cp(work.head);
  const second = subpathClone({ closed: false, start: anchorPoint(work, c), segs: work.segs.slice(c) });
  if (work.tail) second.tail = cp(work.tail);
  return { parts: [first, second], ends: [[0, c], [1, 0]] };
}

/** Sample points along `count` segments starting at segment a (indices wrap on a closed subpath), with the end tangents. */
function stretchInfo(sp, a, count) {
  const n = sp.segs.length;
  const list = [];
  for (let k = 0; k < count; k++) {
    const idx = (a + k) % n;
    list.push({ p0: segStart(sp, idx), s: sp.segs[idx] });
  }
  return list;
}

const bern = (u) => {
  const v = 1 - u;
  return [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
};

/**
 * One cubic from P0 to P3 that follows the given run of segments as closely as a single cubic can: the end directions are
 * kept, the two handle lengths are solved by least squares on points sampled along the run (with a few rounds of
 * re-parameterisation).
 */
function fitOneCubic(list) {
  const P0 = list[0].p0;
  const P3 = list[list.length - 1].s.p;
  const T0 = unit(segTangentDir(list[0].p0, list[0].s, 0)) || unit([P3[0] - P0[0], P3[1] - P0[1]]) || [1, 0];
  const lastDir = unit(segTangentDir(list[list.length - 1].p0, list[list.length - 1].s, 1));
  const T1 = lastDir || unit([P3[0] - P0[0], P3[1] - P0[1]]) || [1, 0];
  const pts = [cp(P0)];
  const STEPS = 16;
  for (const { p0, s } of list) for (let j = 1; j <= STEPS; j++) pts.push(segPoint(p0, s, j / STEPS));
  const u = [0];
  for (let k = 1; k < pts.length; k++) u.push(u[k - 1] + dist(pts[k], pts[k - 1]));
  const total = u[u.length - 1];
  if (!(total > 0)) return { k: 'C', c1: cp(P0), c2: cp(P3), p: cp(P3) };
  for (let k = 0; k < u.length; k++) u[k] /= total;
  const chord = dist(P0, P3);
  let alpha = chord / 3;
  let beta = chord / 3;
  const solve = () => {
    let c00 = 0;
    let c01 = 0;
    let c11 = 0;
    let x0 = 0;
    let x1 = 0;
    for (let k = 0; k < pts.length; k++) {
      const [b0, b1, b2, b3] = bern(u[k]);
      const a1 = [T0[0] * b1, T0[1] * b1];
      const a2 = [-T1[0] * b2, -T1[1] * b2];
      const r = [pts[k][0] - P0[0] * (b0 + b1) - P3[0] * (b2 + b3), pts[k][1] - P0[1] * (b0 + b1) - P3[1] * (b2 + b3)];
      c00 += a1[0] * a1[0] + a1[1] * a1[1];
      c01 += a1[0] * a2[0] + a1[1] * a2[1];
      c11 += a2[0] * a2[0] + a2[1] * a2[1];
      x0 += r[0] * a1[0] + r[1] * a1[1];
      x1 += r[0] * a2[0] + r[1] * a2[1];
    }
    const det = c00 * c11 - c01 * c01;
    if (Math.abs(det) < 1e-18) return false;
    const al = (x0 * c11 - c01 * x1) / det;
    const be = (c00 * x1 - c01 * x0) / det;
    if (!(al > 1e-9 && be > 1e-9 && Number.isFinite(al) && Number.isFinite(be)) || al > 20 * Math.max(chord, total) || be > 20 * Math.max(chord, total)) return false;
    alpha = al;
    beta = be;
    return true;
  };
  const ctrl = () => [cp(P0), [P0[0] + T0[0] * alpha, P0[1] + T0[1] * alpha], [P3[0] - T1[0] * beta, P3[1] - T1[1] * beta], cp(P3)];
  solve();
  for (let round = 0; round < 4; round++) {
    const [Q0, Q1, Q2, Q3] = ctrl();
    for (let k = 1; k < u.length - 1; k++) {
      const t = u[k];
      const v = 1 - t;
      const pt = [0, 1].map((d) => v * v * v * Q0[d] + 3 * v * v * t * Q1[d] + 3 * v * t * t * Q2[d] + t * t * t * Q3[d]);
      const d1 = [0, 1].map((d) => 3 * v * v * (Q1[d] - Q0[d]) + 6 * v * t * (Q2[d] - Q1[d]) + 3 * t * t * (Q3[d] - Q2[d]));
      const d2 = [0, 1].map((d) => 6 * v * (Q2[d] - 2 * Q1[d] + Q0[d]) + 6 * t * (Q3[d] - 2 * Q2[d] + Q1[d]));
      const diff = [pt[0] - pts[k][0], pt[1] - pts[k][1]];
      const num = diff[0] * d1[0] + diff[1] * d1[1];
      const den = d1[0] * d1[0] + d1[1] * d1[1] + diff[0] * d2[0] + diff[1] * d2[1];
      if (Math.abs(den) > 1e-14) u[k] = Math.min(1, Math.max(0, t - num / den));
    }
    for (let k = 1; k < u.length; k++) if (u[k] < u[k - 1]) u[k] = u[k - 1];
    if (!solve()) break;
  }
  const [, c1, c2] = ctrl();
  return { k: 'C', c1, c2, p: cp(P3) };
}

/** One arc for a run of arcs on the same circle turning the same way (sweep under a full turn), else null. */
function mergeArcs(list) {
  let c0 = null;
  let r0 = 0;
  let sign = 0;
  let total = 0;
  for (const { p0, s } of list) {
    if (s.k !== 'A') return null;
    const info = arcInfo(p0, s.p, s.b);
    if (!info) return null;
    if (!c0) {
      c0 = info.c;
      r0 = info.r;
      sign = Math.sign(info.sweep);
    } else {
      const tol = 1e-6 * Math.max(1, r0);
      if (Math.sign(info.sweep) !== sign || dist(info.c, c0) > tol || Math.abs(info.r - r0) > tol) return null;
    }
    total += info.sweep;
  }
  if (Math.abs(total) >= TWO_PI - 1e-9) return null;
  return { k: 'A', p: cp(list[list.length - 1].s.p), b: Math.tan(total / 4) };
}

/** The single segment that stands for a run of segments: a line for lines, one arc for co-circular arcs, else a fitted cubic. */
function mergeRun(sp, a, count) {
  const list = stretchInfo(sp, a, count);
  if (list.every(({ s }) => s.k === 'L')) return { k: 'L', p: cp(list[list.length - 1].s.p) };
  return mergeArcs(list) || fitOneCubic(list);
}

/**
 * The subpath without the anchors in the set, each stretch joined over by one segment that follows the old shape as closely
 * as it can (lines stay a line, arcs on one circle stay one arc, anything else a fitted cubic). null when fewer than two
 * anchors would be left (the caller then removes the subpath).
 */
export function deleteAnchors(sp, indices) {
  const del = new Set(indices);
  const n = sp.segs.length;
  const count = anchorCount(sp);
  const keep = [];
  for (let a = 0; a < count; a++) if (!del.has(a)) keep.push(a);
  if (keep.length < 2) return null;
  if (!del.size) return subpathClone(sp);
  if (!sp.closed) {
    const out = { closed: false, start: anchorPoint(sp, keep[0]), segs: [] };
    for (let k = 0; k + 1 < keep.length; k++) {
      const a = keep[k];
      const b = keep[k + 1];
      out.segs.push(b === a + 1 ? segClone(sp.segs[a]) : mergeRun(sp, a, b - a));
    }
    if (keep[0] === 0 && sp.head) out.head = cp(sp.head);
    if (keep[keep.length - 1] === n && sp.tail) out.tail = cp(sp.tail);
    return out;
  }
  const out = { closed: true, start: anchorPoint(sp, keep[0]), segs: [] };
  for (let k = 0; k < keep.length; k++) {
    const a = keep[k];
    const b = keep[(k + 1) % keep.length];
    const run = ((b - a + count) % count) || count;
    out.segs.push(run === 1 ? segClone(sp.segs[a]) : mergeRun(sp, a, run));
  }
  out.segs[out.segs.length - 1].p = cp(out.start);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// closing and joining

/**
 * An open subpath closed. If its end lies within `tol` of its start the end is merged onto the start (no extra segment);
 * otherwise a closing segment is added: a cubic when the last anchor has a `tail` or there is an in-handle for the start
 * (`inH`, else `head`), a straight line when not. Dangling handles are used up. null when the subpath has no segment, or
 * merging would leave nothing (a single segment that starts and ends on the same point).
 */
export function closeOpen(sp, { tol = 1e-9, inH } = {}) {
  if (sp.closed || !sp.segs.length) return null;
  const out = subpathClone(sp);
  delete out.head;
  delete out.tail;
  const end = subpathEnd(sp);
  const start = sp.start;
  const head = inH || sp.head;
  if (dist(end, start) <= tol) {
    if (out.segs.length < 2 && out.segs[0].k !== 'C') return null;
    const last = out.segs[out.segs.length - 1];
    last.p = cp(start);
    if (last.k === 'C' && head) last.c2 = cp(head);
  } else if (sp.tail || head) out.segs.push({ k: 'C', c1: cp(sp.tail || end), c2: cp(head || start), p: cp(start) });
  else out.segs.push({ k: 'L', p: cp(start) });
  out.closed = true;
  return out;
}

/**
 * Subpath A followed by subpath B (A's end meets B's start): one open subpath. When the gap is within `tol` the two points
 * merge into one anchor (B's first segment then starts where A ends), else a segment joins them: a cubic when A has a `tail`
 * or B a `head`, otherwise a straight line. A's head and B's tail stay the ends' dangling handles.
 */
export function joinOpen(a, b, tol = 0.001) {
  const out = subpathClone(a);
  const end = subpathEnd(a);
  delete out.tail;
  if (dist(end, b.start) > tol) {
    if (a.tail || b.head) out.segs.push({ k: 'C', c1: cp(a.tail || end), c2: cp(b.head || b.start), p: cp(b.start) });
    else out.segs.push({ k: 'L', p: cp(b.start) });
  }
  for (const s of subpathClone(b).segs) out.segs.push(s);
  if (b.tail) out.tail = cp(b.tail);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// breaking a path (the Delete key on points and segments)

/**
 * The pieces a subpath falls into when anchors and segments are taken out of it and NOTHING bridges the gap (the Delete key; the
 * Delete Anchor Point tool is `deleteAnchors`, which does bridge). `anchors` and `segments` are collections of anchor / segment
 * numbers (segment i runs from anchor i to anchor i + 1; on a closed subpath the last one runs back to anchor 0). A deleted anchor
 * takes both segments that touch it with it; a deleted segment leaves its two anchors in place as the ends of what is left.
 * Returns an array of open subpaths in path order (a closed subpath with nothing taken out comes back as one closed copy; an open one
 * with a gap may come back as several; a piece with a single anchor is no path and is left out, so the array may be empty).
 * The dangling handles `head` / `tail` stay with the end they belong to when that end survives.
 */
export function breakSubpath(sp, anchors, segments) {
  const delA = new Set(anchors);
  const delS = new Set(segments);
  const n = sp.segs.length;
  if (!n) return [];
  const next = (k) => (sp.closed ? (k + 1) % n : k + 1);
  const kept = [];
  for (let k = 0; k < n; k++) kept.push(!delS.has(k) && !delA.has(k) && !delA.has(next(k)));
  if (kept.every(Boolean)) return [subpathClone(sp)];
  const pieces = [];
  /** The run of `len` kept segments that starts with segment `first` (wrapping on a closed subpath). */
  const piece = (first, len) => {
    const segs = [];
    for (let j = 0; j < len; j++) segs.push(segClone(sp.segs[(first + j) % n]));
    const out = { closed: false, start: cp(anchorPoint(sp, first)), segs };
    if (!sp.closed) {
      if (first === 0 && sp.head) out.head = cp(sp.head);
      if (first + len === n && sp.tail) out.tail = cp(sp.tail);
    }
    pieces.push(out);
  };
  if (!sp.closed) {
    let first = -1;
    for (let k = 0; k <= n; k++) {
      if (k < n && kept[k]) {
        if (first < 0) first = k;
      } else if (first >= 0) {
        piece(first, k - first);
        first = -1;
      }
    }
    return pieces;
  }
  // closed: start counting after a removed segment, so no run is split across the numbering seam
  let r = 0;
  while (kept[r]) r++;
  let first = -1;
  let len = 0;
  for (let j = 1; j <= n; j++) {
    const k = (r + j) % n;
    if (kept[k]) {
      if (first < 0) first = k;
      len++;
    } else if (first >= 0) {
      piece(first, len);
      first = -1;
      len = 0;
    }
  }
  return pieces;
}
