/**
 * Zoom (Z): click zooms in about the pointer, Alt+click zooms out (the usual key of illustration programs) and so does Shift+click (JD
 * PDF's way), a dragged box zooms to fit that box. While Alt or Shift is held the magnifier shows its minus. The levels are view.js
 * ZOOM_STEPS (3 % .. 6400 %). Escape drops a box that is being drawn. Double-clicking the tool's button goes to 100 % (the workspace calls
 * onToolDoubleClick).
 */
import { registerTool } from './registry.js';

const BOX_PX = 4; // a drag shorter than this is a click

registerTool({
  id: 'zoom',
  title: 'Zoom',
  key: 'z',
  icon: 'zoom',
  order: 910,
  hint: 'Click to zoom in, Alt+click to zoom out, drag a box to zoom to it',
  drag: null,
  onToolDoubleClick(app) {
    app.view.actualSize();
  },
  out: false, // Alt or Shift is held: a click zooms out
  cursor() {
    return this.out ? 'zoom-out' : 'zoom-in';
  },
  deactivate() {
    this.drag = null;
    this.out = false;
  },
  cancel() {
    if (!this.drag) return;
    this.drag = null;
    this.app.requestRender();
  },
  setOut(on) {
    if (this.out === on) return;
    this.out = on;
    this.app.stage?.updateCursor();
  },
  onKeyDown(e) {
    if (e.key === 'Alt' || e.key === 'Shift') this.setOut(e.altKey || e.shiftKey);
    else if (e.key === 'Escape' && this.drag) {
      this.cancel();
      return true;
    }
    return false;
  },
  onKeyUp(e) {
    if (e.key === 'Alt' || e.key === 'Shift') this.setOut(e.altKey || e.shiftKey); // one of the two may still be held
    return false;
  },
  onPointerDown(e, pt) {
    const out = e.altKey || e.shiftKey;
    this.setOut(out);
    const s = this.app.view.toScreen(pt);
    this.drag = { start: s, cur: s, moved: false, out };
  },
  onPointerMove(e, pt) {
    this.setOut(e.altKey || e.shiftKey);
    const d = this.drag;
    if (!d) return;
    d.cur = this.app.view.toScreen(pt);
    if (!d.moved && Math.hypot(d.cur[0] - d.start[0], d.cur[1] - d.start[1]) >= BOX_PX) d.moved = true;
    if (d.moved) this.app.requestRender();
  },
  onPointerUp(e, pt) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const view = this.app.view;
    const cur = view.toScreen(pt);
    if (d.moved && !d.out) {
      view.fitScreenRect([d.start[0], d.start[1], cur[0], cur[1]]);
    } else {
      view.step(d.out ? -1 : 1, d.start);
    }
    this.app.requestRender();
  },
  drawOverlay(ctx) {
    const d = this.drag;
    if (!d || !d.moved || d.out) return;
    const accent = getComputedStyle(ctx.canvas).getPropertyValue('--accent').trim() || '#2f8fd8';
    const x = Math.min(d.start[0], d.cur[0]);
    const y = Math.min(d.start[1], d.cur[1]);
    const w = Math.abs(d.cur[0] - d.start[0]);
    const hgt = Math.abs(d.cur[1] - d.start[1]);
    ctx.save();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.1;
    ctx.fillRect(x, y, w, hgt);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w, hgt);
    ctx.restore();
  },
});
