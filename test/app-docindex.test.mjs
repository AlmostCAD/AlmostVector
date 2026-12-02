// src/app/docindex.js: looking things up in a document without walking all of it each time. The index must give exactly the answer
// the core's findItem gives (the same item, parent, layer, index and chain), for every item at every depth, and must not go stale when
// the document changes (every command makes a new document object).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDoc, findItem, itemBounds, walkItems } from '../src/core/doc/model.js';
import { createSession } from '../src/core/engine.js';
import { findById, boundsOf } from '../src/app/docindex.js';

const rect = (x, y, w = 1, h = 1) => ({ type: 'path', shape: { kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style: { fill: { color: '#cc0000' }, stroke: null } });

/** A drawing with two layers, a group inside a group, and loose paths: the shapes the lookups must cope with. */
function drawing() {
  const s = createSession({ doc: createDoc({ w: 20, h: 20 }) });
  const ids = s.execute('object.add', { items: [rect(0, 0), rect(2, 0), rect(4, 0), rect(6, 0), rect(8, 0)] }).selection.items;
  s.execute('object.group', { ids: [ids[1], ids[2]] });
  const outer = s.selection.items[0];
  s.execute('object.group', { ids: [outer, ids[3]] });
  s.execute('layer.add', { name: 'Second' });
  s.execute('object.add', { items: [rect(10, 10), rect(12, 10)] });
  return s;
}

test('findById answers what findItem answers, for every item at every depth, and null for what is not there', () => {
  const s = drawing();
  const doc = s.doc;
  let count = 0;
  walkItems(doc, (item) => {
    count++;
    const want = findItem(doc, item.id);
    const got = findById(doc, item.id);
    assert.ok(got, `${item.id} is found`);
    assert.equal(got.item, want.item, `${item.id}: the very same item`);
    assert.equal(got.parent, want.parent);
    assert.equal(got.layer, want.layer);
    assert.equal(got.index, want.index);
    assert.deepEqual(got.chain.map((c) => c.id), want.chain.map((c) => c.id));
  });
  assert.ok(count >= 9, `a drawing with nesting (${count} items)`);
  assert.equal(findById(doc, 'nope'), null);
  assert.equal(findItem(doc, 'nope'), null);
  assert.equal(findById(doc, undefined), null);
});

test('findById builds its index once per document, and a changed document gets its own (nothing goes stale)', () => {
  const s = drawing();
  const before = s.doc;
  const id = s.doc.layers[0].items[0].id;
  assert.equal(findById(before, id), findById(before, id), 'one answer object for one document');
  s.execute('object.move', { ids: [id], dx: 5, dy: 0 });
  const after = s.doc;
  assert.notEqual(after, before);
  const moved = findById(after, id);
  assert.equal(moved.item, findItem(after, id).item);
  assert.notEqual(moved.item, findById(before, id).item, 'the new document has the moved item, the old one still has the old');
  s.execute('object.delete', { ids: [id] });
  assert.equal(findById(s.doc, id), null, 'a deleted item is gone from the new document');
  assert.ok(findById(before, id), 'and still there in the earlier one (undo gives that document back)');
  s.undo();
  assert.equal(findById(s.doc, id).item.id, id);
});

test('findById: the first item in document order wins when two share an id, as in findItem', () => {
  const item = (id, x) => ({ id, type: 'path', name: '', hidden: false, locked: false, subpaths: [{ closed: false, start: [x, 0], segs: [{ k: 'L', p: [x + 1, 0] }] }], style: {} });
  const doc = { layers: [{ id: 'L1', name: 'a', visible: true, locked: false, items: [item('dup', 0), { id: 'g', type: 'group', items: [item('dup', 5)] }] }] };
  assert.equal(findById(doc, 'dup').item, findItem(doc, 'dup').item);
  assert.equal(findById(doc, 'dup').item.subpaths[0].start[0], 0);
});

test('boundsOf is itemBounds, kept per item object: the same box back, a changed item gets a new one', () => {
  const s = drawing();
  walkItems(s.doc, (item) => {
    assert.deepEqual(boundsOf(item), itemBounds(item));
    assert.equal(boundsOf(item), boundsOf(item), 'one box for one item object');
  });
  const id = s.doc.layers[0].items[0].id;
  const was = boundsOf(findById(s.doc, id).item);
  s.execute('object.move', { ids: [id], dx: 3, dy: 0 });
  const now = boundsOf(findById(s.doc, id).item);
  assert.notDeepEqual(now, was);
  assert.equal(now[0], was[0] + 3);
  assert.equal(boundsOf({ type: 'group', items: [] }), null, 'a group with nothing in it has no box');
});

test('a cached box cannot be changed by mistake: it is frozen, and a copy is what grows', () => {
  const s = drawing();
  const item = s.doc.layers[0].items[0];
  const box = boundsOf(item);
  assert.ok(Object.isFrozen(box));
  assert.throws(() => { box[0] = -100; }, TypeError);
  const copy = [...box];
  copy[0] = -100;
  assert.deepEqual(boundsOf(item), itemBounds(item), 'the cached one is as it was');
});

test('a lookup in a big drawing stays cheap: a selection of thousands is asked about without walking the document each time', () => {
  const s = createSession({ doc: createDoc({ w: 100, h: 100 }) });
  const n = 4000;
  const items = [];
  for (let i = 0; i < n; i++) items.push(rect((i % 80) * 1.2, Math.floor(i / 80) * 1.2, 1, 1));
  const ids = s.execute('object.add', { items }).selection.items;
  assert.equal(ids.length, n);
  const t0 = performance.now();
  for (const id of ids) assert.ok(findById(s.doc, id));
  const indexed = performance.now() - t0;
  // the walk would be n x n / 2 = 8 million steps; the index is n steps plus one pass. A generous bound, so a slow machine does not fail it.
  assert.ok(indexed < 500, `${n} lookups took ${indexed.toFixed(0)} ms`);
});
