/**
 * Pen (P): draws a path point by point.
 *
 *   click                        a corner point                                                            (path.create, then path.penAdd)
 *   drag                         a smooth point: the handle follows the pointer, its twin mirrors it; Alt during the drag breaks the
 *                                twin (it stays where it was), Shift holds the handle to a 45° direction
 *   Space (button still down)    moves the point being placed instead of its handle; let go and the drag shapes the handle again
 *   Shift+click                  the point lies on a 45° line from the last point
 *   click the last point         takes its out-handle back, so the next segment is a straight line             (path.penHandle)
 *   drag from the last point     pulls an out-handle out of it, so the next segment is a curve                (path.penHandle)
 *   click the first point        closes the path (a drag there shapes the closing curve)                    (path.penClose)
 *   click the end of another     joins the two into one path (a drag shapes the arriving curve)             (path.penConnect)
 *   open path
 *   Delete, Backspace            take the last point back; the drawing carries on from the one before it   (path.penBack)
 *   Enter, Escape, double click  end the path as it is; so does picking another tool. A lone point is taken back again: the history
 *                                goes back to where it was before the path was started, so no step is left to undo and the drawing
 *                                is not marked unsaved (session.historyMark / rollbackTo).
 *   Ctrl (held)                  the Pen is Direct Selection for as long as the key is down: drag any point, handle or segment of the
 *                                path being drawn or of another path; let go and the drawing carries on from the same end. Ctrl+click on
 *                                empty space ends the path (the Pen stays the tool). Snapping is NOT switched by Ctrl (F3 does that).
 *   Alt (held) over a point      the Pen is the Anchor Point tool: click makes a smooth point a corner, drag from a point pulls handles,
 *   or handle of the path        drag a handle moves it alone
 *   the end of a selected open path   click to carry on drawing it (from its start, the path is turned round first)
 *   a segment of a selected path      click adds a point there                                              (path.insertAnchor)
 *   a point of a selected path        click deletes it                                                      (path.deleteAnchors)
 *
 * The path is in the document from its first click on: each click or drag is ONE command on release (a drag on the very first point
 * too: path.create takes the dragged handle as outH), so Undo takes the last point back. Where the next segment will run is shown on the
 * canvas as a thin ghost (the same segment path.penAdd makes, penSegment below); a drag previews what the command makes (dryRun).
 * Points snap (src/app/snap.js). Ctrl and Alt hand the gesture to the Direct Selection / Anchor Point tools (their own instances, so
 * their drags are exactly the ones of those tools: one command, one undo step).
 */
import { registerTool, getToolDef, instantiateTool } from './registry.js';
import { constrain45 } from './select.js';
import { findById } from '../docindex.js';
import { makePath } from '../../core/doc/model.js';
import { anchorCount, anchorHandles, subpathEnd } from '../../core/geom/path.js';
import { createSnapper } from '../snap.js';
import { setLiveInfo } from '../liveinfo.js';
import { dryRun, previewOf } from '../dryrun.js';
import { cursorFor } from '../cursors.js';
import { selectedLeaves, nearestOnOutline, anchorNear, pickPart, drawAnchors, drawAnchorWithHandles, keyOf } from '../pathkit.js';

const DRAG_PX = 3; // a press that moves less than this is a click
const MIN_PX = 6; // how close the pointer must be to a point or a segment for the Pen to act on it
const DOUBLE_MS = 450; // two clicks on the last point this close together end the path
const LAST_PX = 4; // a press this close to the last point is a press on it (take its handle back, pull one out), not a new point
const MAX_HOVER_PATHS = 50; // paths looked at for the add / delete / carry on cursors
const MAX_CONNECT_SUBPATHS = 20000; // open paths looked at for the end a click could join

export const HINTS = {
  idle: 'Click to start a path, drag for a curve (Alt converts a point, Ctrl grabs points)',
  drawing: 'Click for a corner, drag for a curve (Shift in 45° steps, Alt breaks, Ctrl grabs points)',
  close: 'Click to close the path, drag to shape the closing curve (Alt breaks the handle)',
  connect: 'Click to join the path to this end, drag to shape the join (Alt breaks the handle)',
  cont: 'Click to carry on drawing from this end (Ctrl grabs points)',
  insert: 'Click to add a point on this segment (Ctrl grabs points)',
  del: 'Click to delete this point (Ctrl grabs points)',
  last: 'Click to take the handle back, drag to pull a new one (Alt breaks the handle)',
  lastCorner: 'Drag to pull a handle out of this point (Alt breaks the handle)',
  convert: 'Click a smooth point to make it a corner, drag from a point to make it smooth',
  grab: 'Drag a point, handle or segment to move it, click empty space to end the path',
  placing: 'Hold Space to move the point (Shift in 45° steps, Alt breaks the handle)',
};

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mirror = (c, o) => [2 * c[0] - o[0], 2 * c[1] - o[1]];
const unit = (dx, dy) => {
  const l = Math.hypot(dx, dy);
  return l > 0 ? [dx / l, dy / l] : [1, 0];
};

// ───────────────────────────── cursors ─────────────────────────────
// cursors.js draws the Pen and all its badges: add, del, close, cont, new, convert, connect.

/** The Pen's CSS cursor with a badge: 'add' | 'del' | 'close' | 'cont' | 'new' | 'convert' | 'connect' | null. */
export const penCursor = (badge = null) => cursorFor('pen', badge);

/**
 * The segment path.penAdd puts on the end of the open subpath `sp` for a new point `p` (with the new point's in-handle `inH`, if it has
 * one): a curve when the last point has a handle or this one does, else a straight line. The ghost the Pen shows ahead of the pointer
 * is this segment; test/app-pen.test.mjs holds it equal to what the command makes.
 */
export function penSegment(sp, p, inH = null) {
  const prev = subpathEnd(sp);
  if (sp.tail || inH) return { k: 'C', c1: sp.tail ? [sp.tail[0], sp.tail[1]] : [prev[0], prev[1]], c2: inH ? [inH[0], inH[1]] : [p[0], p[1]], p: [p[0], p[1]] };
  return { k: 'L', p: [p[0], p[1]] };
}

/** Can the open subpath be closed in a way that has an inside? Two points do only when the curve between them bulges. */
export function canClose(sp) {
  if (sp.closed) return false;
  const n = sp.segs.length;
  return n >= 2 || (n === 1 && (sp.segs[0].k !== 'L' || !!sp.tail));
}

registerTool({
  id: 'pen',
  title: 'Pen',
  key: 'p',
  icon: 'pen',
  order: 30,
  hint: HINTS.idle,
  tip: 'Click the end of a selected path to carry on, the first point to close it. Enter or a double-click on the last point ends the path, Backspace takes the last point back',
  pen: null, // { id, s, mark? }: the path being drawn (mark: the history before path.create made it, to take a lone point back)
  drag: null,
  hover: null, // what a click would act on: { kind: 'close' | 'connect' | 'last' | 'cont' | 'insert' | 'del', ... } or null
  snap: null,
  snapFor: null,
  lastPt: null,
  lastDown: 0,
  ghost: null,
  ctrl: false, // Ctrl (Command) is down: the Pen is Direct Selection
  alt: false, // Alt is down: over a point or handle the Pen is the Anchor Point tool
  caps: false, // Caps Lock is on: the crosshair instead of the pen picture
  altHit: null, // the point or handle of a selected path under the pointer while Alt is down
  fwd: null, // { tool, kind: 'ctrl' | 'alt', click }: a gesture handed to another tool, until the button is up
  helpers: null,

  cursor() {
    if (this.fwd?.kind === 'ctrl' || (!this.drag && !this.fwd && this.ctrl)) return this.helper('direct')?.cursor?.() || 'default';
    if (this.caps) return 'crosshair';
    if (this.fwd?.kind === 'alt' || (!this.drag && this.alt && this.altHit)) return penCursor('convert');
    const hover = this.hover?.kind;
    const badge = { close: 'close', connect: 'connect', last: 'convert', cont: 'cont', insert: 'add', del: 'del' }[hover] || (!hover && !this.live() && !this.drag ? 'new' : null);
    return penCursor(badge);
  },

  activate() {
    this.pen = null;
    this.drag = null;
    this.fwd = null;
    this.hover = null;
    this.snap = null;
    this.ctrl = false;
    this.alt = false;
    this.altHit = null;
  },

  /** Ends the path being drawn (a lone point goes) when the tool is put away. */
  deactivate() {
    this.finish();
    for (const t of this.helpers?.values() || []) {
      t.cancel?.();
      t.deactivate?.();
    }
  },

  /** Drops a gesture in progress. The path stays: Undo takes the last point back and the drawing carries on from there. */
  cancel() {
    if (this.fwd) {
      this.fwd.tool.cancel?.();
      this.fwd = null;
    }
    if (!this.drag && !this.ghost) return;
    this.drag = null;
    this.ghost = null;
    setLiveInfo(this.app, null);
    this.app.setPreview(null);
    this.app.requestRender();
  },

  // ───────────────────────────── what there is ─────────────────────────────

  say(text) {
    if (this.app.hint !== text) this.app.setHint(text);
  },

  tolerance() {
    return this.app.view.toDocLen(Math.max(MIN_PX, this.app.prefs.snapTolPx || MIN_PX));
  },

  /** The path being drawn, if it is still there and open: { id, s, item, sp, layer }. */
  live() {
    const pen = this.pen;
    if (!pen) return null;
    const f = findById(this.app.doc, pen.id);
    const sp = f && f.item.type === 'path' ? f.item.subpaths[pen.s] : null;
    if (!sp || sp.closed) {
      this.pen = null;
      return null;
    }
    return { id: pen.id, s: pen.s, item: f.item, sp, layer: f.layer };
  },

  /** Another tool's own instance (Direct Selection for Ctrl, Anchor Point for Alt), made once: its drags and its undo steps are its own. */
  helper(id) {
    this.helpers ||= new Map();
    let t = this.helpers.get(id);
    if (!t) {
      const def = getToolDef(id);
      if (!def) return null;
      t = instantiateTool(def, this.app);
      this.helpers.set(id, t);
    }
    return t;
  },

  /** Reads Ctrl, Alt and Caps Lock from an event (a pointer or key event), so a key let go while the window was elsewhere is not remembered as down. */
  syncMods(e) {
    this.ctrl = !!(e.ctrlKey || e.metaKey);
    this.alt = !!e.altKey;
    if (typeof e.getModifierState === 'function') this.caps = !!e.getModifierState('CapsLock');
  },

  refreshCursor() {
    this.app.stage?.updateCursor?.();
  },

  /** The snapper: the path being drawn keeps its own points as guides but its last point and its box are not targets. */
  snapper() {
    const id = this.pen?.id || '';
    if (!this.snap || this.snapFor !== id) {
      this.snapFor = id;
      const app = this.app;
      this.snap = createSnapper(app, id ? {
        noBox: new Set([id]),
        skipAnchor: (pid, s, a) => {
          if (pid !== id) return false;
          const sp = findById(app.doc, id)?.item.subpaths?.[s];
          return !!sp && a === anchorCount(sp) - 1;
        },
      } : {});
    }
    return this.snap;
  },

  /** Where a point put down at `pt` lands: Shift holds it to a 45 degree line from the last point, snapping pulls it onto other things. */
  place(pt, e, live) {
    const snap = this.snapper();
    if (live && e.shiftKey) {
      const last = subpathEnd(live.sp);
      const [dx, dy] = constrain45(pt[0] - last[0], pt[1] - last[1]);
      if (dx || dy) return snap.point([last[0] + dx, last[1] + dy], e, { along: { base: last, u: unit(dx, dy) } });
    }
    return snap.point(pt, e);
  },

  /** The end of another open path (any visible, unlocked one) within `tol` of `pt`: { kind: 'connect', id, s, end, p } or null. */
  connectAt(pt, tol, live) {
    let best = null;
    let looked = 0;
    const visit = (item) => {
      if (item.hidden || item.locked || looked > MAX_CONNECT_SUBPATHS) return;
      if (item.type === 'group') {
        item.items.forEach(visit);
        return;
      }
      item.subpaths.forEach((sp, s) => {
        looked++;
        if (sp.closed || !sp.segs.length || (item.id === live.id && s === live.s)) return;
        for (const end of ['start', 'end']) {
          const q = end === 'start' ? sp.start : subpathEnd(sp);
          const d = dist(q, pt);
          if (d <= tol && (!best || d < best.d)) best = { kind: 'connect', id: item.id, s, end, p: [q[0], q[1]], d };
        }
      });
    };
    for (const layer of this.app.doc.layers) {
      if (layer.visible === false || layer.locked) continue;
      layer.items.forEach(visit);
    }
    return best;
  },

  /** The point or handle of a selected path (or of the path being drawn) under the pointer, for Alt: a pick of Direct Selection's kind, or null. */
  altTarget(pt) {
    const app = this.app;
    const hit = pickPart(app, pt, this.tolerance());
    if (!hit || (hit.kind !== 'anchor' && hit.kind !== 'handle')) return null;
    const mine = new Set(selectedLeaves(app).map(({ item }) => item.id));
    if (this.pen) mine.add(this.pen.id);
    return mine.has(hit.id) ? hit : null;
  },

  /** What a click at `pt` would act on (not while a gesture is down): close, join, the last point, carry on, add a point, delete a point, or nothing. */
  hoverAt(pt) {
    const app = this.app;
    const tol = this.tolerance();
    const live = this.live();
    if (live) {
      if (canClose(live.sp) && dist(pt, live.sp.start) <= tol) return { kind: 'close' };
      const join = this.connectAt(pt, tol, live);
      if (join) return join;
      if (dist(pt, subpathEnd(live.sp)) <= app.view.toDocLen(LAST_PX)) return { kind: 'last', tail: !!live.sp.tail };
      return null;
    }
    let anchor = null;
    let segment = null;
    for (const { item, layer } of selectedLeaves(app).slice(0, MAX_HOVER_PATHS)) {
      if (item.hidden || item.locked || layer.locked || layer.visible === false) continue;
      const near = anchorNear(item, pt, tol);
      if (near && (!anchor || near.d < anchor.d)) anchor = { ...near, id: item.id, sp: item.subpaths[near.s] };
      if (!anchor) {
        const on = nearestOnOutline(item, pt);
        if (on && on.d <= tol && (!segment || on.d < segment.d)) segment = { ...on, id: item.id };
      }
    }
    if (anchor) {
      const { sp, a } = anchor;
      if (!sp.closed && (a === 0 || a === sp.segs.length)) return { kind: 'cont', id: anchor.id, s: anchor.s, end: a === 0 && sp.segs.length ? 'head' : 'tail' };
      return { kind: 'del', id: anchor.id, s: anchor.s, a };
    }
    if (segment) return { kind: 'insert', id: segment.id, s: segment.s, i: segment.i, t: segment.t };
    return null;
  },

  showHint() {
    const kind = this.hover?.kind;
    if (this.drag?.space || (this.drag && (this.drag.kind === 'add' || this.drag.kind === 'start') && this.drag.moved)) this.say(HINTS.placing);
    else if (this.fwd?.kind === 'ctrl' || (this.ctrl && !this.drag)) this.say(HINTS.grab);
    else if (this.alt && this.altHit && !this.drag) this.say(HINTS.convert);
    else if (kind === 'last') this.say(this.hover.tail ? HINTS.last : HINTS.lastCorner);
    else this.say(kind ? HINTS[kind] : this.live() ? HINTS.drawing : HINTS.idle);
  },

  // ───────────────────────────── gestures ─────────────────────────────

  /** Hands the gesture that starts at this press to another tool: Direct Selection for Ctrl, Anchor Point for Alt. */
  forward(id, kind, e, pt) {
    const tool = this.helper(id);
    if (!tool) return false;
    this.app.setPreview(null);
    this.hover = null;
    this.ghost = null;
    this.snapper().clear();
    tool.onPointerDown(e, pt);
    this.fwd = { tool, kind };
    this.refreshCursor();
    return true;
  },

  onPointerDown(e, pt) {
    const app = this.app;
    this.drag = null;
    this.ghost = null;
    this.fwd = null;
    this.lastPt = pt;
    this.syncMods(e);
    if (this.ctrl && this.forward('direct', 'ctrl', e, pt)) return;
    if (this.alt && !this.ctrl && this.altTarget(pt) && this.forward('anchor-point', 'alt', e, pt)) return;
    const live = this.live();
    const hover = this.hoverAt(pt);
    this.hover = hover;
    const now = performance.now();
    const base = { startScreen: app.view.toScreen(pt), moved: false, quick: now - this.lastDown < DOUBLE_MS };
    this.lastDown = now;
    if (live && hover?.kind === 'close') this.drag = { ...base, kind: 'close', p: live.sp.start };
    else if (live && hover?.kind === 'connect') this.drag = { ...base, kind: 'connect', hit: hover, p: hover.p };
    else if (live && hover?.kind === 'last') this.drag = { ...base, kind: 'last', p: subpathEnd(live.sp) };
    else if (live) this.drag = { ...base, kind: 'add', p: this.place(pt, e, live) };
    else if (hover) this.drag = { ...base, kind: hover.kind, hit: hover };
    else this.drag = { ...base, kind: 'start', p: this.place(pt, e, null) };
    app.setPreview(null);
    this.refreshCursor();
  },

  /** The handle a drag asks for: it follows the pointer (Shift: a 45 degree direction from the point); Alt keeps its twin where it was. */
  dragHandles(d, e, pt) {
    let out = pt;
    if (e.shiftKey) {
      const [dx, dy] = constrain45(pt[0] - d.p[0], pt[1] - d.p[1]);
      out = [d.p[0] + dx, d.p[1] + dy];
    }
    let twin = mirror(d.p, out);
    if (e.altKey) {
      d.frozen = d.frozen || d.twin || twin;
      twin = d.frozen;
    } else d.frozen = null;
    d.out = out;
    d.twin = twin;
    d.broken = !!e.altKey;
  },

  /**
   * Space, held while the button is down on a point being placed: the whole point (with the handle it has so far) follows the pointer,
   * and the handle is not pulled; let go of Space and the drag shapes the handle again. The workspace asks the tool first
   * (app.tool.onSpace) and does not pan when this answers true: it does while a point is being placed, and no other time.
   */
  onSpace(down, e) {
    const d = this.drag;
    if (!d || (d.kind !== 'add' && d.kind !== 'start')) return false;
    if (down) {
      if (!d.space && this.lastPt) {
        d.space = { from: this.lastPt, p0: d.p, out0: d.out || d.p, twin0: d.twin || d.p };
        this.showHint();
      }
    } else if (d.space) {
      d.space = null;
      if (d.moved && this.lastPt) this.update(e || {}, this.lastPt);
      this.showHint();
    }
    return true;
  },

  /** The numbers of the point being placed for the INFO panel: where it is, and the length and direction of the handle pulled out of it. */
  liveNumbers(d) {
    if (!d.p || !d.out) return;
    const dx = d.out[0] - d.p[0];
    const dy = d.out[1] - d.p[1];
    setLiveInfo(this.app, { kind: 'draw', x: d.p[0], y: d.p[1], d: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) });
  },

  update(e, pt) {
    const app = this.app;
    const d = this.drag;
    if (!d.moved) return;
    if (!['add', 'start', 'close', 'connect', 'last'].includes(d.kind)) return;
    const live = this.live();
    if (d.space) {
      const moved = [d.space.p0[0] + pt[0] - d.space.from[0], d.space.p0[1] + pt[1] - d.space.from[1]];
      d.p = this.place(moved, e, d.kind === 'add' ? live : null);
      const sx = d.p[0] - d.space.p0[0];
      const sy = d.p[1] - d.space.p0[1];
      d.out = [d.space.out0[0] + sx, d.space.out0[1] + sy];
      d.twin = [d.space.twin0[0] + sx, d.space.twin0[1] + sy];
    } else this.dragHandles(d, e, pt);
    this.liveNumbers(d);
    if (live && d.kind === 'add') {
      const run = dryRun(app, 'path.penAdd', { id: live.id, s: live.s, p: d.p, outH: d.out, inH: d.twin });
      app.setPreview(previewOf(app, run, [live.id]));
    } else if (live && d.kind === 'close') {
      const run = dryRun(app, 'path.penClose', { id: live.id, s: live.s, inH: mirror(live.sp.start, d.out) });
      app.setPreview(previewOf(app, run, [live.id]));
    } else if (live && d.kind === 'connect') {
      const params = { id: live.id, s: live.s, other: d.hit.id, os: d.hit.s, end: d.hit.end };
      if (dist(d.out, d.p) > 1e-9) params.inH = mirror(d.p, d.out);
      app.setPreview(previewOf(app, dryRun(app, 'path.penConnect', params), [live.id, d.hit.id]));
    } else if (live && d.kind === 'last') {
      const run = dryRun(app, 'path.penHandle', { id: live.id, s: live.s, outH: d.out });
      app.setPreview(previewOf(app, run, [live.id]));
    } else app.requestRender();
  },

  /** The ghost of the next segment, ahead of the pointer, while a path is being drawn and no button is down. */
  showGhost(e, pt) {
    const app = this.app;
    const live = this.live();
    if (!live || this.ctrl || this.alt || this.hover?.kind === 'close' || this.hover?.kind === 'last') {
      this.snapper().clear();
      if (this.ghost) {
        this.ghost = null;
        app.setPreview(null);
      }
      return;
    }
    const p = this.hover?.kind === 'connect' ? this.hover.p : this.place(pt, e, live);
    const start = subpathEnd(live.sp);
    if (dist(p, start) < 1e-9) {
      this.ghost = null;
      app.setPreview(null);
      return;
    }
    const item = makePath([{ closed: false, start, segs: [penSegment(live.sp, p)] }], { fill: null, stroke: live.item.style.stroke });
    item.id = '~pen';
    this.ghost = true;
    app.setPreview({ extra: [{ item, layer: live.layer }] });
  },

  onPointerMove(e, pt) {
    const app = this.app;
    this.lastPt = pt;
    this.syncMods(e);
    if (this.fwd) {
      this.fwd.tool.onPointerMove(e, pt);
      this.refreshCursor();
      return;
    }
    const d = this.drag;
    if (!d) {
      if (this.ctrl) {
        // Ctrl held with no button down: this is Direct Selection (its hover highlight and arrow), the ghost steps aside
        this.hover = null;
        this.altHit = null;
        this.showGhost(e, pt);
        this.helper('direct')?.onPointerMove(e, pt);
        this.showHint();
        return;
      }
      this.altHit = this.alt ? this.altTarget(pt) : null;
      this.hover = this.altHit ? null : this.hoverAt(pt);
      this.showHint();
      if (this.live()) this.showGhost(e, pt);
      else if (this.hover) this.snapper().clear();
      else {
        this.snapper().point(pt, e); // the guides show before the first click too
        app.requestRender();
      }
      return;
    }
    const sp = app.view.toScreen(pt);
    if (d.space) d.moved = true;
    else if (!d.moved && Math.hypot(sp[0] - d.startScreen[0], sp[1] - d.startScreen[1]) < DRAG_PX) return;
    d.moved = true;
    this.update(e, pt);
  },

  onPointerUp(e, pt) {
    const app = this.app;
    if (this.fwd) {
      const { tool, kind } = this.fwd;
      const marquee = tool.drag?.kind === 'marquee' && !tool.drag.moved;
      this.fwd = null;
      tool.onPointerUp(e, pt);
      this.syncMods(e);
      if (kind === 'ctrl' && marquee) this.finish(); // Ctrl+click on empty space: the path is left as it is, the Pen starts afresh at the next click
      this.hover = null;
      this.showHint();
      this.refreshCursor();
      app.requestRender();
      return;
    }
    const d = this.drag;
    this.drag = null;
    this.ghost = null;
    if (!d) return;
    app.setPreview(null);
    setLiveInfo(app, null);
    if (d.moved && !d.space) this.dragHandles(d, e, pt);
    if (d.moved) this.lastDown = -DOUBLE_MS; // a drag is not the first half of a double click: a click on the point it placed is PEN-10
    if (d.kind === 'start') this.startPath(d);
    else if (d.kind === 'add') this.addPoint(d);
    else if (d.kind === 'close') this.closePath(d);
    else if (d.kind === 'connect') this.connectPath(d);
    else if (d.kind === 'last') this.lastPoint(d);
    else if (!d.moved) this.act(d);
    this.hover = this.hoverAt(pt);
    this.showHint();
    this.snapper().clear();
    this.refreshCursor();
    app.requestRender();
  },

  /** A click on a segment (add a point), on a point (delete it) or on the end of a path (carry on). */
  act(d) {
    const app = this.app;
    const h = d.hit;
    if (d.kind === 'insert') app.run('path.insertAnchor', { id: h.id, s: h.s, i: h.i, t: h.t });
    else if (d.kind === 'del') app.run('path.deleteAnchors', { id: h.id, anchors: [[h.s, h.a]] });
    else if (d.kind === 'cont') {
      // a path is carried on from its end: from its start the path is turned round first
      if (h.end === 'head' && !app.run('path.reverse', { ids: [h.id] }).ok) return;
      this.pen = { id: h.id, s: h.s };
      const live = this.live();
      if (!live) return;
      app.session.setSelection({ items: [h.id], anchors: { [h.id]: [[h.s, anchorCount(live.sp) - 1]] } });
    }
  },

  /** The first click or drag: ONE command (a dragged handle goes in as outH). The history is marked first, to take a lone point back. */
  startPath(d) {
    const app = this.app;
    const mark = app.session.historyMark();
    const params = { start: d.p };
    if (d.moved && dist(d.out, d.p) > 1e-9) params.outH = d.out;
    const r = app.run('path.create', params);
    if (!r.ok) return;
    this.pen = { id: r.selection.items[0], s: 0, mark };
  },

  addPoint(d) {
    const app = this.app;
    const live = this.live();
    if (!live) return;
    if (dist(d.p, subpathEnd(live.sp)) < 1e-9) return; // snapped onto the last point itself: nothing to add
    const params = { id: live.id, s: live.s, p: d.p };
    if (d.moved && dist(d.out, d.p) > 1e-9) {
      params.outH = d.out;
      if (d.broken) params.inH = d.twin;
    }
    app.run('path.penAdd', params);
  },

  /**
   * A press on the last point: a click takes its out-handle back, so the next segment is a straight line; a drag pulls an out-handle out
   * of it (the point is not added again), so the next segment curves. Two quick clicks on the point end the path.
   */
  lastPoint(d) {
    const app = this.app;
    const live = this.live();
    if (!live) return;
    if (d.moved) {
      if (dist(d.out, d.p) > 1e-9) app.run('path.penHandle', { id: live.id, s: live.s, outH: d.out });
    } else if (d.quick) this.finish(); // two quick clicks on the last point end the path (a handle it has stays as it is)
    else if (live.sp.tail) app.run('path.penHandle', { id: live.id, s: live.s });
  },

  closePath(d) {
    const app = this.app;
    const live = this.live();
    if (!live) return;
    const start = live.sp.start;
    let inH = null;
    if (d.moved && dist(d.out, start) > 1e-9) inH = mirror(start, d.out);
    else {
      // a first point that was dragged out is smooth: the curve closing on it arrives along the twin of its handle
      const out = anchorHandles(live.sp, 0).out;
      if (out && dist(out, start) > 1e-9) inH = mirror(start, out);
    }
    const r = app.run('path.penClose', { id: live.id, s: live.s, ...(inH ? { inH } : {}) });
    if (r.ok) this.pen = null;
  },

  /** A click or drag on the end of another open path: the two become one path (a drag shapes the curve that arrives at the joint). */
  connectPath(d) {
    const app = this.app;
    const live = this.live();
    if (!live) return;
    const h = d.hit;
    const params = { id: live.id, s: live.s, other: h.id, os: h.s, end: h.end };
    if (d.moved && dist(d.out, h.p) > 1e-9) params.inH = mirror(h.p, d.out);
    const r = app.run('path.penConnect', params);
    if (r.ok) this.pen = null;
  },

  /** Delete / Backspace while drawing: the last point goes (a lone point takes the whole path back) and the Pen carries on from the one before. */
  takeLastPoint() {
    const live = this.live();
    if (!live) return false;
    if (!live.sp.segs.length) this.finish();
    else this.app.run('path.penBack', { id: live.id, s: live.s });
    this.hover = this.hoverAt(this.lastPt || [0, 0]);
    this.showHint();
    this.app.requestRender();
    return true;
  },

  /** Ends the path being drawn; a path with one lone point is taken back (nothing to see, nothing to keep). */
  finish() {
    const app = this.app;
    const live = this.live();
    const mark = this.pen?.mark;
    this.pen = null;
    const had = !!(this.drag || this.ghost);
    this.drag = null;
    this.ghost = null;
    this.hover = null;
    if (app.destroyed) return;
    if (had) {
      app.setPreview(null);
      setLiveInfo(app, null);
    }
    if (live && live.sp.segs.length === 0 && live.item.subpaths.length === 1) this.takeBack(live, mark);
    this.showHint();
    app.requestRender();
  },

  /**
   * Throws a lone point away so that it leaves no trace: the history goes back to the mark made before the path was started (no step
   * to undo, nothing unsaved, nothing for Undo to bring back). Only when the steps since then are the Pen's own on this path (path.create,
   * a handle pulled out of the point or taken back); if anything else was done meanwhile (an edit in the Layers panel, say) that work stays and the point is deleted as a step of its own.
   */
  takeBack(live, mark) {
    const session = this.app.session;
    const n = mark ? session.stepsSince(mark) : -1;
    // the steps since the mark are the Pen's own on this path (the start, a handle pulled out and taken back again): they go together
    // (while a group is isolated the start is path.create wrapped in object.inGroup: isolation.js)
    const start = (j) => j.id === 'path.create' || (j.id === 'object.inGroup' && j.params?.id === 'path.create');
    const mine = n >= 1 && session.journal.slice(-n).every((j) => start(j) || ((j.id === 'path.penHandle' || j.id === 'path.penBack') && j.params?.id === live.id));
    if (mine && session.rollbackTo(mark)) return;
    this.app.run('object.delete', { ids: [live.id] }, { quiet: true });
  },

  onPointerLeave() {
    if (this.drag || this.fwd) return;
    this.hover = null;
    this.altHit = null;
    this.snapper().clear();
    if (this.ghost) {
      this.ghost = null;
      this.app.setPreview(null);
    }
    this.helper('direct')?.onPointerLeave?.();
    this.showHint();
    this.app.requestRender();
  },

  onKeyDown(e) {
    const app = this.app;
    if (e.key === 'Control' || e.key === 'Meta') {
      this.ctrl = true;
      if (!this.drag && !this.fwd) {
        this.hover = null;
        if (this.ghost) {
          this.ghost = null;
          app.setPreview(null);
        }
        this.snapper().clear();
        this.showHint();
        app.requestRender();
      }
      this.refreshCursor();
      return false;
    }
    if (e.key === 'CapsLock') {
      this.syncMods(e);
      this.refreshCursor();
      return false;
    }
    if (e.key === 'Shift' || e.key === 'Alt') {
      if (e.key === 'Alt') {
        this.alt = true;
        if (!this.drag && !this.fwd && this.lastPt) this.altHit = this.altTarget(this.lastPt);
        this.refreshCursor();
      }
      if (this.fwd) this.fwd.tool.onKeyDown?.(e);
      else if (this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
      else if (!this.drag && this.lastPt && this.live()) this.showGhost(e, this.lastPt);
      if (e.key === 'Alt' && !this.drag && !this.fwd) this.showHint();
      return false;
    }
    if (e.key === 'Escape' || e.key === 'Enter') {
      if (this.fwd && e.key === 'Escape') {
        this.cancel();
        return true;
      }
      if (this.drag && e.key === 'Escape') {
        this.cancel();
        return true;
      }
      if (this.live()) {
        this.finish();
        return true;
      }
      if (e.key === 'Escape' && app.selection.items.length) {
        app.deselect();
        return true;
      }
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !this.drag && !this.fwd && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) return this.takeLastPoint();
    return false;
  },

  onKeyUp(e) {
    if (e.key === 'Control' || e.key === 'Meta') {
      this.ctrl = false;
      if (!this.fwd) this.helper('direct')?.onPointerLeave?.();
      this.refreshCursor();
      if (!this.drag && !this.fwd) {
        this.showHint();
        if (this.lastPt && this.live()) this.showGhost(e, this.lastPt);
      }
      return;
    }
    if (e.key !== 'Shift' && e.key !== 'Alt') return;
    if (e.key === 'Alt') {
      this.alt = false;
      this.altHit = null;
      this.refreshCursor();
    }
    if (this.fwd) this.fwd.tool.onKeyUp?.(e);
    else if (this.drag?.moved && this.lastPt) this.update(e, this.lastPt);
    else if (!this.drag && this.lastPt && this.live()) this.showGhost(e, this.lastPt);
    if (e.key === 'Alt' && !this.drag && !this.fwd) this.showHint();
  },

  drawOverlay(ctx, view) {
    const app = this.app;
    if (this.fwd || (this.ctrl && !this.drag)) {
      this.helper(this.fwd ? (this.fwd.kind === 'ctrl' ? 'direct' : 'anchor-point') : 'direct')?.drawOverlay?.(ctx, view);
      return;
    }
    const live = this.live();
    const d = this.drag;
    if (live) {
      // the last point shows its handle (from the preview while a drag is showing the new point)
      const shown = app.preview?.replace?.get(live.id) || live.item;
      const key = keyOf(live.s, anchorCount(shown.subpaths[live.s] || live.sp) - 1);
      drawAnchors(ctx, view, shown, live.layer.color, { selected: new Set([key]), handlesOf: new Set([key]) });
    }
    if (d?.moved && d.kind === 'start' && d.out) {
      // the first point is not in the drawing until the button is up: it is drawn here with its handles
      const layer = app.doc.layers.find((l) => l.id === app.session.activeLayer);
      drawAnchorWithHandles(ctx, view, d.p, [d.out, d.twin], layer?.color || getComputedStyle(ctx.canvas).getPropertyValue('--accent').trim());
    }
    this.snap?.draw(ctx, view);
  },
});
