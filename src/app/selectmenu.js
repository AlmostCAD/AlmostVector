/**
 * What the Select menu and the Selection tool share (selection-transform.md section 9 and SEL-24): the objects Select All and Inverse
 * work on (inside the isolated group while one is isolated), Select > Same, Next Object Above / Below, Reselect, and whether the
 * bounding box is shown. Selecting is not a document change, so none of it is an undo step. Pure functions over the app object.
 */
import { findById } from './docindex.js';
import { isolatedId } from './isolation.js';
import { scopeOf } from '../core/doc/select.js';

// ───────────────────────────── the bounding box (View > Hide / Show Bounding Box, Shift+Ctrl+B) ─────────────────────────────

const boxState = new WeakMap();

/** Is the Selection tool's bounding box (the box with its handles) shown? On at the start; the choice is kept with the preferences. */
export function boundingBoxShown(app) {
  if (!boxState.has(app)) boxState.set(app, app.memo?.selectUi?.bbox !== false);
  return boxState.get(app);
}

export function setBoundingBox(app, on) {
  boxState.set(app, !!on);
  app.remember?.('selectUi', { bbox: !!on });
  app.emit('ui');
  app.requestRender?.();
}

// ───────────────────────────── what can be picked ─────────────────────────────

/** The items an operation on "everything" takes: the top-level items on visible unlocked layers, or the members of the isolated group; hidden and locked ones are left out. */
export function selectableIdsIn(app) {
  const scope = isolatedId(app);
  if (scope) {
    const s = scopeOf(app.doc, scope);
    return s ? s.group.items.filter((it) => !it.hidden && !it.locked).map((it) => it.id) : [];
  }
  const out = [];
  for (const layer of app.doc.layers) {
    if (!layer.visible || layer.locked) continue;
    for (const it of layer.items) if (!it.hidden && !it.locked) out.push(it.id);
  }
  return out;
}

/** Every path that can be picked (visible, unlocked, none of its groups hidden or locked), in paint order; inside isolation only those in the group. */
function pickablePaths(app) {
  const out = [];
  const visit = (items) => {
    for (const it of items) {
      if (it.hidden || it.locked) continue;
      if (it.type === 'group') visit(it.items);
      else out.push(it);
    }
  };
  const scope = isolatedId(app);
  if (scope) {
    const s = scopeOf(app.doc, scope);
    if (s) visit(s.group.items);
    return out;
  }
  for (const layer of app.doc.layers) if (layer.visible !== false && layer.locked !== true) visit(layer.items);
  return out;
}

// ───────────────────────────── Select > Same ─────────────────────────────

const colorKey = (paint) => (paint ? String(paint.color).toLowerCase() : 'none');
const weightKey = (stroke) => (stroke ? Math.round(stroke.width * 1e6) / 1e6 : 'none');

/** The features of a path that "same" compares, by kind: 'fill' (fill colour), 'stroke' (stroke colour), 'weight' (stroke weight), 'fillStroke' (fill and stroke colour). */
export const SAME_KINDS = Object.freeze({
  fill: (p) => colorKey(p.style.fill),
  stroke: (p) => colorKey(p.style.stroke),
  weight: (p) => weightKey(p.style.stroke),
  fillStroke: (p) => `${colorKey(p.style.fill)}|${colorKey(p.style.stroke)}`,
});

/** The path items under the selected items (a group gives its paths). */
function selectedPathItems(app) {
  const out = [];
  const visit = (item) => {
    if (item.type === 'group') item.items.forEach(visit);
    else out.push(item);
  };
  for (const id of app.selectedIds()) {
    const f = findById(app.doc, id);
    if (f) visit(f.item);
  }
  return out;
}

/** Can Select > Same work now: is a path selected? */
export const canSelectSame = (app) => selectedPathItems(app).length > 0;

/**
 * Selects every path that has the same fill colour / stroke colour / stroke weight / fill and stroke colour as a selected one (the kind is a key of
 * SAME_KINDS). The paths themselves are selected, also inside groups. Remembered for Reselect: the features are, not the objects, so a path
 * added since matches too. Returns the ids selected.
 */
export function selectSame(app, kind) {
  const key = SAME_KINDS[kind];
  if (!key) throw new Error(`There is no Select > Same "${kind}"`);
  const wanted = new Set(selectedPathItems(app).map(key));
  if (!wanted.size) return [];
  const find = (a) => pickablePaths(a).filter((p) => wanted.has(key(p))).map((p) => p.id);
  const ids = find(app);
  app.select(ids);
  remember(app, find);
  return ids;
}

// ───────────────────────────── Reselect ─────────────────────────────

const last = new WeakMap();

/** Remembers how the last Select-menu choice was made: `find(app)` gives its ids again (Ctrl+6). */
export function remember(app, find) {
  last.set(app, find);
}

export const canReselect = (app) => last.has(app);

/** Ctrl+6: makes the last Select-menu choice (Select All, Inverse, Same ..., Next Object) again on the drawing as it is now. */
export function reselect(app) {
  const find = last.get(app);
  if (!find) return [];
  const ids = find(app);
  app.select(ids);
  return ids;
}

// ───────────────────────────── Next Object Above / Below ─────────────────────────────

/** The items that stand beside this one in the stacking order, bottom to top: its group's members, or every layer's items, hidden and locked ones left out. */
function siblingsInOrder(app, id) {
  const f = findById(app.doc, id);
  if (!f) return [];
  if (f.parent) return f.parent.items.filter((it) => !it.hidden && !it.locked);
  const out = [];
  for (const layer of app.doc.layers) {
    if (layer.visible === false || layer.locked === true) continue;
    for (const it of layer.items) if (!it.hidden && !it.locked) out.push(it);
  }
  return out;
}

/**
 * The object one step up (dir = 1) or down (dir = -1) the stacking order from the selection: the top-most selected one's neighbour above, the
 * bottom-most one's below, among the objects beside it (its group's members, or all objects of the layers). null at the end of the stack.
 */
export function neighborOf(app, dir) {
  const ids = app.selectedIds();
  if (!ids.length) return null;
  const list = siblingsInOrder(app, ids[0]);
  const at = ids.map((id) => list.findIndex((it) => it.id === id)).filter((i) => i >= 0);
  if (!at.length) return null;
  const idx = dir > 0 ? Math.max(...at) : Math.min(...at);
  return list[idx + dir]?.id ?? null;
}

/** Select > Next Object Above (dir 1) / Below (-1). Returns the id selected, or null when there is nothing up (down) there. */
export function selectNeighbor(app, dir) {
  const id = neighborOf(app, dir);
  if (!id) return null;
  app.select([id]);
  remember(app, (a) => (findById(a.doc, id) ? [id] : []));
  const f = findById(app.doc, id);
  if (f) app.session.setActiveLayer(f.layer.id);
  return id;
}
