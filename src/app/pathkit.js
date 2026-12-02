/**
 * What the path-editing tools (Direct Selection, Pen, Anchor Point, Scissors) share: which paths are selected, where the nearest outline
 * point is, and how anchor points and their handles are drawn on the canvas. Pure functions over the app object (no DOM except the
 * drawing helper, which takes a canvas context), so Node tests can run them.
 */
import { findById } from './docindex.js';
import { hitTest } from '../core/doc/select.js';
import { anchorCount, anchorPoint, anchorHandles, subpathNearest } from '../core/geom/path.js';
import { segFlatten } from '../core/geom/seg.js';

/** "subpath:anchor", the key a set of anchors is kept under. */
export const keyOf = (s, a) => `${s}:${a}`;

/** The path items under the selected items (a group gives its paths, once each): [{ item, layer }]. */
export function selectedLeaves(app) {
  const out = [];
  const seen = new Set();
  const visit = (item, layer) => {
    if (item.type === 'group') item.items.forEach((c) => visit(c, layer));
    else if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push({ item, layer });
    }
  };
  for (const id of app.selection.items) {
    const f = findById(app.doc, id);
    if (f) visit(f.item, f.layer);
  }
  return out;
}

/** The selected anchors of one path as a Set of keys. */
export function anchorSet(selection, id) {
  return new Set((selection.anchors?.[id] || []).map(([s, a]) => keyOf(s, a)));
}

/** The handles of anchor a that can be seen and grabbed (a retracted handle lies on its anchor): { in, out }, each a point or null. */
export function handlePoints(sp, a) {
  const p = anchorPoint(sp, a);
  const h = anchorHandles(sp, a);
  const far = (q) => (q && Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9 ? q : null);
  return { in: far(h.in), out: far(h.out) };
}

/**
 * What is under the pointer for the tools that work on anchor points: { kind: 'anchor' | 'handle' | 'segment' | 'fill', id (the path),
 * s, a, which, i, t } or null. The anchors and handles of the selected paths come first; a press on an anchor of a path that is not
 * selected yet is a press on that anchor.
 */
export function pickPart(app, pt, tol) {
  const hit = hitTest(app.doc, pt, tol, { mode: 'direct', selection: app.selection, outline: app.outline });
  if (!hit) return null;
  if (hit.kind === 'segment') {
    const f = findById(app.doc, hit.id);
    const near = f && anchorNear(f.item, pt, tol);
    if (near) return { kind: 'anchor', id: hit.id, s: near.s, a: near.a };
  }
  return { kind: hit.kind, id: hit.id, s: hit.s, a: hit.a, i: hit.i, t: hit.t, which: hit.which };
}

/** The nearest point on the outline of a path item: { s, i, t, p, d } or null. */
export function nearestOnOutline(item, pt) {
  let best = null;
  item.subpaths.forEach((sp, s) => {
    if (!sp.segs.length) return;
    const r = subpathNearest(sp, pt);
    if (r && (!best || r.d < best.d)) best = { s, i: r.i, t: r.t, p: r.p, d: r.d };
  });
  return best;
}

/** The anchor of a path whose point is within `tol` of `pt` (the nearest one): { s, a, p, d } or null. */
export function anchorNear(item, pt, tol) {
  let best = null;
  item.subpaths.forEach((sp, s) => {
    const n = anchorCount(sp);
    for (let a = 0; a < n; a++) {
      const p = anchorPoint(sp, a);
      const d = Math.hypot(p[0] - pt[0], p[1] - pt[1]);
      if (d <= tol && (!best || d < best.d)) best = { s, a, p, d };
    }
  });
  return best;
}

const SQUARE = 5; // the anchor squares the stage draws are 5 x 5 pixels
const HANDLE_R = 3; // handle ends are small circles
const HANDLE_FILL = '#ffffff'; // white, like the squares of the stage and the handles of the Selection tool

/** One handle on the canvas: a line from the anchor (screen point `from`) to a small circle at `to`; the pen colour is the current stroke style. */
function handleLine(ctx, [ax, ay], [hx, hy]) {
  ctx.beginPath();
  ctx.moveTo(Math.round(ax) + 0.5, Math.round(ay) + 0.5);
  ctx.lineTo(Math.round(hx) + 0.5, Math.round(hy) + 0.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(Math.round(hx) + 0.5, Math.round(hy) + 0.5, HANDLE_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** One anchor square at a screen point, solid or hollow. */
function anchorSquare(ctx, [x, y], solid, color) {
  const sx = Math.round(x) - SQUARE / 2;
  const sy = Math.round(y) - SQUARE / 2;
  ctx.fillStyle = solid ? color : HANDLE_FILL;
  ctx.fillRect(sx, sy, SQUARE, SQUARE);
  ctx.strokeRect(sx, sy, SQUARE, SQUARE);
}

/**
 * An anchor with its handles, for a point that is not (yet) in the drawing: the Pen's new point while the button is down.
 * `handles` = the document points of the handle ends (any number); the anchor is a solid square.
 */
export function drawAnchorWithHandles(ctx, view, p, handles, color) {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.fillStyle = HANDLE_FILL;
  const a = view.toScreen(p);
  for (const h of handles) if (h) handleLine(ctx, a, view.toScreen(h));
  anchorSquare(ctx, a, true, color);
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// selected segments
//
// The session's selection holds paths and anchors; a SEGMENT selected with Direct Selection (a click on the line between two points)
// is kept here, next to it: { [pathId]: [[subpath, segment], ...] }. It is only as good as the selection it was made with: any other
// selection (a new one, or what a command leaves behind) makes it void, so a stale segment can never be deleted by mistake.

const segmentStates = new WeakMap(); // app -> { sel: the session selection it belongs to, map }

/** Selects segments: the session selection becomes these paths with no points, and the segments are remembered with it. */
export function selectSegments(app, map, items = null, anchors = {}) {
  const ids = Object.keys(map);
  app.session.setSelection({ items: items || ids, anchors });
  segmentStates.set(app, { sel: app.selection, map: cloneMap(map) });
}

const cloneMap = (map) => Object.fromEntries(Object.entries(map).map(([id, list]) => [id, list.map((p) => [...p])]));

/** The selected segments { [pathId]: [[s, i], ...] } (empty when none, or when the selection has moved on since). */
export function segmentSelection(app) {
  const st = segmentStates.get(app);
  if (!st || st.sel !== app.selection) return {};
  const out = {};
  for (const [id, list] of Object.entries(st.map)) {
    const f = app.selection.items.includes(id) ? findById(app.doc, id) : null;
    if (!f || f.item.type !== 'path') continue;
    const ok = list.filter(([s, i]) => f.item.subpaths[s] && i >= 0 && i < f.item.subpaths[s].segs.length);
    if (ok.length) out[id] = ok;
  }
  return out;
}

/** Is any segment selected? */
export const segmentsSelected = (app) => Object.keys(segmentSelection(app)).length > 0;

/** The selection a click on empty space or on something else leaves: no segments. */
export function clearSegments(app) {
  segmentStates.delete(app);
}

// ---------------------------------------------------------------------------------------------------------------
// drawing

/** The anchors on either side of anchor a: [previous, next] as anchor numbers, null where a path ends. */
function neighboursOf(sp, a) {
  const n = anchorCount(sp);
  if (sp.closed) return n < 2 ? [null, null] : [(a - 1 + n) % n, (a + 1) % n];
  return [a > 0 ? a - 1 : null, a < n - 1 ? a + 1 : null];
}

/** One segment (subpath s, segment i) of the item as a line on the canvas, in the current stroke style. */
export function strokeSegment(ctx, view, item, s, i) {
  const sp = item.subpaths[s];
  const seg = sp?.segs[i];
  if (!seg) return;
  const p0 = i === 0 ? sp.start : sp.segs[i - 1].p;
  const [x0, y0] = view.toScreen(p0);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  if (seg.k === 'L') {
    const [x, y] = view.toScreen(seg.p);
    ctx.lineTo(x, y);
  } else {
    for (const q of segFlatten(p0, seg, 0.25 / Math.max(view.s, 1e-6))) {
      const [x, y] = view.toScreen(q);
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

/**
 * A segment picked out on the canvas: drawn 2.5 px wide in the layer's color, over what the stage drew. Used for the segments that are
 * selected and for the one under the pointer.
 */
export function drawSegmentHighlight(ctx, view, item, s, i, color) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = color;
  strokeSegment(ctx, view, item, s, i);
  ctx.restore();
}

/** An anchor under the pointer: bigger than the others and filled in the layer's color. */
export function drawAnchorHover(ctx, view, item, s, a, color) {
  const sp = item.subpaths[s];
  if (!sp || a < 0 || a >= anchorCount(sp)) return;
  const [x, y] = view.toScreen(anchorPoint(sp, a));
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  const half = 4;
  ctx.fillRect(Math.round(x) - half, Math.round(y) - half, half * 2, half * 2);
  ctx.strokeRect(Math.round(x) - half, Math.round(y) - half, half * 2, half * 2);
  ctx.restore();
}

/**
 * Draws the anchor points of a path on the canvas (CSS pixels, over what the stage drew): hollow squares, solid for the keys in
 * `selected` (a Set of "s:a"), and the handles (a line to a small circle) of the anchors in `handlesOf` (a Set of keys, or 'all').
 * `around` (a Set of keys) adds the handle of each NEIGHBOUR of those anchors that belongs to the segment between them, so a selected
 * point shows what shapes both its segments; `segments` ([[s, i], ...]) adds the two handles at the ends of each of those segments.
 * At most `max` anchors are drawn (a path with thousands shows its outline only).
 */
export function drawAnchors(ctx, view, item, color, { selected = null, handlesOf = null, around = null, segments = null, max = 500 } = {}) {
  // which handles to show: key -> { in, out }
  const want = new Map();
  const mark = (s, a, which) => {
    const key = keyOf(s, a);
    const w = want.get(key) || { in: false, out: false };
    if (which === 'both') w.in = w.out = true;
    else w[which] = true;
    want.set(key, w);
  };
  if (around?.size || segments?.length) {
    item.subpaths.forEach((sp, s) => {
      if (around?.size) {
        for (let a = 0; a < anchorCount(sp); a++) {
          if (!around.has(keyOf(s, a))) continue;
          const [prev, next] = neighboursOf(sp, a);
          if (prev !== null) mark(s, prev, 'out'); // the previous point's handle on the segment that runs into a
          if (next !== null) mark(s, next, 'in'); // the next point's handle on the segment that leaves a
        }
      }
    });
    for (const [s, i] of segments || []) {
      const sp = item.subpaths[s];
      if (!sp?.segs[i]) continue;
      mark(s, i, 'out');
      mark(s, sp.closed ? (i + 1) % sp.segs.length : i + 1, 'in');
    }
  }
  const pts = [];
  item.subpaths.forEach((sp, s) => {
    const n = anchorCount(sp);
    for (let a = 0; a < n && pts.length < max; a++) {
      const key = keyOf(s, a);
      const [x, y] = view.toScreen(anchorPoint(sp, a));
      const sel = !!selected?.has(key);
      let hs = null;
      const both = handlesOf === 'all' || handlesOf?.has(key);
      if (both || want.has(key)) {
        const all = handlePoints(sp, a);
        const w = both ? { in: true, out: true } : want.get(key);
        hs = { in: w.in ? all.in : null, out: w.out ? all.out : null };
      }
      pts.push({ x, y, sel, hs });
    }
  });
  ctx.save();
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.fillStyle = HANDLE_FILL;
  for (const p of pts) {
    if (!p.hs) continue;
    for (const h of [p.hs.in, p.hs.out]) if (h) handleLine(ctx, [p.x, p.y], view.toScreen(h));
  }
  for (const p of pts) {
    if (p.x < -4 || p.y < -4 || p.x > view.w + 4 || p.y > view.h + 4) continue;
    anchorSquare(ctx, [p.x, p.y], p.sel, color);
  }
  ctx.restore();
}
