// L3 · DXF writer. Arcs stay true arcs all the way to the plasma table: a closed ring of arcs on one centre becomes ONE
// CIRCLE, a rounded corner ONE ARC, and a cubic curve is cut into the fewest lines and arcs that stay within `tol` of it
// (biarc fitting, src/core/geom/biarc.js). Never a spline, never a pile of tiny lines.
//
//   exportDXF(doc, { artboardId, profile, tol, gapTol, ids }) -> { text, report }
//
// Coordinates are the document's inches minus the artboard's bottom-left corner (x - ab.x, y - ab.y), Y up, no flip.
// Header: $ACADVER, $INSUNITS 1 (inches), $MEASUREMENT 0, $EXTMIN / $EXTMAX (and the artboard as $LIMMIN / $LIMMAX).
// One DXF layer per visible document layer; hidden layers and hidden items (or items inside hidden groups) are left out.
// Layer names are plain ASCII and unique ignoring case. A R12 file gets names a R12 file may have (31 characters at most,
// letters, digits and $ _ -; a space becomes _), because other DXF programs hold R12 files to that; a R2000 file may have 255.
// Fills, colours and stroke looks are not written.
//
// Profiles (src/data/dxf.json "export.profiles"):
//   lines-arcs  R12 (AC1009) LINE / ARC / CIRCLE. The default: what a plasma post turns into G01 / G02 / G03.
//   polyline    R12 POLYLINE / VERTEX / SEQEND, arcs as bulges, closed flag 1.
//   lwpolyline  R2000 (AC1015) LWPOLYLINE with bulges, with the handles, tables and objects that version needs.
// A whole circle is a CIRCLE in every profile (a hole must stay a hole).
//
// Never throws on a bad document: unusable pieces are skipped and named in report.warnings.

import DXF from '../../data/dxf.json' with { type: 'json' };
import { circleOf, subpathBounds, subpathEnd } from '../geom/path.js';
import { arcInfo } from '../geom/arc.js';
import { segFlatten, segNearest, segPoint } from '../geom/seg.js';
import { subpathToLinesArcs } from '../geom/biarc.js';
import { recognizeArcs } from '../geom/arcfit.js';

const X = DXF.export;
const NL = '\r\n';
const DEG = 180 / Math.PI;

/** The profiles the UI can offer: [{ id, label, version, note }] (from src/data/dxf.json). */
export const DXF_PROFILES = Object.freeze(X.profiles.map((p) => Object.freeze({ ...p })));

/** The defaults of exportDXF (src/data/dxf.json): { profile, tol, gapTol }. */
export const DXF_DEFAULTS = Object.freeze({ profile: X.profile, tol: X.tol, gapTol: X.gapTol });

const PROFILE_IDS = DXF_PROFILES.map((p) => p.id);

// ---------------------------------------------------------------------------------------------------------------
// text helpers

/** A number as plain decimal text (never an exponent), at most `dec` decimals, at least one ("10.0", "0.5"). */
function fnum(x, dec = X.coordDecimals) {
  if (!Number.isFinite(x)) return '0.0';
  // toFixed turns to exponent notation from 1e21 up (and the zero trimming below would then eat the exponent's zeros: "e+100" -> "e+1");
  // a double that large is a whole number, so its digits are exact
  if (Math.abs(x) >= 1e21) return `${BigInt(x)}.0`;
  let s = x.toFixed(dec);
  if (s.includes('.')) s = s.replace(/0+$/, '');
  if (s.endsWith('.')) s += '0';
  else if (!s.includes('.')) s += '.0';
  if (s === '-0.0') s = '0.0';
  return s;
}

/** Angle in radians -> degrees in [0, 360) as text. */
function fdeg(rad) {
  let d = (rad * DEG) % 360;
  if (d < 0) d += 360;
  let s = fnum(d, X.angleDecimals);
  if (Number(s) >= 360) s = '0.0';
  return s;
}

/** Tag writer: each tag is the group code right-aligned in 3 columns, then the value, CR LF. */
function tagWriter() {
  const parts = [];
  const w = {
    t(code, value) {
      parts.push(`${String(code).padStart(3, ' ')}${NL}${value}${NL}`);
      return w;
    },
    n(code, x, dec) {
      return w.t(code, fnum(x, dec));
    },
    text() {
      return parts.join('');
    },
  };
  return w;
}

/**
 * A DXF layer name from a document layer name: plain ASCII (accents lose their marks), none of the characters the format forbids,
 * unique ignoring case. `r12`: the names a R12 file may have (31 characters at most, letters, digits and $ _ -); otherwise a
 * R2000 file's (255 characters at most, spaces allowed).
 */
function layerNames(layers, r12) {
  const max = r12 ? X.maxLayerNameLengthR12 : X.maxLayerNameLength;
  const used = new Set(['0']);
  const out = new Map();
  for (const layer of layers) {
    let base = String(layer.name ?? '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[<>/\\":;?*|=`,]/g, '_')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
    if (r12) base = base.replace(/[^A-Za-z0-9$_-]/g, '_');
    if (!base) base = X.defaultLayerName;
    base = base.slice(0, max);
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) {
      const suffix = `_${k}`;
      name = base.slice(0, max - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    out.set(layer.id, name);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// geometry preparation

const isPt = (p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) < 1e12 && Math.abs(p[1]) < 1e12;
const cp = (p) => [p[0], p[1]];

/** A clean copy of a subpath (no head / tail), or null when it has no usable segment or any bad number. */
function cleanSubpath(sp) {
  if (!sp || typeof sp !== 'object' || !isPt(sp.start) || !Array.isArray(sp.segs) || sp.segs.length === 0) return null;
  const segs = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (!s || !isPt(s.p)) return null;
    if (s.k === 'L') segs.push({ k: 'L', p: cp(s.p) });
    else if (s.k === 'A') {
      if (!Number.isFinite(s.b)) return null;
      // a bulge so large that the circle's numbers overflow (a sweep of 360 degrees over a short chord) cannot be written
      const info = realArc(p0, s);
      if (info && !(Number.isFinite(info.r) && Number.isFinite(info.c[0]) && Number.isFinite(info.c[1]))) return null;
      segs.push(s.b === 0 ? { k: 'L', p: cp(s.p) } : { k: 'A', p: cp(s.p), b: s.b });
    } else if (s.k === 'C') {
      if (!isPt(s.c1) || !isPt(s.c2)) return null;
      segs.push({ k: 'C', c1: cp(s.c1), c2: cp(s.c2), p: cp(s.p) });
    } else return null;
    p0 = s.p;
  }
  return { closed: sp.closed === true, start: cp(sp.start), segs };
}

/**
 * Closes an open subpath whose ends are within gapTol by moving its last end point onto its start (a cubic's last handle
 * moves with it). A single arc that is nearly a whole circle becomes the whole circle. Returns { sp, gap } or null when
 * the ends are too far apart (or nothing sensible can be closed).
 */
function closeByGap(sp, gapTol) {
  const end = subpathEnd(sp);
  const dx = sp.start[0] - end[0];
  const dy = sp.start[1] - end[1];
  const gap = Math.hypot(dx, dy);
  if (!(gap <= gapTol)) return null;
  const segs = sp.segs.map((s) => (s.k === 'L' ? { k: 'L', p: cp(s.p) } : s.k === 'A' ? { k: 'A', p: cp(s.p), b: s.b } : { k: 'C', c1: cp(s.c1), c2: cp(s.c2), p: cp(s.p) }));
  if (segs.length === 1) {
    const s = segs[0];
    if (s.k !== 'A') return null;
    const info = arcInfo(sp.start, s.p, s.b);
    if (!info || Math.abs(info.sweep) <= Math.PI) return null;
    const sign = s.b > 0 ? 1 : -1;
    const mid = [2 * info.c[0] - sp.start[0], 2 * info.c[1] - sp.start[1]];
    return { sp: { closed: true, start: cp(sp.start), segs: [{ k: 'A', p: mid, b: sign }, { k: 'A', p: cp(sp.start), b: sign }] }, gap };
  }
  const last = segs[segs.length - 1];
  if (gap > 0) {
    if (last.k === 'C') last.c2 = [last.c2[0] + dx, last.c2[1] + dy];
    last.p = cp(sp.start);
  }
  return { sp: { closed: true, start: cp(sp.start), segs }, gap };
}

// A piece shorter than the file can write is no piece: coordinates have `coordDecimals` places, so two points closer than twice
// the last place (a slanted piece needs twice) would be written as one point and make a line of no length.
const TINY = 2 * 10 ** -X.coordDecimals;

/**
 * Removes segments shorter than TINY (a repeated point, or a speck): the piece before takes over its end point. A closed subpath
 * keeps ending exactly at its start.
 */
function dropTiny(sp) {
  const segs = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    if (Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]) < TINY) {
      if (segs.length) segs[segs.length - 1] = { ...segs[segs.length - 1], p: cp(s.p) };
      continue;
    }
    segs.push(s);
    p0 = s.p;
  }
  if (sp.closed && segs.length) segs[segs.length - 1] = { ...segs[segs.length - 1], p: cp(sp.start) };
  return { closed: sp.closed, start: cp(sp.start), segs };
}

/** Distance from q to the segment a-b. */
function distToSeg(q, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
}

/**
 * Largest two-sided distance between ONE original cubic (starting at op0) and the lines / arcs `pieces` (starting at fp0)
 * that replaced it. The samples of one side are compared with a moving window of the other (the pieces follow the curve
 * in order), and with everything whenever the window gives a suspicious answer, so the result is never too small.
 */
function pieceDeviation(op0, cubic, fp0, pieces, tol) {
  const curve = [cp(op0), ...segFlatten(op0, cubic, 4e-5)];
  const starts = [fp0];
  for (const s of pieces) starts.push(s.p);
  const np = pieces.length;
  const per = 8;
  let dev = 0;

  // curve -> pieces
  let pj = 0;
  const step = Math.max(1, Math.floor(curve.length / (per * np)));
  const nearestPiece = (q, lo, hi) => {
    let best = Infinity;
    let at = lo;
    for (let j = lo; j <= hi; j++) {
      const d = segNearest(starts[j], pieces[j], q).d;
      if (d < best) {
        best = d;
        at = j;
      }
    }
    return { d: best, j: at };
  };
  const picks = [];
  for (let i = 0; i < curve.length; i += step) picks.push(i);
  if (picks[picks.length - 1] !== curve.length - 1) picks.push(curve.length - 1);
  for (const i of picks) {
    let r = nearestPiece(curve[i], Math.max(0, pj - 1), Math.min(np - 1, pj + 2));
    if (r.d > 0.3 * tol) r = nearestPiece(curve[i], 0, np - 1);
    pj = r.j;
    if (r.d > dev) dev = r.d;
  }

  // pieces -> curve
  const n = curve.length - 1;
  const win = Math.ceil((2 * n) / (per * np)) + 8;
  let ci = 0;
  const nearestVertex = (q, lo, hi) => {
    let best = Infinity;
    let at = lo;
    for (let k = lo; k <= hi; k++) {
      const d = distToSeg(q, curve[k], curve[k + 1]);
      if (d < best) {
        best = d;
        at = k;
      }
    }
    return { d: best, k: at };
  };
  for (let j = 0; j < np; j++) {
    const s = pieces[j];
    const m = s.k === 'L' ? 3 : per;
    for (let u = 1; u <= m; u++) {
      const q = segPoint(starts[j], s, u / (m + 1));
      let r = nearestVertex(q, Math.max(0, ci - 2), Math.min(n - 1, ci + win));
      if (r.d > 0.3 * tol) r = nearestVertex(q, 0, n - 1);
      ci = r.k;
      if (r.d > dev) dev = r.d;
    }
  }
  return dev;
}

/**
 * Walks the original and the fitted subpath together (subpathToLinesArcs keeps the order and ends every replaced cubic
 * exactly at the cubic's end point) and returns the largest deviation of any replaced cubic. NaN when the two cannot be
 * matched up (then the caller reports the tolerance as the bound).
 */
function fitDeviation(orig, fitted, tol) {
  let dev = 0;
  let fi = 0;
  let op0 = orig.start;
  for (const s of orig.segs) {
    if (s.k === 'C') {
      let j = fi;
      while (j < fitted.segs.length && !(fitted.segs[j].p[0] === s.p[0] && fitted.segs[j].p[1] === s.p[1])) j++;
      if (j < fitted.segs.length) {
        const fp0 = fi === 0 ? fitted.start : fitted.segs[fi - 1].p;
        dev = Math.max(dev, pieceDeviation(op0, s, fp0, fitted.segs.slice(fi, j + 1), tol));
        fi = j + 1;
      } else if (Math.hypot(s.p[0] - op0[0], s.p[1] - op0[1]) > 0) return NaN;
    } else if (fi < fitted.segs.length && fitted.segs[fi].p[0] === s.p[0] && fitted.segs[fi].p[1] === s.p[1]) fi++;
    op0 = s.p;
  }
  return dev;
}

/** Largest | distance to circle - r | of sample points of the original (a ring of cubics and arcs: no lines). */
function circleDeviation(orig, c, r) {
  let dev = 0;
  let p0 = orig.start;
  const check = (q) => {
    const d = Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r);
    if (d > dev) dev = d;
  };
  check(p0);
  for (const s of orig.segs) {
    for (let j = 1; j <= 24; j++) check(segPoint(p0, s, j / 24));
    p0 = s.p;
  }
  return dev;
}

const isFullCircle = (sp) => sp.closed && sp.segs.length === 2 && sp.segs.every((s) => s.k === 'A' && Math.abs(Math.abs(s.b) - 1) < 1e-9);

/**
 * One subpath -> an outline: { kind: 'circle', c, r } or { kind: 'contour', sp } (only L and A segments), or null when
 * nothing is left. Updates the report.
 */
function outlineOf(raw, o, rep) {
  let sp = cleanSubpath(raw);
  if (!sp) return null;
  if (!sp.closed) {
    const closed = closeByGap(sp, o.gapTol);
    if (closed) {
      sp = closed.sp;
      if (closed.gap > 1e-9) rep.closedGaps++;
    }
  }
  const cubics = sp.segs.filter((s) => s.k === 'C').length;
  rep.fittedCubics += cubics;
  const circleTol = o.tol * X.circleTolFactor;

  // a ring of cubics (or cubics and arcs) that is one circle within tol: ONE circle, not a pile of arcs
  if (sp.closed && cubics > 0 && sp.segs.every((s) => s.k !== 'L')) {
    const rec = recognizeArcs(sp, o.tol);
    const c = isFullCircle(rec) ? circleOf(rec, circleTol) : null;
    if (c) {
      const dev = circleDeviation(sp, c.c, c.r);
      if (dev <= o.tol) {
        rep.maxDeviation = Math.max(rep.maxDeviation, dev);
        return { kind: 'circle', c: c.c, r: c.r };
      }
    }
  }

  const fittedRaw = subpathToLinesArcs(sp, o.tol);
  if (cubics > 0) {
    const dev = fitDeviation(sp, fittedRaw, o.tol);
    rep.maxDeviation = Math.max(rep.maxDeviation, Number.isNaN(dev) ? o.tol : dev);
  }
  const fitted = dropTiny(fittedRaw);
  if (fitted.segs.length === 0 || (fitted.closed && fitted.segs.length < 2)) return null;
  const c = fitted.closed ? circleOf(fitted, circleTol) : null;
  if (c) return { kind: 'circle', c: c.c, r: c.r };
  return { kind: 'contour', sp: fitted };
}

// ---------------------------------------------------------------------------------------------------------------
// walking the document

/** The visible path items in paint order: [{ item, layer }]. `ids` limits to those items (and everything inside listed groups). */
function visiblePaths(doc, ids) {
  const want = ids ? new Set(ids) : null;
  const out = [];
  const visit = (items, layer, listed) => {
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || typeof it !== 'object' || it.hidden === true) continue;
      const here = !want || listed || want.has(it.id);
      if (it.type === 'group') visit(it.items, layer, here);
      else if (it.type === 'path' && here && Array.isArray(it.subpaths)) out.push({ item: it, layer });
    }
  };
  for (const layer of Array.isArray(doc.layers) ? doc.layers : []) {
    if (layer && layer.visible !== false) visit(layer.items, layer, false);
  }
  return out;
}

function normalizeOptions(opts, warnings) {
  const raw = opts && typeof opts === 'object' ? opts : {};
  let profile = raw.profile ?? X.profile;
  if (!PROFILE_IDS.includes(profile)) {
    warnings.push(`The DXF type "${String(profile)}" is not known; wrote ${X.profile} instead.`);
    profile = X.profile;
  }
  const tol = Number.isFinite(raw.tol) && raw.tol > 0 ? raw.tol : X.tol;
  const gapTol = Number.isFinite(raw.gapTol) && raw.gapTol >= 0 ? raw.gapTol : X.gapTol;
  return { profile, tol, gapTol, artboardId: raw.artboardId, ids: Array.isArray(raw.ids) ? raw.ids : null };
}

// ---------------------------------------------------------------------------------------------------------------
// entities

/** The circle of a segment that is written as a true arc (arcInfo), or null for a line, a degenerate arc and a flat one (sagitta under flatArcSagitta). */
function realArc(p0, s) {
  if (s.k !== 'A') return null;
  const info = arcInfo(p0, s.p, s.b);
  if (!info) return null;
  const sag = (Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]) / 2) * Math.abs(s.b);
  return sag < X.flatArcSagitta ? null : info;
}

const bulgeOf = (p0, s) => (realArc(p0, s) ? s.b : 0);

/** The ARC of a segment as { c, r, start, end } (radians, counter-clockwise from start to end) or null for a line. */
function arcEntity(p0, s) {
  const info = realArc(p0, s);
  if (!info) return null;
  // a clockwise arc is the same curve as the counter-clockwise arc from its end to its start: swap
  return info.sweep > 0 ? { c: info.c, r: info.r, start: info.a0, end: info.a1 } : { c: info.c, r: info.r, start: info.a1, end: info.a0 };
}

/** Writes one entity header: R12 has no handles; R2000 has handle, owner and the AcDbEntity marker. */
function head(w, ctx, type, layer, sub) {
  w.t(0, type);
  if (ctx.r2000) w.t(5, ctx.handle()).t(330, ctx.ownerModel).t(100, 'AcDbEntity');
  w.t(8, layer);
  if (ctx.r2000 && sub) w.t(100, sub);
}

function writeLine(w, ctx, layer, a, b) {
  head(w, ctx, 'LINE', layer, 'AcDbLine');
  w.n(10, a[0] - ctx.ox).n(20, a[1] - ctx.oy).t(30, '0.0').n(11, b[0] - ctx.ox).n(21, b[1] - ctx.oy).t(31, '0.0');
  ctx.rep.entities.LINE++;
}

function writeArc(w, ctx, layer, arc) {
  head(w, ctx, 'ARC', layer, 'AcDbCircle');
  w.n(10, arc.c[0] - ctx.ox).n(20, arc.c[1] - ctx.oy).t(30, '0.0').n(40, arc.r);
  if (ctx.r2000) w.t(100, 'AcDbArc');
  w.t(50, fdeg(arc.start)).t(51, fdeg(arc.end));
  ctx.rep.entities.ARC++;
}

function writeCircle(w, ctx, layer, c, r) {
  head(w, ctx, 'CIRCLE', layer, 'AcDbCircle');
  w.n(10, c[0] - ctx.ox).n(20, c[1] - ctx.oy).t(30, '0.0').n(40, r);
  ctx.rep.entities.CIRCLE++;
}

/** The vertices [{ p, bulge }] of a contour: a closed one has one vertex per segment, an open one has one more. */
function vertices(sp) {
  const out = [];
  let p0 = sp.start;
  for (let i = 0; i < sp.segs.length; i++) {
    const s = sp.segs[i];
    out.push({ p: p0, bulge: bulgeOf(p0, s) });
    p0 = s.p;
  }
  if (!sp.closed) out.push({ p: p0, bulge: 0 });
  return out;
}

function writePolyline(w, ctx, layer, sp) {
  const vs = vertices(sp);
  w.t(0, 'POLYLINE');
  w.t(8, layer).t(66, 1).t(10, '0.0').t(20, '0.0').t(30, '0.0').t(70, sp.closed ? 1 : 0);
  for (const v of vs) {
    w.t(0, 'VERTEX').t(8, layer).n(10, v.p[0] - ctx.ox).n(20, v.p[1] - ctx.oy).t(30, '0.0');
    if (v.bulge !== 0) w.n(42, v.bulge, X.bulgeDecimals);
  }
  w.t(0, 'SEQEND').t(8, layer);
  ctx.rep.entities.POLYLINE++;
}

function writeLwPolyline(w, ctx, layer, sp) {
  const vs = vertices(sp);
  head(w, ctx, 'LWPOLYLINE', layer, 'AcDbPolyline');
  w.t(90, vs.length).t(70, sp.closed ? 1 : 0);
  for (const v of vs) {
    w.n(10, v.p[0] - ctx.ox).n(20, v.p[1] - ctx.oy);
    if (v.bulge !== 0) w.n(42, v.bulge, X.bulgeDecimals);
  }
  ctx.rep.entities.LWPOLYLINE++;
}

function writeContour(w, ctx, layer, sp, profile) {
  if (profile === 'polyline') return writePolyline(w, ctx, layer, sp);
  if (profile === 'lwpolyline') return writeLwPolyline(w, ctx, layer, sp);
  let p0 = sp.start;
  for (const s of sp.segs) {
    const arc = arcEntity(p0, s);
    if (arc) writeArc(w, ctx, layer, arc);
    else writeLine(w, ctx, layer, p0, s.p);
    p0 = s.p;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// file skeletons

function header(w, o, ext, lim, handseed) {
  const r2000 = o.profile === 'lwpolyline';
  w.t(0, 'SECTION').t(2, 'HEADER');
  w.t(9, '$ACADVER').t(1, r2000 ? 'AC1015' : 'AC1009');
  if (r2000) w.t(9, '$DWGCODEPAGE').t(3, 'ANSI_1252');
  w.t(9, '$INSBASE').t(10, '0.0').t(20, '0.0').t(30, '0.0');
  w.t(9, '$EXTMIN').n(10, ext[0]).n(20, ext[1]).t(30, '0.0');
  w.t(9, '$EXTMAX').n(10, ext[2]).n(20, ext[3]).t(30, '0.0');
  w.t(9, '$LIMMIN').t(10, '0.0').t(20, '0.0');
  w.t(9, '$LIMMAX').n(10, lim[0]).n(20, lim[1]);
  if (r2000) w.t(9, '$CLAYER').t(8, '0').t(9, '$CELTYPE').t(6, 'ByLayer').t(9, '$CECOLOR').t(62, 256);
  w.t(9, '$LUNITS').t(70, 2).t(9, '$LUPREC').t(70, 4);
  if (r2000) w.t(9, '$HANDSEED').t(5, handseed.toString(16).toUpperCase()).t(9, '$TILEMODE').t(70, 1);
  w.t(9, '$MEASUREMENT').t(70, X.measurement);
  w.t(9, '$INSUNITS').t(70, X.insunits);
  w.t(0, 'ENDSEC');
}

/** R12 tables: a continuous linetype, the layers, one text style. */
function tablesR12(w, names) {
  w.t(0, 'SECTION').t(2, 'TABLES');
  w.t(0, 'TABLE').t(2, 'LTYPE').t(70, 1);
  w.t(0, 'LTYPE').t(2, 'CONTINUOUS').t(70, 0).t(3, 'Solid line').t(72, 65).t(73, 0).t(40, '0.0');
  w.t(0, 'ENDTAB');
  w.t(0, 'TABLE').t(2, 'LAYER').t(70, names.length);
  for (const n of names) w.t(0, 'LAYER').t(2, n).t(70, 0).t(62, 7).t(6, 'CONTINUOUS');
  w.t(0, 'ENDTAB');
  w.t(0, 'TABLE').t(2, 'STYLE').t(70, 1);
  w.t(0, 'STYLE').t(2, 'STANDARD').t(70, 0).t(40, '0.0').t(41, '1.0').t(50, '0.0').t(71, 0).t(42, '0.2').t(3, 'txt').t(4, '');
  w.t(0, 'ENDTAB');
  w.t(0, 'ENDSEC');
  w.t(0, 'SECTION').t(2, 'BLOCKS').t(0, 'ENDSEC');
}

// fixed handles of the R2000 skeleton (hex); layers and entities are numbered after them
const H = {
  layerTable: '1', ltypeTable: '2', appidTable: '3', dimstyleTable: '4', styleTable: '5', ucsTable: '6', viewTable: '7', vportTable: '8', blockRecordTable: '9',
  rootDict: 'A', groupDict: 'C', layoutDict: 'D', mlineDict: '10', plotSettingsDict: '11', plotStyleDict: '12', placeholder: '13',
  modelRecord: '17', modelBlock: '18', modelEnd: '19', modelLayout: '1A', paperRecord: '1B', paperBlock: '1C', paperEnd: '1D', paperLayout: '1E',
  mlineStyle: '22', vport: '23', ltypeByBlock: '24', ltypeByLayer: '25', ltypeContinuous: '26', layer0: '27', style: '29', appid: '2A', dimstyle: '2B',
};
const FIRST_FREE_HANDLE = 0x40;

function classes(w) {
  w.t(0, 'SECTION').t(2, 'CLASSES');
  for (const [name, cls] of [['ACDBDICTIONARYWDFLT', 'AcDbDictionaryWithDefault'], ['ACDBPLACEHOLDER', 'AcDbPlaceHolder'], ['LAYOUT', 'AcDbLayout']]) {
    w.t(0, 'CLASS').t(1, name).t(2, cls).t(3, 'ObjectDBX Classes').t(90, 0).t(280, 0).t(281, 0);
  }
  w.t(0, 'ENDSEC');
}

function tablesR2000(w, names, handle) {
  const table = (name, h, count, extra) => {
    w.t(0, 'TABLE').t(2, name).t(5, h).t(330, 0).t(100, 'AcDbSymbolTable').t(70, count);
    if (extra) w.t(100, extra);
  };
  const rec = (type, h, owner, sub) => w.t(0, type).t(5, h).t(330, owner).t(100, 'AcDbSymbolTableRecord').t(100, sub);
  w.t(0, 'SECTION').t(2, 'TABLES');

  table('VPORT', H.vportTable, 1);
  rec('VPORT', H.vport, H.vportTable, 'AcDbViewportTableRecord');
  w.t(2, '*Active').t(70, 0).t(10, '0.0').t(20, '0.0').t(11, '1.0').t(21, '1.0').t(12, '0.0').t(22, '0.0').t(13, '0.0').t(23, '0.0').t(14, '0.5').t(24, '0.5').t(15, '0.5').t(25, '0.5');
  w.t(16, '0.0').t(26, '0.0').t(36, '1.0').t(17, '0.0').t(27, '0.0').t(37, '0.0').t(40, '1000.0').t(41, '1.34').t(42, '50.0').t(43, '0.0').t(44, '0.0').t(50, '0.0').t(51, '0.0');
  w.t(71, 0).t(72, 1000).t(73, 1).t(74, 3).t(75, 0).t(76, 0).t(77, 0).t(78, 0).t(281, 0).t(65, 0).t(146, '0.0');
  w.t(0, 'ENDTAB');

  table('LTYPE', H.ltypeTable, 3);
  for (const [h, name] of [[H.ltypeByBlock, 'ByBlock'], [H.ltypeByLayer, 'ByLayer'], [H.ltypeContinuous, 'Continuous']]) {
    rec('LTYPE', h, H.ltypeTable, 'AcDbLinetypeTableRecord');
    w.t(2, name).t(70, 0).t(3, '').t(72, 65).t(73, 0).t(40, '0.0');
  }
  w.t(0, 'ENDTAB');

  table('LAYER', H.layerTable, names.length + 1);
  rec('LAYER', H.layer0, H.layerTable, 'AcDbLayerTableRecord');
  w.t(2, '0').t(70, 0).t(62, 7).t(6, 'Continuous').t(370, -3).t(390, H.placeholder);
  for (const n of names) {
    rec('LAYER', handle(), H.layerTable, 'AcDbLayerTableRecord');
    w.t(2, n).t(70, 0).t(62, 7).t(6, 'Continuous').t(370, -3).t(390, H.placeholder);
  }
  w.t(0, 'ENDTAB');

  table('STYLE', H.styleTable, 1);
  rec('STYLE', H.style, H.styleTable, 'AcDbTextStyleTableRecord');
  w.t(2, 'Standard').t(70, 0).t(40, '0.0').t(41, '1.0').t(50, '0.0').t(71, 0).t(42, '2.5').t(3, 'txt').t(4, '');
  w.t(0, 'ENDTAB');

  table('VIEW', H.viewTable, 0);
  w.t(0, 'ENDTAB');
  table('UCS', H.ucsTable, 0);
  w.t(0, 'ENDTAB');

  table('APPID', H.appidTable, 1);
  rec('APPID', H.appid, H.appidTable, 'AcDbRegAppTableRecord');
  w.t(2, 'ACAD').t(70, 0);
  w.t(0, 'ENDTAB');

  table('DIMSTYLE', H.dimstyleTable, 1, 'AcDbDimStyleTable');
  w.t(0, 'DIMSTYLE').t(105, H.dimstyle).t(330, H.dimstyleTable).t(100, 'AcDbSymbolTableRecord').t(100, 'AcDbDimStyleTableRecord');
  w.t(2, 'Standard').t(70, 0).t(3, '').t(4, '').t(40, '1.0').t(41, '2.5').t(42, '0.625').t(43, '3.75').t(44, '1.25').t(45, '0.0').t(46, '0.0').t(47, '0.0').t(48, '0.0');
  w.t(140, '2.5').t(141, '2.5').t(142, '0.0').t(143, '0.03937007874').t(144, '1.0').t(145, '0.0').t(146, '1.0').t(147, '0.625').t(148, '0.0');
  w.t(71, 0).t(72, 0).t(73, 0).t(74, 0).t(75, 0).t(76, 0).t(77, 1).t(78, 8).t(79, 3).t(170, 0).t(171, 3).t(172, 1).t(173, 0).t(174, 0).t(175, 0).t(176, 0).t(177, 0).t(178, 0);
  w.t(179, 2).t(271, 2).t(272, 2).t(273, 2).t(274, 3).t(275, 0).t(276, 0).t(277, 2).t(278, 44).t(279, 0).t(280, 0).t(281, 0).t(282, 0).t(283, 0).t(284, 8).t(285, 0).t(286, 0);
  w.t(288, 0).t(289, 3).t(371, -2).t(372, -2);
  w.t(0, 'ENDTAB');

  table('BLOCK_RECORD', H.blockRecordTable, 2);
  rec('BLOCK_RECORD', H.modelRecord, H.blockRecordTable, 'AcDbBlockTableRecord');
  w.t(2, '*Model_Space').t(340, H.modelLayout);
  rec('BLOCK_RECORD', H.paperRecord, H.blockRecordTable, 'AcDbBlockTableRecord');
  w.t(2, '*Paper_Space').t(340, H.paperLayout);
  w.t(0, 'ENDTAB');
  w.t(0, 'ENDSEC');

  w.t(0, 'SECTION').t(2, 'BLOCKS');
  for (const [rec_, blk, end, name] of [[H.modelRecord, H.modelBlock, H.modelEnd, '*Model_Space'], [H.paperRecord, H.paperBlock, H.paperEnd, '*Paper_Space']]) {
    w.t(0, 'BLOCK').t(5, blk).t(330, rec_).t(100, 'AcDbEntity').t(8, '0').t(100, 'AcDbBlockBegin').t(2, name).t(70, 0).t(10, '0.0').t(20, '0.0').t(30, '0.0').t(3, name).t(1, '');
    w.t(0, 'ENDBLK').t(5, end).t(330, rec_).t(100, 'AcDbEntity').t(8, '0').t(100, 'AcDbBlockEnd');
  }
  w.t(0, 'ENDSEC');
}

function objectsR2000(w, lim) {
  w.t(0, 'SECTION').t(2, 'OBJECTS');
  w.t(0, 'DICTIONARY').t(5, H.rootDict).t(330, 0).t(100, 'AcDbDictionary').t(281, 1);
  w.t(3, 'ACAD_GROUP').t(350, H.groupDict).t(3, 'ACAD_LAYOUT').t(350, H.layoutDict).t(3, 'ACAD_MLINESTYLE').t(350, H.mlineDict);
  w.t(3, 'ACAD_PLOTSETTINGS').t(350, H.plotSettingsDict).t(3, 'ACAD_PLOTSTYLENAME').t(350, H.plotStyleDict);
  w.t(0, 'DICTIONARY').t(5, H.groupDict).t(330, H.rootDict).t(100, 'AcDbDictionary').t(281, 1);
  w.t(0, 'DICTIONARY').t(5, H.layoutDict).t(330, H.rootDict).t(100, 'AcDbDictionary').t(281, 1).t(3, 'Model').t(350, H.modelLayout).t(3, 'Layout1').t(350, H.paperLayout);
  w.t(0, 'DICTIONARY').t(5, H.mlineDict).t(330, H.rootDict).t(100, 'AcDbDictionary').t(281, 1).t(3, 'Standard').t(350, H.mlineStyle);
  w.t(0, 'DICTIONARY').t(5, H.plotSettingsDict).t(330, H.rootDict).t(100, 'AcDbDictionary').t(281, 1);
  w.t(0, 'ACDBDICTIONARYWDFLT').t(5, H.plotStyleDict).t(330, H.rootDict).t(100, 'AcDbDictionary').t(281, 1).t(3, 'Normal').t(350, H.placeholder).t(100, 'AcDbDictionaryWithDefault').t(340, H.placeholder);
  w.t(0, 'ACDBPLACEHOLDER').t(5, H.placeholder).t(330, H.plotStyleDict);
  w.t(0, 'MLINESTYLE').t(5, H.mlineStyle).t(102, '{ACAD_REACTORS').t(330, H.mlineDict).t(102, '}').t(330, H.mlineDict).t(100, 'AcDbMlineStyle');
  w.t(2, 'Standard').t(70, 0).t(3, '').t(62, 256).t(51, '90.0').t(52, '90.0').t(71, 2).t(49, '0.5').t(62, 256).t(6, 'BYLAYER').t(49, '-0.5').t(62, 256).t(6, 'BYLAYER');
  for (const [h, owner, name, flags, tab] of [[H.modelLayout, H.modelRecord, 'Model', 1024, 0], [H.paperLayout, H.paperRecord, 'Layout1', 0, 1]]) {
    w.t(0, 'LAYOUT').t(5, h).t(330, H.layoutDict).t(100, 'AcDbPlotSettings').t(1, '').t(4, '').t(6, '');
    w.t(40, '0.0').t(41, '0.0').t(42, '0.0').t(43, '0.0').n(44, lim[0] * 25.4).n(45, lim[1] * 25.4).t(46, '0.0').t(47, '0.0').t(48, '0.0').t(49, '0.0');
    w.t(140, '0.0').t(141, '0.0').t(142, '1.0').t(143, '1.0').t(70, flags).t(72, 1).t(73, 0).t(74, 5).t(7, '').t(75, 16).t(76, 0).t(77, 2).t(78, 300).t(147, '1.0').t(148, '0.0').t(149, '0.0');
    w.t(100, 'AcDbLayout').t(1, name).t(70, 1).t(71, tab).t(10, '0.0').t(20, '0.0').n(11, lim[0] * 25.4).n(21, lim[1] * 25.4).t(12, '0.0').t(22, '0.0').t(32, '0.0');
    w.t(14, '1e+20').t(24, '1e+20').t(34, '1e+20').t(15, '-1e+20').t(25, '-1e+20').t(35, '-1e+20').t(146, '0.0').t(13, '0.0').t(23, '0.0').t(33, '0.0');
    w.t(16, '1.0').t(26, '0.0').t(36, '0.0').t(17, '0.0').t(27, '1.0').t(37, '0.0').t(76, 1).t(330, owner);
  }
  w.t(0, 'ENDSEC');
}

// ---------------------------------------------------------------------------------------------------------------

const emptyReport = () => ({
  entities: { LINE: 0, ARC: 0, CIRCLE: 0, POLYLINE: 0, LWPOLYLINE: 0 },
  contours: 0,
  closedContours: 0,
  openContours: 0,
  closedGaps: 0,
  fittedCubics: 0,
  maxDeviation: 0,
  warnings: [],
});

/**
 * Writes the DXF text of a document.
 * @param {object} doc the document
 * @param {{ artboardId?: string, profile?: 'lines-arcs'|'polyline'|'lwpolyline', tol?: number, gapTol?: number, ids?: string[] }} [opts]
 *   artboardId: the artboard whose bottom-left corner is the DXF origin (default: the first); tol: how far curves may stray (inches);
 *   gapTol: open contours whose ends are closer than this are closed; ids: export only these items (and what is inside listed groups).
 * @returns {{ text: string, report: object }} report = { entities: { LINE, ARC, CIRCLE, POLYLINE, LWPOLYLINE }, contours, closedContours,
 *   openContours, closedGaps, fittedCubics, maxDeviation (inches), warnings: [string] }
 */
export function exportDXF(doc, opts = {}) {
  const report = emptyReport();
  const o = normalizeOptions(opts, report.warnings);
  const d = doc && typeof doc === 'object' ? doc : {};
  const boards = Array.isArray(d.artboards) ? d.artboards.filter((a) => a && Number.isFinite(a.x) && Number.isFinite(a.y)) : [];
  let ab = boards.find((a) => a.id === o.artboardId);
  if (!ab) {
    if (o.artboardId !== undefined && boards.length) report.warnings.push(`There is no artboard "${String(o.artboardId)}"; used the first one.`);
    ab = boards[0] || { x: 0, y: 0, w: 0, h: 0 };
  }

  // 1. every visible subpath -> an outline (a circle or a contour of lines and arcs), in paint order
  const outlines = [];
  const usedLayers = new Set();
  for (const { item, layer } of visiblePaths(d, o.ids)) {
    for (const raw of item.subpaths) {
      let out = null;
      let problem = null;
      try {
        out = outlineOf(raw, o, report);
        if (!out && raw && Array.isArray(raw.segs) && raw.segs.length) problem = 'A contour with bad numbers or no length was left out.';
      } catch (err) {
        problem = `A path could not be written: ${(err && err.message ? String(err.message) : 'unknown problem').replace(/[.\s]+$/, '')}.`;
      }
      if (problem) report.warnings.push(problem);
      if (!out) continue;
      out.layerId = layer.id;
      outlines.push(out);
      usedLayers.add(layer.id);
      report.contours++;
      if (out.kind === 'circle' || out.sp.closed) report.closedContours++;
      else report.openContours++;
    }
  }

  // 2. layers
  const allLayers = (Array.isArray(d.layers) ? d.layers : []).filter((l) => l && l.visible !== false);
  const listed = o.ids ? allLayers.filter((l) => usedLayers.has(l.id)) : allLayers;
  const r2000 = o.profile === 'lwpolyline';
  const names = layerNames(listed, !r2000);
  const nameOf = (id) => names.get(id) ?? '0';

  // 3. extents
  let ext = null;
  const grow = (b) => {
    ext = ext ? [Math.min(ext[0], b[0]), Math.min(ext[1], b[1]), Math.max(ext[2], b[2]), Math.max(ext[3], b[3])] : b;
  };
  for (const out of outlines) grow(out.kind === 'circle' ? [out.c[0] - out.r, out.c[1] - out.r, out.c[0] + out.r, out.c[1] + out.r] : subpathBounds(out.sp));
  const extShift = ext ? [ext[0] - ab.x, ext[1] - ab.y, ext[2] - ab.x, ext[3] - ab.y] : [0, 0, 0, 0];
  const lim = [Number.isFinite(ab.w) ? ab.w : 0, Number.isFinite(ab.h) ? ab.h : 0];

  // 4. the file
  let next = FIRST_FREE_HANDLE;
  const handle = () => (next++).toString(16).toUpperCase();
  const w = tagWriter();
  const body = tagWriter();
  const ctx = { rep: report, ox: ab.x, oy: ab.y, r2000, handle, ownerModel: H.modelRecord };

  // R2000 layer handles come before the entities'
  const layerList = [...names.values()];
  const tables = tagWriter();
  if (r2000) tablesR2000(tables, layerList, handle);
  else tablesR12(tables, ['0', ...layerList]);

  body.t(0, 'SECTION').t(2, 'ENTITIES');
  for (const out of outlines) {
    const layer = nameOf(out.layerId);
    if (out.kind === 'circle') writeCircle(body, ctx, layer, out.c, out.r);
    else writeContour(body, ctx, layer, out.sp, o.profile);
  }
  body.t(0, 'ENDSEC');

  header(w, o, extShift, lim, next);
  if (r2000) classes(w);
  const objects = tagWriter();
  if (r2000) objectsR2000(objects, lim);
  const text = w.text() + tables.text() + body.text() + objects.text() + tagWriter().t(0, 'EOF').text();
  return { text, report };
}
