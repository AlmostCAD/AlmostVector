/**
 * Measure: drag from one point to another and read the distance, the angle, and the horizontal and vertical difference. Nothing is added to
 * the drawing and nothing goes on the undo list.
 *
 *   press, drag, release   a line from the first point to the pointer, with a small label at its end (distance and angle); both ends snap
 *                          like every tool (anchors, centers, corners, midpoints, crossings, the grid), so a measurement between two corners is exact
 *   Shift                  the line goes in 45 degree steps
 *   Escape                 clears the line; picking another tool does too. Otherwise the last measurement stays until the next one starts
 *
 * The numbers are in the INFO panel (shown if it was hidden) in the display unit, and a click on a number there copies it. A click without
 * a drag clears the line.
 */
import { registerTool } from './registry.js';
import { registerIcons, draw } from '../icons.js';
import { constrain45 } from './select.js';
import { createSnapper, drawTag, overlayColors } from '../snap.js';
import { setLiveInfo } from '../liveinfo.js';
import { formatLength, formatAngle } from '../../core/units.js';

const DRAG_PX = 3;
const { svg, ln, rc, ci, grp, colors } = draw;
const { K, L, B, O, W } = colors;

registerIcons({
  // a ruler lying across the corner with its tick marks, the two ends of a measurement in orange
  measure: svg(grp(rc(-15, -4.5, 30, 9, L, K, 1.3, 1) + [-10, -5, 0, 5, 10].map((x, i) => ln(x, -4.5, x, i % 2 ? -0.5 : 1.5, B, 1.3)).join(''), 'translate(16 16) rotate(-45)') + ci(5, 27, 2.4, W, O, 1.6) + ci(27, 5, 2.4, W, O, 1.6)),
});

/** The numbers of a measurement from a to b, as setLiveInfo wants them (document inches, radians). */
export function measurement(a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return { kind: 'measure', dx, dy, d: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) };
}

/** The label on the canvas: the distance and the angle in the display unit, like "5\"  53.13°". */
export function measureLabel(m, prefs) {
  return `${formatLength(m.d, { units: prefs?.units || 'frac' })}  ${formatAngle(m.angle, { places: 2 })}`;
}

registerTool({
  id: 'measure',
  title: 'Measure',
  icon: 'measure',
  order: 125,
  hint: 'Drag from point to point to measure (Shift in 45° steps); the numbers are in INFO',
  tip: 'The line snaps to points like every tool. Click a number in INFO to copy it. Escape clears the line. Nothing is added to the drawing',
  cursor: 'crosshair',
  drag: null, // { a, b, screen0, moved, snap }
  line: null, // the measurement on show: { a, b }
  hoverSnap: null,
  lastPt: null,
  snapper: null,

  activate() {
    this.snapper = createSnapper(this.app, {});
  },

  /** The tool is put away: the line and its numbers go. */
  deactivate() {
    this.drag = null;
    this.line = null;
    this.hoverSnap = null;
    setLiveInfo(this.app, null);
    this.app.requestRender();
  },

  /** A gesture is dropped (Undo, a new drawing ...): a line being dragged goes; a finished measurement stays. */
  cancel() {
    if (!this.drag) return;
    this.drag = null;
    this.line = null;
    setLiveInfo(this.app, null);
    this.app.requestRender();
  },

  snap() {
    return (this.snapper ||= createSnapper(this.app, {}));
  },

  /** Where a point at `pt` lands; with `from` and Shift it is held to a 45 degree line from there. */
  place(pt, e, from) {
    const snap = this.snap();
    if (from && e.shiftKey) {
      const [dx, dy] = constrain45(pt[0] - from[0], pt[1] - from[1]);
      if (dx || dy) {
        const u = [dx, dy];
        const len = Math.hypot(dx, dy);
        return snap.point([from[0] + dx, from[1] + dy], e, { along: { base: from, u: [u[0] / len, u[1] / len] } });
      }
      return [from[0], from[1]];
    }
    return snap.point(pt, e);
  },

  showPanel() {
    const app = this.app;
    const info = app.panelInfo('info');
    if (!info.shown || !info.open) app.setPanel('info', { shown: true, open: true });
  },

  onPointerDown(e, pt) {
    const app = this.app;
    this.lastPt = pt;
    const a = this.place(pt, e, null);
    this.hoverSnap = null;
    this.drag = { a, b: a, screen0: app.view.toScreen(pt), moved: false };
  },

  onPointerMove(e, pt) {
    const app = this.app;
    this.lastPt = pt;
    const d = this.drag;
    if (!d) {
      // before the press: the snap marker says where the first point would land
      this.place(pt, e, null);
      this.hoverSnap = this.snap().last ? true : null;
      app.requestRender();
      return;
    }
    const sp = app.view.toScreen(pt);
    if (!d.moved && Math.hypot(sp[0] - d.screen0[0], sp[1] - d.screen0[1]) < DRAG_PX) return;
    if (!d.moved) {
      d.moved = true;
      this.showPanel();
    }
    this.update(e, pt);
  },

  /** The line to the pointer at `pt` with the keys as `e` says; the numbers go to INFO. */
  update(e, pt) {
    const d = this.drag;
    d.b = this.place(pt, e, d.a);
    this.line = { a: d.a, b: d.b };
    setLiveInfo(this.app, measurement(d.a, d.b));
    this.app.requestRender();
  },

  onPointerUp(e, pt) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (!d.moved) {
      // a click: the old measurement goes
      this.line = null;
      setLiveInfo(this.app, null);
      this.app.requestRender();
      return;
    }
    this.drag = d;
    this.update(e, pt);
    this.drag = null;
    this.snap().clear();
    // the line and its numbers stay until the next measurement or another tool
  },

  onPointerLeave() {
    if (this.hoverSnap) {
      this.hoverSnap = null;
      this.app.requestRender();
    }
  },

  onKeyDown(e) {
    if (e.key === 'Shift') {
      if (this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
      return false;
    }
    if (e.key === 'Escape') {
      if (this.drag || this.line) {
        this.drag = null;
        this.line = null;
        setLiveInfo(this.app, null);
        this.app.requestRender();
        return true;
      }
    }
    return false;
  },

  onKeyUp(e) {
    if (e.key === 'Shift' && this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
  },

  drawOverlay(ctx, view) {
    const colorsNow = overlayColors(ctx);
    const snap = this.snapper;
    if (this.drag || this.hoverSnap) snap?.draw(ctx, view);
    const line = this.line;
    if (!line) return;
    const [x0, y0] = view.toScreen(line.a);
    const [x1, y1] = view.toScreen(line.b);
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = colorsNow.accent || '#2f8fd8';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    // a small square at each end
    ctx.fillStyle = colorsNow.labelBg || '#080b11';
    ctx.lineWidth = 1;
    for (const [x, y] of [[x0, y0], [x1, y1]]) {
      ctx.fillRect(Math.round(x) - 3.5, Math.round(y) - 3.5, 7, 7);
      ctx.strokeRect(Math.round(x) - 3.5, Math.round(y) - 3.5, 7, 7);
    }
    ctx.restore();
    const m = measurement(line.a, line.b);
    drawTag(ctx, measureLabel(m, this.app.prefs), x1, y1, colorsNow);
  },
});
