// Part B, Object > Transform: the numbers behind Move, Rotate, Reflect and Scale (src/app/transform.js), the reference points shared with the
// Properties panel (src/app/refpoint.js), and Transform Again (the last move or transform kept by app.run, repeated by transformAgain).
// The dialogs themselves need a window: e2e/editor-transform.mjs types into them with the real keyboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { transformAgain } from '../src/app/dialogs/transform.js';
import { OFFSET_DEFAULTS, BUSY_AT, NO_PREVIEW_AT, weightOf } from '../src/app/dialogs/offset.js';
import {
  TRANSFORM_DEFAULTS, vectorFromFields, fieldsFromVector, vectorFromPolar, polarFromVector, moveMatrix, rotateMatrix, scaleMatrix, reflectMatrix, repeatOf, isNothing, referenceOf,
} from '../src/app/transform.js';
import { REFS, REF_NAMES, REF_XY, refPointIn, refTitle } from '../src/app/refpoint.js';
import { apply } from '../src/core/geom/mat.js';
import { createDoc, makeShapePath, makePath } from '../src/core/doc/model.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const pointNear = (p, q, eps = 1e-9) => near(p[0], q[0], eps) && near(p[1], q[1], eps);
const style = { fill: { color: '#cc0000' }, stroke: null };
const rect = (x, y = 0) => makeShapePath({ kind: 'rect', cx: x + 1, cy: y + 1, w: 2, h: 2, r: 0, rot: 0 }, style);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const items = (app) => app.doc.layers[0].items;
const boxOf = (item) => {
  const xs = [];
  const ys = [];
  for (const sp of item.subpaths) for (const p of [sp.start, ...sp.segs.map((s) => s.p)]) { xs.push(p[0]); ys.push(p[1]); }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// ───────────────────────────── the numbers ─────────────────────────────

test('Move: horizontal and vertical follow the coordinate style, distance and angle are counter-clockwise from the right', () => {
  assert.deepEqual(vectorFromFields(1, 2, { coords: 'cad' }), [1, 2]);
  assert.deepEqual(vectorFromFields(1, 2, { coords: 'down' }), [1, -2], 'down is positive in the Y down style');
  assert.deepEqual(fieldsFromVector([1, -2], { coords: 'down' }), [1, 2]);
  const [dx, dy] = vectorFromPolar(2, Math.PI / 2);
  assert.ok(pointNear([dx, dy], [0, 2]));
  const p = polarFromVector([3, 4]);
  assert.ok(near(p.distance, 5) && near(p.angle, Math.atan2(4, 3)));
  assert.deepEqual(polarFromVector([0, 0]), { distance: 0, angle: 0 });
  // the two pairs say the same move
  for (const [d, a] of [[2.5, 0.3], [1, 2.9], [0.125, -1.2]]) {
    const v = vectorFromPolar(d, a);
    const back = polarFromVector(v);
    assert.ok(near(back.distance, d) && near(back.angle, a));
  }
  assert.ok(pointNear(apply(moveMatrix(2, -1), [1, 1]), [3, 0]));
});

test('Rotate: counter-clockwise about the reference point, which stays where it is', () => {
  const m = rotateMatrix(Math.PI / 2, [1, 1]);
  assert.ok(pointNear(apply(m, [2, 1]), [1, 2]), 'a quarter turn about (1, 1) takes (2, 1) to (1, 2)');
  assert.ok(pointNear(apply(m, [1, 1]), [1, 1]));
  assert.ok(isNothing(rotateMatrix(0, [3, 4])) && isNothing(rotateMatrix(2 * Math.PI, [3, 4])), 'no turn, or whole turns, is nothing');
  assert.ok(!isNothing(rotateMatrix(0.01, [3, 4])));
});

test('Scale: about the reference point, the point stays and the others scale away from it', () => {
  const m = scaleMatrix(2, 3, [1, 1]);
  assert.ok(pointNear(apply(m, [1, 1]), [1, 1]));
  assert.ok(pointNear(apply(m, [2, 2]), [3, 4]));
  assert.ok(isNothing(scaleMatrix(1, 1, [5, 5])) && !isNothing(scaleMatrix(1, 1.0001, [5, 5])));
});

test('Reflect: a horizontal axis swaps above and below, a vertical one left and right, an angle tilts the mirror line', () => {
  const at = [2, 2];
  assert.ok(pointNear(apply(reflectMatrix('h', 0, at), [0, 3]), [0, 1]), 'horizontal axis y = 2: (0, 3) goes to (0, 1)');
  assert.ok(pointNear(apply(reflectMatrix('v', 0, at), [3, 0]), [1, 0]), 'vertical axis x = 2: (3, 0) goes to (1, 0)');
  assert.ok(pointNear(apply(reflectMatrix('angle', Math.PI / 4, [0, 0]), [1, 0]), [0, 1]), 'a mirror line at 45 degrees swaps x and y');
  assert.ok(pointNear(apply(reflectMatrix('h', 0, at), at), at), 'a point on the mirror line stays');
  assert.throws(() => reflectMatrix('sideways', 0, at), /axis/);
});

test('the reference points: nine names, the same table for the Properties panel and the dialogs, top is the larger y', () => {
  const box = [0, 0, 4, 2];
  assert.deepEqual(REFS, ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br']);
  assert.deepEqual(refPointIn(box, 'tl'), [0, 2]);
  assert.deepEqual(refPointIn(box, 'br'), [4, 0]);
  assert.deepEqual(refPointIn(box, 'c'), [2, 1]);
  assert.deepEqual(refPointIn(box, 'r'), [4, 1]);
  assert.deepEqual(refPointIn(box, 'nonsense'), [2, 1], 'an unknown id is the center');
  assert.deepEqual(referenceOf(null, 'c'), null);
  assert.deepEqual(Object.keys(REF_XY), REFS);
  assert.deepEqual(Object.keys(REF_NAMES), REFS);
  assert.equal(refTitle('bl'), 'Bottom Left');
  assert.equal(refTitle('c'), 'Center');
});

test('the dialogs start from sensible numbers, and a memory that lost a field still has it', () => {
  assert.equal(TRANSFORM_DEFAULTS.angle, 90);
  assert.equal(TRANSFORM_DEFAULTS.scalePct, 100);
  assert.deepEqual([OFFSET_DEFAULTS.join, OFFSET_DEFAULTS.miter], ['round', 4]);
  const app = makeApp();
  app.remember('transform', { angle: 45 });
  assert.deepEqual(app.recall('transform', TRANSFORM_DEFAULTS), { ...TRANSFORM_DEFAULTS, angle: 45 });
  assert.ok(BUSY_AT < NO_PREVIEW_AT);
});

// ───────────────────────────── Transform Again ─────────────────────────────

test('repeatOf keeps the move or the matrix with its Copy and Scale Strokes choices, and nothing else', () => {
  assert.deepEqual(repeatOf('object.move', { ids: ['p1'], dx: 1, dy: 2 }), { id: 'object.move', params: { dx: 1, dy: 2 } });
  assert.deepEqual(repeatOf('object.move', { dx: 1, dy: 2, copy: true }), { id: 'object.move', params: { dx: 1, dy: 2, copy: true } });
  const m = [1, 0, 0, 1, 3, 0];
  assert.deepEqual(repeatOf('object.transform', { ids: ['p1'], m, copy: true, scaleStrokes: false }), { id: 'object.transform', params: { m, copy: true, scaleStrokes: false } });
  assert.deepEqual(repeatOf('object.transform', { m }), { id: 'object.transform', params: { m } });
  assert.notEqual(repeatOf('object.transform', { m }).params.m, m, 'a copy of the numbers, not the caller\'s array');
  assert.equal(repeatOf('object.delete', {}), null);
  assert.equal(repeatOf('path.offset', { d: 1 }), null);
});

test('app.run remembers the last move or transform that changed something, and no other command', () => {
  const app = makeApp();
  const [a] = addAll(app, rect(0));
  app.select([a]);
  assert.equal(app.lastTransform, null, 'nothing yet');
  app.run('object.setStyle', { style: { opacity: 0.5 } });
  assert.equal(app.lastTransform, null, 'a change of colour is not a transform');
  app.run('object.move', { dx: 1, dy: 0.5 });
  assert.deepEqual(app.lastTransform, { id: 'object.move', params: { dx: 1, dy: 0.5 } });
  app.run('object.move', { dx: 0, dy: 0 }); // changes nothing
  assert.deepEqual(app.lastTransform, { id: 'object.move', params: { dx: 1, dy: 0.5 } }, 'a move that moved nothing is not remembered');
  app.run('object.transform', { m: rotateMatrix(0.5, [1, 1]) });
  assert.equal(app.lastTransform.id, 'object.transform');
  app.run('object.delete', {});
  assert.equal(app.lastTransform.id, 'object.transform', 'other commands leave it alone');
  assert.equal(app.run('object.move', { ids: ['nope'], dx: 1, dy: 1 }, { quiet: true }).ok, false);
  assert.equal(app.lastTransform.id, 'object.transform', 'a refused command is not remembered');
});

test('Transform Again repeats the last move on what is selected now, as one undo step each', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rect(0), rect(6, 5));
  app.select([a]);
  assert.equal(transformAgain(app), false);
  assert.equal(app.toasts.at(-1).kind, 'warn', 'nothing to repeat says so');
  app.run('object.move', { dx: 1, dy: 0.5 });
  app.select([b]);
  assert.equal(transformAgain(app), true);
  assert.deepEqual(boxOf(items(app).find((i) => i.id === b)), [7, 5.5, 9, 7.5]);
  assert.equal(app.session.undoLabel(), 'Move', 'the step is named by what it did');
  app.undo();
  assert.deepEqual(boxOf(items(app).find((i) => i.id === b)), [6, 5, 8, 7], 'one Undo takes that repeat back');
});

test('Copy plus Transform Again makes an even row of copies, and a rotation about a fixed point makes a ring', () => {
  const app = makeApp();
  const [a] = addAll(app, rect(0));
  app.select([a]);
  assert.ok(app.run('object.transform', { m: moveMatrix(3, 0), copy: true }).ok);
  assert.equal(items(app).length, 2);
  assert.equal(app.selection.items.length, 1, 'the copy is selected');
  assert.ok(transformAgain(app));
  assert.ok(transformAgain(app));
  const boxes = items(app).map(boxOf).sort((p, q) => p[0] - q[0]);
  assert.equal(boxes.length, 4);
  assert.deepEqual(boxes.map((b) => b[0]), [0, 3, 6, 9], 'copies 3 inches apart');
  // a ring: rotate a copy 90 degrees about (5, 5), repeat twice
  const app2 = makeApp();
  const [r] = addAll(app2, rect(6, 4));
  app2.select([r]);
  assert.ok(app2.run('object.transform', { m: rotateMatrix(Math.PI / 2, [5, 5]), copy: true }).ok);
  assert.ok(transformAgain(app2));
  assert.ok(transformAgain(app2));
  assert.equal(items(app2).length, 4);
  const centres = items(app2).map((i) => { const b = boxOf(i); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; });
  const hits = (p) => centres.some((c) => pointNear(c, p, 1e-6));
  assert.ok(hits([7, 5]) && hits([5, 7]) && hits([3, 5]) && hits([5, 3]), `four copies on a ring round (5, 5): ${JSON.stringify(centres)}`);
});

// ───────────────────────────── how much work an offset is ─────────────────────────────

test('weightOf counts the segments of the selected paths, through groups', () => {
  const app = makeApp();
  const poly = (n) => makePath([{ closed: true, start: [0, 0], segs: Array.from({ length: n }, (_, i) => ({ k: 'L', p: i === n - 1 ? [0, 0] : [1 + i, (i % 2) * 2] })) }], style);
  const [a, b] = addAll(app, poly(5), poly(7));
  app.select([a]);
  assert.equal(weightOf(app), 5);
  app.select([a, b]);
  assert.equal(weightOf(app), 12);
  assert.ok(app.run('object.group', {}).ok);
  assert.equal(weightOf(app), 12, 'a group is the paths inside it');
  app.deselect();
  assert.equal(weightOf(app), 0);
});
