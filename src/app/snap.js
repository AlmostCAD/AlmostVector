/**
 * Snapping and smart guides: where a point that is being placed or moved really lands, and the guides that say so.
 *
 * A tool asks a snapper when its gesture starts and uses it on every move (it never changes the document itself):
 *
 *   const snap = createSnapper(app, { exclude: new Set(ids) });   // what moves is left out of the targets
 *   const p = snap.point(pt, e);                                   // a point being placed: Pen click, shape corner, a dragged anchor
 *   const d = snap.move(keys, [dx, dy], e);                        // a set of points moving by a delta: Selection move
 *   snap.draw(ctx, view);                                          // in drawOverlay: the marker, the guide lines, the small label
 *
 * What a point can snap to (document inches, Y up):
 *   - points (`prefs.snapPoints`): the anchors and the arc centres of the other objects, the centre, the four corners and the four
 *     edge midpoints of their boxes, the corners and the centre of the artboards, and where two paths cross near the pointer;
 *   - guides (`prefs.smartGuides`): the horizontal or the vertical line through any of those points, drawn thin in the guide colour
 *     with a short word ("anchor", "center", "align" ...);
 *   - the user's guides (View > Guides), with the points: any key within the distance of a guide line is pulled onto it, one axis at a
 *     time (`guideLines`; hidden guides do not pull);
 *   - the grid (`prefs.snapGrid`): the lines the stage draws, that is the finest level whose lines are at least 7 pixels apart.
 * The distance is `prefs.snapTolPx` screen pixels (view.toDocLen), so it feels the same at every zoom. `prefs.snapping` is the master
 * switch (F3, View > Snapping): off, none of it pulls, in the middle of a drag too; the three switches above keep their own state. Ctrl
 * does NOT turn snapping off (D150): in the Pen it means "grab points". Everything except createSnapper and drawSnap is plain
 * functions over numbers and a document, so test/app-snap.test.mjs runs them in Node.
 */
import { boundsOf } from './docindex.js';
import { anchorCount, anchorPoint } from '../core/geom/path.js';
import { arcInfo } from '../core/geom/arc.js';
import { segBounds } from '../core/geom/seg.js';
import { segIntersections } from '../core/geom/intersect.js';

/** The kinds of snap point, best first: where two lie on one spot the earlier kind is the one named. */
export const KINDS = Object.freeze(['anchor', 'intersect', 'center', 'corner', 'midpoint']);
const RANK = Object.fromEntries(KINDS.map((k, i) => [k, i]));

/** The grid lines the stage leaves out below this many pixels are not snapped to either (stage.js drawGrid). */
export const MIN_GRID_PX = 7;
const MAX_TARGETS = 60000; // a drawing with more points than this snaps to the first ones only
const MAX_KEY_ANCHORS = 40; // a moving selection offers its own anchors as snap points when it has this many or fewer
const MAX_NEAR_SEGS = 24; // segments looked at for crossings near the pointer
const BIG_RADIUS = 1e5; // an arc whose centre is further away than this (inches) is a line for our purposes
const EPS = 1e-9;
const NONE = Object.freeze([]);

// ───────────────────────────── the points a thing can snap to ─────────────────────────────

/** The nine points of a box [minx, miny, maxx, maxy]: four corners, four edge midpoints and the centre, as { p, kind }. */
export function boxPoints(b) {
  const [x0, y0, x1, y1] = b;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return [
    { p: [x0, y0], kind: 'corner' }, { p: [x1, y0], kind: 'corner' }, { p: [x1, y1], kind: 'corner' }, { p: [x0, y1], kind: 'corner' },
    { p: [cx, y0], kind: 'midpoint' }, { p: [x1, cy], kind: 'midpoint' }, { p: [cx, y1], kind: 'midpoint' }, { p: [x0, cy], kind: 'midpoint' },
    { p: [cx, cy], kind: 'center' },
  ];
}

/**
 * Every point of the drawing that something can snap to: [{ p: [x, y], kind, id }].
 *   region      [minx, miny, maxx, maxy]: only objects and points in here (the window, a little bigger); null = all
 *   exclude     Set of item ids that are left out completely (what is being moved)
 *   noBox       Set of item ids whose box points are left out but whose anchors count (the path an anchor is being dragged on)
 *   skipAnchor  (pathId, subpathIndex, anchorIndex) => true for an anchor that is not a target (the ones being dragged)
 * Hidden objects and objects on hidden layers are not targets; locked ones are (they can be seen and aligned to).
 */
export function collectTargets(doc, { region = null, exclude = null, noBox = null, skipAnchor = null, limit = MAX_TARGETS } = {}) {
  const out = [];
  const inside = region ? (p) => p[0] >= region[0] && p[0] <= region[2] && p[1] >= region[1] && p[1] <= region[3] : () => true;
  const push = (p, kind, id) => {
    if (out.length < limit && inside(p)) out.push({ p: [p[0], p[1]], kind, id });
  };
  const visit = (item) => {
    if (item.hidden || exclude?.has(item.id)) return;
    const b = boundsOf(item);
    if (!b) return;
    if (region && (b[2] < region[0] || b[0] > region[2] || b[3] < region[1] || b[1] > region[3])) return;
    if (!noBox?.has(item.id)) for (const t of boxPoints(b)) push(t.p, t.kind, item.id);
    if (item.type === 'group') {
      for (const child of item.items) visit(child);
      return;
    }
    item.subpaths.forEach((sp, s) => {
      const n = anchorCount(sp);
      for (let a = 0; a < n; a++) if (!skipAnchor || !skipAnchor(item.id, s, a)) push(anchorPoint(sp, a), 'anchor', item.id);
      let p0 = sp.start;
      for (const seg of sp.segs) {
        if (seg.k === 'A') {
          const info = arcInfo(p0, seg.p, seg.b);
          if (info && info.r < BIG_RADIUS) push(info.c, 'center', item.id);
        }
        p0 = seg.p;
      }
    });
  };
  for (const layer of doc.layers) {
    if (layer.visible === false) continue;
    for (const item of layer.items) visit(item);
  }
  for (const ab of doc.artboards || []) {
    const [x0, y0, x1, y1] = [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h];
    for (const p of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) push(p, 'corner', ab.id);
    push([(x0 + x1) / 2, (y0 + y1) / 2], 'center', ab.id);
  }
  return out;
}

/** The targets sorted for fast asking; two on one spot become one (the better kind). */
export function buildIndex(targets) {
  const best = new Map();
  for (const t of targets) {
    const key = `${Math.round(t.p[0] * 1e6)},${Math.round(t.p[1] * 1e6)}`;
    const old = best.get(key);
    if (!old || RANK[t.kind] < RANK[old.kind]) best.set(key, t);
  }
  const list = [...best.values()];
  return { list, byX: list.slice().sort((a, b) => a.p[0] - b.p[0]), byY: list.slice().sort((a, b) => a.p[1] - b.p[1]) };
}

/** Index of the first element whose coordinate on `axis` (0 = x, 1 = y) is at least v. */
function lowerBound(arr, axis, v) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].p[axis] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The target nearest to point k within tol (straight-line distance): { target, d } or null. `extra` = more targets (crossings). */
export function nearestTarget(index, k, tol, extra = NONE) {
  let best = null;
  let bd = Infinity;
  const consider = (t) => {
    const d = Math.hypot(t.p[0] - k[0], t.p[1] - k[1]);
    if (d > tol) return;
    if (d < bd - 1e-12 || (Math.abs(d - bd) <= 1e-12 && RANK[t.kind] < RANK[best.kind])) {
      best = t;
      bd = d;
    }
  };
  const arr = index.byX;
  for (let i = lowerBound(arr, 0, k[0] - tol); i < arr.length && arr[i].p[0] <= k[0] + tol; i++) consider(arr[i]);
  for (const t of extra) consider(t);
  return best ? { target: best, d: bd } : null;
}

/** The target whose coordinate on `axis` is nearest to k's within tol; a tie goes to the one nearer along the other axis (a shorter guide). */
function alignTarget(index, axis, k, tol, extra) {
  const arr = axis === 0 ? index.byX : index.byY;
  const other = 1 - axis;
  let best = null;
  let bd = Infinity;
  let bo = Infinity;
  const consider = (t) => {
    const d = Math.abs(t.p[axis] - k[axis]);
    if (d > tol) return;
    const o = Math.abs(t.p[other] - k[other]);
    if (d < bd - EPS || (d <= bd + EPS && o < bo)) {
      best = t;
      bd = d;
      bo = o;
    }
  };
  for (let i = lowerBound(arr, axis, k[axis] - tol); i < arr.length && arr[i].p[axis] <= k[axis] + tol; i++) consider(arr[i]);
  for (const t of extra) consider(t);
  return best;
}

/** Where two paths cross, or one path crosses itself, within `tol` of `pt`: [{ p, kind: 'intersect' }]. Only the segments near the pointer are looked at. */
export function intersectionsNear(doc, pt, tol, { exclude = null } = {}) {
  const box = [pt[0] - tol, pt[1] - tol, pt[0] + tol, pt[1] + tol];
  const segs = [];
  const visit = (item) => {
    if (item.hidden || exclude?.has(item.id) || segs.length >= MAX_NEAR_SEGS) return;
    const b = boundsOf(item);
    if (!b || b[2] < box[0] || b[0] > box[2] || b[3] < box[1] || b[1] > box[3]) return;
    if (item.type === 'group') {
      for (const child of item.items) visit(child);
      return;
    }
    item.subpaths.forEach((sp, s) => {
      let p0 = sp.start;
      sp.segs.forEach((seg, i) => {
        const sb = segBounds(p0, seg);
        if (sb[2] >= box[0] && sb[0] <= box[2] && sb[3] >= box[1] && sb[1] <= box[3] && segs.length < MAX_NEAR_SEGS) segs.push({ key: `${item.id}:${s}`, i, n: sp.segs.length, closed: sp.closed, p0, seg });
        p0 = seg.p;
      });
    });
  };
  for (const layer of doc.layers) {
    if (layer.visible === false) continue;
    for (const item of layer.items) visit(item);
  }
  const out = [];
  for (let a = 0; a < segs.length; a++) {
    for (let b = a + 1; b < segs.length; b++) {
      const A = segs[a];
      const B = segs[b];
      if (A.key === B.key) {
        const gap = Math.abs(A.i - B.i);
        if (gap === 1 || (A.closed && gap === A.n - 1)) continue; // neighbours only meet at their shared anchor
      }
      for (const h of segIntersections(A.p0, A.seg, B.p0, B.seg)) {
        if (Math.hypot(h.p[0] - pt[0], h.p[1] - pt[1]) <= tol) out.push({ p: [h.p[0], h.p[1]], kind: 'intersect' });
      }
    }
  }
  return out;
}

// ───────────────────────────── the user's guides ─────────────────────────────

/**
 * The user's guides as lines to snap to: [{ axis: 0 | 1, at }] where axis 0 is a vertical line (an X value) and 1 a horizontal one (a Y
 * value). `visible` false (View > Guides > Hide Guides) gives none: what cannot be seen does not pull.
 */
export function guideLines(doc, visible = true) {
  if (!visible || !Array.isArray(doc?.guides)) return NONE;
  return doc.guides.map((g) => ({ axis: g.axis === 'v' ? 0 : 1, at: g.at }));
}

/** The line of `lines` on `axis` nearest to coordinate v within tol: { at, d } or null. */
function nearestLine(lines, axis, v, tol) {
  let best = null;
  for (const l of lines) {
    if (l.axis !== axis) continue;
    const d = Math.abs(l.at - v);
    if (d <= tol && (!best || d < best.d - 1e-12)) best = { at: l.at, d };
  }
  return best;
}

// ───────────────────────────── the grid ─────────────────────────────

/** The grid to snap to, { x, y, step } from the artboard's corner (or the ruler origin: `ox`, `oy`), or null (Snap to Grid is off, or no level of the grid is wide enough to be drawn). */
export function gridSpec(prefs, view, artboard) {
  if (!prefs.snapGrid || !(prefs.gridSize > 0) || !artboard) return null;
  const div = Math.max(1, Math.round(prefs.gridDivisions));
  const minor = prefs.gridSize / div;
  const step = div > 1 && minor * view.s >= MIN_GRID_PX ? minor : prefs.gridSize * view.s >= MIN_GRID_PX ? prefs.gridSize : 0;
  return step > 0 ? { x: artboard.ox ?? artboard.x, y: artboard.oy ?? artboard.y, step } : null; // the grid counts from the ruler origin (guides.js)
}

const clean = (v) => Math.round(v * 1e9) / 1e9;

// ───────────────────────────── asking ─────────────────────────────

const newResult = () => ({ dx: 0, dy: 0, x: false, y: false, tx: 0, ty: 0, how: [null, null], hit: null, guides: [], at: null });

/**
 * Pulls moving points to the targets. `keys` = the points that move together, where the pointer has them now (a single point for a
 * click or a corner). Options: tol (inches), points, guides, grid ({x, y, step} or null), axes ('xy' | 'x' | 'y': a handle that only moves
 * along one axis), extra (more targets: crossings), lines (the user's guides, see guideLines; they pull one axis at a time, after a caught
 * point and before the Smart Guide lines).
 *
 * Returns { dx, dy, x, y, tx, ty, how, hit, guides, at }: add (dx, dy) to the keys. `x` / `y` say the axis was pulled, and `tx` / `ty` are
 * then the exact coordinate it was pulled to; `how` = [what pulled x, what pulled y]: 'point' | 'align' | 'grid'. `hit` = { p, kind } when
 * a point was caught (both axes at once), `guides` = the lines to draw: { axis, at, lo, hi, kind: 'align' }; `at` = where the key that was
 * pulled ends up. `how` is 'guide' for an axis pulled onto a user guide.
 */
export function snapKeys(index, keys, { tol, points = true, guides = true, grid = null, axes = 'xy', extra = NONE, lines = NONE } = {}) {
  const res = newResult();
  const wantX = axes.includes('x');
  const wantY = axes.includes('y');
  if (!keys.length || !(tol > 0) || (!wantX && !wantY)) return res;
  const finish = (key) => {
    res.at = [key[0] + res.dx, key[1] + res.dy];
    return res;
  };
  // 1. a point: the key nearest to a target, straight-line distance
  if (points && wantX && wantY) {
    let best = null;
    for (const k of keys) {
      const n = nearestTarget(index, k, tol, extra);
      if (n && (!best || n.d < best.d - 1e-12)) best = { ...n, key: k };
    }
    if (best) {
      res.dx = best.target.p[0] - best.key[0];
      res.dy = best.target.p[1] - best.key[1];
      res.x = res.y = true;
      res.how = ['point', 'point'];
      res.tx = best.target.p[0];
      res.ty = best.target.p[1];
      res.hit = { p: [best.target.p[0], best.target.p[1]], kind: best.target.kind };
      return finish(best.key);
    }
  }
  // 1b. a guide of the user's, one axis at a time
  const ruled = [null, null];
  if (lines.length) {
    for (const axis of [0, 1]) {
      if (!(axis === 0 ? wantX : wantY)) continue;
      let best = null;
      for (const k of keys) {
        const n = nearestLine(lines, axis, k[axis], tol);
        if (n && (!best || n.d < best.d - 1e-12)) best = { ...n, key: k };
      }
      if (!best) continue;
      ruled[axis] = best;
      res.how[axis] = 'guide';
      if (axis === 0) {
        res.dx = best.at - best.key[0];
        res.x = true;
        res.tx = best.at;
      } else {
        res.dy = best.at - best.key[1];
        res.y = true;
        res.ty = best.at;
      }
    }
  }
  // 2. a line through a target, one axis at a time
  const lined = [null, null];
  if (guides || (points && !(wantX && wantY))) {
    for (const axis of [0, 1]) {
      if (!(axis === 0 ? wantX : wantY) || ruled[axis]) continue;
      let best = null;
      for (const k of keys) {
        const t = alignTarget(index, axis, k, tol, extra);
        if (!t) continue;
        const delta = t.p[axis] - k[axis];
        if (!best || Math.abs(delta) < Math.abs(best.delta) - 1e-12) best = { delta, target: t, key: k };
      }
      if (!best) continue;
      lined[axis] = best;
      res.how[axis] = 'align';
      if (axis === 0) {
        res.dx = best.delta;
        res.x = true;
        res.tx = best.target.p[0];
      } else {
        res.dy = best.delta;
        res.y = true;
        res.ty = best.target.p[1];
      }
    }
  }
  // 3. the grid, for the axes that are still free
  const gridded = [null, null];
  if (grid) {
    for (const axis of [0, 1]) {
      if (!(axis === 0 ? wantX : wantY) || (axis === 0 ? res.x : res.y)) continue;
      const origin = axis === 0 ? grid.x : grid.y;
      let best = null;
      for (const k of keys) {
        const g = clean(origin + Math.round((k[axis] - origin) / grid.step) * grid.step);
        const delta = g - k[axis];
        if (Math.abs(delta) <= tol && (!best || Math.abs(delta) < Math.abs(best.delta) - 1e-12)) best = { delta, key: k, g };
      }
      if (!best) continue;
      gridded[axis] = best;
      res.how[axis] = 'grid';
      if (axis === 0) {
        res.dx = best.delta;
        res.x = true;
        res.tx = best.g;
      } else {
        res.dy = best.delta;
        res.y = true;
        res.ty = best.g;
      }
    }
  }
  if (!res.x && !res.y) return res;
  // 4. the lines to draw, now that both axes are final
  const keyOf = ruled[0]?.key || ruled[1]?.key || lined[0]?.key || lined[1]?.key || gridded[0]?.key || gridded[1]?.key;
  for (const axis of [0, 1]) {
    const L = lined[axis];
    if (!L) continue;
    const at = L.target.p[axis];
    const k = [L.key[0] + res.dx, L.key[1] + res.dy];
    const spans = [k[1 - axis]];
    const arr = axis === 0 ? index.byX : index.byY;
    for (let i = lowerBound(arr, axis, at - 1e-7); i < arr.length && arr[i].p[axis] <= at + 1e-7; i++) spans.push(arr[i].p[1 - axis]);
    for (const t of extra) if (Math.abs(t.p[axis] - at) <= 1e-7) spans.push(t.p[1 - axis]);
    res.guides.push({ axis: axis === 0 ? 'x' : 'y', at, lo: Math.min(...spans), hi: Math.max(...spans), kind: 'align' });
  }
  return finish(keyOf);
}

/**
 * Like snapKeys, for a move that is held to one direction `u` (a unit vector; Shift): the keys sit at `keys0[i] + s * u` and only the
 * distance s may change. The moving points are pulled to where the line through a target (vertical or horizontal) crosses their
 * path, or to the grid line that does. Options as snapKeys. Returns { s, x, y, hit, guides, at } (`at` = the pulled key's new place).
 */
export function snapAlong(index, keys0, u, s, { tol, guides = true, points = true, grid = null, extra = NONE, lines = NONE } = {}) {
  const res = { s, x: false, y: false, how: [null, null], hit: null, guides: [], at: null };
  if (!keys0.length || !(tol > 0) || !(guides || points || grid || lines.length)) return res;
  let best = null; // { ds, axis, target, key, gridAt, lineAt }
  const take = (cand) => {
    if (!best || Math.abs(cand.ds) < Math.abs(best.ds) - 1e-12) best = cand;
  };
  for (const k0 of keys0) {
    const cur = [k0[0] + s * u[0], k0[1] + s * u[1]];
    for (const axis of [0, 1]) {
      const ua = Math.abs(u[axis]);
      if (ua < 1e-9) continue; // moving along the other axis: this axis never changes
      const w = tol * ua;
      const arr = axis === 0 ? index.byX : index.byY;
      // a line through a target (Smart Guides), or only a target that the path really runs through (Snap to Point alone)
      const consider = (t) => {
        const sNew = (t.p[axis] - k0[axis]) / u[axis];
        if (!guides && Math.hypot(k0[0] + sNew * u[0] - t.p[0], k0[1] + sNew * u[1] - t.p[1]) > tol) return;
        take({ ds: sNew - s, axis, target: t, key: k0 });
      };
      if (guides || points) {
        for (let i = lowerBound(arr, axis, cur[axis] - w); i < arr.length && arr[i].p[axis] <= cur[axis] + w; i++) consider(arr[i]);
        for (const t of extra) if (Math.abs(t.p[axis] - cur[axis]) <= w) consider(t);
      }
      if (grid) {
        const origin = axis === 0 ? grid.x : grid.y;
        const g = clean(origin + Math.round((cur[axis] - origin) / grid.step) * grid.step);
        if (Math.abs(g - cur[axis]) <= w) take({ ds: (g - k0[axis]) / u[axis] - s, axis, gridAt: g, key: k0 });
      }
      for (const l of lines) if (l.axis === axis && Math.abs(l.at - cur[axis]) <= w) take({ ds: (l.at - k0[axis]) / u[axis] - s, axis, lineAt: l.at, key: k0 });
    }
  }
  if (!best) return res;
  res.s = s + best.ds;
  const key = [best.key[0] + res.s * u[0], best.key[1] + res.s * u[1]];
  res.at = key;
  if (best.axis === 0) res.x = true;
  else res.y = true;
  if (best.target) {
    res.how[best.axis] = 'align';
    const at = best.target.p[best.axis];
    const cross = key[1 - best.axis];
    const other = best.target.p[1 - best.axis];
    res.guides.push({ axis: best.axis === 0 ? 'x' : 'y', at, lo: Math.min(cross, other), hi: Math.max(cross, other), kind: 'align' });
    // both lines through the target met on the path: that is the point itself
    const onPoint = Math.abs(key[1 - best.axis] - other) <= 1e-7;
    if (onPoint) res.hit = { p: [best.target.p[0], best.target.p[1]], kind: best.target.kind };
  } else res.how = best.axis === 0 ? [best.lineAt !== undefined ? 'guide' : 'grid', null] : [null, best.lineAt !== undefined ? 'guide' : 'grid'];
  return res;
}

// ───────────────────────────── keys of a moving selection ─────────────────────────────

/** The points of a box that move with a selection: four corners, four midpoints, the centre. */
export const boxKeys = (b) => boxPoints(b).map((t) => t.p);

/** The anchors of these items (groups opened), or null when there are more than `max` (then only the box points are offered). */
export function anchorKeys(items, max = MAX_KEY_ANCHORS) {
  const out = [];
  let over = false;
  const visit = (item) => {
    if (over) return;
    if (item.type === 'group') {
      item.items.forEach(visit);
      return;
    }
    for (const sp of item.subpaths) {
      const n = anchorCount(sp);
      if (out.length + n > max) {
        over = true;
        return;
      }
      for (let a = 0; a < n; a++) out.push(anchorPoint(sp, a));
    }
  };
  items.forEach(visit);
  return over ? null : out;
}

// ───────────────────────────── the snapper a tool holds ─────────────────────────────

/**
 * A snapper for one gesture (or, for the Pen, for as long as the tool is active). It reads the preferences, the view and the document
 * each time it is asked, so a switch in the View menu or a command run in between takes effect at once, and it rebuilds its targets
 * only when the document or the view has changed.
 *
 *   exclude / noBox / skipAnchor   see collectTargets
 *   crossings                      also snap to where paths cross near the pointer (point queries only; default true)
 */
export function createSnapper(app, { exclude = null, noBox = null, skipAnchor = null, crossings = true } = {}) {
  let cache = null; // { doc, sig, index }

  const setup = () => {
    const prefs = app.prefs;
    if (prefs.snapping === false) return { points: false, guides: false, grid: null, tol: 0, off: true, lines: NONE };
    const grid = gridSpec(prefs, app.view, app.activeArtboard?.());
    const lines = prefs.snapPoints ? guideLines(app.doc, app.guidesUi?.visible !== false) : NONE; // the user's guides pull with Snap to Point
    return { points: !!prefs.snapPoints, guides: !!prefs.smartGuides, grid, lines, tol: app.view.toDocLen(prefs.snapTolPx || 6) };
  };
  const indexFor = (tol) => {
    const v = app.view;
    const sig = `${v.zoom}|${v.ox}|${v.oy}|${v.w}|${v.h}`;
    if (!cache || cache.doc !== app.doc || cache.sig !== sig) {
      const [x0, y0, x1, y1] = v.visibleBounds();
      const pad = 20 * tol;
      const region = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
      cache = { doc: app.doc, sig, index: buildIndex(collectTargets(app.doc, { region, exclude, noBox, skipAnchor })) };
    }
    return cache.index;
  };

  return {
    /** What the last question found (for draw), or null. */
    last: null,
    /** True when something would snap now (the master switch and at least one of the three switches are on). */
    active() {
      const s = setup();
      return s.points || s.guides || !!s.grid || s.lines.length > 0;
    },

    /**
     * The place a point being put down really lands. `axes` limits it to one axis ('x' | 'y'); `along: { base, u }` holds the point to the
     * straight line from `base` in direction `u` (Shift): it then only slides along that line.
     */
    point(pt, e, { axes = 'xy', along = null } = {}) {
      this.last = null;
      const s = setup();
      if (!s.points && !s.guides && !s.grid && !s.lines.length) return pt;
      const index = indexFor(s.tol);
      const extra = s.points && crossings && axes === 'xy' ? intersectionsNear(app.doc, pt, s.tol, { exclude }) : NONE;
      if (along) {
        const dist = (pt[0] - along.base[0]) * along.u[0] + (pt[1] - along.base[1]) * along.u[1];
        const r = snapAlong(index, [along.base], along.u, dist, { tol: s.tol, points: s.points, guides: s.guides, grid: s.grid, extra, lines: s.lines });
        if (!r.at) return pt;
        this.last = { ...r, labels: s.guides };
        return r.at;
      }
      const r = snapKeys(index, [pt], { tol: s.tol, points: s.points, guides: s.guides, grid: s.grid, axes, extra, lines: s.lines });
      if (!r.x && !r.y) return pt;
      this.last = { ...r, labels: s.guides };
      return [r.x ? r.tx : pt[0], r.y ? r.ty : pt[1]];
    },

    /**
     * The delta a moving set really moves by. `keys` = the points that move, where they were when the gesture began; `delta` = [dx, dy]
     * as the pointer asks. `along: u` holds the move to that direction (Shift); `delta` is then already on it.
     */
    move(keys, delta, e, { along = null } = {}) {
      this.last = null;
      if (!keys.length) return delta;
      const s = setup();
      if (!s.points && !s.guides && !s.grid && !s.lines.length) return delta;
      const index = indexFor(s.tol);
      if (along) {
        const dist = delta[0] * along[0] + delta[1] * along[1];
        const r = snapAlong(index, keys, along, dist, { tol: s.tol, points: s.points, guides: s.guides, grid: s.grid, lines: s.lines });
        if (!r.at) return delta;
        this.last = { ...r, labels: s.guides };
        return [r.s * along[0], r.s * along[1]];
      }
      const cur = keys.map((k) => [k[0] + delta[0], k[1] + delta[1]]);
      const r = snapKeys(index, cur, { tol: s.tol, points: s.points, guides: s.guides, grid: s.grid, lines: s.lines });
      if (!r.x && !r.y) return delta;
      this.last = { ...r, labels: s.guides };
      return [delta[0] + r.dx, delta[1] + r.dy];
    },

    clear() {
      this.last = null;
    },

    /** Draws the marker, the lines and the word for the last answer (in a tool's drawOverlay). */
    draw(ctx, view) {
      if (this.last) drawSnap(ctx, view, this.last);
    },
  };
}

// ───────────────────────────── drawing ─────────────────────────────

/** The colours of the overlay, read from the theme variables of the canvas (so dark and light both work). */
export function overlayColors(ctx) {
  const cs = getComputedStyle(ctx.canvas);
  const v = (name) => cs.getPropertyValue(name).trim();
  return { guide: v('--orange'), accent: v('--accent'), labelBg: v('--label-bg'), labelText: v('--label-text') };
}

const MARK = 4; // half the side of the marker, pixels
const LABEL_FONT = '11px "Segoe UI", system-ui, sans-serif';

/** One small word in a box next to a screen point (the theme's label colours). */
export function drawTag(ctx, text, x, y, colors) {
  ctx.save();
  ctx.font = LABEL_FONT;
  ctx.textBaseline = 'middle';
  const w = Math.ceil(ctx.measureText(text).width) + 8;
  const h = 16;
  // beside the point, up and to the right; flipped inwards at the window's edges
  const cw = ctx.canvas.clientWidth || Infinity;
  let bx = x + 10;
  let by = y - 10 - h;
  if (bx + w > cw) bx = x - 10 - w;
  if (by < 0) by = y + 10;
  ctx.fillStyle = colors.labelBg;
  ctx.fillRect(Math.round(bx), Math.round(by), w, h);
  ctx.strokeStyle = colors.guide;
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(bx) + 0.5, Math.round(by) + 0.5, w - 1, h - 1);
  ctx.fillStyle = colors.labelText;
  ctx.fillText(text, Math.round(bx) + 4, Math.round(by) + h / 2 + 0.5);
  ctx.restore();
}

/**
 * The snap result on the canvas (CSS pixels): the guide lines (thin, a little past their ends), a small square where a point was caught,
 * and a word beside the pulled point: the kind of the point ("anchor", "center" ...) or "align" for a line. `res.labels` = false (Smart
 * Guides off) leaves the words out.
 */
export function drawSnap(ctx, view, res, colors = overlayColors(ctx)) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = colors.guide;
  const lines = res.guides;
  for (const g of lines) {
    const a = view.toScreen(g.axis === 'x' ? [g.at, g.lo] : [g.lo, g.at]);
    const b = view.toScreen(g.axis === 'x' ? [g.at, g.hi] : [g.hi, g.at]);
    ctx.beginPath();
    if (g.axis === 'x') {
      const x = Math.round(a[0]) + 0.5;
      const y0 = Math.min(a[1], b[1]) - 8;
      const y1 = Math.max(a[1], b[1]) + 8;
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    } else {
      const y = Math.round(a[1]) + 0.5;
      const x0 = Math.min(a[0], b[0]) - 8;
      const x1 = Math.max(a[0], b[0]) + 8;
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke();
  }
  if (res.hit) {
    const [x, y] = view.toScreen(res.hit.p);
    ctx.fillStyle = colors.labelBg;
    ctx.fillRect(Math.round(x) - MARK + 0.5, Math.round(y) - MARK + 0.5, MARK * 2, MARK * 2);
    ctx.strokeRect(Math.round(x) - MARK + 0.5, Math.round(y) - MARK + 0.5, MARK * 2, MARK * 2);
  }
  const ruled = !!res.how?.includes('guide'); // pulled onto a guide of the user's
  if (res.labels !== false && res.at && (res.hit || lines.length || ruled)) {
    const [x, y] = view.toScreen(res.at);
    drawTag(ctx, res.hit ? res.hit.kind : lines.length ? 'align' : 'guide', x, y, colors);
  }
  ctx.restore();
}
