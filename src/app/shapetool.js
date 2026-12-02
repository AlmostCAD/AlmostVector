/**
 * What the five shape tools (Rectangle, Ellipse, Polygon, Star, Line Segment) share. A tool file says only what is its own: the shape a
 * drag makes (src/app/shapes.js), the words, the size dialog's fields and the bar of options; the gesture is here:
 *
 *   press, drag, release   draws the shape from the start to the pointer: Alt = from the centre, Shift = square / circle / upright / 45 degrees;
 *                          the live shape (core/doc/shapes.js) is added by ONE command, object.add, with the default style, on the active layer
 *   click without a drag   opens the size dialog (shop notation); the click is the top left of a rectangle or ellipse, the centre of a polygon or star,
 *                          the start of a line (Alt: the centre of a rectangle, ellipse or line)
 *   Escape during a drag   drops it
 *   Space held in a drag   freezes the size and moves the whole shape with the pointer; letting go of Space goes back to sizing from the new place
 *                          (the workspace hands Space to `onSpace` first: while it answers true the view does not pan)
 *   Up / Down in a drag    one more / one fewer side of a polygon, point of a star, step of a rectangle's corner radius; Left / Right on a rectangle:
 *                          square corners / the largest radius the box allows (the number is remembered like the dialog's, so the bar shows it)
 *   Ctrl / Alt in a star   Ctrl keeps the inner radius while the outer one is dragged; Alt makes the sides of neighbouring tips straight
 *   arrow keys, no drag    nudge the selection (as with the Selection tool)
 *
 * The drag previews the very item object.add makes (completeItem), the start and the moving corner snap (src/app/snap.js), and a small label
 * beside the pointer reads the size in the display unit. What the dialogs and the options bar set (the corner radius, the number of sides ...)
 * is remembered with the preferences (app.recall / app.remember).
 */
import { registerTool } from './tools/registry.js';
import { completeItem } from '../core/commands/util.js';
import { formatLength, formatAngle } from '../core/units.js';
import { h, numberField } from './dom.js';
import { createSnapper, drawTag, overlayColors } from './snap.js';
import { setLiveInfo } from './liveinfo.js';
import { askShapeSize, SIDES } from './dialogs/shapesize.js';
import { constrainFor, shapeFromSizes } from './shapes.js';
import './toolicons.js';

const DRAG_PX = 3;
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/** What the shape tools start from (inches, degrees as radians); the dialogs and the options bars change it. */
export const SHAPE_DEFAULTS = Object.freeze({
  rectW: 2, rectH: 1, rectR: 0, ellipseW: 2, ellipseH: 1, polygonR: 1, polygonN: 6, starR1: 1, starR2: 0.382, starN: 5, lineLength: 2, lineAngle: 0,
});
export const getShapeMemo = (app) => app.recall('shapes', SHAPE_DEFAULTS);
export const setShapeMemo = (app, patch) => app.remember('shapes', { ...getShapeMemo(app), ...patch });

/** A bar field for a remembered number: a caption and a field, laid out side by side in the tool options bar. */
export function memoField(app, { label, kind, key, min, max, positive, toStored = (v) => v, fromStored = (v) => v, title = label }) {
  const nf = numberField({
    kind, value: fromStored(getShapeMemo(app)[key]), units: () => app.prefs.units, min, max, positive, cls: 'short', title,
    onCommit: (v) => setShapeMemo(app, { [key]: toStored(v) }),
    onError: (msg) => app.toast(msg, 'error'),
  });
  return [h('span.jdv-plabel', label), nf.el];
}

export { SIDES };

/** The small label beside the pointer while a shape is drawn: the size in the display unit. */
function measure(shape, units) {
  const f = (v) => formatLength(v, { units });
  switch (shape.kind) {
    case 'rect': return `${f(shape.w)} x ${f(shape.h)}`;
    case 'ellipse': return `${f(shape.rx * 2)} x ${f(shape.ry * 2)}`;
    case 'polygon': return `R ${f(shape.r)}  ${shape.n} sides`;
    case 'star': return `R ${f(shape.r1)}  ${shape.n} points`;
    case 'line': {
      const dx = shape.x2 - shape.x1;
      const dy = shape.y2 - shape.y1;
      return `${f(Math.hypot(dx, dy))}  ${formatAngle(Math.atan2(dy, dx), { places: 1 })}`;
    }
    default: return '';
  }
}

/** The numbers of the shape being drawn for the INFO panel (src/app/liveinfo.js): its size, a polygon's or star's radius, a line's length and angle. */
function drawInfo(shape) {
  switch (shape.kind) {
    case 'rect': return { kind: 'draw', w: shape.w, h: shape.h };
    case 'ellipse': return { kind: 'draw', w: shape.rx * 2, h: shape.ry * 2 };
    case 'polygon': return { kind: 'draw', r: shape.r };
    case 'star': return { kind: 'draw', r: shape.r1 };
    case 'line': {
      const dx = shape.x2 - shape.x1;
      const dy = shape.y2 - shape.y1;
      return { kind: 'draw', d: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) };
    }
    default: return null;
  }
}

/**
 * Registers a shape tool.
 *   id, title, key, icon, order, hint, tip   as registerTool
 *   kind        'rect' | 'ellipse' | 'polygon' | 'star' | 'line' (the shape record's kind, and the size dialog's)
 *   label       the undo step: "Rectangle"
 *   make(a, b, mods, memo)   the shape for a drag from `a` to `b` (src/app/shapes.js), or null while it has no size
 *   fromDialog(v)            the sizes shapeFromSizes wants, from the dialog's answer
 *   remember(v)              what the tool keeps of the dialog's answer (a patch of the shape memory)
 *   bar(app)                 the options bar (an element or a list), or nothing
 */
export function registerShapeTool({ id, title, key, icon, order, hint, tip, kind, label, make, fromDialog, remember, bar }) {
  return registerTool({
    id, title, key, icon, order, hint, tip,
    cursor: 'crosshair',
    drag: null,
    lastPt: null,
    asking: false,
    options: bar ? { build: (app) => bar(app) } : undefined,

    deactivate() {
      this.cancel();
    },

    cancel() {
      if (!this.drag) return;
      this.drag = null;
      setLiveInfo(this.app, null);
      this.app.setPreview(null);
      this.app.requestRender();
    },

    onPointerDown(e, pt) {
      const app = this.app;
      if (this.asking) return;
      const snap = createSnapper(app, {});
      this.lastPt = pt;
      this.drag = { a: snap.point(pt, e), startScreen: app.view.toScreen(pt), moved: false, snap, shape: null, to: pt, space: null, fixedR2: null };
    },

    /** Shows `d.shape` as the preview (the very item object.add will make). */
    show(d) {
      const app = this.app;
      let item = null;
      if (d.shape) {
        try {
          item = completeItem({ type: 'path', shape: d.shape });
        } catch {
          item = null; // a shape the core would refuse is not shown
        }
      }
      const layer = app.doc.layers.find((l) => l.id === app.session.activeLayer);
      app.setPreview(item && layer ? { extra: [{ item, layer }] } : null);
      app.requestRender();
    },

    /** The keys that shape the drawing, as `e` says (a star's Ctrl keeps the inner radius it had when Ctrl went down). */
    modsOf(e) {
      const d = this.drag;
      const ctrl = !!(e.ctrlKey || e.metaKey);
      if (kind === 'star' && ctrl && d.fixedR2 === null) d.fixedR2 = d.shape ? d.shape.r2 : getShapeMemo(this.app).starR2;
      if (!ctrl) d.fixedR2 = null;
      return { alt: !!e.altKey, shift: !!e.shiftKey, ctrl, fixedR2: d.fixedR2 };
    },

    /** The shape for the pointer at `pt` with the keys as `e` says; shown as the preview. */
    update(e, pt) {
      const app = this.app;
      const d = this.drag;
      const mods = this.modsOf(e);
      if (d.space) {
        // Space is down: the size is frozen and the start follows the pointer by as much as the pointer has moved since Space went down
        const s = d.space;
        d.a = d.snap.point([s.a0[0] + pt[0] - s.grab[0], s.a0[1] + pt[1] - s.grab[1]], e);
        d.to = [d.a[0] + s.size[0], d.a[1] + s.size[1]];
      } else {
        const c = constrainFor(kind, d.a, pt, mods);
        d.to = d.snap.point(c ? c.point : pt, e, c ? { along: { base: d.a, u: c.u } } : {});
      }
      d.shape = make(d.a, d.to, mods, getShapeMemo(app));
      setLiveInfo(app, d.shape ? drawInfo(d.shape) : null);
      this.show(d);
    },

    /**
     * Space went down or up (the workspace asks the tool first). Mid-drag it answers true: down freezes the size and the shape follows the
     * pointer, up goes back to sizing from where the shape now is. With no drag it answers false and Space pans as usual.
     */
    onSpace(down) {
      const d = this.drag;
      if (!d) return false;
      if (down) {
        if (!d.space) d.space = { grab: this.lastPt || d.to, a0: d.a, size: [d.to[0] - d.a[0], d.to[1] - d.a[1]] };
      } else d.space = null;
      return true;
    },

    /** Up / Down (and Left / Right on a rectangle) during a drag change the count or the radius; true when the key was one of them. */
    countKey(e) {
      const app = this.app;
      const d = this.drag;
      const up = e.key === 'ArrowUp';
      const down = e.key === 'ArrowDown';
      const memo = getShapeMemo(app);
      let patch = null;
      if ((up || down) && kind === 'polygon') patch = { polygonN: Math.min(SIDES.max, Math.max(SIDES.min, memo.polygonN + (up ? 1 : -1))) };
      else if ((up || down) && kind === 'star') patch = { starN: Math.min(SIDES.max, Math.max(SIDES.min, memo.starN + (up ? 1 : -1))) };
      else if (kind === 'rect') {
        const most = d.shape ? Math.min(d.shape.w, d.shape.h) / 2 : memo.rectR;
        if (up || down) patch = { rectR: Math.min(most, Math.max(0, memo.rectR + (up ? 1 : -1) * app.prefs.nudge)) };
        else if (e.key === 'ArrowLeft') patch = { rectR: 0 };
        else if (e.key === 'ArrowRight') patch = { rectR: most };
      }
      if (patch) {
        setShapeMemo(app, patch);
        app.emit('tool', this); // the options bar shows the new Sides, Points or Corner radius
        if (d.moved && this.lastPt) this.update(e, this.lastPt);
      }
      return true; // an arrow key during a drag is never a nudge
    },

    onPointerMove(e, pt) {
      const d = this.drag;
      this.lastPt = pt;
      if (!d) return;
      const sp = this.app.view.toScreen(pt);
      if (!d.moved && Math.hypot(sp[0] - d.startScreen[0], sp[1] - d.startScreen[1]) < DRAG_PX) return;
      d.moved = true;
      this.update(e, pt);
    },

    async onPointerUp(e, pt) {
      const app = this.app;
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      app.setPreview(null);
      if (d.moved) {
        this.drag = d;
        this.update(e, pt); // the keys as they are at the release
        this.drag = null;
        setLiveInfo(app, null);
        app.setPreview(null);
        if (d.shape) app.run('object.add', { items: [{ type: 'path', shape: d.shape }], label });
        app.requestRender();
        return;
      }
      // a click: the size dialog
      this.asking = true;
      try {
        const v = await askShapeSize(app, kind, getShapeMemo(app));
        if (!v || app.destroyed) return;
        const patch = remember(v);
        setShapeMemo(app, patch);
        app.emit('tool', this); // the options bar shows what the dialog just set (Sides, Points, Corner radius)
        const shape = shapeFromSizes(kind, d.a, fromDialog(v), { centered: e.altKey });
        if (shape) app.run('object.add', { items: [{ type: 'path', shape }], label });
      } finally {
        this.asking = false;
        app.requestRender();
      }
    },

    onKeyDown(e) {
      if (e.key === 'Shift' || e.key === 'Alt' || e.key === 'Control' || e.key === 'Meta') {
        if (this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
        return false;
      }
      if (e.key === 'Escape') {
        if (this.drag) {
          this.cancel();
          return true;
        }
        if (this.app.selection.items.length) {
          this.app.deselect();
          return true;
        }
      }
      if (ARROWS[e.key]) {
        if (this.drag) return this.countKey(e);
        // no drag: the arrow keys nudge the selection, as they do with the Selection tool
        if (e.ctrlKey || e.metaKey || e.altKey) return false;
        const ids = this.app.selectedIds();
        if (!ids.length) return false;
        const step = this.app.prefs.nudge * (e.shiftKey ? this.app.prefs.bigNudge : 1);
        this.app.run('object.move', { ids, dx: ARROWS[e.key][0] * step, dy: ARROWS[e.key][1] * step });
        return true;
      }
      return false;
    },

    onKeyUp(e) {
      if ((e.key === 'Shift' || e.key === 'Alt' || e.key === 'Control' || e.key === 'Meta') && this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
    },

    drawOverlay(ctx, view) {
      const d = this.drag;
      if (!d?.moved) return;
      d.snap.draw(ctx, view);
      if (d.shape) {
        const [x, y] = view.toScreen(d.to);
        drawTag(ctx, measure(d.shape, this.app.prefs.units), x + 8, y + 22, overlayColors(ctx));
      }
    },
  });
}
