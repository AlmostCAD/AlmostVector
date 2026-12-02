// L2 · object.transformEach: Object > Transform > Transform Each. Scale, reflect, turn and move every selected object about its OWN
// reference point (the centre of its own box, or a corner or edge middle of it), not about the box around all of them, in ONE undo step.
// The order is scale, reflect, turn, then move. A Random choice in the dialog picks its numbers there and passes plain numbers here,
// so a replay (and Transform Again) does exactly the same thing.

import { defineCommand, CommandError } from './registry.js';
import { needParams, needNumber, needBool, needChoice, resolveIds, inPaintOrder, siblingsOf, selectionOf, isNum } from './util.js';
import * as M from '../geom/mat.js';
import { findItem, cloneItem, transformItem, itemBounds } from '../doc/model.js';

/** The nine reference points as [fraction across from the left, fraction up from the bottom]. */
export const EACH_REFS = Object.freeze({ tl: [0, 1], t: [0.5, 1], tr: [1, 1], l: [0, 0.5], c: [0.5, 0.5], r: [1, 0.5], bl: [0, 0], b: [0.5, 0], br: [1, 0] });

const needPair = (v, what, dflt) => {
  if (v === undefined) return dflt;
  if (!Array.isArray(v) || v.length !== 2 || !v.every(isNum)) throw new CommandError(`${what} must be a pair of numbers`);
  return [v[0], v[1]];
};

/** The matrix that turns one object whose box is `b`: about its own reference point. Pure, so the dialog's preview can ask it too. */
export function eachMatrix(b, { scale, move, rotate, reflectX, reflectY, ref }) {
  const [fx, fy] = EACH_REFS[ref];
  const o = [b[0] + fx * (b[2] - b[0]), b[1] + fy * (b[3] - b[1])];
  return M.compose(
    M.translate(move[0], move[1]),
    M.translate(o[0], o[1]),
    M.rotate(rotate),
    M.scale(reflectX ? -1 : 1, reflectY ? -1 : 1),
    M.scale(scale[0], scale[1]),
    M.translate(-o[0], -o[1]),
  );
}

/** The settings of a call, checked, with their defaults (nothing happens): { scale, move, rotate, reflectX, reflectY, ref, copy }. */
export function eachSettings(p) {
  const scale = needPair(p.scale, 'scale', [1, 1]);
  if (!(scale[0] > 0) || !(scale[1] > 0)) throw new CommandError('A scale must be above zero (use Reflect to flip an object)');
  return {
    scale,
    move: needPair(p.move, 'move', [0, 0]),
    rotate: p.rotate === undefined ? 0 : needNumber(p.rotate, 'rotate'),
    reflectX: p.reflectX === undefined ? false : needBool(p.reflectX, 'reflectX'),
    reflectY: p.reflectY === undefined ? false : needBool(p.reflectY, 'reflectY'),
    ref: p.ref === undefined ? 'c' : needChoice(p.ref, Object.keys(EACH_REFS), 'ref'),
    copy: p.copy === undefined ? false : needBool(p.copy, 'copy'),
  };
}

/**
 * Per-object settings: `random` (optional) is a list, one entry per id in `ids` order, of { scale, move, rotate } that replace the
 * common ones for that object (the dialog's Random choice writes them, so the same numbers replay).
 */
defineCommand({
  id: 'object.transformEach',
  label: 'Transform each',
  enabled: (doc, sel, params) => (params && Array.isArray(params.ids) ? params.ids : sel.items).length > 0,
  describe: (p) => (typeof p.label === 'string' && p.label.trim() ? p.label.trim() : undefined),
  run(draft, params, ctx) {
    const p = needParams(params);
    const s = eachSettings(p);
    const ids = resolveIds(draft, p, ctx);
    const scaleStrokes = p.scaleStrokes === undefined ? ctx.prefs.scaleStrokes : needBool(p.scaleStrokes, 'scaleStrokes');
    const scaleCorners = p.scaleCorners === undefined ? ctx.prefs.scaleCorners : needBool(p.scaleCorners, 'scaleCorners');
    let random = null;
    if (p.random !== undefined) {
      if (!Array.isArray(p.random) || p.random.length !== ids.length) throw new CommandError('random must be a list with one entry for each object');
      random = p.random.map((r) => eachSettings({ ...s, ...r, copy: s.copy }));
    }
    const plain = !random && s.scale[0] === 1 && s.scale[1] === 1 && s.move[0] === 0 && s.move[1] === 0 && s.rotate === 0 && !s.reflectX && !s.reflectY;
    if (plain && !s.copy) return undefined;
    const order = inPaintOrder(draft, ids);
    const copies = [];
    for (const id of order) {
      const f = findItem(draft, id);
      const b = itemBounds(f.item);
      if (!b) continue;
      const mine = random ? random[ids.indexOf(id)] : s;
      const m = eachMatrix(b, mine);
      if (!(Math.abs(M.det(m)) > 1e-12)) throw new CommandError('That transform would flatten the objects to nothing (a scale of zero)');
      const moved = transformItem(f.item, m, { scaleStrokes, scaleCorners });
      if (s.copy) {
        const dup = cloneItem(draft, moved);
        siblingsOf(f).splice(f.index + 1, 0, dup);
        copies.push(dup.id);
      } else siblingsOf(f)[f.index] = moved;
    }
    if (s.copy) return { selection: selectionOf(copies) };
    return undefined;
  },
});
