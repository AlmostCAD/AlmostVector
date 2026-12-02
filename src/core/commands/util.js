// L2 · Helpers shared by the command modules: parameter checks that speak plain words, finding and moving items inside an
// immer draft, and making a complete item out of loose JSON. Nothing here is a command.

import { CommandError } from './registry.js';
import { findItem, findLayer, topLevelIds, walkItems, effectiveFlags, paintKey, comparePaintKeys, makePath, makeGroup, itemProblems, subpathProblems } from '../doc/model.js';
import { stylePatchProblem } from '../doc/style.js';
import { shapeProblem, shapeSubpaths, normalizeShape } from '../doc/shapes.js';

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------------------------------------------------------------------------------------------------------------
// parameter checks (each returns the value, or throws CommandError in plain words)

/** params must be a plain object (undefined counts as {}). */
export function needParams(params) {
  if (params === undefined || params === null) return {};
  if (typeof params !== 'object' || Array.isArray(params)) throw new CommandError('The command parameters must be an object');
  return params;
}

export function needNumber(v, what) {
  if (!isNum(v)) throw new CommandError(`${what} must be a number`);
  return v;
}

export function needPoint(p, what) {
  if (!Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !isNum(p[1])) throw new CommandError(`${what} must be a point [x, y] of two numbers`);
  return [p[0], p[1]];
}

export function needInt(v, what, min = 0, max = Infinity) {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new CommandError(max === Infinity ? `${what} must be a whole number, ${min} or more` : `${what} must be a whole number from ${min} to ${max}`);
  }
  return v;
}

export function needChoice(v, choices, what) {
  if (!choices.includes(v)) throw new CommandError(`${what} must be one of ${choices.join(', ')}`);
  return v;
}

export function needString(v, what) {
  if (typeof v !== 'string') throw new CommandError(`${what} must be text`);
  return v;
}

export function needBool(v, what) {
  if (typeof v !== 'boolean') throw new CommandError(`${what} must be true or false`);
  return v;
}

/** A matrix [a, b, c, d, e, f] of six finite numbers that does not flatten things to a line or a point. */
export function needMatrix(m) {
  if (!Array.isArray(m) || m.length !== 6 || !m.every(isNum)) throw new CommandError('The transform m must be six numbers [a, b, c, d, e, f]');
  if (!(Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-12)) throw new CommandError('That transform would flatten the objects to nothing (a scale of zero)');
  return m.slice();
}

// ---------------------------------------------------------------------------------------------------------------
// finding things

/** A short name for messages: the item's name, else "Path" / "Group" with its id. */
export function nameOf(item) {
  return item.name ? `"${item.name}"` : `${item.type === 'group' ? 'Group' : 'Path'} ${item.id}`;
}

/** { item, parent, layer, index, chain } for an id, or throws "There is no object ...". */
export function mustFind(doc, id, what = 'object') {
  if (typeof id !== 'string') throw new CommandError(`The ${what} id must be text`);
  const f = findItem(doc, id);
  if (!f) throw new CommandError(`There is no ${what} with the id "${id}"`);
  return f;
}

/** The path item with this id (a group is refused in plain words). */
export function mustFindPath(doc, id) {
  const f = mustFind(doc, id, 'path');
  if (f.item.type !== 'path') throw new CommandError(`${nameOf(f.item)} is a group, not a path`);
  return f;
}

/** Throws when the item, a group around it, or its layer is locked or hidden. */
export function mustBeEditable(doc, id) {
  const f = effectiveFlags(doc, id);
  if (!f) throw new CommandError(`There is no object with the id "${id}"`);
  if (f.locked || f.hidden) {
    const item = findItem(doc, id).item;
    throw new CommandError(`${nameOf(item)} is ${f.locked ? 'locked' : 'hidden'}`);
  }
}

/**
 * The ids a command acts on: params[key] (else the selection's items), each checked to exist, repeats dropped; with `top`
 * (default) an item whose group is also listed is dropped (nothing moves twice); with `editable` (default) locked or hidden
 * ones are refused. An empty list is refused ("Nothing is selected") unless allowEmpty.
 */
export function resolveIds(doc, params, ctx, { key = 'ids', top = true, editable = true, allowEmpty = false } = {}) {
  const raw = params[key] === undefined ? ctx.selection.items : params[key];
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) throw new CommandError(`${key} must be a list of ids`);
  const seen = new Set();
  let ids = [];
  for (const id of raw) {
    if (seen.has(id)) continue;
    seen.add(id);
    mustFind(doc, id);
    ids.push(id);
  }
  if (top) ids = topLevelIds(doc, ids);
  if (editable) for (const id of ids) mustBeEditable(doc, id);
  if (!ids.length && !allowEmpty) throw new CommandError('Nothing is selected');
  return ids;
}

/** Map id -> position in paint order over every item of the document. */
export function paintIndex(doc) {
  const m = new Map();
  walkItems(doc, (item) => {
    m.set(item.id, m.size);
  });
  return m;
}

/** The ids sorted bottom to top in paint order. */
export function inPaintOrder(doc, ids) {
  // each id asks the document's index for its place (no walk of the whole document); one the index cannot answer for makes the walk do it
  const keyed = [];
  for (const id of ids) {
    const key = paintKey(doc, id);
    if (!key) {
      const idx = paintIndex(doc);
      return [...ids].sort((a, b) => idx.get(a) - idx.get(b));
    }
    keyed.push({ id, key });
  }
  keyed.sort((a, b) => comparePaintKeys(a.key, b.key));
  return keyed.map((k) => k.id);
}

/** The layer or group object that holds items for a container id, with its kind; null when there is none. */
export function containerById(doc, id) {
  const l = findLayer(doc, id);
  if (l) return { kind: 'layer', node: l.layer };
  const f = findItem(doc, id);
  if (f && f.item.type === 'group') return { kind: 'group', node: f.item, found: f };
  return null;
}

/** The items array that holds the item described by a findItem result. */
export const siblingsOf = (f) => (f.parent || f.layer).items;

/**
 * Takes the item out of the document and returns it. Groups left empty by that are removed too (all the way up), so no
 * empty group is left behind; a group whose id is in `keep` (a Set) is never removed.
 */
export function removeItem(doc, id, keep = null) {
  const f = findItem(doc, id);
  if (!f) throw new CommandError(`There is no object with the id "${id}"`);
  const [taken] = siblingsOf(f).splice(f.index, 1);
  const chain = [...f.chain];
  for (let k = chain.length - 1; k >= 0; k--) {
    const g = chain[k];
    if (g.items.length || (keep && keep.has(g.id))) break;
    const up = findItem(doc, g.id);
    if (!up) break;
    siblingsOf(up).splice(up.index, 1);
  }
  return taken;
}

/** Every path item at or under the item (the item itself for a path), in paint order. */
export function pathsUnder(item, out = []) {
  if (item.type === 'group') for (const c of item.items) pathsUnder(c, out);
  else out.push(item);
  return out;
}

/** A usable (visible, unlocked) layer for new drawing: params.layer, else the active layer. */
export function drawingLayer(doc, params, ctx) {
  const id = params.layer === undefined ? ctx.activeLayer : params.layer;
  const l = typeof id === 'string' ? findLayer(doc, id) : null;
  if (!l) throw new CommandError(`There is no layer with the id "${String(id)}"`);
  if (l.layer.locked) throw new CommandError(`Layer "${l.layer.name}" is locked`);
  if (l.layer.visible === false) throw new CommandError(`Layer "${l.layer.name}" is hidden`);
  return l.layer;
}

/** A selection object. */
export const selectionOf = (items, anchors = {}) => ({ items: [...items], anchors });

// ---------------------------------------------------------------------------------------------------------------
// items from loose JSON

/**
 * A complete item (every field filled in, copies of everything) from the JSON a caller gave: a path needs `subpaths` (or a
 * live `shape` to build them from); name, hidden, locked, fillRule, style and shape take their defaults. Ids are left empty
 * (the command gives fresh ones). Throws CommandError in plain words when something is wrong.
 */
export function completeItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CommandError('An item to add is missing');
  const common = {
    name: typeof raw.name === 'string' ? raw.name : '',
    hidden: raw.hidden === true,
    locked: raw.locked === true,
  };
  if (raw.type === 'group') {
    if (!Array.isArray(raw.items) || !raw.items.length) throw new CommandError('A group needs a list of items, at least one');
    return makeGroup(raw.items.map(completeItem), common);
  }
  if (raw.type !== 'path') throw new CommandError(`An item must be a path or a group, not "${String(raw.type)}"`);
  const shape = raw.shape === undefined || raw.shape === null ? null : raw.shape;
  if (shape) {
    const problem = shapeProblem(shape);
    if (problem) throw new CommandError(problem);
  }
  const subpaths = raw.subpaths === undefined && shape ? shapeSubpaths(shape) : raw.subpaths;
  if (!Array.isArray(subpaths) || !subpaths.length) throw new CommandError('A path needs at least one subpath');
  subpaths.forEach((sp, i) => {
    const problems = subpathProblems(sp, `Subpath ${i + 1}`);
    if (problems.length) throw new CommandError(problems[0]);
    if (!sp.segs.length) throw new CommandError(`Subpath ${i + 1} needs at least one segment`);
  });
  if (raw.style !== undefined) {
    const problem = stylePatchProblem(raw.style);
    if (problem) throw new CommandError(problem);
  }
  if (raw.fillRule !== undefined && raw.fillRule !== 'nonzero' && raw.fillRule !== 'evenodd') throw new CommandError('fillRule must be nonzero or evenodd');
  const item = makePath(subpaths, raw.style, { ...common, fillRule: raw.fillRule || 'nonzero', shape: shape ? normalizeShape(shape) : null });
  const problems = itemProblems(item);
  if (problems.length) throw new CommandError(problems[0]);
  return item;
}
