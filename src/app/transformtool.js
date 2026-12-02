/**
 * What the four transform tools (Rotate, Reflect, Scale, Shear) share. A tool file says only what is its own - the words, the key, the
 * matrix a drag makes (src/app/transform.js), the dialog - and the gesture is here:
 *
 *   the origin    with something selected it sits at the middle of the selection (a small crosshair in a circle); a click puts it anywhere, and it
 *                 snaps like every point (an anchor, a circle's centre, a polygon's centre, a box corner or middle). It stays where it was put until the
 *                 selection is changed by something else or another tool is picked; a gesture of this tool pins it, so a copy-and-repeat keeps turning
 *                 about the same point
 *   drag          from anywhere: the selection is transformed about the origin, previewed on the canvas (app.setPreview), ONE object.transform on
 *                 release, named for the tool ("Rotate", "Reflect", "Scale", "Shear")
 *   Alt           held when the button is let go: the original stays and a copy is transformed. Alt + click (no drag) puts the origin there and opens
 *                 the tool's dialog (dialogs/transform.js) about it
 *   Shift         the tool's constraint (45 degree steps, a 45 degree mirror line, one factor, a horizontal or vertical shear axis); Shift and Alt count
 *                 the moment they go down or up in the middle of a drag
 *   Escape        drops a drag; the arrow keys nudge the selection
 *
 * The numbers of a drag go to the INFO panel (setLiveInfo) and, as a small tag, next to the pointer.
 */
import { registerTool } from './tools/registry.js';
import { transformItem } from '../core/doc/model.js';
import { formatAngle } from '../core/units.js';
import { findById } from './docindex.js';
import { createSnapper, drawTag, overlayColors } from './snap.js';
import { setLiveInfo } from './liveinfo.js';
import { isNothing } from './transform.js';
import './transformicons.js';

const DRAG_PX = 3;
const MARK_PX = 7; // radius of the origin marker
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/** Where a click at `pt` puts the origin: the snap answer, or the centre of a live shape (a polygon's centre is not the middle of its box). */
function originSnap(app, snap, pt, e) {
  let at = snap.point(pt, e);
  const prefs = app.prefs;
  if (prefs.snapping === false || !prefs.snapPoints) return at;
  if (snap.last?.hit?.kind === 'anchor') return at;
  const tol = app.view.toDocLen(prefs.snapTolPx || 6);
  let best = null;
  let bd = Infinity;
  const visit = (item) => {
    if (item.hidden) return;
    if (item.type === 'group') {
      for (const c of item.items) visit(c);
      return;
    }
    const s = item.shape;
    if (!s || s.cx === undefined || s.cy === undefined) return;
    const d = Math.hypot(s.cx - pt[0], s.cy - pt[1]);
    if (d <= tol && d < bd) { best = [s.cx, s.cy]; bd = d; }
  };
  for (const layer of app.doc.layers) if (layer.visible !== false) for (const item of layer.items) visit(item);
  if (!best) return at;
  if (snap.last?.hit && Math.hypot(at[0] - pt[0], at[1] - pt[1]) < bd) return at; // a nearer point already caught it (a guide that lines up only one way does not count)
  snap.last = { guides: [], hit: { p: best, kind: 'center' }, at: best, labels: true };
  at = best;
  return at;
}

/**
 * Registers a transform tool.
 *   id, title, key, icon, order, hint, tip   as registerTool
 *   verb      "rotate": the word for "Select what to rotate first"
 *   label     the undo step: "Rotate"
 *   openDialog(app, { origin })   the tool's dialog (Alt+click; a double-click on the strip button opens it with no origin: about the reference point)
 *   compute(d, e, pt, app)        what a drag makes: { m, tag, info, guide? } or null while there is nothing yet. d = { origin, start, ids, box }
 *                                 guide = { kind: 'line', from, to } | { kind: 'axis', angle } drawn in the accent colour
 */
export function registerTransformTool({ id, title, key, icon, order, hint, tip, verb, label, openDialog, compute }) {
  return registerTool({
    id, title, key, icon, order, hint, tip,
    cursor: 'crosshair',
    origin: null, // where the person put it (null: the middle of the selection)
    drag: null,
    snap: null,
    hover: false, // the pointer is over the drawing with no button down: the snap marker shows
    last: null, // { pt, e }
    afterTransform: false,

    /** Double-clicking the tool's button opens its dialog about the selection's reference point (the Properties panel's grid, the middle at first). */
    onToolDoubleClick(app) {
      if (!app.selectedIds().length) {
        app.toast(`Select what to ${verb} first`, 'warn');
        return;
      }
      openDialog(app).catch((err) => console.error(err));
    },

    activate() {
      this.origin = null;
      this.snap = createSnapper(this.app, {});
      // A new selection puts the origin back at its middle, unless it came from a move or transform (a copy made about the point, Transform Again):
      // the point must stay for the next turn. The 'change' event comes just before its 'selection' event, in the same call.
      const offChange = this.app.on('change', (info) => {
        this.afterTransform = info?.kind === 'execute' && /^object\.(transform|move|transformEach)$/.test(info.id);
        if (this.afterTransform) queueMicrotask(() => { this.afterTransform = false; });
      });
      const offSelection = this.app.on('selection', () => {
        if (!this.pinning && !this.afterTransform) this.origin = null;
        this.app.requestRender();
      });
      this.unsub = () => { offChange(); offSelection(); };
      this.app.requestRender();
    },

    deactivate() {
      this.cancel();
      this.unsub?.();
      this.unsub = null;
      this.origin = null;
      this.hover = false;
      this.app.requestRender();
    },

    cancel() {
      if (!this.drag) return;
      this.drag = null;
      this.app.setPreview(null);
      setLiveInfo(this.app, null);
      this.app.requestRender();
    },

    /** The origin now: the one put down, else the middle of the selection, else null. */
    originPt() {
      if (this.origin) return this.origin;
      const b = this.app.selectionBounds(this.app.selectedIds());
      return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null;
    },

    onPointerDown(e, pt) {
      const app = this.app;
      this.last = { pt, e };
      const ids = app.selectedIds();
      if (!ids.length) {
        app.toast(`Select what to ${verb} first`, 'warn');
        return;
      }
      this.hover = false;
      this.drag = { ids, start: pt, startScreen: app.view.toScreen(pt), moved: false, origin: this.originPt(), box: app.selectionBounds(ids), copy: false, res: null };
    },

    /** The result of the drag as it stands (modifier keys from `e`), or null. */
    result(d, e, pt) {
      const res = compute(d, { shiftKey: !!e.shiftKey, altKey: !!e.altKey }, pt, this.app);
      return res && res.m && !isNothing(res.m) ? res : null;
    },

    /** Shows the selection as the drag would leave it (an Alt drag: the original stays, the copy is the preview). */
    showPreview(d, e, pt) {
      const app = this.app;
      const res = this.result(d, e, pt);
      d.res = res;
      d.copy = !!e.altKey;
      if (!res) {
        app.setPreview(null);
        setLiveInfo(app, null);
        app.requestRender();
        return;
      }
      const opts = { scaleStrokes: app.prefs.scaleStrokes, scaleCorners: app.prefs.scaleCorners };
      const replace = new Map();
      const extra = [];
      for (const idd of d.ids) {
        const f = findById(app.doc, idd);
        if (!f) continue;
        const moved = transformItem(f.item, res.m, opts);
        if (d.copy) extra.push({ item: moved, layer: f.layer });
        else replace.set(idd, moved);
      }
      app.setPreview({ replace, extra });
      setLiveInfo(app, { x: d.origin[0], y: d.origin[1], ...res.info });
      app.requestRender();
    },

    onPointerMove(e, pt) {
      const app = this.app;
      this.last = { pt, e };
      const d = this.drag;
      if (!d) {
        this.hover = !!app.selectedIds().length;
        if (this.hover) originSnap(app, this.snap, pt, e);
        app.requestRender();
        return;
      }
      if (!d.moved && Math.hypot(...app.view.toScreen(pt).map((v, i) => v - d.startScreen[i])) < DRAG_PX) return;
      d.moved = true;
      this.showPreview(d, e, pt);
    },

    onPointerUp(e, pt) {
      const app = this.app;
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      app.setPreview(null);
      setLiveInfo(app, null);
      if (!d.moved) {
        // a click: the origin goes there (snapped); with Alt the dialog opens about it
        const at = originSnap(app, this.snap, d.start, e);
        this.origin = [at[0], at[1]];
        this.snap.clear();
        app.requestRender();
        if (e.altKey) openDialog(app, { origin: this.origin }).catch((err) => console.error(err));
        return;
      }
      const res = this.result(d, e, pt);
      app.requestRender();
      if (!res) return;
      this.origin = [d.origin[0], d.origin[1]]; // pinned: a copy that is selected now must not move the point it was made about
      this.pinning = true;
      try {
        app.run('object.transform', { ids: d.ids, m: res.m, label, ...(e.altKey ? { copy: true } : {}) });
      } finally {
        this.pinning = false;
      }
    },

    onPointerLeave() {
      if (this.drag) return;
      this.hover = false;
      this.snap?.clear();
      this.app.requestRender();
    },

    /** Shift and Alt count the moment they go down or up: the preview follows them with the pointer standing still. */
    onModifier(e) {
      const d = this.drag;
      if (d?.moved && this.last) this.showPreview(d, { shiftKey: !!e.shiftKey, altKey: !!e.altKey }, this.last.pt);
    },

    onKeyDown(e) {
      const app = this.app;
      if (e.key === 'Shift' || e.key === 'Alt') {
        this.onModifier(e);
        return false;
      }
      if (e.key === 'Escape' && this.drag) {
        this.cancel();
        return true;
      }
      if (this.drag || e.ctrlKey || e.metaKey || e.altKey) return false;
      const dir = ARROWS[e.key];
      const ids = dir ? app.selectedIds() : [];
      if (!dir || !ids.length) return false;
      const step = app.prefs.nudge * (e.shiftKey ? app.prefs.bigNudge : 1);
      app.run('object.move', { ids, dx: dir[0] * step, dy: dir[1] * step });
      return true;
    },

    onKeyUp(e) {
      if (e.key === 'Shift' || e.key === 'Alt') this.onModifier(e);
      return false;
    },

    drawOverlay(ctx, view) {
      const app = this.app;
      const d = this.drag;
      const o = d ? d.origin : this.originPt();
      if (!o) return;
      const cs = getComputedStyle(ctx.canvas);
      const accent = cs.getPropertyValue('--accent').trim() || '#2f8fd8';
      const [ox, oy] = view.toScreen(o);
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      if (d?.moved && d.res?.guide) {
        const g = d.res.guide;
        ctx.beginPath();
        if (g.kind === 'line') {
          const [x1, y1] = view.toScreen(g.to);
          ctx.moveTo(ox, oy);
          ctx.lineTo(x1, y1);
        } else {
          const len = Math.hypot(view.w, view.h);
          const ux = Math.cos(g.angle);
          const uy = -Math.sin(g.angle);
          ctx.moveTo(ox - ux * len, oy - uy * len);
          ctx.lineTo(ox + ux * len, oy + uy * len);
          ctx.setLineDash([6, 4]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // the origin: a small cross in a circle
      ctx.beginPath();
      ctx.arc(ox, oy, MARK_PX, 0, Math.PI * 2);
      ctx.moveTo(ox - MARK_PX - 3, oy);
      ctx.lineTo(ox + MARK_PX + 3, oy);
      ctx.moveTo(ox, oy - MARK_PX - 3);
      ctx.lineTo(ox, oy + MARK_PX + 3);
      ctx.stroke();
      ctx.restore();
      if (d?.moved && d.res?.tag && this.last) {
        const [px, py] = view.toScreen(this.last.pt);
        drawTag(ctx, d.res.tag, px, py, overlayColors(ctx));
      } else if (this.hover && !d) this.snap?.draw(ctx, view);
    },
  });
}

/** An angle for a tag: "45°". */
export const angleTag = (rad) => formatAngle(rad, { places: 1 });
