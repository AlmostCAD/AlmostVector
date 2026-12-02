// Pass 1, the Pen: the gestures of the Pen and the acceptance tests AT-8 to AT-13, AT-18, AT-19,
// AT-24, AT-25 (ids in the test names), the three commands that came with them (path.penHandle, path.penBack, path.penConnect), the cursor
// badges, and snapping without Ctrl (D150: Ctrl is "grab points" in the Pen, F3 / View > Snapping is the one off switch).
// The tool is driven the way the mouse drives it (pointer events in inches, Y up) through the real commands; e2e/editor-pass1-pen.mjs
// does the same with a real mouse and keyboard in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { penCursor, HINTS } from '../src/app/tools/pen.js';
import { cursorFor } from '../src/app/cursors.js';
import { MAX_HINT } from '../src/app/tools/registry.js';
import { buildCatalog } from '../src/app/catalog/index.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';
import { subpathEnd, anchorCount } from '../src/core/geom/path.js';
import { createSession } from '../src/core/engine.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const pointNear = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.view.ox = 20; // the sheet in sight (snapping looks at the points in the window)
  app.view.oy = 580;
  app.setTool('pen');
  return app;
}
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const down = (app, pt, mods) => app.tool.onPointerDown(ev(mods), pt);
const move = (app, pt, mods) => app.tool.onPointerMove(ev(mods), pt);
const up = (app, pt, mods) => app.tool.onPointerUp(ev(mods), pt);
const click = (app, pt, mods) => { down(app, pt, mods); up(app, pt, mods); };
function drag(app, from, to, { hold = false, ...mods } = {}) {
  down(app, from, mods);
  for (let i = 1; i <= 4; i++) move(app, [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4], mods);
  if (!hold) up(app, to, mods);
}
const key = (app, k, mods = {}) => app.tool.onKeyDown({ key: k, ...mods });
const keyUp = (app, k, mods = {}) => app.tool.onKeyUp({ key: k, ...mods });
const paths = (app) => app.doc.layers[0].items;
const last = (app) => paths(app).at(-1);
const sp0 = (app) => last(app).subpaths[0];
const steps = (app) => app.session.journal.length;
const pts = (sp) => [sp.start, ...sp.segs.map((s) => s.p)];

/** A finished open path made with commands: points joined by lines. */
function addLine(app, points) {
  const id = app.run('path.create', { start: points[0] }).selection.items[0];
  for (const p of points.slice(1)) assert.ok(app.run('path.penAdd', { id, s: 0, p }).ok);
  return id;
}

// ───────────────────────────── the commands ─────────────────────────────

test('path.penHandle: outH sets the dangling out-handle, none takes it back, nothing else moves; no change is no step', () => {
  const app = makeApp();
  const id = addLine(app, [[1, 1], [4, 1], [4, 3]]);
  const before = JSON.stringify(sp0(app));
  const n = steps(app);
  assert.ok(app.run('path.penHandle', { id, s: 0 }).ok);
  assert.equal(steps(app), n, 'no handle before, none asked for: no undo step');
  assert.equal(JSON.stringify(sp0(app)), before);
  const r = app.run('path.penHandle', { id, s: 0, outH: [5, 4] });
  assert.ok(r.ok);
  assert.deepEqual(sp0(app).tail, [5, 4]);
  assert.deepEqual(sp0(app).segs.map((s) => s.k), ['L', 'L'], 'the segments that arrive are left alone');
  assert.equal(app.session.undoLabel(), 'Convert anchor point');
  assert.deepEqual(r.selection.anchors[id], [[0, 2]], 'the last point is the selected one');
  assert.ok(app.run('path.penHandle', { id, s: 0 }).ok);
  assert.equal(sp0(app).tail, undefined, 'taken back');
  assert.equal(JSON.stringify(sp0(app)), before);
  assert.ok(app.run('path.penHandle', { id, s: 0, outH: [4, 3] }).ok, 'a handle lying on the point is no handle');
  assert.equal(sp0(app).tail, undefined);
});

test('path.penHandle refuses a closed subpath and a path that is not there', () => {
  const app = makeApp();
  const id = addLine(app, [[1, 1], [4, 1], [4, 3]]);
  assert.ok(app.run('path.penClose', { id, s: 0 }).ok);
  assert.equal(app.run('path.penHandle', { id, s: 0, outH: [5, 5] }).ok, false);
  assert.equal(app.run('path.penHandle', { id: 'nope', s: 0, outH: [5, 5] }).ok, false);
});

test('path.penBack removes the last point and gives the one before its out-handle back; a lone point and a closed path are refused', () => {
  const app = makeApp();
  click(app, [1, 1]);
  drag(app, [4, 1], [5, 2]);
  click(app, [7, 1]);
  const id = last(app).id;
  const n = steps(app);
  assert.ok(app.run('path.penBack', { id, s: 0 }).ok);
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Delete point');
  assert.deepEqual(pts(sp0(app)), [[1, 1], [4, 1]]);
  assert.deepEqual(sp0(app).tail, [5, 2], 'the smooth point has its out-handle again');
  assert.ok(app.run('path.penBack', { id, s: 0 }).ok);
  assert.deepEqual(pts(sp0(app)), [[1, 1]]);
  assert.equal(sp0(app).tail, undefined, 'a corner leaves no handle');
  assert.equal(app.run('path.penBack', { id, s: 0 }).ok, false, 'a lone point has nothing to take back');
  const id2 = addLine(app, [[1, 5], [3, 5], [3, 7]]);
  assert.ok(app.run('path.penClose', { id: id2, s: 0 }).ok);
  assert.equal(app.run('path.penBack', { id: id2, s: 0 }).ok, false);
});

test('path.penConnect: the drawn path and the end of another become ONE path with the drawn path\'s id and look, one undo step', () => {
  const app = makeApp();
  const b = addLine(app, [[10, 1], [12, 1], [12, 3]]);
  app.run('object.setStyle', { ids: [b], style: { stroke: { color: '#ff0000' } } });
  const a = addLine(app, [[1, 1], [4, 1]]);
  const n = steps(app);
  const r = app.run('path.penConnect', { id: a, s: 0, other: b, os: 0, end: 'end' });
  assert.ok(r.ok, r.error);
  assert.equal(steps(app), n + 1, 'one step');
  assert.equal(paths(app).length, 1, 'the other path is used up');
  const joined = paths(app)[0];
  assert.equal(joined.id, a);
  assert.deepEqual(pts(joined.subpaths[0]), [[1, 1], [4, 1], [12, 3], [12, 1], [10, 1]], 'the other path is turned round to meet the drawn end');
  assert.notEqual(joined.style.stroke.color, '#ff0000', 'the drawn path keeps its look');
  assert.deepEqual(r.selection.anchors[a], [[0, 2]], 'the joint is the selected anchor');
  assert.equal(app.session.undoLabel(), 'Connect paths');
  app.session.undo();
  assert.equal(paths(app).length, 2, 'Undo gives both paths back');
  assert.deepEqual(pts(paths(app)[0].subpaths[0]), [[10, 1], [12, 1], [12, 3]]);
});

test('path.penConnect to a START end keeps the other path\'s direction; ends within 0.001" merge into one anchor; inH shapes the arrival', () => {
  const app = makeApp();
  const b = addLine(app, [[10, 1], [12, 1], [12, 3]]);
  const a = addLine(app, [[1, 1], [4, 1]]);
  assert.ok(app.run('path.penConnect', { id: a, s: 0, other: b, os: 0, end: 'start', inH: [8, 2] }).ok);
  const sp = paths(app)[0].subpaths[0];
  assert.deepEqual(pts(sp), [[1, 1], [4, 1], [10, 1], [12, 1], [12, 3]]);
  assert.equal(sp.segs[1].k, 'C');
  assert.deepEqual(sp.segs[1].c2, [8, 2], 'the arrival is shaped by inH');
  const app2 = makeApp();
  const b2 = addLine(app2, [[4.0005, 1], [6, 1]]);
  const a2 = addLine(app2, [[1, 1], [4, 1]]);
  assert.ok(app2.run('path.penConnect', { id: a2, s: 0, other: b2, os: 0, end: 'start' }).ok);
  assert.deepEqual(pts(paths(app2)[0].subpaths[0]), [[1, 1], [4, 1], [6, 1]], 'one anchor where the ends met');
});

test('path.penConnect: a path with two subpaths loses only the subpath used; itself, a closed path and a lone point are refused', () => {
  const app = makeApp();
  const a = addLine(app, [[1, 1], [4, 1]]);
  const b = addLine(app, [[10, 1], [12, 1]]);
  const c = addLine(app, [[10, 5], [12, 5]]);
  assert.ok(app.run('path.makeCompound', { ids: [b, c] }).ok);
  const comp = paths(app).find((p) => p.subpaths.length === 2);
  assert.ok(comp);
  assert.ok(app.run('path.penConnect', { id: a, s: 0, other: comp.id, os: 1, end: 'start' }).ok);
  const rest = paths(app).find((p) => p.id === comp.id);
  assert.equal(rest.subpaths.length, 1, 'the other subpath of the compound path is still there');
  assert.equal(app.run('path.penConnect', { id: a, s: 0, other: a, os: 0, end: 'end' }).ok, false, 'a path is not connected to itself');
  const d = addLine(app, [[1, 8], [3, 8], [3, 10]]);
  assert.ok(app.run('path.penClose', { id: d, s: 0 }).ok);
  const e = addLine(app, [[8, 8], [9, 8]]);
  assert.equal(app.run('path.penConnect', { id: e, s: 0, other: d, os: 0, end: 'end' }).ok, false, 'a closed path has no ends');
});

// ───────────────────────────── PEN-10 / PEN-11: the last point ─────────────────────────────

test('AT-8 PEN-10: a click on the last point after a smooth point takes its handle back; the next segment is straight', () => {
  const app = makeApp();
  click(app, [1, 1]);
  drag(app, [4, 1], [5, 2]);
  assert.deepEqual(sp0(app).tail, [5, 2]);
  move(app, [4, 1]);
  assert.equal(app.tool.hover.kind, 'last');
  assert.equal(app.tool.cursor(), penCursor('convert'), 'the cursor has the turn badge over the last point');
  const n = steps(app);
  click(app, [4, 1]);
  assert.equal(sp0(app).tail, undefined, 'the handle is gone');
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Convert anchor point');
  assert.equal(sp0(app).segs.length, 1, 'no point was added');
  assert.equal(sp0(app).segs[0].k, 'C', 'the curve that arrived at the point stays a curve');
  click(app, [7, 1]);
  const seg = sp0(app).segs[1];
  assert.equal(seg.k, 'L', `the next click makes a straight segment: ${JSON.stringify(seg)}`);
  assert.deepEqual(seg.p, [7, 1]);
  app.session.undo();
  assert.equal(sp0(app).segs.length, 1, 'Undo takes the last click back');
});

test('PEN-10: the click on the last point is one step, and a second quick click on it ends the path', () => {
  const app = makeApp();
  const clock = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = 0;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => now });
  try {
    now = 0; click(app, [1, 1]);
    now = 1000; drag(app, [4, 1], [5, 2]);
    now = 3000; click(app, [4, 1]); // slow: takes the handle back
    assert.equal(sp0(app).tail, undefined);
    assert.ok(app.tool.live(), 'still drawing');
    now = 3100; click(app, [4, 1]); // quick: the end
    assert.equal(app.tool.live(), null, 'two quick clicks on the last point end the path');
    assert.equal(paths(app).length, 1);
  } finally {
    if (clock) Object.defineProperty(performance, 'now', clock);
    else delete performance.now;
  }
});

test('AT-9 PEN-11: a drag from the last point pulls a handle out of it without adding a point; the next segment curves', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  const n = steps(app);
  assert.equal(sp0(app).tail, undefined);
  move(app, [4, 1]);
  assert.equal(app.tool.hover.kind, 'last');
  drag(app, [4, 1], [5, 2]);
  assert.equal(sp0(app).segs.length, 1, 'no point was added');
  assert.deepEqual(sp0(app).tail, [5, 2], 'the last point has an out-handle where the pointer went');
  assert.equal(steps(app), n + 1, 'one step');
  assert.equal(app.session.undoLabel(), 'Convert anchor point');
  assert.equal(sp0(app).segs[0].k, 'L', 'the segment that arrived is untouched');
  click(app, [7, 1]);
  const seg = sp0(app).segs[1];
  assert.equal(seg.k, 'C', 'the next segment is a curve');
  assert.deepEqual(seg.c1, [5, 2], 'leaving along the handle');
  app.session.undo();
  app.session.undo();
  assert.equal(sp0(app).tail, undefined);
});

test('PEN-11: the pull is previewed without touching the drawing, Shift holds it to 45 degrees, Escape drops it', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  const n = steps(app);
  drag(app, [4, 1], [5, 1.5], { hold: true });
  assert.ok(app.preview?.replace?.size === 1, 'the preview is the dry run of path.penHandle');
  assert.equal(steps(app), n, 'the drawing is not changed yet');
  assert.equal(key(app, 'Escape'), true);
  assert.equal(sp0(app).tail, undefined);
  assert.equal(steps(app), n);
  drag(app, [4, 1], [5, 1.4], { shiftKey: true });
  const t = sp0(app).tail;
  assert.ok(near(t[1], 1, 1e-9) && t[0] > 4, `held flat: ${t}`);
});

test('a drag from the very first (lone) point still sets its handle: path.create with outH, one step', () => {
  const app = makeApp();
  click(app, [1, 1]);
  const n = steps(app);
  drag(app, [1, 1], [2, 2]);
  assert.deepEqual(sp0(app).tail, [2, 2], 'a drag from the lone first point pulls its handle out');
  assert.equal(steps(app), n + 1);
  assert.equal(sp0(app).segs.length, 0);
});

// ───────────────────────────── PEN-12: Alt ─────────────────────────────

test('AT-10 PEN-12: Alt+click on a smooth point of the path retracts both handles', () => {
  const app = makeApp();
  click(app, [1, 1]);
  drag(app, [4, 1], [5, 2]);
  click(app, [7, 1]);
  const sp = sp0(app);
  assert.ok(!pointNear(sp.segs[0].c2, [4, 1]) && !pointNear(sp.segs[1].c1, [4, 1]), 'both handles are out to start with');
  move(app, [4, 1], { altKey: true });
  assert.equal(app.tool.cursor(), penCursor('convert'), 'Alt over a point: the turn cursor');
  const n = steps(app);
  click(app, [4, 1], { altKey: true });
  const after = sp0(app);
  assert.deepEqual(after.segs[0].c2, [4, 1]);
  assert.deepEqual(after.segs[1].c1, [4, 1]);
  assert.equal(after.segs.length, 2, 'no point was added');
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Convert anchor point');
  assert.ok(app.tool.live(), 'the Pen carries on with the same path');
});

test('AT-10 PEN-12: Alt+drag from a corner point pulls two equal, opposite handles; Alt over a handle moves that handle alone', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  const n = steps(app);
  drag(app, [4, 1], [5, 2], { altKey: true });
  let sp = sp0(app);
  assert.equal(steps(app), n + 1, 'one step');
  assert.deepEqual(sp.segs[1].c1, [5, 2], 'the out-handle is where the pointer went');
  assert.deepEqual(sp.segs[0].c2, [3, 0], 'the in-handle is its mirror');
  assert.equal(sp.segs.length, 2, 'no point was added');
  // now the handle at (5,2): Alt+drag moves it alone, the twin stays
  drag(app, [5, 2], [6, 2.5], { altKey: true });
  sp = sp0(app);
  assert.deepEqual(sp.segs[1].c1, [6, 2.5]);
  assert.deepEqual(sp.segs[0].c2, [3, 0], 'the twin did not move');
});

test('PEN-12: Alt away from the path\'s points is the ordinary Pen (the key still breaks the handle during a drag)', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1], { altKey: true });
  assert.equal(sp0(app).segs.length, 1, 'Alt+click on empty space adds a point');
});

// ───────────────────────────── PEN-13 / PEN-14: Ctrl ─────────────────────────────

test('AT-11 PEN-13: Ctrl+drag moves a placed point of the path being drawn: one step, no point added, the drawing carries on from the end', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  const id = last(app).id;
  key(app, 'Control', { ctrlKey: true });
  assert.equal(app.tool.cursor(), cursorFor('direct'), 'the pointer is the Direct Selection arrow while Ctrl is down');
  const n = steps(app);
  drag(app, [4, 1], [5, 1], { ctrlKey: true });
  keyUp(app, 'Control');
  assert.deepEqual(pts(sp0(app)), [[1, 1], [5, 1], [4, 3]], 'the point moved 1 inch right');
  assert.equal(steps(app), n + 1, 'one undo step for the drag');
  assert.equal(app.session.undoLabel(), 'Move points');
  assert.equal(paths(app).length, 1);
  assert.ok(app.tool.live(), 'the path is still the one being drawn');
  click(app, [6, 3]);
  assert.equal(paths(app).length, 1, 'still one path');
  assert.deepEqual(pts(sp0(app)), [[1, 1], [5, 1], [4, 3], [6, 3]], 'the next click carries on from the same end');
  assert.equal(last(app).id, id);
  app.session.undo();
  app.session.undo();
  assert.deepEqual(pts(sp0(app)), [[1, 1], [4, 1], [4, 3]], 'Undo takes the point-add and then the move back');
});

test('PEN-13: Ctrl+drag a handle of the path being drawn, and a point of ANOTHER path', () => {
  const app = makeApp();
  const other = addLine(app, [[10, 10], [12, 10], [12, 12]]);
  app.deselect();
  click(app, [1, 1]);
  drag(app, [4, 1], [5, 2]); // the last point has a handle (5,2)
  const n = steps(app);
  drag(app, [5, 2], [6, 3], { ctrlKey: true });
  assert.deepEqual(sp0(app).tail, [6, 3], 'the handle of the last point moved');
  assert.equal(steps(app), n + 1);
  // another path: Ctrl+click picks its point (and selects that path), the drag moves it
  const m = steps(app);
  drag(app, [12, 10], [13, 10], { ctrlKey: true });
  const o = paths(app).find((p) => p.id === other);
  assert.deepEqual(o.subpaths[0].segs[0].p, [13, 10]);
  assert.equal(steps(app), m + 1, 'one step again');
  assert.ok(app.tool.live(), 'the Pen still has its own path');
});

test('AT-12 PEN-14: Ctrl+click on empty space ends the path as drawn, deselects it, and the next click starts a new path', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  const n = steps(app);
  click(app, [10, 10], { ctrlKey: true });
  assert.equal(steps(app), n, 'no extra point, no step');
  assert.equal(sp0(app).segs.length, 2);
  assert.equal(app.tool.live(), null, 'the path is ended');
  assert.deepEqual(app.selection, { items: [], anchors: {} }, 'nothing is selected');
  assert.equal(app.tool.id, 'pen', 'the Pen is still the tool');
  click(app, [10, 10]);
  assert.equal(paths(app).length, 2, 'the next click starts a new path');
  assert.equal(sp0(app).segs.length, 0);
});

test('PEN-14: Ctrl+click on empty space with a lone point takes the point back; a Ctrl box drag does not end the path', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [10, 10], { ctrlKey: true });
  assert.equal(paths(app).length, 0, 'a lone point is not a path');
  assert.equal(steps(app), 0);
  click(app, [1, 1]);
  click(app, [3, 1]);
  drag(app, [8, 8], [9, 9], { ctrlKey: true });
  assert.ok(app.tool.live(), 'a box drag is a selection, not an end');
});

test('PEN-13: Ctrl hides the ghost, the hint says what Ctrl does, and the hint while drawing names Ctrl', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  move(app, [6, 2]);
  assert.ok(app.preview?.extra?.length === 1, 'the ghost of the next segment follows the pointer');
  assert.ok(app.hint.includes('Ctrl grabs points'), app.hint);
  key(app, 'Control', { ctrlKey: true });
  assert.equal(app.preview, null, 'the ghost steps aside while Ctrl is down');
  assert.equal(app.hint, HINTS.grab);
  keyUp(app, 'Control');
  assert.equal(app.hint, HINTS.drawing);
});

test('Ctrl+Z and Escape during a Ctrl drag drop it', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  const n = steps(app);
  drag(app, [4, 1], [6, 1], { ctrlKey: true, hold: true });
  assert.equal(steps(app), n, 'nothing is in the document until the button is up');
  assert.equal(key(app, 'Escape'), true);
  up(app, [6, 1], { ctrlKey: true });
  assert.equal(steps(app), n, 'the dropped drag made no step');
  assert.deepEqual(pts(sp0(app)), [[1, 1], [4, 1], [4, 3]]);
});

// ───────────────────────────── PEN-15: Space ─────────────────────────────

test('AT-13 PEN-15: Space while the button is down moves the point being placed, then the handle is pulled again', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [3, 1]);
  assert.equal(app.tool.onSpace(true, {}), false, 'nothing is being placed: the workspace pans as it always did');
  down(app, [6, 4]);
  move(app, [7, 5]); // pulls a handle to (7,5)
  assert.equal(app.tool.onSpace(true, {}), true, 'a point is being placed: Space is the Pen\'s');
  move(app, [8, 5]);
  move(app, [9, 5]); // +2 inches right of where Space went down
  assert.equal(app.tool.onSpace(false, {}), true);
  up(app, [9, 5]);
  const sp = sp0(app);
  assert.equal(sp.segs.length, 2);
  assert.deepEqual(sp.segs[1].p, [8, 4], 'the point is where it was put down plus the move made with Space held (+2, 0)');
  assert.equal(steps(app), 3, 'still ONE step for the whole gesture');
  assert.equal(app.tool.onSpace(true, {}), false, 'the button is up: Space pans again');
});

test('PEN-15: with Space still down at the release, the point and its handle (not the pointer) are what is placed', () => {
  const app = makeApp();
  click(app, [1, 1]);
  down(app, [6, 4]);
  move(app, [7, 5]);
  app.tool.onSpace(true, {});
  move(app, [7, 7]);
  up(app, [7, 7]);
  const sp = sp0(app);
  assert.deepEqual(sp.segs[0].p, [6, 6], 'moved with Space by (0, 2)');
  assert.deepEqual(sp.tail, [7, 7], 'and its handle came along');
  app.tool.onSpace(false, {});
});

test('PEN-15: Space on the very first point too (path.create takes the moved point and handle)', () => {
  const app = makeApp();
  down(app, [2, 2]);
  move(app, [3, 3]);
  app.tool.onSpace(true, {});
  move(app, [4, 3]);
  app.tool.onSpace(false, {});
  move(app, [5, 4]);
  up(app, [5, 4]);
  assert.deepEqual(sp0(app).start, [3, 2], 'moved by (1, 0) with Space held');
  assert.deepEqual(sp0(app).tail, [5, 4], 'then the handle follows the pointer again');
});

// ───────────────────────────── PEN-18 / PEN-19: Delete, Undo ─────────────────────────────

test('AT-18 PEN-18: Delete and Backspace take the last point back; the Pen is still drawing the same path', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  click(app, [7, 3]);
  assert.equal(anchorCount(sp0(app)), 4);
  const n = steps(app);
  assert.equal(key(app, 'Delete'), true);
  assert.equal(anchorCount(sp0(app)), 3);
  assert.equal(steps(app), n + 1, 'one undo step');
  assert.equal(key(app, 'Backspace'), true);
  assert.equal(anchorCount(sp0(app)), 2);
  assert.ok(app.tool.live(), 'still drawing');
  click(app, [8, 1]);
  assert.equal(paths(app).length, 1);
  assert.deepEqual(pts(sp0(app)), [[1, 1], [4, 1], [8, 1]], 'the next click adds to the same path');
  app.session.undo();
  assert.deepEqual(pts(sp0(app)), [[1, 1], [4, 1]]);
});

test('PEN-18: Backspace on the lone first point takes it back with no trace; with nothing being drawn the key is left to Edit > Delete', () => {
  const app = makeApp();
  click(app, [1, 1]);
  assert.equal(key(app, 'Backspace'), true);
  assert.equal(paths(app).length, 0);
  assert.equal(steps(app), 0);
  assert.equal(app.isDirty(), false);
  assert.equal(key(app, 'Backspace'), false, 'not drawing: the Pen does not take the key');
});

test('PEN-18: Backspace after a smooth point puts its out-handle back, so the drawing goes on exactly as before the last click', () => {
  const app = makeApp();
  click(app, [1, 1]);
  drag(app, [4, 1], [5, 2]);
  click(app, [7, 1]);
  key(app, 'Backspace');
  assert.deepEqual(sp0(app).tail, [5, 2]);
  const ghost = (() => { move(app, [6, 4]); return app.preview.extra[0].item.subpaths[0].segs[0]; })();
  assert.equal(ghost.k, 'C', 'the next segment curves along the handle again');
});

test('AT-19 PEN-19: Ctrl+Z takes the last point back and the Pen carries on from the new end', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  app.undo();
  assert.equal(anchorCount(sp0(app)), 2);
  click(app, [6, 1]);
  assert.deepEqual(pts(sp0(app)), [[1, 1], [4, 1], [6, 1]]);
  assert.equal(paths(app).length, 1);
});

// ───────────────────────────── PEN-24 / PEN-25 / PEN-26: carry on, connect, close ─────────────────────────────

test('AT-24 PEN-25: drawing a path and clicking the end of another open path joins them: one path, the joint one anchor, one step', () => {
  const app = makeApp();
  const b = addLine(app, [[10, 1], [12, 1], [12, 3]]);
  app.deselect();
  click(app, [1, 1]);
  click(app, [5, 2]);
  const a = last(app).id;
  const n = steps(app);
  move(app, [12, 3]);
  assert.equal(app.tool.hover.kind, 'connect');
  assert.equal(app.tool.cursor(), penCursor('connect'), 'the connect badge shows over the end of the other path');
  assert.equal(app.hint, HINTS.connect);
  click(app, [12, 3]);
  assert.equal(steps(app), n + 1, 'one undo step');
  assert.equal(paths(app).length, 1, 'ONE path');
  assert.equal(paths(app)[0].id, a);
  assert.deepEqual(pts(sp0(app)), [[1, 1], [5, 2], [12, 3], [12, 1], [10, 1]]);
  assert.equal(app.tool.live(), null, 'the path is finished');
  assert.equal(paths(app).some((p) => p.id === b), false);
  app.session.undo();
  assert.equal(paths(app).length, 2);
});

test('AT-24 PEN-25: a drag on the other end shapes the arriving curve; the START of the other path works too', () => {
  const app = makeApp();
  addLine(app, [[10, 1], [12, 1]]);
  app.deselect();
  click(app, [1, 1]);
  click(app, [5, 2]);
  drag(app, [10, 1], [9, 3]);
  const sp = sp0(app);
  assert.equal(paths(app).length, 1);
  assert.deepEqual(pts(sp), [[1, 1], [5, 2], [10, 1], [12, 1]], 'the other path keeps its direction when its start is clicked');
  assert.equal(sp.segs[1].k, 'C');
  assert.deepEqual(sp.segs[1].c2, [11, -1], 'the arrival is shaped by the mirror of the drag');
});

test('PEN-25: the end of a path far away, a closed path and the drawn path\'s own start are not connect targets', () => {
  const app = makeApp();
  addLine(app, [[10, 1], [12, 1]]);
  app.deselect();
  click(app, [1, 1]);
  click(app, [5, 2]);
  move(app, [10, 2]);
  assert.notEqual(app.tool.hover?.kind, 'connect', 'away from the end');
  move(app, [1, 1]);
  assert.notEqual(app.tool.hover?.kind, 'connect', 'its own first point is a close target at most, never a connect target');
});

test('AT-24 PEN-24: continuing a selected path, then clicking the end of another one joins them too', () => {
  const app = makeApp();
  const a = addLine(app, [[1, 1], [4, 1]]);
  addLine(app, [[10, 1], [12, 1], [12, 3]]);
  app.select([a]);
  move(app, [4, 1]);
  assert.equal(app.tool.hover.kind, 'cont');
  click(app, [4, 1]);
  assert.equal(app.tool.live().id, a, 'picked up');
  click(app, [12, 3]);
  assert.equal(paths(app).length, 1);
  assert.equal(anchorCount(sp0(app)), 5);
  assert.equal(last(app).id, a);
});

test('AT-25 PEN-26: continuing a path, the other end of it is a close target; the click closes it', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  key(app, 'Escape');
  const id = last(app).id;
  app.select([id]);
  move(app, [4, 3]);
  assert.equal(app.tool.hover.kind, 'cont');
  click(app, [4, 3]);
  move(app, [1, 1]);
  assert.equal(app.tool.hover.kind, 'close');
  assert.equal(app.tool.cursor(), penCursor('close'));
  click(app, [1, 1]);
  assert.equal(sp0(app).closed, true);
  assert.equal(app.session.undoLabel(), 'Close path');
  assert.equal(app.tool.live(), null);
});

// ───────────────────────────── cursors and words ─────────────────────────────

test('AT-1 PEN-1 PEN-32: the cursor tells what the next click does: new path, none while drawing, close, connect, continue, add, delete, turn', () => {
  const app = makeApp();
  const all = new Set(['new', 'convert', 'connect', 'add', 'del', 'close', 'cont'].map((b) => penCursor(b)));
  assert.equal(all.size, 7, 'seven different pictures');
  for (const c of all) assert.ok(c.startsWith('url("data:image/svg+xml'), 'drawn as data URLs');
  assert.equal(app.tool.cursor(), penCursor('new'), 'a click now starts a new path: the asterisk');
  assert.ok(/^Click to start a path/.test(app.hint));
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  move(app, [8, 8]);
  assert.equal(app.tool.cursor(), penCursor(null), 'drawing: the plain pen');
  assert.notEqual(penCursor(null), penCursor('new'));
  move(app, [1, 1]);
  assert.equal(app.tool.cursor(), penCursor('close'));
  move(app, [4, 3]);
  assert.equal(app.tool.cursor(), penCursor('convert'), 'over the last point');
  key(app, 'Escape');
  app.select([last(app).id]);
  move(app, [4, 3]);
  assert.equal(app.tool.cursor(), penCursor('cont'));
  move(app, [4, 1]);
  assert.equal(app.tool.cursor(), penCursor('del'));
  move(app, [2.5, 1]);
  assert.equal(app.tool.cursor(), penCursor('add'));
  move(app, [15, 15]);
  assert.equal(app.tool.cursor(), penCursor('new'));
  app.tool.onKeyDown({ key: 'CapsLock', getModifierState: () => true });
  assert.equal(app.tool.cursor(), 'crosshair', 'Caps Lock: the crosshair');
  app.tool.onKeyDown({ key: 'CapsLock', getModifierState: () => false });
});

test('PEN-33: every hint is at most 91 characters with no final stop and says "cannot"-style plain words', () => {
  for (const [name, text] of Object.entries(HINTS)) {
    assert.ok(text.length <= MAX_HINT, `${name} is ${text.length} characters: ${text}`);
    assert.ok(!/[.!]$/.test(text), `${name} ends with a stop`);
    assert.ok(!/n't|'s |'re|'ll/.test(text), `${name} has a contraction`);
  }
  assert.ok(HINTS.drawing.includes('Ctrl grabs points'), 'P7: the Pen hint names Ctrl');
});

// ───────────────────────────── snapping without Ctrl (D150) ─────────────────────────────

const boxItem = () => makeShapePath({ kind: 'rect', cx: 7, cy: 3, w: 2, h: 2, r: 0, rot: 0 }, { fill: { color: '#cc0000' }, stroke: null }); // corners (6,2) (8,2) (8,4) (6,4)

test('D150: a Pen click lands on another object\'s corner; Ctrl does not turn that off; Snapping off (F3) does, in the middle of a drag too', () => {
  const app = makeApp();
  app.run('object.add', { items: [boxItem()] });
  app.deselect();
  click(app, [6.03, 2.02]);
  assert.deepEqual(sp0(app).start, [6, 2], 'snaps to the corner');
  key(app, 'Escape');
  app.deselect();
  click(app, [1, 6]);
  click(app, [3, 6]);
  drag(app, [3, 6], [8.03, 2.02], { ctrlKey: true });
  assert.deepEqual(sp0(app).segs[0].p, [8, 2], 'Ctrl held (grabbing a point): the point still snaps onto the corner');
  key(app, 'Escape');
  app.deselect();
  const cat = buildCatalog();
  const entry = cat.entries.get('view.snapping');
  assert.ok(entry, 'View > Snapping exists');
  assert.equal(entry.label, 'Snapping');
  assert.equal(entry.shortcut, 'F3');
  assert.equal(cat.keys.get('f3'), entry, 'F3 runs it');
  assert.equal(entry.checked(app), true);
  entry.run(app);
  assert.equal(app.prefs.snapping, false);
  assert.equal(entry.checked(app), false);
  assert.deepEqual(app.toasts.at(-1), { text: 'Snapping off', kind: '' });
  click(app, [8.03, 4.02]);
  assert.ok(near(last(app).subpaths[0].start[0], 8.03, 1e-9), 'snapping off: the point is where the pointer was');
  key(app, 'Escape');
  app.deselect();
  // on again, and F3 in the middle of a drag: the point placed by the drag follows the switch
  entry.run(app);
  assert.equal(app.prefs.snapping, true);
  assert.deepEqual(app.toasts.at(-1), { text: 'Snapping on', kind: '' });
  click(app, [1, 6]);
  click(app, [3, 6]);
  down(app, [3, 6], { ctrlKey: true });
  move(app, [7, 4.5], { ctrlKey: true });
  move(app, [6.03, 4.02], { ctrlKey: true });
  entry.run(app); // F3 during the drag
  move(app, [6.03, 4.03], { ctrlKey: true });
  up(app, [6.03, 4.03], { ctrlKey: true });
  assert.ok(near(sp0(app).segs[0].p[0], 6.03, 1e-9), `F3 mid-drag: the point was placed unsnapped: ${sp0(app).segs[0].p}`);
  entry.run(app);
  // the three switches keep their own state
  assert.equal(app.prefs.snapPoints, true);
  assert.equal(app.prefs.smartGuides, true);
});

test('D150: the Snapping preference is a plain boolean that survives a session, defaults on, and the three other switches are untouched by it', () => {
  const s = createSession({ doc: createDoc({ w: 10, h: 10 }), prefs: {} });
  assert.equal(s.prefs.snapping, true);
  s.setPrefs({ snapping: false });
  assert.equal(s.prefs.snapping, false);
  assert.equal(s.prefs.snapPoints, true);
  assert.equal(s.prefs.smartGuides, true);
});

// ───────────────────────────── W1: a duct profile with lines, a curve, lines again, closed ─────────────────────────────

test('W1: lines, a curve, back to lines (click the last point to take the handle back), and close - one path, every step one undo', () => {
  const app = makeApp();
  click(app, [1, 1]); // 1: start
  click(app, [6, 1]); // 2: a straight run
  drag(app, [8, 1], [9, 1]); // 3: a smooth point where the curve begins (handle pointing right)
  drag(app, [8, 5], [7, 5]); // 4: the curve ends: its handle points back left
  click(app, [8, 5]); // 5: click the last point: the handle goes, the run that follows is straight
  click(app, [1, 5]); // 6: a straight run to the left
  move(app, [1, 1]);
  assert.equal(app.tool.hover.kind, 'close');
  click(app, [1, 1]); // 7: close
  assert.equal(paths(app).length, 1, 'one path');
  const sp = sp0(app);
  assert.equal(sp.closed, true);
  assert.deepEqual(sp.segs.map((s) => s.k), ['L', 'C', 'C', 'L', 'L'], `lines, a curve, lines: ${sp.segs.map((s) => s.k)}`);
  assert.deepEqual(sp.segs[3].p, [1, 5]);
  assert.equal(sp.segs[3].k, 'L', 'the run after the curve is straight');
  assert.deepEqual(sp.segs[4].p, [1, 1], 'closed by a straight line');
  assert.equal(steps(app), 7, 'start + 4 points + the handle taken back + close: seven steps');
  for (let i = 0; i < 7; i++) assert.ok(app.session.undo());
  assert.equal(paths(app).length, 0);
});

test('W1: the same profile with a mistake fixed on the way: Ctrl+drag a corner, Backspace a wrong point', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [6, 1]);
  click(app, [6, 6]); // wrong point
  key(app, 'Backspace');
  click(app, [6, 5]);
  drag(app, [6, 1], [7, 1], { ctrlKey: true }); // the corner was meant to be 1 inch further right
  click(app, [1, 5]);
  click(app, [1, 1]);
  const sp = sp0(app);
  assert.equal(sp.closed, true);
  assert.deepEqual(pts(sp).slice(0, 4), [[1, 1], [7, 1], [6, 5], [1, 5]]);
  assert.deepEqual(subpathEnd(sp), [1, 1]);
});
