/**
 * Pencil (N): draws a freehand line. The pointer's track is shown as it is made; on release the whole track becomes ONE path, fitted with
 * straight runs, true corners and smooth cubic curves within the Fidelity (path.fromPoints, `prefs.pencilTol` screen pixels at the zoom
 * it was drawn). Alt held at release closes the path, and so does ending the line on its own start. Shift does nothing here.
 * A new Pencil path has a line and no fill, like the usual programs' Pencil.
 */
import { registerTool } from './registry.js';
import { h, numberField } from '../dom.js';
import { createSnapper, overlayColors } from '../snap.js';
import { cursorFor } from '../cursors.js';

const MIN_STEP_PX = 1.5; // the track keeps a point only when the pointer has moved this far from the last one
const CLICK_PX = 3;
const MAX_POINTS = 20000;
const CLOSE_PX = 8; // ending this close to the start closes the path (when the line has gone round)
const CLOSE_AFTER_PX = 48; // ... and the track is at least this long
const LINE_STYLE = { fill: null };

registerTool({
  id: 'pencil',
  title: 'Pencil',
  key: 'n',
  icon: 'pencil',
  order: 50,
  hint: 'Drag to draw a freehand line, fitted with curves and straight runs. Alt closes the line',
  line: null, // { pts, screen (last kept, px), length (px), start (px), closing }
  lastPt: null,

  cursor() {
    return cursorFor('pencil');
  },

  options: {
    build(app) {
      const f = numberField({
        kind: 'number', value: app.prefs.pencilTol, min: 0.5, max: 20, cls: 'short',
        title: 'Fidelity, in screen pixels: a low number follows the pointer closely, a high one gives a smoother line with fewer points',
        onCommit: (v) => app.setPrefs({ pencilTol: v }),
        onError: (msg) => app.toast(msg, 'error'),
      });
      return [h('span.jdv-plabel', 'Fidelity'), f.el, h('span.jdv-plabel', 'px')];
    },
  },

  cancel() {
    if (!this.line) return;
    this.line = null;
    this.app.requestRender();
  },

  /** Is the line ending where it began (or does Alt say so)? */
  closes(e) {
    const l = this.line;
    if (!l) return false;
    if (e.altKey) return true;
    return l.length >= CLOSE_AFTER_PX && Math.hypot(l.screen[0] - l.start[0], l.screen[1] - l.start[1]) <= CLOSE_PX;
  },

  onPointerDown(e, pt) {
    const app = this.app;
    const snap = createSnapper(app, {});
    const first = snap.point(pt, e);
    const sp = app.view.toScreen(pt);
    this.lastPt = pt;
    this.line = { pts: [first], screen: sp, length: 0, start: app.view.toScreen(first), closing: false, moved: false };
  },

  onPointerMove(e, pt) {
    const app = this.app;
    const l = this.line;
    this.lastPt = pt;
    if (!l) return;
    const sp = app.view.toScreen(pt);
    const step = Math.hypot(sp[0] - l.screen[0], sp[1] - l.screen[1]);
    if (step >= MIN_STEP_PX && l.pts.length < MAX_POINTS) {
      l.pts.push(pt);
      l.length += step;
      l.screen = sp;
    }
    if (!l.moved && Math.hypot(sp[0] - l.start[0], sp[1] - l.start[1]) >= CLICK_PX) l.moved = true;
    l.closing = this.closes(e);
    app.requestRender();
  },

  onPointerUp(e, pt) {
    const app = this.app;
    const l = this.line;
    this.line = null;
    app.requestRender();
    if (!l || !l.moved) return; // a click draws nothing
    const end = app.view.toScreen(pt);
    const closed = !!e.altKey || (l.length >= CLOSE_AFTER_PX && Math.hypot(end[0] - l.start[0], end[1] - l.start[1]) <= CLOSE_PX);
    const points = l.pts.slice();
    const last = points[points.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0) points.push(pt);
    app.run('path.fromPoints', { points, closed, tol: app.view.toDocLen(app.prefs.pencilTol), style: LINE_STYLE });
  },

  onKeyDown(e) {
    if (e.key === 'Alt' && this.line) {
      this.line.closing = true;
      this.app.requestRender();
      return false;
    }
    if (e.key === 'Escape') {
      if (this.line) {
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
    if (e.key === 'Alt' && this.line) {
      this.line.closing = this.closes({ altKey: false });
      this.app.requestRender();
    }
  },

  drawOverlay(ctx, view) {
    const l = this.line;
    if (!l || l.pts.length < 2) return;
    const colors = overlayColors(ctx);
    const layer = this.app.doc.layers.find((x) => x.id === this.app.session.activeLayer);
    ctx.save();
    ctx.strokeStyle = layer?.color || colors.accent;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash([]);
    ctx.beginPath();
    l.pts.forEach((p, i) => {
      const [x, y] = view.toScreen(p);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    if (l.closing) ctx.closePath();
    ctx.stroke();
    if (l.closing) {
      // the start is marked: letting go now closes the path
      ctx.strokeStyle = colors.guide;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(l.start[0], l.start[1], CLOSE_PX, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  },
});
