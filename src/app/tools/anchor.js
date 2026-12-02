/**
 * Anchor Point (Shift+C): turns a point from smooth to corner and back, and moves one handle on its own.
 *
 *   click a smooth point      makes it a corner: both handles are drawn in onto the point                    (path.convertAnchor)
 *   drag from a point         makes it smooth: the handle follows the pointer, its twin mirrors it (Shift: 45 degree steps)
 *   drag a handle             moves that handle alone, the point stays a corner or breaks from its twin       (path.moveHandle)
 *
 * It works on the points of the selected paths and, when a press lands on a point of a path that is not selected yet, selects
 * that path first. A drag previews what the command makes (dryRun) and the command runs once, on release.
 */
import { registerTool } from './registry.js';
import { constrain45 } from './select.js';
import { findById } from '../docindex.js';
import { anchorPoint, anchorHandles } from '../../core/geom/path.js';
import { dryRun, previewOf } from '../dryrun.js';
import { cursorFor } from '../cursors.js';
import { selectedLeaves, anchorSet, pickPart, handlePoints, drawAnchors, drawAnchorHover } from '../pathkit.js';

const DRAG_PX = 3;
const MAX_PATHS_DRAWN = 200;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

registerTool({
  id: 'anchor-point',
  title: 'Anchor Point',
  key: 'shift+c',
  icon: 'anchor-point',
  order: 40,
  hint: 'Click a smooth point to make it a corner, drag from a point to make it smooth',
  tip: 'Drag a handle to move it alone',
  drag: null,
  lastPt: null,
  over: null, // the point under the pointer while no button is down: { id, s, a } or null

  cursor() {
    return cursorFor('anchor');
  },

  cancel() {
    if (!this.drag) return;
    this.drag = null;
    this.app.setPreview(null);
    this.app.requestRender();
  },

  pick(pt) {
    return pickPart(this.app, pt, this.app.view.toDocLen(Math.max(6, this.app.prefs.snapTolPx || 6)));
  },

  onPointerDown(e, pt) {
    const app = this.app;
    this.drag = null;
    this.lastPt = pt;
    const hit = this.pick(pt);
    const base = { start: pt, startScreen: app.view.toScreen(pt), moved: false, cmd: null, valid: false };
    if (!hit || (hit.kind !== 'anchor' && hit.kind !== 'handle')) {
      if (!e.shiftKey) app.deselect();
      return;
    }
    const f = findById(app.doc, hit.id);
    if (f) app.session.setActiveLayer(f.layer.id);
    const keep = Object.fromEntries(Object.entries(app.selection.anchors || {}).map(([id, list]) => [id, list.map((p) => [...p])]));
    if (hit.kind === 'handle') {
      this.drag = { ...base, kind: 'handle', hit, hp: anchorHandles(f.item.subpaths[hit.s], hit.a)[hit.which], keep };
      return;
    }
    // the point is the only one selected from now on, so its handles show
    app.session.setSelection({ items: [hit.id], anchors: { [hit.id]: [[hit.s, hit.a]] } });
    const sp = f.item.subpaths[hit.s];
    const hs = handlePoints(sp, hit.a);
    this.drag = { ...base, kind: 'point', hit, ap: anchorPoint(sp, hit.a), smooth: !!(hs.in || hs.out) };
  },

  /** The command the drag asks for as it stands (modifier keys from `e`). */
  update(e, pt) {
    const app = this.app;
    const d = this.drag;
    const { id, s, a } = d.hit;
    if (d.kind === 'handle') {
      let to = [d.hp[0] + pt[0] - d.start[0], d.hp[1] + pt[1] - d.start[1]];
      if (e.shiftKey) {
        const [dx, dy] = constrain45(to[0] - d.ap0[0], to[1] - d.ap0[1]);
        to = [d.ap0[0] + dx, d.ap0[1] + dy];
      }
      d.cmd = ['path.moveHandle', { id, s, a, which: d.hit.which, to, linked: false }];
    } else {
      let out = pt;
      if (e.shiftKey) {
        const [dx, dy] = constrain45(pt[0] - d.ap[0], pt[1] - d.ap[1]);
        out = [d.ap[0] + dx, d.ap[1] + dy];
      }
      d.cmd = dist(out, d.ap) < 1e-9 ? null : ['path.convertAnchor', { id, s, a, to: 'smooth', outH: out }];
    }
    if (!d.cmd) {
      d.valid = false;
      app.setPreview(null);
      return;
    }
    const run = dryRun(app, d.cmd[0], d.cmd[1]);
    d.valid = run.ok;
    app.setPreview(previewOf(app, run, [id]));
  },

  onPointerMove(e, pt) {
    const app = this.app;
    this.lastPt = pt;
    const d = this.drag;
    if (!d) {
      // the point a press would take grows and fills, so it is clear which one the tool is about to turn
      const hit = this.pick(pt);
      const over = hit && hit.kind === 'anchor' ? { id: hit.id, s: hit.s, a: hit.a } : null;
      if (JSON.stringify(over) !== JSON.stringify(this.over)) {
        this.over = over;
        app.requestRender();
      }
      return;
    }
    const sp = app.view.toScreen(pt);
    if (!d.moved && Math.hypot(sp[0] - d.startScreen[0], sp[1] - d.startScreen[1]) < DRAG_PX) return;
    if (!d.moved && d.kind === 'handle') {
      const f = findById(app.doc, d.hit.id);
      d.ap0 = anchorPoint(f.item.subpaths[d.hit.s], d.hit.a);
    }
    d.moved = true;
    this.update(e, pt);
  },

  onPointerUp(e, pt) {
    const app = this.app;
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    app.setPreview(null);
    if (!d.moved) {
      // a click: a smooth point becomes a corner; on a corner there is nothing to turn
      if (d.kind === 'point' && d.smooth) {
        const { id, s, a } = d.hit;
        app.run('path.convertAnchor', { id, s, a, to: 'corner' });
      }
      return;
    }
    if (!d.cmd || !d.valid) return;
    const r = app.run(d.cmd[0], d.cmd[1], { quiet: true });
    if (!r.ok) app.toast(r.error, 'error');
    else if (d.kind === 'handle') app.session.setSelection({ items: [...app.selection.items], anchors: d.keep }); // the command forgets the selected points of the path
  },

  onPointerLeave() {
    if (this.over) {
      this.over = null;
      this.app.requestRender();
    }
  },

  onKeyDown(e) {
    const app = this.app;
    if (e.key === 'Shift' || e.key === 'Alt') {
      if (this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
      return false;
    }
    if (e.key === 'Escape') {
      if (this.drag) {
        this.cancel();
        return true;
      }
      if (app.selection.items.length) {
        app.deselect();
        return true;
      }
    }
    return false;
  },

  onKeyUp(e) {
    if ((e.key === 'Shift' || e.key === 'Alt') && this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
  },

  drawOverlay(ctx, view) {
    const app = this.app;
    selectedLeaves(app).slice(0, MAX_PATHS_DRAWN).forEach(({ item, layer }) => {
      const shown = app.preview?.replace?.get(item.id) || item;
      const sel = anchorSet(app.selection, item.id);
      drawAnchors(ctx, view, shown, layer.color, { selected: sel, handlesOf: sel, around: sel });
    });
    const over = !this.drag && this.over;
    const f = over && findById(app.doc, over.id);
    if (f) drawAnchorHover(ctx, view, f.item, over.s, over.a, f.layer.color);
  },
});
