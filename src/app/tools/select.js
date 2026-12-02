/**
 * Selection (V): click picks the top-level item under the pointer (Shift adds or removes), a drag from empty canvas draws a
 * box, a drag on an item moves the selection (Shift keeps a 45 degree direction, Alt moves a copy), the eight handles of the
 * box scale (Shift keeps the shape, Alt scales from the middle), a drag just outside a corner turns it (Shift in 45 degree
 * steps), the arrow keys nudge by `prefs.nudge` (Shift: times `prefs.bigNudge`), Escape drops a drag or the selection.
 *
 * What a press does, in this order (intentAt): on a handle square, scale; on an object (selected or not), move it; inside a SMALL
 * selection box, move; just outside a corner handle, turn (a click there is a click on empty canvas); anywhere else, a box. The
 * handles hide when the box is too small on screen for them to stand apart, so a small part can always be picked up.
 *
 * Every gesture previews on the canvas only (app.setPreview) and runs ONE command on release, named for what happened
 * (Move, Scale, Rotate; an Alt-drag copy is named Move too, as the transform boxes name theirs): object.transform with a label. Shift and Alt count when they go down or up in the middle of a
 * drag (onKeyDown / onKeyUp), not only at the next mouse move. Delete / Backspace is the Edit menu's Delete (object.delete).
 *
 * A move and a scale snap (src/app/snap.js): the box points and the anchors of what moves are pulled onto the points and the guide
 * lines of the other objects, the edge a handle drags onto them.
 *
 * Pass 2 (selection-transform.md SEL-18, SEL-19, SEL-24, CM-8, CM-11, ISO):
 *   Ctrl                     is Direct Selection for as long as it is held (the gesture is handed to a Direct Selection instance, as the Pen does)
 *   Alt+click, Ctrl+Alt+click on a stack of objects: the one behind the selected one, again for the next; wraps round to the top
 *   double-click             on a group: isolation mode (isolation.js); on a member that is a group: one level deeper; on empty canvas while isolated: out
 *   Shift+Ctrl+B             hides the bounding box (selectmenu.js): the box and its handles are gone, an object can still be picked and moved
 *   while dragging           setLiveInfo (liveinfo.js) gives the INFO panel the distance, the new size or the angle
 * The picking goes through `hit` / `scope` so that isolation (and the Group Selection tool, which shares this file's gestures) can change what an object is.
 */
import { registerTool } from './registry.js';
import { hitTest, hitStack, marquee } from '../../core/doc/select.js';
import { transformItem } from '../../core/doc/model.js';
import { findById, boundsOf } from '../docindex.js';
import { translate, scale, rotate } from '../../core/geom/mat.js';
import { createSnapper, boxKeys, anchorKeys } from '../snap.js';
import { cursorFor } from '../cursors.js';
import { getToolDef, instantiateTool } from './registry.js';
import { setLiveInfo } from '../liveinfo.js';
import { scopeFor, isolatedId, enterIsolation, exitIsolation } from '../isolation.js';
import { boundingBoxShown } from '../selectmenu.js';
import { noteSelectionTool } from './ctrlselect.js';

const DRAG_PX = 3; // a press that moves less than this is a click
const HANDLE_PX = 4; // half the size of a drawn handle
const GRAB_PX = 5; // half the size of its grab zone: the square itself and a pixel around it, so no zone reaches past what is drawn
const MIN_SEP_PX = 14; // handles are drawn only when their centres can be this far apart (the squares and their zones never touch)
const ROTATE_PX = 12; // a drag this close (a thin band) to the outside of a corner handle (and no closer than its square) turns the selection
const SMALL_BOX_PX = 32; // a selection whose box is smaller than this on both sides moves from anywhere inside it
const DOUBLE_MS = 400; // two presses this close in time (and in place) are a double-click
const DOUBLE_PX = 5;

const HANDLES = [
  { id: 'nw', fx: -1, fy: 1, cur: 'nwse-resize' }, { id: 'n', fx: 0, fy: 1, cur: 'ns-resize' }, { id: 'ne', fx: 1, fy: 1, cur: 'nesw-resize' },
  { id: 'e', fx: 1, fy: 0, cur: 'ew-resize' }, { id: 'se', fx: 1, fy: -1, cur: 'nwse-resize' }, { id: 's', fx: 0, fy: -1, cur: 'ns-resize' },
  { id: 'sw', fx: -1, fy: -1, cur: 'nesw-resize' }, { id: 'w', fx: -1, fy: 0, cur: 'ew-resize' },
];
const sign = (v) => (v < 0 ? -1 : 1);
const clean = (v) => (Math.abs(v) < 1e-12 ? 0 : v);

/** Where a handle sits on the box b = [minx, miny, maxx, maxy]. */
const handlePoint = (b, hd) => [hd.fx < 0 ? b[0] : hd.fx > 0 ? b[2] : (b[0] + b[2]) / 2, hd.fy < 0 ? b[1] : hd.fy > 0 ? b[3] : (b[1] + b[3]) / 2];

/** Turning arrow as a CSS cursor (a data URL, drawn here so there is no file to load). */
const ROTATE_CURSOR = (() => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g fill="none" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M5 9a8 8 0 0 1 14 0M19 15a8 8 0 0 1-14 0" stroke="#fff" stroke-width="4.2"/><path d="M5 9a8 8 0 0 1 14 0M19 15a8 8 0 0 1-14 0" stroke="#111" stroke-width="2"/>' +
    '<path d="M2.5 9.5L5 8.5l1.5 2.8M21.5 14.5L19 15.5l-1.5-2.8" stroke="#fff" stroke-width="4.2"/><path d="M2.5 9.5L5 8.5l1.5 2.8M21.5 14.5L19 15.5l-1.5-2.8" stroke="#111" stroke-width="2"/></g></svg>';
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 12 12, crosshair`;
})();

/** The pointer's move constrained to the nearest 45 degree direction. */
export function constrain45(dx, dy) {
  if (!dx && !dy) return [0, 0];
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const proj = dx * Math.cos(a) + dy * Math.sin(a);
  return [clean(proj * Math.cos(a)), clean(proj * Math.sin(a))];
}

/**
 * The scale a handle drag asks for. `b` = the box [minx, miny, maxx, maxy], `handle` = one of HANDLES, `start` / `p` = where the
 * drag began and where the pointer is now (document inches). Returns { sx, sy, anchor }.
 */
export function scaleFor(b, handle, start, p, { shift = false, alt = false } = {}) {
  const [minx, miny, maxx, maxy] = b;
  const cx = (minx + maxx) / 2;
  const cy = (miny + maxy) / 2;
  const w = maxx - minx;
  const hgt = maxy - miny;
  const ax = alt || handle.fx === 0 ? cx : handle.fx > 0 ? minx : maxx;
  const ay = alt || handle.fy === 0 ? cy : handle.fy > 0 ? miny : maxy;
  const ratio = (cur, ref, a) => (Math.abs(ref - a) < 1e-9 ? 1 : (cur - a) / (ref - a));
  let sx = handle.fx !== 0 && w > 1e-9 ? ratio(p[0], start[0], ax) : 1;
  let sy = handle.fy !== 0 && hgt > 1e-9 ? ratio(p[1], start[1], ay) : 1;
  if (shift) {
    if (handle.fx !== 0 && handle.fy !== 0) {
      const k = Math.max(Math.abs(sx), Math.abs(sy));
      sx = sign(sx) * k;
      sy = sign(sy) * k;
    } else if (handle.fx !== 0) sy = sx;
    else sx = sy;
  }
  const lim = (s) => (Math.abs(s) < 0.001 ? 0.001 * sign(s) : s);
  return { sx: lim(sx), sy: lim(sy), anchor: [ax, ay] };
}

// ───────────────────────────── where a press lands (pure: screen pixels in, answers out) ─────────────────────────────

/**
 * Is this handle drawn (and grabbable) on a box that is `w` x `h` pixels on screen? Handles hide when the box is too small for them
 * to stand apart from each other and from the object, so a small part is never swallowed by its own handles (zoom in to scale it).
 * The corners need both sides to be MIN_SEP_PX; a side handle needs its own side to be that long and, with the corners drawn, room
 * between itself and them (the other side twice that). A straight line (zero height) keeps its two end handles.
 */
export function handleVisible(hd, w, h) {
  const cornersOn = w >= MIN_SEP_PX && h >= MIN_SEP_PX;
  if (hd.fx !== 0 && hd.fy !== 0) return cornersOn;
  if (hd.fy === 0) return w >= MIN_SEP_PX && (!cornersOn || h >= 2 * MIN_SEP_PX);
  return h >= MIN_SEP_PX && (!cornersOn || w >= 2 * MIN_SEP_PX);
}

/** The screen box [x0, y0, x1, y1] (y0 the top edge) of a document box [minx, miny, maxx, maxy] under `view`. */
export function screenBox(b, view) {
  const [x0, y0] = view.toScreen([b[0], b[3]]);
  const [x1, y1] = view.toScreen([b[2], b[1]]);
  return [x0, y0, x1, y1];
}

/** Where a handle sits on a screen box. */
export const handleScreen = (sb, hd) => [hd.fx < 0 ? sb[0] : hd.fx > 0 ? sb[2] : (sb[0] + sb[2]) / 2, hd.fy > 0 ? sb[1] : hd.fy < 0 ? sb[3] : (sb[1] + sb[3]) / 2];

/** The drawn handle whose square (and a pixel around it) holds the screen point `sp`, or null. Nothing else on the box is a handle. */
export function handleAt(sb, sp) {
  const w = sb[2] - sb[0];
  const h = sb[3] - sb[1];
  for (const hd of HANDLES) {
    if (!handleVisible(hd, w, h)) continue;
    const [hx, hy] = handleScreen(sb, hd);
    if (Math.abs(sp[0] - hx) <= GRAB_PX && Math.abs(sp[1] - hy) <= GRAB_PX) return hd;
  }
  return null;
}

/**
 * Is `sp` in the turning zone: outside the box, beyond a drawn corner handle (in the quarter-plane that points away from the box),
 * within ROTATE_PX of the corner and not on the handle's own square? Never beside an edge, never where no corner handle is drawn.
 */
export function inRotateZone(sb, sp) {
  const w = sb[2] - sb[0];
  const h = sb[3] - sb[1];
  if (!(w >= MIN_SEP_PX && h >= MIN_SEP_PX)) return false;
  for (const [cx, cy, ux, uy] of [[sb[0], sb[1], -1, -1], [sb[2], sb[1], 1, -1], [sb[2], sb[3], 1, 1], [sb[0], sb[3], -1, 1]]) {
    const ox = (sp[0] - cx) * ux;
    const oy = (sp[1] - cy) * uy;
    if (ox < -2 || oy < -2) continue;
    if (Math.abs(sp[0] - cx) <= GRAB_PX && Math.abs(sp[1] - cy) <= GRAB_PX) continue; // the handle's own square
    if (Math.hypot(sp[0] - cx, sp[1] - cy) <= ROTATE_PX) return true;
  }
  return false;
}

/** Is the screen point inside the screen box itself (no pad)? */
const insideBox = (sb, sp) => sp[0] >= sb[0] && sp[0] <= sb[2] && sp[1] >= sb[1] && sp[1] <= sb[3];

/** Is the box small enough on screen that a press anywhere inside it (a few pixels around it too) picks the selection up? */
export function inSmallBox(sb, sp, pad = 0) {
  const w = sb[2] - sb[0];
  const h = sb[3] - sb[1];
  return w < SMALL_BOX_PX && h < SMALL_BOX_PX && sp[0] >= sb[0] - pad && sp[0] <= sb[2] + pad && sp[1] >= sb[1] - pad && sp[1] <= sb[3] + pad;
}

/** The Selection tool's definition; the Group Selection tool (groupselect.js) is made from it, changing only what an object is. */
export const selectTool = registerTool({
  id: 'select',
  title: 'Selection',
  key: 'v',
  icon: 'select',
  order: 10,
  hint: 'Click to select, drag to move (Shift to add, Alt to copy, Ctrl to grab points)',
  tip: 'Drag a corner to scale (Shift keeps the shape, Alt works from the middle), just outside a corner to turn. Alt+click picks what is behind. Double-click a group to work inside it',
  drag: null,
  fwd: null, // the Direct Selection instance a Ctrl gesture was handed to, until the button is up
  ctrl: false,
  alt: false,
  lastDown: null,
  dblPress: false,
  cursorName: 'default',
  cursor() {
    if (this.fwd) return this.fwd.cursor?.() || 'default';
    if (!this.drag && this.holding()) return this.helper(this.forwardTo)?.cursor?.() || 'default';
    return this.cursorName;
  },

  /** The tool a held key hands a gesture to: Direct Selection while Ctrl is down (Ctrl+Alt is Select-behind, so Alt must not be down). */
  forwardTo: 'direct',
  forwardFor(ctrl, alt) {
    return ctrl && !alt ? this.forwardTo : null;
  },
  /** Is a forwarding key held now? */
  holding() {
    return !!this.forwardFor(this.ctrl, this.alt);
  },
  /** Another tool's own instance (its drags and state are its own). */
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
  syncMods(e) {
    this.ctrl = !!(e.ctrlKey || e.metaKey);
    this.alt = !!e.altKey;
  },

  /** Which top-level scope picks work in: the isolated group's id, or null for the whole drawing. */
  scope() {
    return scopeFor(this.app);
  },

  activate() {
    noteSelectionTool(this.app, this.id);
    this.fwd = null;
    this.ctrl = false;
    this.alt = false;
    this.lastDown = null;
    // Delete must delete objects here, not points left selected by the Direct Selection tool (SEL-23)
    const sel = this.app.selection;
    if (Object.keys(sel.anchors || {}).length) this.app.select(sel.items);
    this.cursorName = cursorFor('select');
  },

  deactivate() {
    this.cancel();
    for (const t of this.helpers?.values() || []) {
      t.cancel?.();
      t.deactivate?.();
    }
    this.app.setHover(null);
  },

  cancel() {
    if (this.fwd) {
      this.fwd.cancel?.();
      this.fwd = null;
    }
    if (!this.drag) return;
    this.drag = null;
    this.snap = null;
    setLiveInfo(this.app, null);
    this.app.setPreview(null);
    this.app.requestRender();
  },

  pickTolerance() {
    return this.app.view.toDocLen(this.app.prefs.snapTolPx || 6);
  },

  hit(pt) {
    return hitTest(this.app.doc, pt, this.pickTolerance(), { mode: 'object', outline: this.app.outline, scope: this.scope() });
  },

  /** Every object under the point, top-most first (select-behind). */
  stackAt(pt) {
    return hitStack(this.app.doc, pt, this.pickTolerance(), { outline: this.app.outline, scope: this.scope() });
  },

  /** The id a press on this hit selects when it is not selected yet: the whole group (the Selection tool); the Group Selection tool says the member. */
  pickId(hit) {
    return hit.id;
  },

  /**
   * Which of the selection's ids this hit belongs to, or null when none of it is selected. A selection made another way (the Layers
   * panel, Direct Selection) may hold a member of a group: a press on that member is a press on the selection, not on the group.
   * `sel` is the selection to look in (the one before a press, for select-behind).
   */
  selectedIdOf(hit, sel = this.app.selection.items) {
    if (!sel.length) return null;
    if (sel.includes(hit.leaf)) return hit.leaf;
    const chain = findById(this.app.doc, hit.leaf)?.chain || [];
    for (let i = chain.length - 1; i >= 0; i--) if (sel.includes(chain[i].id)) return chain[i].id;
    return sel.includes(hit.id) ? hit.id : null;
  },

  /**
   * What a press at this point would do, in this order: { kind: 'handle', handle, ids, b } on a drawn handle square; { kind:
   * 'object', hit, selId, ids } on an object (selId = which selected id it is, null when it is not selected yet); { kind: 'box',
   * ids, b } inside a small selection; { kind: 'rotate', ids, b } just outside a corner handle; { kind: 'empty' } anywhere else.
   */
  intentAt(pt, sp) {
    const app = this.app;
    const ids = app.selectedIds();
    const b = ids.length ? app.selectionBounds(ids) : null;
    const sb = b && boundingBoxShown(app) ? screenBox(b, app.view) : null; // hidden box: no handles, no turning, no small-box grab (the object itself still moves)
    if (sb) {
      const hd = handleAt(sb, sp);
      if (hd) return { kind: 'handle', handle: hd, ids, b };
    }
    const hit = this.hit(pt);
    if (hit) return { kind: 'object', hit, selId: this.selectedIdOf(hit), ids, b };
    if (sb) {
      if (inSmallBox(sb, sp, this.app.prefs.snapTolPx || 6)) return { kind: 'box', ids, b };
      if (inRotateZone(sb, sp)) return { kind: 'rotate', ids, b };
    }
    return { kind: 'empty' };
  },

  /** The cursor for what a press here would do (Alt: a copy for everything that moves). */
  cursorForIntent(it, alt) {
    if (it.kind === 'handle') return it.handle.cur;
    if (it.kind === 'rotate') return ROTATE_CURSOR;
    if (it.kind === 'box' || (it.kind === 'object' && it.selId)) return cursorFor('select', alt ? 'copy' : 'move');
    if (it.kind === 'object') return cursorFor('select', alt ? 'copy' : 'pick');
    return cursorFor('select');
  },

  onPointerDown(e, pt) {
    const app = this.app;
    this.drag = null;
    this.fwd = null;
    const sp = app.view.toScreen(pt);
    this.last = { pt, ctrl: !!e.ctrlKey };
    this.syncMods(e);
    // Ctrl (Group Selection: Alt as well) is Direct Selection for this gesture
    const to = this.forwardFor(this.ctrl, this.alt);
    if (to) {
      const tool = this.helper(to);
      if (tool) {
        app.setPreview(null);
        tool.onPointerDown(e, pt);
        this.fwd = tool;
        this.lastDown = null;
        return;
      }
    }
    // Ctrl+Alt+click: the object behind the selected one
    if (this.ctrl && this.alt) {
      this.lastDown = null;
      this.selectBehind(e, pt, [...app.selection.items]);
      return;
    }
    // a second press close to the first: a double-click
    const now = performance.now();
    const dbl = this.lastDown && now - this.lastDown.t < DOUBLE_MS && Math.hypot(sp[0] - this.lastDown.sp[0], sp[1] - this.lastDown.sp[1]) <= DOUBLE_PX && !e.shiftKey && !e.altKey;
    this.lastDown = dbl ? null : { t: now, sp };
    this.dblPress = !!dbl; // acted on at the release, if the pointer did not move: a press and a drag right after a click is a drag
    const it = this.intentAt(pt, sp);
    const sbox = it.kind !== 'empty' && it.b ? screenBox(it.b, app.view) : null;
    if (it.kind === 'handle') {
      this.snap = createSnapper(app, { exclude: new Set(it.ids), crossings: false });
      // on a small selection the squares reach out over the sheet beside it: a click (no drag) out there is a click on what is under it
      const slack = sbox && inSmallBox(sbox, [(sbox[0] + sbox[2]) / 2, (sbox[1] + sbox[3]) / 2]) && !insideBox(sbox, sp);
      this.drag = { kind: 'scale', handle: it.handle, ids: it.ids, b: it.b, start: pt, hp: handlePoint(it.b, it.handle), startScreen: sp, moved: false, sbox, slack };
      return;
    }
    if (it.kind === 'rotate') {
      const center = [(it.b[0] + it.b[2]) / 2, (it.b[1] + it.b[3]) / 2];
      this.drag = { kind: 'rotate', ids: it.ids, center, startAngle: Math.atan2(pt[1] - center[1], pt[0] - center[0]), start: pt, startScreen: sp, moved: false, sbox, slack: true };
      return;
    }
    if (it.kind === 'box') {
      this.snap = createSnapper(app, { exclude: new Set(it.ids), crossings: false });
      this.drag = { kind: 'move', ids: it.ids, start: pt, startScreen: sp, moved: false, clickId: null, wasSelected: true, toggleOff: false, keys: null, sbox, slack: !insideBox(sbox, sp) };
      return;
    }
    if (it.kind === 'object') {
      const { hit, selId } = it;
      const pre = [...app.selection.items]; // what was selected before this press: select-behind starts from it
      const id = selId || this.pickId(hit);
      const selected = !!selId;
      const f = findById(app.doc, hit.leaf);
      // Shift on a selected item: a click takes it out of the selection, a drag still moves the selection (kept to a straight direction)
      if (e.shiftKey && !selected) app.select([...app.selection.items, id]);
      else if (!e.shiftKey && !selected) app.select([id]);
      if (f) app.session.setActiveLayer(f.layer.id);
      const ids2 = app.selectedIds();
      this.snap = createSnapper(app, { exclude: new Set(ids2), crossings: false });
      this.drag = { kind: 'move', ids: ids2, start: pt, startScreen: sp, moved: false, clickId: id, wasSelected: selected, toggleOff: e.shiftKey && selected, keys: null, sbox: null, pre };
      return;
    }
    const prior = [...app.selection.items];
    if (!e.shiftKey) app.deselect();
    this.drag = { kind: 'marquee', start: pt, startScreen: sp, moved: false, prior };
  },

  /** A click (no drag) next to the selection: picks what is under the pointer (Shift adds it), or empties the selection on bare canvas (Shift keeps it). */
  clickBeside(e, pt) {
    const app = this.app;
    const hit = this.hit(pt);
    if (!hit) {
      if (!e.shiftKey) app.deselect();
      return;
    }
    const sel = app.selection.items;
    if (this.selectedIdOf(hit)) {
      if (e.shiftKey) app.select(sel.filter((i) => i !== (this.selectedIdOf(hit))));
      else app.select([this.selectedIdOf(hit)]);
      return;
    }
    app.select(e.shiftKey ? [...sel, this.pickId(hit)] : [this.pickId(hit)]);
    const f = findById(app.doc, hit.leaf);
    if (f) app.session.setActiveLayer(f.layer.id);
  },

  /**
   * Select-behind (SEL-18): the object under the point that lies next below the one selected before (`pre`), and the next again on a repeat;
   * from the bottom of the stack it goes round to the top. With nothing selected under the point it picks the top-most. Shift adds the object
   * to the selection. Over bare canvas it empties the selection (Shift keeps it).
   */
  selectBehind(e, pt, pre) {
    const app = this.app;
    const stack = this.stackAt(pt);
    if (!stack.length) {
      if (!e.shiftKey) app.deselect();
      return;
    }
    const cur = stack.findIndex((hit) => this.selectedIdOf(hit, pre) !== null);
    const next = stack[cur < 0 ? 0 : (cur + 1) % stack.length];
    const id = this.pickId(next);
    app.select(e.shiftKey ? [...pre.filter((x) => x !== id), id] : [id]);
    const f = findById(app.doc, next.leaf);
    if (f) app.session.setActiveLayer(f.layer.id);
  },

  /**
   * A double-click (ISO-1, ISO-4, ISO-5): on a group it goes inside (isolation); isolated, on a member that is a group one level deeper, on
   * empty canvas one level out. Answers true when it did something (the press then starts no gesture).
   */
  doubleClick(pt) {
    const app = this.app;
    const hit = this.hit(pt);
    if (!hit) return exitIsolation(app);
    const f = findById(app.doc, hit.id);
    if (f && f.item.type === 'group') return enterIsolation(app, hit.id);
    return false;
  },

  /** A click (no drag) on something already selected, before the Selection tool's own rule (several selected: narrow to it). True when handled. */
  clickSelected() {
    return false;
  },

  /** The matrix and the preview for the gesture as it stands (modifier keys from `e`). */
  matrixFor(d, e, pt) {
    if (d.kind === 'move') {
      let dx = pt[0] - d.start[0];
      let dy = pt[1] - d.start[1];
      if (e.shiftKey) [dx, dy] = constrain45(dx, dy);
      if (this.snap && (dx || dy)) {
        d.keys ||= this.snapKeys(d.ids);
        const len = Math.hypot(dx, dy);
        [dx, dy] = this.snap.move(d.keys, [dx, dy], e, { along: e.shiftKey ? [dx / len, dy / len] : null });
      }
      return { m: translate(dx, dy), dx, dy };
    }
    if (d.kind === 'scale') {
      // the edge being dragged follows the pointer one to one (the grab may be a few pixels off the handle), so a snapped point is where the edge lands
      let p = [pt[0] + d.hp[0] - d.start[0], pt[1] + d.hp[1] - d.start[1]];
      if (this.snap) p = this.snap.point(p, e, { axes: (d.handle.fx !== 0 ? 'x' : '') + (d.handle.fy !== 0 ? 'y' : '') });
      const { sx, sy, anchor } = scaleFor(d.b, d.handle, d.hp, p, { shift: e.shiftKey, alt: e.altKey });
      return { m: scale(sx, sy, anchor), sx, sy };
    }
    let delta = Math.atan2(pt[1] - d.center[1], pt[0] - d.center[0]) - d.startAngle;
    if (e.shiftKey) delta = Math.round(delta / (Math.PI / 4)) * (Math.PI / 4);
    return { m: rotate(delta, d.center), delta };
  },

  /** The points of what moves that snap onto other things: its box points, and its anchors when there are few. */
  snapKeys(ids) {
    const app = this.app;
    const b = app.selectionBounds(ids);
    if (!b) return [];
    const items = ids.map((id) => findById(app.doc, id)?.item).filter(Boolean);
    return [...boxKeys(b), ...(anchorKeys(items) || [])];
  },

  /** Alt in a move drag: the original stays and a copy moves. The preview then holds the original (not replaced) and the moving copy (extra). */
  showPreview(d, e, pt) {
    const app = this.app;
    const { m, dx, dy, sx, sy, delta } = this.matrixFor(d, e, pt);
    // the numbers of the gesture for the INFO panel (liveinfo.js): the distance, the new size, the angle
    if (d.kind === 'move') setLiveInfo(app, { kind: 'move', dx, dy, d: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) });
    else if (d.kind === 'scale') setLiveInfo(app, { kind: 'scale', w: (d.b[2] - d.b[0]) * Math.abs(sx), h: (d.b[3] - d.b[1]) * Math.abs(sy) });
    else setLiveInfo(app, { kind: 'rotate', angle: delta });
    const copy = d.kind === 'move' && !!e.altKey;
    d.copy = copy;
    const replace = new Map();
    const extra = [];
    for (const id of d.ids) {
      const f = findById(app.doc, id);
      if (!f) continue;
      const moved = transformItem(f.item, m, { scaleStrokes: app.prefs.scaleStrokes, scaleCorners: app.prefs.scaleCorners });
      if (copy) extra.push({ item: moved, layer: f.layer });
      else replace.set(id, moved);
    }
    app.setPreview({ replace, extra });
  },

  /** Sets the canvas cursor now (the stage does it only at the next pointer event, and a key has none). */
  showCursor(name) {
    this.cursorName = name;
    const canvas = this.app.stage?.canvas;
    if (canvas && canvas.style.cursor !== name) canvas.style.cursor = name;
  },

  /** The cursor of a gesture in progress. */
  dragCursor(d, alt) {
    if (d.kind === 'scale') return d.handle.cur;
    if (d.kind === 'rotate') return ROTATE_CURSOR;
    if (d.kind === 'move') return cursorFor('select', alt ? 'copy' : 'move');
    return cursorFor('select');
  },

  onPointerMove(e, pt) {
    const app = this.app;
    const d = this.drag;
    const sp = app.view.toScreen(pt);
    this.last = { pt, ctrl: !!e.ctrlKey };
    this.syncMods(e);
    if (this.fwd) {
      this.fwd.onPointerMove(e, pt);
      return;
    }
    if (!d && this.holding()) {
      app.setHover(null);
      this.helper(this.forwardTo)?.onPointerMove(e, pt); // Ctrl held with no button down: the hover and the arrow of Direct Selection
      return;
    }
    if (!d) {
      const it = this.intentAt(pt, sp);
      app.setHover(it.kind === 'object' && !it.selId ? it.hit.id : null);
      this.cursorName = this.cursorForIntent(it, e.altKey);
      return;
    }
    if (!d.moved && Math.hypot(sp[0] - d.startScreen[0], sp[1] - d.startScreen[1]) < DRAG_PX) return;
    d.moved = true;
    if (d.kind === 'marquee') {
      d.rect = [d.start[0], d.start[1], pt[0], pt[1]];
      app.requestRender();
    } else this.showPreview(d, e, pt);
    this.cursorName = this.dragCursor(d, e.altKey);
  },

  onPointerUp(e, pt) {
    const app = this.app;
    if (this.fwd) {
      const tool = this.fwd;
      this.fwd = null;
      tool.onPointerUp(e, pt);
      return;
    }
    const d = this.drag;
    this.drag = null;
    const dbl = this.dblPress;
    this.dblPress = false;
    if (!d) return;
    setLiveInfo(app, null);
    app.setPreview(null);
    const snap = this.snap;
    this.snap = null;
    if (dbl && !d.moved && this.doubleClick(pt)) {
      app.requestRender();
      return;
    }
    if (d.kind === 'marquee') {
      if (d.moved) {
        const sel = marquee(app.doc, [d.start[0], d.start[1], pt[0], pt[1]], 'object', this.scope());
        const items = e.shiftKey ? [...d.prior] : [];
        for (const id of sel.items) if (!items.includes(id)) items.push(id);
        app.select(items);
      }
      app.requestRender();
      return;
    }
    if (!d.moved) {
      // a click (no drag) that landed in the turning zone, on a handle square beside a small selection or in the pad around a small box
      // is a click on whatever is under the pointer, or on empty canvas: only a drag turns, scales or moves from there
      if (d.slack) {
        this.clickBeside(e, pt);
        return;
      }
      // Alt+click on an object (a drag with Alt is a copy): the one behind the one that was selected
      if (e.altKey && d.kind === 'move' && d.clickId && d.pre && !d.toggleOff) {
        this.selectBehind(e, pt, d.pre);
        return;
      }
      if (d.toggleOff) {
        app.select(app.selection.items.filter((i) => i !== d.clickId));
        return;
      }
      if (d.kind === 'move' && d.clickId && d.wasSelected && this.clickSelected(e, d, pt)) return;
      // a click (no drag) on one of several selected items: with the Align panel in Key Object mode it becomes the key object,
      // otherwise it is the only one selected from now on
      if (d.kind === 'move' && d.clickId && d.wasSelected && d.ids.length > 1 && d.ids.includes(d.clickId)) {
        if (app.alignTo === 'key') {
          app.alignKey = d.clickId;
          app.emit('ui');
        } else app.select([d.clickId]);
      } else if (d.kind === 'move' && d.clickId && d.wasSelected && !e.shiftKey && Object.keys(app.selection.anchors || {}).length) {
        app.select([...app.selection.items]); // a plain click on the object puts its points down; the object stays selected
      }
      return;
    }
    this.snap = snap; // the same answer the preview showed
    const { m, dx, dy } = this.matrixFor(d, e, pt);
    this.snap = null;
    if (d.kind === 'move') {
      if (!dx && !dy) return;
      if (e.altKey) app.run('object.transform', { ids: d.ids, m, copy: true, label: 'Move' });
      else app.run('object.move', { ids: d.ids, dx, dy });
    } else app.run('object.transform', { ids: d.ids, m, label: d.kind === 'scale' ? 'Scale' : 'Rotate' });
  },

  onPointerLeave() {
    if (!this.drag) this.app.setHover(null);
  },

  /** Shift and Alt count the moment they go down or up: the preview and the cursor follow them with the pointer standing still (CM-9). */
  onModifier(e) {
    this.syncMods(e);
    const d = this.drag;
    if (d) {
      if (d.moved && d.kind !== 'marquee' && this.last) {
        this.showPreview(d, { shiftKey: !!e.shiftKey, altKey: !!e.altKey, ctrlKey: !!this.last.ctrl, metaKey: false }, this.last.pt);
        this.showCursor(this.dragCursor(d, e.altKey));
      }
      return;
    }
    if (this.last && this.app.view) {
      const it = this.intentAt(this.last.pt, this.app.view.toScreen(this.last.pt));
      this.showCursor(this.cursorForIntent(it, e.altKey));
    }
  },

  onKeyDown(e) {
    const app = this.app;
    if (e.key === 'Control' || e.key === 'Meta') {
      this.ctrl = true;
      if (!this.drag && !this.fwd) app.setHover(null);
      this.afterModifier();
      return false;
    }
    if (e.key === 'Shift' || e.key === 'Alt') {
      if (this.fwd) this.fwd.onKeyDown?.(e);
      this.onModifier(e);
      this.afterModifier();
      return false;
    }
    if (e.key === 'Escape') {
      if (this.fwd || this.drag) {
        this.cancel();
        return true;
      }
      if (isolatedId(app)) {
        exitIsolation(app);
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
    const ids = app.selectedIds();
    if (!ids.length) return false;
    const step = app.prefs.nudge * (e.shiftKey ? app.prefs.bigNudge : 1);
    app.run('object.move', { ids, dx: dir[0] * step, dy: dir[1] * step });
    return true;
  },

  onKeyUp(e) {
    if (e.key === 'Control' || e.key === 'Meta') {
      this.ctrl = false;
      if (!this.fwd) this.helper(this.forwardTo)?.onPointerLeave?.();
      this.afterModifier();
      return false;
    }
    if (e.key === 'Shift' || e.key === 'Alt') {
      if (this.fwd) this.fwd.onKeyUp?.(e);
      this.onModifier(e);
      this.afterModifier();
    }
    return false;
  },

  /** The overlay and the arrow follow a key that went down or up with the pointer standing still. */
  afterModifier() {
    this.app.requestRender();
    const canvas = this.app.stage?.canvas;
    if (canvas && !this.drag) {
      const c = this.cursor();
      if (canvas.style.cursor !== c) canvas.style.cursor = c;
    }
  },

  drawOverlay(ctx, view) {
    const app = this.app;
    const d = this.drag;
    if (this.fwd || (!d && this.holding())) {
      this.helper(this.forwardTo)?.drawOverlay?.(ctx, view); // Ctrl held: what Direct Selection shows
      return;
    }
    const accent = getComputedStyle(ctx.canvas).getPropertyValue('--accent').trim() || '#2f8fd8';
    if (d?.kind === 'marquee' && d.rect) {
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
    const ids = app.selectedIds();
    if (!ids.length) return;
    // the box around the selection, from the preview while a drag is showing one (a copy drag: around the copy, the original stays drawn as it is)
    let b = null;
    const grow = (ib) => {
      if (ib) b = b ? [Math.min(b[0], ib[0]), Math.min(b[1], ib[1]), Math.max(b[2], ib[2]), Math.max(b[3], ib[3])] : [...ib];
    };
    if (d?.copy && app.preview?.extra?.length) for (const x of app.preview.extra) grow(boundsOf(x.item));
    else {
      for (const id of ids) {
        const f = findById(app.doc, id);
        const item = app.preview?.replace?.get(id) || f?.item;
        grow(item && boundsOf(item));
      }
    }
    if (!b || !boundingBoxShown(app)) return; // Shift+Ctrl+B: no box, no handles (the objects' own outlines are the stage's)
    const [x0, y0] = view.toScreen([b[0], b[3]]);
    const [x1, y1] = view.toScreen([b[2], b[1]]);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
    if (app.alignTo === 'key' && app.alignKey && ids.includes(app.alignKey)) {
      const kb = findById(app.doc, app.alignKey) && boundsOf(findById(app.doc, app.alignKey).item);
      if (kb) {
        const [kx0, ky0] = view.toScreen([kb[0], kb[3]]);
        const [kx1, ky1] = view.toScreen([kb[2], kb[1]]);
        ctx.lineWidth = 3;
        ctx.strokeRect(Math.round(kx0) + 0.5, Math.round(ky0) + 0.5, Math.round(kx1 - kx0), Math.round(ky1 - ky0));
        ctx.lineWidth = 1;
      }
    }
    // the handles that fit: judged on the box as it stood when the gesture began, so they do not come and go while a scale shrinks the box
    const sb = d?.sbox || [x0, y0, x1, y1];
    const w = sb[2] - sb[0];
    const hgt = sb[3] - sb[1];
    ctx.fillStyle = '#ffffff';
    for (const hd of HANDLES) {
      if (!handleVisible(hd, w, hgt)) continue;
      const hx = Math.round(hd.fx < 0 ? x0 : hd.fx > 0 ? x1 : cx);
      const hy = Math.round(hd.fy > 0 ? y0 : hd.fy < 0 ? y1 : cy);
      ctx.fillRect(hx - HANDLE_PX + 0.5, hy - HANDLE_PX + 0.5, HANDLE_PX * 2, HANDLE_PX * 2);
      ctx.strokeRect(hx - HANDLE_PX + 0.5, hy - HANDLE_PX + 0.5, HANDLE_PX * 2, HANDLE_PX * 2);
    }
    ctx.restore();
    if (d?.moved) this.snap?.draw(ctx, view);
  },
});
