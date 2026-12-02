// L1 · Picking: what is under the pointer (hitTest) and what a dragged rectangle touches (marquee). Pure functions of the
// document (and, for direct selection, the current selection); distances are inches in document space, so the app turns
// its pixel tolerance into inches by the zoom.

import { anchorHandles, subpathAnchors, subpathNearest, pathContains, pathBounds } from '../geom/path.js';
import { segFlatten } from '../geom/seg.js';
import { project } from '../geom/vec.js';

const EMPTY_SELECTION = Object.freeze({ items: Object.freeze([]), anchors: Object.freeze({}) });

// Items inside a document are frozen (immer), so their bounds can be remembered by identity.
const boundsCache = new WeakMap();
function cachedPathBounds(item) {
  if (!Object.isFrozen(item)) return pathBounds(item);
  let b = boundsCache.get(item);
  if (b === undefined) {
    b = pathBounds(item);
    boundsCache.set(item, b);
  }
  return b;
}

/**
 * Visible, unlocked path items from the top of the stack down: [{ item, topId, ancestors }]. Hidden or locked layers,
 * groups and items (and everything inside a hidden / locked group) are left out. topId = the top-level item that holds the
 * path (the path's own id when it sits directly in a layer); ancestors = the ids of the groups around it.
 * `scope` (a group id) is isolation: only the paths inside that group are listed, and its members count as the top-level
 * items (topId = the member that holds the path). A scope that is gone, hidden or locked lists nothing.
 */
function pathsTopDown(doc, scope = null) {
  const out = [];
  const visit = (items, topId, ancestors) => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.hidden || it.locked) continue;
      if (it.type === 'group') visit(it.items, topId ?? it.id, [...ancestors, it.id]);
      else out.push({ item: it, topId: topId ?? it.id, ancestors });
    }
  };
  if (scope) {
    const s = scopeOf(doc, scope);
    if (s) visit(s.group.items, null, s.ancestors);
    return out;
  }
  for (let l = doc.layers.length - 1; l >= 0; l--) {
    const layer = doc.layers[l];
    if (layer.visible === false || layer.locked === true) continue;
    visit(layer.items, null, []);
  }
  return out;
}

/**
 * The isolated group: { group, layer, ancestors } (ancestors = the ids of the groups from the layer down to and including it), or null
 * when there is no such group or it, a group around it or its layer is hidden or locked (nothing inside it can be picked then).
 */
export function scopeOf(doc, id) {
  if (!id) return null;
  const walk = (items, layer, chain) => {
    for (const it of items) {
      if (it.hidden || it.locked) continue;
      if (it.id === id) return it.type === 'group' ? { group: it, layer, ancestors: [...chain, it.id] } : null;
      if (it.type === 'group') {
        const r = walk(it.items, layer, [...chain, it.id]);
        if (r) return r;
      }
    }
    return null;
  };
  for (const layer of doc.layers) {
    if (layer.visible === false || layer.locked === true) continue;
    const r = walk(layer.items, layer, []);
    if (r) return r;
  }
  return null;
}

/** The lists of items that count as "top level" for picking: the layers' items, or (isolation) the members of the scope group. */
function topLists(doc, scope) {
  if (scope) {
    const s = scopeOf(doc, scope);
    return s ? [s.group.items] : [];
  }
  return doc.layers.filter((l) => l.visible !== false && l.locked !== true).map((l) => l.items);
}

function nearBox(b, pt, r) {
  return b && pt[0] >= b[0] - r && pt[0] <= b[2] + r && pt[1] >= b[1] - r && pt[1] <= b[3] + r;
}

/** Nearest outline point over all subpaths of the item: { s, i, t, d } or null. */
function nearestOutline(item, pt) {
  let best = null;
  item.subpaths.forEach((sp, s) => {
    const r = subpathNearest(sp, pt);
    if (r && (!best || r.d < best.d)) best = { s, i: r.i, t: r.t, d: r.d };
  });
  return best;
}

const halfStroke = (item) => (item.style && item.style.stroke ? item.style.stroke.width / 2 : 0);
const hasFill = (item) => !!(item.style && item.style.fill);

/**
 * What is under the point `pt` ([x, y], inches)? `tol` is the pick distance in inches (the app passes pixels / zoom).
 * Returns the topmost hit or null:
 *   { id, topId, leaf, kind: 'fill' | 'stroke' | 'anchor' | 'handle' | 'segment', s?, a?, i?, t?, which?, d? }
 *   leaf  = the path item that was hit;   topId = the top-level item that holds it (a group when the path is inside one);
 *   id    = what to select in this mode: topId in 'object' mode (a group selects as a whole), leaf in 'direct' mode;
 *   s, a, i, t = subpath, anchor, segment index and the parameter on that segment (stroke / segment hits: s, i, t;
 *   anchor hits: s, a; handle hits: s, a, which = 'in' | 'out');   d = distance in inches to the outline / anchor / handle.
 * Hidden or locked items and layers are never hit.
 * opts.mode 'object' (default): per item from the top down, a stroke hit (within tol + half the stroke width), else a
 *   fill hit (the item has a fill and the point is inside it by its fill rule). Unfilled shapes are not hit inside.
 * opts.mode 'direct': first the anchors and handles of the SELECTED paths (opts.selection = { items, anchors }: a path is
 *   selected when it or a group around it is in selection.items; handles are those of the anchors listed in
 *   selection.anchors; the nearest within tol wins, an anchor beats a handle at equal distance); then, per item from the top
 *   down, a segment hit (within tol + half the stroke width) and then a fill hit. Direct hits reach inside groups.
 * opts.outline true (Outline view): only the outline is hit (within tol; stroke width is ignored), never a fill.
 * opts.scope (a group id): isolation, only what is inside that group can be hit (see pathsTopDown).
 */
export function hitTest(doc, pt, tol = 0, opts = {}) {
  const direct = opts.mode === 'direct';
  const outline = !!opts.outline;
  const sel = opts.selection || EMPTY_SELECTION;
  const paths = pathsTopDown(doc, opts.scope || null);
  const T = Math.max(0, tol);
  const result = (p, kind, extra) => ({ id: direct ? p.item.id : p.topId, topId: p.topId, leaf: p.item.id, kind, ...extra });

  if (direct) {
    const selectedItems = new Set(sel.items || []);
    for (const p of paths) {
      if (!selectedItems.has(p.item.id) && !p.ancestors.some((g) => selectedItems.has(g))) continue;
      let best = null;
      const wantedHandles = (sel.anchors && sel.anchors[p.item.id]) || [];
      p.item.subpaths.forEach((sp, s) => {
        const anchors = subpathAnchors(sp);
        anchors.forEach((q, a) => {
          const d = Math.hypot(q[0] - pt[0], q[1] - pt[1]);
          if (d <= T && (!best || d < best.d || (d === best.d && best.kind === 'handle'))) best = { kind: 'anchor', s, a, d };
        });
        for (const [ws, wa] of wantedHandles) {
          if (ws !== s || wa < 0 || wa >= anchors.length) continue;
          const h = anchorHandles(sp, wa);
          for (const which of ['in', 'out']) {
            const hp = h[which];
            if (!hp) continue;
            if (Math.hypot(hp[0] - anchors[wa][0], hp[1] - anchors[wa][1]) < 1e-9) continue; // retracted: sits on the anchor
            const d = Math.hypot(hp[0] - pt[0], hp[1] - pt[1]);
            if (d <= T && (!best || d < best.d)) best = { kind: 'handle', s, a: wa, which, d };
          }
        }
      });
      if (best) {
        const { kind, ...rest } = best;
        return result(p, kind, rest);
      }
    }
  }

  for (const p of paths) {
    const reach = T + (outline ? 0 : halfStroke(p.item));
    const box = cachedPathBounds(p.item);
    if (!nearBox(box, pt, reach)) continue;
    const near = nearestOutline(p.item, pt);
    const strokeable = outline || direct || !!(p.item.style && p.item.style.stroke);
    if (near && near.d <= reach && strokeable) return result(p, direct ? 'segment' : 'stroke', near);
    if (!outline && hasFill(p.item) && nearBox(box, pt, 0) && pathContains(p.item, pt)) return result(p, 'fill', {});
  }
  return null;
}

/**
 * Everything under the point, top-most first, one entry per object (select-behind cycles through it): the hits hitTest would give in
 * 'object' mode, [{ id, topId, leaf, kind: 'fill' | 'stroke', s?, i?, t?, d? }]. A group counts once (its top-most hit). Takes the
 * same options as hitTest (outline, scope); 'direct' mode is not meant here.
 */
export function hitStack(doc, pt, tol = 0, opts = {}) {
  const outline = !!opts.outline;
  const T = Math.max(0, tol);
  const out = [];
  const seen = new Set();
  for (const p of pathsTopDown(doc, opts.scope || null)) {
    if (seen.has(p.topId)) continue;
    const reach = T + (outline ? 0 : halfStroke(p.item));
    const box = cachedPathBounds(p.item);
    if (!nearBox(box, pt, reach)) continue;
    const near = nearestOutline(p.item, pt);
    const strokeable = outline || !!(p.item.style && p.item.style.stroke);
    let hit = null;
    if (near && near.d <= reach && strokeable) hit = { id: p.topId, topId: p.topId, leaf: p.item.id, kind: 'stroke', ...near };
    else if (!outline && hasFill(p.item) && nearBox(box, pt, 0) && pathContains(p.item, pt)) hit = { id: p.topId, topId: p.topId, leaf: p.item.id, kind: 'fill' };
    if (hit) {
      seen.add(p.topId);
      out.push(hit);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// marquee

/** [x0, y0, x1, y1] with x0 <= x1 and y0 <= y1, from a corner pair array or { x, y, w, h }. */
function normRect(rect) {
  let [x0, y0, x1, y1] = Array.isArray(rect) ? rect : [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h];
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y0 > y1) [y0, y1] = [y1, y0];
  return [x0, y0, x1, y1];
}

const inRect = (p, r) => p[0] >= r[0] && p[0] <= r[2] && p[1] >= r[1] && p[1] <= r[3];

/** Does the segment a-b touch the closed rectangle r? (Liang-Barsky clipping.) */
function segmentTouchesRect(a, b, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a[0] - r[0]) && clip(dx, r[2] - a[0]) && clip(-dy, a[1] - r[1]) && clip(dy, r[3] - a[1]);
}

/** Distance from the point to the closed rectangle r (0 inside). */
function pointRectDistance(p, r) {
  return Math.hypot(Math.max(r[0] - p[0], 0, p[0] - r[2]), Math.max(r[1] - p[1], 0, p[1] - r[3]));
}

/** Distance from the point p to the segment a-b. */
function pointSegmentDistance(p, a, b) {
  const t = project(p, a, b).t;
  const c = t <= 0 ? a : t >= 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return Math.hypot(p[0] - c[0], p[1] - c[1]);
}

/** Distance between the segment a-b and the closed rectangle r (0 when they touch). Two convex shapes that do not meet are
 *  closest at an end of the segment or a corner of the rectangle. */
function segmentRectDistance(a, b, r) {
  if (segmentTouchesRect(a, b, r)) return 0;
  let d = Math.min(pointRectDistance(a, r), pointRectDistance(b, r));
  for (const c of [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]]) d = Math.min(d, pointSegmentDistance(c, a, b));
  return d;
}

/** Does any part of the path item (outline widened by half the stroke, or filled area) touch the rectangle? */
function pathTouchesRect(item, rect) {
  const pad = halfStroke(item);
  const b = cachedPathBounds(item);
  if (!b || b[2] < rect[0] - pad || b[0] > rect[2] + pad || b[3] < rect[1] - pad || b[1] > rect[3] + pad) return false;
  const near = (a, c) => (pad > 0 ? segmentRectDistance(a, c, rect) <= pad : segmentTouchesRect(a, c, rect));
  for (const sp of item.subpaths) {
    if (pointRectDistance(sp.start, rect) <= pad) return true;
    let p0 = sp.start;
    for (const s of sp.segs) {
      if (s.k === 'L') {
        if (near(p0, s.p)) return true;
      } else {
        let prev = p0;
        for (const q of segFlatten(p0, s, 1e-4)) {
          if (near(prev, q)) return true;
          prev = q;
        }
      }
      p0 = s.p;
    }
  }
  // no outline within reach of the rectangle: it is either wholly inside the filled area or wholly outside it
  return hasFill(item) && pathContains(item, [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2]);
}

/**
 * What a dragged rectangle selects: a selection { items: [id...], anchors: { [pathId]: [[s, a], ...] } }.
 * rect = [x0, y0, x1, y1] (any two opposite corners, inches) or { x, y, w, h }.
 *  - mode 'object' (default): the top-level items (a group counts as a whole) with any part touching the rectangle: an
 *    outline (widened by half the stroke, as with round joins) crossing or inside it, or a filled area containing it.
 *    Paint order, bottom to top.
 *  - mode 'direct': the anchors inside the rectangle, in every visible unlocked path (groups are entered); `items` lists
 *    the paths that have at least one.
 * Hidden or locked items and layers are left out. `scope` (a group id) is isolation: only the members of that group count (as the
 * top-level items), or in 'direct' mode only the anchors of the paths inside it.
 */
export function marquee(doc, rect, mode = 'object', scope = null) {
  const r = normRect(rect);
  const items = [];
  const anchors = {};
  if (mode === 'direct') {
    for (const p of pathsTopDown(doc, scope).reverse()) {
      const picked = [];
      p.item.subpaths.forEach((sp, s) => {
        subpathAnchors(sp).forEach((q, a) => {
          if (inRect(q, r)) picked.push([s, a]);
        });
      });
      if (picked.length) {
        items.push(p.item.id);
        anchors[p.item.id] = picked;
      }
    }
    return { items, anchors };
  }
  const groupTouches = (g) => g.items.some((c) => !c.hidden && !c.locked && (c.type === 'group' ? groupTouches(c) : pathTouchesRect(c, r)));
  for (const list of topLists(doc, scope)) {
    for (const it of list) {
      if (it.hidden || it.locked) continue;
      if (it.type === 'group' ? groupTouches(it) : pathTouchesRect(it, r)) items.push(it.id);
    }
  }
  return { items, anchors };
}

// ---------------------------------------------------------------------------------------------------------------
// lasso

/** Is the point inside the polygon `poly` ([[x, y], ...], any winding; an implicit closing edge)? Even-odd rule. */
export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Do the segments a-b and c-d cross (touching counts)? */
function segmentsCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * What a freehand loop picks: { items, anchors, segments } - the anchors of every visible unlocked path (groups are entered) whose
 * point lies inside the loop (`poly`, [[x, y], ...] in inches; the loop closes itself), `items` the paths that have at least one,
 * and `segments` { [pathId]: [[s, i], ...] } the segments the loop's outline crosses on a path that has no anchor inside it.
 * `scope` is isolation, as in marquee. Hidden or locked items and layers are left out. Paint order, bottom to top.
 */
export function lassoPick(doc, poly, scope = null) {
  const items = [];
  const anchors = {};
  const segments = {};
  if (!poly || poly.length < 3) return { items, anchors, segments };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const q of poly) {
    x0 = Math.min(x0, q[0]);
    y0 = Math.min(y0, q[1]);
    x1 = Math.max(x1, q[0]);
    y1 = Math.max(y1, q[1]);
  }
  for (const p of pathsTopDown(doc, scope).reverse()) {
    const b = cachedPathBounds(p.item);
    if (!b || b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) continue;
    const picked = [];
    p.item.subpaths.forEach((sp, s) => {
      subpathAnchors(sp).forEach((q, a) => {
        if (pointInPolygon(q, poly)) picked.push([s, a]);
      });
    });
    if (picked.length) {
      items.push(p.item.id);
      anchors[p.item.id] = picked;
      continue;
    }
    const crossed = [];
    p.item.subpaths.forEach((sp, s) => {
      let p0 = sp.start;
      sp.segs.forEach((seg, i) => {
        let prev = p0;
        const pts = seg.k === 'L' ? [seg.p] : segFlatten(p0, seg, 1e-3);
        let hit = false;
        for (const q of pts) {
          for (let k = 0; k < poly.length && !hit; k++) hit = segmentsCross(prev, q, poly[k], poly[(k + 1) % poly.length]);
          prev = q;
          if (hit) break;
        }
        if (hit) crossed.push([s, i]);
        p0 = seg.p;
      });
    });
    if (crossed.length) {
      items.push(p.item.id);
      segments[p.item.id] = crossed;
    }
  }
  return { items, anchors, segments };
}
