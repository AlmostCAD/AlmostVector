/**
 * Scissors (C): click on the outline of a path to cut it there (path.split). An open path becomes two paths; a closed one becomes one open
 * path that starts and ends at the cut. A click near a point cuts at that point. The end points of an open path cannot be cut (there
 * is nothing beyond them) and say so. A small ring shows where the cut will be.
 */
import { registerTool } from './registry.js';
import { findById } from '../docindex.js';
import { segPoint } from '../../core/geom/seg.js';
import { cursorFor } from '../cursors.js';
import { overlayColors } from '../snap.js';
import { pickPart, anchorNear } from '../pathkit.js';

const RING_R = 5;

registerTool({
  id: 'scissors',
  title: 'Scissors',
  key: 'c',
  icon: 'scissors',
  order: 110,
  hint: 'Click on the outline of a path to cut it there; near a point it cuts at the point',
  mark: null, // where a click would cut: [x, y] in inches
  down: null,

  cursor() {
    return cursorFor('scissors');
  },

  deactivate() {
    this.mark = null;
    this.app.setHover(null);
  },

  cancel() {
    this.down = null;
  },

  /** Where a click at `pt` cuts: { id, s, i, t, p } or null (nothing on an outline there). */
  cutAt(pt) {
    const app = this.app;
    const tol = app.view.toDocLen(Math.max(6, app.prefs.snapTolPx || 6));
    const hit = pickPart(app, pt, tol);
    if (!hit || (hit.kind !== 'anchor' && hit.kind !== 'segment')) return null;
    const f = findById(app.doc, hit.id);
    if (!f || f.item.type !== 'path') return null;
    let { s, i, t } = hit;
    const sp = f.item.subpaths[s];
    if (!sp?.segs.length) return null;
    let a = hit.kind === 'anchor' ? hit.a : null;
    if (a === null) {
      // near a point of the segment: cut at the point
      const near = anchorNear(f.item, pt, tol);
      if (near && near.s === s) a = near.a;
    }
    if (a !== null) {
      const n = sp.segs.length;
      if (sp.closed) {
        i = a % n;
        t = 0;
      } else if (a < n) {
        i = a;
        t = 0;
      } else {
        i = n - 1;
        t = 1;
      }
    }
    const p0 = i === 0 ? sp.start : sp.segs[i - 1].p;
    return { id: hit.id, s, i, t, p: segPoint(p0, sp.segs[i], t) };
  },

  onPointerMove(e, pt) {
    const app = this.app;
    const cut = this.cutAt(pt);
    this.mark = cut ? cut.p : null;
    app.setHover(cut ? cut.id : null);
    app.requestRender();
  },

  onPointerDown(e, pt) {
    this.down = pt;
  },

  onPointerUp(e, pt) {
    const app = this.app;
    const down = this.down;
    this.down = null;
    if (!down || Math.hypot(pt[0] - down[0], pt[1] - down[1]) > app.view.toDocLen(4)) return; // a drag is not a click
    const cut = this.cutAt(pt);
    if (!cut) return;
    app.run('path.split', { id: cut.id, s: cut.s, i: cut.i, t: cut.t });
    this.mark = null;
    app.setHover(null);
  },

  onPointerLeave() {
    this.mark = null;
    this.app.setHover(null);
    this.app.requestRender();
  },

  onKeyDown(e) {
    if (e.key === 'Escape' && this.app.selection.items.length) {
      this.app.deselect();
      return true;
    }
    return false;
  },

  drawOverlay(ctx, view) {
    if (!this.mark) return;
    const [x, y] = view.toScreen(this.mark);
    const colors = overlayColors(ctx);
    ctx.save();
    ctx.strokeStyle = colors.guide;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x, y, RING_R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  },
});
