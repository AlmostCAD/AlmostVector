/**
 * Small pieces the catalog files share. Pure functions over the app object, so Node tests can run them.
 */
import { walkItems } from '../../core/doc/model.js';
import { findById } from '../docindex.js';

/** `run: command('object.group')` runs that command on the selection; the second argument is its params. */
export const command = (id, params) => (app) => app.run(id, params);

export const hasSelection = (app) => app.selection.items.length > 0;

/** Ids of the top-level items a command could act on: on a visible, unlocked layer and neither hidden nor locked. */
export function selectableIds(doc) {
  const out = [];
  for (const layer of doc.layers) {
    if (!layer.visible || layer.locked) continue;
    for (const it of layer.items) if (!it.hidden && !it.locked) out.push(it.id);
  }
  return out;
}

/** Is any selected top-level item a group? */
export function groupSelected(app) {
  return app.selectedIds().some((id) => findById(app.doc, id)?.item.type === 'group');
}

/** The path items under the selected items (a group gives its paths). */
export function selectedPaths(app) {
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

/** Is any selected path a live shape (rectangle, ellipse, polygon, star, line)? */
export const shapeSelected = (app) => selectedPaths(app).some((p) => p.shape);

/** Number of items in the document (to know whether Select All has anything to do). */
export function itemCount(doc) {
  let n = 0;
  walkItems(doc, () => {
    n++;
  });
  return n;
}

/** True when some item of the document satisfies `test` (stops at the first). */
export function anyItem(doc, test) {
  let found = false;
  walkItems(doc, (item) => {
    if (test(item)) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

/** Does the selection hold anchor points (the Delete key then removes points, not the whole path)? */
export const anchorsSelected = (app) => Object.values(app.selection.anchors || {}).some((list) => list.length > 0);

/** Is any selected path open (has a subpath with segments that is not closed)? */
export const openPathSelected = (app) => selectedPaths(app).some((p) => p.subpaths.some((sp) => !sp.closed && sp.segs.length > 0));

/** Is any selected path a compound path (two or more subpaths)? */
export const compoundSelected = (app) => selectedPaths(app).some((p) => p.subpaths.length > 1);

