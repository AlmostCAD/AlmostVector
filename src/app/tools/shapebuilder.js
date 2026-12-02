/**
 * Shape Builder (Shift+M): works on the selected shapes. Where their outlines cross they make regions; the region under the pointer is
 * tinted. Click a region to take it out as a shape of its own, drag across several regions to merge them into one shape, hold Alt to
 * delete the regions you click or drag across instead, hold Shift and drag a box to take everything the box touches. The new shape looks
 * like the object where the drag started. One gesture is one command (path.shapeBuilder, one undo step, "Shape builder"); Esc during a
 * drag drops it. The result keeps its true arcs: the regions come from the same Divide the Pathfinder uses (core/geom/pathfinder.js).
 *
 * Needs two or more shapes selected (say so in the status bar otherwise). Double-click the tool's button for the options.
 * Not built: closing gaps in open outlines, deleting a stray edge with Alt, cutting one shape with open lines.
 */
import { registerTool } from './registry.js';
import { registerIcons, draw } from '../icons.js';
import { findById } from '../docindex.js';
import { cursorFor } from '../cursors.js';
import { h, dialog, check } from '../dom.js';
import { pathOf } from '../render.js';
import { overlayColors } from '../snap.js';
import { BooleanError } from '../../core/geom/boolean.js';
import { dividePieces, faceIndexAt, facesTouchedByPath, facesTouchedByRect, regionOfInput } from '../../core/geom/pathfinder.js';
import { inPaintOrder } from '../../core/commands/util.js';
import { effectiveFlags } from '../../core/doc/model.js';

const { svg, ci, pa, pg, ln, colors } = draw;
const { K, B, BT, O, W } = colors;

registerIcons({
  // two overlapping circles, the lens between them taken out (blue), and the arrow that drags across with a plus
  shapebuilder: svg(ci(12.5, 14, 8.5, BT, K, 1.4) + ci(19.5, 14, 8.5, BT, K, 1.4) + pa('M16,6.4A8.5,8.5 0 0 1 16,21.6A8.5,8.5 0 0 1 16,6.4Z', B, K, 1.2) +
    pg([[17, 17.5], [17, 29.5], [20.2, 26.6], [22.6, 31.4], [24.6, 30.4], [22.2, 25.8], [26.4, 25.8]], W, K, 1.3) + ln(26.5, 8.5, 26.5, 14.5, O, 1.8) + ln(23.5, 11.5, 29.5, 11.5, O, 1.8)),
});

/** What the options dialog remembers (app.remember('shapebuilder')). */
export const SHAPE_BUILDER_DEFAULTS = Object.freeze({ openAsClosed: true, rubberBand: true });

const CLICK_PX = 4;
const MIN_STEP_PX = 2;

/** The paths of the selected items (groups opened) that can be changed, in paint order. */
function gatherPaths(app) {
  const seen = new Set();
  const ids = [];
  const walk = (it) => {
    if (it.type === 'group') it.items.forEach(walk);
    else if (!seen.has(it.id)) {
      seen.add(it.id);
      ids.push(it.id);
    }
  };
  for (const id of app.selectedIds()) {
    const f = findById(app.doc, id);
    if (f) walk(f.item);
  }
  const ok = ids.filter((id) => {
    const fl = effectiveFlags(app.doc, id);
    return fl && !fl.locked && !fl.hidden;
  });
  return inPaintOrder(app.doc, ok).map((id) => findById(app.doc, id).item);
}

/** Double-clicking the tool's button: its two options. Each one changes what the tool does (tested). */
export function openShapeBuilderOptions(app) {
  const mem = app.recall('shapebuilder', SHAPE_BUILDER_DEFAULTS);
  const open = check('Consider open filled paths as closed', mem.openAsClosed !== false, null, 'A path that is not closed counts as a shape, its ends joined by a straight line, like its fill. When this is off such paths are left alone');
  const band = check('Show the drag path', mem.rubberBand !== false, null, 'Draw a line along the path of the pointer while dragging across regions');
  return dialog({
    title: 'SHAPE BUILDER TOOL OPTIONS',
    body: h('div.jdv-form', open.el, band.el),
    width: 460,
    buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
    validate: () => {
      app.remember('shapebuilder', { openAsClosed: open.input.checked, rubberBand: band.input.checked });
      return '';
    },
  });
}

registerTool({
  id: 'shapebuilder',
  title: 'Shape Builder',
  key: 'shift+m',
  icon: 'shapebuilder',
  order: 115,
  hint: 'Drag across regions to merge, click one to split it out, Alt to delete, Shift+drag a box',
  tip: 'Select two or more overlapping shapes first. Click a region to make it a shape of its own, drag across regions to merge them into one shape that looks like the one where you started. Hold Alt to delete the regions you click or drag across. Hold Shift and drag a box to take everything the box touches. Esc drops a drag. Double-click the button for options',
  state: null, // { faces, paths, key } worked out for the selected shapes
  drag: null, // { path: [[x, y]], erase, box, touched: Set of face indexes }
  hoverFace: -1,
  alt: false,
  offs: [],

  cursor() {
    return cursorFor('direct', this.alt || this.drag?.erase ? 'del' : 'add');
  },

  onToolDoubleClick(app) {
    openShapeBuilderOptions(app);
  },

  activate() {
    const app = this.app;
    this.offs = ['selection', 'change'].map((t) => app.on(t, () => this.refresh()));
    this.refresh();
  },

  deactivate() {
    for (const off of this.offs) off();
    this.offs = [];
    this.drag = null;
    this.state = null;
    this.hoverFace = -1;
    this.alt = false;
  },

  cancel() {
    if (this.drag) {
      this.drag = null;
      this.app.requestRender();
    }
  },

  options() {
    return { ...SHAPE_BUILDER_DEFAULTS, ...this.app.recall('shapebuilder', SHAPE_BUILDER_DEFAULTS) };
  },

  /** The selection or the drawing changed: drop what was worked out, and say in the status bar what is missing. */
  refresh() {
    const app = this.app;
    this.state = null;
    this.hoverFace = -1;
    const n = gatherPaths(app).length;
    app.setHint(n < 2 ? 'Select two or more overlapping shapes first, then use this tool on them' : this.hint);
    app.requestRender();
  },

  /** The faces of the selected shapes, worked out when first needed; null when fewer than two shapes are selected or they cannot be combined. */
  faces() {
    const app = this.app;
    const opt = this.options();
    const key = String(opt.openAsClosed);
    if (this.state && this.state.doc === app.doc && this.state.key === key) return this.state;
    let paths = gatherPaths(app);
    if (!opt.openAsClosed) paths = paths.filter((p) => p.subpaths.some((sp) => sp.closed));
    if (paths.length < 2) return null;
    let faces;
    try {
      faces = dividePieces(paths.map((p) => regionOfInput({ subpaths: p.subpaths, fillRule: p.fillRule })));
    } catch (e) {
      if (!(e instanceof BooleanError)) throw e;
      app.setHint(e.message);
      return null;
    }
    this.state = { doc: app.doc, key, faces, paths };
    return this.state;
  },

  setAlt(on) {
    if (this.alt === on) return;
    this.alt = on;
    this.app.stage?.updateCursor();
  },

  onKeyDown(e) {
    if (e.key === 'Alt') this.setAlt(true);
    if (e.key === 'Escape' && this.drag) {
      this.cancel();
      return true;
    }
    return false;
  },

  onKeyUp(e) {
    if (e.key === 'Alt') this.setAlt(false);
  },

  onPointerMove(e, pt) {
    const app = this.app;
    this.setAlt(e.altKey);
    const st = this.faces();
    if (!st) return;
    if (this.drag) {
      const d = this.drag;
      const last = d.path[d.path.length - 1];
      if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < app.view.toDocLen(MIN_STEP_PX)) return;
      d.path.push(pt);
      d.endFace = faceIndexAt(st.faces, pt);
      d.erase = d.erase || e.altKey;
      if (d.box) {
        d.rect = [d.path[0][0], d.path[0][1], pt[0], pt[1]];
        d.touched = new Set(facesTouchedByRect(st.faces, d.rect));
      } else for (const k of facesTouchedByPath(st.faces, [last, pt])) d.touched.add(k);
      app.requestRender();
      return;
    }
    const k = faceIndexAt(st.faces, pt);
    if (k !== this.hoverFace) {
      this.hoverFace = k;
      app.requestRender();
    }
  },

  onPointerLeave() {
    if (this.hoverFace !== -1) {
      this.hoverFace = -1;
      this.app.requestRender();
    }
  },

  onPointerDown(e, pt) {
    const st = this.faces();
    if (!st) {
      this.app.toast('Select two or more overlapping shapes first', 'warn');
      return;
    }
    this.setAlt(e.altKey);
    const touched = new Set();
    const k = faceIndexAt(st.faces, pt);
    if (k >= 0) touched.add(k);
    this.drag = { path: [pt], erase: !!e.altKey, box: !!e.shiftKey, rect: null, touched, down: [e.clientX, e.clientY], startFace: k, endFace: k };
    this.app.requestRender();
  },

  onPointerUp(e, pt) {
    const app = this.app;
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const px = Math.hypot(e.clientX - d.down[0], e.clientY - d.down[1]);
    const st = this.faces();
    if (!st) return;
    const mode = d.erase || e.altKey ? 'erase' : 'merge';
    const params = { ids: st.paths.map((p) => p.id), mode, openAsClosed: this.options().openAsClosed };
    let touched;
    if (d.box && px > CLICK_PX) {
      params.rect = [d.path[0][0], d.path[0][1], pt[0], pt[1]];
      touched = facesTouchedByRect(st.faces, params.rect);
    } else {
      params.path = px > CLICK_PX ? [...d.path, pt] : [d.path[0]];
      touched = facesTouchedByPath(st.faces, params.path);
      // a drag that starts on empty paper and ends on empty paper is not a gesture on any region (Shift+drag, the box, may start anywhere)
      if (d.startFace < 0 && faceIndexAt(st.faces, pt) < 0) touched = [];
    }
    this.hoverFace = -1;
    app.requestRender();
    if (!touched.length) return; // a click or a drag over nothing does nothing
    app.run('path.shapeBuilder', params);
  },

  drawOverlay(ctx, view) {
    const st = this.state;
    if (!st) return;
    const c = overlayColors(ctx);
    const d0 = this.drag;
    const outside = d0 && !d0.box && d0.startFace < 0 && d0.endFace < 0; // from empty paper to empty paper: nothing to show
    const faces = new Set(d0 ? (outside ? [] : d0.touched) : this.hoverFace >= 0 ? [this.hoverFace] : []);
    // A region is shown by a light wash with diagonal lines in the accent color and an accent outline: a plain tint would vanish on a fill
    // of the accent's own color (a blue region on blue paper), the lines show on any fill.
    const base = ctx.getTransform();
    const w = ctx.canvas.width / (base.a || 1); // CSS pixels: the drawing context carries the screen scale
    const hgt = ctx.canvas.height / (base.a || 1);
    const step = 6;
    for (const k of faces) {
      const loops = st.faces[k]?.loops;
      if (!loops) continue;
      const p = pathOf(loops);
      ctx.save();
      ctx.transform(...view.matrix(1));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
      ctx.fill(p, 'nonzero');
      ctx.clip(p, 'nonzero');
      ctx.setTransform(base);
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let x = -hgt; x < w; x += step) {
        ctx.moveTo(x, hgt);
        ctx.lineTo(x + hgt, 0);
      }
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.transform(...view.matrix(1));
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 2 / view.s;
      ctx.stroke(p);
      ctx.restore();
    }
    // the anchor points where the outlines break, on the regions shown
    ctx.save();
    ctx.strokeStyle = c.accent;
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 1;
    for (const k of faces) {
      for (const l of st.faces[k]?.loops || []) {
        for (const s of [{ p: l.start }, ...l.segs]) {
          const [x, y] = view.toScreen(s.p);
          ctx.beginPath();
          ctx.rect(x - 2.5, y - 2.5, 5, 5);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    const d = this.drag;
    if (d && this.options().rubberBand) {
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (d.box && d.rect) {
        const [x0, y0] = view.toScreen([d.rect[0], d.rect[1]]);
        const [x1, y1] = view.toScreen([d.rect[2], d.rect[3]]);
        ctx.setLineDash([4, 3]);
        ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      } else {
        d.path.forEach((p, i) => {
          const [x, y] = view.toScreen(p);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        });
      }
      ctx.stroke();
    }
    ctx.restore();
  },
});
