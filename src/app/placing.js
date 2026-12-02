/**
 * Putting items that come from somewhere else (the clipboard, a placed file) where they belong. Pure: Node tests run these.
 *
 *   boundsOfItems(items)                -> [minx, miny, maxx, maxy] | null          the box around the items' geometry
 *   moveItems(items, dx, dy)            -> new items, moved (line weights are not touched)
 *   centeredOn(items, point, bounds?)    -> { items, bounds }                        the items with the middle of their box on `point`
 */
import { itemBounds, transformItem } from '../core/doc/model.js';
import { translate } from '../core/geom/mat.js';

export function boundsOfItems(items) {
  let box = null;
  for (const item of items || []) {
    const b = itemBounds(item);
    if (!b) continue;
    box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : [...b];
  }
  return box;
}

export function moveItems(items, dx, dy) {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return items;
  const m = translate(dx, dy);
  return items.map((it) => transformItem(it, m, { scaleStrokes: false }));
}

/** The items moved so that the middle of their box is at `point`; `bounds` is the box when the caller has it already. */
export function centeredOn(items, point, bounds = boundsOfItems(items)) {
  if (!bounds) return { items, bounds: null };
  const dx = point[0] - (bounds[0] + bounds[2]) / 2;
  const dy = point[1] - (bounds[1] + bounds[3]) / 2;
  return { items: moveItems(items, dx, dy), bounds: [bounds[0] + dx, bounds[1] + dy, bounds[2] + dx, bounds[3] + dy] };
}
