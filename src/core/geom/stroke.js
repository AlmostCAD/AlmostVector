// L2 · Outline Stroke: the area a stroke covers, as filled loops of true lines and arcs. The width, the caps (butt, round, square), the
// joins (miter, round, bevel) and the dashes of the stroke are honored, so a 1/2" round-capped line becomes a slot made of two lines and
// two half circles (ARC entities in the DXF), and a stroked rectangle becomes a frame: an outer loop and an inner loop.
//
// How it is built (Offset Path does the heavy lifting, see offset.js):
//   - closed subpaths: the shape grown by half the width, less the shape shrunk by half the width (the joins are offset's joins);
//   - open subpaths: the band round the path at half the width (offsetSubpath), which has flat ends for a miter or bevel join and
//     round ends for a round join; for the other combinations the flat band is united with full discs (round caps, round joins:
//     the union of a bevel band and a disc at each corner is exactly a round join) or the path is first lengthened by half the
//     width at both ends (square caps);
//   - dashes cut the subpaths into open pieces first, each one outlined with the caps.
// Everything is united at the end by the Pathfinder engine (boolean.js), which keeps the arcs.

import { booleanOp, SLIVER_AREA } from './boolean.js';
import { offsetPath, offsetSubpath, OffsetError } from './offset.js';
import { subpathArea } from './path.js';
import { segLength, segSplit, segTangentDir } from './seg.js';

/** More dashes than this are refused (the outline would take forever and weigh a ton). */
export const MAX_DASHES = 4000;

/** The stroke cannot be outlined; the message is in plain words and meant to be shown as it stands. */
export class StrokeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StrokeError';
  }
}

const cp = (p) => [p[0], p[1]];
const nz = (loops) => ({ subpaths: loops, fillRule: 'nonzero' });

/** A full circle of radius r about c: two half arcs. */
export function discAt(c, r) {
  return { closed: true, start: [c[0] + r, c[1]], segs: [{ k: 'A', p: [c[0] - r, c[1]], b: 1 }, { k: 'A', p: [c[0] + r, c[1]], b: 1 }] };
}

const segStartOf = (sp, i) => (i === 0 ? sp.start : sp.segs[i - 1].p);

/** The open subpath made longer by `d` at both ends, straight on in the direction it ends (a square cap is half a width of that). */
function lengthened(sp, d) {
  const n = sp.segs.length;
  const t0 = segTangentDir(sp.start, sp.segs[0], 0);
  const t1 = segTangentDir(segStartOf(sp, n - 1), sp.segs[n - 1], 1);
  const end = sp.segs[n - 1].p;
  const segs = sp.segs.map((s) => ({ ...s }));
  let start = cp(sp.start);
  if (t0[0] || t0[1]) {
    start = [sp.start[0] - t0[0] * d, sp.start[1] - t0[1] * d];
    segs.unshift({ k: 'L', p: cp(sp.start) });
  }
  if (t1[0] || t1[1]) segs.push({ k: 'L', p: [end[0] + t1[0] * d, end[1] + t1[1] * d] });
  return { closed: false, start, segs };
}

/** The anchors inside an open subpath where its direction turns (more than a hair): where a round join is needed. */
function cornerPoints(sp) {
  const out = [];
  for (let i = 1; i < sp.segs.length; i++) {
    const a = segTangentDir(segStartOf(sp, i - 1), sp.segs[i - 1], 1);
    const b = segTangentDir(segStartOf(sp, i), sp.segs[i], 0);
    if (!(a[0] || a[1]) || !(b[0] || b[1])) continue;
    const turn = Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
    if (turn > 1e-3) out.push(cp(sp.segs[i - 1].p));
  }
  return out;
}

/** The area of an open subpath's stroke: loops. */
function openBand(sp, D, cap, join, miter) {
  const len = sp.segs.reduce((a, s, i) => a + segLength(segStartOf(sp, i), s), 0);
  if (!(len > 1e-12)) return [];
  const work = cap === 'square' ? lengthened(sp, D) : sp;
  if (join === 'round' && cap === 'round') return offsetSubpath(work, D, { join: 'round' });
  const body = offsetSubpath(work, D, { join: join === 'round' ? 'bevel' : join, miter });
  const extra = [];
  if (join === 'round') for (const c of cornerPoints(work)) extra.push([discAt(c, D)]);
  if (cap === 'round') {
    extra.push([discAt(sp.start, D)]);
    extra.push([discAt(sp.segs[sp.segs.length - 1].p, D)]);
  }
  if (!extra.length) return body;
  return booleanOp('unite', [nz(body), ...extra.map(nz)]);
}

/** The point at arclength `target` along a segment (t such that the piece from 0 to t has that length). */
function paramAtLength(p0, s, total, target) {
  if (s.k !== 'C') return Math.min(1, Math.max(0, target / total)); // lines and arcs run at an even pace
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    const [a] = segSplit(p0, s, mid);
    if (segLength(p0, a) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The part of a segment from parameter t0 to t1: { p0, seg }. */
function slice(p0, s, t0, t1) {
  let seg = s;
  let start = p0;
  if (t1 < 1) [seg] = segSplit(start, seg, t1);
  if (t0 > 0) {
    const [head, tail] = segSplit(start, seg, t0 / (t1 < 1 ? t1 : 1));
    start = head.p;
    seg = tail;
  }
  return { p0: start, seg };
}

/** The subpath cut into the dashes of a pattern ([on, off, on, off ...], inches): open subpaths. */
export function dashSubpath(sp, dash) {
  const pat = dash.length % 2 ? [...dash, ...dash] : dash;
  if (!(pat.reduce((a, v) => a + v, 0) > 1e-9)) return [sp];
  const pieces = [];
  let cur = null;
  let k = 0;
  let remain = pat[0];
  let on = true;
  const flush = () => {
    if (cur && cur.segs.length) pieces.push({ closed: false, start: cp(cur.start), segs: cur.segs });
    cur = null;
  };
  const advance = () => {
    if (on) flush();
    on = !on;
    k = (k + 1) % pat.length;
    remain = pat[k];
  };
  for (let i = 0; i < sp.segs.length; i++) {
    const p0 = segStartOf(sp, i);
    const s = sp.segs[i];
    const total = segLength(p0, s);
    let pos = 0;
    while (pos < total - 1e-12) {
      if (pieces.length > MAX_DASHES) throw new StrokeError(`The dashes would make more than ${MAX_DASHES} pieces. Use longer dashes or outline the stroke without them`);
      if (remain <= 1e-12) {
        advance(); // a dash or a gap of no length: nothing is drawn for it
        continue;
      }
      const take = Math.min(remain, total - pos);
      if (on) {
        const part = slice(p0, s, paramAtLength(p0, s, total, pos), pos + take >= total - 1e-12 ? 1 : paramAtLength(p0, s, total, pos + take));
        if (!cur) cur = { start: part.p0, segs: [] };
        cur.segs.push(part.seg);
      }
      pos += take;
      remain -= take;
      if (remain <= 1e-12) advance();
    }
  }
  flush();
  return pieces;
}

/**
 * The area the stroke of a drawing covers, as loops of lines and arcs (outer counter-clockwise, holes clockwise; fill rule nonzero).
 *   subpaths  the drawing's subpaths; closed ones are stroked all round (and respect `fillRule` where they overlap), open ones get caps
 *   stroke    { width (inches), cap, join, miter, dash }
 * Empty when the stroke has no width. Throws StrokeError, OffsetError or BooleanError (plain words) when it cannot be done.
 */
export function strokeOutline(subpaths, fillRule, stroke) {
  const D = stroke.width / 2;
  if (!(D > 0)) return [];
  const join = stroke.join || 'miter';
  const cap = stroke.cap || 'butt';
  const miter = stroke.miter >= 1 ? stroke.miter : 4;
  const dash = stroke.dash && stroke.dash.length ? stroke.dash : null;
  const live = subpaths.filter((sp) => sp.segs.length);
  const chunks = [];
  let closed = live.filter((sp) => sp.closed);
  let open = live.filter((sp) => !sp.closed);
  if (dash) {
    for (const sp of closed) open.push(...dashSubpath(sp, dash));
    closed = [];
    open = open.flatMap((sp) => (sp.closed ? [sp] : dashSubpath(sp, dash)));
  }
  if (closed.length) {
    const item = { subpaths: closed, fillRule: fillRule === 'evenodd' ? 'evenodd' : 'nonzero' };
    const outer = offsetPath(item, D, { join, miter });
    const inner = offsetPath(item, -D, { join, miter });
    chunks.push(inner.length ? booleanOp('minusFront', [nz(outer), nz(inner)]) : outer);
  }
  for (const sp of open) {
    try {
      chunks.push(openBand(sp, D, cap, join, miter));
    } catch (e) {
      if (e instanceof OffsetError) throw new StrokeError(e.message);
      throw e;
    }
  }
  const loops = chunks.length > 1 ? booleanOp('unite', chunks.filter((c) => c.length).map(nz)) : chunks[0] || [];
  return loops.filter((l) => Math.abs(subpathArea(l)) >= SLIVER_AREA);
}
