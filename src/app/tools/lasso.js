/**
 * Lasso (Q): drag a free loop around the points to pick (selection-transform.md section 5, LAS-1..3). The loop closes itself when the button
 * goes up. It picks the anchor points inside it - of every visible, unlocked path, groups entered - and, on a path with no point inside, the
 * segments the loop's outline crosses. Shift adds to the selection, Alt takes the points inside away from it; a click without a drag on empty
 * canvas empties the selection (Shift keeps it). Esc drops the loop.
 *
 * The selection it makes is the Direct Selection tool's kind (paths with chosen points), so Delete, the arrow keys, Join and Average act on
 * the points. Selecting is not a document change: no undo step. While a group is isolated only its members' points can be picked.
 */
import { registerTool } from './registry.js';
import { lassoPick } from '../../core/doc/select.js';
import { findById } from '../docindex.js';
import { anchorCount } from '../../core/geom/path.js';
import { selectSegments, segmentSelection, selectedLeaves, anchorSet, drawAnchors, drawSegmentHighlight } from '../pathkit.js';
import { scopeFor, isolatedId, exitIsolation } from '../isolation.js';
import { lassoCursor } from '../selectcursors.js';
import '../selecticons.js';

const MIN_STEP_PX = 2; // a point is added to the loop when the pointer is this far from the last one
const DRAG_PX = 3;

const cloneAnchors = (anchors) => Object.fromEntries(Object.entries(anchors || {}).map(([id, list]) => [id, list.map((p) => [...p])]));
const has = (list, s, a) => (list || []).some(([ps, pa]) => ps === s && pa === a);

registerTool({
  id: 'lasso',
  title: 'Lasso',
  key: 'q',
  icon: 'lasso',
  order: 22,
  hint: 'Drag a loop around points to select them (Shift to add, Alt to take away)',
  tip: 'The loop closes itself. It picks the points inside it, and the segments it crosses on a path with none inside. Click empty canvas to deselect',
  drag: null,
  mods: { shift: false, alt: false },
  cursor() {
    return lassoCursor(this.mods.alt ? 'del' : this.mods.shift ? 'add' : null);
  },

  activate() {
    this.drag = null;
    this.mods = { shift: false, alt: false };
  },

  cancel() {
    if (!this.drag) return;
    this.drag = null;
    this.app.requestRender();
  },

  deactivate() {
    this.cancel();
  },

  onPointerDown(e, pt) {
    this.mods = { shift: !!e.shiftKey, alt: !!e.altKey };
    this.drag = { pts: [pt], startScreen: this.app.view.toScreen(pt), moved: false, shift: !!e.shiftKey, alt: !!e.altKey };
  },

  onPointerMove(e, pt) {
    this.mods = { shift: !!e.shiftKey, alt: !!e.altKey };
    const d = this.drag;
    if (!d) return;
    const app = this.app;
    const sp = app.view.toScreen(pt);
    if (!d.moved && Math.hypot(sp[0] - d.startScreen[0], sp[1] - d.startScreen[1]) < DRAG_PX) return;
    d.moved = true;
    d.shift = !!e.shiftKey;
    d.alt = !!e.altKey;
    const last = app.view.toScreen(d.pts.at(-1));
    if (Math.hypot(sp[0] - last[0], sp[1] - last[1]) >= MIN_STEP_PX) d.pts.push(pt);
    app.requestRender();
  },

  onPointerUp(e, pt) {
    const app = this.app;
    const d = this.drag;
    this.drag = null;
    this.mods = { shift: !!e.shiftKey, alt: !!e.altKey };
    if (!d) return;
    if (!d.moved) {
      if (!e.shiftKey && !e.altKey) app.deselect();
      app.requestRender();
      return;
    }
    const poly = [...d.pts, pt];
    const found = lassoPick(app.doc, poly, scopeFor(app));
    this.apply(found, !!e.shiftKey, !!e.altKey);
    app.requestRender();
  },

  /** Makes the selection from what the loop picked: replaces it, adds to it (Shift) or takes the points away from it (Alt). */
  apply(found, shift, alt) {
    const app = this.app;
    const sel = app.selection;
    let items = [];
    let anchors = {};
    let segs = {};
    if (shift || alt) {
      items = [...sel.items];
      anchors = cloneAnchors(sel.anchors);
      segs = segmentSelection(app);
    }
    if (alt) {
      for (const id of items.slice()) {
        // an object selected whole has all its points selected; the loop takes some of them away
        const hit = found.anchors[id];
        const f = findById(app.doc, id);
        if (!f || f.item.type !== 'path') continue;
        if (!anchors[id] && hit) {
          anchors[id] = [];
          f.item.subpaths.forEach((sp, s) => {
            for (let a = 0; a < anchorCount(sp); a++) anchors[id].push([s, a]);
          });
        }
      }
      for (const [id, list] of Object.entries(found.anchors)) {
        if (!anchors[id]) continue;
        anchors[id] = anchors[id].filter(([s, a]) => !has(list, s, a));
        if (!anchors[id].length) {
          delete anchors[id];
          if (!segs[id]) items = items.filter((x) => x !== id);
        }
      }
      for (const [id, list] of Object.entries(found.segments)) {
        if (!segs[id]) continue;
        segs[id] = segs[id].filter(([s, i]) => !has(list, s, i));
        if (!segs[id].length) {
          delete segs[id];
          if (!anchors[id]) items = items.filter((x) => x !== id);
        }
      }
    } else {
      for (const id of found.items) if (!items.includes(id)) items.push(id);
      for (const [id, list] of Object.entries(found.anchors)) {
        anchors[id] = anchors[id] || [];
        for (const [s, a] of list) if (!has(anchors[id], s, a)) anchors[id].push([s, a]);
      }
      for (const [id, list] of Object.entries(found.segments)) {
        segs[id] = segs[id] || [];
        for (const [s, i] of list) if (!has(segs[id], s, i)) segs[id].push([s, i]);
      }
    }
    if (Object.keys(segs).length) selectSegments(app, segs, items, anchors);
    else app.session.setSelection({ items, anchors });
  },

  onKeyDown(e) {
    if (e.key === 'Shift' || e.key === 'Alt') {
      this.mods = { shift: e.key === 'Shift' || this.mods.shift, alt: e.key === 'Alt' || this.mods.alt };
      this.refreshCursor();
      return false;
    }
    if (e.key === 'Escape') {
      if (this.drag) {
        this.cancel();
        return true;
      }
      if (isolatedId(this.app)) {
        exitIsolation(this.app);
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
    if (e.key === 'Shift' || e.key === 'Alt') {
      this.mods = { shift: e.key === 'Shift' ? false : this.mods.shift, alt: e.key === 'Alt' ? false : this.mods.alt };
      this.refreshCursor();
    }
    return false;
  },

  refreshCursor() {
    const canvas = this.app.stage?.canvas;
    if (canvas) canvas.style.cursor = this.cursor();
  },

  drawOverlay(ctx, view) {
    const app = this.app;
    const d = this.drag;
    // the points picked so far are drawn solid, as Direct Selection draws them
    const segs = segmentSelection(app);
    selectedLeaves(app).slice(0, 200).forEach(({ item, layer }) => {
      const sel = anchorSet(app.selection, item.id);
      const mine = segs[item.id] || null;
      if (mine) for (const [s, i] of mine) drawSegmentHighlight(ctx, view, item, s, i, layer.color);
      drawAnchors(ctx, view, item, layer.color, { selected: sel, handlesOf: sel, around: sel, segments: mine });
    });
    if (!d?.moved || d.pts.length < 2) return;
    const accent = getComputedStyle(ctx.canvas).getPropertyValue('--accent').trim() || '#2f8fd8';
    const pts = d.pts.map((p) => view.toScreen(p));
    ctx.save();
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.1;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();
  },
});
