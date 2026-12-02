/**
 * Add Anchor Point (+) and Delete Anchor Point (-): the two small tools that change how many points a path has.
 *
 *   Add Anchor Point      click on a line or curve: a point is added there and the shape does not change (a curve gets a smooth point whose
 *                         handles follow it, a straight stretch a corner, an arc is cut into two arcs)                  (path.insertAnchor)
 *   Delete Anchor Point   click on a point: it goes and the path closes over the gap, the curve fitted again (lines stay a line, arcs on one
 *                         circle stay one arc); a closed path stays closed, an open path just gets shorter           (path.deleteAnchors)
 *                         This is NOT the Delete key, which breaks the path and leaves a gap (path.deletePoints)
 *   Alt                   held, each tool does the other one's job
 *
 * Both work on any visible, unlocked path - selected or not - and the whole click is ONE undo step. Over what a click would act on, the
 * segment is drawn thick (Add) or the point grows and fills (Delete), and the other points of that path show.
 * The pure part (`findTarget`) is exported for the tests.
 */
import { registerTool } from './registry.js';
import { registerIcons, draw } from '../icons.js';
import { findById, boundsOf } from '../docindex.js';
import { cursorFor } from '../cursors.js';
import { anchorNear, nearestOnOutline, drawAnchors, drawAnchorHover, drawSegmentHighlight } from '../pathkit.js';

const { svg, pa, rc, ln, ci, plusB, colors } = draw;
const { K, L, M, W, R } = colors;

/** Pen body for the two icons: the same nib as the Pen's, with a badge in the corner (orange plus = adding, red minus = removing). */
const nib = pa('M10,3.5H22L25,12.5L16,29L7,12.5Z', L, K, 1.4) + rc(10, 3.5, 12, 4, M, K, 1.2, 1) + ln(16, 17, 16, 28.4, K, 1.3) + ci(16, 14.6, 2.1, W, K, 1.3);
registerIcons({
  'add-anchor': svg(nib + plusB(24.5, 24.5, colors.O, 6.2)),
  'delete-anchor': svg(nib + ci(24.5, 24.5, 6.2, R, W, 1.2) + ln(21.4, 24.5, 27.6, 24.5, W, 2)),
});

const PICK_PX = 6; // how near the pointer must be, in screen pixels (at least; the snap distance if that is larger)
const EDGE = 1e-6; // a click this close to the end of a segment is a click on the point
const MAX_PATHS = 20000;

/**
 * What a click at `pt` would act on: { kind: 'anchor', id, s, a, p } (a point) or { kind: 'segment', id, s, i, t, p } (a place on a
 * line or curve), or null. `tol` is the distance in inches. The topmost path under the pointer wins; on it a point beats a segment.
 * Hidden or locked layers, groups and paths are never hit (a locked path cannot be changed).
 */
export function findTarget(doc, pt, tol) {
  let looked = 0;
  const hit = (item) => {
    if (item.hidden || item.locked) return null;
    if (item.type === 'group') {
      for (let k = item.items.length - 1; k >= 0; k--) {
        const r = hit(item.items[k]);
        if (r || looked > MAX_PATHS) return r;
      }
      return null;
    }
    looked++;
    const b = boundsOf(item);
    if (!b || pt[0] < b[0] - tol || pt[0] > b[2] + tol || pt[1] < b[1] - tol || pt[1] > b[3] + tol) return null;
    const near = anchorNear(item, pt, tol);
    if (near) return { kind: 'anchor', id: item.id, s: near.s, a: near.a, p: near.p };
    const on = nearestOnOutline(item, pt);
    if (on && on.d <= tol && on.t > EDGE && on.t < 1 - EDGE) return { kind: 'segment', id: item.id, s: on.s, i: on.i, t: on.t, p: on.p };
    return null;
  };
  for (let l = doc.layers.length - 1; l >= 0; l--) {
    const layer = doc.layers[l];
    if (layer.visible === false || layer.locked) continue;
    for (let k = layer.items.length - 1; k >= 0; k--) {
      const r = hit(layer.items[k]);
      if (r) return r;
      if (looked > MAX_PATHS) return null;
    }
  }
  return null;
}

const HINT_ADD = 'Click a line or curve to add a point (Alt+click deletes a point instead)';
const HINT_DELETE = 'Click a point to delete it and close the gap (Alt+click adds a point instead)';

/** The tool both are made from. `base` is what a plain click does: 'add' or 'delete'; Alt turns it round. */
function anchorEditTool({ id, title, key, keyLabel, icon, order, base, tip }) {
  return {
    id, title, key, keyLabel, icon, order, tip,
    base,
    alt: false,
    over: null, // what a click would act on now: a target of findTarget, or null
    press: null, // { target, mode, screen } while the button is down
    lastPt: null,

    /** What a click does right now: Alt turns Add into Delete and Delete into Add. */
    mode() {
      return this.alt ? (this.base === 'add' ? 'delete' : 'add') : this.base;
    },

    hint() {
      return this.mode() === 'add' ? HINT_ADD : HINT_DELETE;
    },

    cursor() {
      return cursorFor('pen', this.mode() === 'add' ? 'add' : 'del');
    },

    activate() {
      this.alt = false;
      this.over = null;
      this.press = null;
    },

    deactivate() {
      this.cancel();
      this.over = null;
    },

    cancel() {
      if (!this.press) return;
      this.press = null;
      this.app.requestRender();
    },

    tolerance() {
      const app = this.app;
      return app.view.toDocLen(Math.max(PICK_PX, app.prefs.snapTolPx || PICK_PX));
    },

    /** What a click at `pt` would act on in the mode the tool is in (Add: a place on a line or curve; Delete: a point), or null. */
    targetAt(pt) {
      const t = findTarget(this.app.doc, pt, this.tolerance());
      if (!t) return null;
      return (this.mode() === 'add') === (t.kind === 'segment') ? t : null;
    },

    /** Recomputes what is under the pointer (the mode may have changed with Alt) and redraws when it differs. */
    look(pt) {
      const next = pt ? this.targetAt(pt) : null;
      const same = JSON.stringify(next) === JSON.stringify(this.over);
      this.over = next;
      if (!same) this.app.requestRender();
    },

    setAlt(on) {
      if (this.alt === on) return;
      this.alt = on;
      this.app.setHint(this.hint());
      this.app.stage?.updateCursor?.();
      this.look(this.lastPt);
      this.app.requestRender();
    },

    onPointerDown(e, pt) {
      this.lastPt = pt;
      this.alt = !!e.altKey;
      const target = this.targetAt(pt);
      this.press = { target, mode: this.mode(), screen: this.app.view.toScreen(pt), moved: false };
    },

    onPointerMove(e, pt) {
      this.lastPt = pt;
      this.setAlt(!!e.altKey);
      const p = this.press;
      if (p) {
        const sp = this.app.view.toScreen(pt);
        if (Math.hypot(sp[0] - p.screen[0], sp[1] - p.screen[1]) >= 3) p.moved = true; // a drag is no click
        return;
      }
      this.look(pt);
    },

    onPointerUp(e, pt) {
      const app = this.app;
      const p = this.press;
      this.press = null;
      this.lastPt = pt;
      if (!p || p.moved || !p.target) {
        this.look(pt);
        return;
      }
      const t = p.target;
      if (p.mode === 'add') app.run('path.insertAnchor', { id: t.id, s: t.s, i: t.i, t: t.t });
      else app.run('path.deleteAnchors', { id: t.id, anchors: [[t.s, t.a]] });
      this.look(pt);
    },

    onPointerLeave() {
      this.lastPt = null;
      this.look(null);
    },

    onKeyDown(e) {
      if (e.key === 'Alt') {
        this.setAlt(true);
        return false;
      }
      if (e.key === 'Escape') {
        if (this.press) {
          this.cancel();
          return true;
        }
        if (this.app.selection.items.length) {
          this.app.deselect();
          return true;
        }
      }
      return false;
    },

    onKeyUp(e) {
      if (e.key === 'Alt') this.setAlt(false);
    },

    drawOverlay(ctx, view) {
      const t = this.over;
      const f = t && findById(this.app.doc, t.id);
      if (!f) return;
      const color = f.layer.color;
      // the other points of that path, so it is clear what is there to add to or take from
      if (!this.app.selection.items.includes(t.id)) drawAnchors(ctx, view, f.item, color, {});
      if (t.kind === 'segment') {
        drawSegmentHighlight(ctx, view, f.item, t.s, t.i, color);
        const [x, y] = view.toScreen(t.p);
        ctx.save();
        ctx.lineWidth = 1;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(x) - 3, Math.round(y) - 3, 6, 6); // where the new point will be
        ctx.strokeRect(Math.round(x) - 3, Math.round(y) - 3, 6, 6);
        ctx.restore();
      } else drawAnchorHover(ctx, view, f.item, t.s, t.a, color);
    },
  };
}

registerTool(anchorEditTool({
  id: 'add-anchor',
  title: 'Add Anchor Point',
  key: '=', // the plus key (Shift and =): keyName treats both as one
  keyLabel: '+',
  icon: 'add-anchor',
  order: 32,
  base: 'add',
  tip: 'Press + to pick it. The shape does not change; a curve gets a smooth point. It works on any path, selected or not',
}));

registerTool(anchorEditTool({
  id: 'delete-anchor',
  title: 'Delete Anchor Point',
  key: '-',
  keyLabel: '-',
  icon: 'delete-anchor',
  order: 34,
  base: 'delete',
  tip: 'Press - to pick it. The path closes over the gap; the Delete key leaves a gap instead. It works on any path, selected or not',
}));
