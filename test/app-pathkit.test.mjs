// Part B, what the path-editing tools share without a window: pathkit.js (which paths are selected, which anchor / handle / segment is under
// the pointer, the nearest outline point) and dryrun.js (what a command WOULD make, for the preview of a drag, without touching the drawing,
// the history, the selection or telling anybody).
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { keyOf, selectedLeaves, anchorSet, handlePoints, pickPart, nearestOnOutline, anchorNear } from '../src/app/pathkit.js';
import { dryRun, itemIn, previewOf } from '../src/app/dryrun.js';
import { createDoc, makePath, makeShapePath } from '../src/core/doc/model.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const pointNear = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);
const cloneJson = (v) => JSON.parse(JSON.stringify(v));
const thin = { fill: null, stroke: { color: '#000000', width: 1 / 72 } };
const L = (x, y) => ({ k: 'L', p: [x, y] });
const poly = (points, closed = false) => makePath([{ closed, start: points[0], segs: points.slice(1).map(([x, y]) => L(x, y)) }], thin);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);

// ───────────────────────────── pathkit ─────────────────────────────

test('keyOf: "subpath:anchor"', () => {
  assert.equal(keyOf(0, 3), '0:3');
  assert.equal(keyOf(2, 0), '2:0');
});

test('selectedLeaves: the paths under the selected items, a group giving its paths, each path once', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, poly([[1, 1], [3, 1]]), poly([[1, 3], [3, 3]]), poly([[1, 5], [3, 5]]));
  assert.deepEqual(selectedLeaves(app).map((x) => x.item.id), [c], 'object.add leaves the new item selected');
  app.select([a]);
  assert.deepEqual(selectedLeaves(app).map((x) => x.item.id), [a]);
  assert.equal(selectedLeaves(app)[0].layer.id, app.session.activeLayer, 'with the layer it lies on');
  app.select([a, b, c]);
  app.run('object.group', {});
  const group = app.doc.layers[0].items.find((i) => i.type === 'group');
  assert.ok(group, 'the three are grouped');
  app.select([group.id]);
  assert.deepEqual(selectedLeaves(app).map((x) => x.item.id).sort(), [a, b, c].sort(), 'a selected group gives the paths inside it');
  app.session.setSelection({ items: [group.id, a], anchors: {} });
  assert.equal(selectedLeaves(app).filter((x) => x.item.id === a).length, 1, 'a path both inside a selected group and selected itself comes once');
  app.session.setSelection({ items: ['p-not-there', a], anchors: {} });
  assert.deepEqual(selectedLeaves(app).map((x) => x.item.id), [a], 'an id that is no longer in the drawing is skipped');
  app.session.setSelection({ items: [], anchors: {} });
  assert.deepEqual(selectedLeaves(app), []);
});

test('anchorSet: the selected anchors of one path as "s:a" keys', () => {
  const selection = { items: ['p1'], anchors: { p1: [[0, 1], [0, 3], [1, 0]], p2: [[0, 0]] } };
  assert.deepEqual([...anchorSet(selection, 'p1')].sort(), ['0:1', '0:3', '1:0']);
  assert.deepEqual([...anchorSet(selection, 'p9')], []);
  assert.deepEqual([...anchorSet({ items: [] }, 'p1')], [], 'a selection with no anchors at all');
});

test('handlePoints: the handles that can be seen; a handle drawn in onto its anchor is not one', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 1], c2: [2, 1], p: [3, 0] }, { k: 'C', c1: [3, 0], c2: [5, -1], p: [6, 0] }] };
  assert.deepEqual(handlePoints(sp, 0), { in: null, out: [1, 1] }, 'the first point has no way in, and leaves by the handle');
  assert.deepEqual(handlePoints(sp, 1), { in: [2, 1], out: null }, 'the second point: the way out lies on the point itself (retracted)');
  assert.deepEqual(handlePoints(sp, 2), { in: [5, -1], out: null });
  const lines = { closed: false, start: [0, 0], segs: [L(1, 0), L(2, 0)] };
  assert.deepEqual(handlePoints(lines, 1), { in: null, out: null }, 'a corner between straight lines has none');
});

test('anchorNear: the nearest anchor within the tolerance, in any subpath', () => {
  const item = makePath([
    { closed: false, start: [0, 0], segs: [L(2, 0), L(4, 0)] },
    { closed: false, start: [0, 3], segs: [L(2, 3)] },
  ], thin);
  const hit = anchorNear(item, [2.05, 0.02], 0.1);
  assert.deepEqual([hit.s, hit.a], [0, 1]);
  assert.ok(pointNear(hit.p, [2, 0]) && near(hit.d, Math.hypot(0.05, 0.02)));
  assert.deepEqual(anchorNear(item, [0.1, 3], 0.2).s, 1, 'a point of the second subpath');
  assert.equal(anchorNear(item, [1, 1], 0.3), null, 'nothing within the tolerance');
  const both = anchorNear(item, [1, 1.5], 5);
  assert.equal(both.d <= Math.hypot(1, 1.5) + 1e-9, true, 'with a big tolerance, the nearest of all');
});

test('nearestOnOutline: the nearest point on any subpath: where (subpath, segment, parameter), the point and the distance', () => {
  const item = makePath([
    { closed: false, start: [0, 0], segs: [L(4, 0)] },
    { closed: false, start: [0, 2], segs: [L(4, 2), L(4, 4)] },
  ], thin);
  const r = nearestOnOutline(item, [1, 1.7]);
  assert.equal(r.s, 1);
  assert.equal(r.i, 0);
  assert.ok(near(r.t, 0.25) && pointNear(r.p, [1, 2]) && near(r.d, 0.3), JSON.stringify(r));
  const q = nearestOnOutline(item, [5, 3]);
  assert.equal(q.i, 1);
  assert.ok(pointNear(q.p, [4, 3]) && near(q.d, 1) && near(q.t, 0.5));
  assert.equal(nearestOnOutline(makePath([], thin), [0, 0]), null, 'a path with nothing in it');
  assert.equal(nearestOnOutline(makePath([{ closed: false, start: [1, 1], segs: [] }], thin), [0, 0]), null, 'a lone point has no outline');
});

test('pickPart: an anchor of any path beats its segments; a segment is picked on its line; nothing where there is nothing', () => {
  const app = makeApp();
  const [a] = addAll(app, poly([[2, 2], [6, 2], [6, 5]]));
  app.deselect();
  const anchor = pickPart(app, [6.02, 2.01], 0.15);
  assert.deepEqual([anchor.kind, anchor.id, anchor.s, anchor.a], ['anchor', a, 0, 1], 'a press near a point of a path that is not selected is a press on that point');
  const seg = pickPart(app, [4, 2.03], 0.15);
  assert.deepEqual([seg.kind, seg.id, seg.s, seg.i], ['segment', a, 0, 0]);
  assert.ok(near(seg.t, 0.5, 0.02));
  assert.equal(pickPart(app, [10, 10], 0.15), null);
});

test('pickPart: the handles of the selected anchors come first', () => {
  const app = makeApp();
  const curve = makePath([{ closed: false, start: [1, 1], segs: [{ k: 'C', c1: [2, 3], c2: [4, 3], p: [5, 1] }] }], thin);
  const [id] = addAll(app, curve);
  app.session.setSelection({ items: [id], anchors: { [id]: [[0, 0]] } });
  const h = pickPart(app, [2.02, 2.99], 0.15);
  assert.deepEqual([h.kind, h.id, h.a, h.which], ['handle', id, 0, 'out']);
});

// ───────────────────────────── dryRun and the preview ─────────────────────────────

test('dryRun: what the command would make, with the drawing, the history, the selection and the listeners left alone', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const docBefore = app.doc;
  const copy = cloneJson(app.doc);
  const stepsBefore = app.session.journal.length;
  const selBefore = app.selection;
  let heard = 0;
  app.on('change', () => { heard++; });
  app.on('selection', () => { heard++; });
  const run = dryRun(app, 'path.moveAnchors', { anchors: { [id]: [[0, 1]] }, dx: 1, dy: 0.5 });
  assert.equal(run.ok, true);
  assert.equal(app.doc, docBefore, 'the document object is the very same');
  assert.deepEqual(app.doc, copy);
  assert.equal(app.session.journal.length, stepsBefore);
  assert.equal(app.selection, selBefore);
  assert.equal(heard, 0, 'nobody was told');
  const moved = itemIn(app.doc, run.doc, id);
  assert.ok(pointNear(moved.subpaths[0].segs[0].p, [6, 1.5]), `the point is where the command would put it: ${moved.subpaths[0].segs[0].p}`);
  assert.ok(pointNear(app.doc.layers[0].items[0].subpaths[0].segs[0].p, [5, 1]), 'and still is where it was in the drawing');
});

test('dryRun: what the command made is the same as what running it makes', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const params = { anchors: { [id]: [[0, 2]] }, dx: -0.75, dy: 1.25 };
  const run = dryRun(app, 'path.moveAnchors', params);
  assert.equal(app.run('path.moveAnchors', params).ok, true);
  assert.deepEqual(itemIn(app.doc, run.doc, id), app.doc.layers[0].items[0], 'the preview and the result cannot differ');
});

test('dryRun: a command that is refused comes back as { ok: false, error } in its own words; an unknown one says so; the parameters are not changed', () => {
  const app = makeApp();
  const [id] = addAll(app, makeShapePath({ kind: 'rect', cx: 3, cy: 3, w: 2, h: 2, r: 0, rot: 0 }, thin));
  const refused = dryRun(app, 'path.penAdd', { id, s: 0, p: [1, 1] });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /closed/i);
  const unknown = dryRun(app, 'path.nothingLikeThis', {});
  assert.deepEqual(unknown, { ok: false, error: 'There is no command "path.nothingLikeThis"' });
  const params = { anchors: { [id]: [[0, 0]] }, dx: 1, dy: 1 };
  const frozen = cloneJson(params);
  dryRun(app, 'path.moveAnchors', params);
  assert.deepEqual(params, frozen, 'the caller\'s parameters were copied, not changed');
});

test('itemIn: the item with an id in another version of the drawing, inside groups too; null when it is not there', () => {
  const app = makeApp();
  const [a, b] = addAll(app, poly([[1, 1], [3, 1]]), poly([[1, 3], [3, 3]]));
  app.select([a, b]);
  app.run('object.group', {});
  const run = dryRun(app, 'path.moveAnchors', { anchors: { [a]: [[0, 0]] }, dx: 1, dy: 0 });
  const inGroup = itemIn(app.doc, run.doc, a);
  assert.equal(inGroup.id, a);
  assert.ok(pointNear(inGroup.subpaths[0].start, [2, 1]), 'found inside the group of the new document');
  assert.equal(itemIn(app.doc, run.doc, 'p-nothing'), null);
  const otherDoc = createDoc({ w: 20, h: 20 });
  assert.equal(itemIn(app.doc, otherDoc, a), null, 'a document without that layer');
  const deleted = dryRun(app, 'object.delete', { ids: [a] });
  assert.equal(itemIn(app.doc, deleted.doc, a), null, 'an item the command would delete');
});

test('previewOf: a { replace } of the new items for the ids that are still there; null when the run was refused', () => {
  const app = makeApp();
  const [a, b] = addAll(app, poly([[1, 1], [3, 1]]), poly([[1, 3], [3, 3]]));
  const run = dryRun(app, 'path.moveAnchors', { anchors: { [a]: [[0, 0]] }, dx: 1, dy: 0 });
  const preview = previewOf(app, run, [a, b, 'p-nothing']);
  assert.deepEqual([...preview.replace.keys()], [a, b], 'the ids that are in the drawing');
  assert.ok(pointNear(preview.replace.get(a).subpaths[0].start, [2, 1]));
  assert.equal(previewOf(app, { ok: false, error: 'no' }, [a]), null);
  assert.equal(previewOf(app, null, [a]), null);
  app.setPreview(preview);
  assert.ok(app.preview.replace.get(a), 'app.setPreview takes it as it is');
  app.setPreview(null);
  assert.equal(app.preview, null);
});
