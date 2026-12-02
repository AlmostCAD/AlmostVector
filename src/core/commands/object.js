// L2 · object.* commands: adding, moving and transforming, style, live shapes, grouping, stacking order, aligning.
// See registry.js for how a command is defined. Each run() works on an immer draft of the document and throws CommandError
// (plain words) when it cannot run.

import { defineCommand, CommandError } from './registry.js';
import {
  needParams, needNumber, needBool, needChoice, needString, needInt, needMatrix, nameOf, mustFind, mustFindPath, mustBeEditable,
  resolveIds, inPaintOrder, containerById, siblingsOf, removeItem, pathsUnder, drawingLayer, selectionOf, completeItem,
} from './util.js';
import * as M from '../geom/mat.js';
import { findItem, newId, cloneItem, cloneJson, transformItem, itemBounds, walkItems, effectiveFlags, topLevelIds, findArtboard } from '../doc/model.js';
import { applyStylePatch, stylePatchProblem } from '../doc/style.js';
import { shapeProblem, normalizeShape, shapeSubpaths } from '../doc/shapes.js';

const noUndefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** The undo text a caller asked for with a `label` param ("Move", "Cut"): what describe() gives, or undefined for the command's own label. */
const labelOf = (p) => (typeof p.label === 'string' && p.label.trim() ? p.label.trim() : undefined);

/** The selection without anchors for the given path ids (their anchor numbers may no longer mean the same thing). */
function withoutAnchors(selection, ids) {
  const anchors = { ...selection.anchors };
  for (const id of ids) delete anchors[id];
  return { items: [...selection.items], anchors };
}

/** Ids of the paths under `oldItem` whose subpaths or segments differ in count from the ones in `newItem` (same structure). */
function reshapedPaths(oldItem, newItem, out = []) {
  if (oldItem.type === 'group') {
    oldItem.items.forEach((c, i) => reshapedPaths(c, newItem.items[i], out));
  } else {
    const a = oldItem.subpaths.map((sp) => sp.segs.length).join(',');
    const b = newItem.subpaths.map((sp) => sp.segs.length).join(',');
    if (a !== b) out.push(oldItem.id);
  }
  return out;
}

/** Applies the matrix to each id (in place, or as copies right above the originals). Returns the new selection. */
function applyMatrix(draft, ids, m, { copy, scaleStrokes, scaleCorners = false }, ctx) {
  const reshaped = [];
  const copies = [];
  for (const id of inPaintOrder(draft, ids)) {
    const f = findItem(draft, id);
    const moved = transformItem(f.item, m, { scaleStrokes, scaleCorners });
    if (copy) {
      const dup = cloneItem(draft, moved);
      siblingsOf(f).splice(f.index + 1, 0, dup);
      copies.push(dup.id);
    } else {
      reshapedPaths(f.item, moved, reshaped);
      siblingsOf(f)[f.index] = moved;
    }
  }
  return copy ? { selection: selectionOf(copies) } : { selection: withoutAnchors(ctx.selection, reshaped) };
}

const hasIds = (doc, sel, params) => (params && Array.isArray(params.ids) ? params.ids : sel.items).length > 0;

// ---------------------------------------------------------------------------------------------------------------

defineCommand({
  id: 'object.add',
  label: 'Add object',
  describe: labelOf,
  run(draft, params, ctx) {
    const p = needParams(params);
    if (!Array.isArray(p.items) || !p.items.length) throw new CommandError('There is nothing to add: items must be a list with at least one item');
    const layer = drawingLayer(draft, p, ctx);
    const complete = p.items.map(completeItem); // all checked before anything changes
    const ids = [];
    for (const item of complete) {
      const fresh = cloneItem(draft, item);
      layer.items.push(fresh);
      ids.push(fresh.id);
    }
    return { selection: selectionOf(ids) };
  },
});

defineCommand({
  id: 'object.transform',
  label: 'Transform',
  enabled: hasIds,
  describe: labelOf,
  run(draft, params, ctx) {
    const p = needParams(params);
    const m = needMatrix(p.m);
    const ids = resolveIds(draft, p, ctx);
    const copy = p.copy === undefined ? false : needBool(p.copy, 'copy');
    const scaleStrokes = p.scaleStrokes === undefined ? ctx.prefs.scaleStrokes : needBool(p.scaleStrokes, 'scaleStrokes');
    const scaleCorners = p.scaleCorners === undefined ? ctx.prefs.scaleCorners : needBool(p.scaleCorners, 'scaleCorners');
    if (!copy && M.isIdentity(m, 0)) return undefined;
    return applyMatrix(draft, ids, m, { copy, scaleStrokes, scaleCorners }, ctx);
  },
});

defineCommand({
  id: 'object.move',
  label: 'Move',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const dx = needNumber(p.dx, 'dx');
    const dy = needNumber(p.dy, 'dy');
    const ids = resolveIds(draft, p, ctx);
    const copy = p.copy === undefined ? false : needBool(p.copy, 'copy');
    if (!copy && dx === 0 && dy === 0) return undefined;
    return applyMatrix(draft, ids, M.translate(dx, dy), { copy, scaleStrokes: false }, ctx);
  },
});

const styleKeys = (patch) => Object.keys(patch || {}).filter((k) => ['fill', 'stroke', 'opacity'].includes(k) && patch[k] !== undefined);

defineCommand({
  id: 'object.setStyle',
  label: 'Change appearance',
  enabled: hasIds,
  describe: (p) => {
    const keys = styleKeys(p.style);
    return keys.length === 1 ? `Change ${keys[0]}` : undefined;
  },
  run(draft, params, ctx) {
    const p = needParams(params);
    const problem = stylePatchProblem(p.style);
    if (problem) throw new CommandError(problem);
    const ids = resolveIds(draft, p, ctx);
    for (const id of ids) {
      for (const path of pathsUnder(findItem(draft, id).item)) path.style = applyStylePatch(path.style, p.style);
    }
    return undefined;
  },
});

defineCommand({
  id: 'object.setShape',
  label: 'Change shape',
  run(draft, params, ctx) {
    const p = needParams(params);
    const f = mustFindPath(draft, p.id);
    mustBeEditable(draft, p.id);
    const item = f.item;
    if (!item.shape) throw new CommandError(`${nameOf(item)} is a plain path, not a live shape`);
    if (!p.shape || typeof p.shape !== 'object' || Array.isArray(p.shape)) throw new CommandError('shape must be an object with the parameters to change');
    const patch = noUndefined(p.shape);
    const merged = patch.kind !== undefined && patch.kind !== item.shape.kind ? patch : { ...cloneJson(item.shape), ...patch };
    const problem = shapeProblem(merged);
    if (problem) throw new CommandError(problem);
    const shape = normalizeShape(merged);
    item.shape = shape;
    item.subpaths = shapeSubpaths(shape);
    return { selection: withoutAnchors(ctx.selection, [p.id]) };
  },
});

defineCommand({
  id: 'object.expandShape',
  label: 'Expand shape',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    let n = 0;
    for (const id of ids) {
      for (const path of pathsUnder(findItem(draft, id).item)) {
        if (path.shape) {
          path.shape = null;
          n++;
        }
      }
    }
    if (!n) throw new CommandError('None of the selected objects is a live shape');
    return undefined;
  },
});

defineCommand({
  id: 'object.group',
  label: 'Group',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = inPaintOrder(draft, resolveIds(draft, p, ctx));
    const topId = ids[ids.length - 1]; // the group takes the place of the topmost item
    const group = { id: newId(draft, 'g'), type: 'group', name: '', hidden: false, locked: false, items: ids.map((id) => cloneJson(findItem(draft, id).item)) };
    const ft = findItem(draft, topId);
    siblingsOf(ft)[ft.index] = group;
    for (const id of ids) if (id !== topId) removeItem(draft, id);
    return { selection: selectionOf([group.id]) };
  },
});

defineCommand({
  id: 'object.ungroup',
  label: 'Ungroup',
  enabled: hasIds,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    if (!ids.some((id) => findItem(draft, id).item.type === 'group')) throw new CommandError('There is no group to release');
    const selected = [];
    for (const id of ids) {
      const f = findItem(draft, id);
      if (f.item.type !== 'group') {
        selected.push(id);
        continue;
      }
      const kids = cloneJson(f.item.items);
      siblingsOf(f).splice(f.index, 1, ...kids);
      for (const k of kids) selected.push(k.id);
    }
    return { selection: selectionOf(selected) };
  },
});

// Delete / Backspace has to be a command to be undoable.
defineCommand({
  id: 'object.delete',
  label: 'Delete',
  enabled: hasIds,
  describe: labelOf,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    for (const id of ids) removeItem(draft, id); // groups left empty go too; the engine drops the ids from the selection
    return undefined;
  },
});

/** New stacking order of `items` when the ones in `chosen` are arranged `to` (a new array). */
function arrangedOrder(items, chosen, to) {
  const isSel = (it) => chosen.has(it.id);
  const out = items.slice();
  if (to === 'front') return [...out.filter((it) => !isSel(it)), ...out.filter(isSel)];
  if (to === 'back') return [...out.filter(isSel), ...out.filter((it) => !isSel(it))];
  if (to === 'forward') {
    for (let i = out.length - 2; i >= 0; i--) if (isSel(out[i]) && !isSel(out[i + 1])) [out[i], out[i + 1]] = [out[i + 1], out[i]];
  } else {
    for (let i = 1; i < out.length; i++) if (isSel(out[i]) && !isSel(out[i - 1])) [out[i], out[i - 1]] = [out[i - 1], out[i]];
  }
  return out;
}

const ARRANGE_LABEL = { front: 'Bring to front', forward: 'Bring forward', backward: 'Send backward', back: 'Send to back' };

defineCommand({
  id: 'object.arrange',
  label: 'Arrange',
  enabled: hasIds,
  describe: (p) => ARRANGE_LABEL[p.to],
  run(draft, params, ctx) {
    const p = needParams(params);
    const to = needChoice(p.to, ['front', 'forward', 'backward', 'back'], 'to');
    const ids = resolveIds(draft, p, ctx);
    const byContainer = new Map(); // container object -> chosen ids
    for (const id of ids) {
      const f = findItem(draft, id);
      const box = f.parent || f.layer;
      if (!byContainer.has(box.id)) byContainer.set(box.id, { box, chosen: new Set() });
      byContainer.get(box.id).chosen.add(id);
    }
    for (const { box, chosen } of byContainer.values()) {
      const before = box.items.map((it) => it.id);
      const order = arrangedOrder([...box.items], chosen, to);
      if (order.every((it, i) => it.id === before[i])) continue;
      const taken = box.items.splice(0, box.items.length);
      const byId = new Map(taken.map((it) => [it.id, it]));
      for (const it of order) box.items.push(byId.get(it.id));
    }
    return undefined;
  },
});

defineCommand({
  id: 'object.setProps',
  label: 'Change properties',
  describe: (p) => {
    const keys = ['name', 'hidden', 'locked'].filter((k) => p[k] !== undefined);
    if (keys.length !== 1) return undefined;
    if (keys[0] === 'name') return 'Rename';
    if (keys[0] === 'hidden') return p.hidden ? 'Hide' : 'Show';
    return p.locked ? 'Lock' : 'Unlock';
  },
  run(draft, params, ctx) {
    const p = needParams(params);
    // one object (`id`), or a list (`ids`: Object > Lock and Hide on a selection are ONE undo step)
    let found;
    if (p.ids !== undefined) {
      if (p.id !== undefined) throw new CommandError('Give either id or ids, not both');
      if (!Array.isArray(p.ids) || !p.ids.length || !p.ids.every((x) => typeof x === 'string')) throw new CommandError('ids must be a list of ids, at least one');
      if (p.name !== undefined) throw new CommandError('A name can only be given to one object at a time: use id');
      found = [...new Set(p.ids)].map((id) => mustFind(draft, id));
    } else found = [mustFind(draft, p.id)];
    const patch = {};
    if (p.name !== undefined) patch.name = needString(p.name, 'name');
    if (p.hidden !== undefined) patch.hidden = needBool(p.hidden, 'hidden');
    if (p.locked !== undefined) patch.locked = needBool(p.locked, 'locked');
    if (!Object.keys(patch).length) throw new CommandError('Say what to change: name, hidden or locked');
    for (const f of found) Object.assign(f.item, patch);
    if (patch.hidden === true || patch.locked === true) {
      const gone = new Set();
      walkItems({ layers: [{ items: found.map((f) => f.item) }] }, (it) => {
        gone.add(it.id);
      });
      return { selection: { items: ctx.selection.items.filter((id) => !gone.has(id)), anchors: Object.fromEntries(Object.entries(ctx.selection.anchors).filter(([id]) => !gone.has(id))) } };
    }
    return undefined;
  },
});

defineCommand({
  id: 'object.unlockAll',
  label: 'Unlock all',
  run(draft) {
    walkItems(draft, (item) => {
      if (item.locked) item.locked = false;
    });
    return undefined;
  },
});

defineCommand({
  id: 'object.showAll',
  label: 'Show all',
  run(draft) {
    const shown = [];
    walkItems(draft, (item) => {
      if (item.hidden) {
        item.hidden = false;
        shown.push(item.id);
      }
    });
    if (!shown.length) return undefined;
    const visible = topLevelIds(draft, shown).filter((id) => {
      const f = effectiveFlags(draft, id);
      return !f.hidden && !f.locked;
    });
    return { selection: selectionOf(visible) };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// align and distribute

const H_MODES = ['left', 'hcenter', 'right'];
const V_MODES = ['top', 'vcenter', 'bottom'];
const ALIGN_LABEL = { left: 'Align left', hcenter: 'Align horizontal centers', right: 'Align right', top: 'Align top', vcenter: 'Align vertical centers', bottom: 'Align bottom' };

const union = (a, b) => (!a ? b : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

/** The ids with their geometry bounds (items without any are left out): [{ id, box }]. */
function boxesOf(draft, ids) {
  const out = [];
  for (const id of ids) {
    const box = itemBounds(findItem(draft, id).item);
    if (box) out.push({ id, box });
  }
  return out;
}

/** Moves a top-level item by (dx, dy) in place. */
function shiftItem(draft, id, dx, dy) {
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) return;
  const f = findItem(draft, id);
  siblingsOf(f)[f.index] = transformItem(f.item, M.translate(dx, dy), { scaleStrokes: false });
}

/** The rectangle everything is measured against: the selection's bounds, an artboard, or the key object's bounds. */
function referenceBox(draft, p, boxes, to) {
  if (to === 'selection') return boxes.reduce((acc, b) => union(acc, b.box), null);
  if (to === 'key') {
    const k = boxes.find((b) => b.id === p.key);
    if (!k) throw new CommandError('The key object must be one of the selected objects');
    return k.box;
  }
  let ab;
  if (p.artboard !== undefined) {
    const f = findArtboard(draft, p.artboard);
    if (!f) throw new CommandError(`There is no artboard with the id "${String(p.artboard)}"`);
    ab = f.artboard;
  } else {
    const u = boxes.reduce((acc, b) => union(acc, b.box), null);
    const cx = (u[0] + u[2]) / 2;
    const cy = (u[1] + u[3]) / 2;
    ab = draft.artboards.find((a) => cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h) || draft.artboards[0];
  }
  return [ab.x, ab.y, ab.x + ab.w, ab.y + ab.h];
}

defineCommand({
  id: 'object.align',
  label: 'Align',
  enabled: (doc, sel, params) => (params && Array.isArray(params.ids) ? params.ids : sel.items).length >= 1,
  describe: (p) => ALIGN_LABEL[p.how],
  run(draft, params, ctx) {
    const p = needParams(params);
    const how = needChoice(p.how, [...H_MODES, ...V_MODES], 'how');
    const to = p.to === undefined ? 'selection' : needChoice(p.to, ['selection', 'artboard', 'key'], 'to');
    const ids = resolveIds(draft, p, ctx);
    const boxes = boxesOf(draft, ids);
    if (!boxes.length) throw new CommandError('The selected objects have no outline to align');
    if (to !== 'artboard' && boxes.length < 2) throw new CommandError('Pick at least two objects to align to each other');
    const ref = referenceBox(draft, p, boxes, to);
    for (const { id, box } of boxes) {
      if (to === 'key' && id === p.key) continue;
      let dx = 0;
      let dy = 0;
      if (how === 'left') dx = ref[0] - box[0];
      else if (how === 'hcenter') dx = (ref[0] + ref[2]) / 2 - (box[0] + box[2]) / 2;
      else if (how === 'right') dx = ref[2] - box[2];
      else if (how === 'top') dy = ref[3] - box[3];
      else if (how === 'vcenter') dy = (ref[1] + ref[3]) / 2 - (box[1] + box[3]) / 2;
      else dy = ref[1] - box[1];
      shiftItem(draft, id, dx, dy);
    }
    return undefined;
  },
});

const DISTRIBUTE_LABEL = {
  left: 'Distribute left edges', hcenter: 'Distribute horizontal centers', right: 'Distribute right edges',
  top: 'Distribute top edges', vcenter: 'Distribute vertical centers', bottom: 'Distribute bottom edges',
  hspace: 'Distribute horizontal spacing', vspace: 'Distribute vertical spacing',
};

defineCommand({
  id: 'object.distribute',
  label: 'Distribute',
  enabled: (doc, sel, params) => (params && Array.isArray(params.ids) ? params.ids : sel.items).length >= 2,
  describe: (p) => DISTRIBUTE_LABEL[p.how],
  run(draft, params, ctx) {
    const p = needParams(params);
    const how = needChoice(p.how, [...H_MODES, ...V_MODES, 'hspace', 'vspace'], 'how');
    const to = p.to === undefined ? 'selection' : needChoice(p.to, ['selection', 'artboard', 'key'], 'to');
    const spacing = how === 'hspace' || how === 'vspace';
    const horizontal = H_MODES.includes(how) || how === 'hspace';
    const gap = p.gap === undefined ? null : needNumber(p.gap, 'gap');
    if (gap !== null && !spacing) throw new CommandError('A gap only applies to spacing (hspace or vspace)');
    if (to === 'key' && (!spacing || gap === null)) throw new CommandError('Distributing to a key object needs hspace or vspace and the gap to leave');
    const ids = resolveIds(draft, p, ctx);
    const boxes = boxesOf(draft, ids);
    const need = spacing && gap !== null ? 2 : 3;
    if (boxes.length < need) throw new CommandError(`Pick at least ${need === 2 ? 'two' : 'three'} objects to distribute`);
    const lo = horizontal ? 0 : 1; // index of the low edge in [minx, miny, maxx, maxy]
    const hi = lo + 2;
    const edge = (b) => (how === 'left' || how === 'bottom' ? b[lo] : how === 'right' || how === 'top' ? b[hi] : (b[lo] + b[hi]) / 2);
    const sorted = [...boxes].sort((a, b) => (spacing ? a.box[lo] + a.box[hi] - (b.box[lo] + b.box[hi]) : edge(a.box) - edge(b.box)));
    const ref = to === 'artboard' ? referenceBox(draft, p, boxes, 'artboard') : null;
    const move = (entry, delta) => (horizontal ? shiftItem(draft, entry.id, delta, 0) : shiftItem(draft, entry.id, 0, delta));
    const n = sorted.length;
    if (!spacing) {
      const first = sorted[0].box;
      const last = sorted[n - 1].box;
      const c0 = to === 'artboard' ? ref[lo] + (edge(first) - first[lo]) : edge(first);
      const c1 = to === 'artboard' ? ref[hi] - (last[hi] - edge(last)) : edge(last);
      sorted.forEach((entry, i) => move(entry, c0 + ((c1 - c0) * i) / (n - 1) - edge(entry.box)));
      return undefined;
    }
    const size = (b) => b[hi] - b[lo];
    if (gap === null) {
      const start = to === 'artboard' ? ref[lo] : sorted[0].box[lo];
      const end = to === 'artboard' ? ref[hi] : sorted[n - 1].box[hi];
      const step = (end - start - sorted.reduce((acc, e) => acc + size(e.box), 0)) / (n - 1);
      let at = start;
      for (const entry of sorted) {
        move(entry, at - entry.box[lo]);
        at += size(entry.box) + step;
      }
      return undefined;
    }
    if (to === 'key') {
      const k = sorted.findIndex((e) => e.id === p.key);
      if (k < 0) throw new CommandError('The key object must be one of the selected objects');
      let at = sorted[k].box[hi] + gap;
      for (let i = k + 1; i < n; i++) {
        move(sorted[i], at - sorted[i].box[lo]);
        at += size(sorted[i].box) + gap;
      }
      at = sorted[k].box[lo] - gap;
      for (let i = k - 1; i >= 0; i--) {
        move(sorted[i], at - size(sorted[i].box) - sorted[i].box[lo]);
        at -= size(sorted[i].box) + gap;
      }
      return undefined;
    }
    let at = to === 'artboard' ? ref[lo] : sorted[0].box[lo];
    for (const entry of sorted) {
      move(entry, at - entry.box[lo]);
      at += size(entry.box) + gap;
    }
    return undefined;
  },
});

defineCommand({
  id: 'object.reorder',
  label: 'Reorder',
  run(draft, params) {
    const p = needParams(params);
    const f = mustFind(draft, p.id);
    const dest = typeof p.parent === 'string' ? containerById(draft, p.parent) : null;
    if (!dest) throw new CommandError(`There is no layer or group with the id "${String(p.parent)}"`);
    const index = needInt(p.index, 'index', 0);
    if (dest.kind === 'group' && f.item.type === 'group' && (dest.node.id === p.id || isInside(f.item, dest.node.id))) throw new CommandError('A group cannot go inside itself');
    const sameBox = (f.parent || f.layer).id === dest.node.id;
    if (sameBox) {
      const arr = siblingsOf(f);
      const [taken] = arr.splice(f.index, 1);
      arr.splice(Math.min(index, arr.length), 0, taken);
      return undefined;
    }
    const taken = removeItem(draft, p.id, new Set([p.parent]));
    const target = containerById(draft, p.parent).node;
    target.items.splice(Math.min(index, target.items.length), 0, taken);
    return undefined;
  },
});

/** Is the group `id` somewhere inside `item` (a group)? */
function isInside(item, id) {
  return item.items.some((c) => c.id === id || (c.type === 'group' && isInside(c, id)));
}
