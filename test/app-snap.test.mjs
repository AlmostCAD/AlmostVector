// src/app/snap.js: the points a thing can snap to, how a point or a moving set is pulled to them, the guides that say so. Pure maths over a
// document, so it runs in Node; the Playwright flows (e2e/editor-snap.mjs) prove the same through a real mouse.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectTargets, buildIndex, nearestTarget, snapKeys, snapAlong, gridSpec, intersectionsNear, boxKeys, anchorKeys, createSnapper, drawSnap, KINDS, MIN_GRID_PX,
} from '../src/app/snap.js';
import { App } from '../src/app/app.js';
import { View } from '../src/app/view.js';
import { createDoc, makeShapePath, makePath } from '../src/core/doc/model.js';

const style = { fill: { color: '#cc0000' }, stroke: null };
const rectShape = { kind: 'rect', cx: 2, cy: 2, w: 2, h: 2, r: 0, rot: 0 }; // (1,1) .. (3,3)
const circleShape = { kind: 'ellipse', cx: 6, cy: 2, rx: 1, ry: 1, rot: 0 }; // (5,1) .. (7,3)
const lineItem = (a, b) => makePath([{ closed: false, start: a, segs: [{ k: 'L', p: b }] }], { fill: null, stroke: { color: '#000000', width: 0.01 } });

function makeApp(items = [], prefs) {
  const app = new App({ host: null, doc: createDoc({ w: 11, h: 8.5 }), prefs });
  app.toast = () => {};
  app.view.ox = 20; // 100 % with the artboard's corner near the window's: the whole sheet but its right edge is in sight
  app.view.oy = 580;
  const ids = items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
  return { app, ids };
}
const at = (index, x, y) => index.list.find((t) => Math.abs(t.p[0] - x) < 1e-9 && Math.abs(t.p[1] - y) < 1e-9);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ───────────────────────────── the points ─────────────────────────────

test('a rectangle and a circle offer their anchors, centres, box corners, edge midpoints, and the artboard its corners and centre', () => {
  const { app } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style)]);
  const index = buildIndex(collectTargets(app.doc));
  assert.equal(at(index, 1, 1).kind, 'anchor', 'a rectangle corner is an anchor (and also its box corner: the better kind is named)');
  assert.equal(at(index, 2, 2).kind, 'center');
  assert.equal(at(index, 2, 1).kind, 'midpoint');
  assert.equal(at(index, 5, 1).kind, 'corner', 'the box corner of a circle is not on the circle');
  assert.equal(at(index, 6, 2).kind, 'center', 'a circle: the centre of its two true arcs and of its box are one spot');
  assert.equal(at(index, 7, 2).kind, 'anchor');
  assert.equal(at(index, 0, 0).kind, 'corner');
  assert.equal(at(index, 11, 8.5).kind, 'corner');
  assert.equal(at(index, 5.5, 4.25).kind, 'center');
  assert.equal(index.list.filter((t) => Math.abs(t.p[0] - 6) < 1e-9 && Math.abs(t.p[1] - 2) < 1e-9).length, 1, 'two points on one spot are one target');
  assert.deepEqual([...KINDS], ['anchor', 'intersect', 'center', 'corner', 'midpoint']);
});

test('the arc centres of a rounded corner are targets (a true arc has a centre to align to)', () => {
  const { app } = makeApp([makeShapePath({ kind: 'rect', cx: 3, cy: 3, w: 4, h: 4, r: 0.5, rot: 0 }, style)]);
  const index = buildIndex(collectTargets(app.doc));
  assert.equal(at(index, 4.5, 4.5).kind, 'center', 'the top right corner arc: radius 0.5 about (4.5, 4.5)');
  assert.equal(at(index, 1.5, 1.5).kind, 'center');
});

test('what is being moved, hidden objects and objects on hidden layers are not targets; locked ones are', () => {
  const { app, ids } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style, { hidden: true }), makeShapePath({ ...circleShape, cx: 9 }, style, { locked: true })]);
  const all = buildIndex(collectTargets(app.doc));
  assert.ok(at(all, 1, 1));
  assert.equal(at(all, 6, 2), undefined, 'hidden');
  assert.ok(at(all, 9, 2), 'locked but visible');
  const without = buildIndex(collectTargets(app.doc, { exclude: new Set([ids[0]]) }));
  assert.equal(at(without, 1, 1), undefined);
  assert.ok(at(without, 9, 2));
  app.run('layer.setProps', { id: 'L1', visible: false });
  assert.equal(collectTargets(app.doc).filter((t) => t.id !== 'ab1').length, 0, 'a hidden layer offers nothing but the artboard');
});

test('noBox leaves the box points of one path out but keeps its anchors; skipAnchor leaves single anchors out; region limits the points', () => {
  const { app, ids } = makeApp([makeShapePath(circleShape, style)]);
  const a = buildIndex(collectTargets(app.doc, { noBox: new Set([ids[0]]) }));
  assert.equal(at(a, 5, 1), undefined, 'the box corner is gone');
  assert.equal(at(a, 7, 2).kind, 'anchor', 'the anchor stays');
  const b = buildIndex(collectTargets(app.doc, { skipAnchor: (id, s, i) => id === ids[0] && s === 0 && i === 0 }));
  assert.equal(at(b, 7, 2).kind, 'midpoint', 'the first anchor is not a target any more; the box still offers that spot');
  const c = buildIndex(collectTargets(app.doc, { region: [4, 0, 8, 4] }));
  assert.ok(at(c, 6, 2));
  assert.equal(at(c, 0, 0), undefined, 'the artboard corner is outside the region');
});

test('groups offer their own box and the points of what is inside', () => {
  const { app } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style)]);
  app.run('object.group', { ids: app.doc.layers[0].items.map((i) => i.id) });
  const index = buildIndex(collectTargets(app.doc));
  assert.equal(at(index, 1, 1).kind, 'anchor');
  assert.equal(at(index, 4, 2).kind, 'center', 'the middle of the group box: (1..7, 1..3)');
  assert.equal(at(index, 6, 2).kind, 'center');
});

// ───────────────────────────── pulling a point ─────────────────────────────

const T = (x, y, kind = 'anchor') => ({ p: [x, y], kind });
const sample = () => buildIndex([T(1, 1), T(1, 3), T(1, 2, 'midpoint'), T(3, 5, 'center'), T(8, 8, 'corner')]);

test('a point within the tolerance is pulled onto the target exactly; outside it nothing happens', () => {
  const idx = sample();
  const r = snapKeys(idx, [[1.02, 1.01]], { tol: 0.05 });
  near(r.dx, -0.02);
  near(r.dy, -0.01);
  assert.deepEqual([r.x, r.y], [true, true]);
  assert.deepEqual([r.tx, r.ty], [1, 1]);
  assert.deepEqual(r.hit, { p: [1, 1], kind: 'anchor' });
  assert.deepEqual(r.how, ['point', 'point']);
  const far = snapKeys(idx, [[1.2, 1.2]], { tol: 0.05 });
  assert.deepEqual([far.x, far.y, far.hit, far.guides.length], [false, false, null, 0]);
});

test('the nearest target wins, and where two are as near the better kind is named', () => {
  const idx = buildIndex([T(1, 1, 'corner'), T(1.04, 1, 'anchor')]);
  assert.equal(snapKeys(idx, [[1.03, 1]], { tol: 0.05 }).hit.kind, 'anchor');
  assert.deepEqual(snapKeys(idx, [[1.01, 1]], { tol: 0.05 }).hit.p, [1, 1]);
  assert.equal(nearestTarget(buildIndex([T(1, 1, 'midpoint'), T(1, 1, 'anchor')]), [1, 1], 0.1).target.kind, 'anchor');
});

test('smart guides: a point level with a target is pulled onto its line and a guide spans the aligned targets and the point', () => {
  const idx = sample();
  const r = snapKeys(idx, [[1.02, 1.9]], { tol: 0.05, points: false });
  near(r.dx, -0.02);
  assert.deepEqual([r.x, r.y], [true, false]);
  assert.deepEqual(r.how, ['align', null]);
  assert.equal(r.guides.length, 1);
  assert.deepEqual({ ...r.guides[0] }, { axis: 'x', at: 1, lo: 1, hi: 3, kind: 'align' });
  assert.deepEqual(r.hit, null);
  near(r.at[0], 1);
  near(r.at[1], 1.9);
});

test('both axes aligned with different targets: two guides; the point lands where the lines cross', () => {
  const idx = sample();
  const r = snapKeys(idx, [[3.02, 1.03]], { tol: 0.05, points: false }); // x of (3,5), y of (1,1)
  assert.deepEqual([r.tx, r.ty], [3, 1]);
  assert.equal(r.guides.length, 2);
  assert.deepEqual(r.guides.map((g) => g.axis).sort(), ['x', 'y']);
});

test('with Snap to Point off and Smart Guides on a point still lines up; with both off nothing is pulled', () => {
  const idx = sample();
  assert.equal(snapKeys(idx, [[1.02, 1.01]], { tol: 0.05, points: false, guides: true }).how.join(), 'align,align');
  const none = snapKeys(idx, [[1.02, 1.01]], { tol: 0.05, points: false, guides: false });
  assert.deepEqual([none.x, none.y], [false, false]);
  const onlyPoints = snapKeys(idx, [[1.02, 1.9]], { tol: 0.05, points: true, guides: false }); // level with x = 1 but no point is near
  assert.deepEqual([onlyPoints.x, onlyPoints.y], [false, false]);
});

test('the grid pulls what is left; a point or a line wins over it on the axes they cover', () => {
  const grid = { x: 0, y: 0, step: 0.125 };
  const g = snapKeys(buildIndex([]), [[1.3, 1.55]], { tol: 0.06, grid });
  assert.deepEqual([g.tx, g.ty], [1.25, 1.5]);
  assert.equal(g.how.join(), 'grid,grid');
  const off = snapKeys(buildIndex([]), [[1.3, 1.55]], { tol: 0.03, grid });
  assert.deepEqual([off.x, off.y], [false, false], 'further than the tolerance from every line');
  const idx = buildIndex([T(1.02, 1.0)]);
  const p = snapKeys(idx, [[1.03, 1.01]], { tol: 0.05, grid });
  assert.deepEqual([p.tx, p.ty], [1.02, 1], 'the anchor, not the grid line at 1.0');
  const mixed = snapKeys(buildIndex([T(1.02, 9)]), [[1.03, 1.01]], { tol: 0.05, points: false, grid });
  assert.deepEqual([mixed.tx, mixed.ty], [1.02, 1], 'x lined up with the target, y on the grid');
  assert.equal(mixed.how.join(), 'align,grid');
});

test('grid values come out clean (no 0.30000000000000004)', () => {
  const r = snapKeys(buildIndex([]), [[0.31, 0.29]], { tol: 0.05, grid: { x: 0, y: 0, step: 0.1 } });
  assert.deepEqual([r.tx, r.ty], [0.3, 0.3]);
});

test('axes: a handle that moves along one axis is only pulled along it', () => {
  const idx = sample();
  const r = snapKeys(idx, [[1.02, 1.0]], { tol: 0.05, axes: 'x' });
  assert.deepEqual([r.x, r.y, r.dy], [true, false, 0]);
  near(r.dx, -0.02);
  const none = snapKeys(idx, [[7, 7]], { tol: 0.05, axes: '' });
  assert.deepEqual([none.x, none.y], [false, false]);
});

test('a moving set: the key that gets nearest decides, and everything moves with it', () => {
  const idx = sample();
  const r = snapKeys(idx, [[2.98, 4.97], [6.02, 4.97]], { tol: 0.05 });
  assert.deepEqual(r.hit, { p: [3, 5], kind: 'center' });
  near(r.dx, 0.02);
  near(r.dy, 0.03);
  near(r.at[0], 3);
  near(r.at[1], 5);
  const second = snapKeys(idx, [[0, 0], [2.97, 5.02]], { tol: 0.05 });
  near(second.dx, 0.03);
  near(second.dy, -0.02);
});

// ───────────────────────────── held to a direction ─────────────────────────────

test('Shift: a point sliding along a horizontal line is pulled to the vertical line through a target', () => {
  const idx = buildIndex([T(3, 4)]);
  const r = snapAlong(idx, [[0, 0]], [1, 0], 2.98, { tol: 0.05 });
  near(r.s, 3);
  assert.deepEqual(r.guides.map((g) => ({ ...g })), [{ axis: 'x', at: 3, lo: 0, hi: 4, kind: 'align' }]);
  assert.equal(r.hit, null, 'the target is not on the line, so only the line is named');
  const miss = snapAlong(idx, [[0, 0]], [1, 0], 2.8, { tol: 0.05 });
  assert.equal(miss.at, null);
});

test('Shift at 45 degrees: a target on the diagonal is caught as a point', () => {
  const idx = buildIndex([T(2, 2, 'center')]);
  const u = [Math.SQRT1_2, Math.SQRT1_2];
  const r = snapAlong(idx, [[0, 0]], u, 2.8, { tol: 0.05 });
  near(r.s, Math.SQRT2 * 2, 1e-9);
  assert.deepEqual(r.hit, { p: [2, 2], kind: 'center' });
});

test('Shift with only Snap to Point: only a target the line really runs through is caught', () => {
  const idx = buildIndex([T(3, 4), T(5, 0)]);
  assert.equal(snapAlong(idx, [[0, 0]], [1, 0], 2.98, { tol: 0.05, guides: false, points: true }).at, null);
  near(snapAlong(idx, [[0, 0]], [1, 0], 4.98, { tol: 0.05, guides: false, points: true }).s, 5);
});

test('Shift with a moving set along a vertical line uses the keys\' own x and the grid', () => {
  const r = snapAlong(buildIndex([]), [[1, 0], [2, 0]], [0, 1], 1.03, { tol: 0.05, grid: { x: 0, y: 0, step: 0.25 } });
  near(r.s, 1);
  assert.equal(r.how.join(), ',grid');
});

// ───────────────────────────── the grid and the tolerance ─────────────────────────────

test('the grid snaps to the finest level that is drawn: 9 pixels at 100 %, the major lines when the small ones are under 7 pixels, nothing below that', () => {
  const ab = { x: 0.5, y: 0.25 };
  const prefs = { snapGrid: true, gridSize: 1, gridDivisions: 8 };
  const view = new View();
  assert.deepEqual(gridSpec(prefs, view, ab), { x: 0.5, y: 0.25, step: 0.125 });
  view.zoom = 0.5; // 36 px per inch: the eighths are 4.5 px apart
  assert.equal(gridSpec(prefs, view, ab).step, 1);
  view.zoom = 0.05;
  assert.equal(gridSpec(prefs, view, ab), null);
  view.zoom = 1;
  assert.equal(gridSpec({ ...prefs, snapGrid: false }, view, ab), null);
  assert.equal(gridSpec({ ...prefs, gridDivisions: 1 }, view, ab).step, 1);
  assert.equal(MIN_GRID_PX, 7);
});

// ───────────────────────────── crossings ─────────────────────────────

test('where two paths cross near the pointer is a target; a corner of one path is not a crossing', () => {
  const { app, ids } = makeApp([lineItem([0, 2], [4, 2]), lineItem([2, 0], [2, 4]), makePath([{ closed: false, start: [6, 0], segs: [{ k: 'L', p: [6, 2] }, { k: 'L', p: [8, 2] }] }], { fill: null, stroke: { color: '#000000', width: 0.01 } })]);
  const hit = intersectionsNear(app.doc, [2.01, 1.99], 0.05);
  assert.equal(hit.length, 1);
  assert.deepEqual(hit[0].kind, 'intersect');
  near(hit[0].p[0], 2);
  near(hit[0].p[1], 2);
  assert.equal(intersectionsNear(app.doc, [3, 3], 0.05).length, 0);
  assert.equal(intersectionsNear(app.doc, [2.01, 1.99], 0.05, { exclude: new Set([ids[0]]) }).length, 0, 'what moves is left out');
  assert.equal(intersectionsNear(app.doc, [6.01, 2.01], 0.05).length, 0, 'the corner of one polyline');
});

// ───────────────────────────── the snapper a tool holds ─────────────────────────────

test('a snapper answers from the preferences, the view and the document; Ctrl does not turn it off (D150), the Snapping switch does', () => {
  const { app, ids } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style)]);
  const snap = createSnapper(app);
  assert.deepEqual(snap.point([1.05, 1.04], {}), [1, 1]);
  assert.equal(snap.last.hit.kind, 'anchor');
  assert.deepEqual(snap.point([1.05, 1.04], { ctrlKey: true }), [1, 1], 'Ctrl is "grab points" in the Pen now, it no longer leaves snapping off (D150)');
  assert.equal(snap.last.hit.kind, 'anchor');
  assert.deepEqual(snap.point([1.05, 1.04], { metaKey: true }), [1, 1]);
  app.setPrefs({ snapping: false });
  assert.deepEqual(snap.point([1.05, 1.04], {}), [1.05, 1.04], 'the master switch (F3) is off: nothing pulls');
  assert.equal(snap.last, null);
  assert.equal(snap.active({}), false);
  app.setPrefs({ snapping: true });
  app.setPrefs({ snapPoints: false, smartGuides: false });
  assert.deepEqual(snap.point([1.05, 1.04], {}), [1.05, 1.04], 'both switches off');
  assert.equal(snap.active({}), false);
  app.setPrefs({ snapPoints: true, smartGuides: true });
  assert.equal(snap.active({}), true);
  assert.equal(snap.active({ ctrlKey: true }), true, 'Ctrl does not change it');
  app.view.zoom = 2; // 144 px per inch: 6 px = 0.0417 in
  assert.deepEqual(snap.point([1.06, 1.06], {}), [1.06, 1.06], 'the tolerance is in pixels, so it is smaller in inches when zoomed in');
  app.view.zoom = 1;
  assert.deepEqual(snap.point([1.06, 1.06], {}), [1, 1]);
  void ids;
});

test('a snapper leaves out what it is told to, and notices a changed document', () => {
  const { app, ids } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style)]);
  const snap = createSnapper(app, { exclude: new Set([ids[0]]) });
  assert.deepEqual(snap.point([1.05, 4.04], {}), [1.05, 4.04], 'the rectangle is excluded');
  assert.deepEqual(snap.point([5.03, 2.02], {}), [5, 2], 'the circle is not');
  app.run('object.add', { items: [makeShapePath({ kind: 'rect', cx: 10, cy: 5, w: 2, h: 2, r: 0, rot: 0 }, style)] });
  assert.deepEqual(snap.point([9.02, 4.03], {}), [9, 4], 'a new object is a target at once');
});

test('a moving selection: its box points are pulled onto another object\'s points, delta exact', () => {
  const { app, ids } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style)]);
  const circleBox = [5, 1, 7, 3];
  const snap = createSnapper(app, { exclude: new Set([ids[1]]) });
  const keys = boxKeys(circleBox);
  assert.equal(keys.length, 9);
  const d = snap.move(keys, [-3.97, 0.02], {}); // the circle's left midpoint (5, 2) would land at (1.03, 2.02): the rectangle's left midpoint is (1, 2)
  near(d[0], -4);
  near(d[1], 0);
  assert.ok(['anchor', 'midpoint'].includes(snap.last.hit.kind), 'the left midpoint on the rectangle\'s left midpoint, or the bottom left box corner on its corner: the same move');
  const ctrlMove = snap.move(keys, [-3.97, 0.02], { ctrlKey: true });
  near(ctrlMove[0], -4); // Ctrl no longer leaves snapping off (D150)
  near(ctrlMove[1], 0);
  app.setPrefs({ snapping: false });
  assert.deepEqual(snap.move(keys, [-3.97, 0.02], {}), [-3.97, 0.02], 'the master switch is off');
  app.setPrefs({ snapping: true });
  assert.deepEqual(snap.move([], [1, 1], {}), [1, 1]);
});

test('Shift while moving: the delta stays on its line and slides to a line through a target', () => {
  const { app } = makeApp([makeShapePath(rectShape, style)]);
  const snap = createSnapper(app);
  const keys = [[5, 6]]; // a point that starts at (5, 6) and moves left along y = 6
  const d = snap.move(keys, [-3.97, 0], {}, { along: [1, 0] });
  near(d[0], -4, 1e-9); // lands at x = 1: the left side of the rectangle
  near(d[1], 0);
  assert.equal(snap.last.guides.length, 1);
});

test('a point held to a line (Shift while drawing) slides along it', () => {
  const { app } = makeApp([makeShapePath(rectShape, style)]);
  const snap = createSnapper(app);
  const p = snap.point([3.03, 6], {}, { along: { base: [6, 6], u: [-1, 0] } });
  near(p[0], 3);
  near(p[1], 6);
});

test('anchorKeys: the anchors of a small selection, nothing for a big one', () => {
  const { app } = makeApp([makeShapePath(rectShape, style), makeShapePath(circleShape, style)]);
  const items = app.doc.layers[0].items;
  assert.equal(anchorKeys(items).length, 6, '4 + 2');
  assert.equal(anchorKeys(items, 5), null);
});

test('drawSnap draws a line, a marker and a word, and leaves the word out when Smart Guides are off', () => {
  const calls = [];
  const ctx = new Proxy({ canvas: { clientWidth: 800 }, measureText: () => ({ width: 30 }) }, {
    get(t, k) { return k in t ? t[k] : (...a) => { calls.push([String(k), ...a]); }; },
    set(t, k, v) { t[k] = v; return true; },
  });
  const view = new View();
  const colors = { guide: 'g', accent: 'a', labelBg: 'b', labelText: 't' };
  const res = { guides: [{ axis: 'x', at: 1, lo: 0, hi: 2, kind: 'align' }], hit: { p: [1, 1], kind: 'anchor' }, at: [1, 1], labels: true };
  drawSnap(ctx, view, res, colors);
  assert.ok(calls.some((c) => c[0] === 'stroke'));
  assert.ok(calls.some((c) => c[0] === 'fillText' && c[1] === 'anchor'));
  calls.length = 0;
  drawSnap(ctx, view, { ...res, labels: false }, colors);
  assert.ok(!calls.some((c) => c[0] === 'fillText'));
  calls.length = 0;
  drawSnap(ctx, view, { ...res, hit: null }, colors);
  assert.ok(calls.some((c) => c[0] === 'fillText' && c[1] === 'align'));
});
