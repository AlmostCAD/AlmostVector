// Part B, the Pen tool without a window: penSegment (the thin ghost the Pen shows ahead of the pointer) is held equal to the segment the
// command path.penAdd makes, canClose says when a path can be closed, and the tool is driven the way the mouse drives it (pointer events
// in inches, Y up) through the real commands: a click is a corner, a drag pulls a handle out (Alt breaks it, Shift holds 45 degrees),
// the first point closes the path, Enter / Escape / a double click end it, and a drag shows what the command WILL make without touching
// the drawing. e2e/editor-pen.mjs does the same with the real mouse in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { penSegment, canClose } from '../src/app/tools/pen.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';
import { subpathEnd } from '../src/core/geom/path.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const pointNear = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);
const cloneJson = (v) => JSON.parse(JSON.stringify(v));

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.setTool('pen');
  return app;
}
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const down = (app, pt, mods) => app.tool.onPointerDown(ev(mods), pt);
const move = (app, pt, mods) => app.tool.onPointerMove(ev(mods), pt);
const up = (app, pt, mods) => app.tool.onPointerUp(ev(mods), pt);
const click = (app, pt, mods) => { down(app, pt, mods); up(app, pt, mods); };
/** Press at `from`, move in steps to `to`, release (or stay down with `hold`). */
function drag(app, from, to, { hold = false, ...mods } = {}) {
  down(app, from, mods);
  for (let i = 1; i <= 4; i++) move(app, [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4], mods);
  if (!hold) up(app, to, mods);
}
const key = (app, k) => app.tool.onKeyDown({ key: k });
const paths = (app) => app.doc.layers[0].items;
const last = (app) => paths(app).at(-1);
const steps = (app) => app.session.journal.length;

// ───────────────────────────── the ghost is the segment the command makes ─────────────────────────────

/** The open path `start` + the points given by path.penAdd params; resolves { app, id, before } where before is the subpath ahead of the last command. */
function pathWith(...adds) {
  const app = makeApp();
  const id = app.run('path.create', { start: [1, 1] }).selection.items[0];
  for (const params of adds.slice(0, -1)) assert.ok(app.run('path.penAdd', { id, s: 0, ...params }).ok);
  const before = cloneJson(app.doc.layers[0].items[0].subpaths[0]);
  const params = adds.at(-1);
  assert.ok(app.run('path.penAdd', { id, s: 0, ...params }).ok);
  const after = app.doc.layers[0].items[0].subpaths[0];
  return { app, id, before, made: after.segs.at(-1), params };
}

test('penSegment: a corner after a corner is a straight line, exactly what path.penAdd makes', () => {
  const { before, made, params } = pathWith({ p: [3, 1] });
  assert.deepEqual(penSegment(before, params.p), made);
  assert.equal(made.k, 'L');
});

test('penSegment: a point with a handle after a corner is a curve whose first handle lies on the last point', () => {
  const { before, made, params } = pathWith({ p: [3, 1], inH: [2.5, 2] });
  assert.deepEqual(penSegment(before, params.p, params.inH), made);
  assert.equal(made.k, 'C');
  assert.deepEqual(made.c1, [1, 1], 'a corner has no handle to leave by: the first handle lies on the last point');
  assert.deepEqual(made.c2, [2.5, 2]);
});

test('penSegment: after a point that has an outgoing handle (a smooth point) the segment is a curve even to a corner', () => {
  const { before, made, params } = pathWith({ p: [3, 1], outH: [4, 2] }, { p: [5, 1] });
  assert.deepEqual(before.tail, [4, 2], 'the second point keeps its outgoing handle as the open end of the subpath');
  assert.deepEqual(penSegment(before, params.p), made);
  assert.equal(made.k, 'C');
  assert.deepEqual(made.c1, [4, 2]);
  assert.deepEqual(made.c2, [5, 1], 'the new corner has no handle: the second handle lies on it');
});

test('penSegment: both ends have handles', () => {
  const { before, made, params } = pathWith({ p: [3, 1], outH: [4, 2] }, { p: [5, 1], inH: [4.5, 0] });
  assert.deepEqual(penSegment(before, params.p, params.inH), made);
  assert.deepEqual([made.c1, made.c2], [[4, 2], [4.5, 0]]);
});

test('penSegment: an outgoing handle given alone makes the twin handle the mirror of it, and penSegment given that twin agrees', () => {
  const { before, made, params } = pathWith({ p: [3, 1] }, { p: [5, 1], outH: [6, 2] });
  const twin = [2 * params.p[0] - params.outH[0], 2 * params.p[1] - params.outH[1]];
  assert.deepEqual(penSegment(before, params.p, twin), made);
  assert.deepEqual(made.c2, [4, 0]);
});

test('penSegment does not change the subpath it is given, and copies the points', () => {
  const sp = { closed: false, start: [0, 0], segs: [], tail: [1, 1] };
  const copy = cloneJson(sp);
  const inH = [2, 3];
  const seg = penSegment(sp, [4, 0], inH);
  assert.deepEqual(sp, copy);
  seg.c1[0] = 99;
  seg.c2[0] = 99;
  seg.p[0] = 99;
  assert.deepEqual(sp, copy);
  assert.deepEqual(inH, [2, 3]);
});

test('canClose: a path has an inside once it has two segments, or one that bulges', () => {
  const sp = (segs, extra = {}) => ({ closed: false, start: [0, 0], segs, ...extra });
  const L = (x, y) => ({ k: 'L', p: [x, y] });
  assert.equal(canClose(sp([])), false, 'a lone point');
  assert.equal(canClose(sp([L(1, 0)])), false, 'a straight line has no inside');
  assert.equal(canClose(sp([L(1, 0)], { tail: [1, 1] })), true, 'a line whose end leaves by a handle will curve back');
  assert.equal(canClose(sp([{ k: 'C', c1: [0, 1], c2: [1, 1], p: [1, 0] }])), true, 'one curve bulges');
  assert.equal(canClose(sp([{ k: 'A', p: [1, 0], b: 0.5 }])), true, 'one arc bulges');
  assert.equal(canClose(sp([L(1, 0), L(1, 1)])), true, 'two lines: a triangle');
  assert.equal(canClose({ closed: true, start: [0, 0], segs: [L(1, 0), L(1, 1)] }), false, 'already closed');
});

// ───────────────────────────── the tool, driven by pointer events ─────────────────────────────

test('clicks draw a corner point each: ONE command each, so Undo takes the last point back', () => {
  const app = makeApp();
  click(app, [1, 1]);
  assert.equal(paths(app).length, 1, 'the path is in the drawing from the first click on');
  assert.equal(steps(app), 1);
  click(app, [4, 1]);
  click(app, [4, 3]);
  const sp = last(app).subpaths[0];
  assert.deepEqual([sp.start, ...sp.segs.map((s) => s.p)], [[1, 1], [4, 1], [4, 3]]);
  assert.ok(sp.segs.every((s) => s.k === 'L') && !sp.closed);
  assert.equal(steps(app), 3);
  assert.equal(app.session.undoLabel(), 'Add point');
  app.session.undo();
  assert.equal(last(app).subpaths[0].segs.length, 1, 'Undo took the last point back');
  click(app, [6, 1]);
  assert.equal(last(app).subpaths[0].segs.length, 2, 'and the drawing carries on from the point that is left');
  assert.equal(paths(app).length, 1, 'still the one path');
});

test('the points of the path are selected as they are made: the last point is the selected anchor', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  const id = last(app).id;
  assert.deepEqual([...app.selection.items], [id]);
  assert.deepEqual(app.selection.anchors[id], [[0, 1]]);
});

test('Shift holds a new point to a 45 degree line from the last point', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1.4], { shiftKey: true });
  const p = last(app).subpaths[0].segs[0].p;
  assert.ok(pointNear(p, [4, 1], 1e-9), `a nearly flat line is held flat: ${p}`);
  click(app, [6, 3.2], { shiftKey: true });
  const q = last(app).subpaths[0].segs[1].p;
  assert.ok(near(q[0] - 4, q[1] - 1, 1e-9) || near(q[0] - 4, -(q[1] - 1), 1e-9), `a steep one is held to the diagonal: ${q}`);
});

test('a click on the first point of a path with an inside closes it: one command, and the next click starts another path', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  const before = steps(app);
  click(app, [1, 1]);
  const sp = last(app).subpaths[0];
  assert.equal(sp.closed, true);
  assert.equal(steps(app), before + 1);
  assert.equal(app.session.undoLabel(), 'Close path');
  click(app, [8, 8]);
  assert.equal(paths(app).length, 2, 'the closed path is finished: the next click starts a new path');
});

test('the first point of a path with only one straight line is not a close target: a click there adds a point', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  click(app, [1, 1]); // a line that goes back to its start is not a shape: it is another point (the pen is not asked to close)
  const sp = last(app).subpaths[0];
  assert.equal(sp.closed, false);
  assert.equal(sp.segs.length, 2);
});

test('a drag pulls a handle out of a new point: the point is smooth, the curve arrives along the twin and the next segment leaves by the handle', () => {
  const app = makeApp();
  click(app, [1, 1]);
  drag(app, [4, 1], [5, 2]);
  let sp = last(app).subpaths[0];
  assert.equal(sp.segs.length, 1);
  const arrive = sp.segs[0];
  assert.equal(arrive.k, 'C', 'the segment that arrives at a smooth point is a curve');
  assert.ok(pointNear(arrive.c1, [1, 1]), 'it leaves the corner before it without a handle');
  assert.ok(pointNear(arrive.c2, [3, 0]), `and arrives along the twin of the dragged handle (its mirror about the point): ${arrive.c2}`);
  assert.ok(pointNear(sp.tail, [5, 2]), `the point keeps the dragged handle as the open end of the path: ${sp.tail}`);
  click(app, [7, 1]);
  sp = last(app).subpaths[0];
  assert.equal(sp.segs[1].k, 'C');
  assert.ok(pointNear(sp.segs[1].c1, [5, 2]), 'the next segment leaves by the dragged handle');
  assert.ok(pointNear(sp.segs[1].c2, [7, 1]), 'and arrives at a corner');
  assert.equal(sp.tail, undefined, 'a corner leaves no open handle');
});

test('Alt during a drag breaks the handle: the twin stays where it was when Alt went down', () => {
  const app = makeApp();
  click(app, [1, 1]);
  down(app, [4, 1]);
  move(app, [5, 2]); // the twin follows: (3, 0)
  move(app, [6, 3], { altKey: true }); // Alt down: the twin is frozen at (3, 0), the handle goes on
  move(app, [7, 1], { altKey: true });
  up(app, [7, 1], { altKey: true });
  const sp = last(app).subpaths[0];
  assert.ok(pointNear(sp.tail, [7, 1]), `the handle went where the pointer went: ${sp.tail}`);
  assert.ok(pointNear(sp.segs[0].c2, [3, 0]), `the twin stayed: ${sp.segs[0].c2}`);
});

test('Shift during a drag holds the handle to a 45 degree direction from the point', () => {
  const app = makeApp();
  click(app, [1, 1]);
  drag(app, [4, 1], [6, 1.6], { shiftKey: true });
  const sp = last(app).subpaths[0];
  assert.ok(pointNear(sp.tail, [6, 1], 1e-9), `a shallow drag is held flat: ${sp.tail}`);
  assert.ok(pointNear(sp.segs[0].c2, [2, 1], 1e-9), `and the twin is its mirror: ${sp.segs[0].c2}`);
});

test('a drag on the very first point is ONE command (path.create takes the handle as outH) and the path carries on with a curve', () => {
  const app = makeApp();
  drag(app, [2, 2], [3, 4]);
  const sp = last(app).subpaths[0];
  assert.ok(pointNear(sp.start, [2, 2]));
  assert.ok(pointNear(sp.tail, [3, 4]), `the first point has its dragged handle: ${sp.tail}`);
  assert.equal(steps(app), 1, 'one step: create, with the handle');
  assert.equal(app.session.undoLabel(), 'Start path');
  assert.deepEqual(app.selection.anchors[last(app).id], [[0, 0]], 'the first point is selected');
  click(app, [6, 2]);
  const seg = last(app).subpaths[0].segs[0];
  assert.equal(seg.k, 'C');
  assert.ok(pointNear(seg.c1, [3, 4]));
});

test('during a drag the drawing is NOT changed: the preview is the dry run of the command that will run on release', () => {
  const app = makeApp();
  click(app, [1, 1]);
  const before = cloneJson(app.doc);
  const stepsBefore = steps(app);
  drag(app, [4, 1], [5, 3], { hold: true });
  assert.deepEqual(app.doc, before, 'the document is untouched while the button is down');
  assert.equal(steps(app), stepsBefore, 'no history step yet');
  const id = last(app).id;
  const shown = app.preview?.replace?.get(id);
  assert.ok(shown, 'the path is shown as it will be');
  assert.equal(shown.subpaths[0].segs.length, 1, 'with the new point in it');
  up(app, [5, 3]);
  assert.deepEqual(last(app).subpaths[0].segs.at(-1), shown.subpaths[0].segs.at(-1), 'and the release makes exactly that');
  assert.deepEqual(last(app).subpaths[0].tail, shown.subpaths[0].tail);
  assert.equal(app.preview, null, 'the preview is gone');
});

test('Escape drops a drag in progress and keeps the path: nothing was added, the key was used', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  drag(app, [6, 3], [7, 4], { hold: true });
  assert.equal(key(app, 'Escape'), true);
  up(app, [7, 4]);
  assert.equal(last(app).subpaths[0].segs.length, 1, 'the point of the dropped drag was not added');
  assert.equal(paths(app).length, 1);
});

test('Enter ends the path; the next click starts a new one. A lone point is taken back again', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  assert.equal(key(app, 'Enter'), true);
  click(app, [6, 6]);
  assert.equal(paths(app).length, 2, 'the first path was ended: the click started a second one');
  assert.equal(key(app, 'Enter'), true);
  assert.equal(paths(app).length, 1, 'the second path had only its first point: it is taken away (nothing to see, nothing to keep)');
  assert.equal(last(app).subpaths[0].segs.length, 1);
});

test('a lone point leaves no trace: no path, no undo step, nothing unsaved - a click or a drag, ended by Escape, Enter, another tool or a double click', () => {
  withClock((at) => {
    for (const how of ['click', 'drag']) {
      for (const end of ['Escape', 'Enter', 'tool', 'double']) {
        const label = `${how} then ${end}`;
        const app = makeApp();
        at(0);
        if (how === 'click') click(app, [4, 4]);
        else drag(app, [4, 4], [5, 4.5]);
        assert.equal(paths(app).length, 1, `${label}: the point is in the drawing while the path is being drawn`);
        assert.equal(app.session.dirty, true, `${label}: and the drawing has a change in it`);
        if (end === 'Escape' || end === 'Enter') assert.equal(key(app, end), true, label);
        else if (end === 'tool') app.setTool('select');
        else {
          at(100);
          click(app, [4, 4]); // a second press on the lone point
          // PEN-10 (spec change): a click on a point that has a handle takes the handle back; it takes a second quick click to end the path
          if (how === 'drag') { at(150); click(app, [4, 4]); }
        }
        assert.equal(paths(app).length, 0, `${label}: no path is left`);
        assert.equal(steps(app), 0, `${label}: the journal is empty`);
        assert.equal(app.session.canUndo(), false, `${label}: nothing to undo`);
        assert.equal(app.session.undoLabel(), null, label);
        assert.equal(app.session.canRedo(), false, `${label}: nothing to redo`);
        assert.equal(app.session.dirty, false, `${label}: the drawing is not marked unsaved`);
        assert.equal(app.isDirty(), false, label);
        assert.deepEqual(app.selection, { items: [], anchors: {} }, `${label}: nothing selected`);
        assert.equal(app.session.undo(), false, `${label}: Undo does not bring an invisible path back`);
      }
    }
  });
});

test('a lone point in a drawing that was saved: still saved after it is taken back; one that was unsaved stays unsaved', () => {
  const app = makeApp();
  app.run('layer.add', {});
  app.session.markSaved();
  assert.equal(app.session.dirty, false);
  click(app, [4, 4]);
  assert.equal(app.session.dirty, true);
  key(app, 'Escape');
  assert.equal(app.session.dirty, false, 'back at the saved state');
  assert.equal(app.session.undoLabel(), 'New layer');
  const unsaved = makeApp();
  unsaved.run('layer.add', {});
  click(unsaved, [4, 4]);
  key(unsaved, 'Escape');
  assert.equal(unsaved.session.dirty, true, 'the layer was never saved');
  assert.equal(steps(unsaved), 1, 'only the layer is in the journal');
});

test('a lone point with other work done since it was started: that work stays, only the point is deleted (as its own step)', () => {
  const app = makeApp();
  click(app, [4, 4]);
  app.run('layer.add', {}); // somebody edited elsewhere (the Layers panel) while the path was open
  key(app, 'Escape');
  assert.equal(paths(app).length, 0, 'the lone point is gone');
  assert.equal(app.doc.layers.length, 2, 'the new layer is kept');
  assert.deepEqual(app.session.journal.map((e) => e.id), ['path.create', 'layer.add', 'object.delete']);
  assert.equal(app.session.undoLabel(), 'Delete');
});

test('a path of two or more points is kept by Escape with its steps (the lone-point rule does not touch it)', () => {
  const app = makeApp();
  click(app, [4, 4]);
  click(app, [8, 4]);
  key(app, 'Escape');
  assert.equal(paths(app).length, 1);
  assert.equal(steps(app), 2);
  assert.equal(app.session.dirty, true);
});

/** A clock for the double click: the Pen compares the times of two presses (performance.now). */
function withClock(fn) {
  let now = 0;
  const had = Object.getOwnPropertyDescriptor(performance, 'now');
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => now });
  try {
    fn((t) => { now = t; });
  } finally {
    if (had) Object.defineProperty(performance, 'now', had);
    else delete performance.now;
  }
}

test('a double click on the last point ends the path as it is; a slow second click on it does nothing', () => {
  withClock((at) => {
    const app = makeApp();
    at(0); click(app, [1, 1]);
    at(1000); click(app, [4, 1]);
    at(2000); click(app, [4, 3]);
    const before = steps(app);
    at(3000); click(app, [4, 3]); // 1 s after the last press: a press on the last point, not a new point and not the end
    assert.equal(steps(app), before);
    at(4000); click(app, [8, 3]); // the path is still being drawn
    assert.equal(last(app).subpaths[0].segs.length, 3);
    at(4100); click(app, [8, 3]); // a second press on the last point within 450 ms: the end
    assert.equal(steps(app), before + 1, 'the double click added nothing');
    at(9000); click(app, [14, 14]); // far from the end of the finished path: a new path
    assert.equal(paths(app).length, 2, 'the path is ended: the next click starts another');
    assert.equal(paths(app)[0].subpaths[0].segs.length, 3);
  });
});

test('putting the tool away ends the path (and takes back a lone point)', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  app.setTool('select');
  app.setTool('pen');
  click(app, [8, 8]);
  assert.equal(paths(app).length, 2, 'after the tool was changed the Pen starts a new path');
  app.setTool('select');
  assert.equal(paths(app).length, 1, 'the lone point of the second path went with the tool');
});

test('a click on the end of a selected open path carries on drawing it', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  key(app, 'Enter');
  const id = last(app).id;
  app.select([id]);
  click(app, [4, 1]);
  click(app, [4, 3]);
  assert.equal(paths(app).length, 1, 'no new path');
  assert.equal(last(app).subpaths[0].segs.length, 2, 'the path grew from its end');
});

test('a click on the start of a selected open path turns the path round and carries on from there', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  key(app, 'Enter');
  const id = last(app).id;
  app.select([id]);
  click(app, [1, 1]);
  click(app, [1, 3]);
  const sp = last(app).subpaths[0];
  assert.equal(paths(app).length, 1);
  assert.deepEqual([sp.start, ...sp.segs.map((s) => s.p)], [[4, 1], [1, 1], [1, 3]], 'turned round: it now runs from the old end, through the old start, to the new point');
});

test('a click on a segment of a selected path adds a point there; a click on a point deletes it', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [5, 1]);
  click(app, [5, 4]);
  key(app, 'Enter');
  const id = last(app).id;
  app.select([id]);
  click(app, [3, 1]);
  let sp = last(app).subpaths[0];
  assert.equal(sp.segs.length, 3, 'a point was added in the middle of the first segment');
  assert.ok(pointNear(sp.segs[0].p, [3, 1], 1e-9));
  assert.equal(app.session.undoLabel(), 'Add anchor point');
  click(app, [3, 1]);
  sp = last(app).subpaths[0];
  assert.equal(sp.segs.length, 2, 'a click on that point takes it out again');
  assert.deepEqual([sp.start, ...sp.segs.map((s) => s.p)], [[1, 1], [5, 1], [5, 4]]);
});

test('a click away from everything selected starts a new path (the selected path is left alone)', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [5, 1]);
  key(app, 'Enter');
  app.select([last(app).id]);
  click(app, [9, 9]);
  assert.equal(paths(app).length, 2);
  assert.equal(paths(app)[0].subpaths[0].segs.length, 1);
});

test('the pen draws into the active layer with the stroke style the drawing defaults to, and not into a locked one', () => {
  const app = makeApp();
  click(app, [1, 1]);
  click(app, [4, 1]);
  key(app, 'Enter');
  const item = last(app);
  assert.equal(item.type, 'path');
  assert.ok(item.style.stroke && item.style.stroke.width > 0, 'the path has an outline you can see');
  assert.equal(app.run('layer.setProps', { id: app.session.activeLayer, locked: true }).ok, true);
  const n = steps(app);
  click(app, [8, 8]);
  assert.equal(steps(app), n, 'a locked layer takes nothing');
  assert.ok(app.toasts.some((t) => t.kind === 'error' || /lock/i.test(t.text)), `and says so (${JSON.stringify(app.toasts)})`);
});

test('a closed live rectangle is not touched by the pen: a click on its outline adds a point only on a selected path', () => {
  const app = makeApp();
  app.run('object.add', { items: [makeShapePath({ kind: 'rect', cx: 5, cy: 5, w: 4, h: 4, r: 0, rot: 0 }, { fill: { color: '#cc0000' }, stroke: null })] });
  app.deselect();
  const n = steps(app);
  click(app, [3, 5]); // on the left edge of the rectangle, which is not selected
  assert.equal(paths(app).length, 2, 'a new path was started instead');
  assert.equal(steps(app), n + 1);
  assert.equal(subpathEnd(last(app).subpaths[0]).length, 2);
});
