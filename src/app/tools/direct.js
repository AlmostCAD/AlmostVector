/**
 * Direct Selection (A): works on the anchor points, handles and segments of a path, inside groups too.
 *
 *   click an anchor point        selects it (Shift adds or takes it out); a box drag selects every anchor inside it
 *   click a segment              selects THAT segment (drawn thick, its two points stay hollow); Delete then removes only it
 *   drag an anchor point         moves the selected anchors, several paths in one step         (path.moveAnchors)
 *   drag a handle                moves that handle; a smooth anchor stays smooth, Alt breaks   (path.moveHandle)
 *   drag a segment               a line moves its ends, an arc changes its bulge and stays an arc, a curve reshapes   (path.moveSegment)
 *   drag inside a filled path    moves the path (object.move)
 *   Alt + click a path           selects all its points; Alt + drag moves a copy of the path   (object.move with copy)
 *   arrow keys                   nudge the selected anchors by `prefs.nudge` (Shift: times `prefs.bigNudge`); Delete is Edit > Delete
 *
 * Every drag previews through app.setPreview with what the very command would make (dryRun) and runs ONE command on release. The moving
 * anchor or handle snaps (src/app/snap.js; F3 turns snapping off); Shift holds the move to a 45 degree direction.
 *
 * Feedback before the click: the anchor under the pointer grows and fills, the segment under it is drawn thick, and the cursor says which
 * of the two (or a handle) a press would take. A selected point shows its own handles and those of its neighbours on the segments that
 * touch it, so what shapes both of its segments is in sight.
 */
import { registerTool } from './registry.js';
import { constrain45 } from './select.js';
import { marquee, hitTest } from '../../core/doc/select.js';
import { findById } from '../docindex.js';
import { anchorCount, anchorPoint, anchorHandles } from '../../core/geom/path.js';
import { segPoint } from '../../core/geom/seg.js';
import { createSnapper } from '../snap.js';
import { dryRun, previewOf } from '../dryrun.js';
import { cursorFor } from '../cursors.js';
import { selectedLeaves, anchorSet, pickPart, anchorNear, drawAnchors, drawSegmentHighlight, drawAnchorHover, selectSegments, segmentSelection } from '../pathkit.js';
import { scopeFor, isolatedId, exitIsolation } from '../isolation.js';
import { noteSelectionTool } from './ctrlselect.js';

const DRAG_PX = 3; // a press that moves less than this is a click
const MAX_PATHS_DRAWN = 200; // a selection of thousands shows its outlines (the stage) and the points of the first of them

const unit = (dx, dy) => {
  const l = Math.hypot(dx, dy);
  return l > 0 ? [dx / l, dy / l] : [1, 0];
};
const cloneAnchors = (anchors) => Object.fromEntries(Object.entries(anchors || {}).map(([id, list]) => [id, list.map((p) => [...p])]));
const has = (list, s, a) => (list || []).some(([ps, pa]) => ps === s && pa === a);

/**
 * The mouse cursor for what is under the pointer (cursors.js draws it): the hollow arrow, with a hollow square badge over a point or a
 * handle and a solid one over a path or segment; the plain arrow while moving, drawing a box or over nothing.
 */
function cursorOf(kind) {
  const badge = kind === 'anchor' || kind === 'handle' ? 'anchor' : kind === 'path' ? 'path' : null;
  return cursorFor('direct', badge);
}

registerTool({
  id: 'direct',
  title: 'Direct Selection',
  key: 'a',
  icon: 'direct',
  order: 20,
  hint: 'Click an anchor or a segment to select it, drag to move it. Shift adds, Alt breaks a handle',
  tip: 'Drag a box to select several points. Alt+click selects a whole path, Alt+drag moves a copy',
  drag: null,
  snap: null,
  lastPt: null,
  over: null, // what is under the pointer while no button is down: { kind, id, s, a, i, which } or null
  cursorKind: 'none',
  cursor() {
    return cursorOf(this.cursorKind);
  },

  deactivate() {
    this.over = null;
    this.app.setHover(null);
  },

  cancel() {
    if (!this.drag) return;
    this.drag = null;
    this.snap = null;
    this.app.setPreview(null);
    this.app.requestRender();
  },

  pickTolerance() {
    return this.app.view.toDocLen(Math.max(6, this.app.prefs.snapTolPx || 6));
  },

  /** The segments that are selected: { [pathId]: [[subpath, segment], ...] } (for the tests and the Delete key). */
  selectedSegments() {
    return segmentSelection(this.app);
  },

  /** What is under the pointer: { kind: 'anchor' | 'handle' | 'segment' | 'fill', id (the path), s, a, which, i, t } or null. */
  pick(pt) {
    const scope = scopeFor(this.app);
    if (!scope) return pickPart(this.app, pt, this.pickTolerance());
    // isolation: only what is inside the isolated group can be taken (pickPart's rules, with the scope)
    const app = this.app;
    const tol = this.pickTolerance();
    const hit = hitTest(app.doc, pt, tol, { mode: 'direct', selection: app.selection, outline: app.outline, scope });
    if (!hit) return null;
    if (hit.kind === 'segment') {
      const f = findById(app.doc, hit.id);
      const near = f && anchorNear(f.item, pt, tol);
      if (near) return { kind: 'anchor', id: hit.id, s: near.s, a: near.a };
    }
    return { kind: hit.kind, id: hit.id, s: hit.s, a: hit.a, i: hit.i, t: hit.t, which: hit.which };
  },

  activate() {
    noteSelectionTool(this.app, this.id);
  },

  setSel(items, anchors) {
    this.app.session.setSelection({ items, anchors });
  },

  onPointerDown(e, pt) {
    const app = this.app;
    this.drag = null;
    this.snap = null;
    this.lastPt = pt;
    this.over = null;
    const sp = app.view.toScreen(pt);
    const hit = this.pick(pt);
    if (!hit) {
      if (!e.shiftKey) app.deselect();
      this.drag = { kind: 'marquee', start: pt, startScreen: sp, moved: false, base: e.shiftKey ? { items: [...app.selection.items], anchors: cloneAnchors(app.selection.anchors), segments: segmentSelection(app) } : null };
      return;
    }
    const f = findById(app.doc, hit.id);
    if (f) app.session.setActiveLayer(f.layer.id);
    const base = { start: pt, startScreen: sp, moved: false, hit, cmd: null, valid: false, ids: [hit.id] };
    const sel = app.selection;
    let items = [...sel.items];
    let anchors = cloneAnchors(sel.anchors);
    const addPath = () => {
      if (!items.includes(hit.id)) items.push(hit.id);
    };
    if (hit.kind === 'anchor') {
      const wasSelected = has(anchors[hit.id], hit.s, hit.a) && items.includes(hit.id);
      if (!wasSelected) {
        if (e.shiftKey) {
          addPath();
          anchors[hit.id] = [...(anchors[hit.id] || []), [hit.s, hit.a]];
          this.keepSegments(items, anchors);
        } else {
          items = [hit.id];
          anchors = { [hit.id]: [[hit.s, hit.a]] };
          this.setSel(items, anchors);
        }
      }
      const now = app.selection.anchors;
      const skip = new Set();
      for (const [id, list] of Object.entries(now)) for (const [s, a] of list) skip.add(`${id}:${s}:${a}`);
      this.snap = createSnapper(app, { noBox: new Set(Object.keys(now)), skipAnchor: (id, s, a) => skip.has(`${id}:${s}:${a}`) });
      this.drag = { ...base, kind: 'anchors', wasSelected, toggleOff: e.shiftKey && wasSelected, anchors: cloneAnchors(now), ids: Object.keys(now), anchorPos: anchorPoint(f.item.subpaths[hit.s], hit.a) };
    } else if (hit.kind === 'handle') {
      const spath = f.item.subpaths[hit.s];
      this.snap = createSnapper(app, { noBox: new Set([hit.id]) });
      this.drag = { ...base, kind: 'handle', hp: anchorHandles(spath, hit.a)[hit.which], ap: anchorPoint(spath, hit.a), keep: cloneAnchors(sel.anchors), keepSegments: segmentSelection(app) };
    } else if (hit.kind === 'segment' && !e.altKey) {
      const spath = f.item.subpaths[hit.s];
      const have = segmentSelection(app);
      const mine = has(have[hit.id], hit.s, hit.i);
      let segs = have;
      let wasSelected = mine;
      if (e.shiftKey) {
        // Shift adds the segment, or takes it out when it is in already
        addPath();
        const list = (have[hit.id] || []).filter(([s, i]) => !(mine && s === hit.s && i === hit.i));
        segs = { ...have };
        if (!mine) list.push([hit.s, hit.i]);
        if (list.length) segs[hit.id] = list;
        else delete segs[hit.id];
        this.selectSegs(items, anchors, segs);
      } else if (!mine) {
        items = [hit.id];
        anchors = {};
        segs = { [hit.id]: [[hit.s, hit.i]] };
        this.selectSegs(items, anchors, segs);
        wasSelected = false;
      }
      const p0 = hit.i === 0 ? spath.start : spath.segs[hit.i - 1].p;
      this.drag = { ...base, kind: 'segment', from: segPoint(p0, spath.segs[hit.i], hit.t), wasSelected, toggleOff: e.shiftKey && mine, segs: segmentSelection(app) };
    } else {
      // inside a filled path, or Alt on a segment: the whole path; with Alt a drag takes a copy
      const all = [];
      f.item.subpaths.forEach((spath, s) => {
        for (let a = 0; a < anchorCount(spath); a++) all.push([s, a]);
      });
      if (e.shiftKey) {
        addPath();
        anchors[hit.id] = all;
      } else {
        items = [hit.id];
        anchors = { [hit.id]: all };
      }
      this.setSel(items, anchors);
      this.snap = createSnapper(app, { exclude: new Set(app.selectedIds()) });
      this.drag = { ...base, kind: 'fill', ids: app.selectedIds(), keys: null, copy: !!e.altKey };
    }
  },

  /** Selects the paths with these points and segments (the segments are kept beside the session's selection: pathkit.js). */
  selectSegs(items, anchors, segs) {
    selectSegments(this.app, segs, items, anchors);
  },

  /** A Shift-click on a point keeps the segments that were selected. */
  keepSegments(items, anchors) {
    const segs = segmentSelection(this.app);
    if (Object.keys(segs).length) this.selectSegs(items, anchors, segs);
    else this.setSel(items, anchors);
  },

  /** The command the drag asks for as it stands (modifier keys from `e`), shown as the preview. */
  update(e, pt) {
    const app = this.app;
    const d = this.drag;
    if (d.kind === 'marquee') {
      d.rect = [d.start[0], d.start[1], pt[0], pt[1]];
      app.requestRender();
      return;
    }
    const delta = [pt[0] - d.start[0], pt[1] - d.start[1]];
    const held = (from, want) => {
      // Shift keeps the move to a 45 degree direction from `from`; the snapper slides along that line
      const [dx, dy] = e.shiftKey ? constrain45(want[0] - from[0], want[1] - from[1]) : [want[0] - from[0], want[1] - from[1]];
      const target = [from[0] + dx, from[1] + dy];
      if (!this.snap) return target;
      return this.snap.point(target, e, e.shiftKey && (dx || dy) ? { along: { base: from, u: unit(dx, dy) } } : {});
    };
    if (d.kind === 'anchors') {
      const got = held(d.anchorPos, [d.anchorPos[0] + delta[0], d.anchorPos[1] + delta[1]]);
      d.cmd = ['path.moveAnchors', { anchors: d.anchors, dx: got[0] - d.anchorPos[0], dy: got[1] - d.anchorPos[1] }];
    } else if (d.kind === 'handle') {
      const to = held(d.ap, [d.hp[0] + delta[0], d.hp[1] + delta[1]]);
      const { id, s, a, which } = d.hit;
      d.cmd = ['path.moveHandle', { id, s, a, which, to, linked: !e.altKey }];
    } else if (d.kind === 'segment') {
      const [dx, dy] = e.shiftKey ? constrain45(delta[0], delta[1]) : delta;
      d.cmd = ['path.moveSegment', { id: d.hit.id, s: d.hit.s, i: d.hit.i, from: d.from, to: [d.from[0] + dx, d.from[1] + dy] }];
    } else {
      let [dx, dy] = e.shiftKey ? constrain45(delta[0], delta[1]) : delta;
      if (this.snap) {
        d.keys ||= this.snapKeys(d.ids);
        [dx, dy] = this.snap.move(d.keys, [dx, dy], e, { along: e.shiftKey && (dx || dy) ? unit(dx, dy) : null });
      }
      d.copy = !!e.altKey;
      d.cmd = ['object.move', { ids: d.ids, dx, dy, ...(d.copy ? { copy: true } : {}) }];
    }
    const run = dryRun(app, d.cmd[0], d.cmd[1]);
    d.valid = run.ok;
    if (run.ok && d.kind === 'fill' && d.copy) {
      // the copies are new paths: the drawing keeps the originals and the preview adds them
      const extra = [];
      for (const id of run.result?.selection?.items || []) {
        const f = findById(run.doc, id);
        if (f) extra.push({ item: f.item, layer: f.layer });
      }
      app.setPreview({ extra });
    } else app.setPreview(previewOf(app, run, d.ids));
  },

  /** The box points and anchors of the paths being moved, the points that snap onto other things. */
  snapKeys(ids) {
    const items = ids.map((id) => findById(this.app.doc, id)?.item).filter(Boolean);
    const out = [];
    for (const item of items) {
      for (const sp of item.subpaths) for (let a = 0; a < anchorCount(sp); a++) out.push(anchorPoint(sp, a));
    }
    return out.slice(0, 60);
  },

  /** Remembers what the pointer is over (no button down) and asks for a redraw when that changed. */
  setOver(hit) {
    const app = this.app;
    const key = hit ? `${hit.kind}:${hit.id}:${hit.s}:${hit.a}:${hit.i}:${hit.which}` : '';
    const was = this.over ? `${this.over.kind}:${this.over.id}:${this.over.s}:${this.over.a}:${this.over.i}:${this.over.which}` : '';
    this.over = hit;
    this.cursorKind = hit ? hit.kind === 'fill' ? 'path' : hit.kind === 'segment' ? 'path' : hit.kind : 'none';
    // a whole object is outlined (by the stage) only for a press that would take the fill; a segment is drawn thick by the overlay
    app.setHover(hit && hit.kind === 'fill' ? hit.id : null);
    if (key !== was) app.requestRender();
  },

  onPointerMove(e, pt) {
    const app = this.app;
    this.lastPt = pt;
    const d = this.drag;
    if (!d) {
      this.setOver(this.pick(pt));
      return;
    }
    const sp = app.view.toScreen(pt);
    if (!d.moved && Math.hypot(sp[0] - d.startScreen[0], sp[1] - d.startScreen[1]) < DRAG_PX) return;
    d.moved = true;
    this.update(e, pt);
    this.cursorKind = d.kind === 'marquee' ? 'marquee' : 'move';
  },

  onPointerUp(e, pt) {
    const app = this.app;
    const d = this.drag;
    this.drag = null;
    this.snap = null;
    if (!d) return;
    this.cursorKind = 'none';
    app.setPreview(null);
    if (d.kind === 'marquee') {
      if (d.moved) {
        const found = marquee(app.doc, [d.start[0], d.start[1], pt[0], pt[1]], 'direct', scopeFor(app));
        const items = [...(d.base?.items || [])];
        const anchors = cloneAnchors(d.base?.anchors);
        for (const id of found.items) if (!items.includes(id)) items.push(id);
        for (const [id, list] of Object.entries(found.anchors)) {
          anchors[id] = anchors[id] || [];
          for (const [s, a] of list) if (!has(anchors[id], s, a)) anchors[id].push([s, a]);
        }
        if (d.base && Object.keys(d.base.segments || {}).length) this.selectSegs(items, anchors, d.base.segments);
        else this.setSel(items, anchors);
      }
      app.requestRender();
      return;
    }
    if (!d.moved) {
      if (d.kind === 'anchors') {
        const { id, s, a } = d.hit;
        if (d.toggleOff) {
          const rest = (app.selection.anchors[id] || []).filter(([ps, pa]) => !(ps === s && pa === a));
          const anchors = cloneAnchors(app.selection.anchors);
          if (rest.length) anchors[id] = rest;
          else delete anchors[id];
          this.keepSegments([...app.selection.items], anchors);
        } else if (d.wasSelected && !e.shiftKey) this.setSel([d.hit.id], { [id]: [[s, a]] }); // a click on one of several selected points: only that one
      } else if (d.kind === 'segment' && d.wasSelected && !e.shiftKey) {
        // a click on one of several selected segments: only that one
        this.selectSegs([d.hit.id], {}, { [d.hit.id]: [[d.hit.s, d.hit.i]] });
      }
      return;
    }
    if (!d.cmd || !d.valid) return;
    const [id, params] = d.cmd;
    const r = app.run(id, params, { quiet: true });
    if (!r.ok) app.toast(r.error, 'error');
    else if (d.kind === 'handle') {
      // the command forgets the selected anchors of a path whose handle moved (an arc may have become several curves): put them back
      if (Object.keys(d.keepSegments || {}).length) this.selectSegs([...app.selection.items], d.keep, d.keepSegments);
      else app.session.setSelection({ items: [...app.selection.items], anchors: d.keep });
    } else if (d.kind === 'segment') {
      // the dragged segment stays selected (a segment drag keeps the path's structure)
      this.selectSegs([...app.selection.items], cloneAnchors(app.selection.anchors), d.segs);
    }
  },

  onPointerLeave() {
    if (!this.drag) {
      this.over = null;
      this.cursorKind = 'none';
      this.app.setHover(null);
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
      if (isolatedId(app)) {
        exitIsolation(app); // isolation mode: Esc leaves it, one level at a time
        return true;
      }
      if (app.selection.items.length) {
        app.deselect();
        return true;
      }
      return false;
    }
    if (this.drag || e.ctrlKey || e.metaKey || e.altKey) return false;
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!dir) return false;
    const step = app.prefs.nudge * (e.shiftKey ? app.prefs.bigNudge : 1);
    const anchors = Object.entries(app.selection.anchors || {}).filter(([, list]) => list.length);
    if (anchors.length) {
      app.run('path.moveAnchors', { anchors: Object.fromEntries(anchors), dx: dir[0] * step, dy: dir[1] * step });
      return true;
    }
    const ids = app.selectedIds();
    if (!ids.length) return false;
    const segs = segmentSelection(app);
    if (Object.keys(segs).length) {
      // a selected segment moves with its two end points
      const ends = {};
      for (const [id, list] of Object.entries(segs)) {
        const f = findById(app.doc, id);
        ends[id] = [];
        for (const [s, i] of list) {
          const n = anchorCount(f.item.subpaths[s]);
          for (const a of [i, f.item.subpaths[s].closed ? (i + 1) % n : i + 1]) if (!has(ends[id], s, a)) ends[id].push([s, a]);
        }
      }
      const r = app.run('path.moveAnchors', { anchors: ends, dx: dir[0] * step, dy: dir[1] * step });
      if (r.ok) this.selectSegs([...app.selection.items], {}, segs);
      return true;
    }
    app.run('object.move', { ids, dx: dir[0] * step, dy: dir[1] * step });
    return true;
  },

  onKeyUp(e) {
    if ((e.key === 'Shift' || e.key === 'Alt') && this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
  },

  drawOverlay(ctx, view) {
    const app = this.app;
    const d = this.drag;
    if (d?.kind === 'marquee' && d.rect) {
      const accent = getComputedStyle(ctx.canvas).getPropertyValue('--accent').trim();
      const [x0, y0] = view.toScreen([d.rect[0], d.rect[1]]);
      const [x1, y1] = view.toScreen([d.rect[2], d.rect[3]]);
      ctx.save();
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.1;
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.globalAlpha = 1;
      ctx.strokeStyle = accent;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.restore();
      return;
    }
    const segs = segmentSelection(app);
    selectedLeaves(app).slice(0, MAX_PATHS_DRAWN).forEach(({ item, layer }) => {
      const shown = app.preview?.replace?.get(item.id) || item;
      const sel = anchorSet(app.selection, item.id);
      const mine = segs[item.id] || null;
      if (mine) for (const [s, i] of mine) drawSegmentHighlight(ctx, view, shown, s, i, layer.color);
      drawAnchors(ctx, view, shown, layer.color, { selected: sel, handlesOf: sel, around: sel, segments: mine });
    });
    // what a press would take: the point under the pointer grows and fills, the segment is drawn thick
    const over = !d && this.over;
    if (over && (over.kind === 'anchor' || over.kind === 'segment')) {
      const f = findById(app.doc, over.id);
      if (f) {
        if (over.kind === 'anchor') drawAnchorHover(ctx, view, f.item, over.s, over.a, f.layer.color);
        else drawSegmentHighlight(ctx, view, f.item, over.s, over.i, f.layer.color);
      }
    }
    if (d?.moved) this.snap?.draw(ctx, view);
  },
});
