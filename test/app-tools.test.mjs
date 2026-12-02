// Part B, the point and path tools without a window: Direct Selection, Anchor Point, Scissors, Pencil and Eyedropper, driven by pointer events
// in inches (Y up) through the real commands. What each press, drag and key does to the drawing and the selection, that a drag is only a preview
// until release (ONE command, ONE undo step), and what each tool says when it cannot act. e2e/editor-direct.mjs and editor-draw.mjs do the
// same with the real mouse in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { createDoc, makePath, makeShapePath } from '../src/core/doc/model.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const pointNear = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);
const cloneJson = (v) => JSON.parse(JSON.stringify(v));
const thin = { fill: null, stroke: { color: '#000000', width: 1 / 72 } };
const L = (x, y) => ({ k: 'L', p: [x, y] });
const poly = (points, closed = false, style = thin) => makePath([{ closed, start: points[0], segs: points.slice(1).map(([x, y]) => L(x, y)) }], style);
/** Two curves that meet smoothly at (5, 1): handles (4, 3) in and (6, -1) out lie on one line through the point. */
const curve = () => makePath([{ closed: false, start: [1, 1], segs: [{ k: 'C', c1: [2, 3], c2: [4, 3], p: [5, 1] }, { k: 'C', c1: [6, -1], c2: [8, -1], p: [9, 1] }] }], thin);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const items = (app) => app.doc.layers[0].items;
const item = (app, id) => items(app).find((i) => i.id === id);
const steps = (app) => app.session.journal.length;
const use = (app, id) => { app.setTool(id); return app.tool; };
const click = (tool, pt, mods) => { tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };
/** Press at `from`, move in steps to `to`, release (or stay down with `hold`). */
function drag(tool, from, to, { hold = false, ...mods } = {}) {
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 4; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4]);
  if (!hold) tool.onPointerUp(ev(mods), to);
}
const anchorsOf = (app, id) => (app.selection.anchors[id] || []).map(([s, a]) => `${s}:${a}`).sort();

// ───────────────────────────── Direct Selection ─────────────────────────────

test('Direct Selection: a click on an anchor point selects it alone; Shift adds another and takes a selected one out again', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const tool = use(app, 'direct');
  app.deselect();
  click(tool, [5, 1]);
  assert.deepEqual([...app.selection.items], [id]);
  assert.deepEqual(anchorsOf(app, id), ['0:1']);
  click(tool, [5, 4], { shiftKey: true });
  assert.deepEqual(anchorsOf(app, id), ['0:1', '0:2'], 'Shift adds');
  click(tool, [5, 1], { shiftKey: true });
  assert.deepEqual(anchorsOf(app, id), ['0:2'], 'Shift on a selected one takes it out');
  click(tool, [1, 1]);
  assert.deepEqual(anchorsOf(app, id), ['0:0'], 'a plain click selects that one only');
  assert.equal(steps(app), 1, 'selecting is not a step in the history');
});

test('Direct Selection: a click on empty paper deselects; Shift keeps the selection; Escape deselects too', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const tool = use(app, 'direct');
  click(tool, [5, 1]);
  click(tool, [15, 15], { shiftKey: true });
  assert.deepEqual(anchorsOf(app, id), ['0:1']);
  click(tool, [15, 15]);
  assert.deepEqual([...app.selection.items], []);
  click(tool, [5, 1]);
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  assert.deepEqual([...app.selection.items], []);
  assert.equal(tool.onKeyDown({ key: 'Escape' }), false, 'nothing left to deselect: the key is not used');
});

test('Direct Selection: a drag on an anchor moves it, ONE command on release, and only a preview until then', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const tool = use(app, 'direct');
  const before = cloneJson(app.doc);
  const n = steps(app);
  drag(tool, [5, 4], [7, 6], { hold: true });
  assert.deepEqual(app.doc, before, 'the drawing is untouched while the button is down');
  assert.equal(steps(app), n);
  const shown = app.preview.replace.get(id);
  assert.ok(pointNear(shown.subpaths[0].segs[1].p, [7, 6]), `the preview shows the point where it would land: ${shown.subpaths[0].segs[1].p}`);
  tool.onPointerUp(ev(), [7, 6]);
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Move points');
  assert.deepEqual(item(app, id).subpaths[0].segs[1], shown.subpaths[0].segs[1], 'release makes what the preview showed');
  assert.equal(app.preview, null);
});

test('Direct Selection: the selected anchors of several paths move together in ONE step', () => {
  const app = makeApp();
  const [a, b] = addAll(app, poly([[1, 1], [5, 1]]), poly([[1, 6], [5, 6]]));
  const tool = use(app, 'direct');
  app.deselect();
  click(tool, [5, 1]);
  click(tool, [5, 6], { shiftKey: true });
  const n = steps(app);
  drag(tool, [5, 1], [6, 2]);
  assert.equal(steps(app), n + 1, 'one step for both paths');
  assert.ok(pointNear(item(app, a).subpaths[0].segs[0].p, [6, 2]));
  assert.ok(pointNear(item(app, b).subpaths[0].segs[0].p, [6, 7]), 'the other path\'s selected point moved by the same amount');
  assert.ok(pointNear(item(app, a).subpaths[0].start, [1, 1]) && pointNear(item(app, b).subpaths[0].start, [1, 6]), 'the points that were not selected stayed');
});

test('Direct Selection: Shift holds the move of a point to a 45 degree direction', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1]]));
  const tool = use(app, 'direct');
  drag(tool, [5, 1], [8, 1.6], { shiftKey: true });
  const p = item(app, id).subpaths[0].segs[0].p;
  assert.ok(near(p[1], 1, 1e-9) && p[0] > 7.9, `held flat: ${p}`);
});

test('Direct Selection: a drag on a handle moves that handle; a smooth point keeps its twin in line, Alt breaks the twin', () => {
  const app = makeApp();
  const [id] = addAll(app, curve());
  const tool = use(app, 'direct');
  app.session.setSelection({ items: [id], anchors: { [id]: [[0, 1]] } });
  drag(tool, [6, -1], [7, 0]); // the out handle of the smooth point at (5, 1)
  let segs = item(app, id).subpaths[0].segs;
  assert.ok(pointNear(segs[1].c1, [7, 0]), `the handle went to the pointer: ${segs[1].c1}`);
  const twin = segs[0].c2;
  const cross = (segs[1].c1[0] - 5) * (twin[1] - 1) - (segs[1].c1[1] - 1) * (twin[0] - 5);
  assert.ok(near(cross, 0, 1e-9), `the twin is still in line with it: ${twin}`);
  app.session.undo();
  app.session.setSelection({ items: [id], anchors: { [id]: [[0, 1]] } });
  drag(tool, [6, -1], [7, 0], { altKey: true });
  segs = item(app, id).subpaths[0].segs;
  assert.ok(pointNear(segs[1].c1, [7, 0]));
  assert.ok(pointNear(segs[0].c2, [4, 3]), `Alt: the twin stayed where it was: ${segs[0].c2}`);
  assert.deepEqual(anchorsOf(app, id), ['0:1'], 'the selected point is still selected after its handle moved');
});

test('Direct Selection: a drag on a line segment moves both its ends; the rest of the path stays', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const tool = use(app, 'direct');
  app.deselect();
  const n = steps(app);
  drag(tool, [3, 1], [3, 2]);
  assert.equal(steps(app), n + 1);
  const sp = item(app, id).subpaths[0];
  assert.ok(pointNear(sp.start, [1, 2]) && pointNear(sp.segs[0].p, [5, 2]), `both ends of the segment moved up: ${sp.start} ${sp.segs[0].p}`);
  assert.ok(pointNear(sp.segs[1].p, [5, 4]), 'the far point stayed');
});

test('Direct Selection: a drag inside a filled path moves the whole path (object.move)', () => {
  const app = makeApp();
  const [id] = addAll(app, makeShapePath({ kind: 'rect', cx: 5, cy: 5, w: 4, h: 4, r: 0, rot: 0 }, { fill: { color: '#cc0000' }, stroke: null }));
  const tool = use(app, 'direct');
  app.deselect();
  drag(tool, [5, 5], [7, 6]);
  assert.equal(app.session.undoLabel(), 'Move');
  assert.ok(near(item(app, id).shape.cx, 7) && near(item(app, id).shape.cy, 6), 'the rectangle moved by the drag');
});

test('Direct Selection: a box drag selects every anchor inside it; Shift adds to what is selected', () => {
  const app = makeApp();
  const [a, b] = addAll(app, poly([[1, 1], [3, 1], [3, 3]]), poly([[6, 6], [8, 6], [8, 8]]));
  const tool = use(app, 'direct');
  app.deselect();
  drag(tool, [0, 0], [4, 4]);
  assert.deepEqual([...app.selection.items], [a]);
  assert.deepEqual(anchorsOf(app, a), ['0:0', '0:1', '0:2']);
  drag(tool, [5, 5], [9, 7], { shiftKey: true });
  assert.deepEqual(anchorsOf(app, b), ['0:0', '0:1'], 'the second box added its points (the one above its top edge is out)');
  assert.deepEqual(anchorsOf(app, a), ['0:0', '0:1', '0:2'], 'and kept the first');
  assert.equal(steps(app), 2, 'selecting is not a step');
});

test('Direct Selection: the arrow keys nudge the selected anchors (Shift: the big step); with no anchors selected, the objects', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const tool = use(app, 'direct');
  app.deselect();
  click(tool, [5, 1]);
  const nudge = app.prefs.nudge;
  assert.equal(tool.onKeyDown({ key: 'ArrowRight' }), true);
  assert.ok(pointNear(item(app, id).subpaths[0].segs[0].p, [5 + nudge, 1]));
  tool.onKeyDown({ key: 'ArrowUp', shiftKey: true });
  assert.ok(pointNear(item(app, id).subpaths[0].segs[0].p, [5 + nudge, 1 + nudge * app.prefs.bigNudge]), 'Shift: the big nudge');
  assert.equal(tool.onKeyDown({ key: 'ArrowLeft', ctrlKey: true }), false, 'Ctrl+arrow is not a nudge');
  app.session.setSelection({ items: [id], anchors: {} });
  tool.onKeyDown({ key: 'ArrowDown' });
  assert.ok(pointNear(item(app, id).subpaths[0].start, [1, 1 - nudge]), 'no anchors selected: the whole path moves');
});

test('Direct Selection: Escape during a drag drops it and keeps the selection', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1]]));
  const tool = use(app, 'direct');
  drag(tool, [5, 1], [8, 4], { hold: true });
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  tool.onPointerUp(ev(), [8, 4]);
  assert.ok(pointNear(item(app, id).subpaths[0].segs[0].p, [5, 1]), 'the point did not move');
  assert.equal(app.preview, null);
  assert.deepEqual(anchorsOf(app, id), ['0:1']);
});

// ───────────────────────────── Anchor Point ─────────────────────────────

test('Anchor Point: a click on a smooth point makes it a corner (both handles drawn in), on a corner it does nothing', () => {
  const app = makeApp();
  const [id] = addAll(app, curve());
  const tool = use(app, 'anchor-point');
  const n = steps(app);
  click(tool, [5, 1]);
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Convert anchor point');
  const segs = item(app, id).subpaths[0].segs;
  assert.ok(pointNear(segs[0].c2, [5, 1]) && pointNear(segs[1].c1, [5, 1]), 'both handles lie on the point now');
  click(tool, [5, 1]);
  assert.equal(steps(app), n + 1, 'a click on a corner has nothing to turn');
});

test('Anchor Point: a drag from a corner makes it smooth: the handle follows the pointer and its twin is the mirror', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 3], [9, 1]]));
  const tool = use(app, 'anchor-point');
  const n = steps(app);
  drag(tool, [5, 3], [6, 4]);
  assert.equal(steps(app), n + 1);
  const segs = item(app, id).subpaths[0].segs;
  assert.ok(pointNear(segs[1].c1, [6, 4]), `out handle at the pointer: ${segs[1].c1}`);
  assert.ok(pointNear(segs[0].c2, [4, 2]), `the twin is its mirror: ${segs[0].c2}`);
});

test('Anchor Point: Shift holds the handle a drag pulls out to a 45 degree direction', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 3], [9, 1]]));
  const tool = use(app, 'anchor-point');
  drag(tool, [5, 3], [8, 3.6], { shiftKey: true });
  const out = item(app, id).subpaths[0].segs[1].c1;
  assert.ok(near(out[1], 3, 1e-9) && out[0] > 7.9, `flat: ${out}`);
});

test('Anchor Point: a drag on a handle moves that handle alone, and the point stays selected', () => {
  const app = makeApp();
  const [id] = addAll(app, curve());
  const tool = use(app, 'anchor-point');
  app.session.setSelection({ items: [id], anchors: { [id]: [[0, 1]] } });
  const n = steps(app);
  drag(tool, [6, -1], [7, 0]);
  assert.equal(steps(app), n + 1);
  const segs = item(app, id).subpaths[0].segs;
  assert.ok(pointNear(segs[1].c1, [7, 0]));
  assert.ok(pointNear(segs[0].c2, [4, 3]), `the other handle stayed: ${segs[0].c2}`);
  assert.deepEqual(anchorsOf(app, id), ['0:1']);
});

test('Anchor Point: a press on a point of a path that is not selected selects that path and that point; a press on nothing deselects', () => {
  const app = makeApp();
  const [a] = addAll(app, curve());
  addAll(app, poly([[1, 8], [5, 8]]));
  const tool = use(app, 'anchor-point');
  app.deselect();
  tool.onPointerDown(ev(), [5, 1]);
  assert.deepEqual([...app.selection.items], [a]);
  assert.deepEqual(anchorsOf(app, a), ['0:1']);
  tool.onPointerUp(ev(), [5, 1]);
  click(tool, [15, 15]);
  assert.deepEqual([...app.selection.items], []);
});

test('Anchor Point: Escape during a drag drops it', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 3], [9, 1]]));
  const tool = use(app, 'anchor-point');
  const before = cloneJson(item(app, id));
  drag(tool, [5, 3], [6, 4], { hold: true });
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  tool.onPointerUp(ev(), [6, 4]);
  assert.deepEqual(item(app, id), before);
  assert.equal(app.preview, null);
});

// ───────────────────────────── Scissors ─────────────────────────────

test('Scissors: a click on a segment of an open path cuts it there into two paths', () => {
  const app = makeApp();
  addAll(app, poly([[1, 1], [9, 1]]));
  const tool = use(app, 'scissors');
  const n = steps(app);
  click(tool, [4, 1.02]);
  assert.equal(steps(app), n + 1);
  assert.equal(items(app).length, 2);
  const [first, second] = items(app);
  assert.ok(pointNear(first.subpaths[0].start, [1, 1]) && pointNear(first.subpaths[0].segs.at(-1).p, [4, 1], 1e-9), `the first piece runs to the cut: ${JSON.stringify(first.subpaths[0])}`);
  assert.ok(pointNear(second.subpaths[0].start, [4, 1], 1e-9) && pointNear(second.subpaths[0].segs.at(-1).p, [9, 1]), 'the second piece runs from the cut to the end');
});

test('Scissors: near a point it cuts at the point', () => {
  const app = makeApp();
  addAll(app, poly([[1, 1], [5, 1], [9, 1]]));
  const tool = use(app, 'scissors');
  click(tool, [5.03, 1.04]);
  assert.equal(items(app).length, 2);
  assert.ok(pointNear(items(app)[0].subpaths[0].segs.at(-1).p, [5, 1]), 'the cut is exactly at the point');
  assert.ok(pointNear(items(app)[1].subpaths[0].start, [5, 1]));
});

test('Scissors: a closed path becomes one open path that starts and ends at the cut', () => {
  const app = makeApp();
  addAll(app, poly([[1, 1], [5, 1], [5, 4], [1, 4], [1, 1]], true));
  const tool = use(app, 'scissors');
  click(tool, [3, 1]);
  assert.equal(items(app).length, 1);
  const sp = items(app)[0].subpaths[0];
  assert.equal(sp.closed, false);
  assert.ok(pointNear(sp.start, [3, 1], 1e-9) && pointNear(sp.segs.at(-1).p, [3, 1], 1e-9), 'it starts and ends at the cut');
});

test('Scissors: the end of an open path cannot be cut, and a click on nothing does nothing', () => {
  const app = makeApp();
  addAll(app, poly([[1, 1], [9, 1]]));
  const tool = use(app, 'scissors');
  const n = steps(app);
  click(tool, [1, 1]);
  assert.equal(steps(app), n, 'nothing cut at the first end');
  assert.ok(app.toasts.some((t) => t.kind === 'error' && t.text.length > 10), `it says why: ${JSON.stringify(app.toasts)}`);
  click(tool, [9, 1]);
  assert.equal(steps(app), n);
  click(tool, [5, 9]);
  assert.equal(steps(app), n);
  assert.equal(items(app).length, 1);
});

test('Scissors: a drag is not a click; moving over a path marks where a click would cut', () => {
  const app = makeApp();
  addAll(app, poly([[1, 1], [9, 1]]));
  const tool = use(app, 'scissors');
  tool.onPointerDown(ev(), [4, 1]);
  tool.onPointerUp(ev(), [5, 1]);
  assert.equal(items(app).length, 1, 'a press and release far apart cut nothing');
  tool.onPointerMove(ev(), [6, 1.02]);
  assert.ok(pointNear(tool.mark, [6, 1], 1e-9), `the ring is where the cut would be: ${tool.mark}`);
  assert.ok(app.hoverId, 'and the path is highlighted');
  tool.onPointerMove(ev(), [6, 5]);
  assert.equal(tool.mark, null);
});

// ───────────────────────────── Eyedropper ─────────────────────────────

const painted = (color, stroke) => makeShapePath({ kind: 'rect', cx: 0, cy: 0, w: 2, h: 2, r: 0, rot: 0 }, { fill: { color }, stroke: stroke ? { color: stroke, width: 0.05 } : null, opacity: 1 });

test('Eyedropper: with nothing selected it says what to do and changes nothing', () => {
  const app = makeApp();
  addAll(app, painted('#cc0000', '#00aa00'));
  app.deselect();
  const tool = use(app, 'eyedropper');
  const n = steps(app);
  tool.onPointerDown(ev(), [0, 0]);
  assert.equal(steps(app), n);
  assert.ok(app.toasts.some((t) => t.kind === 'warn' && /select/i.test(t.text)), JSON.stringify(app.toasts));
});

test('Eyedropper: a click on an object copies its fill, line and opacity onto the selection in ONE step', () => {
  const app = makeApp();
  const source = makeShapePath({ kind: 'rect', cx: 12, cy: 12, w: 2, h: 2, r: 0, rot: 0 }, { fill: { color: '#0000cc' }, stroke: { color: '#00aa00', width: 0.05 }, opacity: 0.5 });
  const [target, from] = addAll(app, makeShapePath({ kind: 'rect', cx: 6, cy: 6, w: 2, h: 2, r: 0, rot: 0 }, { fill: { color: '#cc0000' }, stroke: null }), source);
  app.select([target]);
  const tool = use(app, 'eyedropper');
  const n = steps(app);
  tool.onPointerDown(ev(), [12, 12]);
  assert.equal(steps(app), n + 1);
  const style = item(app, target).style;
  assert.equal(style.fill.color, '#0000cc');
  assert.equal(style.stroke.color, '#00aa00');
  assert.equal(style.opacity, 0.5);
  assert.equal(item(app, from).style.fill.color, '#0000cc', 'the object it copied from is as it was');
});

test('Eyedropper: Shift copies only the colour under the pointer as the fill; on the line it is the line\'s colour', () => {
  const app = makeApp();
  const [target, from] = addAll(app, makeShapePath({ kind: 'rect', cx: 6, cy: 6, w: 2, h: 2, r: 0, rot: 0 }, { fill: { color: '#cc0000' }, stroke: { color: '#111111', width: 0.1 } }), makeShapePath({ kind: 'rect', cx: 12, cy: 12, w: 4, h: 4, r: 0, rot: 0 }, { fill: { color: '#0000cc' }, stroke: { color: '#00aa00', width: 0.1 } }));
  app.select([target]);
  const tool = use(app, 'eyedropper');
  tool.onPointerDown(ev({ shiftKey: true }), [12, 12]); // inside: the fill
  assert.equal(item(app, target).style.fill.color, '#0000cc');
  assert.equal(item(app, target).style.stroke.color, '#111111', 'the line of the target stayed');
  tool.onPointerDown(ev({ shiftKey: true }), [14, 12.5]); // on the right edge: the line
  assert.equal(item(app, target).style.fill.color, '#00aa00', 'the colour of the line becomes the fill');
  assert.ok(from);
});

test('Eyedropper: a click on nothing changes nothing', () => {
  const app = makeApp();
  const [target] = addAll(app, painted('#cc0000'));
  app.select([target]);
  const tool = use(app, 'eyedropper');
  const n = steps(app);
  tool.onPointerDown(ev(), [15, 15]);
  assert.equal(steps(app), n);
});

// ───────────────────────────── Pencil ─────────────────────────────

const wave = (n) => Array.from({ length: n + 1 }, (_, i) => [2 + (10 * i) / n, 5 + Math.sin((i / n) * Math.PI * 2)]);
function stroke(tool, points, mods = {}) {
  tool.onPointerDown(ev(mods), points[0]);
  for (const p of points.slice(1)) tool.onPointerMove(ev(mods), p);
  tool.onPointerUp(ev(mods), points.at(-1));
}

test('Pencil: a stroke becomes ONE path with far fewer points than the pointer made, a line and no fill', () => {
  const app = makeApp();
  const tool = use(app, 'pencil');
  const points = wave(120);
  const n = steps(app);
  stroke(tool, points);
  assert.equal(steps(app), n + 1);
  assert.equal(items(app).length, 1);
  const path = items(app)[0];
  assert.equal(path.subpaths[0].closed, false);
  assert.ok(path.subpaths[0].segs.length < points.length / 4, `fitted: ${path.subpaths[0].segs.length} segments for ${points.length} samples`);
  assert.equal(path.style.fill ?? null, null, 'no fill');
  assert.ok(path.style.stroke && path.style.stroke.width > 0, 'a line');
  assert.ok(pointNear(path.subpaths[0].start, points[0], 1e-6) && pointNear(path.subpaths[0].segs.at(-1).p, points.at(-1), 1e-6), 'it begins and ends where the stroke did');
});

test('Pencil: Fidelity changes the fit: a bigger number gives fewer points', () => {
  const countFor = (tol) => {
    const app = makeApp();
    app.setPrefs({ pencilTol: tol });
    stroke(use(app, 'pencil'), wave(160));
    return items(app)[0].subpaths[0].segs.length;
  };
  const fine = countFor(0.5);
  const loose = countFor(12);
  assert.ok(loose < fine, `0.5 px gives ${fine} segments, 12 px gives ${loose}`);
});

test('Pencil: Alt at the end closes the path; ending a long stroke on its own start closes it too; a short stroke ending near its start does not', () => {
  const circle = (r, n) => Array.from({ length: n + 1 }, (_, i) => [8 + r * Math.cos((i / n) * Math.PI * 2), 8 + r * Math.sin((i / n) * Math.PI * 2)]);
  let app = makeApp();
  stroke(use(app, 'pencil'), circle(2, 60).slice(0, 45), { altKey: true });
  assert.equal(items(app)[0].subpaths[0].closed, true, 'Alt closes');
  app = makeApp();
  stroke(use(app, 'pencil'), circle(2, 60));
  assert.equal(items(app)[0].subpaths[0].closed, true, 'a stroke that comes back to its start closes');
  app = makeApp();
  stroke(use(app, 'pencil'), circle(0.05, 20)); // a tiny scribble: less than the length that counts as having gone round
  assert.equal(items(app)[0].subpaths[0].closed, false);
});

test('Pencil: a click draws nothing; Escape drops a stroke', () => {
  const app = makeApp();
  const tool = use(app, 'pencil');
  tool.onPointerDown(ev(), [4, 4]);
  tool.onPointerUp(ev(), [4, 4]);
  assert.equal(items(app).length, 0);
  tool.onPointerDown(ev(), [4, 4]);
  for (const p of wave(30)) tool.onPointerMove(ev(), p);
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  tool.onPointerUp(ev(), [8, 4]);
  assert.equal(items(app).length, 0, 'the dropped stroke drew nothing');
  assert.equal(tool.line, null);
});
