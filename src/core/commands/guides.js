// L2 · guide.* commands and the ruler origin: guides are lines across the whole drawing (horizontal or vertical) that help place things
// and that things snap to. They are document data (`doc.guides`, absolute inches, Y up), saved in the .jdv and never exported.
// `doc.origin` is the point the rulers, the X / Y fields and the status bar count from (missing = the artboard's corner).
// Whether guides are shown or locked is a view setting of the program, not of the document (src/app/guides.js).

import { defineCommand, CommandError } from './registry.js';
import { needParams, needNumber, needChoice, needPoint, resolveIds, removeItem, selectionOf } from './util.js';
import { GUIDE_AXES, findGuide, findItem, newId, itemBounds } from '../doc/model.js';

const EPS = 1e-9;
const same = (a, b) => Math.abs(a - b) <= EPS;
const guidesOf = (doc) => (Array.isArray(doc.guides) ? doc.guides : []);

/** Adds a guide to the draft unless one is already there; returns its id. */
function addGuide(draft, axis, at) {
  if (!Array.isArray(draft.guides)) draft.guides = [];
  const have = draft.guides.find((g) => g.axis === axis && same(g.at, at));
  if (have) return have.id;
  const id = newId(draft, 'gd');
  draft.guides.push({ id, axis, at });
  return id;
}

const needGuide = (doc, id) => {
  const f = typeof id === 'string' ? findGuide(doc, id) : null;
  if (!f) throw new CommandError(`There is no guide with the id "${String(id)}"`);
  return f;
};

defineCommand({
  id: 'guide.add',
  label: 'Add guide',
  run(draft, params) {
    const p = needParams(params);
    const axis = needChoice(p.axis, GUIDE_AXES, 'axis');
    const at = needNumber(p.at, 'at');
    if (guidesOf(draft).some((g) => g.axis === axis && same(g.at, at))) throw new CommandError('There is a guide there already');
    addGuide(draft, axis, at);
    return undefined;
  },
});

defineCommand({
  id: 'guide.move',
  label: 'Move guide',
  run(draft, params) {
    const p = needParams(params);
    const { guide } = needGuide(draft, p.id);
    const at = needNumber(p.at, 'at');
    if (guidesOf(draft).some((g) => g.id !== guide.id && g.axis === guide.axis && same(g.at, at))) throw new CommandError('There is a guide there already');
    guide.at = at;
    return undefined;
  },
});

defineCommand({
  id: 'guide.delete',
  label: 'Delete guide',
  enabled: (doc) => guidesOf(doc).length > 0,
  run(draft, params) {
    const p = needParams(params);
    const ids = p.ids !== undefined ? p.ids : [p.id];
    if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === 'string')) throw new CommandError('Name the guide to delete');
    for (const id of ids) needGuide(draft, id);
    const gone = new Set(ids);
    draft.guides = draft.guides.filter((g) => !gone.has(g.id));
    return undefined;
  },
});

defineCommand({
  id: 'guide.clear',
  label: 'Clear guides',
  enabled: (doc) => guidesOf(doc).length > 0,
  run(draft) {
    if (!guidesOf(draft).length) throw new CommandError('There are no guides to clear');
    draft.guides = [];
    return undefined;
  },
});

/**
 * Make Guides: each selected object becomes guides and is removed. A straight horizontal or vertical line gives one guide; any other
 * object gives the four lines of its box (left, right, bottom, top). Guides are straight lines only, so a circle's guides are the
 * lines around it, not a circle.
 */
defineCommand({
  id: 'guide.fromObjects',
  label: 'Make guides',
  enabled: (doc, selection) => selection.items.length > 0,
  run(draft, params, ctx) {
    const p = needParams(params);
    const ids = resolveIds(draft, p, ctx);
    const wanted = [];
    for (const id of ids) {
      const item = findItem(draft, id).item;
      const b = itemBounds(item);
      if (!b) continue;
      const [x0, y0, x1, y1] = b;
      const flat = item.type === 'path' && (item.shape?.kind === 'line' || (item.subpaths.length === 1 && !item.subpaths[0].closed && item.subpaths[0].segs.every((s) => s.k === 'L')));
      if (flat && same(y0, y1)) wanted.push(['h', y0]);
      else if (flat && same(x0, x1)) wanted.push(['v', x0]);
      else wanted.push(['v', x0], ['v', x1], ['h', y0], ['h', y1]);
    }
    if (!wanted.length) throw new CommandError('There is nothing to make guides from');
    for (const [axis, at] of wanted) addGuide(draft, axis, at);
    for (const id of ids) removeItem(draft, id);
    return { selection: selectionOf([]) };
  },
});

defineCommand({
  id: 'doc.setOrigin',
  label: 'Set ruler origin',
  describe: (p) => (p && (p.origin === null || p.origin === undefined) ? 'Reset ruler origin' : 'Set ruler origin'),
  run(draft, params) {
    const p = needParams(params);
    if (p.origin === null || p.origin === undefined) {
      if (draft.origin === undefined || draft.origin === null) throw new CommandError('The ruler origin is at the artboard corner already');
      delete draft.origin;
      return undefined;
    }
    const o = needPoint(p.origin, 'origin');
    if (draft.origin && same(draft.origin[0], o[0]) && same(draft.origin[1], o[1])) throw new CommandError('The ruler origin is there already');
    draft.origin = o;
    return undefined;
  },
});
