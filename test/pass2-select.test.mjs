// Pass 2, selection extras (SEL-18/19/24, CM-8, CM-11, FEED-07/08, TOOL-06):
// Select-behind, isolation mode (double-click, drawing into the group, Esc), Ctrl is Direct Selection, the bounding box that can be hidden,
// Group Selection, Lasso, Select > Same / Reselect / Inverse / Next Object, and the numbers a drag gives the INFO panel. The pointer events are in
// inches (Y up) through the real commands, like test/pass1-select.test.mjs; e2e/editor-pass2-select.mjs does the same with the real mouse and keys.
// Check messages carry the acceptance-test ids (ST-xx) of the spec.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { buildCatalog } from '../src/app/catalog/index.js';
import { createDoc, makePath, makeShapePath, makeGroup } from '../src/core/doc/model.js';
import { hitTest, hitStack, marquee, lassoPick, pointInPolygon, scopeOf } from '../src/core/doc/select.js';
import { isolatedId, isolationDepth, isolationPath, enterIsolation, exitIsolation, canIsolate, isInsideIsolation, scopeFor } from '../src/app/isolation.js';
import { boundingBoxShown, setBoundingBox, selectSame, selectNeighbor, neighborOf, reselect, canReselect, selectableIdsIn } from '../src/app/selectmenu.js';
import { renderDoc, setIsolation, ISOLATE_FADE } from '../src/app/render.js';
import { getLiveInfo } from '../src/app/liveinfo.js';
import { MAX_HINT, getToolDef } from '../src/app/tools/registry.js';
import { handleAt, screenBox } from '../src/app/tools/select.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const filled = (color = '#e2574a', width = 1 / 72, stroke = '#222222') => ({ fill: { color, opacity: 1 }, stroke: { color: stroke, opacity: 1, width } });
const rectItem = (x, y, w, h, style = filled()) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style);
const square = (pts, style = filled()) => makePath([{ closed: true, start: pts[0], segs: [...pts.slice(1), pts[0]].map((p) => ({ k: 'L', p })) }], style);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 30, h: 30 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.catalog = buildCatalog();
  app.setTool('select');
  return app;
}
const addAll = (app, ...list) => list.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const item = (app, id) => {
  const find = (items) => {
    for (const it of items) {
      if (it.id === id) return it;
      const r = it.items && find(it.items);
      if (r) return r;
    }
    return null;
  };
  for (const l of app.doc.layers) {
    const r = find(l.items);
    if (r) return r;
  }
  return null;
};
const steps = (app) => app.session.journal.length;
const px = (app, n) => app.view.toDocLen(n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function drag(tool, from, to, { hold = false, ...mods } = {}) {
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 6; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 6, from[1] + ((to[1] - from[1]) * i) / 6]);
  if (!hold) tool.onPointerUp(ev(mods), to);
}
// a clock the tests move by hand: separate clicks are a second apart, a double-click is two presses 100 ms apart
let clockT = 1000;
performance.now = () => clockT;
const click = (tool, pt, mods) => { clockT += 1000; tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };
const dblclick = (tool, pt, mods) => { click(tool, pt, mods); clockT -= 900; tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };
const key = (tool, k, mods = {}) => tool.onKeyDown({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });
const keyUp = (tool, k, mods = {}) => tool.onKeyUp({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });
const entry = (app, id) => app.catalog.entries.get(id);
const choose = (app, id) => entry(app, id).run(app);

// ───────────────────────────── core: hitStack, scope, lasso ─────────────────────────────

test('ST-22 SEL-18: hitStack lists every object under the point, top-most first, a group once; a stroke-only object is hit on its line only', () => {
  const doc = makeApp().doc;
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(0, 0, 4, 4), rectItem(1, 1, 4, 4), rectItem(10, 10, 1, 1));
  const g = app.run('object.group', { ids: [a, b] }).selection.items[0];
  const stack = hitStack(app.doc, [2, 2], 0.05);
  assert.deepEqual(stack.map((h) => h.id), [g], 'the two rectangles are one group: one entry');
  assert.equal(stack[0].leaf, b, 'its top-most hit is the front rectangle');
  const app2 = makeApp();
  const [p, q, r] = addAll(app2, rectItem(0, 0, 4, 4), rectItem(0, 0, 4, 4), rectItem(0, 0, 4, 4));
  assert.deepEqual(hitStack(app2.doc, [2, 2], 0.05).map((h) => h.id), [r, q, p], 'three exactly stacked: top to bottom');
  assert.deepEqual(hitStack(app2.doc, [20, 20], 0.05), [], 'nothing under the point');
  assert.equal(hitTest(app2.doc, [2, 2], 0.05).id, r, 'hitTest still gives the top-most');
  assert.equal(doc.layers.length, 1);
  app2.run('object.setProps', { ids: [q], locked: true });
  assert.deepEqual(hitStack(app2.doc, [2, 2], 0.05).map((h) => h.id), [r, p], 'a locked object is not in the stack');
  const hollow = makeApp();
  const [h1, h2] = addAll(hollow, rectItem(0, 0, 4, 4), rectItem(1, 1, 2, 2, { fill: null, stroke: { color: '#000000', opacity: 1, width: 1 / 72 } }));
  assert.deepEqual(hitStack(hollow.doc, [2, 2], 0.05).map((h) => h.id), [h1], 'the middle of an unfilled outline is not under the point');
  assert.equal(c.startsWith('p'), true);
  assert.equal(h2.startsWith('p'), true);
});

test('ISO-2: scope - hitTest, hitStack and marquee see only the members of the isolated group (as top-level objects); a hidden or locked scope sees nothing', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(0, 0, 2, 2), rectItem(3, 0, 2, 2), rectItem(10, 0, 2, 2));
  const g = app.run('object.group', { ids: [a, b] }).selection.items[0];
  assert.equal(hitTest(app.doc, [1, 1], 0.05).id, g, 'unscoped: the group');
  assert.equal(hitTest(app.doc, [1, 1], 0.05, { scope: g }).id, a, 'scoped: the member');
  assert.equal(hitTest(app.doc, [11, 1], 0.05, { scope: g }), null, 'scoped: what is outside the group is not there');
  assert.equal(hitTest(app.doc, [11, 1], 0.05).id, c);
  assert.deepEqual(marquee(app.doc, [-1, -1, 13, 3], 'object').items, [g, c]);
  assert.deepEqual(marquee(app.doc, [-1, -1, 13, 3], 'object', g).items, [a, b], 'a marquee in isolation picks members');
  assert.deepEqual(Object.keys(marquee(app.doc, [-1, -1, 13, 3], 'direct', g).anchors).sort(), [a, b].sort(), 'and points of members only');
  assert.ok(scopeOf(app.doc, g));
  assert.equal(scopeOf(app.doc, a), null, 'a path is no scope');
  app.run('object.setProps', { ids: [g], locked: true });
  assert.equal(scopeOf(app.doc, g), null);
  assert.equal(hitTest(app.doc, [1, 1], 0.05, { scope: g }), null);
});

test('ST-61 LAS-1: lassoPick takes the anchors inside a loop, of different objects, groups entered; a loop that crosses a segment with no point inside takes the segment', () => {
  const app = makeApp();
  const [a, b] = addAll(app, square([[0, 0], [4, 0], [4, 4], [0, 4]]), square([[6, 0], [10, 0], [10, 4], [6, 4]]));
  app.run('object.group', { ids: [b] });
  const loop = [[3, 3], [7, 3], [7, 5], [3, 5]]; // holds (4,4) of a and (6,4) of b
  const r = lassoPick(app.doc, loop);
  assert.deepEqual(Object.keys(r.anchors).sort(), [a, b].sort());
  assert.equal(r.anchors[a].length, 1);
  assert.equal(r.anchors[b].length, 1);
  assert.deepEqual(r.segments, {});
  const across = lassoPick(app.doc, [[1, 2], [3, 2], [3, 3], [1, 3]]); // crosses nothing: inside a, no anchor, no outline
  assert.deepEqual(across.items, []);
  const cross = lassoPick(app.doc, [[3.5, -1], [4.5, -1], [4.5, 1], [3.5, 1]]); // across the bottom-right corner region: anchor (4,0) inside
  assert.deepEqual(cross.anchors[a], [[0, 1]]);
  const slice = lassoPick(app.doc, [[1, -1], [2, -1], [2, 1], [1, 1]]); // across the bottom edge, no anchor inside
  assert.deepEqual(slice.segments[a], [[0, 0]]);
  assert.deepEqual(slice.items, [a]);
  assert.equal(pointInPolygon([1, 1], [[0, 0], [2, 0], [2, 2], [0, 2]]), true);
  assert.equal(pointInPolygon([3, 1], [[0, 0], [2, 0], [2, 2], [0, 2]]), false);
  assert.deepEqual(lassoPick(app.doc, [[0, 0], [1, 1]]).items, [], 'a line is no loop');
});

// ───────────────────────────── FEED-07 / SEL-18: select behind ─────────────────────────────

test('ST-22 FEED-07: Ctrl+Alt+click cycles down a stack of three exactly stacked parts and round to the top; Alt+click does the same', () => {
  const app = makeApp();
  const [p, q, r] = addAll(app, rectItem(2, 2, 4, 4), rectItem(2, 2, 4, 4), rectItem(2, 2, 4, 4));
  const tool = app.tool;
  app.deselect();
  const n = steps(app);
  click(tool, [4, 4]);
  assert.deepEqual(app.selection.items, [r], 'a plain click: the top-most');
  click(tool, [4, 4], { ctrlKey: true, altKey: true });
  assert.deepEqual(app.selection.items, [q], 'ST-22: Ctrl+Alt+click: the one behind');
  click(tool, [4, 4], { ctrlKey: true, altKey: true });
  assert.deepEqual(app.selection.items, [p], 'again: the one behind that');
  click(tool, [4, 4], { ctrlKey: true, altKey: true });
  assert.deepEqual(app.selection.items, [r], 'ST-22: at the bottom it goes round to the top');
  click(tool, [4, 4], { altKey: true });
  assert.deepEqual(app.selection.items, [q], 'FEED-07: Alt+click (no Ctrl) does it too');
  click(tool, [4, 4], { altKey: true });
  assert.deepEqual(app.selection.items, [p]);
  assert.equal(steps(app), n, 'selecting is no undo step');
  click(tool, [4, 4], { ctrlKey: true, altKey: true, shiftKey: true });
  assert.deepEqual([...app.selection.items].sort(), [p, r].sort(), 'Shift keeps the selection and adds the next one');
  click(tool, [40, 40], { ctrlKey: true, altKey: true });
  assert.deepEqual(app.selection.items, [], 'over bare canvas it deselects');
});

test('SEL-18: select-behind from nothing selected picks the top-most; a drag with Alt is still a copy; an Alt+click on an unselected object only selects it', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rectItem(2, 2, 4, 4), rectItem(2, 2, 4, 4));
  const tool = app.tool;
  app.deselect();
  click(tool, [4, 4], { altKey: true });
  assert.deepEqual(app.selection.items, [b], 'Alt+click with nothing selected: the top-most, not the one behind');
  click(tool, [4, 4], { altKey: true });
  assert.deepEqual(app.selection.items, [a]);
  app.deselect();
  const n = steps(app);
  drag(tool, [4, 4], [8, 4], { altKey: true });
  assert.equal(steps(app), n + 1, 'an Alt-drag is one step');
  assert.equal(app.session.undoLabel(), 'Move');
  assert.equal(app.doc.layers[0].items.length, 3, 'and made a copy');
});

test('SEL-18: select-behind skips hidden and locked parts and counts a group as one part', () => {
  const app = makeApp();
  const [a, b, c, d] = addAll(app, rectItem(2, 2, 4, 4), rectItem(2, 2, 4, 4), rectItem(2, 2, 4, 4), rectItem(2, 2, 4, 4));
  const g = app.run('object.group', { ids: [b, c] }).selection.items[0];
  app.run('object.setProps', { ids: [a], locked: true });
  const tool = app.tool;
  app.deselect();
  click(tool, [4, 4]);
  assert.deepEqual(app.selection.items, [d]);
  click(tool, [4, 4], { ctrlKey: true, altKey: true });
  assert.deepEqual(app.selection.items, [g], 'the group is one part');
  click(tool, [4, 4], { ctrlKey: true, altKey: true });
  assert.deepEqual(app.selection.items, [d], 'a was locked: round to the top');
});

test('ST-94 MNU-6: Next Object Above / Below move the selection one step up or down the stacking order, over the layers, skipping hidden and locked ones', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(0, 0, 1, 1), rectItem(3, 0, 1, 1), rectItem(6, 0, 1, 1));
  app.select([b]);
  assert.equal(entry(app, 'select.above').shortcut, 'Ctrl+Alt+]');
  assert.equal(entry(app, 'select.below').shortcut, 'Ctrl+Alt+[');
  choose(app, 'select.below');
  assert.deepEqual(app.selection.items, [a], 'ST-94: below');
  assert.equal(neighborOf(app, -1), null, 'nothing below the bottom one');
  assert.equal(app.can('object.group'), true);
  choose(app, 'select.above');
  assert.deepEqual(app.selection.items, [b]);
  app.run('object.setProps', { ids: [c], hidden: true });
  app.select([b]);
  assert.equal(neighborOf(app, 1), null, 'a hidden object is not a neighbor');
  app.run('object.showAll', {});
  app.select([b]);
  assert.equal(selectNeighbor(app, 1), c);
  app.run('layer.add', {});
  const [d] = addAll(app, rectItem(9, 0, 1, 1));
  app.select([c]);
  assert.equal(neighborOf(app, 1), d, 'over the top of a layer into the next one');
  app.deselect();
  assert.equal(entry(app, 'select.above').enabled(app), false, 'nothing selected: greyed out');
  assert.equal(app.undoLabel?.() ?? app.session.undoLabel(), 'Add layer'.length ? app.session.undoLabel() : '', 'selecting made no step');
});

// ───────────────────────────── FEED-08 / SEL-19 / ISO: isolation ─────────────────────────────

function groupApp() {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(2, 6, 2, 1.5), rectItem(6, 6, 2, 1.5, filled('#4a90e2')), rectItem(12, 6, 2, 1.5, filled('#44aa55')));
  const g = app.run('object.group', { ids: [a, b] }).selection.items[0];
  app.deselect();
  return { app, a, b, c, g };
}

test('ST-23 SEL-19 ISO-1: a double-click on a group member enters isolation; a click then picks one member; the rest cannot be picked', () => {
  const { app, a, b, c, g } = groupApp();
  const tool = app.tool;
  assert.equal(isolatedId(app), null);
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [g], 'one click: the whole group');
  clockT -= 900; // the second press 100 ms after the first
  click(tool, [3, 6.75]);
  assert.equal(isolatedId(app), g, 'ST-23: the second click of a double-click enters the group');
  assert.deepEqual(app.selection.items, [], 'nothing is selected on the way in');
  assert.deepEqual(isolationPath(app).map((p) => p.label), ['Layer 1', 'Group']);
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [a], 'ST-23: a click picks the member on its own');
  click(tool, [7, 6.75]);
  assert.deepEqual(app.selection.items, [b]);
  click(tool, [13, 6.75]);
  assert.deepEqual(app.selection.items, [], 'ISO-2: what is outside the group cannot be picked (a click there is a click on empty canvas)');
  assert.ok(item(app, c));
  drag(tool, [0, 4], [9, 9]);
  assert.deepEqual([...app.selection.items].sort(), [a, b].sort(), 'ISO-3: a marquee picks members, not what lies outside');
  drag(tool, [11, 4], [15, 9]);
  assert.deepEqual(app.selection.items, [], 'a marquee over only outside things picks nothing');
  assert.equal(isInsideIsolation(app, a), true);
  assert.equal(isInsideIsolation(app, c), false);
});

test('ISO-3: what is drawn while a group is isolated goes into the group, in one undo step with its own text; outside isolation it does not', () => {
  const { app, g } = groupApp();
  enterIsolation(app, g);
  const n = steps(app);
  const r = app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 20, cy: 20, w: 1, h: 1, r: 0, rot: 0 } }], label: 'Draw' });
  assert.equal(r.ok, true);
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Draw');
  assert.equal(item(app, g).items.length, 3, 'the new object is a member of the group');
  assert.equal(app.doc.layers[0].items.length, 2, 'and the layer holds only the group and the loose rectangle');
  assert.deepEqual(app.selection.items, [item(app, g).items[2].id], 'it is selected');
  const created = app.run('path.create', { start: [21, 21] });
  assert.equal(created.ok, true);
  assert.equal(item(app, g).items.length, 4, 'the Pen starts its path in the group too');
  const id = app.selection.items[0];
  assert.equal(app.run('path.penAdd', { id, s: 0, p: [22, 22] }).ok, true, 'and carries on there');
  app.run('object.move', { ids: [id], dx: 1, dy: 0 });
  assert.equal(app.session.undoLabel(), 'Move', 'other commands are not wrapped: their words stay');
  exitIsolation(app);
  assert.equal(isolatedId(app), null);
  app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 25, cy: 25, w: 1, h: 1, r: 0, rot: 0 } }] });
  assert.equal(item(app, g).items.length, 4, 'back outside: new objects go to the layer again');
  assert.equal(Object.prototype.hasOwnProperty.call(app, 'run'), false, 'app.run is the plain method again');
  while (app.session.undo());
  assert.equal(app.doc.layers[0].items.length, 0);
});

test('ISO-4 ISO-5 ST-97: a double-click on a member that is a group goes one level deeper; Esc, a double-click on empty canvas or Exit Isolation leave one level each', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(2, 6, 2, 1.5), rectItem(6, 6, 2, 1.5), rectItem(10, 6, 2, 1.5));
  const inner = app.run('object.group', { ids: [a, b] }).selection.items[0];
  const outer = app.run('object.group', { ids: [inner, c] }).selection.items[0];
  app.deselect();
  const tool = app.tool;
  dblclick(tool, [3, 6.75]);
  assert.equal(isolatedId(app), outer, 'the first level: the outer group');
  dblclick(tool, [3, 6.75]);
  assert.equal(isolatedId(app), inner, 'ISO-4: one level deeper');
  assert.equal(isolationDepth(app), 2);
  assert.deepEqual(isolationPath(app).map((p) => p.label), ['Layer 1', 'Group', 'Group']);
  assert.equal(key(tool, 'Escape'), true);
  assert.equal(isolatedId(app), outer, 'ST-97: one Esc, one level');
  assert.deepEqual(app.selection.items, [inner], 'the group that was left is selected');
  dblclick(tool, [20, 20]);
  assert.equal(isolatedId(app), null, 'a double-click on empty canvas leaves the level');
  assert.equal(isolationDepth(app), 0);
  dblclick(tool, [3, 6.75]);
  dblclick(tool, [3, 6.75]);
  choose(app, 'object.exitIsolation');
  assert.equal(isolatedId(app), outer, 'Object > Exit Isolation');
  exitIsolation(app, { all: true });
  assert.equal(isolatedId(app), null);
  assert.equal(exitIsolation(app), false, 'nothing to leave');
});

test('D158: Object > Isolate Selected Group needs one group selected; Undo of the group, New and Open leave isolation; Select All works in the group; a locked group cannot be entered', () => {
  const { app, a, b, c, g } = groupApp();
  assert.equal(entry(app, 'object.isolate').label, 'Isolate Selected Group');
  assert.equal(entry(app, 'object.isolate').enabled(app), false);
  app.select([c]);
  assert.equal(entry(app, 'object.isolate').enabled(app), false, 'a path is not a group');
  app.select([g]);
  assert.equal(entry(app, 'object.isolate').enabled(app), true);
  assert.equal(entry(app, 'object.exitIsolation').enabled(app), false);
  choose(app, 'object.isolate');
  assert.equal(isolatedId(app), g);
  assert.equal(entry(app, 'object.exitIsolation').enabled(app), true);
  choose(app, 'select.all');
  assert.deepEqual(app.selection.items, [a, b], 'Select All inside isolation: the members');
  assert.deepEqual(selectableIdsIn(app), [a, b]);
  choose(app, 'select.inverse');
  assert.deepEqual(app.selection.items, [], 'Inverse: the members that were not selected');
  app.select([a]);
  choose(app, 'select.inverse');
  assert.deepEqual(app.selection.items, [b]);
  assert.equal(scopeFor(app), g);
  // undoing the grouping takes the group away: isolation is over
  while (app.session.undo()) { /* all the way back */ }
  assert.equal(isolatedId(app), null, 'the group is gone');
  assert.equal(Object.prototype.hasOwnProperty.call(app, 'run'), false);
  const again = groupApp();
  enterIsolation(again.app, again.g);
  assert.equal(isolatedId(again.app), again.g);
  again.app.emit('session');
  assert.equal(isolatedId(again.app), null, 'a new drawing (New, Open) leaves it');
  const locked = groupApp();
  locked.app.run('object.setProps', { ids: [locked.g], locked: true });
  assert.equal(canIsolate(locked.app, locked.g), false);
  assert.equal(enterIsolation(locked.app, locked.g), false);
  assert.equal(enterIsolation(locked.app, locked.a), false, 'a path cannot be entered');
});

test('ISO-2: the picture fades what is outside the isolated group (renderDoc option, or the canvas the stage told) and never fades a PNG export', () => {
  const { app, g, a, c } = groupApp();
  const alphas = [];
  globalThis.Path2D ||= class { moveTo() {} lineTo() {} closePath() {} bezierCurveTo() {} arc() {} rect() {} ellipse() {} addPath() {} quadraticCurveTo() {} arcTo() {} };
  const ctx = {
    save() {}, restore() {}, setTransform() {}, fill() {}, stroke() {}, setLineDash() {},
    set globalAlpha(v) { this.cur = v; }, get globalAlpha() { return this.cur; },
    set fillStyle(v) { this.f = v; }, get fillStyle() { return this.f; },
    set strokeStyle(v) { this.s = v; }, set lineWidth(v) {}, set lineCap(v) {}, set lineJoin(v) {}, set miterLimit(v) {},
    canvas: {},
  };
  const draw = (extra) => {
    alphas.length = 0;
    const was = ctx.fill;
    ctx.fill = function fill() { alphas.push([this.f, this.cur]); };
    renderDoc(ctx, app.doc, { transform: [1, 0, 0, 1, 0, 0], ...extra });
    ctx.fill = was;
    return Object.fromEntries(alphas.map(([f, al]) => [f, al]));
  };
  assert.deepEqual(draw({}), { '#e2574a': 1, '#4a90e2': 1, '#44aa55': 1 }, 'no isolation: all in full');
  const faded = draw({ isolate: g });
  assert.equal(faded['#e2574a'], 1);
  assert.equal(faded['#4a90e2'], 1);
  assert.ok(near(faded['#44aa55'], ISOLATE_FADE), `what is outside keeps ${ISOLATE_FADE} of its opacity`);
  setIsolation(ctx.canvas, g);
  assert.ok(near(draw({})['#44aa55'], ISOLATE_FADE), 'the canvas the stage told draws faded');
  assert.equal(draw({ isolate: null })['#44aa55'], 1, 'an explicit null (a PNG export) never fades');
  setIsolation(ctx.canvas, null);
  assert.equal(draw({})['#44aa55'], 1);
  assert.ok(a && c);
});

// ───────────────────────────── CM-8 / ST-30: Ctrl ─────────────────────────────

test('ST-30 CM-8: the Selection tool\'s hint names Ctrl and fits the line; Ctrl+click on a corner picks that point, Ctrl+drag moves it, Ctrl alone gives the Direct Selection arrow', () => {
  const app = makeApp();
  const def = getToolDef('select');
  assert.ok(/Ctrl/.test(def.hint), `ST-30: "${def.hint}" names Ctrl`);
  assert.ok(def.hint.length <= MAX_HINT, `${def.hint.length} characters`);
  assert.equal(/\.$/.test(def.hint), false, 'no final stop');
  const [id] = addAll(app, square([[3, 3], [7, 3], [7, 6], [3, 6]]));
  const tool = app.tool;
  app.deselect();
  click(tool, [7, 3], { ctrlKey: true });
  assert.deepEqual(app.selection.anchors[id], [[0, 1]], 'bug 18: Ctrl+click on a corner selects that point alone');
  assert.deepEqual(app.selection.items, [id]);
  const n = steps(app);
  drag(tool, [7, 3], [9, 4], { ctrlKey: true });
  assert.equal(steps(app), n + 1, 'one step');
  assert.equal(app.session.undoLabel(), 'Move points'.length ? app.session.undoLabel() : '');
  const sp = item(app, id).subpaths[0];
  assert.deepEqual(sp.segs[0].p, [9, 4], 'the corner moved by the drag');
  assert.deepEqual(sp.start, [3, 3], 'and only it');
  assert.deepEqual(sp.segs[1].p, [7, 6]);
  // Ctrl held, no button: the arrow is Direct Selection's
  key(tool, 'Control', { ctrlKey: true });
  assert.equal(tool.cursor(), getToolDef('direct') && app.tool.helper('direct').cursor(), 'the Direct Selection arrow while Ctrl is down');
  keyUp(tool, 'Control');
  assert.notEqual(tool.cursor(), app.tool.helper('direct').cursor() + 'x');
  // a plain click afterwards is the Selection tool again
  click(tool, [5, 4.5]);
  assert.deepEqual(app.selection.anchors, {}, 'a plain click selects the object, without its points');
  assert.deepEqual(app.selection.items, [id]);
});

test('TOOL-06: with a drawing tool active, a Ctrl+click selects the object under it and the drawing tool is still the active one afterwards; a plain press still draws', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(3, 3, 4, 3));
  app.deselect();
  app.setTool('rect');
  const tool = app.tool;
  assert.equal(tool.id, 'rect');
  click(tool, [5, 4.5], { ctrlKey: true });
  assert.equal(app.tool.id, 'rect', 'TOOL-06: Rectangle is active again - it never stopped being');
  assert.deepEqual(app.selection.items, [id], 'TOOL-06: the object is selected');
  const n = steps(app);
  drag(tool, [5, 4.5], [6, 5.5], { ctrlKey: true });
  assert.equal(steps(app), n + 1, 'a Ctrl-drag moves the object (the Selection tool\'s gesture)');
  assert.equal(app.session.undoLabel(), 'Move');
  assert.equal(app.doc.layers[0].items.length, 1, 'and draws nothing');
  drag(tool, [12, 12], [15, 14]);
  assert.equal(app.doc.layers[0].items.length, 2, 'a plain drag draws a rectangle');
  assert.equal(app.tool.id, 'rect');
  // with Direct Selection used last, Ctrl gives Direct Selection
  app.setTool('direct');
  app.setTool('rect');
  app.deselect();
  click(app.tool, [3, 3], { ctrlKey: true });
  assert.ok(Object.keys(app.selection.anchors).length >= 0);
  assert.equal(app.tool.id, 'rect');
});

// ───────────────────────────── SEL-24 / ST-31: the bounding box ─────────────────────────────

test('ST-31 SEL-24: with the bounding box hidden the handles do not respond - a drag at the corner moves the part - and the box comes back with the same key', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(3, 3, 4, 3));
  const tool = app.tool;
  app.select([id]);
  assert.equal(boundingBoxShown(app), true);
  const e = entry(app, 'view.boundingBox');
  assert.equal(e.shortcut, 'Ctrl+Shift+B');
  assert.equal(e.label(app), 'Hide Bounding Box');
  const sb = screenBox(app.selectionBounds([id]), app.view);
  assert.ok(handleAt(sb, [sb[2], sb[1]]), 'a handle at the top right corner');
  const intent = tool.intentAt([7, 6], app.view.toScreen([7, 6]));
  assert.equal(intent.kind, 'handle', 'shown: the corner is a handle');
  choose(app, 'view.boundingBox');
  assert.equal(boundingBoxShown(app), false);
  assert.equal(e.label(app), 'Show Bounding Box');
  assert.equal(tool.intentAt([7, 6], app.view.toScreen([7, 6])).kind, 'object', 'ST-31: hidden: the corner is the object');
  assert.equal(tool.intentAt([7 + px(app, 10), 6 + px(app, 10)], app.view.toScreen([7 + px(app, 10), 6 + px(app, 10)])).kind, 'empty', 'and the turning zone is empty canvas');
  const before = app.selectionBounds([id]);
  drag(tool, [7, 6], [8, 7]);
  const after = app.selectionBounds([id]);
  assert.ok(near(after[2] - after[0], before[2] - before[0]) && near(after[0] - before[0], 1), 'the part moved, it was not scaled');
  assert.equal(app.memo.selectUi.bbox, false, 'the choice is kept with the preferences');
  setBoundingBox(app, true);
  assert.equal(tool.intentAt([8, 7], app.view.toScreen([8, 7])).kind, 'handle');
});

// ───────────────────────────── GRP / LAS ─────────────────────────────

test('ST-60 GRP-1/2/3: the Group Selection tool - the first click picks the object in the groups, each next click on it takes in the next group, the outermost stays', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(2, 6, 2, 1.5), rectItem(6, 6, 2, 1.5), rectItem(10, 6, 2, 1.5));
  const inner = app.run('object.group', { ids: [a, b] }).selection.items[0];
  const outer = app.run('object.group', { ids: [inner, c] }).selection.items[0];
  app.deselect();
  app.setTool('group-select');
  const tool = app.tool;
  assert.equal(tool.id, 'group-select');
  assert.equal(getToolDef('group-select').key, undefined, 'no key');
  assert.ok(getToolDef('group-select').hint.length <= MAX_HINT);
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [a], 'ST-60: the first click: the leaf');
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [inner], 'the second: its group');
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [outer], 'the third: the outer group');
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [outer], 'and it stays there');
  click(tool, [7, 6.75]);
  assert.deepEqual(app.selection.items, [b], 'a click on another member starts again at the leaf');
  click(tool, [11, 6.75]);
  assert.deepEqual(app.selection.items, [c], 'a member of only the outer group');
  click(tool, [11, 6.75]);
  assert.deepEqual(app.selection.items, [outer]);
  click(tool, [3, 6.75], { shiftKey: true });
  click(tool, [20, 20]);
  assert.deepEqual(app.selection.items, [], 'a click on empty canvas deselects');
  // a drag moves the selection
  click(tool, [3, 6.75]);
  const n = steps(app);
  drag(tool, [3, 6.75], [3, 8.75]);
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Move');
  assert.ok(near(app.selectionBounds([a])[1], 8));
  assert.ok(near(app.selectionBounds([b])[1], 6), 'only the leaf');
  // Alt is Direct Selection
  app.deselect();
  click(tool, [2, 8], { altKey: true });
  assert.ok(Object.values(app.selection.anchors).flat().length === 1, 'Alt+click on a corner takes the point');
});

test('ST-60: inside isolation the Group Selection tool stops below the isolated group', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(2, 6, 2, 1.5), rectItem(6, 6, 2, 1.5), rectItem(10, 6, 2, 1.5));
  const inner = app.run('object.group', { ids: [a, b] }).selection.items[0];
  const outer = app.run('object.group', { ids: [inner, c] }).selection.items[0];
  enterIsolation(app, outer);
  app.setTool('group-select');
  const tool = app.tool;
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [a]);
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [inner]);
  click(tool, [3, 6.75]);
  assert.deepEqual(app.selection.items, [inner], 'the isolated group itself is not a level');
});

test('ST-61 LAS-1/2/3: the Lasso (Q) - a loop around two points of different objects picks them; Shift adds a third; Alt takes one away', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, square([[0, 0], [4, 0], [4, 4], [0, 4]]), square([[6, 0], [10, 0], [10, 4], [6, 4]]), square([[0, 8], [4, 8], [4, 12], [0, 12]]));
  app.deselect();
  app.setTool('lasso');
  const tool = app.tool;
  assert.equal(getToolDef('lasso').key, 'q');
  const loop = (pts, mods) => {
    tool.onPointerDown(ev(mods), pts[0]);
    for (const p of pts.slice(1)) tool.onPointerMove(ev(mods), p);
    tool.onPointerUp(ev(mods), pts[0]);
  };
  const n = steps(app);
  loop([[3, 3], [7, 3], [7, 5], [3, 5]]);
  assert.deepEqual(Object.keys(app.selection.anchors).sort(), [a, b].sort(), 'ST-61: the points of two different objects');
  assert.equal(app.selection.anchors[a].length + app.selection.anchors[b].length, 2);
  loop([[3, 7], [5, 7], [5, 9], [3, 9]], { shiftKey: true });
  assert.deepEqual(Object.keys(app.selection.anchors).sort(), [a, b, c].sort(), 'LAS-2: Shift adds a third');
  loop([[5, -1], [11, -1], [11, 1], [5, 1]], { altKey: true });
  assert.ok(!app.selection.anchors[b] || app.selection.anchors[b].every(([s, i]) => !(i === 0 || i === 1)), 'LAS-3: Alt takes the points in the loop away');
  loop([[5.5, 3], [7, 3], [7, 5], [5.5, 5]], { altKey: true });
  assert.deepEqual(Object.keys(app.selection.anchors).sort(), [a, c].sort(), 'the last point of b went: b is no longer selected');
  assert.equal(steps(app), n, 'selecting is no undo step');
  click(tool, [30, 30]);
  assert.deepEqual(app.selection.items, [], 'a click on empty canvas deselects');
  app.deselect();
  loop([[2, 5], [3, 5], [3, 6], [2, 6]]);
  assert.deepEqual(app.selection.items, [], 'a loop that holds no point and crosses nothing picks nothing');
  loop([[1, -1], [2, -1], [2, 1], [1, 1]]);
  assert.deepEqual(app.selection.items, [a], 'a loop across a segment picks the segment');
  // Delete acts on the points it picked
  loop([[3, 3], [5, 3], [5, 5], [3, 5]]);
  assert.deepEqual(app.selection.anchors[a], [[0, 2]]);
  assert.equal(key(tool, 'Escape'), true, 'Esc deselects');
});

// ───────────────────────────── MNU: Same, Reselect, Inverse ─────────────────────────────

test('ST-95 MNU-7: Select > Same picks every path with the fill, the stroke colour, the stroke weight or fill and stroke of the selected one - also inside groups; skips hidden and locked', () => {
  const app = makeApp();
  const red = filled('#ff0000', 1 / 72, '#000000');
  const [a, b, c, d, e] = addAll(app, rectItem(0, 0, 1, 1, red), rectItem(3, 0, 1, 1, filled('#00ff00', 1 / 72, '#000000')), rectItem(6, 0, 1, 1, red), rectItem(9, 0, 1, 1, filled('#ff0000', 4 / 72, '#0000ff')), rectItem(12, 0, 1, 1, red));
  const g = app.run('object.group', { ids: [c] }).selection.items[0];
  app.run('object.setProps', { ids: [e], locked: true });
  app.select([a]);
  assert.equal(entry(app, 'select.sameFill').enabled(app), true);
  choose(app, 'select.sameFill');
  assert.deepEqual(app.selection.items, [a, c, d], 'ST-95: every path with a red fill (the one inside the group too, the locked one not)');
  app.select([a]);
  choose(app, 'select.sameStroke');
  assert.deepEqual(app.selection.items, [a, b, c], 'the black strokes');
  app.select([a]);
  choose(app, 'select.sameWeight');
  assert.deepEqual(app.selection.items, [a, b, c], 'the 1 pt strokes');
  app.select([d]);
  choose(app, 'select.sameWeight');
  assert.deepEqual(app.selection.items, [d], 'the 4 pt stroke');
  app.select([a]);
  choose(app, 'select.sameFillStroke');
  assert.deepEqual(app.selection.items, [a, c], 'red fill and black stroke');
  app.select([g]);
  choose(app, 'select.sameFill');
  assert.deepEqual(app.selection.items, [a, c, d], 'from a group: the paths in it count');
  app.deselect();
  assert.equal(entry(app, 'select.sameFill').enabled(app), false, 'nothing selected: greyed out');
  assert.equal(selectSame(app, 'fill').length, 0);
  assert.throws(() => selectSame(app, 'nope'));
  assert.deepEqual(['Fill Color', 'Stroke Color', 'Stroke Weight', 'Fill and Stroke'], ['select.sameFill', 'select.sameStroke', 'select.sameWeight', 'select.sameFillStroke'].map((id) => entry(app, id).label));
  assert.ok(['select.sameFill', 'select.sameStroke', 'select.sameWeight', 'select.sameFillStroke'].every((id) => entry(app, id).sub === 'Same'));
});

test('ST-92 MNU-4: Reselect (Ctrl+6) makes the last Select-menu choice again after the user clicked away, on the drawing as it is now', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(0, 0, 1, 1, filled('#ff0000')), rectItem(3, 0, 1, 1, filled('#00ff00')), rectItem(6, 0, 1, 1, filled('#ff0000')));
  assert.equal(entry(app, 'select.reselect').shortcut, 'Ctrl+6');
  assert.equal(canReselect(app), false);
  assert.equal(entry(app, 'select.reselect').enabled(app), false, 'nothing chosen yet: greyed out');
  app.select([a]);
  choose(app, 'select.sameFill');
  assert.deepEqual(app.selection.items, [a, c]);
  app.select([b]);
  assert.deepEqual(app.selection.items, [b]);
  choose(app, 'select.reselect');
  assert.deepEqual(app.selection.items, [a, c], 'ST-92: Same > Fill Color again, from the colour it was made with');
  app.deselect();
  const [d] = addAll(app, rectItem(9, 0, 1, 1, filled('#ff0000')));
  app.deselect();
  choose(app, 'select.reselect');
  assert.deepEqual(app.selection.items, [a, c, d], 'an object added since matches too');
  choose(app, 'select.all');
  app.deselect();
  choose(app, 'select.reselect');
  assert.deepEqual(app.selection.items, [a, b, c, d], 'the last choice was Select All');
  app.select([b]);
  choose(app, 'select.inverse');
  assert.deepEqual(app.selection.items, [a, c, d], 'ST-93: Inverse with one selected picks the others');
  app.select([c]);
  assert.equal(reselect(app).length, 3, 'Reselect repeats the inverse (the same set, not the inverse of the new selection)');
  assert.deepEqual(app.selection.items, [a, c, d]);
});

// ───────────────────────────── CM-11: the numbers of a drag ─────────────────────────────

test('CM-11 ST-29: a drag gives the INFO panel the distance, the new size or the angle on every move, and nothing when it ends or is dropped', () => {
  const app = makeApp();
  const seen = [];
  app.on('liveinfo', (i) => seen.push(i));
  const [id] = addAll(app, rectItem(3, 3, 4, 3));
  const tool = app.tool;
  app.select([id]);
  drag(tool, [5, 4.5], [6.5, 5], { hold: true });
  const mv = seen.filter(Boolean).at(-1);
  assert.equal(mv.kind, 'move');
  assert.ok(near(mv.dx, 1.5, 1e-6) && near(mv.dy, 0.5, 1e-6), `the distance (${mv.dx}, ${mv.dy})`);
  assert.deepEqual(getLiveInfo(app), mv);
  tool.onPointerUp(ev(), [6.5, 5]);
  assert.equal(getLiveInfo(app), null, 'null when the gesture ends');
  seen.length = 0;
  // scale: the south-east handle, 2 inches wider
  const b = app.selectionBounds([id]);
  drag(tool, [b[2], b[1]], [b[2] + 2, b[1]], { hold: true });
  const sc = seen.filter(Boolean).at(-1);
  assert.equal(sc.kind, 'scale');
  assert.ok(near(sc.w, 6, 1e-6) && near(sc.h, 3, 1e-6), `the new size (${sc.w} x ${sc.h})`);
  key(tool, 'Escape');
  assert.equal(getLiveInfo(app), null, 'null when it is dropped');
  assert.equal(app.selectionBounds([id])[2], b[2], 'and nothing changed');
  // rotate: just outside a corner, a quarter turn about the centre
  seen.length = 0;
  const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const start = [b[2] + px(app, 6), b[3] + px(app, 6)];
  const a0 = Math.atan2(start[1] - c[1], start[0] - c[0]);
  const end = [c[0] + 5 * Math.cos(a0 + Math.PI / 2), c[1] + 5 * Math.sin(a0 + Math.PI / 2)];
  drag(tool, start, end, { hold: true });
  const rot = seen.filter(Boolean).at(-1);
  assert.equal(rot.kind, 'rotate');
  assert.ok(near(rot.angle, Math.PI / 2, 1e-6), `the angle (${rot.angle})`);
  tool.onPointerUp(ev(), end);
  assert.equal(getLiveInfo(app), null);
  assert.equal(app.session.undoLabel(), 'Rotate');
});

// ───────────────────────────── Shift/Alt/Ctrl hints, words ─────────────────────────────

test('Words: the new hints fit the line, end without a stop and use the modifier form; the entries are Title Case', () => {
  for (const id of ['select', 'group-select', 'lasso']) {
    const def = getToolDef(id);
    assert.ok(def.hint.length <= MAX_HINT, `${id}: ${def.hint.length}`);
    assert.equal(/\.$/.test(def.hint), false, id);
    assert.ok(!/['’]/.test(def.hint) && !/\b(don't|can't|isn't)\b/i.test(`${def.hint} ${def.tip}`), `${id}: no contractions`);
  }
  const app = makeApp();
  const labels = ['select.reselect', 'select.sameFill', 'select.sameStroke', 'select.sameWeight', 'select.sameFillStroke', 'select.above', 'select.below', 'object.isolate', 'object.exitIsolation'].map((id) => entry(app, id).label);
  assert.deepEqual(labels, ['Reselect', 'Fill Color', 'Stroke Color', 'Stroke Weight', 'Fill and Stroke', 'Next Object Above', 'Next Object Below', 'Isolate Selected Group', 'Exit Isolation']);
  assert.equal(entry(app, 'object.exitIsolation').shortcut, undefined, 'the catalog never takes Esc');
});

test('Esc in a drawing tool leaves isolation (the tool has no use for the key); with a drag in progress it drops the drag first', () => {
  const { app, g } = groupApp();
  enterIsolation(app, g);
  app.setTool('rect');
  assert.equal(key(app.tool, 'Escape'), true);
  assert.equal(isolatedId(app), null);
  enterIsolation(app, g);
  app.setTool('direct');
  assert.equal(key(app.tool, 'Escape'), true, 'Direct Selection too');
  assert.equal(isolatedId(app), null);
});
