// L2 · path.boolean (Pathfinder: the four shape modes Unite, Minus front, Intersect, Exclude and the six pathfinders Divide, Trim,
// Merge, Crop, Outline, Minus back), path.shapeBuilder (the Shape Builder tool's one command), path.outlineStroke and object.expand
// (Object > Path > Outline Stroke, Object > Expand) and path.offset (Offset Path). The geometry is in src/core/geom/boolean.js,
// pathfinder.js, stroke.js and offset.js. See registry.js for how a command is defined.

import { defineCommand, CommandError } from './registry.js';
import { needParams, needNumber, needChoice, mustBeEditable, resolveIds, inPaintOrder, siblingsOf, removeItem, pathsUnder, selectionOf } from './util.js';
import { findItem, newId, cloneJson, makePath } from '../doc/model.js';
import { BOOLEAN_OPS, BooleanError, booleanOp } from '../geom/boolean.js';
import { JOINS, OffsetError, offsetPath } from '../geom/offset.js';
import {
  PATHFINDER_OPS, regionOfInput, regionMinus, regionUnion, dividePieces, trimPieces, cropPieces, mergeLikePieces, outlinePieces, faceIndexAt,
  facesTouchedByPath, facesTouchedByRect,
} from '../geom/pathfinder.js';
import { StrokeError, strokeOutline } from '../geom/stroke.js';

const BOOLEAN_LABELS = {
  unite: 'Unite', minusFront: 'Minus front', intersect: 'Intersect', exclude: 'Exclude',
  divide: 'Divide', trim: 'Trim', merge: 'Merge', crop: 'Crop', outline: 'Outline', minusBack: 'Minus back',
};
const ALL_OPS = [...BOOLEAN_OPS, ...PATHFINDER_OPS];

/** The geometry modules speak in plain words through their own error classes; a command refuses with the same words. */
function plainly(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof BooleanError || e instanceof OffsetError || e instanceof StrokeError) throw new CommandError(e.message);
    throw e;
  }
}

/** How many paths the ids stand for in a document (a group counts the paths inside it): menus enable Pathfinder from two. */
function pathCount(doc, params, sel) {
  const ids = params && Array.isArray(params.ids) ? params.ids : sel.items;
  const seen = new Set();
  for (const id of ids) {
    const f = typeof id === 'string' ? findItem(doc, id) : null;
    if (f) for (const path of pathsUnder(f.item)) seen.add(path.id);
  }
  return seen.size;
}

/** Every path under the ids (a group stands for the paths inside it, a compound path is one path), checked editable, once each. */
function targetPaths(draft, ids) {
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    for (const path of pathsUnder(findItem(draft, id).item)) {
      if (seen.has(path.id)) continue;
      seen.add(path.id);
      mustBeEditable(draft, path.id);
      out.push(path);
    }
  }
  return out;
}

defineCommand({
  id: 'path.boolean',
  label: 'Pathfinder',
  enabled: (doc, sel, params) => pathCount(doc, params, sel) >= 2,
  describe: (params) => BOOLEAN_LABELS[params && params.op],
  run(draft, params, ctx) {
    const p = needParams(params);
    const op = needChoice(p.op, ALL_OPS, 'op');
    const ids = resolveIds(draft, p, ctx);
    const paths = inPaintOrder(draft, targetPaths(draft, ids).map((x) => x.id)).map((id) => findItem(draft, id));
    if (paths.length < 2) throw new CommandError('Pick at least two shapes to combine');
    const back = paths[0];
    const top = paths[paths.length - 1];
    if (PATHFINDER_OPS.includes(op)) return plainly(() => runPathfinder(draft, op, paths));
    let loops;
    try {
      loops = booleanOp(op, paths.map((f) => ({ subpaths: f.item.subpaths, fillRule: f.item.fillRule })));
    } catch (e) {
      if (e instanceof BooleanError) throw new CommandError(e.message);
      throw e;
    }
    if (!loops.length) throw new CommandError(op === 'intersect' ? 'The shapes do not overlap' : 'Nothing would be left');
    // the result looks like the topmost shape and sits where it was; minus front keeps the backmost one's look and place
    const source = op === 'minusFront' ? back : top;
    const result = cloneJson(source.item);
    result.id = newId(draft, 'p');
    result.subpaths = loops;
    result.fillRule = 'nonzero';
    result.shape = null;
    siblingsOf(source)[source.index] = result;
    for (const f of paths) if (f !== source) removeItem(draft, f.item.id, new Set([result.id]));
    return { selection: selectionOf([result.id]) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Offset Path

defineCommand({
  id: 'path.offset',
  label: 'Offset path',
  enabled: (doc, sel, params) => pathCount(doc, params, sel) >= 1,
  run(draft, params, ctx) {
    const p = needParams(params);
    const d = needNumber(p.d, 'd');
    if (d === 0) throw new CommandError('An offset of zero changes nothing. Give a distance above zero to grow the shape, or below zero to shrink it');
    const join = p.join === undefined ? 'round' : needChoice(p.join, JOINS, 'join');
    const miter = p.miter === undefined ? 4 : needNumber(p.miter, 'miter');
    if (miter < 1) throw new CommandError('The miter limit must be 1 or more');
    const ids = resolveIds(draft, p, ctx);
    const paths = inPaintOrder(draft, targetPaths(draft, ids).map((x) => x.id));
    if (!paths.length) throw new CommandError('There is no path to offset');
    const made = [];
    for (const id of paths) {
      const f = findItem(draft, id);
      const original = cloneJson(f.item); // plain data: the geometry reads it a great deal
      let loops;
      try {
        loops = offsetPath(original, d, { join, miter });
      } catch (e) {
        if (e instanceof OffsetError || e instanceof RangeError) throw new CommandError(e.message);
        throw e;
      }
      if (!loops.length) continue; // it shrank to nothing: the others may still have a result
      const result = original;
      result.id = newId(draft, 'p');
      result.subpaths = loops;
      result.fillRule = 'nonzero';
      result.shape = null;
      siblingsOf(f).splice(f.index + 1, 0, result); // directly above the original, in the same layer or group
      made.push(result.id);
    }
    if (!made.length) throw new CommandError(d < 0 ? 'Nothing would be left of the shape at that distance' : 'There is nothing to offset');
    return { selection: selectionOf(made) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Pathfinder: Divide, Trim, Merge, Crop, Outline, Minus Back

/** The width of the lines Outline draws: a hairline (a quarter of a point), in inches. */
const HAIRLINE = 0.25 / 72;

const fillKey = (style) => (style.fill ? `${style.fill.color}@${style.fill.opacity}/${style.opacity}` : null);

/** The look a piece keeps after Trim, Merge or Crop: its fill, no stroke (a shape with no fill keeps its stroke, or it would vanish). */
function withoutStroke(style) {
  const s = cloneJson(style);
  if (s.fill) s.stroke = null;
  return s;
}

/**
 * The six pathfinders. `paths` are the findItem results of the shapes, back to front. The pieces take the place of the topmost shape;
 * the other shapes go. Divide and Outline come out grouped, the others as separate paths (all selected).
 */
function runPathfinder(draft, op, paths) {
  const top = paths[paths.length - 1];
  const inputs = paths.map((f) => ({ subpaths: f.item.subpaths, fillRule: f.item.fillRule }));
  const made = []; // { loops, style } for a path, or { group: true } handled below
  let grouped = false;
  const add = (loops, style, name = '') => made.push({ id: newId(draft, 'p'), loops, style, name });
  if (op === 'minusBack') {
    const loops = booleanOp('minusFront', [top, ...paths.slice(0, -1)].map((f) => ({ subpaths: f.item.subpaths, fillRule: f.item.fillRule })));
    if (!loops.length) throw new CommandError('Nothing would be left');
    add(loops, cloneJson(top.item.style), top.item.name);
  } else if (op === 'outline') {
    grouped = true;
    for (const piece of outlinePieces(inputs)) {
      const style = paths[piece.index].item.style;
      const color = style.fill ? style.fill.color : style.stroke ? style.stroke.color : '#000000';
      const opacity = style.fill ? style.fill.opacity : style.stroke ? style.stroke.opacity : 1;
      add([piece.subpath], { fill: null, stroke: { color, opacity, width: HAIRLINE, cap: 'butt', join: 'miter', miter: 10, dash: null }, opacity: style.opacity });
    }
  } else {
    const regions = inputs.map(regionOfInput);
    if (op === 'divide') {
      grouped = true;
      for (const face of dividePieces(regions)) add(face.loops, cloneJson(paths[face.members[face.members.length - 1]].item.style));
    } else if (op === 'trim') {
      trimPieces(regions).forEach((loops, i) => loops.length && add(loops, withoutStroke(paths[i].item.style)));
    } else if (op === 'crop') {
      cropPieces(regions).forEach((loops, i) => loops.length && add(loops, withoutStroke(paths[i].item.style)));
      if (!made.length) throw new CommandError('The top shape does not overlap anything');
    } else {
      const trimmed = trimPieces(regions);
      const merged = mergeLikePieces(trimmed.map((loops, i) => ({ loops, key: fillKey(paths[i].item.style) })));
      for (const m of merged) add(m.loops, withoutStroke(paths[Math.max(...m.from)].item.style));
    }
  }
  if (!made.length) throw new CommandError('Nothing would be left');
  const items = made.map((m) => makePath(m.loops, m.style, { id: m.id, name: m.name }));
  let place = items;
  let selected = items.map((it) => it.id);
  if (grouped) {
    const g = { id: newId(draft, 'g'), type: 'group', name: '', hidden: false, locked: false, items };
    place = [g];
    selected = [g.id];
  }
  siblingsOf(top).splice(top.index, 1, ...place);
  for (const f of paths) if (f !== top) removeItem(draft, f.item.id, new Set(selected));
  return { selection: selectionOf(selected) };
}

// ---------------------------------------------------------------------------------------------------------------
// Shape Builder

/** The points of a gesture: a list of [x, y] (at least one) of finite numbers. */
function gesturePoints(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 20000) throw new CommandError('path must be a list of points [x, y]');
  return raw.map((pt) => {
    if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) throw new CommandError('path must be a list of points [x, y]');
    return [pt[0], pt[1]];
  });
}

defineCommand({
  id: 'path.shapeBuilder',
  label: 'Shape builder',
  enabled: (doc, sel, params) => pathCount(doc, params, sel) >= 1,
  run(draft, params, ctx) {
    const p = needParams(params);
    const mode = needChoice(p.mode, ['merge', 'erase'], 'mode');
    const ids = resolveIds(draft, p, ctx);
    let paths = inPaintOrder(draft, targetPaths(draft, ids).map((x) => x.id)).map((id) => findItem(draft, id));
    if (p.openAsClosed === false) paths = paths.filter((f) => f.item.subpaths.some((sp) => sp.closed));
    if (!paths.length) throw new CommandError('Select the shapes to build with first');
    let rect = null;
    let path = null;
    if (p.rect !== undefined) {
      if (!Array.isArray(p.rect) || p.rect.length !== 4 || !p.rect.every(Number.isFinite)) throw new CommandError('rect must be four numbers [x0, y0, x1, y1]');
      rect = p.rect;
    } else path = gesturePoints(p.path);
    const result = plainly(() => {
      const regions = paths.map((f) => regionOfInput({ subpaths: f.item.subpaths, fillRule: f.item.fillRule }));
      const faces = dividePieces(regions);
      const touched = rect ? facesTouchedByRect(faces, rect) : facesTouchedByPath(faces, path);
      if (!touched.length) throw new CommandError('There is no shape there');
      const picked = touched.map((k) => faces[k]);
      const U = regionUnion(picked.map((fc) => fc.loops));
      const affected = [...new Set(picked.flatMap((fc) => fc.members))].sort((a, b) => a - b);
      // clicking a shape nothing overlaps, whole, would only turn it into a copy of itself
      if (mode === 'merge' && affected.length === 1) {
        const mine = faces.filter((fc) => fc.members.includes(affected[0]));
        if (picked.every((fc) => fc.members.length === 1) && picked.length === mine.length) return null;
      }
      const remains = new Map(affected.map((i) => [i, regionMinus(regions[i], [U])]));
      let style = null;
      if (mode === 'merge') {
        const at = (pt) => {
          const k = faceIndexAt(faces, pt);
          return k >= 0 && picked.includes(faces[k]) ? paths[faces[k].members[faces[k].members.length - 1]].item.style : null;
        };
        const probe = rect ? [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2] : null;
        style = (rect ? at(probe) : at(path[0]) || at(path[path.length - 1])) || paths[affected[affected.length - 1]].item.style;
        style = cloneJson(style);
      }
      return { U, affected, remains, style };
    });
    if (!result) return undefined;
    const { U, affected, remains, style } = result;
    const topAffected = paths[affected[affected.length - 1]];
    let made = null;
    if (mode === 'merge') {
      made = makePath(U, style, { id: newId(draft, 'p') });
      siblingsOf(topAffected).splice(topAffected.index + 1, 0, made);
    }
    const gone = [];
    for (const i of affected) {
      const loops = remains.get(i);
      const item = paths[i].item;
      if (!loops.length) gone.push(item.id);
      else {
        item.subpaths = loops;
        item.fillRule = 'nonzero';
        item.shape = null;
      }
    }
    for (const id of gone) removeItem(draft, id, new Set(made ? [made.id] : []));
    const kept = paths.map((f) => f.item.id).filter((id) => !gone.includes(id));
    return { selection: selectionOf(made ? [...kept, made.id] : kept) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Outline Stroke and Expand

/** The stroke of this path, as long as it has a width. */
const strokeOf = (item) => (item.style.stroke && item.style.stroke.width > 0 ? item.style.stroke : null);

/**
 * Replaces one path by the outline of its stroke: a filled path with the stroke's color. A path that also has a fill gives the fill
 * path (without stroke) and the outline, grouped. Returns the id to select, or null when the path has no stroke to outline.
 */
function outlineStrokeOf(draft, f, { plain = false } = {}) {
  const stroke = strokeOf(f.item);
  if (!stroke) return null;
  const item = cloneJson(f.item);
  const loops = strokeOutline(item.subpaths, item.fillRule, stroke);
  if (!loops.length) return null;
  const outline = makePath(loops, { fill: { color: stroke.color, opacity: stroke.opacity }, stroke: null, opacity: item.style.opacity }, { id: newId(draft, 'p'), name: item.name ? `${item.name} outline` : '' });
  const filled = item.style.fill && regionOfInput({ subpaths: item.subpaths, fillRule: item.fillRule }).length > 0;
  if (!filled) {
    siblingsOf(f)[f.index] = outline;
    return outline.id;
  }
  const fillPath = item;
  fillPath.style.stroke = null;
  if (plain) fillPath.shape = null;
  const group = { id: newId(draft, 'g'), type: 'group', name: '', hidden: false, locked: false, items: [fillPath, outline] };
  siblingsOf(f)[f.index] = group;
  return group.id;
}

defineCommand({
  id: 'path.outlineStroke',
  label: 'Outline stroke',
  enabled: (doc, sel, params) => {
    const ids = params && Array.isArray(params.ids) ? params.ids : sel.items;
    return ids.some((id) => {
      const f = typeof id === 'string' ? findItem(doc, id) : null;
      return !!f && pathsUnder(f.item).some((path) => strokeOf(path));
    });
  },
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    const paths = targetPaths(draft, ids).map((x) => x.id);
    const made = [];
    plainly(() => {
      for (const id of inPaintOrder(draft, paths)) {
        const got = outlineStrokeOf(draft, findItem(draft, id));
        if (got) made.push(got);
      }
    });
    if (!made.length) throw new CommandError('None of the selected objects has a stroke to outline');
    return { selection: selectionOf(made) };
  },
});

defineCommand({
  id: 'object.expand',
  label: 'Expand',
  enabled: (doc, sel, params) => {
    const ids = params && Array.isArray(params.ids) ? params.ids : sel.items;
    return ids.some((id) => {
      const f = typeof id === 'string' ? findItem(doc, id) : null;
      return !!f && pathsUnder(f.item).some((path) => path.shape || strokeOf(path));
    });
  },
  run(draft, params, ctx) {
    const p = needParams(params);
    const object = p.object === undefined ? true : p.object === true;
    const stroke = p.stroke === undefined ? true : p.stroke === true;
    if (!object && !stroke) throw new CommandError('Choose what to expand');
    const ids = resolveIds(draft, p, ctx);
    const paths = inPaintOrder(draft, targetPaths(draft, ids).map((x) => x.id));
    const selected = [];
    let n = 0;
    plainly(() => {
      for (const id of paths) {
        const f = findItem(draft, id);
        if (stroke) {
          const got = outlineStrokeOf(draft, f, { plain: object });
          if (got) {
            n++;
            selected.push(got);
            continue;
          }
        }
        if (object && f.item.shape) {
          f.item.shape = null;
          n++;
        }
        selected.push(id);
      }
    });
    if (!n) throw new CommandError(stroke && !object ? 'None of the selected objects has a stroke to expand' : 'There is nothing to expand in the selection');
    return { selection: selectionOf(selected) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Fill rule of compound paths

defineCommand({
  id: 'path.setFillRule',
  label: 'Fill rule',
  enabled: (doc, sel, params) => pathCount(doc, params, sel) >= 1,
  describe: (params) => (params && params.fillRule === 'evenodd' ? 'Even-odd fill rule' : 'Non-zero fill rule'),
  run(draft, params, ctx) {
    const p = needParams(params);
    const fillRule = needChoice(p.fillRule, ['nonzero', 'evenodd'], 'fillRule');
    const ids = resolveIds(draft, p, ctx);
    for (const path of targetPaths(draft, ids)) path.fillRule = fillRule; // a path that has the rule already stays as it is (no step when none changes)
    return undefined;
  },
});
