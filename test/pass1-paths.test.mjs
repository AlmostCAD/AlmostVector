// Pass 1, agent C (point editing): Direct Selection segments, the Delete key that breaks paths, Join of chosen ends, Average, Join and
// Average, the neighbours' handles, hover and Alt. Command tests (src/core/commands/path.js, pathedit.js) and the tool without a window
// (src/app/tools/direct.js, pathkit.js, catalog/edit.js, catalog/path.js). Acceptance-test ids are in the titles: AT-nn are the ids of
// the Pen checks, ST-nn those of the selection checks. e2e/editor-pass1-paths.mjs does the same with the
// real mouse and keyboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/core/engine.js';
import { createDoc, makePath, makeShapePath, findItem, validateDoc } from '../src/core/doc/model.js';
import * as P from '../src/core/geom/path.js';
import * as E from '../src/core/commands/pathedit.js';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js';
import { buildCatalog } from '../src/app/catalog/index.js';
import { segmentSelection, drawAnchors } from '../src/app/pathkit.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const same = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);
const STYLE = { fill: { color: '#ff0000' }, stroke: { color: '#000000', width: 0.05 } };
const poly = (pts, closed = false, style = STYLE) => makePath([P.polylineSubpath(pts, closed)], style);
const fresh = () => createSession({ doc: createDoc({ w: 100, h: 100 }) });
const addAll = (s, ...items) => items.map((it) => s.execute('object.add', { items: [it] }).selection.items[0]);
const get = (s, id) => findItem(s.doc, id)?.item;
const ok = (s, id, params) => {
  const r = s.execute(id, params);
  assert.equal(r.ok, true, `${id}: ${r.error}`);
  assert.deepEqual(validateDoc(s.doc), [], `${id} left an invalid document`);
  return r;
};
const ids = (s) => s.doc.layers[0].items.map((i) => i.id);
/** The points of a subpath in order. */
const pts = (sp) => [sp.start, ...sp.segs.map((g) => g.p)];

// ───────────────────────────── the Delete key breaks the path ─────────────────────────────

test('AT-37 (ANC-5, D153): E.breakSubpath: a deleted anchor takes both of its segments, a deleted segment leaves its points; pieces of one anchor are dropped', () => {
  const open = P.polylineSubpath([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]], false);
  const mid = E.breakSubpath(open, [2], []);
  assert.deepEqual(mid.map(pts), [[[0, 0], [1, 0]], [[3, 0], [4, 0]]], 'the middle point and the two segments that met in it are gone');
  assert.deepEqual(E.breakSubpath(open, [0], []).map(pts), [[[1, 0], [2, 0], [3, 0], [4, 0]]], 'the first point goes with its segment: one shorter path');
  assert.deepEqual(E.breakSubpath(open, [1], []).map(pts), [[[2, 0], [3, 0], [4, 0]]], 'a piece with one point left (the first) is no path');
  assert.deepEqual(E.breakSubpath(open, [], [1]).map(pts), [[[0, 0], [1, 0]], [[2, 0], [3, 0], [4, 0]]], 'a deleted segment leaves both of its points as ends');
  assert.deepEqual(E.breakSubpath(open, [0, 1, 2, 3, 4], []), [], 'nothing left');
  assert.deepEqual(E.breakSubpath(open, [], []).map(pts), [pts(open)], 'nothing deleted: a copy');
  const sq = P.polylineSubpath([[0, 0], [4, 0], [4, 4], [0, 4]], true);
  const a = E.breakSubpath(sq, [0], []);
  assert.equal(a.length, 1);
  assert.equal(a[0].closed, false, 'a closed path opens');
  assert.deepEqual(pts(a[0]), [[4, 0], [4, 4], [0, 4]], 'the other two sides are left');
  const b = E.breakSubpath(sq, [], [3]);
  assert.deepEqual(pts(b[0]), [[0, 0], [4, 0], [4, 4], [0, 4]], 'the segment that closed it goes: 4 points, 3 segments, in path order');
  assert.equal(b[0].segs.length, 3);
  const c = E.breakSubpath(sq, [0, 2], []);
  assert.deepEqual(c, [], 'opposite corners: every side touches one of them');
  const d = E.breakSubpath(sq, [], [0, 2]);
  assert.deepEqual(d.map(pts), [[[4, 0], [4, 4]], [[0, 4], [0, 0]]], 'two opposite sides: two pieces');
  // handles stay with the end that is left
  const curve = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 1], c2: [2, 1], p: [3, 0] }, { k: 'L', p: [6, 0] }], head: [-1, 1], tail: [7, 1] };
  const cut = E.breakSubpath(curve, [], [1]);
  assert.deepEqual(cut[0].head, [-1, 1]);
  assert.equal(cut[0].tail, undefined);
});

test('AT-36 (ANC-5/6) and ST-48 (DIR-09): deleting one corner of a closed rectangle opens it; deleting a side leaves an open path with 4 anchors, 3 segments; one undo step', () => {
  const s = fresh();
  const [sq] = addAll(s, makeShapePath({ kind: 'rect', cx: 2, cy: 2, w: 4, h: 4, r: 0, rot: 0 }, STYLE));
  const start = s.doc;
  const steps0 = s.journal.length;
  const r = ok(s, 'path.deletePoints', { anchors: { [sq]: [[0, 1]] } });
  assert.equal(s.journal.length, steps0 + 1, 'ONE step');
  assert.equal(s.undoLabel(), 'Delete points');
  const sp = get(s, sq).subpaths[0];
  assert.equal(sp.closed, false, 'the rectangle is open');
  assert.equal(sp.segs.length, 2, 'the corner and the two sides that met in it are gone');
  assert.equal(get(s, sq).shape, null, 'a live shape became a plain path');
  assert.deepEqual(r.selection.items, [sq]);
  assert.deepEqual(r.selection.anchors, {}, 'no point is selected afterwards');
  assert.equal(s.undo(), true);
  assert.equal(s.doc, start, 'one undo step gives the very same document');
  // a side
  const t = fresh();
  const [r2] = addAll(t, poly([[0, 0], [4, 0], [4, 4], [0, 4]], true));
  ok(t, 'path.deleteSegments', { segments: { [r2]: [[0, 1]] } });
  assert.equal(t.undoLabel(), 'Delete segment');
  const q = get(t, r2).subpaths[0];
  assert.equal(q.closed, false);
  assert.equal(q.segs.length, 3, 'three segments');
  assert.equal(P.anchorCount(q), 4, 'and all four corners');
  assert.deepEqual(pts(q), [[4, 4], [0, 4], [0, 0], [4, 0]], 'the right side (4,0)-(4,4) was segment 1 and is gone: the path runs on from its upper end');
});

test('AT-37 (ANC-5): a middle anchor of an open path: two paths, the second a new one right above the first with the same look and layer', () => {
  const s = fresh();
  const [below, a, above] = addAll(s, poly([[0, 10], [4, 10]]), poly([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]], false, { fill: null, stroke: { color: '#00aa00', width: 0.2 } }), poly([[0, 20], [4, 20]]));
  s.setSelection({ items: [a] });
  const r = ok(s, 'path.deletePoints', { anchors: { [a]: [[0, 2]] } });
  const order = ids(s);
  assert.equal(order.length, 4);
  assert.equal(order[0], below);
  assert.equal(order[1], a, 'the first piece keeps the id and the place');
  assert.equal(order[3], above, 'the new piece sits right above it, below what was above');
  const second = get(s, order[2]);
  assert.deepEqual(pts(get(s, a).subpaths[0]), [[0, 0], [1, 0]]);
  assert.deepEqual(pts(second.subpaths[0]), [[3, 0], [4, 0]]);
  assert.deepEqual(second.style, get(s, a).style, 'same style');
  assert.notEqual(second.id, a);
  assert.deepEqual(r.selection.items, [a, order[2]], 'both pieces are selected');
  assert.equal(s.undo(), true);
  assert.equal(ids(s).length, 3, 'one undo puts the path back');
});

test('ANC-5: everything deleted deletes the path; a point or a segment of a path in a group; a compound path keeps its pieces as subpaths; locked refuses', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [1, 0], [2, 0]]));
  ok(s, 'path.deletePoints', { anchors: { [a]: [[0, 0], [0, 1], [0, 2]] } });
  assert.equal(get(s, a), undefined, 'nothing left: the path is deleted');
  const t = fresh();
  const [x, y] = addAll(t, poly([[0, 0], [1, 0], [2, 0]]), poly([[0, 5], [1, 5], [2, 5], [3, 5], [4, 5]]));
  t.setSelection({ items: [x, y] });
  t.execute('object.group', {});
  const g = t.doc.layers[0].items[0];
  ok(t, 'path.deletePoints', { anchors: { [y]: [[0, 2]] } });
  const group = findItem(t.doc, g.id).item;
  assert.equal(group.items.length, 3, 'the new piece is inside the same group, next to its first piece');
  assert.deepEqual(group.items.map((i) => i.id).slice(0, 2), [x, y]);
  // compound: two subpaths in one item
  const u = fresh();
  const [cp] = addAll(u, makePath([P.polylineSubpath([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]], false), P.polylineSubpath([[0, 9], [3, 9]], false)], STYLE));
  ok(u, 'path.deletePoints', { anchors: { [cp]: [[0, 2]] } });
  assert.equal(ids(u).length, 1);
  assert.equal(get(u, cp).subpaths.length, 3, 'subpath 0 fell in two, subpath 1 is as it was');
  // refusals
  assert.equal(u.execute('path.deletePoints', {}).ok, false);
  assert.match(u.execute('path.deletePoints', { anchors: { [cp]: [[5, 0]] } }).error, /no anchor 0 in subpath 5|no anchor/);
  assert.match(u.execute('path.deleteSegments', { segments: { [cp]: [[0, 9]] } }).error, /no segment 9/);
  ok(u, 'object.setProps', { id: cp, locked: true });
  assert.match(u.execute('path.deletePoints', { anchors: { [cp]: [[0, 0]] } }).error, /locked/);
});

test('the Delete Anchor Point action (path.deleteAnchors) still bridges the gap; only the Delete key breaks the path', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [4, 0], [4, 4], [0, 4]], true));
  ok(s, 'path.deleteAnchors', { id: a, anchors: [[0, 1]] });
  const sp = get(s, a).subpaths[0];
  assert.equal(sp.closed, true, 'the path stays closed');
  assert.equal(P.anchorCount(sp), 3, 'one point fewer, the neighbours joined');
  assert.equal(s.undoLabel(), 'Delete points');
});

test('path.deletePoints with points and segments together (a Shift selection)', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]));
  ok(s, 'path.deletePoints', { anchors: { [a]: [[0, 1]] }, segments: { [a]: [[0, 3]] } });
  assert.equal(ids(s).length, 2, 'point 1 (with segments 0 and 1) and segment 3 are gone: two pieces are left');
  assert.deepEqual(ids(s).map((id) => pts(get(s, id).subpaths[0])), [[[2, 0], [3, 0]], [[4, 0], [5, 0]]]);
});

// ───────────────────────────── Join of the chosen ends ─────────────────────────────

test('AT-68 (OBJ-1): Join with two end points selected joins exactly those, though other ends are nearer', () => {
  const s = fresh();
  // A runs (0,0)-(4,0); B runs (10,0)-(0.5,0): the nearest ends are A.start and B.end; the chosen ones are A.end and B.start
  const [a, b] = addAll(s, poly([[0, 0], [4, 0]], false, { fill: null, stroke: { color: '#111111', width: 0.1 } }), poly([[10, 0], [0.5, 0]], false, { fill: null, stroke: { color: '#222222', width: 0.2 } }));
  s.setSelection({ items: [a, b], anchors: { [a]: [[0, 1]], [b]: [[0, 0]] } });
  const r = ok(s, 'path.join', {});
  assert.equal(ids(s).length, 1);
  const sp = get(s, ids(s)[0]).subpaths[0];
  assert.equal(sp.closed, false, 'one open path, not closed');
  assert.deepEqual(pts(sp), [[0, 0], [4, 0], [10, 0], [0.5, 0]], 'A.end met B.start with a straight segment');
  assert.equal(get(s, ids(s)[0]).style.stroke.width, 0.2, 'AT-71: the topmost keeps its look');
  assert.deepEqual(r.selection.items, ids(s));
  // the other pair, chosen the other way
  const t = fresh();
  const [c, d] = addAll(t, poly([[0, 0], [4, 0]]), poly([[10, 0], [0.5, 0]]));
  t.setSelection({ items: [c, d], anchors: { [c]: [[0, 0]], [d]: [[0, 1]] } });
  ok(t, 'path.join', {});
  assert.deepEqual(pts(get(t, ids(t)[0]).subpaths[0]), [[10, 0], [0.5, 0], [0, 0], [4, 0]]);
  // explicit anchors in the params work the same
  const u = fresh();
  const [e, f] = addAll(u, poly([[0, 0], [4, 0]]), poly([[10, 0], [0.5, 0]]));
  ok(u, 'path.join', { anchors: { [e]: [[0, 1]], [f]: [[0, 0]] } });
  assert.deepEqual(pts(get(u, ids(u)[0]).subpaths[0]), [[0, 0], [4, 0], [10, 0], [0.5, 0]]);
});

test('OBJ-1: ends that coincide merge into one point; interior points in the selection are ignored; one end alone falls back to the paths', () => {
  const s = fresh();
  const [a, b] = addAll(s, poly([[0, 0], [2, 0], [4, 0]]), poly([[4.0004, 0], [6, 0], [8, 3]]));
  s.setSelection({ items: [a, b], anchors: { [a]: [[0, 1], [0, 2]], [b]: [[0, 0]] } });
  ok(s, 'path.join', {});
  const sp = get(s, ids(s)[0]).subpaths[0];
  assert.equal(P.anchorCount(sp), 5, 'merged: 3 + 3 - 1');
  assert.deepEqual(pts(sp)[2], [4, 0]);
  // one end selected: nothing to pair, the paths decide (two paths: their nearest ends)
  const t = fresh();
  const [c, d] = addAll(t, poly([[0, 0], [1, 0]]), poly([[3, 0], [2, 0]]));
  t.setSelection({ items: [c, d], anchors: { [c]: [[0, 1]] } });
  ok(t, 'path.join', {});
  assert.equal(ids(t).length, 1);
  // explicit anchors that are not ends: refused in words
  const u = fresh();
  const [e] = addAll(u, poly([[0, 0], [1, 0], [2, 0]]));
  const r = u.execute('path.join', { anchors: { [e]: [[0, 1]] } });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Select the end points of two open paths to join');
});

test('OBJ-1/3 (AT-70): the two ends of one path selected close it; with more than two ends the nearest pair on different paths joins', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [4, 0], [4, 4]]));
  s.setSelection({ items: [a], anchors: { [a]: [[0, 0], [0, 2]] } });
  ok(s, 'path.join', {});
  assert.equal(get(s, a).subpaths[0].closed, true);
  const t = fresh();
  const [b, c] = addAll(t, poly([[0, 0], [1, 0]]), poly([[1.2, 0], [5, 0]]));
  t.setSelection({ items: [b, c], anchors: { [b]: [[0, 0], [0, 1]], [c]: [[0, 0], [0, 1]] } });
  ok(t, 'path.join', {});
  assert.deepEqual(pts(get(t, ids(t)[0]).subpaths[0]), [[0, 0], [1, 0], [1.2, 0], [5, 0]], 'B.end met C.start: the nearest pair on different paths');
});

test('OBJ-2 (AT-69): whole paths selected, no points: the nearest free ends; pressing again goes on; the third stays selected between the presses', () => {
  const s = fresh();
  const [a, b, c] = addAll(s, poly([[0, 0], [1, 0]]), poly([[1.5, 0], [2.5, 0]]), poly([[3, 0], [4, 0]]));
  s.setSelection({ items: [a, b, c] });
  const r1 = ok(s, 'path.join', {});
  assert.equal(ids(s).length, 2);
  assert.equal(r1.selection.items.length, 2, 'the joined path and the one not joined yet are both still selected');
  ok(s, 'path.join', {});
  assert.equal(ids(s).length, 1);
  assert.deepEqual(pts(get(s, ids(s)[0]).subpaths[0]), [[0, 0], [1, 0], [1.5, 0], [2.5, 0], [3, 0], [4, 0]]);
  ok(s, 'path.join', {}); // a third press: the path is the only one left and closes
  assert.equal(get(s, ids(s)[0]).subpaths[0].closed, true);
});

test('AT-72 (OBJ-5): nothing to join is refused in plain words and changes nothing', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [4, 0], [4, 4]], true));
  s.setSelection({ items: [a] });
  const before = s.doc;
  const r = s.execute('path.join', {});
  assert.equal(r.ok, false);
  assert.equal(r.error, 'There is no open path to join');
  assert.equal(s.doc, before);
});

// ───────────────────────────── Average, Join and Average ─────────────────────────────

test('AT-73 (OBJ-6): Average moves the chosen points to their mean: Both to one spot, Horizontal onto one horizontal line, Vertical onto one vertical line; one undo step', () => {
  const s = fresh();
  const [a, b] = addAll(s, poly([[0, 0], [2, 1]]), poly([[3, 3], [6, 8]]));
  const sel = { [a]: [[0, 1]], [b]: [[0, 0]] };
  const start = s.doc;
  const steps0 = s.journal.length;
  ok(s, 'path.average', { anchors: sel, axis: 'both' });
  assert.equal(s.journal.length, steps0 + 1, 'ONE step');
  assert.equal(s.undoLabel(), 'Average');
  assert.deepEqual(get(s, a).subpaths[0].segs[0].p, [2.5, 2]);
  assert.deepEqual(get(s, b).subpaths[0].start, [2.5, 2]);
  assert.deepEqual(get(s, a).subpaths[0].start, [0, 0], 'other points do not move');
  s.undo();
  assert.equal(s.doc, start);
  ok(s, 'path.average', { anchors: sel, axis: 'horizontal' });
  assert.deepEqual(get(s, a).subpaths[0].segs[0].p, [2, 2], 'Horizontal: the same height, each keeps its left-right place');
  assert.deepEqual(get(s, b).subpaths[0].start, [3, 2]);
  s.undo();
  ok(s, 'path.average', { anchors: sel, axis: 'vertical' });
  assert.deepEqual(get(s, a).subpaths[0].segs[0].p, [2.5, 1], 'Vertical: the same left-right place, each keeps its height');
  assert.deepEqual(get(s, b).subpaths[0].start, [2.5, 3]);
  // Both is the default; the points' handles move with them
  const t = fresh();
  const [c] = addAll(t, makePath([{ closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 2], c2: [3, 2], p: [4, 0] }] }], STYLE));
  const [d] = addAll(t, poly([[8, 4], [9, 4]]));
  ok(t, 'path.average', { anchors: { [c]: [[0, 1]], [d]: [[0, 0]] } });
  const seg = get(t, c).subpaths[0].segs[0];
  assert.deepEqual(seg.p, [6, 2]);
  assert.deepEqual(seg.c2, [5, 4], 'the handle went along: it was (3, 2), now moved by (2, 2)');
  // refusals
  assert.equal(t.execute('path.average', { anchors: { [c]: [[0, 1]] } }).error, 'Select two or more points to average');
  assert.match(t.execute('path.average', { anchors: { [c]: [[0, 0], [0, 1]] }, axis: 'diagonal' }).error, /axis must be one of/);
  // points already together: no change, no step
  const u = fresh();
  const [e, f] = addAll(u, poly([[0, 0], [1, 1]]), poly([[1, 1], [2, 2]]));
  const n = u.journal.length;
  const r = u.execute('path.average', { anchors: { [e]: [[0, 1]], [f]: [[0, 0]] } });
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(u.journal.length, n);
});

test('AT-74 (OBJ-7): Join and Average: two end points meet at their middle and become one corner point; one undo step', () => {
  const s = fresh();
  const [a, b] = addAll(s, poly([[0, 0], [4, 0]]), poly([[5, 2], [9, 2]]));
  s.setSelection({ items: [a, b], anchors: { [a]: [[0, 1]], [b]: [[0, 0]] } });
  const r = ok(s, 'path.joinAverage', { anchors: { [a]: [[0, 1]], [b]: [[0, 0]] } });
  assert.equal(s.undoLabel(), 'Join and average');
  assert.equal(ids(s).length, 1);
  const sp = get(s, ids(s)[0]).subpaths[0];
  assert.equal(P.anchorCount(sp), 3, 'one joint, not two');
  assert.deepEqual(pts(sp), [[0, 0], [4.5, 1], [9, 2]]);
  assert.deepEqual(sp.segs.map((g) => g.k), ['L', 'L'], 'a corner point: no handles');
  assert.deepEqual(r.selection.items, ids(s));
  s.undo();
  assert.equal(ids(s).length, 2, 'one undo puts both paths back where they were');
  assert.deepEqual(get(s, a).subpaths[0].segs[0].p, [4, 0]);
  // from the selection when no anchors are given and from the paths when none are selected
  const t = fresh();
  const [c, d] = addAll(t, poly([[0, 0], [4, 0]]), poly([[5, 2], [9, 2]]));
  t.setSelection({ items: [c, d] });
  ok(t, 'path.joinAverage', {});
  assert.deepEqual(pts(get(t, ids(t)[0]).subpaths[0]), [[0, 0], [4.5, 1], [9, 2]]);
  // the two ends of one path: it closes at the middle of its ends
  const u = fresh();
  const [e] = addAll(u, poly([[0, 0], [4, 0], [4, 4], [0, 2]]));
  ok(u, 'path.joinAverage', { anchors: { [e]: [[0, 0], [0, 3]] } });
  const sp2 = get(u, e).subpaths[0];
  assert.equal(sp2.closed, true);
  assert.deepEqual(sp2.start, [0, 1]);
  assert.equal(P.anchorCount(sp2), 3);
  const bad = u.execute('path.joinAverage', { anchors: { [e]: [[0, 1]] } });
  assert.equal(bad.error, 'Select the end points of two open paths to join');
});

// ───────────────────────────── the tool, the menus, the display ─────────────────────────────

const cat = buildCatalog();
function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const click = (tool, pt, mods) => { tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };
function drag(tool, from, to, mods = {}) {
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 4; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4]);
  tool.onPointerUp(ev(mods), to);
}
const addApp = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const itemOf = (app, id) => findItem(app.doc, id)?.item;
const del = () => cat.entries.get('edit.delete');

test('AT-67 (DSL-11) and ST-42 (DIR-02): a click on a segment selects THAT segment: its two points stay unselected; Shift adds another, Shift again takes it out', () => {
  const app = makeApp();
  const [r] = addApp(app, poly([[2, 2], [8, 2], [8, 8], [2, 8]], true));
  app.setTool('direct');
  const tool = app.tool;
  app.deselect();
  click(tool, [5, 2]);
  assert.deepEqual(app.selection.items, [r]);
  assert.deepEqual(app.selection.anchors, {}, 'no point is selected');
  assert.deepEqual(segmentSelection(app), { [r]: [[0, 0]] });
  click(tool, [8, 5], { shiftKey: true });
  assert.deepEqual(segmentSelection(app)[r], [[0, 0], [0, 1]], 'Shift adds');
  click(tool, [5, 2], { shiftKey: true });
  assert.deepEqual(segmentSelection(app)[r], [[0, 1]], 'Shift on a selected segment takes it out');
  click(tool, [5, 8]);
  assert.deepEqual(segmentSelection(app), { [r]: [[0, 2]] }, 'a plain click moves the selection to that segment');
  click(tool, [15, 15]);
  assert.deepEqual(segmentSelection(app), {}, 'empty paper deselects the segment too');
  // a selection made some other way voids the remembered segment
  click(tool, [5, 2]);
  app.session.setSelection({ items: [r], anchors: { [r]: [[0, 3]] } });
  assert.deepEqual(segmentSelection(app), {});
  click(tool, [5, 2]);
  click(tool, [2, 2]); // a point
  assert.deepEqual(segmentSelection(app), {});
  assert.deepEqual(app.selection.anchors, { [r]: [[0, 0]] });
});

test('AT-36 (ANC-6), D153: a segment selected, Delete (the Edit menu entry): that segment only, its points stay as ends; one undo step "Delete segment"', () => {
  const app = makeApp();
  const [r] = addApp(app, makeShapePath({ kind: 'rect', cx: 5, cy: 5, w: 6, h: 6, r: 0, rot: 0 }, STYLE));
  app.setTool('direct');
  const tool = app.tool;
  app.deselect();
  click(tool, [5, 2]);
  const n = app.session.journal.length;
  del().run(app);
  assert.equal(app.session.journal.length, n + 1, 'one step');
  assert.equal(app.session.undoLabel(), 'Delete segment');
  const sp = itemOf(app, r).subpaths[0];
  assert.equal(sp.closed, false);
  assert.equal(sp.segs.length, 3);
  assert.equal(P.anchorCount(sp), 4, 'both points of the deleted segment are still there');
  assert.equal(itemOf(app, r).shape, null);
  assert.deepEqual(segmentSelection(app), {}, 'nothing is selected as a segment any more');
  assert.deepEqual([...app.selection.items], [r], 'the path stays selected');
  app.undo();
  assert.equal(itemOf(app, r).subpaths[0].closed, true);
  // another tool: Delete deletes the object, a stale segment is not used
  click(tool, [5, 2]);
  app.setTool('select');
  del().run(app);
  assert.equal(itemOf(app, r), undefined, 'with the Selection tool the whole object goes');
});

test('ST-48 (DIR-09), D153: a corner selected, Delete: the path opens, with two sides left; two paths when a middle point goes; the Pen-style bridging is NOT what the key does', () => {
  const app = makeApp();
  const [r, o] = addApp(app, poly([[2, 2], [8, 2], [8, 8], [2, 8]], true), poly([[10, 1], [11, 1], [12, 1], [13, 1], [14, 1]]));
  app.setTool('direct');
  const tool = app.tool;
  app.deselect();
  click(tool, [8, 2]);
  del().run(app);
  assert.equal(app.session.undoLabel(), 'Delete points');
  const sp = itemOf(app, r).subpaths[0];
  assert.equal(sp.closed, false);
  assert.equal(sp.segs.length, 2);
  app.undo();
  click(tool, [12, 1]);
  del().run(app);
  const all = app.doc.layers[0].items;
  assert.equal(all.length, 3, 'the open path became two paths');
  assert.equal(all[1].id, o);
  assert.deepEqual([...app.selection.items].sort(), [o, all[2].id].sort());
  assert.equal(app.session.journal.length, 3, 'two paths added + one Delete');
});

test('DSL-1/4: clicking a point still selects it; Delete with points and a segment selected removes all of them in one step', () => {
  const app = makeApp();
  const [r] = addApp(app, poly([[2, 2], [4, 2], [6, 2], [8, 2], [10, 2], [12, 2]]));
  app.setTool('direct');
  const tool = app.tool;
  app.deselect();
  click(tool, [4, 2]);
  assert.deepEqual(app.selection.anchors, { [r]: [[0, 1]] });
  click(tool, [9, 2], { shiftKey: true }); // a segment, with Shift
  assert.deepEqual(app.selection.anchors, { [r]: [[0, 1]] }, 'the point stays selected');
  assert.deepEqual(segmentSelection(app), { [r]: [[0, 3]] }, 'and the segment is selected too');
  const n = app.session.journal.length;
  del().run(app);
  assert.equal(app.session.journal.length, n + 1);
  assert.equal(app.doc.layers[0].items.length, 2);
});

test('DSL-4: dragging a selected segment still reshapes it, and the segment stays selected afterwards', () => {
  const app = makeApp();
  const [r] = addApp(app, poly([[2, 2], [8, 2], [8, 8]]));
  app.setTool('direct');
  const tool = app.tool;
  app.deselect();
  drag(tool, [5, 2], [5, 4]);
  const sp = itemOf(app, r).subpaths[0];
  assert.deepEqual(sp.start, [2, 4]);
  assert.deepEqual(sp.segs[0].p, [8, 4]);
  assert.deepEqual(segmentSelection(app), { [r]: [[0, 0]] }, 'still selected');
  assert.equal(app.session.journal.length, 2);
  // the arrow keys move a selected segment with its points
  assert.equal(tool.onKeyDown({ key: 'ArrowUp' }), true);
  assert.deepEqual(itemOf(app, r).subpaths[0].start, [2, 4 + app.prefs.nudge]);
  assert.deepEqual(segmentSelection(app), { [r]: [[0, 0]] });
});

test('DSL-15 / DIR-11: Alt+click on a path selects all its points; Alt+drag moves a copy and leaves the original', () => {
  const app = makeApp();
  const [r] = addApp(app, poly([[2, 2], [8, 2], [8, 8]]));
  app.setTool('direct');
  const tool = app.tool;
  app.deselect();
  click(tool, [5, 2], { altKey: true });
  assert.deepEqual(app.selection.anchors, { [r]: [[0, 0], [0, 1], [0, 2]] }, 'every point of the path');
  assert.deepEqual(segmentSelection(app), {});
  app.deselect();
  drag(tool, [5, 2], [6, 5], { altKey: true });
  const all = app.doc.layers[0].items;
  assert.equal(all.length, 2, 'a copy was made');
  assert.deepEqual(itemOf(app, r).subpaths[0].start, [2, 2], 'the original did not move');
  assert.deepEqual(all[1].subpaths[0].start, [3, 5], 'the copy moved by the drag');
  assert.equal(app.session.undoLabel(), 'Move');
});

test('AT-61/62 (DISP-1/2/3): a selected point shows its own handles and the handles of its neighbours that belong to the segments touching it', () => {
  // three smooth points A(0,0) B(4,0) C(8,0), each with handles 1 away along the x axis, and a fourth D(12,0)
  const curve = makePath([{
    closed: false,
    start: [0, 0],
    segs: [
      { k: 'C', c1: [1, 1], c2: [3, 1], p: [4, 0] },
      { k: 'C', c1: [5, -1], c2: [7, -1], p: [8, 0] },
      { k: 'C', c1: [9, 1], c2: [11, 1], p: [12, 0] },
    ],
  }], STYLE);
  const calls = { arcs: [], rects: [] };
  const ctx = {
    save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    arc(x, y) { calls.arcs.push([x, y]); },
    fillRect(x, y) { calls.rects.push([x, y]); }, strokeRect() {},
  };
  const view = { w: 2000, h: 2000, s: 100, toScreen: (p) => [p[0] * 100 + 50, 1000 - p[1] * 100] };
  const handleEnds = (opts) => {
    calls.arcs = [];
    drawAnchors(ctx, view, curve, '#2f8fd8', opts);
    return calls.arcs.map(([x, y]) => [Math.round(x - 0.5 - 50) / 100, Math.round(1000 - (y - 0.5)) / 100]).sort((a, b) => a[0] - b[0]);
  };
  // the second point selected, with its neighbours' facing handles: its own (3,1) and (5,-1), the first point's out (1,1), the third point's in (7,-1)
  const key = new Set(['0:1']);
  const own = handleEnds({ selected: key, handlesOf: key });
  assert.deepEqual(own, [[3, 1], [5, -1]], 'before: only its own two');
  const withNeighbours = handleEnds({ selected: key, handlesOf: key, around: key });
  assert.deepEqual(withNeighbours, [[1, 1], [3, 1], [5, -1], [7, -1]], 'DISP-3: and the neighbours handles on the two segments that touch it');
  // a selected segment shows the handles at both of its ends
  const seg = handleEnds({ segments: [[0, 1]] });
  assert.deepEqual(seg, [[5, -1], [7, -1]]);
  // the last point has one neighbour only
  const last = new Set(['0:3']);
  assert.deepEqual(handleEnds({ selected: last, handlesOf: last, around: last }), [[9, 1], [11, 1]]);
});

test('DIR-10/11 (ST-49): hovering a point or a segment is noticed (the tool draws it and says so in its cursor); leaving clears it', () => {
  const app = makeApp();
  const [r] = addApp(app, poly([[2, 2], [8, 2], [8, 8]]));
  app.setTool('direct');
  const tool = app.tool;
  app.select([r]);
  tool.onPointerMove(ev(), [15, 15]);
  assert.equal(tool.over, null);
  const idle = tool.cursor();
  tool.onPointerMove(ev(), [8.02, 2.01]);
  assert.equal(tool.over.kind, 'anchor');
  assert.deepEqual([tool.over.s, tool.over.a], [0, 1]);
  const overAnchor = tool.cursor();
  assert.notEqual(overAnchor, idle, 'the cursor over a point is not the idle one');
  assert.notEqual(overAnchor, 'move', 'and not the generic move cursor');
  tool.onPointerMove(ev(), [5, 2.01]);
  assert.equal(tool.over.kind, 'segment');
  assert.equal(tool.over.i, 0);
  tool.onPointerLeave();
  assert.equal(tool.over, null);
  assert.equal(tool.cursor(), idle);
  // hint rules
  assert.ok(tool.hint.length <= 91);
  assert.ok(tool.tip.length > 0);
});

test('OBJ-1/6/7 in the Object menu: Join takes the selected points; Average… needs two points; Join and Average needs an open path; shortcuts', () => {
  const app = makeApp();
  const [a, b] = addApp(app, poly([[1, 1], [5, 1]]), poly([[12, 1], [5.5, 1]]));
  const join = cat.entries.get('path.join');
  const avg = cat.entries.get('path.average');
  const ja = cat.entries.get('path.joinAverage');
  assert.equal(avg.label, 'Average…');
  assert.equal(avg.shortcut, 'Ctrl+Alt+J');
  assert.equal(ja.label, 'Join and Average');
  assert.equal(ja.shortcut, 'Ctrl+Alt+Shift+J');
  assert.equal(cat.keys.get('ctrl+alt+j'), avg);
  assert.equal(cat.keys.get('ctrl+alt+shift+j'), ja);
  app.session.setSelection({ items: [a, b], anchors: { [a]: [[0, 1]] } });
  assert.equal(avg.enabled(app), false, 'one point is not enough');
  app.session.setSelection({ items: [a, b], anchors: { [a]: [[0, 1]], [b]: [[0, 0]] } });
  assert.equal(avg.enabled(app), true);
  assert.equal(ja.enabled(app), true);
  join.run(app);
  assert.equal(app.doc.layers[0].items.length, 1);
  assert.deepEqual(pts(app.doc.layers[0].items[0].subpaths[0]), [[1, 1], [5, 1], [12, 1], [5.5, 1]], 'the chosen ends, not the nearer ones');
  assert.equal(app.session.undoLabel(), 'Join');
  // Join and Average from the menu entry
  const app2 = makeApp();
  const [c, d] = addApp(app2, poly([[1, 1], [5, 1]]), poly([[6, 3], [10, 3]]));
  app2.session.setSelection({ items: [c, d], anchors: { [c]: [[0, 1]], [d]: [[0, 0]] } });
  ja.run(app2);
  assert.deepEqual(pts(app2.doc.layers[0].items[0].subpaths[0]), [[1, 1], [5.5, 2], [10, 3]]);
  assert.equal(app2.session.undoLabel(), 'Join and average');
});
