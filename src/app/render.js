/**
 * Drawing a document on a Canvas2D context. `renderDoc` is reusable: the canvas, the PNG export and anything else that wants
 * the picture of a document passes its own context and matrix.
 *
 *   renderDoc(ctx, doc, { transform, outline, pxPerIn, replace, extra, hide })
 *     transform  [a, b, c, d, e, f] document inches -> canvas pixels (View.matrix(dpr); a PNG export builds its own); set on ctx first
 *     outline    true = every path as a 1 pixel outline in its layer's colour, no fills (Outline view)
 *     pxPerIn    canvas pixels per inch (the scale of `transform`); used for hairlines and the thinnest stroke that is still drawn
 *     replace    Map id -> item: draw this item where the one with that id is (a drag in progress); the saved document is not touched
 *     extra      [{ item, layer }] drawn on top of everything (the copies of an Alt-drag)
 *     hide       Set of ids not to draw
 *     isolate    the id of the group that is isolated (isolation.js), or null: everything outside it is drawn faded (ISOLATE_FADE of its opacity). Left out =
 *                the group the stage was told about with setIsolation(canvas, id), else nothing is faded; a PNG export never fades.
 *     clip       [minx, miny, maxx, maxy] in inches: the part of the drawing that can be seen (View.visibleBounds()). A path that lies wholly
 *                outside it, even with the reach of its stroke, is not drawn at all: a window full of a big drawing zoomed in on one corner
 *                costs what is in it. Left out = every path is drawn (a PNG export of the whole sheet).
 *   Fills, strokes (width, cap, join, miter limit, dashes), opacity and the fill rule come from each path's Style. An arc segment
 *   is drawn with ctx.arc on its true centre and radius: the sweep sign is the bulge's (positive = counter-clockwise in the Y-up
 *   document, which is what `anticlockwise = false` means once the transform has flipped Y).
 */
import { arcInfo } from '../core/geom/arc.js';

/** How much of its opacity a path outside the isolated group keeps. */
export const ISOLATE_FADE = 0.2;

const isolated = new WeakMap(); // canvas -> id of the isolated group (set by isolation.js for the stage's canvas)

/** Tells renderDoc which group is isolated when it draws on this canvas (null: none). The stage's canvas is the only one that is told. */
export function setIsolation(canvas, groupId) {
  if (groupId) isolated.set(canvas, groupId);
  else isolated.delete(canvas);
}

const pathCache = new WeakMap(); // subpaths array (immutable once in a document) -> Path2D

/** The Path2D of a list of subpaths in document inches. Cached per array: an unchanged item keeps its identity under immer. */
export function pathOf(subpaths) {
  let p = pathCache.get(subpaths);
  if (!p) {
    p = buildPath(subpaths);
    pathCache.set(subpaths, p);
  }
  return p;
}

const boxCache = new WeakMap(); // subpaths array -> box, kept like the Path2D

/**
 * A box [minx, miny, maxx, maxy] (inches) that surely holds the path as drawn: its end points, the control points of its curves (a Bezier
 * curve never leaves them) and the whole circle of each arc. A little roomier than the true bounds and far cheaper; null when the path has
 * nothing to draw. Cached per array, like the Path2D.
 */
export function boxOf(subpaths) {
  if (boxCache.has(subpaths)) return boxCache.get(subpaths);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x, y) => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  };
  for (const sp of subpaths) {
    add(sp.start[0], sp.start[1]);
    let cur = sp.start;
    for (const seg of sp.segs) {
      if (seg.k === 'C') {
        add(seg.c1[0], seg.c1[1]);
        add(seg.c2[0], seg.c2[1]);
      } else if (seg.k === 'A') {
        const info = arcInfo(cur, seg.p, seg.b);
        if (info) {
          add(info.c[0] - info.r, info.c[1] - info.r);
          add(info.c[0] + info.r, info.c[1] + info.r);
        }
      }
      add(seg.p[0], seg.p[1]);
      cur = seg.p;
    }
  }
  const box = x0 <= x1 && y0 <= y1 ? [x0, y0, x1, y1] : null;
  boxCache.set(subpaths, box);
  return box;
}

/** Builds a Path2D (document inches) from subpaths. Exported for tests that draw into a recording context. */
export function buildPath(subpaths, P = Path2D) {
  const p = new P();
  for (const sp of subpaths) {
    p.moveTo(sp.start[0], sp.start[1]);
    let cur = sp.start;
    for (const seg of sp.segs) {
      if (seg.k === 'C') p.bezierCurveTo(seg.c1[0], seg.c1[1], seg.c2[0], seg.c2[1], seg.p[0], seg.p[1]);
      else if (seg.k === 'A') {
        const info = arcInfo(cur, seg.p, seg.b);
        if (info) p.arc(info.c[0], info.c[1], info.r, info.a0, info.a1, info.sweep < 0);
        else p.lineTo(seg.p[0], seg.p[1]);
      } else p.lineTo(seg.p[0], seg.p[1]);
      cur = seg.p;
    }
    if (sp.closed) p.closePath();
  }
  return p;
}

function drawPathItem(ctx, item, layer, st, dim) {
  const path = pathOf(item.subpaths);
  if (st.outline) {
    ctx.globalAlpha = dim;
    ctx.strokeStyle = layer.color;
    ctx.lineWidth = st.hairline;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.setLineDash([]);
    ctx.stroke(path);
    return;
  }
  const style = item.style;
  const op = (style.opacity ?? 1) * dim;
  if (style.fill) {
    ctx.globalAlpha = op * style.fill.opacity;
    ctx.fillStyle = style.fill.color;
    ctx.fill(path, item.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
  }
  const s = style.stroke;
  if (s) {
    ctx.globalAlpha = op * s.opacity;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = Math.max(s.width, st.hairline); // a stroke thinner than one pixel is still drawn as one
    ctx.lineCap = s.cap;
    ctx.lineJoin = s.join;
    ctx.miterLimit = s.miter;
    ctx.setLineDash(s.dash && s.dash.length ? s.dash : []);
    ctx.stroke(path);
  }
}

/** False when the path (with the reach of its stroke) lies wholly outside the clip: nothing of it can show. */
function inClip(it, st) {
  const c = st.clip;
  if (!c) return true;
  const stroke = it.style?.stroke;
  // a stroke reaches half its width past the path, a sharp corner up to the miter limit times that, a square end a little over half:
  // the whole width times the limit covers every case and costs nothing
  const reach = st.outline ? st.hairline * 10 : stroke ? Math.max(stroke.width, st.hairline) * Math.max(1, stroke.miter || 1) : 0;
  return !boxOutside(boxOf(it.subpaths), c, reach);
}

function drawItem(ctx, item, layer, st, inside = false) {
  if (item.hidden || st.hide?.has(item.id)) return;
  const it = st.replace?.get(item.id) || item;
  const here = inside || (st.isolate != null && it.id === st.isolate);
  if (it.type === 'group') {
    for (const c of it.items) drawItem(ctx, c, layer, st, here);
    return;
  }
  if (inClip(it, st)) drawPathItem(ctx, it, layer, st, st.isolate == null || here ? 1 : ISOLATE_FADE);
}

/** Draws every visible layer of `doc` in paint order (see the top of the file for the options). */
export function renderDoc(ctx, doc, { transform, outline = false, pxPerIn = 72, replace = null, extra = null, hide = null, clip = null, isolate } = {}) {
  if (transform) ctx.setTransform(transform[0], transform[1], transform[2], transform[3], transform[4], transform[5]);
  const st = { outline, hairline: 1 / pxPerIn, replace, hide, clip, isolate: isolate !== undefined ? isolate : (ctx.canvas && isolated.get(ctx.canvas)) || null };
  ctx.save();
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const item of layer.items) drawItem(ctx, item, layer, st);
  }
  if (extra) for (const e of extra) drawItem(ctx, e.item, e.layer, { ...st, isolate: null }); // the copies being dragged are drawn in full
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** True when the box lies wholly outside `clip` even after growing it by `reach` (both in inches). */
const boxOutside = (box, clip, reach) => !box || box[2] + reach < clip[0] || box[0] - reach > clip[2] || box[3] + reach < clip[1] || box[1] - reach > clip[3];

/**
 * Strokes the outline of an item (a path, or every path in a group) with the current strokeStyle / lineWidth (selection and hover).
 * With a `clip` (the visible part, inches) a path that lies wholly outside it, `reach` inches of line included, is skipped.
 */
export function strokeOutline(ctx, item, clip = null, reach = 0) {
  if (item.type === 'group') {
    for (const c of item.items) if (!c.hidden) strokeOutline(ctx, c, clip, reach);
    return;
  }
  if (clip && boxOutside(boxOf(item.subpaths), clip, reach)) return;
  ctx.stroke(pathOf(item.subpaths));
}

/**
 * Adds the outline of an item (every path of a group) to `target`, a Path2D, so that a selection of thousands is stroked once per colour
 * instead of once per path. `clip` and `reach` leave out what is out of sight, as in strokeOutline.
 */
export function addOutline(target, item, clip = null, reach = 0) {
  if (item.type === 'group') {
    for (const c of item.items) if (!c.hidden) addOutline(target, c, clip, reach);
    return;
  }
  if (clip && boxOutside(boxOf(item.subpaths), clip, reach)) return;
  target.addPath(pathOf(item.subpaths));
}

/**
 * The anchor points of a path item (a closed subpath's last point is its start, listed once). With a `clip` (inches), the points of a path
 * that lies wholly outside it, `reach` inches of square included, are left out.
 */
export function anchorPoints(item, clip = null, reach = 0) {
  const out = [];
  if (item.type === 'group') {
    for (const c of item.items) if (!c.hidden) out.push(...anchorPoints(c, clip, reach));
    return out;
  }
  if (clip && boxOutside(boxOf(item.subpaths), clip, reach)) return out;
  for (const sp of item.subpaths) {
    out.push(sp.start);
    const n = sp.closed ? sp.segs.length - 1 : sp.segs.length;
    for (let i = 0; i < n; i++) out.push(sp.segs[i].p);
  }
  return out;
}
