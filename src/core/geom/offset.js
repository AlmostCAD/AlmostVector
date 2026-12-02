// L2 · Offset Path: the outline of a shape moved a distance d, made of true lines and arcs (an offset of an arc is an arc of
// another radius, an offset of a line is a line), so a plate with round holes stays a plate with round holes all the way to DXF.
//
// How it works (the classic parallel offset of cavalier_contours, see ATTRIBUTION.md; "slices", the way almost everything is
// done): every segment of an outline is offset by itself (lines move, arcs change radius, an arc that collapses to a point is
// dropped), the gaps at corners are closed by a join (round: an arc of radius |d| about the corner, miter: the two offset lines
// extended to meet, with a limit that falls back to bevel, bevel: a straight cut), the raw offset curve is cut wherever it
// crosses itself, the slices that really are at distance d from the shape are kept and stitched into closed loops. The result is
// then checked against the definition (every point d from the old outline, nothing of the old outline closer), and when that
// fails, or the slicing meets something it cannot judge, the second way takes over ("pieces", slower and less exact):
//   - growing a shape by d is the shape UNITED with a strip along every edge (on the outside) and a wedge at every corner
//     where the offset edges would leave a gap;
//   - shrinking is the shape MINUS the same strips and wedges taken on the inside;
//   - an open path becomes the outline of the strips on both sides, the wedges at its corners and, for round joins, half
//     discs at its ends;
// all united by the Pathfinder engine (boolean.js), which does the cutting. Because the strips are made from the very
// segments of the shape, the edges that survive are still the exact offset lines and arcs.

import { booleanOp, regionOf, mergePieces, BooleanError, SLIVER_AREA } from './boolean.js';
import { arcInfo } from './arc.js';
import { subpathToLinesArcs } from './biarc.js';
import { reverseSubpath, subpathArea, subpathBounds, subpathWinding } from './path.js';
import { selfIntersections, segIntersections } from './intersect.js';
import { segBounds, segLength, segNearest, segPoint, segSplit, segTangentDir } from './seg.js';

export const JOINS = ['round', 'miter', 'bevel'];
export const DEFAULT_TOL = 0.0005;

/** The shape cannot be offset (reliably); the message is in plain words and is meant to be shown as it stands. */
export class OffsetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OffsetError';
  }
}

const cp = (p) => [p[0], p[1]];
const left = (t) => [-t[1], t[0]];
/** Bulge below which an arc is treated as the line it is for every practical purpose (its radius is millions of inches). */
const FLAT_BULGE = 1e-6;
/** Turning angles below this (radians) are a smooth junction: no join needed. */
const SMOOTH = 1e-9;
/** Below this turning angle (radians) the inner side of a miter or bevel corner is not drawn down to the vertex. */
const FACE_TURN = 0.05;

// -------------------------------------------------------------------------------------------------------------- pieces

/** A closed subpath from a start point and segments (the last one is made to end exactly on the start), counter-clockwise. */
function closedPiece(start, segs) {
  const out = { closed: true, start: cp(start), segs };
  out.segs[out.segs.length - 1] = { ...out.segs[out.segs.length - 1], p: cp(start) };
  return subpathArea(out) < 0 ? reverseSubpath(out) : out;
}
const line = (p) => ({ k: 'L', p: cp(p) });
const arc = (p, b) => ({ k: 'A', p: cp(p), b });
const tooSmall = (sp) => Math.abs(subpathArea(sp)) < 1e-14;

/**
 * The area within D of segment `s` (starting at p0) on one side: side +1 is its left, -1 its right. Lines give a rectangle
 * sharing the segment itself as one edge; an arc gives the ring sector next to it (a pie sector, plus the mirrored sector on the
 * far side of the centre, when the offset reaches past the centre). `both` takes both sides at once (open paths).
 */
function strip(p0, s, side, D, both, eps) {
  const out = [];
  const info = s.k === 'A' ? arcInfo(p0, s.p, s.b) : null;
  if (!info) {
    const t = segTangentDir(p0, s, 0.5);
    if (!t[0] && !t[1]) return out;
    const n = left(t);
    const a = both ? [p0[0] - n[0] * D, p0[1] - n[1] * D] : p0;
    const b = both ? [s.p[0] - n[0] * D, s.p[1] - n[1] * D] : s.p;
    const k = both ? 1 : side;
    const q1 = [s.p[0] + n[0] * D * k, s.p[1] + n[1] * D * k];
    const q0 = [p0[0] + n[0] * D * k, p0[1] + n[1] * D * k];
    out.push(closedPiece(a, [line(b), line(q1), line(q0), line(a)]));
    return out;
  }
  const { c, r } = info;
  const turn = Math.sign(info.sweep); // +1 counter-clockwise: the left of the path is towards the centre
  const at = (p, rr) => [c[0] + ((p[0] - c[0]) * rr) / r, c[1] + ((p[1] - c[1]) * rr) / r];
  const ring = (r0, r1) => {
    // the sector between radius r0 (= r, the arc itself, or the mirror of it) and r1 along the same angles
    const inner = Math.min(r0, r1);
    const outer = Math.max(r0, r1);
    const a = at(p0, outer);
    const b = at(s.p, outer);
    if (inner > eps) {
      const ai = at(p0, inner);
      const bi = at(s.p, inner);
      return closedPiece(a, [arc(b, s.b), line(bi), arc(ai, -s.b), line(a)]);
    }
    return closedPiece(a, [arc(b, s.b), line(c), line(a)]);
  };
  const reflected = (rr) => {
    // the part of a sweep that has crossed the centre: the sector of radius rr on the opposite side, same angles turned by pi
    const a = [c[0] - ((p0[0] - c[0]) * rr) / r, c[1] - ((p0[1] - c[1]) * rr) / r];
    const b = [c[0] - ((s.p[0] - c[0]) * rr) / r, c[1] - ((s.p[1] - c[1]) * rr) / r];
    return closedPiece(c, [line(a), arc(b, s.b), line(c)]);
  };
  if (both) {
    if (D < r - eps) out.push(ring(r - D, r + D));
    else {
      out.push(ring(0, r + D));
      if (D - r > eps) out.push(reflected(D - r));
    }
    return out;
  }
  const r2 = r - turn * side * D; // side +1 (left) moves towards the centre of a counter-clockwise arc
  if (r2 > eps) out.push(ring(r, r2));
  else {
    out.push(ring(r, 0));
    if (-r2 > eps) out.push(reflected(-r2));
  }
  return out;
}

/** Turning angle from direction t1 to direction t2 (counter-clockwise positive, in (-pi, pi]). */
const turning = (t1, t2) => Math.atan2(t1[0] * t2[1] - t1[1] * t2[0], t1[0] * t2[0] + t1[1] * t2[1]);

/**
 * The piece that closes the gap at corner V between a segment arriving with direction t1 and one leaving with t2, on the given
 * side (+1 left, -1 right) at distance D, or null when there is no gap (the offset edges overlap or meet by themselves).
 * A gap is on the right of a left turn and on the left of a right turn.
 */
function corner(V, t1, t2, side, D, join, miter) {
  const phi = turning(t1, t2);
  if (side === -1 ? phi <= SMOOTH : phi >= -SMOOTH) return null;
  const n1 = [left(t1)[0] * side, left(t1)[1] * side];
  const n2 = [left(t2)[0] * side, left(t2)[1] * side];
  const P1 = [V[0] + n1[0] * D, V[1] + n1[1] * D];
  const P2 = [V[0] + n2[0] * D, V[1] + n2[1] * D];
  if (join === 'round') return closedPiece(V, [line(P1), arc(P2, Math.tan(phi / 4)), line(V)]);
  if (join === 'miter') {
    const c = n1[0] * n2[0] + n1[1] * n2[1];
    if (c >= 2 / (miter * miter) - 1 && 1 + c > 1e-9) {
      const k = D / (1 + c);
      const T = [V[0] + (n1[0] + n2[0]) * k, V[1] + (n1[1] + n2[1]) * k];
      return closedPiece(V, [line(P1), line(T), line(P2), line(V)]);
    }
  }
  const tri = closedPiece(V, [line(P1), line(P2), line(V)]);
  return tooSmall(tri) ? null : tri;
}

/** Half disc closing the end of an open path at P: the path arrives (or, `atStart`, leaves) in direction t. */
function cap(P, t, atStart, D) {
  const l = left(t);
  const a = atStart ? [P[0] + l[0] * D, P[1] + l[1] * D] : [P[0] - l[0] * D, P[1] - l[1] * D];
  const b = atStart ? [P[0] - l[0] * D, P[1] - l[1] * D] : [P[0] + l[0] * D, P[1] + l[1] * D];
  return closedPiece(P, [line(a), arc(b, 1), line(P)]);
}

/** Segments of a lines-and-arcs subpath as [{ p0, s, t0, t1 }] (unit tangents at both ends). */
function walk(sp) {
  const out = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    out.push({ p0, s, t0: segTangentDir(p0, s, 0), t1: segTangentDir(p0, s, 1) });
    p0 = s.p;
  }
  return out;
}

/** The strips and corner pieces for one closed loop of the region (filled on its left): grows (side -1) or shrinks (+1). */
function loopPieces(loop, side, D, join, miter, eps, out) {
  const segs = walk(loop);
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const { p0, s } = segs[i];
    out.push(...strip(p0, s, side, D, false, eps));
    const prev = segs[(i + n - 1) % n];
    const w = corner(p0, prev.t1, segs[i].t0, side, D, join, miter);
    if (w) out.push(w);
  }
}

/** The outline pieces of one open path: strips on both sides, corner pieces on the outer side of each turn, end caps. */
function openPieces(sp, D, join, miter, eps, out) {
  const segs = walk(sp);
  for (let i = 0; i < segs.length; i++) {
    out.push(...strip(segs[i].p0, segs[i].s, 1, D, true, eps));
    if (i > 0) {
      const phi = turning(segs[i - 1].t1, segs[i].t0);
      const w = corner(segs[i].p0, segs[i - 1].t1, segs[i].t0, phi > 0 ? -1 : 1, D, join, miter);
      if (w) out.push(w);
    }
  }
  if (join === 'round') {
    out.push(cap(sp.start, segs[0].t0, true, D));
    out.push(cap(segs[segs.length - 1].s.p, segs[segs.length - 1].t1, false, D));
  }
}

// ----------------------------------------------------------------------------------------------------- slice and stitch
// The offset curve of a closed loop of lines and arcs, built the way cavalier_contours does it:
//   1. raw offset: every segment moved by o (positive o = to its left); an arc changes radius (and passes through its centre
//      and out the other side when o is larger than its radius); at every vertex the two moved segments are joined: where they
//      leave a gap (the outer side of a turn) by the join (round: an arc of radius |o| about the vertex; miter: the two
//      tangent lines running to their meeting point, or a bevel when that is too far; bevel: the straight cut), where they
//      overlap (the inner side) by a line that is thrown away later (round: straight across; otherwise down to the vertex and
//      out again, as Clipper does, which keeps the faces that short segments leave uncovered);
//   2. cut the raw curve at every point where it crosses or touches itself, and at every vertex of the raw curve;
//   3. keep the slices that are part of the outline of the result. With round joins these are the slices that never come
//      closer than |o| to the original and never cross it. Miter and bevel corners are cut differently, so there the outline
//      is the border of the area the offset adds or takes away: a slice is kept when that area is on one side of it only;
//   4. stitch the kept slices end to start into closed loops.

const lengthOf = (p0, s) => (s.k === 'L' ? Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]) : segLength(p0, s));

/** The segment s (from p0) moved by o: { a, b, seg } the new end points and the new segment (null when it collapses to a point). */
function offsetSeg(p0, s, o, tiny) {
  const info = s.k === 'A' ? arcInfo(p0, s.p, s.b) : null;
  if (!info) {
    const n = left(segTangentDir(p0, s, 0.5));
    const a = [p0[0] + n[0] * o, p0[1] + n[1] * o];
    const b = [s.p[0] + n[0] * o, s.p[1] + n[1] * o];
    return { a, b, seg: { k: 'L', p: b } };
  }
  const { c, r, sweep } = info;
  const r2 = r - Math.sign(sweep) * o; // negative: the offset has crossed the centre and runs on the other side
  if (Math.abs(r2) <= tiny) return { a: cp(c), b: cp(c), seg: null };
  const k = r2 / r;
  const a = [c[0] + (p0[0] - c[0]) * k, c[1] + (p0[1] - c[1]) * k];
  const b = [c[0] + (s.p[0] - c[0]) * k, c[1] + (s.p[1] - c[1]) * k];
  return { a, b, seg: { k: 'A', p: b, b: s.b } };
}

/**
 * The raw offset curve of a closed loop: { curve, tags, adjs }. `curve` is a closed subpath of lines and arcs (it may cross
 * itself); tags[k] says what edge k is: 'o' a moved segment, 'r' a round join, 'i' the line across the inner side of a turn,
 * 'f' a face (the inner side of a turn, down to the vertex or back out), 'm' a part of a miter, 'b' a bevel cut, 'c' the butt
 * end of a path that doubles back; adjs[k] is, for the last four, the indices of the original segments at that corner (the edge
 * touches them, so they are left out when looking for crossings). `mirrored` says the loop is the out-and-back loop of an
 * open path, where segment k and segment n - 1 - k are the same piece of the path.
 */
function rawCurve(loop, o, tiny, join, miter, mirrored) {
  const n = loop.segs.length;
  const side = Math.sign(o);
  const D = Math.abs(o);
  const rec = [];
  let p0 = loop.start;
  for (const s of loop.segs) {
    rec.push({ ...offsetSeg(p0, s, o, tiny), t0: segTangentDir(p0, s, 0), t1: segTangentDir(p0, s, 1) });
    p0 = s.p;
  }
  const verts = [];
  const edges = [];
  const add = (from, edge) => {
    verts.push(from);
    edges.push(edge);
  };
  for (let i = 0; i < n; i++) {
    const r = rec[i];
    const next = rec[(i + 1) % n];
    if (r.seg) add(r.a, r.seg.k === 'A' ? { k: 'A', b: r.seg.b, tag: 'o' } : { k: 'L', tag: 'o' });
    if (Math.hypot(r.b[0] - next.a[0], r.b[1] - next.a[1]) <= tiny) continue;
    const phi = turning(r.t1, next.t0);
    const reversal = Math.abs(phi) > Math.PI - 1e-9; // the path doubles back on itself
    if (!reversal && side * phi >= 0) {
      // (a nearly straight junction has nothing to show: its faces would lie on top of each other)
      if (join === 'round' || Math.abs(phi) < FACE_TURN) add(r.b, { k: 'L', tag: 'i' });
      else {
        const j = (i + 1) % n;
        const adj = mirrored ? [i, j, n - 1 - i, n - 1 - j] : [i, j];
        add(r.b, { k: 'L', tag: 'f', adj });
        add(loop.segs[i].p, { k: 'L', tag: 'f', adj });
      }
      continue;
    }
    if (join === 'round') {
      add(r.b, { k: 'A', b: Math.tan((reversal ? -side * Math.PI : phi) / 4), tag: 'r' });
      continue;
    }
    // the two segments at this corner; in the out-and-back loop of an open path their copies on the way home belong to it too
    const j = (i + 1) % n;
    const adj = mirrored ? [i, j, n - 1 - i, n - 1 - j] : [i, j];
    const n1 = [left(r.t1)[0] * side, left(r.t1)[1] * side];
    const n2 = [left(next.t0)[0] * side, left(next.t0)[1] * side];
    const c = n1[0] * n2[0] + n1[1] * n2[1];
    if (!reversal && join === 'miter' && c >= 2 / (miter * miter) - 1 && 1 + c > 1e-9) {
      const V = loop.segs[i].p;
      const k = D / (1 + c);
      add(r.b, { k: 'L', tag: 'm' });
      add([V[0] + (n1[0] + n2[0]) * k, V[1] + (n1[1] + n2[1]) * k], { k: 'L', tag: 'm' });
    } else add(r.b, { k: 'L', tag: reversal ? 'c' : 'b', adj });
  }
  const m = verts.length;
  if (m < 2) return null;
  const segs = edges.map((e, k) => (e.k === 'A' ? { k: 'A', p: cp(verts[(k + 1) % m]), b: e.b } : { k: 'L', p: cp(verts[(k + 1) % m]) }));
  return { curve: { closed: true, start: cp(verts[0]), segs }, tags: edges.map((e) => e.tag), adjs: edges.map((e) => e.adj || null) };
}

/**
 * The original segments with their boxes (numbered in the order of the loops). within(q, r, skip) says whether any segment,
 * except the numbered ones in `skip`, passes closer than r to q; crossed(p0, seg, skip) whether any meets seg; nearest(q) the
 * distance to the closest.
 */
function boundaryIndex(loops) {
  const items = [];
  for (const sp of loops) {
    let p0 = sp.start;
    for (const s of sp.segs) {
      items.push({ p0, s, box: segBounds(p0, s), n: items.length });
      p0 = s.p;
    }
  }
  const skipped = (it, skip) => skip !== null && skip !== undefined && skip.includes(it.n);
  return {
    within(q, r, skip = null) {
      for (const it of items) {
        const b = it.box;
        if (q[0] < b[0] - r || q[0] > b[2] + r || q[1] < b[1] - r || q[1] > b[3] + r) continue;
        if (skipped(it, skip)) continue;
        if (segNearest(it.p0, it.s, q).d < r) return true;
      }
      return false;
    },
    crossed(p0, s, skip = null) {
      const box = segBounds(p0, s);
      for (const it of items) {
        const b = it.box;
        if (box[0] > b[2] + 1e-9 || box[2] < b[0] - 1e-9 || box[1] > b[3] + 1e-9 || box[3] < b[1] - 1e-9) continue;
        if (skipped(it, skip)) continue;
        if (segIntersections(p0, s, it.p0, it.s).length) return true;
      }
      return false;
    },
    nearest(q, limit = Infinity) {
      // the distance to the closest segment, or Infinity when none is within `limit` (which prunes the search)
      let best = limit;
      let found = false;
      for (const it of items) {
        const b = it.box;
        if (q[0] < b[0] - best || q[0] > b[2] + best || q[1] < b[1] - best || q[1] > b[3] + best) continue;
        const d = segNearest(it.p0, it.s, q).d;
        if (d <= best) {
          best = d;
          found = true;
        }
      }
      return found ? best : Infinity;
    },
  };
}

/** Cut positions along the raw curve, at its self-intersections and at every vertex: [{ pos, p }] sorted by pos = segment index + parameter. */
function cutPositions(raw, hits) {
  const m = raw.segs.length;
  const starts = [raw.start, ...raw.segs.slice(0, -1).map((s) => s.p)];
  const cuts = [];
  const add = (i, t, p) => {
    if (t >= 1 - 1e-12) {
      i = (i + 1) % m;
      t = 0;
    }
    cuts.push({ i, t, pos: i + t, p: t === 0 ? starts[i] : p });
  };
  for (const h of hits) {
    add(h.i, h.ta, h.p);
    add(h.j, h.tb, h.p);
  }
  // and at every vertex: what a slice is made of changes there (a moved segment, a join, a face), so it is judged piece by piece
  for (let k = 0; k < m; k++) add(k, 0, starts[k]);
  cuts.sort((a, b) => a.pos - b.pos);
  const out = [];
  for (const c of cuts) if (!out.length || c.pos - out[out.length - 1].pos > 1e-10) out.push(c);
  return out;
}

/** The part of segment s (from p0) between parameters ta < tb, as { p0, s }. */
function partOf(p0, s, ta, tb) {
  let seg = s;
  let from = p0;
  let hi = tb;
  if (ta > 0) {
    seg = segSplit(p0, s, ta)[1];
    from = segPoint(p0, s, ta);
    hi = (tb - ta) / (1 - ta);
  }
  if (hi < 1) seg = segSplit(from, seg, hi)[0];
  return { p0: from, s: seg.k === 'L' ? { k: 'L', p: cp(seg.p) } : seg.k === 'A' ? { k: 'A', p: cp(seg.p), b: seg.b } : seg };
}

/** The slices of the raw curve between consecutive cuts: [{ start, end, pieces: [{ p0, s, adj }] }]. */
function slicesOf(raw, adjs, cuts) {
  const m = raw.segs.length;
  const starts = [raw.start, ...raw.segs.slice(0, -1).map((s) => s.p)];
  if (!cuts.length) return [{ start: raw.start, end: raw.start, pieces: raw.segs.map((s, i) => ({ p0: starts[i], s, adj: adjs[i] })) }];
  const out = [];
  for (let k = 0; k < cuts.length; k++) {
    const c0 = cuts[k];
    const c1 = cuts[(k + 1) % cuts.length];
    const pos1 = c1.pos > c0.pos + 1e-10 ? c1.pos : c1.pos + m;
    const pieces = [];
    let pos = c0.pos;
    while (pos < pos1 - 1e-12) {
      const i = Math.floor(pos + 1e-12);
      const ta = Math.max(0, pos - i);
      const tb = Math.min(1, pos1 - i);
      if (tb - ta > 1e-12) pieces.push({ ...partOf(starts[i % m], raw.segs[i % m], ta, tb), adj: adjs[i % m] });
      pos = i + 1;
    }
    if (!pieces.length) continue;
    pieces[0].p0 = c0.p;
    pieces[pieces.length - 1].s.p = c1.p;
    out.push({ start: c0.p, end: c1.p, pieces });
  }
  return out;
}

/** Parameters to test along a piece: inner points spaced about 1.5 D apart (at most 40). */
function sampleParams(p0, s, D) {
  const n = Math.min(40, Math.max(1, Math.floor(lengthOf(p0, s) / (1.5 * D))));
  const us = [];
  for (let k = 1; k <= n; k++) us.push(k / (n + 1));
  return us;
}

/**
 * A slice is part of the offset curve when it never meets the original and passes the test for its kind of join. Round: no
 * point of it is closer than D to the original (its end points included). Miter and bevel: `body.contains(q)` tells whether
 * a point is in the area the offset makes, and the slice must have that area on one side of it and not the other.
 */
function sliceKept(slice, D, index, eps, body) {
  for (let k = 0; k < slice.pieces.length; k++) {
    const { p0, s, adj } = slice.pieces[k];
    if (body) {
      for (const u of sampleParams(p0, s, D)) {
        const q = segPoint(p0, s, u);
        const t = segTangentDir(p0, s, u);
        const a = [q[0] - t[1] * body.delta, q[1] + t[0] * body.delta];
        const b = [q[0] + t[1] * body.delta, q[1] - t[0] * body.delta];
        if (body.contains(a) === body.contains(b)) return false;
      }
    } else {
      if (k === 0 && index.within(p0, D - eps)) return false;
      for (const u of sampleParams(p0, s, D)) if (index.within(segPoint(p0, s, u), D - eps)) return false;
      if (index.within(s.p, D - eps)) return false;
    }
    if (index.crossed(p0, s, adj)) return false;
  }
  return true;
}

/**
 * Joins kept slices end to start into closed loops (subpaths); null when a chain cannot be closed. The end of a slice and the
 * start of the one that goes on share their point to the last digit (both come from the same cut), so a start within `exact`
 * (a hundredth of eps) of the end is THE next slice, and a chain that comes back to its first point within `exact` is closed;
 * only when nothing is that close does eps count, for a cut that was merged into a neighbour. Looking at eps first mistook the
 * far end of a tiny loop (a corner that turns by a hair overshoots by less than eps) for the way home.
 */
function stitch(slices, eps) {
  const exact = 1e-2 * eps;
  // slices are found by their start point in a hash of cells four eps wide (a point within eps is in a neighbouring cell)
  const cell = Math.max(4 * eps, 1e-12);
  const cellOf = (v) => Math.floor(v / cell);
  const buckets = new Map();
  slices.forEach((sl, j) => {
    const key = `${cellOf(sl.start[0])},${cellOf(sl.start[1])}`;
    const list = buckets.get(key);
    if (list) list.push(j);
    else buckets.set(key, [j]);
  });
  const used = slices.map(() => false);
  const next = (end, within) => {
    let best = -1;
    let bd = Infinity;
    const cx = cellOf(end[0]);
    const cy = cellOf(end[1]);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (const j of list) {
          if (used[j]) continue;
          const d = Math.hypot(slices[j].start[0] - end[0], slices[j].start[1] - end[1]);
          if (d <= within && d < bd) {
            bd = d;
            best = j;
          }
        }
      }
    }
    return best;
  };
  const loops = [];
  for (let k = 0; k < slices.length; k++) {
    if (used[k]) continue;
    used[k] = true;
    const chain = [slices[k]];
    let end = slices[k].end;
    for (;;) {
      const home = Math.hypot(end[0] - slices[k].start[0], end[1] - slices[k].start[1]);
      if (home <= exact) break;
      let best = next(end, exact);
      if (best < 0) {
        if (home <= eps) break;
        best = next(end, eps);
        if (best < 0) return null;
      }
      used[best] = true;
      chain.push(slices[best]);
      end = slices[best].end;
    }
    const segs = chain.flatMap((sl) => sl.pieces.map((pc) => pc.s));
    segs[segs.length - 1] = { ...segs[segs.length - 1], p: cp(slices[k].start) };
    loops.push({ closed: true, start: cp(slices[k].start), segs });
  }
  return loops;
}

/** A loop of segments (the last one ends at the start) closed exactly on `at`; copies the segments. */
function loopThrough(at, segs) {
  const out = segs.map((s) => ({ ...s }));
  out[out.length - 1].p = cp(at);
  return { closed: true, start: cp(at), segs: out };
}

/** The loop without the segments whose end points lie within eps of each other (cuts leave pieces a trillionth of an inch long). */
function dropShort(loop, eps) {
  const segs = [];
  let prev = loop.start;
  for (const s of loop.segs) {
    if (Math.hypot(s.p[0] - prev[0], s.p[1] - prev[1]) <= eps) continue;
    segs.push(s);
    prev = s.p;
  }
  return segs.length >= 2 ? loopThrough(loop.start, segs) : loop;
}

/**
 * The pieces of a closed loop between two positions along it (position k + t is parameter t of segment k; a run may go on past
 * the last segment into the first again): [{ p0, s }].
 */
function runAlong(loop, starts, a, b) {
  const m = loop.segs.length;
  const out = [];
  let pos = a;
  while (pos < b - 1e-12) {
    const i = Math.floor(pos + 1e-12);
    const ta = Math.max(0, pos - i);
    const tb = Math.min(1, b - i);
    if (tb - ta > 1e-12) out.push(partOf(starts[i % m], loop.segs[i % m], ta, tb));
    pos = i + 1;
  }
  return out;
}

/** How many segments further along a crossing is looked for when a loop is cleaned of tiny crossings. */
const NEAR = 8;

/**
 * The tiny crossings an offset leaves at nearly straight corners. Where two moved edges meet at a turn of a few thousandths of a
 * radian, the part of each that runs past the other is closer to the old outline than D by less than the tolerance of the
 * validity tests, so those overshoots are kept: the new outline goes past the crossing, steps back along the short connector and
 * crosses itself, in a loop a few ten-thousandths of an inch across. A loop of an offset that crosses itself is never right, so
 * every crossing between segments a few places apart (such a loop is only a few segments long) whose small side encloses less
 * than `micro` square inches is cut out: the outline is trimmed at the crossing and the loop between is dropped (it cannot be
 * seen, and a thousand of them would be thousands of useless segments in a DXF). Neighbouring segments only share their vertex.
 */
function despike(loop, micro) {
  let cur = loop;
  for (let pass = 0; pass < 24 && cur.segs.length >= 4; pass++) {
    const m = cur.segs.length;
    const starts = [cur.start, ...cur.segs.slice(0, -1).map((s) => s.p)];
    const boxes = cur.segs.map((s, k) => segBounds(starts[k], s));
    const found = [];
    for (let i = 0; i < m; i++) {
      for (let gap = 2; gap <= Math.min(NEAR, m - 2); gap++) {
        const j = (i + gap) % m;
        const bi = boxes[i];
        const bj = boxes[j];
        if (bi[2] < bj[0] || bj[2] < bi[0] || bi[3] < bj[1] || bj[3] < bi[1]) continue;
        for (const h of segIntersections(starts[i], cur.segs[i], starts[j], cur.segs[j])) {
          const a = i + h.ta;
          const b = i + gap + h.tb;
          const run = runAlong(cur, starts, a, b);
          if (run.length && Math.abs(subpathArea(loopThrough(run[0].p0, run.map((x) => x.s)))) <= micro) found.push({ a, b });
        }
      }
    }
    if (!found.length) break;
    found.sort((x, y) => x.a - y.a || x.b - y.b);
    const cuts = [];
    for (const c of found) if (!cuts.length || c.a >= cuts[cuts.length - 1].b - 1e-12) cuts.push(c);
    while (cuts.length > 1 && cuts[cuts.length - 1].b > cuts[0].a + m + 1e-12) cuts.pop(); // the last one runs into the first
    const pieces = [];
    cuts.forEach((c, k) => pieces.push(...runAlong(cur, starts, c.b, k + 1 < cuts.length ? cuts[k + 1].a : cuts[0].a + m)));
    if (pieces.length < 3) break;
    cur = loopThrough(pieces[0].p0, pieces.map((x) => x.s));
  }
  return cur;
}

/**
 * The offset of one closed loop of lines and arcs by o (positive: to the left of its direction) with the given join: the
 * closed loops of the offset curve, running the same way as the loop (so material stays on their left). Null when the
 * stitching failed.
 */
function offsetLoop(loop, o, extent, join, miter, mirrored = false, body = null) {
  const D = Math.abs(o);
  const tiny = 1e-11 * Math.max(1, extent);
  const eps = 1e-8 * Math.max(1, extent);
  const raw = rawCurve(loop, o, tiny, join, miter, mirrored);
  if (!raw) return [];
  const hits = selfIntersections(raw.curve);
  const slices = slicesOf(raw.curve, raw.adjs, cutPositions(raw.curve, hits));
  const index = boundaryIndex([loop]);
  const kept = slices.filter((sl) => sliceKept(sl, D, index, eps, body));
  if (!kept.length) return [];
  const loops = stitch(kept, 1e-7 * Math.max(1, extent));
  if (!loops) return null;
  const micro = Math.max(1e-8, 4e-11 * extent * extent);
  return loops.map((l) => despike(dropShort(mergePieces(l, 1e-9 * Math.max(1, extent)), 1e-9 * Math.max(1, extent)), micro)).filter((l) => Math.abs(subpathArea(l)) >= SLIVER_AREA);
}

/**
 * For miter and bevel joins: the area the offset makes, as { contains(q), delta }. It is made of `pieces` (the strips along
 * the segments and the pieces at the corners, see the pieces way) and of the material itself: `inMaterial(q)` (null for an
 * open path, which has none). A grown shape is its material plus the pieces, a shrunk one its material minus them, the
 * outline of an open path just the pieces. `delta` is how far from a slice the two sides are looked at: far more than the
 * rounding of the coordinates, far less than the overshoot of a false slice at a corner that turns only a little (such a slice
 * lies within a few 1e-7 of the size of the true outline of the body; with a coarser `delta` its two sides fall on different sides
 * of that outline and it is kept, which broke the offset of a 90-sided circle by 0.0005 inch).
 */
function offsetBody(pieces, inMaterial, mode, extent) {
  const items = pieces.map((p) => ({ p, box: subpathBounds(p) }));
  const delta = 1e-9 * Math.max(1, extent);
  const inPieces = (q) => {
    for (const it of items) {
      const b = it.box;
      if (q[0] < b[0] || q[0] > b[2] || q[1] < b[1] || q[1] > b[3]) continue;
      if (subpathWinding(it.p, q) !== 0) return true;
    }
    return false;
  };
  const contains = mode === 'grow' ? (q) => inMaterial(q) || inPieces(q) : mode === 'shrink' ? (q) => inMaterial(q) && !inPieces(q) : inPieces;
  return { contains, delta };
}

/** The loop of an open path doubled back on itself (out along the path and home again): offset to the left it is the outline. */
function doubled(sp) {
  const back = reverseSubpath({ closed: false, start: sp.start, segs: sp.segs });
  return { closed: true, start: cp(sp.start), segs: [...sp.segs.map((s) => ({ ...s })), ...back.segs.map((s) => ({ ...s }))] };
}

// ----------------------------------------------------------------------------------------------------------- checking

/** Points spread over the edges of the loops, about `count` of them: the middle of each edge, or several along a long one. */
function spread(loops, count) {
  const all = [];
  for (const sp of loops) {
    let p0 = sp.start;
    for (const s of sp.segs) {
      all.push([p0, s]);
      p0 = s.p;
    }
  }
  const per = Math.max(1, Math.ceil(count / Math.max(1, all.length)));
  const pts = [];
  for (const [p0, s] of all) for (let k = 0; k < per; k++) pts.push(segPoint(p0, s, (k + 0.5) / per));
  return pts;
}

const windingOf = (loops, q) => loops.reduce((w, sp) => w + subpathWinding(sp, q), 0);
const areaSum = (loops) => loops.reduce((a, l) => a + subpathArea(l), 0);

/**
 * A result is checked against the definition before it is trusted. Round joins: every point of the new outline lies at
 * distance D from the old one (on the right side of it: outside a grown shape, inside a shrunk one) and the old outline keeps
 * at least D from the new one. Miter and bevel joins cut corners by design, so the checks are the ones that stay true: the
 * new outline is on the right side of the old one, no farther from it than the longest miter tip, and the area went the right
 * way. `region` is the old outline (closed loops, or the open paths); `grow` is true for d > 0 on closed shapes, false for
 * erosion, null for open paths.
 */
function offsetHolds(region, result, D, grow, extent, join, miter) {
  const tol = 1e-6 * Math.max(1, extent);
  const old = boundaryIndex(region);
  const round = join === 'round';
  const farthest = round ? D : D * (join === 'miter' ? miter : 1);
  for (const q of spread(result, 240)) {
    const away = old.nearest(q, farthest + 2 * tol);
    if (round ? Math.abs(away - D) > tol : away > farthest + tol) return false;
    if (grow !== null && (round || away > tol)) {
      if ((windingOf(region, q) !== 0) === grow) return false; // grown: outside the old shape; shrunk: inside it
    }
  }
  if (round) {
    const fresh = boundaryIndex(result);
    for (const q of spread(region, 240)) if (fresh.within(q, D - tol)) return false;
  }
  if (grow !== null) {
    const before = areaSum(region);
    const after = areaSum(result);
    if (grow ? after < before - tol * D : after > before + tol * D) return false;
  }
  return true;
}

// ------------------------------------------------------------------------------------------------------------ the call

/** Lines-and-arcs copies of the subpaths, split into closed ones and open ones; nothing but real segments is kept. */
function prepare(subpaths, tol) {
  const closed = [];
  const open = [];
  for (const raw of subpaths || []) {
    if (!raw || !Array.isArray(raw.segs) || !raw.segs.length) continue;
    const sp = subpathToLinesArcs(raw, tol);
    if (!sp.segs.length) continue;
    // an arc this flat is a line: its centre would be millions of inches away
    sp.segs = sp.segs.map((s) => (s.k === 'A' && Math.abs(s.b) < FLAT_BULGE ? { k: 'L', p: s.p } : s));
    // the closed flag decides: an open path that happens to end where it began is still an open path (a band, not a region)
    (sp.closed ? closed : open).push(sp);
  }
  return { closed, open };
}

function extentOf(subpaths) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const sp of subpaths) {
    for (const p of [sp.start, ...sp.segs.map((s) => s.p)]) b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
  }
  const e = Math.max(b[2] - b[0], b[3] - b[1]);
  return Number.isFinite(e) && e > 0 ? e : 1;
}

function checkOptions(d, opts) {
  if (typeof d !== 'number' || !Number.isFinite(d)) throw new RangeError('The offset distance must be a number');
  const join = opts.join === undefined ? 'round' : opts.join;
  if (!JOINS.includes(join)) throw new RangeError(`join must be one of ${JOINS.join(', ')}`);
  const miter = opts.miter === undefined ? 4 : opts.miter;
  if (typeof miter !== 'number' || !Number.isFinite(miter) || miter < 1) throw new RangeError('The miter limit must be a number, 1 or more');
  const tol = opts.tol === undefined ? DEFAULT_TOL : opts.tol;
  if (typeof tol !== 'number' || !(tol > 0)) throw new RangeError('tol must be a number above zero');
  if (opts.engine !== undefined && opts.engine !== 'slices' && opts.engine !== 'pieces') throw new RangeError('engine must be slices or pieces');
  return { join, miter, tol, engine: opts.engine };
}

/** The Pathfinder engine's failure said in terms of offsetting; anything else (a fault in the code) is passed on as it is. */
function offsetError(e) {
  if (e instanceof OffsetError) return e;
  if (e instanceof BooleanError) {
    if (/too many segments/.test(e.message)) return new OffsetError('This outline has too many segments to offset in one step. Simplify it first (fewer anchors), or offset it in parts');
    return new OffsetError('This shape cannot be offset reliably: some of its edges almost touch. Move or reshape it a little and try again');
  }
  return e;
}

/**
 * The closed region of a drawing as canonical loops (outer counter-clockwise, holes clockwise): a single loop that does not
 * cross itself needs no help, anything else goes through the Pathfinder engine.
 */
function regionOfClosed(closed, fillRule) {
  if (closed.length === 1 && selfIntersections(closed[0]).length === 0) {
    const area = subpathArea(closed[0]);
    if (Math.abs(area) < SLIVER_AREA) return [];
    return [area < 0 ? reverseSubpath(closed[0]) : closed[0]];
  }
  return regionOf(closed, fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
}

/** Grows (d > 0) or shrinks (d < 0) the region by slicing and stitching; null when it cannot be done reliably. */
function closedBySlices(region, d, join, miter, extent) {
  const D = Math.abs(d);
  const o = d > 0 ? -D : D; // material is on the left of every loop: grow = move to the right
  const solids = region.filter((l) => subpathArea(l) > 0);
  const holes = region.filter((l) => subpathArea(l) < 0);
  // miter and bevel corners are judged by the area they add or take away
  const bodyFor = (l) => {
    if (join === 'round') return null;
    const pieces = [];
    loopPieces(l, d > 0 ? -1 : 1, D, join, miter, 1e-9 * Math.max(1, extent), pieces);
    const solid = subpathArea(l) > 0;
    return offsetBody(pieces, (q) => (subpathWinding(l, q) !== 0) === solid, d > 0 ? 'grow' : 'shrink', extent);
  };
  const solidOffsets = [];
  for (const l of solids) {
    const r = offsetLoop(l, o, extent, join, miter, false, bodyFor(l));
    if (r === null) return null;
    solidOffsets.push(r);
  }
  const holeOffsets = [];
  for (const l of holes) {
    const r = offsetLoop(l, o, extent, join, miter, false, bodyFor(l));
    if (r === null) return null;
    holeOffsets.push(r.map(reverseSubpath)); // the space that is left (or gained) in the hole, as a positive area
  }
  let result;
  if (!holes.length && solids.length === 1) result = solidOffsets[0];
  else {
    // every hole belongs to the smallest solid that holds it; solid minus its holes, then all united
    const parent = holes.map((h) => {
      const probe = segPoint(h.start, h.segs[0], 0.5);
      let best = -1;
      solids.forEach((s, k) => {
        if (subpathWinding(s, probe) !== 0 && (best < 0 || subpathArea(s) < subpathArea(solids[best]))) best = k;
      });
      return best;
    });
    const terms = [];
    solids.forEach((s, k) => {
      const mine = holeOffsets.filter((_, h) => parent[h] === k).flat();
      if (!solidOffsets[k].length) return;
      terms.push(mine.length ? booleanOp('minusFront', [{ subpaths: solidOffsets[k], fillRule: 'nonzero' }, { subpaths: mine, fillRule: 'nonzero' }]) : solidOffsets[k]);
    });
    const flat = terms.flat();
    result = terms.length > 1 ? booleanOp('unite', [{ subpaths: flat, fillRule: 'nonzero' }]) : flat;
  }
  result = result.filter((l) => Math.abs(subpathArea(l)) >= SLIVER_AREA);
  return offsetHolds(region, result, D, d > 0, extent, join, miter) ? result : null;
}

/** What the pieces way cannot do: strips this thin lie closer to the shape's own edges than the Pathfinder engine can tell apart. */
const piecesCan = (D, extent) => D >= 1e-4 * extent;
const piecesRefusal = () => new OffsetError('This shape cannot be offset reliably at such a small distance. Try a larger distance');

/** The same by pieces (see the top of the file): any join, but it leans on the Pathfinder engine for everything. */
function closedByPieces(region, d, join, miter, extent) {
  const D = Math.abs(d);
  if (!piecesCan(D, extent)) throw piecesRefusal();
  const eps = 1e-9 * Math.max(1, extent);
  const pieces = [];
  for (const loop of region) loopPieces(loop, d > 0 ? -1 : 1, D, join, miter, eps, pieces);
  if (!pieces.length) return region;
  const base = { subpaths: region, fillRule: 'nonzero' };
  const extra = { subpaths: pieces, fillRule: 'nonzero' };
  return d > 0 ? booleanOp('unite', [base, extra]) : booleanOp('minusFront', [base, extra]);
}

/**
 * Do the loops of an outline lie on top of each other? (The band round a path that runs along itself comes out twice.) A point
 * just inside the first edge of each loop is counted: inside the band the loops add up to exactly one.
 */
function stacked(loops, extent) {
  if (loops.length < 2) return false;
  const shift = 1e-6 * Math.max(1, extent);
  return loops.some((l) => {
    const m = segPoint(l.start, l.segs[0], 0.5);
    const t = segTangentDir(l.start, l.segs[0], 0.5);
    return windingOf(loops, [m[0] - t[1] * shift, m[1] + t[0] * shift]) > 1;
  });
}

/** The outline of the band of width 2D round open paths, by slicing or, failing that, by pieces. */
function openOutline(open, D, join, miter, extent, engine, info) {
  if (engine !== 'pieces') {
    const out = [];
    let ok = true;
    for (const sp of open) {
      let r = null;
      try {
        let body = null;
        if (join !== 'round') {
          const pieces = [];
          openPieces(sp, D, join, miter, 1e-9 * Math.max(1, extent), pieces);
          body = offsetBody(pieces, null, 'band', extent);
        }
        r = offsetLoop(doubled(sp), D, extent, join, miter, true, body);
      } catch (e) {
        r = null; // the slicing met something it cannot judge: the pieces below can
      }
      if (r === null) {
        ok = false;
        break;
      }
      // offset to the left of the out-and-back loop the band lies on the right of the curve: turn it so the band is on the left
      out.push(...r.map(reverseSubpath));
    }
    if (ok && offsetHolds(open, out, D, null, extent, join, miter)) {
      info.engine = 'slices';
      return open.length > 1 || stacked(out, extent) ? booleanOp('unite', [{ subpaths: out, fillRule: 'nonzero' }]) : out;
    }
    if (engine === 'slices') throw new OffsetError('The slicing way of offsetting could not do this shape');
  }
  if (!piecesCan(D, extent)) throw piecesRefusal();
  info.engine = 'pieces';
  const pieces = [];
  const eps = 1e-9 * Math.max(1, extent);
  for (const sp of open) openPieces(sp, D, join, miter, eps, pieces);
  return booleanOp('unite', [{ subpaths: pieces, fillRule: 'nonzero' }]);
}

/**
 * Offsets a drawing made of subpaths by d inches.
 * Closed subpaths make a filled region (by `fillRule`; holes are respected): d > 0 grows it outward, d < 0 shrinks it, and
 * "outward" always means away from the filled area, whichever way the subpaths run. Open subpaths give the closed outline
 * of the band of width 2|d| around them.
 * Returns closed subpaths of lines and arcs (outer loops counter-clockwise, holes clockwise; fill rule nonzero), possibly none
 * (the shape vanished) or several (it split in two, or the offset of a ring has two loops).
 * A distance under a ten-millionth of the size of the drawing changes nothing that can be seen: a closed shape comes back
 * as it is, an open path gives nothing.
 */
function offsetShape(subpaths, fillRule, d, opts) {
  const { join, miter, tol, engine } = checkOptions(d, opts);
  const info = opts.info || {};
  const { closed, open } = prepare(subpaths, tol);
  const D = Math.abs(d);
  const extent = extentOf([...closed, ...open]) + D;
  const same = D <= 1e-7 * extent;
  let loops = [];
  try {
    if (closed.length) {
      const region = regionOfClosed(closed, fillRule);
      if (region.length && same) loops = region;
      else if (region.length) {
        let done = null;
        if (engine !== 'pieces') {
          try {
            done = closedBySlices(region, d, join, miter, extent);
          } catch (e) {
            done = null; // the slicing met something it cannot judge: the pieces below can
          }
          if (done) info.engine = 'slices';
          else if (engine === 'slices') throw new OffsetError('The slicing way of offsetting could not do this shape');
        }
        if (!done) {
          done = closedByPieces(region, d, join, miter, extent);
          info.engine = 'pieces';
        }
        loops = done;
      }
    }
    if (open.length && !same) {
      const outline = openOutline(open, D, join, miter, extent, engine, info);
      loops = loops.length ? booleanOp('unite', [{ subpaths: [...loops, ...outline], fillRule: 'nonzero' }]) : outline;
    }
  } catch (e) {
    throw offsetError(e);
  }
  return loops.filter((l) => Math.abs(subpathArea(l)) >= SLIVER_AREA);
}

/**
 * Offsets one subpath by d inches: [Subpath]. A closed subpath grows (d > 0) or shrinks (d < 0) its filled area; an open one
 * gives its outline at distance |d| on both sides. opts: { join: 'round' | 'miter' | 'bevel' (default round), miter: limit for
 * miter joins before they fall back to bevel (default 4, like SVG), tol: how closely cubics are followed by lines and arcs,
 * inches (default 0.0005) }. Returns [] when nothing is left.
 * (opts.engine: 'slices' | 'pieces' forces one of the two ways of working and fails instead of falling back; opts.info, an
 * object, receives { engine } with the way that was used. Both are for tests.)
 */
export function offsetSubpath(sp, d, opts = {}) {
  return offsetShape([sp], 'nonzero', d, opts);
}

/**
 * Offsets a path item ({ subpaths, fillRule }) by d inches: [Subpath], same rules as offsetSubpath. The subpaths of a compound
 * path work together: the holes move the opposite way (so outward stays outward from the filled area) and overlapping results
 * are united.
 */
export function offsetPath(item, d, opts = {}) {
  return offsetShape(item.subpaths, item.fillRule, d, opts);
}
