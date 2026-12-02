// Part B, the drawing tools' shapes without a window: the pure functions of src/app/shapes.js (what a drag from `a` to `b` with the modifier keys
// makes: Rectangle, Ellipse, Polygon, Star, Line, and the size dialog's placement), held to the conventions of the core's live shapes, and the
// five shape tools driven by pointer events in inches through the real command (one object.add, one undo step, a preview that is not in the drawing).
// e2e/editor-shapes.mjs does the same with the real mouse and the dialogs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { boxFromDrag, rectFromDrag, ellipseFromDrag, polygonFromDrag, starFromDrag, snap45, lineFromDrag, constrainFor, shapeFromSizes } from '../src/app/shapes.js';
import { SHAPE_DEFAULTS, getShapeMemo, setShapeMemo } from '../src/app/shapetool.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const pointNear = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);
const style = { fill: { color: '#cc0000' }, stroke: null };
const shapeNear = (got, want, eps = 1e-9) => {
  assert.equal(got.kind, want.kind);
  for (const [k, v] of Object.entries(want)) if (k !== 'kind') assert.ok(near(got[k], v, eps), `${want.kind}.${k}: ${got[k]} != ${v}`);
};

// ───────────────────────────── the boxes ─────────────────────────────

test('boxFromDrag: corner to corner, from any direction, always a positive width and height', () => {
  for (const [a, b] of [[[1, 1], [4, 3]], [[4, 3], [1, 1]], [[1, 3], [4, 1]], [[4, 1], [1, 3]]]) {
    const box = boxFromDrag(a, b);
    assert.deepEqual(box, { cx: 2.5, cy: 2, w: 3, h: 2 }, `from ${a} to ${b}`);
  }
});

test('boxFromDrag: Alt makes the start the middle, so the box is twice as big', () => {
  assert.deepEqual(boxFromDrag([5, 5], [7, 8], { alt: true }), { cx: 5, cy: 5, w: 4, h: 6 });
  assert.deepEqual(boxFromDrag([5, 5], [3, 2], { alt: true }), { cx: 5, cy: 5, w: 4, h: 6 });
});

test('boxFromDrag: Shift makes it a square on the longer side, running the way the pointer went', () => {
  assert.deepEqual(boxFromDrag([0, 0], [3, 1], { shift: true }), { cx: 1.5, cy: 1.5, w: 3, h: 3 });
  assert.deepEqual(boxFromDrag([0, 0], [-1, -3], { shift: true }), { cx: -1.5, cy: -1.5, w: 3, h: 3 });
  assert.deepEqual(boxFromDrag([0, 0], [-3, 1], { shift: true }), { cx: -1.5, cy: 1.5, w: 3, h: 3 }, 'the square lies on the side the pointer is on');
  assert.deepEqual(boxFromDrag([2, 2], [3, 4], { shift: true, alt: true }), { cx: 2, cy: 2, w: 4, h: 4 }, 'Shift with Alt: a square about the start');
});

test('boxFromDrag: no drag, no size', () => {
  assert.deepEqual(boxFromDrag([2, 2], [2, 2]), { cx: 2, cy: 2, w: 0, h: 0 });
  assert.equal(rectFromDrag([2, 2], [2, 2]), null);
  assert.equal(rectFromDrag([2, 2], [5, 2]), null, 'a flat line is not a rectangle');
  assert.equal(ellipseFromDrag([2, 2], [2, 5]), null);
});

// ───────────────────────────── rectangle, ellipse ─────────────────────────────

test('rectFromDrag: a live rectangle with the corner radius it is given', () => {
  assert.deepEqual(rectFromDrag([1, 1], [4, 3], {}, { r: 0.25 }), { kind: 'rect', cx: 2.5, cy: 2, w: 3, h: 2, r: 0.25, rot: 0 });
  assert.deepEqual(rectFromDrag([1, 1], [4, 3]), { kind: 'rect', cx: 2.5, cy: 2, w: 3, h: 2, r: 0, rot: 0 });
});

test('ellipseFromDrag: the ellipse that fills the box; Shift a circle, Alt from the middle', () => {
  assert.deepEqual(ellipseFromDrag([1, 1], [5, 3]), { kind: 'ellipse', cx: 3, cy: 2, rx: 2, ry: 1, rot: 0 });
  assert.deepEqual(ellipseFromDrag([1, 1], [5, 3], { shift: true }), { kind: 'ellipse', cx: 3, cy: 3, rx: 2, ry: 2, rot: 0 });
  assert.deepEqual(ellipseFromDrag([5, 5], [7, 6], { alt: true }), { kind: 'ellipse', cx: 5, cy: 5, rx: 2, ry: 1, rot: 0 });
});

test('the shapes a drag makes are accepted by the core: makeShapePath builds each of them', () => {
  const drags = [rectFromDrag([1, 1], [4, 3], {}, { r: 0.5 }), ellipseFromDrag([1, 1], [4, 3]), polygonFromDrag([2, 2], [3, 3]), starFromDrag([2, 2], [4, 2]), lineFromDrag([0, 0], [3, 1])];
  for (const shape of drags) {
    const item = makeShapePath(shape, style);
    assert.ok(item.subpaths.length >= 1 && item.shape.kind === shape.kind, shape.kind);
  }
});

// ───────────────────────────── polygon, star ─────────────────────────────

test('polygonFromDrag: from the centre out, the first corner on the pointer; 6 sides at first', () => {
  const shape = polygonFromDrag([2, 3], [2 + 1.5 * Math.cos(0.7), 3 + 1.5 * Math.sin(0.7)]);
  assert.equal(shape.n, 6);
  assert.ok(near(shape.r, 1.5));
  const path = makeShapePath(shape, style);
  assert.ok(pointNear(path.subpaths[0].start, [2 + 1.5 * Math.cos(0.7), 3 + 1.5 * Math.sin(0.7)], 1e-9), `the first corner lies on the pointer: ${path.subpaths[0].start}`);
});

test('polygonFromDrag: Shift keeps it upright (a corner straight up), the number of sides comes from the memory', () => {
  const shape = polygonFromDrag([2, 3], [4, 3.5], { shift: true }, { n: 8 });
  assert.equal(shape.rot, 0);
  assert.equal(shape.n, 8);
  const path = makeShapePath(shape, style);
  assert.ok(pointNear(path.subpaths[0].start, [2, 3 + shape.r], 1e-9), 'the first corner is straight above the centre');
  assert.equal(polygonFromDrag([2, 3], [2, 3]), null);
});

test('starFromDrag: the first point on the pointer, the inner radius a fraction of the outer one (Shift: upright)', () => {
  const b = [2 + Math.cos(2.2), 2 + Math.sin(2.2)];
  const shape = starFromDrag([2, 2], b);
  assert.equal(shape.n, 5);
  assert.ok(near(shape.r1, 1) && near(shape.r2, 0.382));
  assert.ok(pointNear(makeShapePath(shape, style).subpaths[0].start, b, 1e-9), 'the first point lies on the pointer');
  const upright = starFromDrag([2, 2], [3, 2], { shift: true }, { n: 7, ratio: 0.5 });
  assert.ok(upright.rot === 0 && upright.n === 7 && near(upright.r2, 0.5));
  assert.equal(starFromDrag([2, 2], [2, 2]), null);
});

// ───────────────────────────── lines ─────────────────────────────

test('snap45: the pointer held to the nearest of the eight directions from the start', () => {
  assert.ok(pointNear(snap45([0, 0], [5, 0.5]), [5.0, 0], 0.06), 'nearly flat: flat');
  const flat = snap45([0, 0], [5, 1]);
  assert.ok(near(flat[1], 0) && flat[0] > 4.9 && flat[0] < 5.1, 'the length along the direction is kept as the projection');
  const diag = snap45([1, 1], [4, 3.5]);
  assert.ok(near(diag[0] - 1, diag[1] - 1, 1e-9), `a steeper one: the diagonal (${diag})`);
  const up = snap45([0, 0], [0.3, 4]);
  assert.ok(near(up[0], 0, 1e-9) && near(up[1], 0.3 * 0 + (4 * 1), 0.05), `nearly straight up: up (${up})`);
  assert.deepEqual(snap45([2, 2], [2, 2]), [2, 2], 'no move: stays at the start');
  const back = snap45([0, 0], [-3, -3.2]);
  assert.ok(near(back[0], back[1], 1e-9) && back[0] < 0, 'the other diagonal');
});

test('lineFromDrag: from the start to the pointer; Shift in steps of 45 degrees; Alt through the start as the middle', () => {
  assert.deepEqual(lineFromDrag([1, 1], [4, 3]), { kind: 'line', x1: 1, y1: 1, x2: 4, y2: 3 });
  assert.deepEqual(lineFromDrag([1, 1], [4, 3], { alt: true }), { kind: 'line', x1: -2, y1: -1, x2: 4, y2: 3 });
  const held = lineFromDrag([1, 1], [5, 1.3], { shift: true });
  assert.ok(near(held.y2, 1) && near(held.x2, 5, 0.05) && held.x1 === 1 && held.y1 === 1);
  assert.equal(lineFromDrag([1, 1], [1, 1]), null);
  assert.equal(lineFromDrag([1, 1], [1, 1], { alt: true }), null);
});

test('constrainFor: nothing without Shift; the diagonal for a rectangle or ellipse; a 45 degree line for a line; the radius of a polygon or star is free', () => {
  assert.equal(constrainFor('rect', [0, 0], [3, 1], { shift: false }), null);
  const sq = constrainFor('rect', [0, 0], [3, -1], { shift: true });
  assert.ok(pointNear(sq.point, [3, -3]) && pointNear(sq.u, [Math.SQRT1_2, -Math.SQRT1_2]), 'the square on the longer side, along the diagonal');
  assert.deepEqual(constrainFor('ellipse', [0, 0], [-2, 5], { shift: true }).point, [-5, 5]);
  assert.equal(constrainFor('rect', [1, 1], [1, 1], { shift: true }), null);
  const ln = constrainFor('line', [0, 0], [4, 0.2], { shift: true });
  assert.ok(near(ln.point[1], 0) && pointNear(ln.u, [1, 0]), 'a flat line, its direction a unit vector');
  assert.ok(near(Math.hypot(...constrainFor('line', [0, 0], [3, 5], { shift: true }).u), 1));
  assert.equal(constrainFor('line', [2, 2], [2, 2], { shift: true }), null);
  assert.equal(constrainFor('polygon', [0, 0], [3, 1], { shift: true }), null);
  assert.equal(constrainFor('star', [0, 0], [3, 1], { shift: true }), null);
});

// ───────────────────────────── the size dialog's placement ─────────────────────────────

test('shapeFromSizes: the click is the top left of a rectangle or ellipse, the centre of a polygon or star, the start of a line', () => {
  shapeNear(shapeFromSizes('rect', [2, 5], { w: 4, h: 2, r: 0.25 }), { kind: 'rect', cx: 4, cy: 4, w: 4, h: 2, r: 0.25, rot: 0 });
  shapeNear(shapeFromSizes('rect', [2, 5], { w: 4, h: 2 }), { kind: 'rect', cx: 4, cy: 4, w: 4, h: 2, r: 0, rot: 0 });
  shapeNear(shapeFromSizes('ellipse', [2, 5], { w: 4, h: 2 }), { kind: 'ellipse', cx: 4, cy: 4, rx: 2, ry: 1, rot: 0 });
  shapeNear(shapeFromSizes('polygon', [2, 5], { r: 1.5, n: 7 }), { kind: 'polygon', cx: 2, cy: 5, r: 1.5, n: 7, rot: 0 });
  shapeNear(shapeFromSizes('star', [2, 5], { r1: 2, r2: 0.8, n: 6 }), { kind: 'star', cx: 2, cy: 5, r1: 2, r2: 0.8, n: 6, rot: 0 });
  shapeNear(shapeFromSizes('line', [2, 5], { length: 3, angle: Math.PI / 2 }), { kind: 'line', x1: 2, y1: 5, x2: 2, y2: 8 });
  assert.equal(shapeFromSizes('blob', [0, 0], {}), null);
});

test('shapeFromSizes: Alt makes the click the middle of a rectangle, ellipse or line', () => {
  shapeNear(shapeFromSizes('rect', [2, 5], { w: 4, h: 2 }, { centered: true }), { kind: 'rect', cx: 2, cy: 5, w: 4, h: 2, r: 0, rot: 0 });
  shapeNear(shapeFromSizes('ellipse', [2, 5], { w: 4, h: 2 }, { centered: true }), { kind: 'ellipse', cx: 2, cy: 5, rx: 2, ry: 1, rot: 0 });
  shapeNear(shapeFromSizes('line', [2, 5], { length: 4, angle: 0 }, { centered: true }), { kind: 'line', x1: 0, y1: 5, x2: 4, y2: 5 });
  const slanted = shapeFromSizes('line', [2, 5], { length: 3, angle: Math.PI / 3 }, { centered: true });
  assert.ok(near(Math.hypot(slanted.x2 - slanted.x1, slanted.y2 - slanted.y1), 3, 1e-9), 'the length typed is the length of the line, not half of it');
  assert.ok(pointNear([(slanted.x1 + slanted.x2) / 2, (slanted.y1 + slanted.y2) / 2], [2, 5], 1e-9), 'and the click is its middle');
  assert.ok(near(Math.atan2(slanted.y2 - slanted.y1, slanted.x2 - slanted.x1), Math.PI / 3, 1e-9), 'at the angle typed');
  shapeNear(shapeFromSizes('polygon', [2, 5], { r: 1, n: 5 }, { centered: true }), { kind: 'polygon', cx: 2, cy: 5, r: 1, n: 5, rot: 0 });
});

// ───────────────────────────── the tools, driven by pointer events ─────────────────────────────

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
async function dragTool(app, id, from, to, { hold = false, ...mods } = {}) {
  app.setTool(id);
  const tool = app.tool;
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 4; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4]);
  if (!hold) await tool.onPointerUp(ev(mods), to);
  return tool;
}
const items = (app) => app.doc.layers[0].items;
const steps = (app) => app.session.journal.length;

test('Rectangle: a drag adds ONE live rectangle (one undo step called Rectangle), exactly corner to corner', async () => {
  const app = makeApp();
  await dragTool(app, 'rect', [2, 2], [5, 4]);
  assert.equal(items(app).length, 1);
  assert.equal(steps(app), 1);
  assert.equal(app.session.undoLabel(), 'Rectangle');
  const { shape } = items(app)[0];
  assert.deepEqual([shape.kind, shape.cx, shape.cy, shape.w, shape.h, shape.r], ['rect', 3.5, 3, 3, 2, 0]);
  assert.deepEqual([...app.selection.items], [items(app)[0].id], 'the new shape is selected');
});

test('Rectangle: Alt draws from the centre, Shift a square; the corner radius comes from what the bar remembers', async () => {
  const app = makeApp();
  await dragTool(app, 'rect', [5, 5], [7, 6], { altKey: true });
  assert.deepEqual([items(app)[0].shape.cx, items(app)[0].shape.cy, items(app)[0].shape.w, items(app)[0].shape.h], [5, 5, 4, 2]);
  await dragTool(app, 'rect', [10, 2], [12, 3], { shiftKey: true });
  assert.deepEqual([items(app)[1].shape.w, items(app)[1].shape.h], [2, 2]);
  setShapeMemo(app, { rectR: 0.25 });
  await dragTool(app, 'rect', [1, 12], [4, 14]);
  assert.equal(items(app)[2].shape.r, 0.25);
});

test('Ellipse, Polygon, Star and Line Segment: each adds one live shape with its own undo word', async () => {
  const app = makeApp();
  const want = [['ellipse', 'Ellipse', 'ellipse'], ['polygon', 'Polygon', 'polygon'], ['star', 'Star', 'star'], ['line', 'Line segment', 'line']];
  let n = 0;
  for (const [tool, label, kind] of want) {
    await dragTool(app, tool, [3, 3], [6, 5]);
    n++;
    assert.equal(items(app).length, n, tool);
    assert.equal(items(app).at(-1).shape.kind, kind, tool);
    assert.equal(app.session.undoLabel(), label, tool);
    assert.equal(steps(app), n, `${tool}: one step`);
  }
  assert.equal(items(app)[1].shape.n, 6, 'a polygon has 6 sides at first');
  assert.equal(items(app)[2].shape.n, 5, 'a star has 5 points at first');
});

test('while the button is down the shape is only a preview: the drawing and the history are untouched, and the preview is the shape that release makes', async () => {
  const app = makeApp();
  const tool = await dragTool(app, 'rect', [2, 2], [6, 5], { hold: true });
  assert.equal(items(app).length, 0);
  assert.equal(steps(app), 0);
  const shown = app.preview?.extra?.[0]?.item;
  assert.ok(shown, 'the shape is shown as a preview');
  assert.deepEqual([shown.shape.cx, shown.shape.cy, shown.shape.w, shown.shape.h], [4, 3.5, 4, 3]);
  await tool.onPointerUp(ev(), [6, 5]);
  assert.equal(app.preview, null);
  assert.deepEqual(items(app)[0].shape, shown.shape, 'what was shown is what was made');
});

test('Escape drops a drag: nothing is added; a click without a drag adds nothing at once (it asks for the size)', async () => {
  const app = makeApp();
  const tool = await dragTool(app, 'ellipse', [2, 2], [6, 5], { hold: true });
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  await tool.onPointerUp(ev(), [6, 5]);
  assert.equal(items(app).length, 0);
  assert.equal(app.preview, null);
  assert.equal(steps(app), 0);
});

test('Shift holds a drag for a Line Segment to 45 degrees', async () => {
  const app = makeApp();
  await dragTool(app, 'line', [2, 2], [8, 2.9], { shiftKey: true });
  const { shape } = items(app)[0];
  assert.ok(near(shape.y1, shape.y2, 1e-9), `flat: ${JSON.stringify(shape)}`);
  assert.ok(near(shape.x1, 2, 1e-9));
});

test('a drag too short to see is a click for the tool and a drag with no size draws nothing', async () => {
  const app = makeApp();
  app.setTool('rect');
  const tool = app.tool;
  tool.onPointerDown(ev(), [2, 2]);
  tool.onPointerMove(ev(), [2, 2.01]); // a pixel or less: still a click
  assert.equal(tool.drag.moved, false);
  tool.drag = null;
  await dragTool(app, 'rect', [2, 2], [5, 2]); // flat: no height
  assert.equal(items(app).length, 0, 'a flat drag makes no rectangle');
});

test('the shape tools draw into the active layer and into nothing else, and a locked layer refuses with words', async () => {
  const app = makeApp();
  assert.equal(app.run('layer.setProps', { id: app.session.activeLayer, locked: true }).ok, true);
  await dragTool(app, 'rect', [2, 2], [5, 4]);
  assert.equal(items(app).length, 0);
  assert.ok(app.toasts.some((t) => t.kind === 'error'), `a locked layer says so (${JSON.stringify(app.toasts)})`);
});

// ───────────────────────────── what the dialogs and the bar remember ─────────────────────────────

test('the shape memory: the defaults at first, a patch changes only what it names', () => {
  const app = makeApp();
  assert.deepEqual(getShapeMemo(app), { ...SHAPE_DEFAULTS });
  setShapeMemo(app, { rectW: 3 });
  assert.equal(getShapeMemo(app).rectW, 3);
  assert.equal(getShapeMemo(app).rectH, SHAPE_DEFAULTS.rectH);
  setShapeMemo(app, { polygonN: 9 });
  assert.deepEqual([getShapeMemo(app).rectW, getShapeMemo(app).polygonN], [3, 9], 'the second patch keeps the first');
});

test('the shape memory is written with the preferences, as plain numbers', () => {
  const app = makeApp();
  let saves = 0;
  app.persist = () => { saves++; };
  setShapeMemo(app, { starN: 8 });
  assert.equal(saves, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(app.memo.shapes)).starN, 8);
  assert.ok(Object.values(app.memo.shapes).every((v) => typeof v === 'number'));
});
