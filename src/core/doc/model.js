// L1 · The document: plain JSON, immutable (commands mutate an immer draft). Creating, finding and walking items, bounds,
// copying with fresh ids, and a validator that lists everything wrong with a document in plain words.
// Shapes of Doc / Layer / Item / Subpath / Seg are described in the comments of this file and in src/core/geom/path.js (Subpath, Seg).

import { isDraft, original } from 'immer';
import { subpathClone, transformSubpath, pathBounds } from '../geom/path.js';
import { segTangentDir } from '../geom/seg.js';
import { meanScale, isIdentity } from '../geom/mat.js';
import { DEFAULT_STYLE, normalizeStyle, styleProblem, scaleStyle } from './style.js';
import { shapeSubpaths, shapeProblem, transformShape } from './shapes.js';

export const DOC_FORMAT = 'jdvector';
export const DOC_VERSION = 1;

/** Guide directions: 'h' = a horizontal line (a Y value), 'v' = a vertical line (an X value). */
export const GUIDE_AXES = Object.freeze(['h', 'v']);

/** Selection colours handed to new layers, in turn (the first one is the colour of 'Layer 1'). */
export const LAYER_COLORS = Object.freeze(['#4a90e2', '#e2574a', '#4ae27a', '#e2b84a', '#a04ae2', '#4ae2d6', '#e24aa8', '#8a8a8a']);

// ---------------------------------------------------------------------------------------------------------------
// creating

/**
 * A new empty document: one artboard 'ab1' at (0, 0) of w x h inches and one empty layer 'L1' ('Layer 1', colour
 * #4a90e2). `nextId` starts at 2. Throws RangeError for a size that is not above zero.
 */
export function createDoc({ w = 11, h = 8.5, name = 'Artboard 1' } = {}) {
  if (!(Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)) throw new RangeError('Artboard width and height must be above zero');
  return {
    format: DOC_FORMAT,
    version: DOC_VERSION,
    nextId: 2,
    artboards: [{ id: 'ab1', name: String(name), x: 0, y: 0, w, h }],
    layers: [{ id: 'L1', name: 'Layer 1', color: LAYER_COLORS[0], visible: true, locked: false, items: [] }],
  };
}

/** A fresh id `${prefix}${n}` from the document's counter (draft.nextId is incremented). Prefixes: L layer, p path, g group, ab artboard. */
export function newId(draft, prefix) {
  if (!Number.isInteger(draft.nextId) || draft.nextId < 1) throw new RangeError('The document counter (nextId) is not a whole number');
  const id = `${prefix}${draft.nextId}`;
  draft.nextId += 1;
  return id;
}

/**
 * A path item with no id yet (id: '' ; the command that adds it assigns one): `subpaths` are copied, `style` defaults to
 * DEFAULT_STYLE and is normalised, `extra` is merged over the fields (name, hidden, locked, fillRule, shape, id ...).
 */
export function makePath(subpaths, style, extra = {}) {
  return {
    id: '',
    type: 'path',
    name: '',
    hidden: false,
    locked: false,
    subpaths: (subpaths || []).map(subpathClone),
    fillRule: 'nonzero',
    style: normalizeStyle(style === undefined ? DEFAULT_STYLE : style),
    shape: null,
    ...extra,
  };
}

/** A live-shape path item (no id yet): geometry generated from `shape`. Throws RangeError for an invalid shape. */
export function makeShapePath(shape, style, extra = {}) {
  const problem = shapeProblem(shape);
  if (problem) throw new RangeError(problem);
  const stored = { ...shape };
  if (stored.kind === 'rect' && stored.r > 0) stored.r = Math.min(stored.r, stored.w / 2, stored.h / 2); // the radius as drawn (see normalizeShape)
  return makePath(shapeSubpaths(shape), style, { shape: stored, ...extra });
}

/** A group item (no id yet) holding `items` (a copy). */
export function makeGroup(items, extra = {}) {
  return { id: '', type: 'group', name: '', hidden: false, locked: false, items: cloneJson(items || []), ...extra };
}

/** A layer (no id yet): visible, unlocked, empty. */
export function makeLayer(name = 'Layer', color = LAYER_COLORS[0]) {
  return { id: '', name: String(name), color, visible: true, locked: false, items: [] };
}

/** Deep copy of plain JSON (also works on immer drafts: only reads). */
export function cloneJson(v) {
  if (Array.isArray(v)) return v.map(cloneJson);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = cloneJson(v[k]);
    return out;
  }
  return v;
}

/**
 * A deep copy of `item` (a path or a group with everything inside it) with a fresh id from `draft` for every item.
 * The copy is plain data, not tied to the draft.
 */
export function cloneItem(draft, item) {
  const copy = cloneJson(item);
  const fresh = (it) => {
    it.id = newId(draft, it.type === 'group' ? 'g' : 'p');
    if (it.type === 'group') for (const c of it.items) fresh(c);
  };
  fresh(copy);
  return copy;
}

// ---------------------------------------------------------------------------------------------------------------
// finding and walking
//
// Looking an item up by id used to walk the whole document, and a command that looks up k ids (a selection of thousands) did
// it several times per id, through immer's proxies. Now the places of all items are found once per document and kept: a
// document that is frozen all the way down (every document a session hands out is) can never change, so what was learned about
// it stays true as long as the object lives. A draft (what a command is given) is answered from the index of the document it
// was made from, and only when the draft still has the very objects the index says it has along the road to the item (see
// followInDraft); in any other case the old walk gives the answer, so an answer is the same as walking, only sooner.
// A map costs about 80 bytes an item and a session keeps every document of its history, so the maps are kept on a list and the
// least recently used are let go beyond a budget (INDEX_LIMITS); a document whose map was let go makes a new one when it is asked.

/** Where one item sits: layer number, position in its container, and the place of the group holding it (null for a layer's own items). */
const place = (l, i, up) => ({ l, i, up });

/** Adds the places of `items` (a container whose own place is `up`, in layer l, the first at position `from`) to the map; false when something on the way is not frozen. */
function walkPlaces(items, l, up, from, byId) {
  if (!Object.isFrozen(items)) return false;
  for (let i = from; i < items.length; i++) {
    const item = items[i];
    if (!Object.isFrozen(item)) return false;
    const here = place(l, i, up);
    const id = item.id;
    if (!byId.has(id)) byId.set(id, here); // the first in paint order wins, as when walking
    if (item.type === 'group' && !walkPlaces(item.items, l, here, 0, byId)) return false;
  }
  return true;
}

/**
 * The index of a document: { core, extra }. core = { map, size } holds a Map id -> place made by one walk of a document (map is null
 * once it has been let go, see keep) and is shared by every document with the same places; extra is a short list of further small
 * Maps (the items added since that walk, oldest first, see shareIndex). Null when the document is not frozen all the way down to the
 * items (then it may still change, and nothing may be remembered about it).
 */
function buildIndex(doc) {
  if (!Object.isFrozen(doc) || !Array.isArray(doc.layers) || !Object.isFrozen(doc.layers)) return null;
  const map = new Map();
  for (let l = 0; l < doc.layers.length; l++) {
    const layer = doc.layers[l];
    if (!Object.isFrozen(layer) || !walkPlaces(layer.items, l, null, 0, map)) return null;
  }
  const core = { map, size: map.size };
  keep(core);
  return { core, extra: [] };
}

/**
 * How much of these maps is kept: no more than `items` items in all (about 20 MB) and no more than `maps` maps. Beyond that the
 * least recently used are let go, never the newest two.
 */
export const INDEX_LIMITS = Object.freeze({ items: 250000, maps: 256 });
const kept = new Map(); // core -> true, least recently used first
let keptItems = 0;
let newest = null;

function keep(core) {
  kept.set(core, true);
  newest = core;
  keptItems += core.size;
  for (const old of kept.keys()) {
    if ((keptItems <= INDEX_LIMITS.items && kept.size <= INDEX_LIMITS.maps) || kept.size <= 2) break;
    if (old === core) continue;
    kept.delete(old);
    keptItems -= old.size;
    old.map = null;
  }
}

/** Marks a map as just used. */
function touch(core) {
  if (core === newest) return;
  kept.delete(core);
  kept.set(core, true);
  newest = core;
}

const indexes = new WeakMap(); // document -> its index, or null for a document that can still change
let indexing = true;
let builds = 0;

/**
 * For tests: with false nothing is looked up in an index and none is made, so every lookup walks the document, as it did before
 * the index existed (the walk is the definition of the answers). Returns the previous setting.
 */
export function setItemIndexing(on) {
  const was = indexing;
  indexing = on !== false;
  return was;
}

/**
 * For tests: { builds, maps, items } = how many times a whole document has been walked to make a map so far (a document that shares
 * its predecessor's costs none), and how many maps, holding how many items, are kept now.
 */
export function itemIndexStats() {
  return { builds, maps: kept.size, items: keptItems };
}

function indexFor(doc) {
  if (!indexing) return null;
  let idx = indexes.get(doc);
  if (idx === undefined || (idx !== null && idx.core.map === null)) {
    builds++;
    idx = buildIndex(doc);
    indexes.set(doc, idx);
  } else if (idx !== null) touch(idx.core);
  return idx;
}

/** The place of an id in an index, or undefined. */
function placeOf(idx, id) {
  const p = idx.core.map.get(id);
  if (p !== undefined) return p;
  for (const m of idx.extra) {
    const q = m.get(id);
    if (q !== undefined) return q;
  }
  return undefined;
}

const MAX_EXTRA = 16;

/**
 * True when the item y stands where the item x stood: same id, same kind, and for a group the same ids below it in the same places.
 * (How much else differs does not matter to the index.)
 */
function samePlace(x, y) {
  if (x === y) return true;
  if (!Object.isFrozen(y) || x.id !== y.id || x.type !== y.type) return false;
  return x.type !== 'group' || sameItems(x.items, y.items);
}

/** True when `a` and `b` (both frozen) hold the same ids in the same places, however much their items differ otherwise. */
function sameItems(a, b) {
  if (a === b) return true;
  if (a.length !== b.length || !Object.isFrozen(b)) return false;
  for (let i = 0; i < a.length; i++) if (!samePlace(a[i], b[i])) return false;
  return true;
}

/**
 * Tells the index that document `to` came from document `from`. When every item is still in the same place under the same id (a
 * move, a restyle, an edit of the points of a path: most edits) the two documents share one index and `to` costs nothing to look
 * things up in; when that is so but for items added at the end of layers (drawing a shape), `to` gets the index of `from` plus
 * the new items. Anything else is left alone: `to` builds its own index the first time it is asked. Call it for every document a
 * session creates; it is cheap (one pointer comparison per item of each layer that changed).
 */
export function shareIndex(from, to) {
  if (!indexing || from === to || indexes.has(to)) return;
  const idx = indexes.get(from);
  if (!idx || idx.core.map === null || !Object.isFrozen(to) || !Array.isArray(to.layers) || !Object.isFrozen(to.layers)) return;
  if (to.layers.length !== from.layers.length) return;
  let added = null; // places of the new items
  for (let l = 0; l < to.layers.length; l++) {
    const x = from.layers[l];
    const y = to.layers[l];
    if (x === y) continue;
    if (!Object.isFrozen(y) || x.id !== y.id || y.items.length < x.items.length || !Object.isFrozen(y.items)) return;
    for (let i = 0; i < x.items.length; i++) if (!samePlace(x.items[i], y.items[i])) return;
    if (y.items.length > x.items.length) {
      added = added || new Map();
      if (!walkPlaces(y.items, l, null, x.items.length, added)) return;
    }
  }
  if (added === null) indexes.set(to, idx);
  else if (idx.extra.length < MAX_EXTRA) indexes.set(to, { core: idx.core, extra: [...idx.extra, added] });
  // else: one more level would make lookups slow; `to` builds a flat index when it is asked
}

/** The object behind a draft (a draft is not the object it stands for), or the value itself. */
const origin = (x) => (isDraft(x) ? original(x) : x);

/** { item, parent, layer, index, chain } for a place in a document that is not a draft. */
function follow(doc, p) {
  const layer = doc.layers[p.l];
  let items = layer.items;
  let parent = null;
  const chain = [];
  if (p.up) {
    const ups = [];
    for (let u = p.up; u; u = u.up) ups.push(u);
    for (let k = ups.length - 1; k >= 0; k--) {
      parent = items[ups[k].i];
      chain.push(parent);
      items = parent.items;
    }
  }
  return { item: items[p.i], parent, layer, index: p.i, chain };
}

/**
 * The same for a draft of the document `base` the index was made for: walk down the draft along the place the index gives and check
 * at every step that what stands there is the object the base has there (a draft of it, changed or not). If so, the item is where
 * the index says, and (ids being unique) it is the one a walk would find. If a command has moved things so that this does not hold,
 * undefined: the caller walks.
 */
function followInDraft(draft, base, p, id) {
  const ups = [];
  for (let u = p.up; u; u = u.up) ups.push(u);
  const baseLayer = base.layers[p.l];
  const layer = draft.layers[p.l];
  if (origin(layer) !== baseLayer) return undefined;
  let items = layer.items;
  let baseItems = baseLayer.items;
  let parent = null;
  const chain = [];
  for (let k = ups.length - 1; k >= 0; k--) {
    const g = items[ups[k].i];
    const bg = baseItems[ups[k].i];
    if (origin(g) !== bg) return undefined;
    parent = g;
    chain.push(g);
    items = g.items;
    baseItems = bg.items;
  }
  const item = items[p.i];
  if (origin(item) !== baseItems[p.i] || item.id !== id) return undefined;
  return { item, parent, layer, index: p.i, chain };
}

/**
 * { found, place } for an id: found is { item, parent, layer, index, chain } or null when the document has no such item; undefined
 * (the whole answer) when the index cannot say (a document that can still change, or a draft that was changed too much).
 */
function locate(doc, id) {
  const draft = isDraft(doc);
  const base = draft ? original(doc) : doc;
  const idx = indexFor(base);
  if (idx === null) return undefined;
  const p = placeOf(idx, id);
  if (p === undefined) return draft ? undefined : null; // a draft may hold what the command has just made
  if (!draft) return { found: follow(doc, p), place: p };
  const found = followInDraft(doc, base, p, id);
  return found === undefined ? undefined : { found, place: p };
}

/**
 * Finds an item by id anywhere in the document: { item, parent, layer, index, chain } or null.
 * parent = the group holding it (null when it sits directly in a layer); index = its place in that container's items;
 * chain = the groups from the outermost down to parent (empty when parent is null).
 */
export function findItem(doc, id) {
  const r = locate(doc, id);
  if (r === undefined) return findByWalking(doc, id);
  return r === null ? null : r.found;
}

function findByWalking(doc, id) {
  for (const layer of doc.layers) {
    const hit = findIn(layer.items, id, null, layer, []);
    if (hit) return hit;
  }
  return null;
}

function findIn(items, id, parent, layer, chain) {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.id === id) return { item, parent, layer, index: i, chain };
    if (item.type === 'group') {
      const hit = findIn(item.items, id, item, layer, [...chain, item]);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Where an item stands in paint order, as a key for comparePaintKeys: the layer number and then the position in each container down
 * to the item (so a group comes before what is in it). null when the id is not in the document; undefined when the index cannot
 * say (ask walkItems then).
 */
export function paintKey(doc, id) {
  const r = locate(doc, id);
  if (r === undefined || r === null) return r;
  const key = [r.place.i];
  for (let u = r.place.up; u; u = u.up) key.push(u.i);
  key.push(r.place.l);
  return key.reverse();
}

/** Negative when key a is earlier in paint order than key b, positive when later, 0 for the same place. */
export function comparePaintKeys(a, b) {
  const n = Math.min(a.length, b.length);
  for (let k = 0; k < n; k++) if (a[k] !== b[k]) return a[k] - b[k];
  return a.length - b.length;
}

/**
 * A function id -> item (undefined when there is none) for a document: from the index when the document has one, else from a map
 * built the first time it is asked.
 */
export function itemLookup(doc) {
  if (indexFor(doc) !== null) {
    return (id) => {
      const r = locate(doc, id);
      return r ? r.found.item : undefined;
    };
  }
  let byId = null;
  return (id) => {
    if (byId === null) {
      byId = new Map();
      const visit = (list) => {
        for (const it of list) {
          byId.set(it.id, it);
          if (it.type === 'group') visit(it.items);
        }
      };
      for (const layer of doc.layers) visit(layer.items);
    }
    return byId.get(id);
  };
}

/** { layer, index } for a layer id, or null. */
export function findLayer(doc, id) {
  const index = doc.layers.findIndex((l) => l.id === id);
  return index < 0 ? null : { layer: doc.layers[index], index };
}

/** { artboard, index } for an artboard id, or null. */
export function findArtboard(doc, id) {
  const index = doc.artboards.findIndex((a) => a.id === id);
  return index < 0 ? null : { artboard: doc.artboards[index], index };
}

/** The guide with this id in `doc.guides` (a document written before guides has none): { guide, index } or null. */
export function findGuide(doc, id) {
  const list = Array.isArray(doc.guides) ? doc.guides : [];
  const index = list.findIndex((g) => g && g.id === id);
  return index < 0 ? null : { guide: list[index], index };
}

/**
 * Calls fn(item, parent, depth, layer) for every item in paint order (layers bottom to top, items in order, a group
 * before its children). parent is the holding group or null; depth is 0 for items directly in a layer.
 * fn may return false to stop the whole walk, or 'skip' to skip the children of this group.
 */
export function walkItems(doc, fn) {
  let stop = false;
  const visit = (items, parent, depth, layer) => {
    for (let i = 0; i < items.length && !stop; i++) {
      const item = items[i];
      const r = fn(item, parent, depth, layer);
      if (r === false) {
        stop = true;
        return;
      }
      if (item.type === 'group' && r !== 'skip') visit(item.items, item, depth + 1, layer);
    }
  };
  for (const layer of doc.layers) {
    if (stop) break;
    visit(layer.items, null, 0, layer);
  }
}

/**
 * `ids` without any id whose ancestor group is also listed (and without ids that are not in the document, and repeats),
 * keeping the order given: what a transform must act on so nothing moves twice.
 */
export function topLevelIds(doc, ids) {
  const wanted = new Set(ids);
  const out = [];
  const seen = new Set();
  let indexed = true;
  for (const id of ids) {
    if (seen.has(id)) continue;
    const r = locate(doc, id);
    if (r === undefined) {
      indexed = false;
      break;
    }
    if (r === null) continue;
    seen.add(id);
    if (!r.found.chain.some((g) => wanted.has(g.id))) out.push(id);
  }
  return indexed ? out : topLevelIdsByWalking(doc, ids, wanted);
}

function topLevelIdsByWalking(doc, ids, wanted) {
  const parentOf = new Map();
  walkItems(doc, (item, parent) => {
    parentOf.set(item.id, parent ? parent.id : null);
  });
  const out = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id) || !parentOf.has(id)) continue;
    seen.add(id);
    let p = parentOf.get(id);
    let covered = false;
    while (p !== null && p !== undefined) {
      if (wanted.has(p)) {
        covered = true;
        break;
      }
      p = parentOf.get(p);
    }
    if (!covered) out.push(id);
  }
  return out;
}

/**
 * Effective state of an item: { hidden, locked } is true when the item itself, any group around it, or its layer is
 * hidden / locked. null when the id is not in the document.
 */
export function effectiveFlags(doc, id) {
  const f = findItem(doc, id);
  if (!f) return null;
  const chain = [...f.chain, f.item];
  return {
    hidden: f.layer.visible === false || chain.some((x) => x.hidden === true),
    locked: f.layer.locked === true || chain.some((x) => x.locked === true),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// bounds

const unionBox = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

/**
 * Geometry bounds [minx, miny, maxx, maxy] in inches (no stroke width, no handles): a path = its outline; a group = the
 * union of its visible children. null when there is nothing.
 */
export function itemBounds(item) {
  if (item.type === 'group') {
    let b = null;
    for (const c of item.items) if (!c.hidden) b = unionBox(b, itemBounds(c));
    return b;
  }
  return pathBounds(item);
}

/** The largest miter tip length, in half widths, over the corners of the item's subpaths, capped by the miter limit. */
function maxMiterFactor(item, limit) {
  let worst = 1;
  for (const sp of item.subpaths) {
    const n = sp.segs.length;
    if (n === 0) continue;
    const starts = [sp.start, ...sp.segs.map((s) => s.p)];
    const corner = (inSeg, inStart, outSeg, outStart) => {
      const a = segTangentDir(inStart, inSeg, 1);
      const b = segTangentDir(outStart, outSeg, 0);
      if (Math.hypot(a[0], a[1]) < 0.5 || Math.hypot(b[0], b[1]) < 0.5) return; // a segment with no length has no direction
      const cosTurn = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]));
      const half = Math.acos(cosTurn) / 2; // half the turning angle
      const c = Math.cos(half);
      const ratio = c > 1e-9 ? 1 / c : Infinity;
      worst = Math.max(worst, Math.min(limit, ratio));
    };
    for (let i = 0; i + 1 < n; i++) corner(sp.segs[i], starts[i], sp.segs[i + 1], starts[i + 1]);
    if (sp.closed) corner(sp.segs[n - 1], starts[n - 1], sp.segs[0], starts[0]);
  }
  return worst;
}

/**
 * Bounds including the stroke, for selection boxes: the geometry bounds grown by half the stroke width, times the miter
 * tip length at sharp corners (up to the miter limit) for miter joins and sqrt(2) for square caps. Slightly generous
 * rather than tight. A group = the union of its visible children. null when there is nothing.
 */
export function visualBounds(item) {
  if (item.type === 'group') {
    let b = null;
    for (const c of item.items) if (!c.hidden) b = unionBox(b, visualBounds(c));
    return b;
  }
  const g = itemBounds(item);
  const stroke = item.style && item.style.stroke;
  if (!g || !stroke || !(stroke.width > 0)) return g;
  let factor = 1;
  if (stroke.join === 'miter') factor = Math.max(factor, maxMiterFactor(item, stroke.miter || 10));
  if (stroke.cap === 'square' && item.subpaths.some((sp) => !sp.closed)) factor = Math.max(factor, Math.SQRT2);
  const grow = (stroke.width / 2) * factor;
  return [g[0] - grow, g[1] - grow, g[2] + grow, g[3] + grow];
}

// ---------------------------------------------------------------------------------------------------------------
// transforming

/**
 * The item after the affine transform m: a new item with the same ids. A live shape follows the transform when it can
 * (its parameters change and the geometry is regenerated); otherwise the shape is dropped and the outline is transformed
 * (arcs stay arcs under similarities, become cubics otherwise). A rounded rectangle that is resized stays a live rectangle with
 * the same corner radius, unless scaleCorners (default FALSE) lets the radius scale with it (core/doc/shapes.js transformShape).
 * Only with scaleStrokes (default FALSE: a resized part keeps its line weight) do stroke widths and dashes scale by sqrt(|det m|).
 * Groups transform every child.
 */
export function transformItem(item, m, { scaleStrokes = false, scaleCorners = false } = {}) {
  if (item.type === 'group') {
    const g = cloneJson({ ...item, items: [] });
    g.items = item.items.map((c) => transformItem(c, m, { scaleStrokes, scaleCorners }));
    return g;
  }
  const out = cloneJson({ ...item, subpaths: [], shape: null });
  const shape = item.shape ? transformShape(item.shape, m, { scaleCorners }) : null;
  if (shape) {
    out.shape = shape;
    out.subpaths = shapeSubpaths(shape);
  } else {
    out.subpaths = item.subpaths.map((sp) => (isIdentity(m, 0) ? subpathClone(sp) : transformSubpath(sp, m)));
  }
  if (scaleStrokes && !isIdentity(m, 0)) out.style = scaleStyle(out.style, meanScale(m));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// validation

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPt = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);

/** Plain-words problems with one subpath (empty list when fine); `where` prefixes each message. */
export function subpathProblems(sp, where = 'Subpath') {
  const out = [];
  if (!sp || typeof sp !== 'object') return [`${where} is missing`];
  if (typeof sp.closed !== 'boolean') out.push(`${where}: closed must be true or false`);
  if (!isPt(sp.start)) out.push(`${where}: the start point is not a pair of numbers`);
  if (!Array.isArray(sp.segs)) return [...out, `${where}: segs must be a list`];
  sp.segs.forEach((s, i) => {
    const w = `${where}, segment ${i}`;
    if (!s || typeof s !== 'object') return out.push(`${w} is missing`);
    if (s.k === 'L') {
      if (!isPt(s.p)) out.push(`${w}: end point is not a pair of numbers`);
    } else if (s.k === 'A') {
      if (!isPt(s.p)) out.push(`${w}: end point is not a pair of numbers`);
      if (!isNum(s.b) || Math.abs(s.b) < 1e-12) out.push(`${w}: an arc needs a bulge that is not zero (use a line)`);
    } else if (s.k === 'C') {
      for (const f of ['c1', 'c2', 'p']) if (!isPt(s[f])) out.push(`${w}: ${f} is not a pair of numbers`);
    } else out.push(`${w}: kind "${String(s.k)}" is not L, A or C`);
    return undefined;
  });
  if (sp.closed === true) {
    if (!sp.segs.length) out.push(`${where}: a closed subpath needs at least one segment`);
    else {
      const last = sp.segs[sp.segs.length - 1];
      if (isPt(last.p) && isPt(sp.start) && (last.p[0] !== sp.start[0] || last.p[1] !== sp.start[1])) out.push(`${where}: a closed subpath must end exactly at its start point`);
    }
    if (sp.head !== undefined || sp.tail !== undefined) out.push(`${where}: only an open subpath can have head / tail handles`);
  }
  for (const f of ['head', 'tail']) if (sp[f] !== undefined && !isPt(sp[f])) out.push(`${where}: ${f} is not a pair of numbers`);
  return out;
}

const sameGeometry = (a, b, eps) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.closed !== y.closed || x.segs.length !== y.segs.length) return false;
    if (Math.abs(x.start[0] - y.start[0]) > eps || Math.abs(x.start[1] - y.start[1]) > eps) return false;
    for (let j = 0; j < x.segs.length; j++) {
      const s = x.segs[j];
      const t = y.segs[j];
      if (s.k !== t.k) return false;
      for (const f of ['p', 'c1', 'c2']) {
        if (s[f] && (Math.abs(s[f][0] - t[f][0]) > eps || Math.abs(s[f][1] - t[f][1]) > eps)) return false;
      }
      if (s.k === 'A' && Math.abs(s.b - t.b) > eps) return false;
    }
  }
  return true;
};

/**
 * Appends the plain-words problems of one item (a path, or a group and everything in it) to `out`. checkId(id, what), when
 * given, is called for the id of every item (validateDoc uses it for uniqueness and the counter).
 */
function collectItemProblems(item, where, out, checkId) {
  if (!item || typeof item !== 'object') return out.push(`${where} is missing`);
  if (checkId) checkId(item.id, where);
  const w = `${where} ${item.id || ''}`.trim();
  if (typeof item.name !== 'string') out.push(`${w}: name must be text`);
  if (typeof item.hidden !== 'boolean' || typeof item.locked !== 'boolean') out.push(`${w}: hidden and locked must be true or false`);
  if (item.type === 'group') {
    if (!Array.isArray(item.items)) return out.push(`${w}: a group needs a list of items`);
    item.items.forEach((c) => collectItemProblems(c, 'Item', out, checkId));
  } else if (item.type === 'path') {
    if (!Array.isArray(item.subpaths)) return out.push(`${w}: subpaths must be a list`);
    item.subpaths.forEach((sp, i) => out.push(...subpathProblems(sp, `${w}, subpath ${i}`)));
    if (item.fillRule !== 'nonzero' && item.fillRule !== 'evenodd') out.push(`${w}: fillRule must be nonzero or evenodd`);
    const sp = styleProblem(item.style);
    if (sp) out.push(`${w}: ${sp}`);
    if (item.shape !== null && item.shape !== undefined) {
      const prob = shapeProblem(item.shape);
      if (prob) out.push(`${w}: ${prob}`);
      else if (item.subpaths.every((s) => subpathProblems(s).length === 0) && !sameGeometry(shapeSubpaths(item.shape), item.subpaths, 1e-7)) {
        out.push(`${w}: the outline does not match its live shape`);
      }
    } else if (item.shape === undefined) out.push(`${w}: shape must be null or a shape`);
  } else out.push(`${w}: type "${String(item.type)}" is not path or group`);
  return undefined;
}

/**
 * Everything wrong with one item (a path, or a group with everything in it) as plain-words messages, empty when fine.
 * Ids are not looked at (a new item may have none yet); the structure, subpaths, style and live shape are.
 */
export function itemProblems(item, where = 'Item') {
  const out = [];
  collectItemProblems(item, where, out, null);
  return out;
}

/** Deep equality of plain JSON (objects, arrays, numbers, strings, booleans, null). Shared references are equal at once. */
export function jsonEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !jsonEqual(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Everything wrong with a document, as a list of plain-words messages (empty = valid): format and version, the id
 * counter, unique ids, artboards, layers, items, subpaths (closed ones end exactly at their start, arcs have a bulge),
 * styles, and live shapes whose stored geometry does not match their parameters.
 */
export function validateDoc(doc) {
  const out = [];
  if (!doc || typeof doc !== 'object') return ['The document is missing'];
  if (doc.format !== DOC_FORMAT) out.push(`format must be "${DOC_FORMAT}"`);
  if (doc.version !== DOC_VERSION) out.push(`version must be ${DOC_VERSION}`);
  if (!Number.isInteger(doc.nextId) || doc.nextId < 1) out.push('nextId must be a whole number, 1 or more');
  const ids = new Set();
  const checkId = (id, what) => {
    if (typeof id !== 'string' || !id) return out.push(`${what} has no id`);
    if (ids.has(id)) return out.push(`The id "${id}" is used twice`);
    ids.add(id);
    const m = /^[A-Za-z]+(\d+)$/.exec(id);
    if (m && Number.isInteger(doc.nextId) && Number(m[1]) >= doc.nextId) out.push(`nextId (${doc.nextId}) is not above the id "${id}"`);
    return undefined;
  };
  if (!Array.isArray(doc.artboards) || !doc.artboards.length) out.push('The document needs at least one artboard');
  else {
    doc.artboards.forEach((ab, i) => {
      const w = `Artboard ${i + 1}`;
      checkId(ab && ab.id, w);
      if (!ab || typeof ab.name !== 'string') out.push(`${w}: name must be text`);
      if (!ab || !isNum(ab.x) || !isNum(ab.y)) out.push(`${w}: x and y must be numbers`);
      if (!ab || !(isNum(ab.w) && ab.w > 0 && isNum(ab.h) && ab.h > 0)) out.push(`${w}: width and height must be above zero`);
    });
  }
  // guides (optional: a document written before guides has none) and the ruler origin (optional; null / missing = the artboard's corner)
  if (doc.guides !== undefined) {
    if (!Array.isArray(doc.guides)) out.push('guides must be a list');
    else {
      doc.guides.forEach((g, i) => {
        const w = `Guide ${i + 1}`;
        checkId(g && g.id, w);
        if (!g || !GUIDE_AXES.includes(g.axis)) out.push(`${w}: axis must be h or v`);
        if (!g || !isNum(g.at)) out.push(`${w}: position must be a number`);
      });
    }
  }
  if (doc.origin !== undefined && doc.origin !== null && !(Array.isArray(doc.origin) && doc.origin.length === 2 && isNum(doc.origin[0]) && isNum(doc.origin[1]))) {
    out.push('origin must be null or a point [x, y] of two numbers');
  }
  const checkItem = (item, where) => collectItemProblems(item, where, out, checkId);
  if (!Array.isArray(doc.layers) || !doc.layers.length) out.push('The document needs at least one layer');
  else {
    doc.layers.forEach((layer, i) => {
      const w = `Layer ${i + 1}`;
      checkId(layer && layer.id, w);
      if (!layer || typeof layer.name !== 'string') out.push(`${w}: name must be text`);
      if (!layer || !/^#[0-9a-f]{6}$/.test(String(layer.color))) out.push(`${w}: color must be #rrggbb`);
      if (!layer || typeof layer.visible !== 'boolean' || typeof layer.locked !== 'boolean') out.push(`${w}: visible and locked must be true or false`);
      if (!layer || !Array.isArray(layer.items)) out.push(`${w}: items must be a list`);
      else layer.items.forEach((it) => checkItem(it, 'Item'));
    });
  }
  return out;
}

