/**
 * Looking things up in a document without walking all of it each time.
 *
 * `findItem` (core) walks the document from the top for every id it is asked about, which is fine for one id and ruinous for a
 * selection of thousands that is asked about on every mouse move and every frame (N ids x M objects). A document is never changed in
 * place - every command makes a new one - so what is learned about one document stays true for as long as that object lives:
 *
 *   findById(doc, id)   the same answer findItem gives ({ item, parent, layer, index, chain } or null), from an index built once per document
 *   boundsOf(item)      itemBounds(item), kept per item object (an unchanged item keeps its identity from one document to the next)
 *
 * Both caches are weak: a document or item nobody holds any more takes its entry with it.
 */
import { itemBounds } from '../core/doc/model.js';

const indexes = new WeakMap(); // doc -> Map id -> { item, parent, layer, index, chain }
const bounds = new WeakMap(); // item -> box or null

function build(doc) {
  const map = new Map();
  const walk = (items, parent, layer, chain) => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!map.has(item.id)) map.set(item.id, { item, parent, layer, index: i, chain }); // the first in document order wins, as in findItem
      if (item.type === 'group') walk(item.items, item, layer, [...chain, item]);
    }
  };
  for (const layer of doc.layers) walk(layer.items, null, layer, []);
  return map;
}

/** The item with this id: { item, parent, layer, index, chain } (what core `findItem` answers), or null. */
export function findById(doc, id) {
  let map = indexes.get(doc);
  if (!map) {
    map = build(doc);
    indexes.set(doc, map);
  }
  return map.get(id) ?? null;
}

/** The geometric box of an item or group ([minx, miny, maxx, maxy], or null when it has no geometry), worked out once per item object. */
export function boundsOf(item) {
  if (bounds.has(item)) return bounds.get(item);
  const b = itemBounds(item);
  if (b) Object.freeze(b); // the same box goes to every caller: one that tried to grow it in place would spoil it for the rest (copy first: [...box])
  bounds.set(item, b);
  return b;
}
