// object.setProps with a list of objects (ids): Object > Lock and Object > Hide act on the whole selection, and a menu action is ONE
// undo step (one user action, one undo step), so the command has to take the list. The single `id` form keeps working exactly as before
// (test/commands.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/core/engine.js';
import { createDoc, makeShapePath, findItem, validateDoc } from '../src/core/doc/model.js';

const FILL = { fill: { color: '#ff0000' }, stroke: null };
const box = (x) => makeShapePath({ kind: 'rect', cx: x + 0.5, cy: 0.5, w: 1, h: 1, r: 0, rot: 0 }, FILL);

function setup() {
  const s = createSession({ doc: createDoc({ w: 20, h: 20 }) });
  const ids = [0, 2, 4].map((x) => {
    const r = s.execute('object.add', { items: [box(x)] });
    assert.equal(r.ok, true);
    return r.selection.items[0];
  });
  return { s, ids };
}

test('object.setProps { ids }: locks or hides several objects in ONE undo step and takes them out of the selection', () => {
  const { s, ids } = setup();
  s.setSelection({ items: ids });
  const steps = s.journal.length;
  const r = s.execute('object.setProps', { ids: [ids[0], ids[2]], locked: true });
  assert.equal(r.ok, true, r.error);
  assert.equal(s.journal.length, steps + 1, 'one step for the whole list');
  assert.equal(s.undoLabel(), 'Lock');
  assert.equal(findItem(s.doc, ids[0]).item.locked, true);
  assert.equal(findItem(s.doc, ids[1]).item.locked, false);
  assert.equal(findItem(s.doc, ids[2]).item.locked, true);
  assert.deepEqual(s.selection.items, [ids[1]], 'the locked ones left the selection');
  assert.deepEqual(validateDoc(s.doc), []);
  assert.equal(s.undo(), true);
  assert.equal(findItem(s.doc, ids[0]).item.locked, false);
  assert.equal(findItem(s.doc, ids[2]).item.locked, false);
  assert.deepEqual([...s.selection.items].sort(), [...ids].sort(), 'undo brings the selection back');
  s.execute('object.setProps', { ids, hidden: true });
  assert.equal(s.undoLabel(), 'Hide');
  for (const id of ids) assert.equal(findItem(s.doc, id).item.hidden, true);
  assert.deepEqual(s.selection.items, []);
});

test('object.setProps { ids }: a repeated id counts once, a missing one refuses everything, a name needs one object', () => {
  const { s, ids } = setup();
  const doc = s.doc;
  assert.equal(s.execute('object.setProps', { ids: [ids[0], ids[0]], locked: true }).ok, true);
  assert.equal(findItem(s.doc, ids[0]).item.locked, true);
  const before = s.doc;
  for (const [params, re] of [
    [{ ids: [ids[1], 'nope'], hidden: true }, /There is no object with the id "nope"/],
    [{ ids: [], hidden: true }, /ids must be a list of ids/],
    [{ ids: 'p1', hidden: true }, /ids must be a list of ids/],
    [{ ids: [ids[1]], id: ids[2], hidden: true }, /either id or ids/],
    [{ ids: [ids[1], ids[2]], name: 'Same' }, /one object at a time/],
    [{ ids: [ids[1]] }, /Say what to change/],
  ]) {
    const r = s.execute('object.setProps', params);
    assert.equal(r.ok, false, JSON.stringify(params));
    assert.match(r.error, re);
    assert.equal(r.internal, undefined);
    assert.equal(s.doc, before, 'a refused command changes nothing');
  }
  assert.notEqual(doc, before);
});
