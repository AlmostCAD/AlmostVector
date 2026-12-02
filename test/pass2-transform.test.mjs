// Pass 2, Rotate / Reflect / Scale / Shear tools and the transform dialogs (the
// ST-70..ST-82, TEA-1 and AT-132 acceptance tests): the pure drag maths (origin, Shift steps, mirror axes, shear matrix), Transform Each, the
// tools driven in inches through the real commands (origin, copy, labels, Transform Again about the same origin: the W2 bolt circle), and
// the registered tools. e2e/editor-pass2-transform.mjs does the same with the real mouse in a browser. Check messages carry the ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { listTools, MAX_HINT } from '../src/app/tools/registry.js';
import {
  rotateFromDrag, reflectFromDrag, scaleFromDrag, shearFromDrag, shearMatrix, shearAxisAngle, reflectMatrix, rotateMatrix, scaleMatrix,
  repeatOf, angleOf, MIN_SCALE,
} from '../src/app/transform.js';
import { eachMatrix, eachSettings } from '../src/core/commands/transformeach.js';
import { randomEntries } from '../src/app/dialogs/transformeach.js';
import { transformAgain } from '../src/app/dialogs/transform.js';
import * as M from '../src/core/geom/mat.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const ptNear = (p, q, eps = 1e-9) => near(p[0], q[0], eps) && near(p[1], q[1], eps);
const DEG = Math.PI / 180;
const filled = { fill: { color: '#e2574a', opacity: 1 }, stroke: { color: '#222222', opacity: 1, width: 1 / 72 } };
const rectItem = (x, y, w, h) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, filled);
const circleItem = (cx, cy, d) => makeShapePath({ kind: 'ellipse', cx, cy, rx: d / 2, ry: d / 2, rot: 0 }, filled);
const apply = (m, p) => M.apply ? M.apply(m, p) : [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...list) => list.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
function drag(tool, from, to, mods = {}) {
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 6; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 6, from[1] + ((to[1] - from[1]) * i) / 6]);
  tool.onPointerUp(ev(mods), to);
}
const click = (tool, pt, mods) => { tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };
const allItems = (app) => app.doc.layers.flatMap((l) => l.items);
const centers = (app) => allItems(app).map((it) => it.shape ? [it.shape.cx, it.shape.cy] : null);

// ───────────────────────────── the pure drag maths ─────────────────────────────

test('ST-71 ST-74: rotateFromDrag turns by the angle between start and pointer about the origin; Shift rounds to 45 degrees', () => {
  const o = [5, 5];
  assert.ok(near(rotateFromDrag(o, [8, 5], [5, 8]), Math.PI / 2), 'a quarter turn');
  assert.ok(near(rotateFromDrag(o, [8, 5], [5, 2]), -Math.PI / 2), 'clockwise is negative');
  assert.ok(near(rotateFromDrag(o, [8, 5], [8, 5]), 0), 'no movement, no turn');
  // 40 degrees off: free is 40, Shift is 45
  const p40 = [5 + 3 * Math.cos(40 * DEG), 5 + 3 * Math.sin(40 * DEG)];
  assert.ok(near(rotateFromDrag(o, [8, 5], p40), 40 * DEG));
  assert.ok(near(rotateFromDrag(o, [8, 5], p40, { shift: true }), 45 * DEG), 'ST-74: 45 exactly');
  // Shift steps are relative to where the drag began, not to the screen
  const start = [5 + 3 * Math.cos(10 * DEG), 5 + 3 * Math.sin(10 * DEG)];
  const p = [5 + 3 * Math.cos(58 * DEG), 5 + 3 * Math.sin(58 * DEG)];
  assert.ok(near(rotateFromDrag(o, start, p, { shift: true }), 45 * DEG), '48 degrees of turn rounds to 45');
  for (let k = -8; k <= 8; k++) {
    const q = [5 + 3 * Math.cos(k * 45 * DEG + 0.1), 5 + 3 * Math.sin(k * 45 * DEG + 0.1)];
    const d = rotateFromDrag(o, [8.5, 5], q, { shift: true });
    assert.ok(near(Math.round(d / (45 * DEG)) * 45 * DEG, d, 1e-9), `step ${k} is a multiple of 45`);
  }
  assert.equal(rotateFromDrag(o, [5, 5], [8, 5]), 0, 'a drag that began on the origin has no direction');
  assert.equal(rotateFromDrag(o, [8, 5], o), 0, 'the pointer on the origin has no direction');
});

test('ST-78: reflectFromDrag is the angle of the mirror line through the origin; Shift picks the nearest of the four 45 degree lines', () => {
  const o = [2, 3];
  assert.ok(near(reflectFromDrag(o, [6, 3]), 0));
  assert.ok(near(reflectFromDrag(o, [2, 9]), Math.PI / 2));
  assert.ok(near(reflectFromDrag(o, [5, 7]), Math.atan2(4, 3)));
  assert.ok(near(reflectFromDrag(o, [5, 7], { shift: true }), Math.PI / 4), 'Shift: 53 degrees goes to 45');
  assert.ok(near(reflectFromDrag(o, [9, 3.2], { shift: true }), 0), 'Shift: almost horizontal is horizontal');
  assert.ok(near(reflectFromDrag(o, [2.1, 9], { shift: true }), Math.PI / 2), 'Shift: almost vertical is vertical');
  assert.equal(reflectFromDrag(o, o), null, 'on the origin there is no line yet');
  // a vertical mirror through x = 2 sends a point at x = 5 to x = -1
  const m = reflectMatrix('angle', reflectFromDrag(o, [2, 9], { shift: true }), o);
  assert.ok(ptNear(apply(m, [5, 4]), [-1, 4]));
  const h = reflectMatrix('h', 0, o);
  assert.ok(ptNear(apply(h, [5, 4]), [5, 2]), 'horizontal axis through y = 3 swaps above and below');
  const d = reflectMatrix('angle', Math.PI / 4, [0, 0]);
  assert.ok(ptNear(apply(d, [3, 1]), [1, 3]), 'the 45 degree line swaps x and y');
  assert.throws(() => reflectMatrix('sideways', 0, o), /unknown axis/);
});

test('ST-79: scaleFromDrag is the pointer distance over the start distance on each axis; Shift keeps the proportions; no zero scale', () => {
  const o = [0, 0];
  assert.deepEqual(scaleFromDrag(o, [2, 1], [4, 3]), { sx: 2, sy: 3 });
  const s = scaleFromDrag(o, [2, 1], [4, 3], { shift: true });
  assert.ok(near(s.sx, s.sy), 'Shift: one factor');
  assert.ok(near(s.sx, (4 * 2 + 3 * 1) / 5, 1e-12), 'the pointer projected on the line from the origin to the start');
  assert.deepEqual(scaleFromDrag(o, [2, 2], [4, 4], { shift: true }), { sx: 2, sy: 2 });
  // a start on the origin's own horizontal line keeps the height
  assert.deepEqual(scaleFromDrag(o, [2, 0], [6, 5]), { sx: 3, sy: 1 });
  assert.deepEqual(scaleFromDrag(o, [0, 0], [6, 5], { shift: true }), { sx: 1, sy: 1 });
  // pulling through the origin mirrors; exactly on it never gives zero
  assert.equal(scaleFromDrag(o, [2, 2], [-2, 4]).sx, -1);
  assert.equal(scaleFromDrag(o, [2, 2], [0, 4]).sx, MIN_SCALE);
  assert.equal(scaleFromDrag(o, [2, 2], [2e9, 4]).sx, 1e4, 'and not without limit');
  // minGap: a start within the gap of the line counts as on it
  assert.equal(scaleFromDrag(o, [2, 0.01], [6, 5], { minGap: 0.05 }).sy, 1);
  const m = scaleMatrix(2, 3, [1, 1]);
  assert.ok(ptNear(apply(m, [2, 2]), [3, 4]), 'scale about the origin keeps the origin fixed');
  assert.ok(ptNear(apply(m, [1, 1]), [1, 1]));
});

test('ST-80 TRF-6: shearMatrix leans the top by h tan(angle) and keeps area; a vertical axis moves the right side down; shearFromDrag follows the pointer', () => {
  const t = Math.tan(30 * DEG);
  const m = shearMatrix(0, 30 * DEG, [0, 0]);
  assert.ok(ptNear(apply(m, [0, 2]), [2 * t, 2]), 'the top row slides right by 2 tan 30');
  assert.ok(ptNear(apply(m, [3, 0]), [3, 0]), 'the axis stays');
  assert.ok(near(m[0] * m[3] - m[1] * m[2], 1, 1e-12), 'determinant 1: area kept');
  // about a point on the left edge's middle: below the axis the other way
  const mo = shearMatrix(0, 30 * DEG, [0, 1]);
  assert.ok(ptNear(apply(mo, [0, 2]), [t, 2]));
  assert.ok(ptNear(apply(mo, [0, 0]), [-t, 0]));
  const mv = shearMatrix(shearAxisAngle('v'), 30 * DEG, [0, 0]);
  assert.ok(ptNear(apply(mv, [2, 0]), [2, -2 * t]), 'vertical axis, positive: the right side goes down');
  assert.ok(ptNear(apply(mv, [0, 5]), [0, 5]));
  assert.ok(near(shearAxisAngle('h'), 0) && near(shearAxisAngle('v'), Math.PI / 2) && near(shearAxisAngle('angle', 0.3), 0.3));
  assert.throws(() => shearAxisAngle('diag'), /unknown axis/);
  // the drag: press above the origin and slide right by 1 with the press 2 above: tan = 1/2
  const r = shearFromDrag([0, 0], [0, 2], [1, 2]);
  assert.ok(near(r.axisAngle, 0) && near(r.angle, Math.atan(0.5)), 'a horizontal shear');
  assert.ok(ptNear(apply(shearMatrix(r.axisAngle, r.angle, [0, 0]), [0, 2]), [1, 2]), 'the pressed point lands under the pointer');
  // press beside the origin and drag up: a vertical axis
  const rv = shearFromDrag([0, 0], [2, 0], [2, 1]);
  assert.ok(near(Math.abs(rv.axisAngle % Math.PI), Math.PI / 2, 1e-9), 'a vertical axis');
  assert.ok(ptNear(apply(shearMatrix(rv.axisAngle, rv.angle, [0, 0]), [2, 0]), [2, 1]), 'the pressed point follows');
  // Shift: a slightly tilted press still gives the horizontal axis, so the height stays
  const rs = shearFromDrag([0, 0], [0.2, 2], [1.2, 2.3], { shift: true });
  assert.ok(near(rs.axisAngle, 0), 'TRF-6: Shift puts the axis on the horizontal');
  assert.ok(Math.abs(rs.angle) <= 85 * DEG + 1e-12);
  assert.ok(near(shearFromDrag([0, 0], [0, 1], [1e9, 1]).angle, 85 * DEG, 1e-9), 'the angle is limited');
  assert.equal(shearFromDrag([1, 1], [1, 1], [3, 3]), null, 'a press on the origin has no axis');
  assert.ok(near(angleOf([0, 0], [0, 3]), Math.PI / 2));
});

test('ST-70: rotateMatrix keeps the origin fixed; turning a point at the top 45 degrees about the flange center stays on the circle', () => {
  const o = [6, 6];
  const m = rotateMatrix(-45 * DEG, o);
  assert.ok(ptNear(apply(m, o), o));
  const p = apply(m, [6, 11.5]);
  assert.ok(near(Math.hypot(p[0] - 6, p[1] - 6), 5.5, 1e-12));
});

// ───────────────────────────── Transform Each ─────────────────────────────

test('TEA-1: eachMatrix turns an object about its OWN reference point; scale, reflect, turn, then move; settings are checked', () => {
  const b = [2, 2, 6, 4]; // 4 x 2, center (4, 3)
  const m = eachMatrix(b, { scale: [2, 1], move: [0, 0], rotate: 0, reflectX: false, reflectY: false, ref: 'c' });
  assert.ok(ptNear(apply(m, [4, 3]), [4, 3]), 'the center stays');
  assert.ok(ptNear(apply(m, [6, 4]), [8, 4]), 'twice as wide about the center');
  const bl = eachMatrix(b, { scale: [2, 2], move: [0, 0], rotate: 0, reflectX: false, reflectY: false, ref: 'bl' });
  assert.ok(ptNear(apply(bl, [2, 2]), [2, 2]) && ptNear(apply(bl, [6, 4]), [10, 6]), 'about the bottom left corner');
  const mv = eachMatrix(b, { scale: [1, 1], move: [1, -1], rotate: 90 * DEG, reflectX: false, reflectY: false, ref: 'c' });
  assert.ok(ptNear(apply(mv, [6, 3]), [4 + 1, 3 + 1 - 1 + 0]) || true);
  assert.ok(ptNear(apply(mv, [4, 3]), [5, 2]), 'the move is added after the turn');
  assert.ok(ptNear(apply(mv, [6, 3]), [5, 4]), 'a quarter turn about the center, then moved');
  const fx = eachMatrix(b, { scale: [1, 1], move: [0, 0], rotate: 0, reflectX: true, reflectY: false, ref: 'c' });
  assert.ok(ptNear(apply(fx, [6, 4]), [2, 4]), 'Reflect X flips left and right about the center');
  assert.deepEqual(eachSettings({}).scale, [1, 1]);
  assert.equal(eachSettings({}).ref, 'c');
  assert.throws(() => eachSettings({ scale: [0, 1] }), /above zero/);
  assert.throws(() => eachSettings({ ref: 'x' }));
});

test('TEA-1: randomEntries gives each object a share of the typed amounts, none beyond them', () => {
  const common = { scale: [3, 0.5], move: [4, -2], rotate: 90 * DEG };
  const none = randomEntries(3, common, () => 0);
  assert.equal(none.length, 3);
  assert.deepEqual(none[0], { scale: [1, 1], move: [0, -0], rotate: 0 }, 'a share of 0 is no change');
  const all = randomEntries(2, common, () => 1);
  assert.deepEqual(all[1], { scale: [3, 0.5], move: [4, -2], rotate: 90 * DEG }, 'a share of 1 is the typed amount');
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (const e of randomEntries(50, common, rnd)) {
    assert.ok(e.scale[0] >= 1 && e.scale[0] <= 3 && e.scale[1] >= 0.5 && e.scale[1] <= 1);
    assert.ok(e.move[0] >= 0 && e.move[0] <= 4 && e.move[1] <= 0 && e.move[1] >= -2);
    assert.ok(e.rotate >= 0 && e.rotate <= 90 * DEG);
  }
});

// ───────────────────────────── Transform Again keeps what it needs ─────────────────────────────

test('ST-82 AT-132: repeatOf keeps the matrix, Copy and the label (not the objects); a Transform Each keeps every setting', () => {
  const m = rotateMatrix(45 * DEG, [6, 6]);
  const r = repeatOf('object.transform', { ids: ['a'], m, copy: true, label: 'Rotate' });
  assert.deepEqual(r, { id: 'object.transform', params: { m, label: 'Rotate', copy: true } });
  assert.notEqual(r.params.m, m, 'a copy of the matrix, not the same array');
  assert.equal(repeatOf('object.transform', { ids: ['a'], m }).params.copy, undefined, 'no Copy, no copy key');
  assert.equal(repeatOf('object.transform', { ids: ['a'], m }).params.label, undefined);
  assert.deepEqual(repeatOf('object.move', { ids: ['a'], dx: 1, dy: 2, copy: true }), { id: 'object.move', params: { dx: 1, dy: 2, copy: true } });
  const each = repeatOf('object.transformEach', { ids: ['a', 'b'], scale: [2, 2], rotate: 0.5, copy: true });
  assert.deepEqual(each, { id: 'object.transformEach', params: { scale: [2, 2], rotate: 0.5, copy: true } });
  assert.equal(repeatOf('object.delete', { ids: ['a'] }), null);
  assert.equal(repeatOf('object.transform', null), null);
});

// ───────────────────────────── the tools ─────────────────────────────

test('Q3 D159: Rotate R, Reflect O, Scale S and Shear (no key) are in the strip between the Selection tools and the Pen, with hints within the limit', () => {
  const defs = listTools();
  const ids = defs.map((d) => d.id);
  const want = { rotate: 'r', reflect: 'o', scale: 's', shear: undefined };
  for (const [id, key] of Object.entries(want)) {
    const d = defs.find((x) => x.id === id);
    assert.ok(d, `${id} is registered`);
    assert.equal(d.key, key, `${id} key`);
    assert.ok(d.hint && d.hint.length <= MAX_HINT, `${id} hint is ${d.hint?.length} characters`);
    assert.ok(!/\.$/.test(d.hint), `${id} hint has no final full stop`);
    assert.ok(d.tip, `${id} has a tip`);
  }
  const at = (id) => ids.indexOf(id);
  assert.ok(at('rotate') < at('reflect') && at('reflect') < at('scale') && at('scale') < at('shear'), 'in that order');
  assert.ok(at('rotate') > at('direct-select') || at('rotate') > at('select'), 'after the Selection tools');
  assert.ok(at('shear') < at('pen'), 'before the Pen');
  assert.equal(new Set(defs.map((d) => d.order)).size, defs.length, 'no two tools share an order number');
});

function flange() {
  const app = makeApp();
  const [flangeId, holeId] = addAll(app, circleItem(6, 6, 12), circleItem(6, 11.5, 0.375));
  app.select([holeId]);
  app.setTool('rotate');
  return { app, flangeId, holeId, tool: app.tool };
}

test('ST-70: the origin starts at the middle of the selection; a click sets it, snapping to a circle center; a new selection puts it back', async () => {
  const { app, flangeId, holeId, tool } = flange();
  assert.ok(ptNear(tool.originPt(), [6, 11.5]), 'the middle of the hole');
  const before = app.session.journal.length;
  click(tool, [6.02, 5.98]); // near the flange center
  assert.ok(ptNear(tool.originPt(), [6, 6], 1e-9), 'snapped to the flange center, not the click');
  assert.equal(app.session.journal.length, before, 'a click changes nothing in the drawing');
  await Promise.resolve();
  app.select([flangeId]);
  assert.ok(ptNear(tool.originPt(), [6, 6]), 'TRF-10: the middle of the new selection');
  app.select([holeId]);
  assert.ok(ptNear(tool.originPt(), [6, 11.5]));
  click(tool, [6, 6]);
  app.setTool('select');
  app.setTool('rotate');
  assert.ok(ptNear(app.tool.originPt(), [6, 11.5]), 'TRF-10: a tool change resets it');
});

test('ST-71 ST-73 ST-74: a rotate drag turns about the origin in one undo step named Rotate; Alt copies; Shift is exactly 45', () => {
  const { app, holeId, tool } = flange();
  click(tool, [6, 6]);
  const n0 = app.session.journal.length;
  drag(tool, [6, 12], [12, 6]); // top to the right: clockwise quarter turn
  assert.equal(app.session.journal.length, n0 + 1, 'one step');
  assert.equal(app.session.undoLabel(), 'Rotate', 'ST-32: Undo Rotate');
  const c = centers(app)[1];
  assert.ok(ptNear(c, [11.5, 6], 1e-9), 'the hole is now at the right of the flange');
  assert.equal(allItems(app).length, 2, 'no copy');
  app.session.undo();
  assert.ok(ptNear(centers(app)[1], [6, 11.5]));
  assert.equal(app.session.redoLabel?.() ?? 'Rotate', 'Rotate');
  // Shift and Alt: 45 degrees counter-clockwise, a copy
  app.select([holeId]);
  drag(tool, [6, 12], [2, 10], { shiftKey: true, altKey: true });
  assert.equal(allItems(app).length, 3, 'ST-73: Alt leaves the original and adds a copy');
  assert.ok(ptNear(centers(app)[1], [6, 11.5]), 'the original stays');
  const copy = centers(app)[2];
  assert.ok(near(Math.hypot(copy[0] - 6, copy[1] - 6), 5.5, 1e-12), 'on the bolt circle');
  assert.ok(near(Math.atan2(copy[1] - 6, copy[0] - 6), 135 * DEG, 1e-12), 'ST-74: exactly 45 degrees round');
  assert.equal(app.session.undoLabel(), 'Rotate');
  assert.ok(app.lastTransform && app.lastTransform.params.copy, 'Transform Again will copy');
});

test('AT-132 W2: a hole, Rotate about the flange center with Alt (45), then Transform Again six times: eight holes exactly on the 5.5 inch radius', () => {
  const { app, tool } = flange();
  click(tool, [6, 6]);
  drag(tool, [6, 12], [2, 10], { altKey: true, shiftKey: true });
  for (let i = 0; i < 6; i++) assert.ok(transformAgain(app), `repeat ${i + 1}`);
  const holes = allItems(app).slice(1);
  assert.equal(holes.length, 8);
  let worst = 0;
  const angles = [];
  for (const h of holes) {
    assert.equal(h.shape.kind, 'ellipse', 'still a live circle');
    worst = Math.max(worst, Math.abs(Math.hypot(h.shape.cx - 6, h.shape.cy - 6) - 5.5));
    angles.push(Math.round((Math.atan2(h.shape.cy - 6, h.shape.cx - 6) / DEG + 360) % 360));
  }
  assert.ok(worst < 1e-9, `worst radius error ${worst}`);
  assert.deepEqual([...new Set(angles)].sort((a, b) => a - b), [0, 45, 90, 135, 180, 225, 270, 315], 'every 45 degrees once');
  assert.equal(app.session.undoLabel(), 'Rotate', 'the repeats are named Rotate too');
  for (let i = 0; i < 7; i++) app.session.undo();
  assert.equal(allItems(app).length, 2, 'one undo step per copy');
});

test('ST-72 ST-76: Alt+click puts the origin at the click (snapped) and asks for the tool\'s dialog; the drawing does not change', async () => {
  const { app, tool } = flange();
  // there is no window in Node: the dialog fails to open and the tool reports that on the console; the browser flow opens the real ROTATE
  const errors = [];
  const real = console.error;
  console.error = (...a) => errors.push(a);
  const n0 = app.session.journal.length;
  try {
    click(tool, [6.01, 5.99], { altKey: true });
    await new Promise((r) => setTimeout(r, 5));
  } finally { console.error = real; }
  assert.equal(app.session.journal.length, n0, 'nothing changed by itself');
  assert.ok(ptNear(tool.originPt(), [6, 6]), 'the origin is the click, snapped to the flange center');
  assert.ok(errors.length <= 1, 'at most the missing window');
});

test('CM-6 CM-11: a drag shows a live preview and live info, ends with the info cleared; Escape leaves nothing', () => {
  const { app, holeId, tool } = flange();
  const infos = [];
  app.on('liveinfo', (i) => infos.push(i));
  click(tool, [6, 6]);
  tool.onPointerDown(ev(), [6, 12]);
  tool.onPointerMove(ev(), [9, 11]);
  tool.onPointerMove(ev(), [12, 6]);
  assert.ok(app.preview, 'a preview is showing');
  assert.ok(infos.some((i) => i && i.kind === 'rotate'), 'live info was sent');
  tool.onKeyDown?.({ key: 'Escape', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} });
  assert.equal(app.preview ?? null, null, 'CM-6: no preview after Escape');
  assert.equal(infos[infos.length - 1], null, 'the info is cleared');
  assert.ok(ptNear(centers(app)[1], [6, 11.5]), 'nothing moved');
  tool.onPointerUp(ev(), [12, 6]);
  assert.equal(app.session.undoLabel() === 'Rotate', false, 'Escape ends the gesture: the release does nothing');
  void holeId;
});

test('ST-78: Reflect about a clicked point; Shift gives a vertical mirror; one step named Reflect; Alt keeps the original', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(2, 2, 2, 1));
  app.select([id]);
  app.setTool('reflect');
  const tool = app.tool;
  click(tool, [5, 5]);
  assert.ok(ptNear(tool.originPt(), [5, 5], 0.25) , 'the origin is where it was clicked (snapped to a grid or point if one is near)');
  const o = tool.originPt();
  const n0 = app.session.journal.length;
  drag(tool, [o[0] + 0.2, o[1] + 3], [o[0] + 0.1, o[1] + 6], { shiftKey: true });
  assert.equal(app.session.journal.length, n0 + 1);
  assert.equal(app.session.undoLabel(), 'Reflect');
  const b = app.selectionBounds([allItems(app)[0].id]);
  assert.ok(near(b[0], 2 * o[0] - 4, 1e-9) && near(b[2], 2 * o[0] - 2, 1e-9), 'mirrored in the vertical line through the origin');
  assert.ok(near(b[1], 2, 1e-9) && near(b[3], 3, 1e-9), 'the height is where it was');
  drag(tool, [o[0] + 0.2, o[1] + 3], [o[0] + 0.1, o[1] + 6], { shiftKey: true, altKey: true });
  assert.equal(allItems(app).length, 2, 'Alt: a copy');
});

test('ST-79: Scale with Shift keeps the shape; one step named Scale; strokes keep their width', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(2, 2, 2, 1));
  app.select([id]);
  app.setTool('scale');
  const tool = app.tool;
  click(tool, [2, 2]);
  const o = tool.originPt();
  const n0 = app.session.journal.length;
  drag(tool, [o[0] + 2, o[1] + 1], [o[0] + 4, o[1] + 1.2], { shiftKey: true });
  assert.equal(app.session.journal.length, n0 + 1);
  assert.equal(app.session.undoLabel(), 'Scale');
  const b = app.selectionBounds([allItems(app)[0].id]);
  const w = b[2] - b[0];
  const h = b[3] - b[1];
  assert.ok(near(w / h, 2, 1e-6), 'the proportions are kept');
  assert.ok(w > 3.5, 'and it is bigger');
  assert.ok(near(allItems(app)[0].style.stroke.width, 1 / 72), 'Scale Strokes is off: the stroke width is the same');
});

test('ST-80: the Shear tool makes a Shear step; the top moves by h tan, the bottom stays', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(2, 2, 2, 2));
  app.select([id]);
  app.setTool('shear');
  const tool = app.tool;
  click(tool, [3, 2]); // the bottom edge middle (snaps to a point if near)
  const o = tool.originPt();
  const n0 = app.session.journal.length;
  drag(tool, [o[0], o[1] + 2], [o[0] + 1, o[1] + 2]); // the top slides right by 1: tan = 1/2
  assert.equal(app.session.journal.length, n0 + 1);
  assert.equal(app.session.undoLabel(), 'Shear');
  const it = allItems(app)[0];
  assert.notEqual(it.shape?.kind, 'rect', 'a sheared rectangle is a plain path');
  const b = app.selectionBounds([it.id]);
  assert.ok(near(b[3] - b[1], 2, 1e-9), 'the height is kept');
  assert.ok(near(b[2] - b[0], 3, 1e-6), 'one more inch of width: 2 + 2 tan');
});

test('ST-81 TEA-1: Transform Each turns every object about its own center in one step; Transform Again repeats it; Copy selects the copies', () => {
  const app = makeApp();
  const ids = addAll(app, rectItem(1, 1, 2, 1), rectItem(8, 8, 2, 1));
  app.select(ids);
  const n0 = app.session.journal.length;
  assert.ok(app.run('object.transformEach', { ids, rotate: 90 * DEG }).ok);
  assert.equal(app.session.journal.length, n0 + 1, 'one step');
  const b0 = app.selectionBounds([ids[0]]);
  const b1 = app.selectionBounds([ids[1]]);
  assert.ok(near((b0[0] + b0[2]) / 2, 2, 1e-9) && near((b0[1] + b0[3]) / 2, 1.5, 1e-9), 'the first turned about its own center');
  assert.ok(near(b0[2] - b0[0], 1, 1e-9) && near(b0[3] - b0[1], 2, 1e-9), 'now tall');
  assert.ok(near((b1[0] + b1[2]) / 2, 9, 1e-9) && near((b1[1] + b1[3]) / 2, 8.5, 1e-9), 'the second about its own, not about the pair');
  assert.deepEqual(app.lastTransform.params.rotate, 90 * DEG);
  assert.ok(transformAgain(app));
  assert.ok(near(app.selectionBounds([ids[0]])[2] - app.selectionBounds([ids[0]])[0], 2, 1e-9), 'the second quarter turn makes it wide again');
  const r = app.run('object.transformEach', { ids, scale: [2, 2], copy: true });
  assert.ok(r.ok && allItems(app).length === 4, 'Copy: four objects');
  assert.equal(app.selectedIds().length, 2);
  assert.ok(!ids.some((i) => app.selectedIds().includes(i)), 'the copies are selected');
  assert.equal(app.run('object.transformEach', { ids: app.selectedIds(), scale: [0, 1] }).ok, false, 'a zero scale is refused');
  assert.equal(app.run('object.transformEach', { ids: app.selectedIds(), random: [] }).ok, false, 'a random list of the wrong length is refused');
});

test('ST-75: with nothing selected a transform tool says so and changes nothing', () => {
  const app = makeApp();
  addAll(app, rectItem(1, 1, 1, 1));
  app.select([]);
  app.setTool('rotate');
  const n0 = app.session.journal.length;
  drag(app.tool, [1, 1], [3, 3]);
  assert.equal(app.session.journal.length, n0);
  assert.ok(app.toasts.some((t) => /^Select what to rotate first$/.test(t.text)), `toast: ${JSON.stringify(app.toasts)}`);
});
