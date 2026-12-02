// L0 · Intersections between segments and subpaths. Lines and arcs are solved analytically; anything involving a cubic
// is found by recursive subdivision with bounding boxes (down to 1e-9 in), polished with Newton and de-duplicated.
// A hit is { ta, tb, p }: the parameters on each segment (0..1) and the point.
//
// Two segments that follow each other in a path share a vertex, and the solvers cannot be left to decide what that vertex is:
// where they meet smoothly the two curves touch with the same tangent, and every solver then reports a hit a hair away from
// the vertex (a leaf of the subdivision, an arc parameter that rounding has moved by 1e-9), outside any snap in parameter
// units. `adjacentIntersections` decides it by geometry instead, see there.

import { segBounds, segSplit, segPoint, segTangent, segTangentDir, segNearest, segIsPoint } from './seg.js';
import { arcInfo, arcParamAt, wrapAngle, LINE_BULGE } from './arc.js';

const EPS_T = 1e-10; // parameter slack for analytic hits
const SIZE_EPS = 1e-9; // box size (inches) where the subdivision stops
const TOL_JOIN = 5e-7; // hits closer than this (chained) are one hit

const isFlatArc = (s) => s.k === 'A' && !(Math.abs(s.b) >= LINE_BULGE);
const kindOf = (s) => (isFlatArc(s) ? 'L' : s.k);
const lenTol = (r) => 1e-9 * Math.max(1, r);

function clampT(t) {
  if (t < -EPS_T || t > 1 + EPS_T || Number.isNaN(t)) return NaN;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
function snapT(t) {
  if (t < 1e-10) return 0;
  if (t > 1 - 1e-10) return 1;
  return t;
}

// ---------------------------------------------------------------------------------------------------------------
// line / line

function lineLine(a0, a1, b0, b1) {
  const dax = a1[0] - a0[0];
  const day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0];
  const dby = b1[1] - b0[1];
  const la = Math.hypot(dax, day);
  const lb = Math.hypot(dbx, dby);
  const den = dax * dby - day * dbx;
  const ex = b0[0] - a0[0];
  const ey = b0[1] - a0[1];
  if (Math.abs(den) <= 1e-12 * la * lb) {
    // parallel: overlap only when collinear
    const off = Math.abs(ex * day - ey * dax) / la;
    if (off > 1e-9) return [];
    const la2 = la * la;
    const u0 = (ex * dax + ey * day) / la2;
    const u1 = ((b1[0] - a0[0]) * dax + (b1[1] - a0[1]) * day) / la2;
    const lo = Math.max(0, Math.min(u0, u1));
    const hi = Math.min(1, Math.max(u0, u1));
    if (lo > hi + EPS_T) return [];
    const out = [];
    for (const u of lo >= hi - EPS_T ? [(lo + hi) / 2] : [lo, hi]) {
      const px = a0[0] + dax * u;
      const py = a0[1] + day * u;
      const v = ((px - b0[0]) * dbx + (py - b0[1]) * dby) / (lb * lb);
      const tb = clampT(v);
      if (!Number.isNaN(tb)) out.push({ ta: clampT(u), tb });
    }
    return out;
  }
  const ta = clampT((ex * dby - ey * dbx) / den);
  const tb = clampT((ex * day - ey * dax) / den);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return [];
  return [{ ta, tb }];
}

// ---------------------------------------------------------------------------------------------------------------
// line / arc

function lineArc(l0, l, a0, arc) {
  const info = arcInfo(a0, arc.p, arc.b);
  if (!info) return lineLine(l0, l.p, a0, arc.p).map((h) => ({ ta: h.ta, tb: h.tb }));
  const dx = l.p[0] - l0[0];
  const dy = l.p[1] - l0[1];
  const L2 = dx * dx + dy * dy;
  const fx = l0[0] - info.c[0];
  const fy = l0[1] - info.c[1];
  const u0 = -(dx * fx + dy * fy) / L2;
  const hx = fx + u0 * dx;
  const hy = fy + u0 * dy;
  const h2 = hx * hx + hy * hy;
  const r = info.r;
  let half;
  if (r * r - h2 < 0) {
    if (Math.sqrt(h2) - r > lenTol(r)) return [];
    half = 0;
  } else half = Math.sqrt(r * r - h2);
  const ll = Math.sqrt(L2);
  const du = half / ll;
  const us = half <= lenTol(r) ? [u0] : [u0 - du, u0 + du];
  const out = [];
  for (const u of us) {
    const ta = clampT(u);
    if (Number.isNaN(ta)) continue;
    const px = l0[0] + dx * u;
    const py = l0[1] + dy * u;
    const ang = Math.atan2(py - info.c[1], px - info.c[0]);
    const tb = arcParamAt(info.a0, info.sweep, ang, 1e-10);
    if (Number.isNaN(tb)) continue;
    out.push({ ta, tb });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// arc / arc

function arcArc(a0, A, b0, B) {
  const ia = arcInfo(a0, A.p, A.b);
  const ib = arcInfo(b0, B.p, B.b);
  if (!ia || !ib) return lineLine(a0, A.p, b0, B.p);
  const D = Math.hypot(ib.c[0] - ia.c[0], ib.c[1] - ia.c[1]);
  const tl = lenTol(Math.max(ia.r, ib.r));
  const out = [];
  const addPoint = (px, py) => {
    const ta = arcParamAt(ia.a0, ia.sweep, Math.atan2(py - ia.c[1], px - ia.c[0]), 1e-10);
    const tb = arcParamAt(ib.a0, ib.sweep, Math.atan2(py - ib.c[1], px - ib.c[0]), 1e-10);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) out.push({ ta, tb });
  };
  if (D <= tl) {
    if (Math.abs(ia.r - ib.r) > tl) return [];
    // the same circle: the overlap is bounded by the end points that lie on the other arc
    for (const q of [a0, A.p]) {
      const tb = arcParamAt(ib.a0, ib.sweep, Math.atan2(q[1] - ib.c[1], q[0] - ib.c[0]), 1e-10);
      if (!Number.isNaN(tb)) out.push({ ta: q === a0 ? 0 : 1, tb });
    }
    for (const q of [b0, B.p]) {
      const ta = arcParamAt(ia.a0, ia.sweep, Math.atan2(q[1] - ia.c[1], q[0] - ia.c[0]), 1e-10);
      if (!Number.isNaN(ta)) out.push({ ta, tb: q === b0 ? 0 : 1 });
    }
    return out;
  }
  if (D > ia.r + ib.r + tl || D < Math.abs(ia.r - ib.r) - tl) return [];
  const aa = (ia.r * ia.r - ib.r * ib.r + D * D) / (2 * D);
  const ux = (ib.c[0] - ia.c[0]) / D;
  const uy = (ib.c[1] - ia.c[1]) / D;
  const mx = ia.c[0] + ux * aa;
  const my = ia.c[1] + uy * aa;
  const h2 = ia.r * ia.r - aa * aa;
  let h;
  if (h2 < 0) {
    const tangent = Math.abs(D - (ia.r + ib.r)) <= tl || Math.abs(D - Math.abs(ia.r - ib.r)) <= tl;
    if (!tangent) return [];
    h = 0;
  } else h = Math.sqrt(h2);
  if (h <= tl) addPoint(mx, my);
  else {
    addPoint(mx - uy * h, my + ux * h);
    addPoint(mx + uy * h, my - ux * h);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// generic: subdivision (anything with a cubic)

function boxOfSeg(p0, s) {
  if (s.k === 'C') {
    return [
      Math.min(p0[0], s.c1[0], s.c2[0], s.p[0]),
      Math.min(p0[1], s.c1[1], s.c2[1], s.p[1]),
      Math.max(p0[0], s.c1[0], s.c2[0], s.p[0]),
      Math.max(p0[1], s.c1[1], s.c2[1], s.p[1]),
    ];
  }
  return segBounds(p0, s);
}

const piece = (p0, seg, t0, t1) => ({ p0, seg, t0, t1, box: boxOfSeg(p0, seg) });

function splitPiece(P) {
  const [s1, s2] = segSplit(P.p0, P.seg, 0.5);
  const tm = (P.t0 + P.t1) / 2;
  return [piece(P.p0, s1, P.t0, tm), piece(s1.p, s2, tm, P.t1)];
}

const boxSize = (b) => Math.max(b[2] - b[0], b[3] - b[1]);
const boxesOverlap = (a, b) => a[0] <= b[2] + 1e-12 && b[0] <= a[2] + 1e-12 && a[1] <= b[3] + 1e-12 && b[1] <= a[3] + 1e-12;

function isFlatPiece(P) {
  const s = P.seg;
  if (s.k === 'L') return true;
  if (s.k === 'A') return Math.abs(s.b) <= 2e-4;
  const dx = s.p[0] - P.p0[0];
  const dy = s.p[1] - P.p0[1];
  const l = Math.hypot(dx, dy);
  if (!(l > 1e-9)) return false;
  const d1 = Math.abs((s.c1[0] - P.p0[0]) * dy - (s.c1[1] - P.p0[1]) * dx) / l;
  const d2 = Math.abs((s.c2[0] - P.p0[0]) * dy - (s.c2[1] - P.p0[1]) * dx) / l;
  return Math.max(d1, d2) <= 1e-4 * l;
}

/** Newton on Pa(ta) - Pb(tb) = 0 in the global parameters; returns { ta, tb, res } or null. */
function polish(p0a, a, p0b, b, ta, tb) {
  let best = null;
  for (let it = 0; it < 12; it++) {
    const pa = segPoint(p0a, a, ta);
    const pb = segPoint(p0b, b, tb);
    const rx = pa[0] - pb[0];
    const ry = pa[1] - pb[1];
    const res = Math.hypot(rx, ry);
    if (!best || res < best.res) best = { ta, tb, res };
    if (res < 1e-13) break;
    const da = segTangent(p0a, a, ta);
    const db = segTangent(p0b, b, tb);
    const det = -da[0] * db[1] + da[1] * db[0]; // J = [da, -db]
    if (!(Math.abs(det) > 1e-18)) break;
    const dta = (-rx * -db[1] - -db[0] * -ry) / det;
    const dtb = (da[0] * -ry - da[1] * -rx) / det;
    ta += dta;
    tb += dtb;
    if (!(ta > -0.01 && ta < 1.01 && tb > -0.01 && tb < 1.01)) break;
  }
  return best;
}

function genericIntersections(p0a, a, p0b, b) {
  const hits = [];
  let budget = 40000;
  const A0 = piece(p0a, a, 0, 1);
  const B0 = piece(p0b, b, 0, 1);

  const record = (ta, tb) => {
    const cta = clampT(ta);
    const ctb = clampT(tb);
    if (Number.isNaN(cta) || Number.isNaN(ctb)) return false;
    hits.push({ ta: cta, tb: ctb });
    return true;
  };

  const rec = (A, B) => {
    if (budget-- <= 0) return;
    if (!boxesOverlap(A.box, B.box)) return;
    const sa = boxSize(A.box);
    const sb = boxSize(B.box);
    if (sa < SIZE_EPS && sb < SIZE_EPS) {
      record((A.t0 + A.t1) / 2, (B.t0 + B.t1) / 2);
      return;
    }
    if (isFlatPiece(A) && isFlatPiece(B)) {
      const dax = A.seg.p[0] - A.p0[0];
      const day = A.seg.p[1] - A.p0[1];
      const dbx = B.seg.p[0] - B.p0[0];
      const dby = B.seg.p[1] - B.p0[1];
      const la = Math.hypot(dax, day);
      const lb = Math.hypot(dbx, dby);
      const den = dax * dby - day * dbx;
      if (la > 0 && lb > 0 && Math.abs(den) >= 0.01 * la * lb) {
        const ex = B.p0[0] - A.p0[0];
        const ey = B.p0[1] - A.p0[1];
        const u = (ex * dby - ey * dbx) / den;
        const v = (ex * day - ey * dax) / den;
        if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) {
          const ta0 = A.t0 + u * (A.t1 - A.t0);
          const tb0 = B.t0 + v * (B.t1 - B.t0);
          const r = polish(p0a, a, p0b, b, ta0, tb0);
          const tolA = (A.t1 - A.t0) * 0.06;
          const tolB = (B.t1 - B.t0) * 0.06;
          if (r && r.res < 1e-10 && r.ta >= A.t0 - tolA && r.ta <= A.t1 + tolA && r.tb >= B.t0 - tolB && r.tb <= B.t1 + tolB) {
            record(r.ta, r.tb);
            return;
          }
        } else return;
      }
    }
    if (sa >= sb) {
      const [a1, a2] = splitPiece(A);
      rec(a1, B);
      rec(a2, B);
    } else {
      const [b1, b2] = splitPiece(B);
      rec(A, b1);
      rec(A, b2);
    }
  };

  // identical cubics (or one reversed): the answer is the end points, not a whole curve of hits
  if (a.k === 'C' && b.k === 'C') {
    const same = (p, q) => p[0] === q[0] && p[1] === q[1];
    if (same(p0a, p0b) && same(a.c1, b.c1) && same(a.c2, b.c2) && same(a.p, b.p)) return [{ ta: 0, tb: 0 }, { ta: 1, tb: 1 }];
    if (same(p0a, b.p) && same(a.c1, b.c2) && same(a.c2, b.c1) && same(a.p, p0b)) return [{ ta: 0, tb: 1 }, { ta: 1, tb: 0 }];
  }
  rec(A0, B0);
  return hits;
}

// ---------------------------------------------------------------------------------------------------------------

/** Chain-merges hits closer than TOL_JOIN, keeping the best (smallest residual) one of each group. */
function dedupe(hits, p0a, a, p0b, b) {
  if (hits.length < 2) return hits;
  const items = hits.map((h) => {
    const pa = segPoint(p0a, a, h.ta);
    const pb = segPoint(p0b, b, h.tb);
    return { ...h, pa, pb, res: Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) };
  });
  items.sort((x, y) => x.ta - y.ta || x.tb - y.tb);
  const groups = [];
  for (const it of items) {
    let placed = false;
    for (const g of groups) {
      const last = g[g.length - 1];
      if (Math.hypot(last.pa[0] - it.pa[0], last.pa[1] - it.pa[1]) <= TOL_JOIN) {
        g.push(it);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([it]);
  }
  return groups.map((g) => g.reduce((best, x) => (x.res < best.res ? x : best), g[0]));
}

/** The solvers' answers for two segments, as they come: [{ ta, tb }] (not snapped, not de-duplicated, in no order). */
function rawHits(p0a, a, p0b, b) {
  const ka = kindOf(a);
  const kb = kindOf(b);
  const pointA = segIsPoint(p0a, a, 1e-12);
  const pointB = segIsPoint(p0b, b, 1e-12);
  if (pointA || pointB) {
    const hits = [];
    if (pointA && pointB) {
      if (Math.hypot(p0a[0] - p0b[0], p0a[1] - p0b[1]) <= 1e-9) hits.push({ ta: 0, tb: 0 });
    } else if (pointA) {
      const n = segNearest(p0b, b, p0a);
      if (n.d <= 1e-9) hits.push({ ta: 0, tb: n.t });
    } else {
      const n = segNearest(p0a, a, p0b);
      if (n.d <= 1e-9) hits.push({ ta: n.t, tb: 0 });
    }
    return hits;
  }
  if (ka === 'L' && kb === 'L') return lineLine(p0a, a.p, p0b, b.p);
  if (ka === 'L' && kb === 'A') return lineArc(p0a, a, p0b, b);
  if (ka === 'A' && kb === 'L') return lineArc(p0b, b, p0a, a).map((h) => ({ ta: h.tb, tb: h.ta }));
  if (ka === 'A' && kb === 'A') return arcArc(p0a, a, p0b, b);
  return genericIntersections(p0a, a, p0b, b);
}

/** Snaps the parameters to the ends, merges hits that are one point, sorts by ta and adds the point: the answer of segIntersections. */
function finishHits(raw, p0a, a, p0b, b) {
  const hits = dedupe(
    raw.map((h) => ({ ta: snapT(h.ta), tb: snapT(h.tb) })),
    p0a,
    a,
    p0b,
    b,
  );
  hits.sort((x, y) => x.ta - y.ta || x.tb - y.tb);
  return hits.map((h) => {
    const pa = segPoint(p0a, a, h.ta);
    const pb = segPoint(p0b, b, h.tb);
    return { ta: h.ta, tb: h.tb, p: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2] };
  });
}

/**
 * All intersections of two segments (each given with its start point): [{ ta, tb, p }] sorted by ta. L/A pairs are
 * solved exactly, pairs involving a cubic by recursive subdivision with bounding boxes down to 1e-9 in, then polished
 * with Newton and de-duplicated. Collinear (or same-circle) overlaps return the two ends of the overlap; tangent
 * touches return one hit. Parameters within 1e-10 of an end are snapped to exactly 0 or 1.
 */
export function segIntersections(p0a, a, p0b, b) {
  return finishHits(rawHits(p0a, a, p0b, b), p0a, a, p0b, b);
}

// ---------------------------------------------------------------------------------------------------------------
// two segments that follow each other

const HALF_PI = Math.PI / 2;
/** A loop smaller than this across, closed by the vertex and a hit, is below what the subdivision can resolve (a few boxes of SIZE_EPS). */
const NEGLIGIBLE = 4 * SIZE_EPS;

/**
 * How far from a joint a segment keeps moving the way d points: the largest x in [0, 1] such that d . velocity > 0 on the part
 * of the segment within parameter distance x of the joint (the segment's end when `atEnd`, else its start). 0 when it does not
 * move that way even at the joint. Exact for lines, for arcs (the tangent turns evenly, so it is an angle test) and for cubics
 * (d . velocity is a quadratic in t: the first root from the joint ends the stretch).
 */
function forwardExtent(p0, s, d, atEnd) {
  if (s.k === 'L' || isFlatArc(s)) return d[0] * (s.p[0] - p0[0]) + d[1] * (s.p[1] - p0[1]) > 0 ? 1 : 0;
  if (s.k === 'A') {
    const th = 4 * Math.atan(s.b);
    const psi = Math.atan2(s.p[1] - p0[1], s.p[0] - p0[0]);
    // the tangent direction at the joint, measured from d; walking away from the joint it turns by `rate` per unit of parameter
    const dev = wrapAngle(psi + (atEnd ? 0.5 : -0.5) * th - Math.atan2(d[1], d[0]));
    if (!(Math.abs(dev) < HALF_PI)) return 0;
    const rate = atEnd ? -th : th;
    return rate === 0 ? 1 : Math.min(1, ((rate > 0 ? HALF_PI : -HALF_PI) - dev) / rate);
  }
  const along = (u, v) => d[0] * (v[0] - u[0]) + d[1] * (v[1] - u[1]);
  const A = along(p0, s.c1);
  const B = along(s.c1, s.c2);
  const C = along(s.c2, s.p);
  // Bernstein coefficients of d . velocity / 3, counted from the joint: q(x) = P0 (1-x)^2 + 2 P1 x (1-x) + P2 x^2
  const [P0, P1, P2] = atEnd ? [C, B, A] : [A, B, C];
  const scale = Math.max(Math.abs(P0), Math.abs(P1), Math.abs(P2));
  if (!(scale > 0)) return 0;
  const qa = P0 - 2 * P1 + P2;
  const qb = 2 * (P1 - P0);
  const qc = P0;
  const roots = [];
  if (Math.abs(qa) <= 1e-14 * scale) {
    if (qb !== 0) roots.push(-qc / qb);
  } else {
    const disc = qb * qb - 4 * qa * qc;
    if (disc >= 0) {
      const sd = Math.sqrt(disc);
      const q = -0.5 * (qb + (qb >= 0 ? sd : -sd));
      roots.push(q / qa);
      if (q !== 0) roots.push(qc / q);
    }
  }
  let x = 1;
  for (const r of roots) if (r > 1e-14 && r < x) x = r;
  const mid = x / 2; // no root lies inside (0, x): the sign here is the sign everywhere on it
  return (qa * mid + qb) * mid + qc > 0 ? x : 0;
}

/**
 * What is known about two segments a (ending at V) and b (starting at V) near V, from their directions alone: a box
 * { s0, u1 } of parameters, ta in [s0, 1] and tb in [0, u1], inside which the two segments have no point in common but V, or
 * null when no such box is found (a segment of no length, or a cusp: b leaves V the way a came). Proof: let d be the bisector of
 * the direction a arrives with and the direction b leaves with; both turn less than a right angle away from d inside the box, so
 * a keeps moving along d (every point of a before V lies behind V as seen along d) and b does too (every point after V lies
 * ahead of it): the two cannot meet anywhere but V. For two curves that meet smoothly this covers all of both.
 */
function jointBox(p0a, a, p0b, b) {
  const t1 = segTangentDir(p0a, a, 1);
  const t2 = segTangentDir(p0b, b, 0);
  if (!(t1[0] || t1[1]) || !(t2[0] || t2[1])) return null;
  const sx = t1[0] + t2[0];
  const sy = t1[1] + t2[1];
  const sl = Math.hypot(sx, sy);
  if (!(sl > 1e-9)) return null;
  const d = [sx / sl, sy / sl];
  const xa = forwardExtent(p0a, a, d, true);
  const xb = forwardExtent(p0b, b, d, false);
  if (!(xa > 0) || !(xb > 0)) return null;
  // (a stretch ended by a root is cut a little short: the root is only known to rounding)
  return { s0: xa >= 1 ? 0 : 1 - 0.99 * xa, u1: xb >= 1 ? 1 : 0.99 * xb };
}

/** True when the loop that the vertex V and the hit h close (a from ta on, b up to tb) is too small to have been resolved. */
function negligibleLoop(p0a, a, p0b, b, h) {
  const from = segPoint(p0a, a, h.ta);
  const tail = h.ta < 1 ? segSplit(p0a, a, h.ta)[1] : null;
  const head = h.tb > 0 ? segSplit(p0b, b, h.tb)[0] : null;
  const small = (box) => box[2] - box[0] <= NEGLIGIBLE && box[3] - box[1] <= NEGLIGIBLE;
  return (tail === null || small(segBounds(from, tail))) && (head === null || small(segBounds(p0b, head)));
}

/**
 * Intersections of two segments that follow each other in a path, other than the vertex they share: a (from p0a) ends where b
 * (from p0b, which is a.p unless zero-length segments sit between the two) starts. The answer is [{ ta, tb, p }] sorted by ta,
 * parameters and points as in segIntersections, and never contains the shared vertex. `closing` says that b also ends where a
 * starts (the two segments are all of a closed subpath), so that vertex is not a crossing either.
 *
 * Why this is not just segIntersections minus the hit at ta = 1, tb = 0: where the segments meet smoothly (and the end of a
 * circle drawn as four cubics is the same thing as a line followed by an arc that is tangent to within rounding) the solvers
 * report the vertex as a hit a hair beside it, in parameters a snap of 1e-10 does not catch, and a snap wide enough to catch it
 * for the longest segment would swallow crossings on the shortest. The vertex is decided by the segments' own directions
 * instead (see jointBox): the part of each segment near the vertex that provably cannot meet the other is dropped from the
 * answer, whatever the solver made of it, and every other hit is kept, so a loop that closes near the vertex, a segment
 * that doubles back over the other (a cusp: the overlap is reported by its far end) or crosses it just beyond the vertex is
 * found at any distance the subdivision can tell from the vertex. Only a loop closed by the vertex and a hit that is smaller than
 * a few billionths of an inch across (the resolution of the subdivision) is not reported.
 */
export function adjacentIntersections(p0a, a, b, closing = false, p0b = a.p) {
  const box = jointBox(p0a, a, p0b, b);
  const back = closing ? jointBox(p0b, b, p0a, a) : null; // the other joint: b's end with a's start, as (tb, ta)
  if (box && box.s0 === 0 && box.u1 === 1 && (!closing || (back && back.s0 === 0 && back.u1 === 1))) return []; // no point but the vertex/vertices is common
  const pointA = segIsPoint(p0a, a, 1e-12);
  const pointB = segIsPoint(p0b, b, 1e-12);
  const raw = rawHits(p0a, a, p0b, b).filter((h) => {
    if (box && h.ta >= box.s0 && h.tb <= box.u1) return false;
    if (back && h.ta <= back.u1 && h.tb >= back.s0) return false;
    const ta = snapT(h.ta);
    const tb = snapT(h.tb);
    if ((ta === 1 || pointA) && (tb === 0 || pointB)) return false; // the vertex, where no box was found
    if (closing && (ta === 0 || pointA) && (tb === 1 || pointB)) return false;
    return true;
  });
  return finishHits(raw, p0a, a, p0b, b).filter((h) => !negligibleLoop(p0a, a, p0b, b, h));
}

// ---------------------------------------------------------------------------------------------------------------
// cubic loop

/**
 * Self-intersection of one cubic (a loop): [{ t1, t2, p }] with 0 <= t1 < t2 <= 1 where the curve crosses itself
 * (closed form from P(t1) = P(t2); at most one). Empty for a loop-free cubic.
 */
export function cubicSelfIntersection(p0, c) {
  const k = [[], [], []]; // t^3, t^2, t^1 coefficients per axis
  for (let i = 0; i < 2; i++) {
    k[0][i] = c.p[i] - 3 * c.c2[i] + 3 * c.c1[i] - p0[i];
    k[1][i] = 3 * (c.c2[i] - 2 * c.c1[i] + p0[i]);
    k[2][i] = 3 * (c.c1[i] - p0[i]);
  }
  const [a, b, cc] = k;
  const det = a[0] * b[1] - b[0] * a[1];
  const scale = Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1]);
  if (!(Math.abs(det) > 1e-12 * scale) || !(scale > 0)) return [];
  const u = (-cc[0] * b[1] + b[0] * cc[1]) / det;
  const s = (-a[0] * cc[1] + cc[0] * a[1]) / det;
  const disc = 4 * u - 3 * s * s;
  if (!(disc > 0)) return [];
  const sd = Math.sqrt(disc);
  const t1 = (s - sd) / 2;
  const t2 = (s + sd) / 2;
  if (t1 < -1e-12 || t2 > 1 + 1e-12 || t2 - t1 < 1e-9) return [];
  const a1 = Math.max(0, t1);
  const b1 = Math.min(1, t2);
  const pa = segPoint(p0, c, a1);
  const pb = segPoint(p0, c, b1);
  return [{ t1: a1, t2: b1, p: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2] }];
}

// ---------------------------------------------------------------------------------------------------------------
// subpaths

/** Moves a hit at the end of a segment onto the start of the next one (vertex hits are reported once). */
function canon(sp, i, t) {
  const n = sp.segs.length;
  if (t >= 1 - 1e-10) {
    if (i + 1 < n) return [i + 1, 0];
    if (sp.closed) return [0, 0];
    return [i, 1];
  }
  return [i, t];
}

const segStartOf = (sp, i) => (i === 0 ? sp.start : sp.segs[i - 1].p);

function padBox(b, e = 1e-9) {
  return [b[0] - e, b[1] - e, b[2] + e, b[3] + e];
}

/**
 * Intersections between two subpaths: [{ i, j, ta, tb, p }], i = segment of spA, j = segment of spB, ta / tb the
 * parameters on them. A hit exactly on a vertex is reported once, on the segment that starts there (ta = 0), except
 * at the end of an open subpath (ta = 1). Sorted by (i, ta, j, tb).
 */
export function subpathIntersections(spA, spB) {
  const out = [];
  const boxA = spA.segs.map((s, i) => padBox(segBounds(segStartOf(spA, i), s)));
  const boxB = spB.segs.map((s, j) => padBox(segBounds(segStartOf(spB, j), s)));
  for (let i = 0; i < spA.segs.length; i++) {
    for (let j = 0; j < spB.segs.length; j++) {
      if (!boxesOverlap(boxA[i], boxB[j])) continue;
      for (const h of segIntersections(segStartOf(spA, i), spA.segs[i], segStartOf(spB, j), spB.segs[j])) {
        const [ci, cta] = canon(spA, i, h.ta);
        const [cj, ctb] = canon(spB, j, h.tb);
        out.push({ i: ci, j: cj, ta: cta, tb: ctb, p: h.p });
      }
    }
  }
  return uniqueHits(out);
}

function uniqueHits(list) {
  list.sort((x, y) => x.i - y.i || x.ta - y.ta || x.j - y.j || x.tb - y.tb);
  const res = [];
  for (const h of list) {
    const dup = res.some((g) => g.i === h.i && g.j === h.j && Math.abs(g.ta - h.ta) < 1e-9 && Math.abs(g.tb - h.tb) < 1e-9);
    if (!dup) res.push(h);
  }
  return res;
}

/**
 * Self-intersections of one subpath: [{ i, j, ta, tb, p }] with segment i at ta and segment j at tb (i <= j; i = j for
 * a loop inside one cubic). The shared vertex of two neighbouring segments is not a crossing, however smoothly they meet, and
 * a duplicated vertex (a zero-length segment between them) does not make two neighbours strangers (see adjacentIntersections);
 * vertex hits are reported once (see subpathIntersections).
 */
export function selfIntersections(sp) {
  const n = sp.segs.length;
  const out = [];
  const boxes = sp.segs.map((s, i) => padBox(segBounds(segStartOf(sp, i), s)));
  const point = sp.segs.map((s, i) => segIsPoint(segStartOf(sp, i), s, 1e-12)); // a segment of no length: a duplicated vertex
  let firstLive = n; // first and last segment that has a length
  let lastLive = -1;
  for (let i = 0; i < n; i++) {
    if (point[i]) continue;
    if (firstLive === n) firstLive = i;
    lastLive = i;
  }
  for (let i = 0; i < n; i++) {
    const si = sp.segs[i];
    if (si.k === 'C') {
      for (const h of cubicSelfIntersection(segStartOf(sp, i), si)) {
        const [c1i, c1t] = canon(sp, i, h.t1);
        const [c2i, c2t] = canon(sp, i, h.t2);
        if (c1i === c2i && Math.abs(c1t - c2t) < 1e-9) continue;
        const [pi, pt, qi, qt] = c1i < c2i || (c1i === c2i && c1t <= c2t) ? [c1i, c1t, c2i, c2t] : [c2i, c2t, c1i, c1t];
        out.push({ i: pi, j: qi, ta: pt, tb: qt, p: h.p });
      }
    }
    let follows = true; // only zero-length segments between i and j: j follows i
    for (let j = i + 1; j < n; j++) {
      if (j > i + 1) follows = follows && point[j - 1];
      if (!boxesOverlap(boxes[i], boxes[j])) continue;
      const precedes = sp.closed && i <= firstLive && j >= lastLive; // likewise round the end of the subpath: i follows j
      let hits;
      if (follows) hits = adjacentIntersections(segStartOf(sp, i), si, sp.segs[j], precedes, segStartOf(sp, j));
      else if (precedes) {
        // the last segment and the first meet at the start of the subpath
        hits = adjacentIntersections(segStartOf(sp, j), sp.segs[j], si, false, segStartOf(sp, i)).map((h) => ({ ta: h.tb, tb: h.ta, p: h.p }));
        hits.sort((x, y) => x.ta - y.ta || x.tb - y.tb);
      } else hits = segIntersections(segStartOf(sp, i), si, segStartOf(sp, j), sp.segs[j]);
      for (const h of hits) {
        const [ci, cta] = canon(sp, i, h.ta);
        const [cj, ctb] = canon(sp, j, h.tb);
        if (ci === cj && Math.abs(cta - ctb) < 1e-9) continue; // the shared vertex
        const flip = ci > cj || (ci === cj && cta > ctb);
        out.push(flip ? { i: cj, j: ci, ta: ctb, tb: cta, p: h.p } : { i: ci, j: cj, ta: cta, tb: ctb, p: h.p });
      }
    }
  }
  return uniqueHits(out);
}
