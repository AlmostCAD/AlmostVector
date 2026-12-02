// L3 · DXF reader. Lines, arcs, circles, polylines (with bulges), splines and ellipses come in as paths; ARCs, CIRCLEs and
// bulges stay true arcs (A segments), never cubics. Everything the page cannot draw as lines and arcs is counted into the
// warnings by its DXF name.
//
//   importDXF(text, opts)   -> { items, layers, warnings, bounds, units }
//   openDXFAsDoc(text, opts) -> { doc, warnings, units }       a new document whose artboard covers the drawing (and the DXF origin
//                                                              when that is near it: dxfArtboard)
//
// text may be a string or the raw bytes (Uint8Array / ArrayBuffer). Never throws: a file that cannot be read gives an empty
// result and a plain-words warning. When nothing at all came in (no item) the FIRST warning says why, and openDXFAsDoc answers
// doc null (as parseJdv does) instead of an empty drawing; that is the shape the app's file readers want:
//   app.readers.set('dxf', async (bytes) => openDXFAsDoc(bytes))
//
// Result of importDXF
//   items     path items (id '', no fill, black 1 pt stroke) in document inches, Y up, DXF (0, 0) = document (0, 0).
//             Each carries `layer`, the name of its DXF layer (an extra field the document model ignores).
//   layers    [{ name, color, visible, count }] for the layers that have items: LAYER-table order first. color is '#rrggbb'
//             from the DXF colour index (ACI, index 7, "white or black", reads as black); visible is false for layers that are
//             off or frozen in the file; count = number of items.
//   bounds    [minX, minY, maxX, maxY] of everything imported, or null.
//   units     { code, name, toInches, assumed }: what $INSUNITS said (assumed = the file gave none, inches were used).
//   opts      { units: code or name ('mm', 'inches' ...) to override the file, chainTol: inches (default from dxf.json),
//               maxPieces / maxArrayCells / maxWork: lower the safety limits of dxf.json (they cannot be raised) }.
//
// Reading follows the ASCII group-code pair format (CR LF or LF, padded codes, missing sections, missing EOF). Binary DXF is
// refused with a warning. Entities: LINE, ARC, CIRCLE, LWPOLYLINE, POLYLINE (2-D, and 3-D flattened) with VERTEX, SPLINE,
// ELLIPSE, INSERT (blocks expanded, position / scale / rotation / rows and columns, nested to maxBlockDepth). OCS extrusion
// (0, 0, -1) mirrors an entity as CAD does.
//
// Splines: a non-rational B-spline of degree 1 to 3 becomes exact Bezier segments (knot insertion / blossoming, Boehm 1980;
// Piegl & Tiller, The NURBS Book, ch. 5; ATTRIBUTION.md). Rational or higher degree splines are sampled and refitted with
// fitPoints within splineFitTol (warning). A spline that only has fit points gets the interpolating cubic B-spline CAD
// programs use (chord-length parameters, zero end curvature, Piegl & Tiller ch. 9).
//
// Pieces on one layer whose ends touch within chainTol are chained into one subpath; a chain that returns to its start is
// closed. Where more than two pieces meet, a way that closes the contour wins, else the straightest continuation. Joints are
// snapped to the middle between the two ends.

import DXF from '../../data/dxf.json' with { type: 'json' };
import { reverseSubpath, segStart, subpathBounds, subpathEnd, transformSubpath } from '../geom/path.js';
import { segBounds, segNearest, segTangentDir } from '../geom/seg.js';
import { fitPoints } from '../geom/fit.js';
import { mul, translate } from '../geom/mat.js';
import { createDoc, makePath } from '../doc/model.js';

const CFG = DXF.import;

/** The numbers the reader works with (src/data/dxf.json "import"): { chainTol, splineFitTol, maxBlockDepth, ... }. */
export const DXF_IMPORT_DEFAULTS = Object.freeze({ ...CFG });

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const MIRROR_X = [-1, 0, 0, 1, 0, 0];
const ALIASES = { in: 1, inch: 1, inches: 1, ft: 2, foot: 2, feet: 2, mm: 4, millimeter: 4, millimeters: 4, cm: 5, centimeter: 5, centimeters: 5, m: 6, meter: 6, meters: 6 };
const PLAUSIBLE_NAME = /^(?:[A-Z]|[0-9]+[A-Z])[A-Z0-9_]{1,31}$/; // what an entity name looks like (3DFACE, 3DSOLID begin with a digit); a bare number or anything else is noise in a damaged file
const MAX_COORD = 1e9; // a coordinate beyond this (in the file's own units) is a damaged number, not a drawing
const SILENT = new Set(['VERTEX', 'SEQEND', 'ENDBLK', 'ENDSEC', 'ENDTAB', 'EOF', 'SECTION', 'TABLE', 'BLOCK', 'ATTDEF_END']);

// ---------------------------------------------------------------------------------------------------------------
// small helpers

const num = (s) => {
  const t = String(s).trim();
  return t === '' ? NaN : Number(t);
};
const up = (s) => String(s).trim().toUpperCase();
const hypot = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** 0..3 when `v` (degrees) is a multiple of 90, else -1. */
function quadrant(deg) {
  const q = deg / 90;
  const r = Math.round(q);
  return Math.abs(q - r) < 1e-12 ? ((r % 4) + 4) % 4 : -1;
}
const COS_Q = [1, 0, -1, 0];
const SIN_Q = [0, 1, 0, -1];
/** cos / sin of an angle in degrees, exact on right angles (so a 90 degree ARC ends exactly on the axis). */
const cosd = (a) => {
  const q = quadrant(a);
  return q >= 0 ? COS_Q[q] : Math.cos(a * DEG);
};
const sind = (a) => {
  const q = quadrant(a);
  return q >= 0 ? SIN_Q[q] : Math.sin(a * DEG);
};
/** The same for radians. */
const cosr = (t) => cosd(t / DEG);
const sinr = (t) => sind(t / DEG);

const lineSeg = (p) => ({ k: 'L', p });
/** A segment to p with bulge b: a line when the bulge is nothing. */
const bulgeSeg = (p, b) => (Number.isFinite(b) && Math.abs(b) >= 1e-12 ? { k: 'A', p, b } : lineSeg(p));

/** A whole circle as two half arcs (counter-clockwise from the right-most point). */
const circleSub = (cx, cy, r) => ({ closed: true, start: [cx + r, cy], segs: [{ k: 'A', p: [cx - r, cy], b: 1 }, { k: 'A', p: [cx + r, cy], b: 1 }] });

// ---------------------------------------------------------------------------------------------------------------
// text -> group code pairs

/** The text of the input: strings as they are; bytes decoded as UTF-8, or Windows-1252 when that is not valid UTF-8. */
function textOf(input) {
  if (typeof input === 'string') return input;
  let bytes = null;
  if (input instanceof Uint8Array) bytes = input;
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (input && ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (!bytes) return '';
  // binary DXF starts with "AutoCAD Binary DXF": keep it as latin-1 so the marker is found
  const head = String.fromCharCode(...bytes.subarray(0, 22));
  if (head.startsWith('AutoCAD Binary DXF')) return head;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      let s = '';
      for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 8192)));
      return s;
    }
  }
}

/** { codes, vals, eof, stray }: the group code / value pairs. Blank lines between pairs and 999 comments are skipped. */
function readTags(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const codes = [];
  const vals = [];
  let eof = false;
  let stray = 0;
  let i = 0;
  const n = lines.length;
  while (i < n) {
    const cl = lines[i].trim();
    if (cl === '') {
      i++;
      continue;
    }
    if (!/^[+-]?\d{1,5}$/.test(cl)) {
      stray++;
      i++;
      continue;
    }
    if (i + 1 >= n) break;
    const code = Number(cl);
    i += 2;
    if (code === 999) continue;
    codes.push(code);
    vals.push(lines[i - 1]);
    if (code === 0 && up(lines[i - 1]) === 'EOF') {
      eof = true;
      break;
    }
  }
  return { codes, vals, eof, stray };
}

/** One entity (or table / block record): the tags from a code-0 tag up to the next one. */
class Rec {
  constructor(codes, vals, a, b) {
    this.codes = codes;
    this.vals = vals;
    this.a = a;
    this.b = b;
    this.type = up(vals[a]);
    this.geo = undefined; // memo of the geometry built from this record
  }

  /** First value of `code` as text, or undefined. */
  s(code) {
    for (let i = this.a + 1; i < this.b; i++) if (this.codes[i] === code) return this.vals[i];
    return undefined;
  }

  /** First value of `code` as a finite number, else `dflt`. */
  n(code, dflt = NaN) {
    const s = this.s(code);
    if (s === undefined) return dflt;
    const v = num(s);
    return Number.isFinite(v) ? v : dflt;
  }

  /** Every value of `code`, as numbers, in file order. */
  list(code) {
    const out = [];
    for (let i = this.a + 1; i < this.b; i++) if (this.codes[i] === code) out.push(num(this.vals[i]));
    return out;
  }

  /** Points whose x has group code cx and y has cy, in file order ([x, y], finite only). */
  points(cx, cy) {
    const out = [];
    let cur = null;
    for (let i = this.a + 1; i < this.b; i++) {
      const c = this.codes[i];
      if (c === cx) {
        cur = [num(this.vals[i]), NaN];
        out.push(cur);
      } else if (c === cy && cur && Number.isNaN(cur[1])) cur[1] = num(this.vals[i]);
    }
    return out.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  }
}

/** The records between tag indices from and to. */
function recordsIn(codes, vals, from, to) {
  const out = [];
  let a = -1;
  for (let i = from; i < to; i++) {
    if (codes[i] !== 0) continue;
    if (a >= 0) out.push(new Rec(codes, vals, a, i));
    a = i;
  }
  if (a >= 0) out.push(new Rec(codes, vals, a, to));
  return out;
}

/** { NAME: [from, to] } of the sections (to = the ENDSEC tag, or the end of the data when it is missing), and whether any ended early. */
function sectionsOf(codes, vals) {
  const out = {};
  let cut = false;
  const n = codes.length;
  let i = 0;
  while (i < n) {
    if (codes[i] === 0 && up(vals[i]) === 'SECTION') {
      const name = i + 1 < n && codes[i + 1] === 2 ? up(vals[i + 1]) : '';
      const from = i + 2;
      let j = from;
      while (j < n && !(codes[j] === 0 && (up(vals[j]) === 'ENDSEC' || up(vals[j]) === 'SECTION'))) j++;
      if (j >= n || up(vals[j]) === 'SECTION') cut = true;
      if (!out[name]) out[name] = [from, j];
      i = j < n && up(vals[j]) === 'ENDSEC' ? j + 1 : j;
    } else i++;
  }
  return { sections: out, cut };
}

/** { '$NAME': [{ code, val }] } of the HEADER section. */
function headerOf(codes, vals, range) {
  const out = {};
  if (!range) return out;
  let cur = null;
  for (let i = range[0]; i < range[1]; i++) {
    if (codes[i] === 9) {
      cur = up(vals[i]);
      out[cur] = [];
    } else if (cur) out[cur].push({ code: codes[i], val: vals[i] });
  }
  return out;
}

const hex2 = (v) => (v & 255).toString(16).padStart(2, '0');
const hexOf = (rgb) => `#${hex2(rgb >> 16)}${hex2(rgb >> 8)}${hex2(rgb)}`;

/** A layer colour as '#rrggbb' (white, index 7, reads as black on a white page). */
function layerColor(aci, trueColor) {
  let c = null;
  if (Number.isFinite(trueColor) && trueColor > 0) c = hexOf(trueColor);
  else if (Number.isInteger(aci) && aci > 0 && aci < 256) c = DXF.aci[aci];
  if (!c || c === '#ffffff') return '#000000';
  return c;
}

/** The LAYER table: Map lowercase name -> { name, color, visible }. */
function layerTable(codes, vals, range) {
  const out = new Map();
  if (!range) return out;
  for (const rec of recordsIn(codes, vals, range[0], range[1])) {
    if (rec.type !== 'LAYER') continue;
    const name = (rec.s(2) ?? '').trim();
    if (!name) continue;
    const aci = rec.n(62, 7);
    const flags = rec.n(70, 0) | 0;
    const key = name.toLowerCase();
    if (out.has(key)) continue;
    out.set(key, { name, color: layerColor(Math.abs(aci), rec.n(420, NaN)), visible: !(aci < 0 || flags & 1) });
  }
  return out;
}

/** The BLOCKS section: Map lowercase name -> { name, base: [x, y], recs }. */
function blockTable(codes, vals, range) {
  const out = new Map();
  if (!range) return out;
  let cur = null;
  for (const rec of recordsIn(codes, vals, range[0], range[1])) {
    if (rec.type === 'BLOCK') {
      const name = (rec.s(2) ?? rec.s(3) ?? '').trim();
      cur = name ? { name, base: [rec.n(10, 0), rec.n(20, 0)], recs: [] } : null;
      if (cur && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), cur);
    } else if (rec.type === 'ENDBLK') cur = null;
    else if (cur) cur.recs.push(rec);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// B-splines (Piegl & Tiller, The NURBS Book, 2nd ed.)

/** Span index i, p <= i <= n-1, with U[i] <= u < U[i+1] (the last non-empty span for u at the end). n = control points. */
function findSpan(n, p, u, U) {
  let i;
  if (u >= U[n]) i = n - 1;
  else if (u <= U[p]) i = p;
  else {
    let lo = p;
    let hi = n;
    let mid = (lo + hi) >> 1;
    while (u < U[mid] || u >= U[mid + 1]) {
      if (u < U[mid]) hi = mid;
      else lo = mid;
      mid = (lo + hi) >> 1;
    }
    i = mid;
  }
  while (i > p && !(U[i] < U[i + 1])) i--;
  return i;
}

/** A2.2: the p + 1 non-zero basis functions at u in span i (entry j belongs to control point i - p + j). */
function basisFuns(i, u, p, U) {
  const N = new Array(p + 1).fill(0);
  N[0] = 1;
  const left = [];
  const right = [];
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[i + 1 - j];
    right[j] = U[i + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const den = right[r + 1] + left[j - r];
      const temp = den !== 0 ? N[r] / den : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

/** de Boor's algorithm: the point of the B-spline (control points P with any number of coordinates) at u. */
function deBoor(P, U, p, u) {
  const n = P.length;
  const k = findSpan(n, p, u, U);
  const dim = P[0].length;
  const d = [];
  for (let j = 0; j <= p; j++) d.push(P[k - p + j].slice());
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const den = U[k + 1 + j - r] - U[k - p + j];
      const a = den > 0 ? (u - U[k - p + j]) / den : 0;
      for (let c = 0; c < dim; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
    }
  }
  return d[p];
}

/**
 * The p + 1 Bezier control points of the piece of the non-rational B-spline over knot span i, by blossoming: control point j
 * is the blossom (de Boor with a different argument at each level) at (U[i] x (p - j), U[i+1] x j). Same result as inserting
 * every knot until it has multiplicity p, but local, so long splines cost O(n).
 */
function bezierOfSpan(P, U, p, i) {
  const a = U[i];
  const b = U[i + 1];
  const dim = P[0].length;
  const out = [];
  for (let jb = 0; jb <= p; jb++) {
    const d = [];
    for (let j = 0; j <= p; j++) d.push(P[i - p + j]);
    for (let r = 1; r <= p; r++) {
      const u = r <= p - jb ? a : b;
      for (let j = p; j >= r; j--) {
        const den = U[i + 1 + j - r] - U[i - p + j];
        const al = den > 0 ? (u - U[i - p + j]) / den : 0;
        const q = new Array(dim);
        for (let c = 0; c < dim; c++) q[c] = (1 - al) * d[j - 1][c] + al * d[j][c];
        d[j] = q;
      }
    }
    out.push(d[p]);
  }
  return out;
}

/** The segments (L for degree 1, C otherwise) and start point of a non-rational B-spline of degree 1 to 3, or null. */
function exactBeziers(P, U, p) {
  const n = P.length;
  const segs = [];
  let start = null;
  for (let i = p; i < n; i++) {
    if (!(U[i + 1] > U[i])) continue;
    const b = bezierOfSpan(P, U, p, i);
    if (b.some((q) => !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return null;
    if (!start) start = b[0];
    if (p === 1) segs.push(lineSeg(b[1]));
    else if (p === 2) {
      segs.push({
        k: 'C',
        c1: [b[0][0] + (2 / 3) * (b[1][0] - b[0][0]), b[0][1] + (2 / 3) * (b[1][1] - b[0][1])],
        c2: [b[2][0] + (2 / 3) * (b[1][0] - b[2][0]), b[2][1] + (2 / 3) * (b[1][1] - b[2][1])],
        p: b[2],
      });
    } else segs.push({ k: 'C', c1: b[1], c2: b[2], p: b[3] });
  }
  return start && segs.length ? { start, segs } : null;
}

/**
 * A rational quadratic B-spline whose every piece is an exact circular arc (the way CAD programs write circles and arcs as
 * splines: isosceles control triangle, middle weight = cos(half the swept angle)) as arcs. Null when any piece is not.
 */
function conicArcs(P, W, U) {
  const H = P.map((q, i) => [q[0] * W[i], q[1] * W[i], W[i]]);
  const segs = [];
  let start = null;
  for (let i = 2; i < P.length; i++) {
    if (!(U[i + 1] > U[i])) continue;
    const b = bezierOfSpan(H, U, 2, i);
    if (!(b[0][2] > 0 && b[1][2] > 0 && b[2][2] > 0)) return null;
    const A = [b[0][0] / b[0][2], b[0][1] / b[0][2]];
    const B = [b[1][0] / b[1][2], b[1][1] / b[1][2]];
    const C = [b[2][0] / b[2][2], b[2][1] / b[2][2]];
    const w = b[1][2] / Math.sqrt(b[0][2] * b[2][2]);
    const ux = A[0] - B[0];
    const uy = A[1] - B[1];
    const vx = C[0] - B[0];
    const vy = C[1] - B[1];
    const la = Math.hypot(ux, uy);
    const lc = Math.hypot(vx, vy);
    if (!(la > 0 && lc > 0) || Math.abs(la - lc) > 2e-6 * Math.max(la, lc)) return null;
    const apex = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (la * lc)))); // angle at the middle control point
    if (!(apex > 1e-6 && apex < Math.PI - 1e-6) || Math.abs(w - Math.sin(apex / 2)) > 2e-6) return null;
    const sweep = Math.PI - apex;
    const ccw = (B[0] - A[0]) * (C[1] - B[1]) - (B[1] - A[1]) * (C[0] - B[0]) > 0;
    if (!start) start = A;
    segs.push({ k: 'A', p: C, b: (ccw ? 1 : -1) * Math.tan(sweep / 4) });
  }
  return start && segs.length ? { start, segs } : null;
}

/** Clamped uniform knot vector for n control points of degree p. */
function uniformKnots(n, p) {
  const U = [];
  for (let i = 0; i <= p; i++) U.push(0);
  for (let i = 1; i <= n - p - 1; i++) U.push(i);
  for (let i = 0; i <= p; i++) U.push(n - p);
  return U;
}

const knotsFit = (U, n, p) => U.length === n + p + 1 && U.every(Number.isFinite) && U.every((v, i) => i === 0 || v >= U[i - 1]);

/**
 * Points along the (maybe rational) B-spline over its domain, every chord within `tol` of the curve: [[x, y], ...].
 * P are the control points, W their weights (or null).
 */
function sampleSpline(P, W, U, p, tol) {
  const n = P.length;
  const H = W ? P.map((q, i) => [q[0] * W[i], q[1] * W[i], W[i]]) : P;
  const at = (u) => {
    const q = deBoor(H, U, p, u);
    return W ? [q[0] / q[2], q[1] / q[2]] : [q[0], q[1]];
  };
  const dist = (q, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
  };
  const out = [];
  const sub = (u0, p0, u1, p1, depth) => {
    const um = (u0 + u1) / 2;
    const pm = at(um);
    const pa = at((u0 + um) / 2);
    const pb = at((um + u1) / 2);
    const worst = Math.max(dist(pm, p0, p1), dist(pa, p0, p1), dist(pb, p0, p1));
    if (depth > 0 && worst > tol) {
      sub(u0, p0, um, pm, depth - 1);
      sub(um, pm, u1, p1, depth - 1);
    } else out.push(p1);
  };
  let first = true;
  for (let i = p; i < n; i++) {
    if (!(U[i + 1] > U[i])) continue;
    const parts = 4;
    let u0 = U[i];
    let p0 = at(u0);
    if (first) {
      out.push(p0);
      first = false;
    }
    for (let k = 1; k <= parts; k++) {
      const u1 = k === parts ? U[i + 1] : U[i] + ((U[i + 1] - U[i]) * k) / parts;
      const p1 = at(u1);
      sub(u0, p0, u1, p1, 14);
      u0 = u1;
      p0 = p1;
    }
  }
  return out.filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
}

/** Largest distance from the probe points to the subpath (segments pruned by their boxes). */
function farthestProbe(sp, probes) {
  const segs = [];
  let p0 = sp.start;
  for (const s of sp.segs) {
    segs.push({ p0, s, box: segBounds(p0, s) });
    p0 = s.p;
  }
  let worst = 0;
  for (const q of probes) {
    let best = Infinity;
    for (const g of segs) {
      const b = g.box;
      const lb = Math.hypot(Math.max(b[0] - q[0], 0, q[0] - b[2]), Math.max(b[1] - q[1], 0, q[1] - b[3]));
      if (lb >= best) continue;
      const d = segNearest(g.p0, g.s, q).d;
      if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}

/** Lines and cubics through the sample points within the spline tolerance (checked between the points too), or null. */
function fitSampled(points, closed) {
  const budget = CFG.splineFitTol * (1 - CFG.splineSampleFactor);
  let tol = budget;
  let sp = null;
  const probes = [];
  const stride = Math.max(1, Math.floor(points.length / 300));
  for (let i = 0; i < points.length; i += stride) {
    probes.push(points[i]);
    if (i + 1 < points.length) probes.push([(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2]);
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const segs = fitPoints(points, tol, { closed });
    if (!segs.length) return null;
    sp = { closed, start: [points[0][0], points[0][1]], segs };
    if (farthestProbe(sp, probes) <= budget) break;
    tol *= 0.5;
  }
  return sp;
}

/** Solves the dense system A x = rhs (M x M, banded in practice) by Gaussian elimination with pivoting inside a small window. */
function solveBanded(A, M, rhs) {
  for (let k = 0; k < M; k++) {
    let piv = k;
    let best = Math.abs(A[k * M + k]);
    for (let i = k + 1; i < Math.min(M, k + 9); i++) {
      const v = Math.abs(A[i * M + k]);
      if (v > best) {
        best = v;
        piv = i;
      }
    }
    if (!(best > 1e-300)) return false;
    if (piv !== k) {
      for (let j = 0; j < M; j++) {
        const t = A[k * M + j];
        A[k * M + j] = A[piv * M + j];
        A[piv * M + j] = t;
      }
      for (const r of rhs) {
        const t = r[k];
        r[k] = r[piv];
        r[piv] = t;
      }
    }
    const d = A[k * M + k];
    const jEnd = Math.min(M, k + 12);
    for (let i = k + 1; i < Math.min(M, k + 9); i++) {
      const f = A[i * M + k] / d;
      if (f === 0) continue;
      for (let j = k; j < jEnd; j++) A[i * M + j] -= f * A[k * M + j];
      for (const r of rhs) r[i] -= f * r[k];
    }
  }
  for (const r of rhs) {
    for (let i = M - 1; i >= 0; i--) {
      let s = r[i];
      const jEnd = Math.min(M, i + 12);
      for (let j = i + 1; j < jEnd; j++) s -= A[i * M + j] * r[j];
      r[i] = s / A[i * M + i];
    }
  }
  return true;
}

/**
 * The cubic B-spline CAD programs build through fit points that carry no control points: chord-length parameters, "natural"
 * knots, and zero second derivative at both ends (global interpolation, The NURBS Book ch. 9). { P, U, p: 3 } or null.
 */
function cadFitSpline(fit) {
  const q = [];
  for (const pt of fit) if (!q.length || hypot(pt, q[q.length - 1]) > 1e-12) q.push(pt);
  const N = q.length - 1;
  if (N < 1) return null;
  const p = 3;
  if (N === 1) {
    const d = [q[1][0] - q[0][0], q[1][1] - q[0][1]];
    return { P: [q[0], [q[0][0] + d[0] / 3, q[0][1] + d[1] / 3], [q[0][0] + (2 * d[0]) / 3, q[0][1] + (2 * d[1]) / 3], q[1]], U: [0, 0, 0, 0, 1, 1, 1, 1], p };
  }
  const t = [0];
  let total = 0;
  for (let i = 1; i <= N; i++) {
    total += hypot(q[i], q[i - 1]);
    t.push(total);
  }
  for (let i = 1; i <= N; i++) t[i] /= total;
  t[N] = 1;
  const U = [0, 0, 0, 0, ...t.slice(1, N), 1, 1, 1, 1];
  const M = N + 3;
  if (M > 1500) return null;
  const A = new Float64Array(M * M);
  const rx = new Array(M).fill(0);
  const ry = new Array(M).fill(0);
  let row = 0;
  const fitRow = (i) => {
    const u = t[i];
    const span = findSpan(M, p, u, U);
    const B = basisFuns(span, u, p, U);
    for (let j = 0; j <= p; j++) A[row * M + (span - p + j)] = B[j];
    rx[row] = q[i][0];
    ry[row] = q[i][1];
    row++;
  };
  fitRow(0);
  {
    const up1 = U[p + 1];
    const up2 = U[p + 2];
    const f = (p * (p - 1)) / up1;
    A[row * M] = f / up1;
    A[row * M + 1] = (-f * (up1 + up2)) / (up1 * up2);
    A[row * M + 2] = f / up2;
    row++;
  }
  for (let i = 1; i < N; i++) fitRow(i);
  {
    const m = U.length - 1;
    const ump1 = U[m - p - 1];
    const ump2 = U[m - p - 2];
    const f = (p * (p - 1)) / (1 - ump1);
    A[row * M + (M - 3)] = f / (1 - ump2);
    A[row * M + (M - 2)] = (-f * (2 - ump1 - ump2)) / ((1 - ump1) * (1 - ump2));
    A[row * M + (M - 1)] = f / (1 - ump1);
    row++;
  }
  fitRow(N);
  if (!solveBanded(A, M, [rx, ry])) return null;
  return { P: rx.map((x, i) => [x, ry[i]]), U, p };
}

/** A smooth curve through the points when there are too many for the exact interpolation (Catmull-Rom as cubics). */
function catmullSegs(q) {
  const segs = [];
  const n = q.length;
  for (let i = 0; i + 1 < n; i++) {
    const a = q[Math.max(0, i - 1)];
    const b = q[i];
    const c = q[i + 1];
    const d = q[Math.min(n - 1, i + 2)];
    segs.push({ k: 'C', c1: [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6], c2: [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6], p: [c[0], c[1]] });
  }
  return { start: q[0], segs };
}

/** { sps, notes } for a SPLINE record, or null when it has no usable data. */
function splineGeo(rec, notes) {
  const ctrl = rec.points(10, 20);
  const fit = rec.points(11, 21);
  let degree = Math.round(rec.n(71, 3));
  if (ctrl.length >= 2) {
    const n = ctrl.length;
    if (!(degree >= 1)) degree = 3;
    if (n < degree + 1) degree = n - 1;
    let U = rec.list(40);
    if (!knotsFit(U, n, degree)) {
      if (U.length) notes.knotsFixed = 1;
      U = uniformKnots(n, degree);
    }
    let W = rec.list(41);
    let rational = false;
    if (W.length === n && W.every((w) => Number.isFinite(w) && w > 0)) {
      const lo = Math.min(...W);
      const hi = Math.max(...W);
      rational = hi - lo > 1e-12 * Math.max(1, hi);
    } else W = null;
    if (!rational && degree <= 3) {
      const ex = exactBeziers(ctrl, U, degree);
      if (ex) return { sps: [{ closed: false, start: ex.start, segs: ex.segs }], notes };
    }
    if (rational && degree === 2) {
      const arcs = conicArcs(ctrl, W, U);
      if (arcs) return { sps: [{ closed: false, start: arcs.start, segs: arcs.segs }], notes };
    }
    const pts = sampleSpline(ctrl, rational ? W : null, U, degree, CFG.splineFitTol * CFG.splineSampleFactor);
    if (pts.length < 2) return null;
    const closed = hypot(pts[0], pts[pts.length - 1]) <= 1e-9;
    const sp = fitSampled(pts, closed);
    if (!sp) return null;
    notes.refit = 1;
    return { sps: [sp], notes };
  }
  if (fit.length >= 2) {
    notes.fitOnly = 1;
    const cv = cadFitSpline(fit);
    if (cv) {
      const ex = exactBeziers(cv.P, cv.U, cv.p);
      if (ex) return { sps: [{ closed: false, start: ex.start, segs: ex.segs }], notes };
    }
    const pts = [];
    for (const f of fit) if (!pts.length || hypot(f, pts[pts.length - 1]) > 1e-12) pts.push(f);
    if (pts.length < 2) return null;
    const cm = catmullSegs(pts);
    return { sps: [{ closed: false, start: cm.start, segs: cm.segs }], notes };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// entity geometry (block coordinates, inches or whatever the file uses)

/** 0 = normal, 1 = extrusion (0, 0, -1): mirrored in x, 2 = tilted (not supported). */
function ocsKind(rec) {
  const nx = rec.n(210, 0);
  const ny = rec.n(220, 0);
  const nz = rec.n(230, 1);
  const l = Math.hypot(nx, ny, nz);
  if (!(l > 0)) return 0;
  if (Math.abs(nx / l) > 1e-9 || Math.abs(ny / l) > 1e-9) return 2;
  return nz < 0 ? 1 : 0;
}

/** A polyline's subpath from vertices { x, y, b } (the bulge b belongs to the segment leaving the vertex), or null. */
function polySub(verts, closed) {
  const pts = [];
  for (const v of verts) {
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) continue;
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - v.x) < 1e-12 && Math.abs(last.y - v.y) < 1e-12) {
      last.b = Number.isFinite(v.b) ? v.b : 0; // a repeated vertex: its bulge is the one that leaves
      continue;
    }
    pts.push({ x: v.x, y: v.y, b: Number.isFinite(v.b) ? v.b : 0 });
  }
  if (closed && pts.length > 1) {
    const a = pts[0];
    const z = pts[pts.length - 1];
    if (Math.abs(a.x - z.x) < 1e-12 && Math.abs(a.y - z.y) < 1e-12) pts.pop();
  }
  const n = pts.length;
  if (n < 2) return null;
  const segs = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const nxt = pts[(i + 1) % n];
    const target = closed && i === count - 1 ? [pts[0].x, pts[0].y] : [nxt.x, nxt.y];
    segs.push(bulgeSeg(target, pts[i].b));
  }
  return { closed, start: [pts[0].x, pts[0].y], segs };
}

/** { sps, notes } for one record (a POLYLINE gets its VERTEX records), or { unsupported } / { tilted } / null (unreadable). */
function geometryOf(rec, vertexRecs) {
  const notes = {};
  switch (rec.type) {
    case 'LINE': {
      const a = [rec.n(10), rec.n(20)];
      const b = [rec.n(11), rec.n(21)];
      if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) return null;
      if (hypot(a, b) < 1e-12) return { sps: [], notes };
      return { sps: [{ closed: false, start: a, segs: [lineSeg(b)] }], notes };
    }
    case 'CIRCLE': {
      const c = [rec.n(10), rec.n(20)];
      const r = rec.n(40);
      if (!c.every(Number.isFinite) || !(r > 0)) return null;
      return flip(rec, [circleSub(c[0], c[1], r)], notes);
    }
    case 'ARC': {
      const c = [rec.n(10), rec.n(20)];
      const r = rec.n(40);
      const a0 = rec.n(50, 0);
      const a1 = rec.n(51, 0);
      if (!c.every(Number.isFinite) || !(r > 0)) return null;
      const d = a1 - a0;
      let span = ((d % 360) + 360) % 360;
      if (span < 1e-12) span = 360; // equal angles (or a whole turn) are the whole circle, as CAD programs and ezdxf draw them
      if (span >= 360 - 1e-12) return flip(rec, [circleSub(c[0], c[1], r)], notes);
      const p0 = [c[0] + r * cosd(a0), c[1] + r * sind(a0)];
      const p1 = [c[0] + r * cosd(a1), c[1] + r * sind(a1)];
      if (hypot(p0, p1) < 1e-12) return { sps: [], notes };
      return flip(rec, [{ closed: false, start: p0, segs: [{ k: 'A', p: p1, b: Math.tan((span * DEG) / 4) }] }], notes);
    }
    case 'LWPOLYLINE': {
      const verts = [];
      let cur = null;
      let wide = false;
      for (let i = rec.a + 1; i < rec.b; i++) {
        const c = rec.codes[i];
        if (c === 10) {
          cur = { x: num(rec.vals[i]), y: NaN, b: 0 };
          verts.push(cur);
        } else if (c === 20 && cur) cur.y = num(rec.vals[i]);
        else if (c === 42 && cur) cur.b = num(rec.vals[i]);
        else if ((c === 40 || c === 41 || c === 43) && num(rec.vals[i]) > 0) wide = true;
      }
      if (wide) notes.wide = 1;
      const sp = polySub(verts, ((rec.n(70, 0) | 0) & 1) === 1);
      return sp ? flip(rec, [sp], notes) : { sps: [], notes };
    }
    case 'POLYLINE': {
      const flags = rec.n(70, 0) | 0;
      if (flags & (16 | 64)) return { unsupported: 'POLYLINE (3-D mesh)' };
      const verts = [];
      let zMin = Infinity;
      let zMax = -Infinity;
      for (const v of vertexRecs || []) {
        const vf = v.n(70, 0) | 0;
        if (vf & 16) continue; // spline frame control point: not on the curve
        verts.push({ x: v.n(10), y: v.n(20), b: v.n(42, 0) });
        const z = v.n(30, 0);
        zMin = Math.min(zMin, z);
        zMax = Math.max(zMax, z);
      }
      if (flags & 8) {
        if (zMax - zMin > 1e-9) notes.flat3d = 1;
        for (const v of verts) v.b = 0;
      }
      const sp = polySub(verts, (flags & 1) === 1);
      return sp ? flip(rec, [sp], notes) : { sps: [], notes };
    }
    case 'ELLIPSE': {
      const c = [rec.n(10), rec.n(20)];
      const M = [rec.n(11), rec.n(21)];
      const ratio = rec.n(40);
      if (!c.every(Number.isFinite) || !M.every(Number.isFinite) || !(ratio > 0) || !(Math.hypot(M[0], M[1]) > 0)) return null;
      const nz = rec.n(230, 1);
      if (Math.abs(rec.n(210, 0)) > 1e-9 || Math.abs(rec.n(220, 0)) > 1e-9) return { tilted: true };
      const sgn = nz < 0 ? -1 : 1;
      const t0 = rec.n(41, 0);
      const t1 = rec.n(42, TAU);
      let span = (((t1 - t0) % TAU) + TAU) % TAU;
      if (span < 1e-12) span = Math.abs(t1 - t0) > 1e-9 ? TAU : 0;
      if (span === 0) return { sps: [], notes };
      // the unit circle's arc, then the matrix that turns the unit circle into the ellipse (arcs stay arcs if it is a circle)
      const m = [M[0], M[1], -sgn * ratio * M[1], sgn * ratio * M[0], c[0], c[1]];
      const unit =
        span >= TAU - 1e-12
          ? circleSub(0, 0, 1)
          : { closed: false, start: [cosr(t0), sinr(t0)], segs: [{ k: 'A', p: [cosr(t0 + span), sinr(t0 + span)], b: Math.tan(span / 4) }] };
      return { sps: [transformSubpath(unit, m)], notes };
    }
    case 'SPLINE': {
      const g = splineGeo(rec, notes);
      return g;
    }
    default:
      return { unsupported: rec.type };
  }
}

/** Applies the extrusion rule to subpaths built in the entity's own (OCS) coordinates. */
function flip(rec, sps, notes) {
  const k = ocsKind(rec);
  if (k === 2) return { tilted: true };
  return { sps: k === 1 ? sps.map((sp) => transformSubpath(sp, MIRROR_X)) : sps, notes };
}

// ---------------------------------------------------------------------------------------------------------------
// walking records: INSERT expansion, collecting pieces

/** A safety limit an option may lower (never raise): a whole number of 1 or more below the default, else the default. */
const lowered = (v, dflt) => (Number.isFinite(v) && v >= 1 ? Math.min(dflt, Math.floor(v)) : dflt);

class Reader {
  constructor(layers, blocks, scaleM, opts) {
    this.layers = layers; // Map lowercase -> { name, color, visible }
    this.blocks = blocks;
    this.scaleM = scaleM; // file units -> inches, or null
    this.maxPieces = lowered(opts.maxPieces, CFG.maxPieces);
    this.maxArrayCells = lowered(opts.maxArrayCells, CFG.maxArrayCells);
    this.maxWork = lowered(opts.maxWork, CFG.maxWork);
    this.work = 0; // records and block cells visited: a damaged file of blocks inside blocks must not run for ever
    this.pieces = []; // { sp, layer (name), seq }
    this.skipped = new Map();
    this.counts = { seen: 0, unreadable: 0, tilted: 0, paper: 0, hidden: 0, missingBlocks: new Set(), deep: 0, cycles: 0, refit: 0, fitOnly: 0, flat3d: 0, wide: 0, knotsFixed: 0, zero: 0, arrayCut: 0, full: false, busy: false };
  }

  skip(name) {
    this.skipped.set(name, (this.skipped.get(name) || 0) + 1);
  }

  /** Layer name as the LAYER table spells it. */
  layerName(raw) {
    const name = (raw ?? '0').trim() || '0';
    const hit = this.layers.get(name.toLowerCase());
    return hit ? hit.name : name;
  }

  walk(recs, ctx) {
    for (let i = 0; i < recs.length; i++) {
      if (this.counts.full || this.counts.busy) return;
      if (++this.work > this.maxWork) {
        this.counts.busy = true;
        return;
      }
      const rec = recs[i];
      const type = rec.type;
      let verts = null;
      if (type === 'POLYLINE') {
        verts = [];
        let j = i + 1;
        while (j < recs.length && recs[j].type === 'VERTEX') verts.push(recs[j++]);
        if (j < recs.length && recs[j].type === 'SEQEND') j++;
        i = j - 1;
      } else if (type === 'INSERT' && (rec.n(66, 0) | 0) === 1) {
        let j = i + 1;
        while (j < recs.length && recs[j].type === 'ATTRIB') j++;
        if (j < recs.length && recs[j].type === 'SEQEND') j++;
        i = j - 1;
      }
      if (SILENT.has(type)) continue;
      if ((rec.n(67, 0) | 0) === 1) {
        this.counts.paper++;
        continue;
      }
      if ((rec.n(60, 0) | 0) === 1) {
        this.counts.hidden++;
        continue;
      }
      if (type === 'INSERT') this.insert(rec, ctx);
      else this.entity(rec, verts, ctx);
    }
  }

  entity(rec, verts, ctx) {
    if (rec.geo === undefined) rec.geo = geometryOf(rec, verts);
    const g = rec.geo;
    if (!g) {
      this.counts.unreadable++;
      return;
    }
    if (g.unsupported) {
      if (PLAUSIBLE_NAME.test(g.unsupported)) {
        this.counts.seen++;
        this.skip(g.unsupported);
      }
      return;
    }
    this.counts.seen++;
    if (g.tilted) {
      this.counts.tilted++;
      return;
    }
    const c = this.counts;
    for (const k of ['refit', 'fitOnly', 'flat3d', 'wide', 'knotsFixed']) if (g.notes[k]) c[k]++;
    if (!g.sps.length) {
      c.zero++;
      return;
    }
    const raw = (rec.s(8) ?? '0').trim();
    const layer = ctx.layer !== null && raw === '0' ? ctx.layer : this.layerName(raw);
    for (const sp0 of g.sps) {
      if (this.pieces.length >= this.maxPieces) {
        c.full = true;
        return;
      }
      const sp = ctx.m ? transformSubpath(sp0, ctx.m) : sp0;
      const b = subpathBounds(sp);
      if (!(Math.abs(b[0]) <= MAX_COORD && Math.abs(b[1]) <= MAX_COORD && Math.abs(b[2]) <= MAX_COORD && Math.abs(b[3]) <= MAX_COORD)) {
        c.unreadable++;
        continue;
      }
      this.pieces.push({ sp, layer, seq: this.pieces.length });
    }
  }

  insert(rec, ctx) {
    this.counts.seen++;
    const name = (rec.s(2) ?? '').trim();
    const blk = this.blocks.get(name.toLowerCase());
    if (!blk || /^\*(model|paper)_space/i.test(name)) {
      this.counts.missingBlocks.add(name || '(no name)');
      return;
    }
    if (ctx.depth >= CFG.maxBlockDepth) {
      this.counts.deep++;
      return;
    }
    const key = name.toLowerCase();
    if (ctx.stack.includes(key)) {
      this.counts.cycles++;
      return;
    }
    const kind = ocsKind(rec);
    if (kind === 2) {
      this.counts.tilted++;
      return;
    }
    const ins = [rec.n(10, 0), rec.n(20, 0)];
    const sx = rec.n(41, 1);
    const sy = rec.n(42, 1);
    const rot = rec.n(50, 0);
    let cols = Math.max(1, Math.floor(rec.n(70, 1)));
    let rows = Math.max(1, Math.floor(rec.n(71, 1)));
    const cs = rec.n(44, 0);
    const rs = rec.n(45, 0);
    if (!(sx !== 0 && sy !== 0) || !ins.every(Number.isFinite)) {
      this.counts.unreadable++;
      return;
    }
    if (cols * rows > this.maxArrayCells) {
      this.counts.arrayCut++;
      rows = Math.max(1, Math.floor(this.maxArrayCells / cols));
      if (cols > this.maxArrayCells) cols = this.maxArrayCells;
    }
    const cr = cosd(rot);
    const sr = sind(rot);
    const layer = ctx.layer !== null && (rec.s(8) ?? '0').trim() === '0' ? ctx.layer : this.layerName(rec.s(8));
    const child = { depth: ctx.depth + 1, stack: [...ctx.stack, key], layer };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (this.counts.full || this.counts.busy) return;
        if (++this.work > this.maxWork) {
          this.counts.busy = true;
          return;
        }
        const ox = c * cs;
        const oy = r * rs;
        const at = [ins[0] + ox * cr - oy * sr, ins[1] + ox * sr + oy * cr];
        // block point -> (minus base) -> scale -> rotate -> move -> (extrusion mirror) -> parent
        let m = [cr * sx, sr * sx, -sr * sy, cr * sy, at[0], at[1]];
        m = mul(m, translate(-blk.base[0], -blk.base[1]));
        if (kind === 1) m = mul(MIRROR_X, m);
        child.m = ctx.m ? mul(ctx.m, m) : m;
        this.walk(blk.recs, child);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// chaining

/** The end point of a chain being built ({ start, segs }). */
const endOf = (c) => (c.segs.length ? c.segs[c.segs.length - 1].p : c.start);

const LOOK_STEPS = 4096; // longest run followed when asking whether a way closes a contour
const LOOK_TOTAL = 20000000; // all such steps in one chaining (a damaged file must not make this quadratic)

/** Is the open chain's end back at its start (within tol), with some extent? */
function returnsToStart(c, tol) {
  if (!c.segs.length || hypot(endOf(c), c.start) > tol) return false;
  const b = subpathBounds({ closed: false, start: c.start, segs: c.segs });
  return Math.hypot(b[2] - b[0], b[3] - b[1]) > 4 * tol;
}

/** Joins open pieces [{ sp, seq }] whose ends touch within tol. Returns [{ sp, seq }] (closed ones marked closed). */
function chain(pieces, tol) {
  const n = pieces.length;
  const alive = new Array(n).fill(true);
  const grid = new Map();
  const cell = Math.max(tol, 1e-9);
  const keyOf = (ix, iy) => `${ix},${iy}`;
  const ends = pieces.map((pc) => [pc.sp.start, subpathEnd(pc.sp)]);
  for (let i = 0; i < n; i++) {
    for (let e = 0; e < 2; e++) {
      const k = keyOf(Math.floor(ends[i][e][0] / cell), Math.floor(ends[i][e][1] / cell));
      const list = grid.get(k);
      if (list) list.push(i * 2 + e);
      else grid.set(k, [i * 2 + e]);
    }
  }
  /** Ids (piece * 2 + 0 for its start, + 1 for its end) of the live pieces with an end within tol of p. */
  const near = (p) => {
    const res = [];
    const cx = Math.floor(p[0] / cell);
    const cy = Math.floor(p[1] / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(keyOf(cx + dx, cy + dy));
        if (!list) continue;
        for (const id of list) if (alive[id >> 1] && hypot(ends[id >> 1][id & 1], p) <= tol) res.push(id);
      }
    }
    return res.sort((a, b) => a - b);
  };
  const tailDir = (c) => {
    const i = c.segs.length - 1;
    return segTangentDir(i === 0 ? c.start : c.segs[i - 1].p, c.segs[i], 1);
  };
  /**
   * Does the piece entered at end `id` lead back to the start of chain c, going only through joints where nothing else meets?
   * (Used where several pieces meet: a way that closes the contour beats one that runs on, so a loop is not cut open by a line
   * that happens to continue straight through one of its corners, and two shapes touching at a corner stay two shapes.)
   */
  let lookBudget = LOOK_TOTAL;
  const closes = (id, c) => {
    const seen = new Set([id >> 1]);
    let piece = id >> 1;
    let exit = (id & 1) ^ 1;
    for (let step = 0; step < LOOK_STEPS && lookBudget-- > 0; step++) {
      const q = ends[piece][exit];
      if (hypot(q, c.start) <= tol) return true;
      const onward = near(q).filter((x) => x >> 1 !== piece);
      if (onward.length !== 1 || seen.has(onward[0] >> 1)) return false;
      piece = onward[0] >> 1;
      exit = (onward[0] & 1) ^ 1;
      seen.add(piece);
    }
    return false;
  };
  /** Appends touching pieces to the end of chain c (in place) until none is left or the chain closes. */
  const grow = (c) => {
    while (!returnsToStart(c, tol)) {
      const tail = endOf(c);
      const cands = near(tail);
      if (!cands.length) return;
      const dir = tailDir(c);
      const ranked = cands.map((id) => {
        const sp = pieces[id >> 1].sp;
        let d;
        if ((id & 1) === 0) d = segTangentDir(sp.start, sp.segs[0], 0);
        else {
          const j = sp.segs.length - 1;
          const t = segTangentDir(segStart(sp, j), sp.segs[j], 1);
          d = [-t[0], -t[1]];
        }
        return { id, score: dir[0] * d[0] + dir[1] * d[1] };
      });
      // straightest first; equal within rounding keeps file order
      ranked.sort((a, b) => (Math.abs(a.score - b.score) <= 1e-12 ? a.id - b.id : b.score - a.score));
      let best = ranked[0].id;
      if (ranked.length > 1) {
        for (const r of ranked) {
          if (closes(r.id, c)) {
            best = r.id;
            break;
          }
        }
      }
      alive[best >> 1] = false;
      const sp = pieces[best >> 1].sp;
      const next = (best & 1) === 0 ? sp : reverseSubpath(sp);
      c.segs[c.segs.length - 1] = { ...c.segs[c.segs.length - 1], p: [(tail[0] + next.start[0]) / 2, (tail[1] + next.start[1]) / 2] };
      for (const s of next.segs) c.segs.push(s);
    }
  };
  const reversed = (c) => {
    const r = reverseSubpath({ closed: false, start: c.start, segs: c.segs });
    return { start: r.start, segs: r.segs };
  };
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    alive[i] = false;
    let c = { start: pieces[i].sp.start, segs: pieces[i].sp.segs.slice() };
    grow(c);
    if (!returnsToStart(c, tol)) {
      c = reversed(c);
      grow(c);
      c = reversed(c);
    }
    let sp;
    if (returnsToStart(c, tol)) {
      const e = endOf(c);
      const mid = [(c.start[0] + e[0]) / 2, (c.start[1] + e[1]) / 2];
      c.segs[c.segs.length - 1] = { ...c.segs[c.segs.length - 1], p: [mid[0], mid[1]] };
      sp = { closed: true, start: mid, segs: c.segs };
    } else sp = { closed: false, start: c.start, segs: c.segs };
    out.push({ sp, seq: pieces[i].seq });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// public API

function unitsInfo(code, assumed) {
  const u = DXF.units[String(code)];
  if (!u) return { code: 0, name: 'inches', toInches: 1, assumed: true };
  return { code, name: u.name, toInches: u.toInches, assumed };
}

/** A unit code from an option: a number (the $INSUNITS code) or a name like 'mm' / 'inches'. NaN when unknown. */
function unitCodeOf(v) {
  if (typeof v === 'number') return DXF.units[String(v)] ? v : NaN;
  if (typeof v === 'string') {
    const key = v.trim().toLowerCase();
    if (Object.hasOwn(ALIASES, key)) return ALIASES[key];
    for (const [code, u] of Object.entries(DXF.units)) if (u.name === key) return Number(code);
  }
  return NaN;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Reads a DXF file. See the top of the file for the result. Never throws. */
export function importDXF(input, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const result = { items: [], layers: [], warnings: [], bounds: null, units: unitsInfo(1, true) };
  const warn = (s) => result.warnings.push(s);
  /** Nothing can be imported: the reason is the only word (units and the like do not matter for a file that gives nothing). */
  const refuse = (why) => {
    result.warnings = [why];
    return result;
  };
  let unitsText = null; // the "units not said" sentence, kept only when something comes in
  let reader = null;
  let layerMap = new Map();
  try {
    const text = textOf(input);
    if (typeof text !== 'string' || text.trim() === '') return refuse('The file is empty, so there is nothing to import.');
    if (text.startsWith('AutoCAD Binary DXF') || text.slice(0, 2000).includes('\u0000')) {
      return refuse('This is a binary DXF file, which cannot be read. Save it again as an ASCII DXF (in most CAD programs: Save As, then pick an ASCII or R12 / 2000 DXF), then open that.');
    }
    const { codes, vals, eof, stray } = readTags(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (codes.length === 0) return refuse('This does not look like a DXF file, so nothing was imported.');
    const { sections, cut } = sectionsOf(codes, vals);
    const hasSections = Object.keys(sections).length > 0;
    const entRange = sections.ENTITIES ?? (hasSections ? null : [0, codes.length]);
    const header = headerOf(codes, vals, sections.HEADER);
    layerMap = layerTable(codes, vals, sections.TABLES);
    const blocks = blockTable(codes, vals, sections.BLOCKS);

    // units
    let code = NaN;
    const fromFile = header.$INSUNITS ? Number(header.$INSUNITS.find((t) => t.code === 70)?.val) : NaN;
    if ('units' in options && options.units !== undefined && options.units !== null) {
      code = unitCodeOf(options.units);
      if (Number.isNaN(code)) warn(`The unit "${String(options.units)}" is not one this reader knows, so the file's own units were used.`);
    }
    if (Number.isNaN(code)) code = fromFile;
    let units;
    if (Number.isFinite(code) && DXF.units[String(code)]) units = unitsInfo(code, false);
    else {
      units = unitsInfo(1, true);
      const metric = header.$MEASUREMENT ? Number(header.$MEASUREMENT.find((t) => t.code === 70)?.val) === 1 : false;
      unitsText = `This file does not say what its units are${metric ? ' (it is marked metric)' : ''}, so its numbers were read as inches. If the drawing comes in the wrong size, import it again and choose the units.`;
      warn(unitsText);
    }
    result.units = units;
    const scaleM = units.toInches === 1 ? null : [units.toInches, 0, 0, units.toInches, 0, 0];

    if (!entRange && !blocks.size) return refuse('This file has no drawing section (ENTITIES), so nothing was imported.');
    if (!eof || cut) warn('The file stops early (it has no proper end), so only what came before that was imported.');
    if (stray > 3 && stray > codes.length / 50) warn('Many lines of the file could not be understood as DXF, so the result may be incomplete.');

    reader = new Reader(layerMap, blocks, scaleM, options);
    try {
      if (entRange) reader.walk(recordsIn(codes, vals, entRange[0], entRange[1]), { depth: 0, stack: [], layer: null, m: scaleM });
    } catch (err) {
      warn(`Reading stopped part-way (${err && err.message ? err.message : 'unknown problem'}); what was read before that is imported.`);
    }
    if (!hasSections && reader.counts.seen === 0) return refuse('This does not look like a DXF file, so nothing was imported.');
  } catch (err) {
    const why = `The file could not be read (${err && err.message ? err.message : 'unknown problem'}).`;
    if (!reader) return refuse(why);
    warn(why);
  }

  // chain per layer, make the items
  try {
    const tolIn = Number.isFinite(options.chainTol) && options.chainTol >= 0 ? options.chainTol : CFG.chainTol;
    const byLayer = new Map();
    for (const pc of reader.pieces) {
      const key = pc.layer.toLowerCase();
      if (!byLayer.has(key)) byLayer.set(key, { name: pc.layer, open: [], done: [] });
      const g = byLayer.get(key);
      if (pc.sp.closed) g.done.push(pc);
      else g.open.push(pc);
    }
    const order = [...layerMap.keys(), ...[...byLayer.keys()].filter((k) => !layerMap.has(k))];
    const style = { fill: null, stroke: { color: CFG.strokeColor, width: CFG.strokeWidthPt / 72 } };
    let bounds = null;
    for (const key of order) {
      const g = byLayer.get(key);
      if (!g) continue;
      const chains = [...g.done.map((pc) => ({ sp: pc.sp, seq: pc.seq })), ...chain(g.open, tolIn)].sort((a, b) => a.seq - b.seq);
      if (!chains.length) continue;
      const info = layerMap.get(key);
      result.layers.push({ name: info ? info.name : g.name, color: info ? info.color : '#000000', visible: info ? info.visible : true, count: chains.length });
      for (const c of chains) {
        const item = makePath([c.sp], style, {});
        item.layer = info ? info.name : g.name;
        result.items.push(item);
        const b = subpathBounds(c.sp);
        bounds = bounds ? [Math.min(bounds[0], b[0]), Math.min(bounds[1], b[1]), Math.max(bounds[2], b[2]), Math.max(bounds[3], b[3])] : b;
      }
    }
    result.bounds = bounds;
  } catch (err) {
    warn(`Some of the drawing could not be put together (${err && err.message ? err.message : 'unknown problem'}).`);
  }

  // warnings about what was left out or changed
  const c = reader.counts;
  if (reader.skipped.size) {
    const list = [...reader.skipped.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${v} ${k}`);
    warn(`Left out because they are not lines, arcs or curves: ${list.join(', ')}.`);
  }
  if (c.paper) warn(`${plural(c.paper, 'item')} on a paper space layout ${c.paper === 1 ? 'was' : 'were'} left out; only the model space drawing is imported.`);
  if (c.hidden) warn(`${plural(c.hidden, 'invisible item')} ${c.hidden === 1 ? 'was' : 'were'} left out.`);
  if (c.tilted) warn(`${plural(c.tilted, 'item')} drawn on a tilted (3-D) plane ${c.tilted === 1 ? 'was' : 'were'} left out.`);
  if (c.flat3d) warn(`${plural(c.flat3d, '3-D polyline')} ${c.flat3d === 1 ? 'was' : 'were'} flattened onto the drawing plane.`);
  if (c.unreadable) warn(`${plural(c.unreadable, 'item')} had missing or unreadable numbers and ${c.unreadable === 1 ? 'was' : 'were'} left out.`);
  if (c.refit) warn(`${plural(c.refit, 'spline')} (rational or higher than 3rd degree) ${c.refit === 1 ? 'was' : 'were'} redrawn as curves that stay within ${CFG.splineFitTol} inch of the original.`);
  if (c.fitOnly) warn(`${plural(c.fitOnly, 'spline')} had only fit points; ${c.fitOnly === 1 ? 'its' : 'their'} curve was calculated the way CAD programs do it, which may differ slightly from the original.`);
  if (c.knotsFixed) warn(`${plural(c.knotsFixed, 'spline')} had a damaged knot list and ${c.knotsFixed === 1 ? 'was' : 'were'} drawn with an even one.`);
  if (c.wide) warn(`${plural(c.wide, 'polyline')} had a line width, which is not imported.`);
  if (c.missingBlocks.size) warn(`Block${c.missingBlocks.size === 1 ? '' : 's'} not found in the file, so ${c.missingBlocks.size === 1 ? 'its inserts were' : 'their inserts were'} left out: ${[...c.missingBlocks].slice(0, 5).join(', ')}.`);
  if (c.deep) warn(`${plural(c.deep, 'block insert')} nested more than ${CFG.maxBlockDepth} levels deep ${c.deep === 1 ? 'was' : 'were'} left out.`);
  if (c.cycles) warn(c.cycles === 1 ? '1 block insert that contains itself was left out.' : `${c.cycles} block inserts that contain themselves were left out.`);
  if (c.arrayCut) warn(`${plural(c.arrayCut, 'huge block array')} ${c.arrayCut === 1 ? 'was' : 'were'} cut short.`);
  if (c.full) warn(`The drawing is very large; reading stopped after ${reader.maxPieces} pieces.`);
  if (c.busy) warn('The drawing is too complicated to read completely (blocks inside blocks, repeated very many times), so reading stopped early and only part of it was imported.');
  if (!result.items.length) {
    // nothing came in: say so first (the app shows the first word as the reason), and drop the units word, which only matters for a drawing
    const rest = result.warnings.filter((w) => w !== unitsText);
    result.warnings = [rest.length ? 'Nothing could be imported: the file has no lines, arcs or curves that this program reads.' : 'Nothing to import: the file has no lines, arcs or curves.', ...rest];
  }
  return result;
}

/** How far from the drawing the DXF origin (0, 0) may lie and still be kept on the artboard: this fraction of the drawing's own size (its longer side). */
export const ORIGIN_NEAR = 0.25;

/**
 * The words that go with an artboard fitted around a drawing far from the DXF origin (see dxfArtboard). A message for the person
 * who opened the file: the artboard does not reach back to 0, 0, and what that means for a DXF written out again.
 */
export const FAR_FROM_ORIGIN_WARNING = 'The drawing lies far from 0,0 (the origin of the DXF file), so the artboard was fitted around the drawing instead of reaching back to 0,0. Exported DXFs measure from the artboard\'s bottom-left corner, not from the origin of this file.';

/**
 * The artboard a DXF opens on, from the extents of the drawing `b` = [minx, miny, maxx, maxy] in inches (null when it has none):
 * { x, y, w, h, fitted } in whole inches, rounded outwards, at least 1 x 1.
 *  - The usual case keeps the origin on the board, the way a CAD file is read: the board runs from 0,0 (or from the lower, left edge of
 *    a drawing that reaches below or left of it) over the whole drawing. That holds while the origin is near the drawing: within
 *    ORIGIN_NEAR (a quarter) of the drawing's own size, its longer side, from its extents on each axis (0 when the origin is
 *    between the extents on that axis). `fitted` is false.
 *  - A drawing farther from the origin than that (x 1520..1530 and y 3040..3046) would give a board thousands of inches wide with
 *    the part a speck on it, so the board is fitted around the drawing alone. `fitted` is true; the caller says so.
 */
export function dxfArtboard(b) {
  if (!b) return { x: 0, y: 0, w: 11, h: 8.5, fitted: false };
  const size = Math.max(b[2] - b[0], b[3] - b[1], 0);
  const gapX = Math.max(b[0], -b[2], 0); // how far the origin is left or right of the drawing's extents on that axis
  const gapY = Math.max(b[1], -b[3], 0);
  const near = gapX <= ORIGIN_NEAR * size + 1e-9 && gapY <= ORIGIN_NEAR * size + 1e-9;
  const lowX = near ? Math.min(0, b[0]) : b[0];
  const lowY = near ? Math.min(0, b[1]) : b[1];
  const highX = near ? Math.max(0, b[2]) : b[2];
  const highY = near ? Math.max(0, b[3]) : b[3];
  const x = Math.floor(lowX + 1e-9);
  const y = Math.floor(lowY + 1e-9);
  return { x, y, w: Math.max(1, Math.ceil(highX - 1e-9) - x), h: Math.max(1, Math.ceil(highY - 1e-9) - y), fitted: !near };
}

/**
 * A new document from a DXF file: { doc, warnings, units }. The artboard covers the drawing and, when the drawing is near it, the DXF
 * origin (dxfArtboard); a drawing far from the origin gets an artboard fitted around it and a warning that says so. `doc` is null when
 * nothing came in (see the top of the file); the first warning then says why.
 */
export function openDXFAsDoc(input, opts = {}) {
  const imp = importDXF(input, opts);
  if (!imp.items.length) return { doc: null, warnings: imp.warnings, units: imp.units };
  const { x: ax, y: ay, w: aw, h: ah, fitted } = dxfArtboard(imp.bounds);
  const warnings = fitted ? [...imp.warnings, FAR_FROM_ORIGIN_WARNING] : imp.warnings;
  const doc = createDoc({ w: aw, h: ah });
  doc.artboards[0].x = ax;
  doc.artboards[0].y = ay;
  if (imp.layers.length) {
    let n = doc.nextId;
    doc.layers = imp.layers.map((l) => ({ id: `L${n++}`, name: l.name, color: l.color, visible: l.visible, locked: false, items: [] }));
    const byName = new Map(doc.layers.map((l) => [l.name, l]));
    for (const it of imp.items) {
      const { layer, ...rest } = it;
      byName.get(layer).items.push({ ...rest, id: `p${n++}` });
    }
    doc.nextId = n;
  }
  return { doc, warnings, units: imp.units };
}
