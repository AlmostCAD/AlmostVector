// One group of tests per catalogue command (the registry in src/core/commands/), each also checking undo / redo, and a random
// run of many commands that must leave a valid document that undo takes all the way back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, replayJournal } from '../src/core/engine.js';
import { listCommands } from '../src/core/commands/registry.js';
import { createDoc, makePath, makeShapePath, makeGroup, findItem, validateDoc, itemBounds, walkItems, LAYER_COLORS } from '../src/core/doc/model.js';
import { shapeSubpaths } from '../src/core/doc/shapes.js';
import * as P from '../src/core/geom/path.js';
import * as S from '../src/core/geom/seg.js';
import * as M from '../src/core/geom/mat.js';
import { arcInfo } from '../src/core/geom/arc.js';
import { prng, near, nearPt, clone, distToPolyline } from './helpers.mjs';

const STROKE = (w = 0.1) => ({ fill: null, stroke: { color: '#000000', width: w } });
const FILL = { fill: { color: '#ff0000' }, stroke: null };
const rectShape = (cx, cy, w, h, r = 0, rot = 0) => ({ kind: 'rect', cx, cy, w, h, r, rot });
const rect = (x, y, w, h, style = FILL) => makeShapePath(rectShape(x + w / 2, y + h / 2, w, h), style);
const circle = (cx, cy, r, style = FILL) => makeShapePath({ kind: 'ellipse', cx, cy, rx: r, ry: r, rot: 0 }, style);
const poly = (pts, closed = true, style = FILL) => makePath([P.polylineSubpath(pts, closed)], style);

function fresh(w = 100, h = 100, opts = {}) {
  return createSession({ doc: createDoc({ w, h }), ...opts });
}

/** Every command id some test below ran successfully (the last test checks that all commands are among them). */
const EXECUTED = new Set();
/** path.offset and path.boolean are written and tested elsewhere (src/core/geom/offset.js, boolean.js and their commands). */
const OTHER_PEOPLES_COMMANDS = /^path\.(offset|boolean)$/;
/** The Pen's later commands are exercised in test/pass1-pen.test.mjs; here they only have to run once (test below) and are left out of the random run. */
const PEN_PASS1_COMMANDS = /^path\.(penHandle|penBack|penConnect)$/;
/** Pass 2 (Transform Each): run by the test below and by test/pass2-transform.test.mjs; left out of the random run. */
const PASS2_TRANSFORM_COMMANDS = /^object\.transformEach$/;
/** Pass 2 (isolation): object.inGroup wraps another command; run by the test below and by test/pass2-select.test.mjs; left out of the random run. */
const PASS2_INGROUP_COMMANDS = /^object\.inGroup$/;
/** Pass 2 (Shape Builder, Outline Stroke, Expand, fill rule): run by the test below and by test/pass2-builder.test.mjs; left out of the random run. */
const PASS2_BUILDER_COMMANDS = /^(path\.(shapeBuilder|outlineStroke|setFillRule)|object\.expand)$/;

/** Executes and expects success; the document must stay valid. */
function run(s, id, params) {
  const r = s.execute(id, params);
  assert.equal(r.ok, true, `${id} ${JSON.stringify(params)}: ${r.error}`);
  EXECUTED.add(id);
  assert.deepEqual(validateDoc(s.doc), [], `${id} left an invalid document`);
  return r;
}

/** Executes and expects a refusal that matches `re`, with everything untouched. */
function refuses(s, id, params, re) {
  const doc = s.doc;
  const sel = s.selection;
  const steps = s.journal.length;
  const r = s.execute(id, params);
  assert.equal(r.ok, false, `${id} should have been refused`);
  assert.match(r.error, re);
  assert.equal(r.internal, undefined, `${id}: ${r.error}`);
  assert.equal(s.doc, doc);
  assert.equal(s.selection, sel);
  assert.equal(s.journal.length, steps);
}

/** run() plus: one history step, undo gives the very same earlier document and selection, redo the very same later one. */
function steps(s, id, params) {
  const before = s.doc;
  const selBefore = s.selection;
  const n = s.journal.length;
  const r = run(s, id, params);
  assert.equal(r.changed, true, `${id} should change the document`);
  assert.equal(s.journal.length, n + 1);
  const after = s.doc;
  const selAfter = s.selection;
  assert.equal(s.undo(), true);
  assert.equal(s.doc, before, `${id}: undo restores the document`);
  assert.deepEqual(s.selection, selBefore, `${id}: undo restores the selection`);
  assert.equal(s.redo(), true);
  assert.equal(s.doc, after, `${id}: redo restores the document`);
  assert.deepEqual(s.selection, selAfter);
  return r;
}

const get = (s, id) => {
  const f = findItem(s.doc, id);
  assert.ok(f, `item ${id} exists`);
  return f.item;
};
const idsOf = (s, layer = 0) => s.doc.layers[layer].items.map((i) => i.id);
const addAll = (s, ...items) => run(s, 'object.add', { items }).selection.items;
const allIds = (doc) => {
  const out = [];
  walkItems(doc, (it) => {
    out.push(it.id);
  });
  return out;
};
const noEmptyGroups = (doc) => walkItems(doc, (it) => assert.ok(it.type !== 'group' || it.items.length > 0, `group ${it.id} is not empty`));

/** Sampled polyline of every subpath (reference geometry independent of the library's bounds / flatten code). */
function samples(item, per = 200) {
  return item.subpaths.map((sp) => {
    const pts = [sp.start];
    let p0 = sp.start;
    for (const s of sp.segs) {
      for (let j = 1; j <= per; j++) pts.push(S.segPoint(p0, s, j / per));
      p0 = s.p;
    }
    return pts;
  });
}
const sampledBox = (item) => {
  const all = samples(item).flat();
  return [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
};
const nearBox = (a, b, eps = 1e-9) => a.forEach((v, i) => near(v, b[i], eps));

// ---------------------------------------------------------------------------------------------------------------
// object.add

test('object.add: fresh ids on top of the active layer, selected, geometry from a live shape, defaults filled in', () => {
  const s = fresh();
  const given = rect(1, 1, 4, 2);
  given.id = 'p77'; // an id the caller made up is replaced
  const input = clone(given);
  const r = steps(s, 'object.add', { items: [given, { type: 'path', shape: { kind: 'ellipse', cx: 10, cy: 10, rx: 2, ry: 2, rot: 0 } }] });
  assert.deepEqual(given, input, 'the caller\'s item is not touched');
  assert.deepEqual(r.selection.items, ['p2', 'p3']);
  assert.deepEqual(idsOf(s), ['p2', 'p3']);
  const circ = get(s, 'p3');
  assert.deepEqual(circ.subpaths, shapeSubpaths({ kind: 'ellipse', cx: 10, cy: 10, rx: 2, ry: 2, rot: 0 }), 'geometry built from the shape');
  assert.deepEqual(circ.style, { fill: { color: '#ffffff', opacity: 1 }, stroke: { color: '#000000', opacity: 1, width: 1 / 72, cap: 'butt', join: 'miter', miter: 10, dash: null }, opacity: 1 }, 'default style');
  assert.equal(circ.fillRule, 'nonzero');
  assert.equal(circ.name, '');
  // more items go on top of what is there
  const r2 = run(s, 'object.add', { items: [rect(20, 20, 1, 1)] });
  assert.deepEqual(idsOf(s), ['p2', 'p3', r2.selection.items[0]]);
  assert.equal(s.doc.nextId, 5);
});

test('object.add: a group arrives with fresh ids all the way down; the layer param and the active layer decide where', () => {
  const s = fresh();
  run(s, 'layer.add', { name: 'Top' });
  const top = s.activeLayer;
  const g = makeGroup([rect(0, 0, 1, 1), makeGroup([rect(2, 0, 1, 1)])]);
  g.id = 'g1';
  g.items[0].id = 'p1';
  const r = steps(s, 'object.add', { items: [g], layer: 'L1' });
  assert.equal(s.doc.layers[0].items.length, 1, 'the layer param wins over the active layer');
  assert.equal(s.doc.layers[1].items.length, 0);
  const ids = allIds(s.doc);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.includes('g1') && !ids.includes('p1'));
  assert.equal(r.selection.items.length, 1);
  run(s, 'object.add', { items: [rect(0, 0, 1, 1)] });
  assert.equal(s.doc.layers[1].items.length, 1, 'no layer param: the active layer');
  assert.equal(s.activeLayer, top);
});

test('object.add: refuses what is not an item, bad geometry, bad style, and locked or hidden layers - nothing is added', () => {
  const s = fresh();
  refuses(s, 'object.add', {}, /nothing to add/);
  refuses(s, 'object.add', { items: [] }, /nothing to add/);
  refuses(s, 'object.add', { items: [5] }, /An item to add is missing/);
  refuses(s, 'object.add', { items: [{ type: 'circle' }] }, /must be a path or a group, not "circle"/);
  refuses(s, 'object.add', { items: [{ type: 'path' }] }, /needs at least one subpath/);
  refuses(s, 'object.add', { items: [{ type: 'path', subpaths: [] }] }, /needs at least one subpath/);
  refuses(s, 'object.add', { items: [{ type: 'path', subpaths: [{ closed: false, start: [0, 0], segs: [] }] }] }, /needs at least one segment/);
  refuses(s, 'object.add', { items: [{ type: 'path', subpaths: [{ closed: true, start: [0, 0], segs: [{ k: 'L', p: [1, 1] }, { k: 'L', p: [2, 0] }] }] }] }, /must end exactly at its start/);
  refuses(s, 'object.add', { items: [{ type: 'path', subpaths: [{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [1, 1], b: 0 }] }] }] }, /needs a bulge that is not zero/);
  refuses(s, 'object.add', { items: [{ type: 'path', subpaths: [{ closed: false, start: [0, NaN], segs: [{ k: 'L', p: [1, 1] }] }] }] }, /start point is not a pair of numbers/);
  refuses(s, 'object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 0, cy: 0, w: -1, h: 1 } }] }, /width and a height above zero/);
  refuses(s, 'object.add', { items: [{ ...rect(0, 0, 1, 1), style: { fill: { color: 'not a colour' } } }] }, /is not a color/);
  refuses(s, 'object.add', { items: [{ ...rect(0, 0, 1, 1), fillRule: 'sometimes' }] }, /fillRule must be/);
  refuses(s, 'object.add', { items: [rect(0, 0, 1, 1), 5] }, /An item to add is missing/);
  refuses(s, 'object.add', { items: [makeGroup([])] }, /group needs a list of items/);
  refuses(s, 'object.add', { items: [{ ...rect(0, 0, 1, 1), shape: { ...rectShape(0, 0, 5, 5) } }] }, /does not match its live shape/);
  refuses(s, 'object.add', { items: [rect(0, 0, 1, 1)], layer: 'L99' }, /There is no layer/);
  run(s, 'layer.setProps', { id: 'L1', locked: true });
  refuses(s, 'object.add', { items: [rect(0, 0, 1, 1)] }, /Layer "Layer 1" is locked/);
  run(s, 'layer.setProps', { id: 'L1', locked: false, visible: false });
  refuses(s, 'object.add', { items: [rect(0, 0, 1, 1)] }, /Layer "Layer 1" is hidden/);
});

// ---------------------------------------------------------------------------------------------------------------
// object.transform, object.move

test('object.move: translates, selection default, ids param, copy, undo / redo', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 4, 2), circle(10, 10, 2));
  const rectBefore = clone(get(s, a));
  steps(s, 'object.move', { dx: 3, dy: -1 });
  assert.deepEqual(get(s, a).shape, { ...rectBefore.shape, cx: rectBefore.shape.cx + 3, cy: rectBefore.shape.cy - 1 }, 'live shape follows, other numbers exact');
  nearPt(get(s, a).subpaths[0].start, [rectBefore.subpaths[0].start[0] + 3, rectBefore.subpaths[0].start[1] - 1], 1e-12);
  const c = get(s, b);
  assert.deepEqual(c.subpaths[0].segs.map((g) => g.k), ['A', 'A'], 'the circle is still two true arcs');
  nearPt(c.subpaths[0].start, [10 + 2 + 3, 10 - 1], 1e-12);
  // only the ids given
  run(s, 'object.move', { ids: [b], dx: 1, dy: 1 });
  nearPt(get(s, b).subpaths[0].start, [16, 10], 1e-12);
  assert.deepEqual(get(s, a).shape.cx, rectBefore.shape.cx + 3);
  // a copy: originals stay, copies are selected, directly above the originals
  const before = clone(s.doc);
  const r = steps(s, 'object.move', { ids: [a], dx: 5, dy: 0, copy: true });
  assert.equal(r.selection.items.length, 1);
  assert.deepEqual(idsOf(s), [a, r.selection.items[0], b]);
  assert.deepEqual(get(s, a), before.layers[0].items[0]);
  assert.equal(get(s, r.selection.items[0]).shape.cx, before.layers[0].items[0].shape.cx + 5);
  // the group and its child both selected: the group moves once
  const g = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  const child = get(s, g).items[0].id;
  const box0 = itemBounds(get(s, g));
  run(s, 'object.move', { ids: [g, child], dx: 2, dy: 0 });
  nearBox(itemBounds(get(s, g)), [box0[0] + 2, box0[1], box0[2] + 2, box0[3]], 1e-12);
});

test('object.move: refuses nothing selected, bad numbers, unknown / locked / hidden items; zero move is not a step', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 4, 2), rect(10, 0, 4, 2));
  s.setSelection({ items: [] });
  refuses(s, 'object.move', { dx: 1, dy: 1 }, /Nothing is selected/);
  refuses(s, 'object.move', { ids: [a], dx: 1 }, /dy must be a number/);
  refuses(s, 'object.move', { ids: [a], dx: Infinity, dy: 0 }, /dx must be a number/);
  refuses(s, 'object.move', { ids: 'p2', dx: 1, dy: 0 }, /ids must be a list of ids/);
  refuses(s, 'object.move', { ids: [a, 'p99'], dx: 1, dy: 0 }, /There is no object with the id "p99"/);
  refuses(s, 'object.move', { ids: [a], dx: 1, dy: 0, copy: 'yes' }, /copy must be true or false/);
  run(s, 'object.setProps', { id: a, locked: true });
  refuses(s, 'object.move', { ids: [a, b], dx: 1, dy: 0 }, /Path p2 is locked/);
  run(s, 'object.setProps', { id: a, locked: false, hidden: true });
  refuses(s, 'object.move', { ids: [a], dx: 1, dy: 0 }, /Path p2 is hidden/);
  run(s, 'object.setProps', { id: a, hidden: false });
  run(s, 'layer.setProps', { id: 'L1', locked: true });
  refuses(s, 'object.move', { ids: [b], dx: 1, dy: 0 }, /is locked/);
  run(s, 'layer.setProps', { id: 'L1', locked: false });
  const r = s.execute('object.move', { ids: [a], dx: 0, dy: 0 });
  assert.equal(r.ok && r.changed, false);
});

test('object.transform: a rotation maps every anchor like the matrix does (independent oracle) and arcs stay arcs', () => {
  const s = fresh();
  const rounded = makeShapePath(rectShape(10, 10, 8, 4, 1, 0), FILL);
  const open = makePath([{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [4, 0], b: 0.5 }, { k: 'C', c1: [5, 2], c2: [6, 3], p: [8, 1] }, { k: 'L', p: [9, 5] }] }], STROKE());
  const [r1, o1] = addAll(s, rounded, open);
  const m = M.compose(M.translate(3, -2), M.rotate(0.7, [10, 10]));
  const beforeRect = clone(get(s, r1));
  const beforeOpen = clone(get(s, o1));
  steps(s, 'object.transform', { m });
  const pointsOf = (item) => item.subpaths.flatMap((sp) => [sp.start, ...sp.segs.flatMap((g) => [g.c1, g.c2, g.p].filter(Boolean))]);
  const mapped = pointsOf(beforeOpen).map((p) => M.apply(m, p));
  const got = pointsOf(get(s, o1));
  assert.equal(got.length, mapped.length);
  got.forEach((p, i) => nearPt(p, mapped[i], 1e-12));
  assert.deepEqual(get(s, o1).subpaths[0].segs.map((g) => g.k), ['A', 'C', 'L'], 'an arc stays an arc under a rotation');
  near(get(s, o1).subpaths[0].segs[0].b, 0.5, 1e-12);
  // the rounded rectangle is still a live shape with rot, and its corners are still arcs
  const rr = get(s, r1);
  assert.equal(rr.shape.kind, 'rect');
  near(rr.shape.rot, 0.7, 1e-12);
  assert.equal(rr.subpaths[0].segs.filter((g) => g.k === 'A').length, 4);
  nearPt([rr.shape.cx, rr.shape.cy], M.apply(m, [beforeRect.shape.cx, beforeRect.shape.cy]), 1e-12);
  // a reflection flips the arc's sign
  run(s, 'object.transform', { ids: [o1], m: M.reflect(0) });
  const refl = get(s, o1).subpaths[0].segs[0];
  assert.equal(refl.k, 'A');
  assert.ok(refl.b < 0);
});

test('object.transform: a non-uniform scale turns arcs into cubics that stay on the stretched curve, and plain shapes become paths', () => {
  const s = fresh();
  const [c, pg] = addAll(s, circle(10, 10, 3), makeShapePath({ kind: 'polygon', cx: 30, cy: 10, r: 4, n: 5, rot: 0.2 }, FILL));
  steps(s, 'object.transform', { m: M.scale(2, 0.5, [0, 0]) });
  const circ = get(s, c);
  assert.equal(circ.shape.kind, 'ellipse', 'a circle scaled unevenly is an ellipse');
  near(circ.shape.rx, 6, 1e-12);
  near(circ.shape.ry, 1.5, 1e-12);
  const pol = get(s, pg);
  assert.equal(pol.shape, null, 'a polygon cannot follow a non-uniform scale: a plain path');
  assert.equal(pol.subpaths[0].segs.length, 5);
  // an arc path (not a live shape) under the same scale: cubics, and the points stay on the scaled circle
  const [arcPath] = addAll(s, makePath([{ closed: true, start: [10, 0], segs: [{ k: 'A', p: [-10, 0], b: 1 }, { k: 'A', p: [10, 0], b: 1 }] }], FILL));
  run(s, 'object.transform', { ids: [arcPath], m: M.scale(1, 3, [0, 0]) });
  const sp = get(s, arcPath).subpaths[0];
  assert.ok(sp.segs.length > 2 && sp.segs.every((g) => g.k === 'C'));
  for (const pts of samples(get(s, arcPath), 20)) for (const p of pts) near(Math.hypot(p[0] / 10, p[1] / 30), 1, 2e-6);
});

test('object.transform: strokes scale with the preference, the scaleStrokes param wins; copy, groups, selection default', () => {
  const s = fresh();
  s.setPrefs({ scaleStrokes: true }); // D154: the default is off now; this test starts with the preference on
  const [a] = addAll(s, rect(0, 0, 2, 2, { fill: null, stroke: { color: '#000000', width: 0.2, dash: [0.5, 0.25] } }));
  steps(s, 'object.transform', { m: M.scale(2, 2, [0, 0]) });
  near(get(s, a).style.stroke.width, 0.4, 1e-12);
  assert.deepEqual(get(s, a).style.stroke.dash.map((v) => +v.toFixed(12)), [1, 0.5]);
  run(s, 'object.transform', { m: M.scale(2, 2, [0, 0]), scaleStrokes: false });
  near(get(s, a).style.stroke.width, 0.4, 1e-12);
  s.setPrefs({ scaleStrokes: false });
  run(s, 'object.transform', { m: M.scale(0.5, 0.5, [0, 0]) });
  near(get(s, a).style.stroke.width, 0.4, 1e-12);
  run(s, 'object.transform', { m: M.scale(0.5, 0.5, [0, 0]), scaleStrokes: true });
  near(get(s, a).style.stroke.width, 0.2, 1e-12);
  // copy: transformed copies, selected
  const r = steps(s, 'object.transform', { m: M.rotate(Math.PI / 2, [0, 0]), copy: true });
  assert.equal(r.selection.items.length, 1);
  assert.notEqual(r.selection.items[0], a);
  // groups transform all children, one history step
  const g = run(s, 'object.group', { ids: [a, r.selection.items[0]] }).selection.items[0];
  const kids = get(s, g).items.map((k) => clone(k));
  steps(s, 'object.transform', { ids: [g], m: M.translate(1, 1) });
  get(s, g).items.forEach((k, i) => nearPt(k.subpaths[0].start, [kids[i].subpaths[0].start[0] + 1, kids[i].subpaths[0].start[1] + 1], 1e-12));
});

test('object.transform: refuses a matrix that is not six numbers or that flattens things; drops anchor selection of reshaped paths', () => {
  const s = fresh();
  const [a] = addAll(s, makePath([{ closed: true, start: [10, 0], segs: [{ k: 'A', p: [-10, 0], b: 1 }, { k: 'A', p: [10, 0], b: 1 }] }], FILL));
  refuses(s, 'object.transform', { m: [1, 0, 0] }, /six numbers/);
  refuses(s, 'object.transform', { m: [1, 0, 0, NaN, 0, 0] }, /six numbers/);
  refuses(s, 'object.transform', { m: [1, 0, 0, 0, 0, 0] }, /flatten/);
  refuses(s, 'object.transform', { m: [1, 2, 2, 4, 0, 0] }, /flatten/);
  refuses(s, 'object.transform', { m: 'x' }, /six numbers/);
  s.setSelection({ items: [a], anchors: { [a]: [[0, 1]] } });
  const r = run(s, 'object.transform', { m: M.scale(1, 2, [0, 0]) });
  assert.deepEqual(r.selection, { items: [a], anchors: {} }, 'the arcs became cubics: the anchor numbers mean something else now');
  s.setSelection({ items: [a], anchors: { [a]: [[0, 1]] } });
  const r2 = run(s, 'object.transform', { m: M.translate(1, 1) });
  assert.deepEqual(r2.selection.anchors, { [a]: [[0, 1]] }, 'a move keeps the anchors');
});

// ---------------------------------------------------------------------------------------------------------------
// object.setStyle, setShape, expandShape

test('object.setStyle: fill, stroke fields merge, null removes, groups reach every path, opacity', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 2, 2, { fill: { color: '#ffffff' }, stroke: { color: '#000000', width: 0.1, cap: 'round', dash: [1, 2] } }), rect(5, 0, 2, 2, STROKE(0.3)));
  steps(s, 'object.setStyle', { ids: [a], style: { fill: { color: '#FF0000' } } });
  assert.deepEqual(get(s, a).style.fill, { color: '#ff0000', opacity: 1 }, 'colour normalised to #rrggbb');
  assert.deepEqual(get(s, a).style.stroke.cap, 'round', 'the stroke is untouched');
  run(s, 'object.setStyle', { ids: [a], style: { stroke: { width: 0.25, color: 'red' } } });
  const st = get(s, a).style.stroke;
  assert.deepEqual([st.width, st.color, st.cap, st.dash], [0.25, '#ff0000', 'round', [1, 2]], 'stroke fields merge into the old stroke');
  run(s, 'object.setStyle', { ids: [a], style: { stroke: { dash: null } } });
  assert.equal(get(s, a).style.stroke.dash, null);
  // a stroke where there was none starts from the default stroke
  run(s, 'object.setStyle', { ids: [a, b], style: { fill: null } });
  assert.equal(get(s, a).style.fill, null);
  run(s, 'object.setStyle', { ids: [a], style: { stroke: null } });
  assert.equal(get(s, a).style.stroke, null);
  run(s, 'object.setStyle', { ids: [a], style: { stroke: { color: '#0000ff' } } });
  assert.deepEqual(get(s, a).style.stroke, { color: '#0000ff', opacity: 1, width: 1 / 72, cap: 'butt', join: 'miter', miter: 10, dash: null });
  run(s, 'object.setStyle', { ids: [a], style: { opacity: 0.5, fill: { opacity: 0.25 } } });
  assert.equal(get(s, a).style.opacity, 0.5);
  assert.deepEqual(get(s, a).style.fill, { color: '#ffffff', opacity: 0.25 }, 'no fill before: the default white with the new opacity');
  // a group: every path inside
  const g = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  steps(s, 'object.setStyle', { ids: [g], style: { stroke: { join: 'round' } } });
  assert.deepEqual(get(s, g).items.map((k) => k.style.stroke.join), ['round', 'round']);
  // selection by default
  assert.equal(s.selection.items[0], g);
  run(s, 'object.setStyle', { style: { fill: { color: '#00ff00' } } });
  assert.deepEqual(get(s, g).items.map((k) => k.style.fill.color), ['#00ff00', '#00ff00']);
});

test('object.setStyle: refuses bad patches in plain words', () => {
  const s = fresh();
  const [a] = addAll(s, rect(0, 0, 2, 2));
  refuses(s, 'object.setStyle', { ids: [a] }, /style change must be an object/);
  refuses(s, 'object.setStyle', { ids: [a], style: 5 }, /style change must be an object/);
  refuses(s, 'object.setStyle', { ids: [a], style: { fill: { color: 'nope' } } }, /Fill color "nope" is not a color/);
  refuses(s, 'object.setStyle', { ids: [a], style: { fill: 'red' } }, /fill must be null \(none\) or an object/);
  refuses(s, 'object.setStyle', { ids: [a], style: { opacity: 2 } }, /opacity must be a number from 0 to 1/);
  refuses(s, 'object.setStyle', { ids: [a], style: { stroke: { width: -1 } } }, /width must be a number of inches/);
  refuses(s, 'object.setStyle', { ids: [a], style: { stroke: { cap: 'pointy' } } }, /cap must be one of/);
  refuses(s, 'object.setStyle', { ids: [a], style: { stroke: { miter: 0.5 } } }, /Miter limit/);
  refuses(s, 'object.setStyle', { ids: [a], style: { stroke: { dash: [1, 'x'] } } }, /Dashes must be/);
});

test('object.setShape: partial change rebuilds the geometry; rounded corners are true arcs; refuses what does not fit', () => {
  const s = fresh();
  const [a, plain] = addAll(s, makeShapePath(rectShape(10, 10, 8, 4, 0, 0), FILL), poly([[0, 0], [1, 0], [0, 1]]));
  s.setSelection({ items: [a], anchors: { [a]: [[0, 1]] } });
  const r = steps(s, 'object.setShape', { id: a, shape: { r: 1.5, w: 10 } });
  assert.deepEqual(get(s, a).shape, rectShape(10, 10, 10, 4, 1.5, 0));
  assert.deepEqual(get(s, a).subpaths, shapeSubpaths(rectShape(10, 10, 10, 4, 1.5, 0)));
  assert.equal(get(s, a).subpaths[0].segs.filter((g) => g.k === 'A').length, 4);
  assert.deepEqual(r.selection.anchors, {}, 'anchor numbers changed with the geometry');
  run(s, 'object.setShape', { id: a, shape: { rot: 0.5, cx: 3 } });
  assert.equal(get(s, a).shape.rot, 0.5);
  assert.equal(get(s, a).shape.w, 10);
  // other kind needs a complete shape
  refuses(s, 'object.setShape', { id: a, shape: { kind: 'ellipse', rx: 2 } }, /Shape ellipse: cx must be a number/);
  run(s, 'object.setShape', { id: a, shape: { kind: 'ellipse', cx: 1, cy: 2, rx: 2, ry: 2, rot: 0 } });
  assert.equal(get(s, a).shape.kind, 'ellipse');
  assert.deepEqual(get(s, a).subpaths[0].segs.map((g) => g.k), ['A', 'A']);
  refuses(s, 'object.setShape', { id: a, shape: { rx: -1 } }, /both radii above zero/);
  refuses(s, 'object.setShape', { id: a, shape: 7 }, /shape must be an object/);
  refuses(s, 'object.setShape', { id: plain, shape: { w: 3 } }, /is a plain path, not a live shape/);
  refuses(s, 'object.setShape', { id: 'p99', shape: { w: 3 } }, /There is no path with the id "p99"/);
  const g = run(s, 'object.group', { ids: [a] }).selection.items[0];
  refuses(s, 'object.setShape', { id: g, shape: { w: 3 } }, /is a group, not a path/);
});

test('object.setShape / object.add: a rectangle radius larger than half its shorter side is stored as the radius drawn', () => {
  const s = fresh();
  // drawn with an oversized radius: the item stores what the corners are
  const [a] = addAll(s, makeShapePath(rectShape(10, 10, 2, 1, 5, 0), FILL));
  assert.equal(get(s, a).shape.r, 0.5);
  const added = run(s, 'object.add', { items: [{ type: 'path', shape: rectShape(3, 3, 2, 1, 5, 0) }] }).selection.items[0];
  assert.equal(get(s, added).shape.r, 0.5, 'object.add normalizes the shape it is given');
  assert.deepEqual(get(s, added).subpaths, shapeSubpaths(rectShape(3, 3, 2, 1, 0.5, 0)));
  // typed into the Corner radius field later
  run(s, 'object.setShape', { id: a, shape: { r: 0.25 } });
  const r = steps(s, 'object.setShape', { id: a, shape: { r: 5 } });
  assert.equal(get(s, a).shape.r, 0.5, 'asked for 5, stored 1/2');
  assert.deepEqual(r.changed, true);
  // a second ask for the same oversized radius changes nothing (no history step)
  const again = s.execute('object.setShape', { id: a, shape: { r: 7 } });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  // growing the shorter side lets the radius that was asked for earlier be used: it is asked for anew
  run(s, 'object.setShape', { id: a, shape: { h: 4, r: 1.5 } });
  assert.equal(get(s, a).shape.r, 1);
  run(s, 'object.setShape', { id: a, shape: { w: 10, h: 6, r: 1.5 } });
  assert.equal(get(s, a).shape.r, 1.5);
  // shrinking the shape takes the radius down with it
  run(s, 'object.setShape', { id: a, shape: { h: 2 } });
  assert.equal(get(s, a).shape.r, 1);
  refuses(s, 'object.setShape', { id: a, shape: { r: -1 } }, /Corner radius cannot be negative/);
});

test('object.expandShape: the shape is forgotten, the outline stays; groups are searched; nothing to expand is refused', () => {
  const s = fresh();
  const [a, b, c] = addAll(s, rect(0, 0, 2, 2), circle(5, 5, 1), poly([[0, 0], [1, 0], [0, 1]]));
  const before = clone(get(s, a).subpaths);
  steps(s, 'object.expandShape', { ids: [a] });
  assert.equal(get(s, a).shape, null);
  assert.deepEqual(get(s, a).subpaths, before);
  assert.notEqual(get(s, b).shape, null);
  const g = run(s, 'object.group', { ids: [b, c] }).selection.items[0];
  run(s, 'object.expandShape', { ids: [g] });
  assert.equal(get(s, b).shape, null);
  refuses(s, 'object.expandShape', { ids: [g] }, /None of the selected objects is a live shape/);
  refuses(s, 'object.expandShape', { ids: [c] }, /None of the selected objects is a live shape/);
  // after expanding, setShape no longer applies
  refuses(s, 'object.setShape', { id: a, shape: { w: 5 } }, /plain path/);
});

// ---------------------------------------------------------------------------------------------------------------
// object.group, object.ungroup

test('object.group: takes the place of the topmost item, children in paint order, selected; undo / redo', () => {
  const s = fresh();
  const [a, b, c, d] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1), rect(6, 0, 1, 1));
  const r = steps(s, 'object.group', { ids: [c, a] }); // picking order is not paint order
  const g = r.selection.items[0];
  assert.match(g, /^g\d+$/);
  assert.deepEqual(idsOf(s), [b, g, d], 'the group sits where c was');
  assert.deepEqual(get(s, g).items.map((k) => k.id), [a, c], 'children in paint order');
  assert.deepEqual(r.selection, { items: [g], anchors: {} });
  assert.equal(get(s, g).type, 'group');
  assert.equal(get(s, g).hidden, false);
  // a group of a group, and of one item
  const outer = run(s, 'object.group', { ids: [g, d] }).selection.items[0];
  assert.deepEqual(get(s, outer).items.map((k) => k.id), [g, d]);
  run(s, 'object.group', { ids: [b] });
  noEmptyGroups(s.doc);
});

test('object.group: items from different groups and layers; groups left empty are removed; refusals', () => {
  const s = fresh();
  run(s, 'layer.add', { name: 'Two' });
  const l1 = 'L1';
  const l2 = s.activeLayer;
  const [a, b, c] = [
    run(s, 'object.add', { items: [rect(0, 0, 1, 1)], layer: l1 }).selection.items[0],
    run(s, 'object.add', { items: [rect(2, 0, 1, 1)], layer: l1 }).selection.items[0],
    run(s, 'object.add', { items: [rect(4, 0, 1, 1)], layer: l2 }).selection.items[0],
  ];
  const inner = run(s, 'object.group', { ids: [a] }).selection.items[0];
  const r = steps(s, 'object.group', { ids: [a, c] });
  const g = r.selection.items[0];
  assert.equal(s.doc.layers[1].items.length, 1, 'the group went to the topmost item\'s layer');
  assert.equal(s.doc.layers[1].items[0].id, g);
  assert.ok(!allIds(s.doc).includes(inner), 'the group that held only a is gone with it');
  noEmptyGroups(s.doc);
  assert.deepEqual(idsOf(s, 0), [b]);
  // children keep their own paint order
  assert.deepEqual(get(s, g).items.map((k) => k.id), [a, c]);
  refuses(s, 'object.group', { ids: [] }, /Nothing is selected/);
  run(s, 'object.setProps', { id: b, locked: true });
  refuses(s, 'object.group', { ids: [b, c] }, /Path .* is locked/);
});

test('object.ungroup: children take the group\'s place one level up with their ids; mixed selections; refuses when there is no group', () => {
  const s = fresh();
  const [a, b, c, d] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1), rect(6, 0, 1, 1));
  const inner = run(s, 'object.group', { ids: [b, c] }).selection.items[0];
  const outer = run(s, 'object.group', { ids: [a, inner] }).selection.items[0];
  assert.deepEqual(idsOf(s), [outer, d]);
  const r = steps(s, 'object.ungroup', { ids: [outer, d] });
  assert.deepEqual(idsOf(s), [a, inner, d], 'one level only');
  assert.deepEqual(r.selection.items, [a, inner, d], 'what was released and the other selected item');
  const r2 = steps(s, 'object.ungroup', { ids: [inner] });
  assert.deepEqual(idsOf(s), [a, b, c, d]);
  assert.deepEqual(r2.selection.items, [b, c]);
  refuses(s, 'object.ungroup', { ids: [a, d] }, /There is no group to release/);
  refuses(s, 'object.ungroup', { ids: ['g99'] }, /There is no object with the id "g99"/);
  const g2 = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  run(s, 'object.setProps', { id: g2, hidden: true });
  refuses(s, 'object.ungroup', { ids: [g2] }, /is hidden/);
});

// ---------------------------------------------------------------------------------------------------------------
// object.delete

test('object.delete: removes the objects and what is inside groups, drops them from the selection, takes empty groups along; undo brings them back', () => {
  const s = fresh();
  const [a, b, c, d] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1), rect(6, 0, 1, 1));
  const g = run(s, 'object.group', { ids: [b, c] }).selection.items[0];
  s.setSelection({ items: [a, g, d] });
  const r = steps(s, 'object.delete', { ids: [a, g] });
  assert.deepEqual(idsOf(s), [d]);
  assert.deepEqual(r.selection.items, [d], 'only what is still there stays selected');
  assert.equal(findItem(s.doc, b), null);
  // with no ids: the selection; a child and its group count once
  const t = fresh();
  const [x, y, z] = addAll(t, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1));
  const grp = run(t, 'object.group', { ids: [y, z] }).selection.items[0];
  t.setSelection({ items: [grp, y] });
  run(t, 'object.delete', {});
  assert.deepEqual(idsOf(t), [x]);
  // deleting the last child of a group takes the group with it
  const u = fresh();
  const [p, q, o] = addAll(u, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1));
  const gg = run(u, 'object.group', { ids: [p, q] }).selection.items[0];
  run(u, 'object.delete', { ids: [p] });
  assert.deepEqual(get(u, gg).items.map((k) => k.id), [q]);
  run(u, 'object.delete', { ids: [q] });
  assert.equal(findItem(u.doc, gg), null, 'no empty group is left');
  noEmptyGroups(u.doc);
  assert.deepEqual(idsOf(u), [o]);
  // the ids counter does not go back: a deleted id is never used again
  const next = run(u, 'object.add', { items: [rect(0, 0, 1, 1)] }).selection.items[0];
  assert.ok(![p, q, gg].includes(next));
  // refusals
  refuses(u, 'object.delete', { ids: [] }, /Nothing is selected/);
  refuses(u, 'object.delete', { ids: ['p99'] }, /There is no object with the id "p99"/);
  run(u, 'object.setProps', { id: o, locked: true });
  refuses(u, 'object.delete', { ids: [o] }, /is locked/);
  run(u, 'object.setProps', { id: o, locked: false, hidden: true });
  refuses(u, 'object.delete', { ids: [o] }, /is hidden/);
  run(u, 'object.showAll', {});
  run(u, 'layer.setProps', { id: 'L1', locked: true });
  refuses(u, 'object.delete', { ids: [o] }, /is locked/);
});

// ---------------------------------------------------------------------------------------------------------------
// object.arrange

test('object.arrange: front / forward / backward / back for one item and for several, inside their own parent', () => {
  const order = (s) => idsOf(s).map((id) => +id.slice(1) - 2); // p2 is item 0, p3 is item 1 ...
  const make = () => {
    const s = fresh();
    const ids = addAll(s, ...[0, 1, 2, 3, 4, 5].map((i) => rect(i * 2, 0, 1, 1)));
    return { s, ids };
  };
  const cases = [
    [[2], 'front', [0, 1, 3, 4, 5, 2]],
    [[2], 'back', [2, 0, 1, 3, 4, 5]],
    [[2], 'forward', [0, 1, 3, 2, 4, 5]],
    [[2], 'backward', [0, 2, 1, 3, 4, 5]],
    [[5], 'forward', [0, 1, 2, 3, 4, 5]], // already on top: nothing happens
    [[0, 2], 'forward', [1, 0, 3, 2, 4, 5]],
    [[1, 2], 'forward', [0, 3, 1, 2, 4, 5]], // a block moves together by one place
    [[0, 1], 'backward', [0, 1, 2, 3, 4, 5]],
    [[3, 4], 'backward', [0, 1, 3, 4, 2, 5]],
    [[0, 3], 'front', [1, 2, 4, 5, 0, 3]],
    [[2, 5], 'back', [2, 5, 0, 1, 3, 4]],
  ];
  for (const [pick, to, want] of cases) {
    const { s, ids } = make();
    const before = s.doc;
    const r = s.execute('object.arrange', { ids: pick.map((i) => ids[i]), to });
    assert.equal(r.ok, true);
    assert.deepEqual(order(s), want, `${to} ${pick}`);
    assert.equal(r.changed, JSON.stringify(want) !== '[0,1,2,3,4,5]');
    if (r.changed) {
      s.undo();
      assert.equal(s.doc, before);
    }
  }
  const { s, ids } = make();
  refuses(s, 'object.arrange', { ids: [ids[0]], to: 'sideways' }, /to must be one of front, forward, backward, back/);
  steps(s, 'object.arrange', { ids: [ids[0]], to: 'front' });
  s.setSelection({ items: [] });
  refuses(s, 'object.arrange', { to: 'front' }, /Nothing is selected/);
});

test('object.arrange: items in different groups are arranged inside their own group; a group and its child count once', () => {
  const s = fresh();
  const [a, b, c, d, e] = addAll(s, ...[0, 1, 2, 3, 4].map((i) => rect(i * 2, 0, 1, 1)));
  const g1 = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  const g2 = run(s, 'object.group', { ids: [c, d] }).selection.items[0];
  run(s, 'object.arrange', { ids: [a, c], to: 'front' });
  assert.deepEqual(get(s, g1).items.map((k) => k.id), [b, a]);
  assert.deepEqual(get(s, g2).items.map((k) => k.id), [d, c]);
  assert.deepEqual(idsOf(s), [g1, g2, e], 'the groups themselves did not move');
  run(s, 'object.arrange', { ids: [g1, a], to: 'front' });
  assert.deepEqual(idsOf(s), [g2, e, g1]);
  assert.deepEqual(get(s, g1).items.map((k) => k.id), [b, a], 'the child was not arranged on its own');
});

// ---------------------------------------------------------------------------------------------------------------
// object.setProps, unlockAll, showAll

test('object.setProps: name, hidden, locked; hiding or locking takes the item (and what is inside) out of the selection', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1));
  steps(s, 'object.setProps', { id: a, name: 'Left bracket' });
  assert.equal(get(s, a).name, 'Left bracket');
  assert.equal(s.undoLabel(), 'Rename');
  const r = steps(s, 'object.setProps', { id: a, hidden: true });
  assert.equal(get(s, a).hidden, true);
  assert.deepEqual(r.selection.items, [b], 'a hidden object is not selected');
  run(s, 'object.setProps', { id: b, locked: true, name: 'Two things' });
  assert.deepEqual(s.selection.items, []);
  assert.equal(s.undoLabel(), 'Change properties');
  run(s, 'object.setProps', { id: a, hidden: false });
  assert.equal(get(s, a).hidden, false);
  assert.equal(s.undoLabel(), 'Show');
  run(s, 'object.setProps', { id: b, locked: false });
  assert.equal(s.undoLabel(), 'Unlock');
  // a group: its children leave the selection too
  const g = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  s.setSelection({ items: [g, a, b] });
  assert.deepEqual(s.selection.items, [g, a, b]);
  run(s, 'object.setProps', { id: g, locked: true });
  assert.deepEqual(s.selection.items, []);
  refuses(s, 'object.setProps', { id: a }, /Say what to change/);
  refuses(s, 'object.setProps', { id: a, name: 5 }, /name must be text/);
  refuses(s, 'object.setProps', { id: a, hidden: 'yes' }, /hidden must be true or false/);
  refuses(s, 'object.setProps', { id: 'nope', hidden: true }, /There is no object with the id "nope"/);
  // a locked or hidden object can be renamed and unlocked
  run(s, 'object.setProps', { id: g, locked: false });
});

test('object.unlockAll and object.showAll: every level, layers are left alone, showAll selects what came back', () => {
  const s = fresh();
  const [a, b, c] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1));
  const g = run(s, 'object.group', { ids: [b, c] }).selection.items[0];
  for (const id of [a, b, g]) run(s, 'object.setProps', { id, locked: true });
  for (const id of [a, c]) run(s, 'object.setProps', { id, hidden: true });
  steps(s, 'object.unlockAll', {});
  walkItems(s.doc, (it) => assert.equal(it.locked, false));
  assert.equal(get(s, a).hidden, true);
  const r = steps(s, 'object.showAll', {});
  walkItems(s.doc, (it) => assert.equal(it.hidden, false));
  assert.deepEqual([...r.selection.items].sort(), [a, c].sort(), 'both that came back are selected');
  // a hidden layer stays hidden and its objects are not selected
  run(s, 'object.setProps', { id: a, hidden: true });
  run(s, 'layer.setProps', { id: 'L1', visible: false });
  const r2 = run(s, 'object.showAll', {});
  assert.equal(get(s, a).hidden, false);
  assert.deepEqual(r2.selection.items, []);
  assert.equal(s.doc.layers[0].visible, false);
  run(s, 'layer.setProps', { id: 'L1', locked: true });
  const r3 = s.execute('object.unlockAll', {});
  assert.equal(r3.ok && r3.changed, false);
  assert.equal(s.doc.layers[0].locked, true, 'Unlock All is about objects: a locked layer stays locked');
});

// ---------------------------------------------------------------------------------------------------------------
// object.align, object.distribute

/** A picture with known, analytic bounds: A = [0,0,4,2], B = [10,5,13,9], C (circle) = [17,17,23,23]. */
function alignScene() {
  const s = fresh();
  const [a, b, c] = addAll(s, rect(0, 0, 4, 2), rect(10, 5, 3, 4), circle(20, 20, 3));
  return { s, a, b, c };
}

test('object.align: left / right / centres / top / bottom against the selection (checked on sampled outlines)', () => {
  const want = {
    left: { a: [0, 0, 4, 2], b: [0, 5, 3, 9], c: [0, 17, 6, 23] },
    right: { a: [19, 0, 23, 2], b: [20, 5, 23, 9], c: [17, 17, 23, 23] },
    hcenter: { a: [9.5, 0, 13.5, 2], b: [10, 5, 13, 9], c: [8.5, 17, 14.5, 23] },
    top: { a: [0, 21, 4, 23], b: [10, 19, 13, 23], c: [17, 17, 23, 23] },
    bottom: { a: [0, 0, 4, 2], b: [10, 0, 13, 4], c: [17, 0, 23, 6] },
    vcenter: { a: [0, 10.5, 4, 12.5], b: [10, 9.5, 13, 13.5], c: [17, 8.5, 23, 14.5] },
  };
  for (const how of Object.keys(want)) {
    const { s, a, b, c } = alignScene();
    const before = s.doc;
    steps(s, 'object.align', { how });
    for (const [key, id] of [['a', a], ['b', b], ['c', c]]) nearBox(sampledBox(get(s, id)), want[how][key], 1e-6);
    assert.deepEqual(get(s, c).subpaths[0].segs.map((g) => g.k), ['A', 'A'], 'the circle is moved, not rebuilt');
    s.undo();
    assert.equal(s.doc, before);
  }
  const { s } = alignScene();
  assert.equal(s.execute('object.align', { how: 'left' }).changed, true);
  assert.equal(s.undoLabel(), 'Align left');
  assert.equal(s.execute('object.align', { how: 'left' }).changed, false, 'already aligned: no step');
});

test('object.align: to the artboard, and to a key object that stays where it is', () => {
  const { s, a, b, c } = alignScene();
  run(s, 'object.align', { ids: [b], how: 'hcenter', to: 'artboard' });
  nearBox(sampledBox(get(s, b)), [48.5, 5, 51.5, 9], 1e-9);
  run(s, 'object.align', { ids: [a, c], how: 'top', to: 'artboard' });
  nearBox(sampledBox(get(s, a)), [0, 98, 4, 100], 1e-9);
  nearBox(sampledBox(get(s, c)), [17, 94, 23, 100], 1e-6);
  run(s, 'object.align', { ids: [a], how: 'right', to: 'artboard' });
  nearBox(sampledBox(get(s, a)), [96, 98, 100, 100], 1e-9);
  run(s, 'object.align', { ids: [a], how: 'bottom', to: 'artboard' });
  run(s, 'object.align', { ids: [a], how: 'left', to: 'artboard' });
  run(s, 'object.align', { ids: [a], how: 'vcenter', to: 'artboard' });
  nearBox(sampledBox(get(s, a)), [0, 49, 4, 51], 1e-9);
  // a key object
  const k = alignScene();
  const keyBox = sampledBox(get(k.s, k.b));
  steps(k.s, 'object.align', { how: 'left', to: 'key', key: k.b });
  nearBox(sampledBox(get(k.s, k.b)), keyBox, 1e-12);
  near(sampledBox(get(k.s, k.a))[0], keyBox[0], 1e-9);
  near(sampledBox(get(k.s, k.c))[0], keyBox[0], 1e-6);
  refuses(k.s, 'object.align', { how: 'left', to: 'key', key: 'p99' }, /key object must be one of the selected objects/);
  refuses(k.s, 'object.align', { how: 'left', to: 'key' }, /key object must be one of the selected objects/);
});

test('object.align: the artboard that holds the objects is used; groups align as one; refusals', () => {
  const doc = createDoc({ w: 100, h: 100 });
  doc.artboards.push({ id: 'ab9', name: 'Second', x: 200, y: 0, w: 50, h: 40 });
  doc.nextId = 10;
  const s = createSession({ doc });
  const [a] = addAll(s, rect(210, 5, 4, 4));
  run(s, 'object.align', { ids: [a], how: 'right', to: 'artboard' });
  nearBox(sampledBox(get(s, a)), [246, 5, 250, 9], 1e-9);
  run(s, 'object.align', { ids: [a], how: 'left', to: 'artboard', artboard: 'ab1' });
  nearBox(sampledBox(get(s, a)), [0, 5, 4, 9], 1e-9);
  refuses(s, 'object.align', { ids: [a], how: 'left', to: 'artboard', artboard: 'ab5' }, /There is no artboard with the id "ab5"/);
  // a group counts as one object
  const [b, c] = addAll(s, rect(30, 0, 2, 2), rect(40, 10, 2, 2));
  const g = run(s, 'object.group', { ids: [b, c] }).selection.items[0];
  run(s, 'object.align', { ids: [a, g], how: 'top' });
  nearBox(itemBounds(get(s, g)), [30, 0, 42, 12], 1e-9);
  nearBox(sampledBox(get(s, a)), [0, 8, 4, 12], 1e-9);
  refuses(s, 'object.align', { ids: [a], how: 'left' }, /Pick at least two objects/);
  refuses(s, 'object.align', { ids: [a, g], how: 'middle' }, /how must be one of left, hcenter, right, top, vcenter, bottom/);
  refuses(s, 'object.align', { ids: [a, g], how: 'left', to: 'moon' }, /to must be one of selection, artboard, key/);
  const empty = makeGroup([makePath([{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 1] }] }], STROKE())]);
  const [e] = addAll(s, empty);
  run(s, 'object.setProps', { id: get(s, e).items[0].id, hidden: true });
  refuses(s, 'object.align', { ids: [e], how: 'left', to: 'artboard' }, /no outline to align/);
});

/** Edge / centre / extent of a sampled box along an axis (0 = x, 1 = y). */
const along = (box, axis) => ({ lo: box[axis], hi: box[axis + 2], mid: (box[axis] + box[axis + 2]) / 2 });

test('object.distribute: equal spacing of edges, centres and gaps, both directions (checked on sampled outlines)', () => {
  const xs = [0, 3, 20, 31, 50];
  const ws = [2, 4, 3, 5, 2];
  for (const how of ['left', 'hcenter', 'right', 'hspace', 'top', 'vcenter', 'bottom', 'vspace']) {
    const horizontal = ['left', 'hcenter', 'right', 'hspace'].includes(how);
    const s = fresh();
    const ids = addAll(s, ...xs.map((x, i) => (horizontal ? rect(x, i % 2, ws[i], 1.5) : rect(i % 2, x, 1.5, ws[i]))));
    const first = sampledBox(get(s, ids[0]));
    const last = sampledBox(get(s, ids[4]));
    const before = s.doc;
    steps(s, 'object.distribute', { how });
    const boxes = ids.map((id) => sampledBox(get(s, id)));
    const axis = horizontal ? 0 : 1;
    nearBox(boxes[0], first, 1e-9);
    nearBox(boxes[4], last, 1e-9);
    if (how === 'hspace' || how === 'vspace') {
      const gaps = [];
      for (let i = 0; i + 1 < 5; i++) gaps.push(along(boxes[i + 1], axis).lo - along(boxes[i], axis).hi);
      gaps.forEach((g) => near(g, gaps[0], 1e-9));
    } else {
      const key = how === 'left' || how === 'bottom' ? 'lo' : how === 'right' || how === 'top' ? 'hi' : 'mid';
      const vals = boxes.map((b) => along(b, axis)[key]);
      const step = (vals[4] - vals[0]) / 4;
      vals.forEach((v, i) => near(v, vals[0] + i * step, 1e-9));
    }
    s.undo();
    assert.equal(s.doc, before);
  }
  const s = fresh();
  addAll(s, rect(0, 0, 2, 2), rect(3, 5, 2, 2), rect(9, 1, 2, 2));
  assert.equal(s.execute('object.distribute', { how: 'hspace' }).ok, true);
  assert.equal(s.undoLabel(), 'Distribute horizontal spacing');
});

test('object.distribute: to the artboard, with an exact gap from the first, and from a key object', () => {
  const make = () => {
    const s = fresh();
    const ids = addAll(s, rect(10, 0, 2, 2), rect(20, 0, 4, 2), rect(50, 0, 6, 2), rect(70, 0, 1, 2));
    return { s, ids };
  };
  let { s, ids } = make();
  steps(s, 'object.distribute', { how: 'hspace', to: 'artboard' });
  let boxes = ids.map((id) => sampledBox(get(s, id)));
  near(boxes[0][0], 0, 1e-9);
  near(boxes[3][2], 100, 1e-9);
  const gaps = [1, 2, 3].map((i) => boxes[i][0] - boxes[i - 1][2]);
  gaps.forEach((g) => near(g, gaps[0], 1e-9));
  ({ s, ids } = make());
  run(s, 'object.distribute', { how: 'left', to: 'artboard' });
  boxes = ids.map((id) => sampledBox(get(s, id)));
  near(boxes[0][0], 0, 1e-9);
  near(boxes[3][2], 100, 1e-9);
  ({ s, ids } = make());
  steps(s, 'object.distribute', { how: 'hspace', gap: 1.5 });
  boxes = ids.map((id) => sampledBox(get(s, id)));
  near(boxes[0][0], 10, 1e-9);
  for (let i = 1; i < 4; i++) near(boxes[i][0] - boxes[i - 1][2], 1.5, 1e-9);
  ({ s, ids } = make());
  const keyBox = sampledBox(get(s, ids[1]));
  run(s, 'object.distribute', { how: 'hspace', to: 'key', key: ids[1], gap: 0.5 });
  boxes = ids.map((id) => sampledBox(get(s, id)));
  nearBox(boxes[1], keyBox, 1e-12);
  near(boxes[2][0] - boxes[1][2], 0.5, 1e-9);
  near(boxes[3][0] - boxes[2][2], 0.5, 1e-9);
  near(boxes[1][0] - boxes[0][2], 0.5, 1e-9);
  // vertical, with a gap and a key in the middle of a different order
  const v = fresh();
  const vids = addAll(v, rect(0, 40, 2, 2), rect(0, 0, 2, 3), rect(0, 20, 2, 1));
  run(v, 'object.distribute', { how: 'vspace', gap: 2 });
  const vb = vids.map((id) => sampledBox(get(v, id)));
  near(vb[1][1], 0, 1e-9);
  near(vb[2][1] - vb[1][3], 2, 1e-9);
  near(vb[0][1] - vb[2][3], 2, 1e-9);
});

test('object.distribute: refusals', () => {
  const s = fresh();
  const ids = addAll(s, rect(0, 0, 2, 2), rect(5, 0, 2, 2), rect(9, 0, 2, 2));
  refuses(s, 'object.distribute', { ids: ids.slice(0, 2), how: 'left' }, /Pick at least three objects to distribute/);
  refuses(s, 'object.distribute', { ids: ids.slice(0, 1), how: 'hspace', gap: 1 }, /Pick at least two objects to distribute/);
  refuses(s, 'object.distribute', { how: 'middle' }, /how must be one of/);
  refuses(s, 'object.distribute', { how: 'left', gap: 1 }, /A gap only applies to spacing/);
  refuses(s, 'object.distribute', { how: 'hspace', to: 'key', key: ids[0] }, /key object needs hspace or vspace and the gap/);
  refuses(s, 'object.distribute', { how: 'left', to: 'key', key: ids[0], gap: 1 }, /A gap only applies to spacing/);
  refuses(s, 'object.distribute', { how: 'hspace', to: 'key', key: 'p99', gap: 1 }, /key object must be one of the selected objects/);
  refuses(s, 'object.distribute', { how: 'hspace', gap: 'wide' }, /gap must be a number/);
});

// ---------------------------------------------------------------------------------------------------------------
// object.reorder

test('object.reorder: into another layer or group at an index, inside the same parent, final index semantics; empty groups go', () => {
  const s = fresh();
  run(s, 'layer.add', { name: 'Two' });
  const l2 = s.activeLayer;
  const [a, b, c] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1), rect(4, 0, 1, 1));
  steps(s, 'object.reorder', { id: c, parent: 'L1', index: 0 });
  assert.deepEqual(idsOf(s, 0), [c]);
  assert.deepEqual(idsOf(s, 1), [a, b]);
  run(s, 'object.reorder', { id: a, parent: 'L1', index: 1 });
  assert.deepEqual(idsOf(s, 0), [c, a]);
  assert.equal(s.doc.layers[1].id, l2);
  // inside one parent the index is the final index
  run(s, 'object.reorder', { id: c, parent: 'L1', index: 1 });
  assert.deepEqual(idsOf(s, 0), [a, c]);
  run(s, 'object.reorder', { id: c, parent: 'L1', index: 0 });
  assert.deepEqual(idsOf(s, 0), [c, a]);
  run(s, 'object.reorder', { id: c, parent: 'L1', index: 99 });
  assert.deepEqual(idsOf(s, 0), [a, c], 'an index past the end puts it last');
  // into a group, then out of it: the emptied group goes
  const g = run(s, 'object.group', { ids: [a] }).selection.items[0];
  run(s, 'object.reorder', { id: b, parent: g, index: 0 });
  assert.deepEqual(get(s, g).items.map((k) => k.id), [b, a]);
  assert.deepEqual(idsOf(s, 1), []);
  run(s, 'object.reorder', { id: a, parent: l2, index: 0 });
  run(s, 'object.reorder', { id: b, parent: l2, index: 1 });
  assert.deepEqual(idsOf(s, 1), [a, b]);
  assert.ok(!allIds(s.doc).includes(g), 'the group that lost its last item is gone');
  noEmptyGroups(s.doc);
  // the only child moves to the group's own parent
  const g2 = run(s, 'object.group', { ids: [a] }).selection.items[0];
  run(s, 'object.reorder', { id: a, parent: l2, index: 0 });
  assert.ok(!allIds(s.doc).includes(g2));
});

test('object.reorder: refuses unknown parents, a group inside itself, bad indexes; also fine for a group that is the only child up the chain', () => {
  const s = fresh();
  const [a] = addAll(s, rect(0, 0, 1, 1), rect(2, 0, 1, 1));
  const inner = run(s, 'object.group', { ids: [a] }).selection.items[0];
  const outer = run(s, 'object.group', { ids: [inner] }).selection.items[0];
  refuses(s, 'object.reorder', { id: a, parent: 'nope', index: 0 }, /There is no layer or group with the id "nope"/);
  refuses(s, 'object.reorder', { id: a, parent: a, index: 0 }, /There is no layer or group/);
  refuses(s, 'object.reorder', { id: 'zzz', parent: 'L1', index: 0 }, /There is no object with the id "zzz"/);
  refuses(s, 'object.reorder', { id: outer, parent: outer, index: 0 }, /A group cannot go inside itself/);
  refuses(s, 'object.reorder', { id: outer, parent: inner, index: 0 }, /A group cannot go inside itself/);
  refuses(s, 'object.reorder', { id: a, parent: 'L1', index: -1 }, /index must be a whole number, 0 or more/);
  refuses(s, 'object.reorder', { id: a, parent: 'L1', index: 1.5 }, /index must be a whole number/);
  // a is the only child of inner, which is the only child of outer: moving a into outer must keep outer
  run(s, 'object.reorder', { id: a, parent: outer, index: 0 });
  assert.deepEqual(get(s, outer).items.map((k) => k.id), [a]);
  assert.ok(!allIds(s.doc).includes(inner));
});

// ---------------------------------------------------------------------------------------------------------------
// the Pen: path.create, path.penAdd, path.penClose

const subOf = (s, id, k = 0) => get(s, id).subpaths[k];

test('path.create: a new open path with one anchor on the active layer, selected with that anchor; style', () => {
  const s = fresh();
  const r = steps(s, 'path.create', { start: [3, 4] });
  const id = r.selection.items[0];
  assert.deepEqual(r.selection.anchors, { [id]: [[0, 0]] });
  assert.deepEqual(get(s, id).subpaths, [{ closed: false, start: [3, 4], segs: [] }]);
  assert.equal(get(s, id).style.fill.color, '#ffffff', 'default style');
  assert.equal(get(s, id).shape, null);
  const r2 = run(s, 'path.create', { start: [0, 0], style: STROKE(0.2) });
  assert.equal(get(s, r2.selection.items[0]).style.fill, null);
  near(get(s, r2.selection.items[0]).style.stroke.width, 0.2, 0);
  run(s, 'layer.add', {});
  const r3 = run(s, 'path.create', { start: [1, 1] });
  assert.equal(s.doc.layers[1].items[0].id, r3.selection.items[0], 'on the active layer');
  refuses(s, 'path.create', {}, /start must be a point/);
  refuses(s, 'path.create', { start: [1] }, /start must be a point/);
  refuses(s, 'path.create', { start: [1, NaN] }, /start must be a point/);
  refuses(s, 'path.create', { start: [1, 1], style: { fill: { color: 'x' } } }, /is not a color/);
  refuses(s, 'path.create', { start: [1, 1], layer: 'nope' }, /There is no layer/);
});

test('path.create outH: a drag on the first click is ONE step - the handle is the subpath\'s tail, the same result the two-step way made', () => {
  const a = fresh();
  const stepsBefore = a.journal.length;
  const r = steps(a, 'path.create', { start: [2, 3], outH: [3, 5] });
  const id = r.selection.items[0];
  assert.equal(a.journal.length, stepsBefore + 1, 'one history step');
  assert.deepEqual(subOf(a, id), { closed: false, start: [2, 3], segs: [], tail: [3, 5] });
  assert.deepEqual(r.selection.anchors, { [id]: [[0, 0]] });
  // the very same subpath the old way (create, then drag the out handle) ended with
  const b = fresh();
  const id2 = run(b, 'path.create', { start: [2, 3] }).selection.items[0];
  run(b, 'path.moveHandle', { id: id2, s: 0, a: 0, which: 'out', to: [3, 5], linked: false });
  assert.deepEqual(subOf(a, id), subOf(b, id2));
  // the handle shapes the first segment
  run(a, 'path.penAdd', { id, s: 0, p: [6, 3] });
  assert.deepEqual(subOf(a, id).segs[0], { k: 'C', c1: [3, 5], c2: [6, 3], p: [6, 3] });
  // one undo takes the whole gesture back
  const c = fresh();
  const base = c.doc;
  run(c, 'path.create', { start: [1, 1], outH: [2, 2] });
  c.undo();
  assert.equal(c.doc, base);
  // a handle on the point itself is no handle
  const d = fresh();
  const id3 = run(d, 'path.create', { start: [1, 1], outH: [1, 1] }).selection.items[0];
  assert.deepEqual(subOf(d, id3), { closed: false, start: [1, 1], segs: [] });
  refuses(d, 'path.create', { start: [1, 1], outH: 'x' }, /outH must be a point/);
  refuses(d, 'path.create', { start: [1, 1], outH: [1] }, /outH must be a point/);
  refuses(d, 'path.create', { start: [1, 1], outH: [1, Infinity] }, /outH must be a point/);
  assert.deepEqual(validateDoc(a.doc), []);
});

test('path.penAdd: lines, curves from a tail or inH, outH becomes the tail and its mirror the in-handle', () => {
  const s = fresh();
  const id = run(s, 'path.create', { start: [0, 0] }).selection.items[0];
  // line: no tail, no handle
  let r = steps(s, 'path.penAdd', { id, s: 0, p: [4, 0] });
  assert.deepEqual(r.selection, { items: [id], anchors: { [id]: [[0, 1]] } });
  assert.deepEqual(subOf(s, id), { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }] });
  // a drag at the new point: outH -> tail; the arriving segment is a curve with the mirrored in-handle
  steps(s, 'path.penAdd', { id, s: 0, p: [8, 0], outH: [9, 2] });
  assert.deepEqual(subOf(s, id).segs[1], { k: 'C', c1: [4, 0], c2: [7, -2], p: [8, 0] }, 'c1 = the previous anchor itself (no tail), c2 = 2p - outH');
  assert.deepEqual(subOf(s, id).tail, [9, 2]);
  // the previous tail becomes c1 of the next curve; a plain click gives c2 = the point itself
  steps(s, 'path.penAdd', { id, s: 0, p: [12, 0] });
  assert.deepEqual(subOf(s, id).segs[2], { k: 'C', c1: [9, 2], c2: [12, 0], p: [12, 0] });
  assert.equal('tail' in subOf(s, id), false, 'the tail is used up');
  // an explicit inH without a tail
  steps(s, 'path.penAdd', { id, s: 0, p: [16, 0], inH: [15, 1] });
  assert.deepEqual(subOf(s, id).segs[3], { k: 'C', c1: [12, 0], c2: [15, 1], p: [16, 0] });
  // inH and outH both given: no mirroring
  run(s, 'path.penAdd', { id, s: 0, p: [20, 0], inH: [19, 3], outH: [22, 2] });
  assert.deepEqual(subOf(s, id).segs[4], { k: 'C', c1: [16, 0], c2: [19, 3], p: [20, 0] });
  assert.deepEqual(subOf(s, id).tail, [22, 2]);
  assert.equal(subOf(s, id).segs.length, 5);
  // the first anchor's own drag (a tail on a path with one anchor) shapes the first segment
  const id2 = run(s, 'path.create', { start: [0, 10] }).selection.items[0];
  run(s, 'path.moveHandle', { id: id2, s: 0, a: 0, which: 'out', to: [1, 12] });
  assert.deepEqual(subOf(s, id2).tail, [1, 12]);
  run(s, 'path.penAdd', { id: id2, s: 0, p: [4, 10] });
  assert.deepEqual(subOf(s, id2).segs[0], { k: 'C', c1: [1, 12], c2: [4, 10], p: [4, 10] });
});

test('path.penAdd: refuses a closed subpath, a point on top of the last point, bad input, locked paths', () => {
  const s = fresh();
  const id = run(s, 'path.create', { start: [0, 0] }).selection.items[0];
  refuses(s, 'path.penAdd', { id, s: 0, p: [0, 0] }, /on top of the last point/);
  run(s, 'path.penAdd', { id, s: 0, p: [4, 0] });
  run(s, 'path.penAdd', { id, s: 0, p: [4, 3] });
  refuses(s, 'path.penAdd', { id, s: 1, p: [1, 1] }, /has no subpath 1 \(it has 1\)/);
  refuses(s, 'path.penAdd', { id, p: [1, 1] }, /s must be a whole number/);
  refuses(s, 'path.penAdd', { id, s: 0 }, /p must be a point/);
  refuses(s, 'path.penAdd', { id, s: 0, p: [1, 1], outH: 'x' }, /outH must be a point/);
  refuses(s, 'path.penAdd', { id, s: 0, p: [1, 1], inH: [1] }, /inH must be a point/);
  refuses(s, 'path.penAdd', { id: 'p999', s: 0, p: [1, 1] }, /There is no path with the id "p999"/);
  run(s, 'path.penClose', { id, s: 0 });
  refuses(s, 'path.penAdd', { id, s: 0, p: [1, 1] }, /subpath is closed/);
  const open = run(s, 'path.create', { start: [0, 0] }).selection.items[0];
  run(s, 'object.setProps', { id: open, locked: true });
  refuses(s, 'path.penAdd', { id: open, s: 0, p: [1, 1] }, /is locked/);
});

test('path.penClose: a closing line, or a curve from the tail / the start\'s head / inH; ends meeting merge', () => {
  const build = (pts) => {
    const s = fresh();
    const id = run(s, 'path.create', { start: pts[0] }).selection.items[0];
    for (const q of pts.slice(1)) run(s, 'path.penAdd', { id, s: 0, p: q });
    return { s, id };
  };
  // line
  let { s, id } = build([[0, 0], [4, 0], [4, 3]]);
  let r = steps(s, 'path.penClose', { id, s: 0 });
  assert.deepEqual(subOf(s, id), { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 3] }, { k: 'L', p: [0, 0] }] });
  near(P.subpathArea(subOf(s, id)), 6, 1e-12);
  assert.deepEqual(r.selection, { items: [id], anchors: { [id]: [[0, 0]] } });
  // a tail on the last anchor curves the closing segment
  ({ s, id } = build([[0, 0], [4, 0]]));
  run(s, 'path.moveHandle', { id, s: 0, a: 1, which: 'out', to: [5, 2] });
  run(s, 'path.penClose', { id, s: 0 });
  assert.deepEqual(subOf(s, id).segs[1], { k: 'C', c1: [5, 2], c2: [0, 0], p: [0, 0] });
  assert.equal('tail' in subOf(s, id), false);
  // the start's head is the closing segment's c2; inH overrides it
  ({ s, id } = build([[0, 0], [4, 0], [4, 3]]));
  run(s, 'path.moveHandle', { id, s: 0, a: 0, which: 'in', to: [-1, 1] });
  assert.deepEqual(subOf(s, id).head, [-1, 1]);
  const before = s.doc;
  run(s, 'path.penClose', { id, s: 0 });
  assert.deepEqual(subOf(s, id).segs[2], { k: 'C', c1: [4, 3], c2: [-1, 1], p: [0, 0] });
  assert.equal('head' in subOf(s, id), false);
  s.undo();
  assert.equal(s.doc, before);
  run(s, 'path.penClose', { id, s: 0, inH: [-2, 2] });
  assert.deepEqual(subOf(s, id).segs[2], { k: 'C', c1: [4, 3], c2: [-2, 2], p: [0, 0] });
  // the last point already on the start: merged, no extra segment
  ({ s, id } = build([[0, 0], [4, 0], [4, 3], [0, 0.0000000001]]));
  run(s, 'path.penClose', { id, s: 0 });
  assert.equal(subOf(s, id).segs.length, 3);
  assert.deepEqual(subOf(s, id).segs[2].p, [0, 0], 'ends exactly on the start');
  // refusals
  const lone = run(s, 'path.create', { start: [1, 1] }).selection.items[0];
  refuses(s, 'path.penClose', { id: lone, s: 0 }, /Add a second point before closing/);
  refuses(s, 'path.penClose', { id, s: 0 }, /already closed/);
  refuses(s, 'path.penClose', { id: lone, s: 0, inH: 'q' }, /inH must be a point/);
});

test('path.penHandle, path.penBack, path.penConnect: each runs once here (the full checks are in test/pass1-pen.test.mjs)', () => {
  const s = fresh();
  const a = run(s, 'path.create', { start: [0, 0] }).selection.items[0];
  run(s, 'path.penAdd', { id: a, s: 0, p: [4, 0], outH: [5, 1] });
  steps(s, 'path.penHandle', { id: a, s: 0 });
  steps(s, 'path.penBack', { id: a, s: 0 });
  run(s, 'path.penAdd', { id: a, s: 0, p: [4, 0] });
  const b = run(s, 'path.create', { start: [4, 0] }).selection.items[0];
  run(s, 'path.penAdd', { id: b, s: 0, p: [8, 0] });
  steps(s, 'path.penConnect', { id: b, s: 0, other: a, os: 0, end: 'end' });
});

// ---------------------------------------------------------------------------------------------------------------
// path.moveAnchors, path.moveHandle, path.moveSegment, path.insertAnchor

/** An open smooth path: P0 (0,0), P1 (4,0) with handles (3,-1) / (5,1), P2 (8,0); then a line to P3 (8,6). */
function smoothPath() {
  return makePath([{ closed: false, start: [0, 0], segs: [
    { k: 'C', c1: [1, 2], c2: [3, -1], p: [4, 0] },
    { k: 'C', c1: [5, 1], c2: [7, -2], p: [8, 0] },
    { k: 'L', p: [8, 6] },
  ] }], STROKE());
}

test('path.moveAnchors: anchors move with their handles; closed paths stay closed exactly; live shapes become plain paths', () => {
  const s = fresh();
  const [id] = addAll(s, smoothPath());
  const r = steps(s, 'path.moveAnchors', { id, anchors: [[0, 1]], dx: 1, dy: 2 });
  assert.deepEqual(subOf(s, id).segs.slice(0, 2), [{ k: 'C', c1: [1, 2], c2: [4, 1], p: [5, 2] }, { k: 'C', c1: [6, 3], c2: [7, -2], p: [8, 0] }]);
  assert.deepEqual(r.selection.items, [id]);
  run(s, 'path.moveAnchors', { id, anchors: [[0, 0], [0, 3]], dx: -1, dy: 0 });
  assert.deepEqual(subOf(s, id).start, [-1, 0]);
  assert.deepEqual(subOf(s, id).segs[0].c1, [0, 2], 'the first anchor\'s out-handle came with it');
  assert.deepEqual(subOf(s, id).segs[2], { k: 'L', p: [7, 6] });
  // duplicates count once
  const before = clone(subOf(s, id));
  run(s, 'path.moveAnchors', { id, anchors: [[0, 3], [0, 3]], dx: 1, dy: 1 });
  assert.deepEqual(subOf(s, id).segs[2].p, [before.segs[2].p[0] + 1, before.segs[2].p[1] + 1]);
  // dangling handles move with their end anchors
  run(s, 'path.moveHandle', { id, s: 0, a: 3, which: 'out', to: [10, 8] });
  run(s, 'path.moveAnchors', { id, anchors: [[0, 3]], dx: 1, dy: 0 });
  assert.deepEqual(subOf(s, id).tail, [11, 8]);
  // closed: anchor 0 is start and the last segment's end
  const c = addAll(s, makePath([{ closed: true, start: [0, 0], segs: [{ k: 'C', c1: [1, 1], c2: [3, 1], p: [4, 0] }, { k: 'L', p: [4, -4] }, { k: 'C', c1: [3, -5], c2: [1, -3], p: [0, 0] }] }], FILL))[0];
  run(s, 'path.moveAnchors', { id: c, anchors: [[0, 0]], dx: 0.25, dy: 0.5 });
  const sp = subOf(s, c);
  assert.deepEqual(sp.start, [0.25, 0.5]);
  assert.deepEqual(sp.segs[2].p, sp.start, 'the closing point is exactly the start');
  assert.deepEqual(sp.segs[0].c1, [1.25, 1.5]);
  assert.deepEqual(sp.segs[2].c2, [1.25, -2.5], 'the in-handle of anchor 0 is the last segment\'s c2');
  // a live shape becomes a plain path
  const [rc] = addAll(s, rect(20, 20, 4, 4));
  const rc0 = clone(get(s, rc).subpaths[0]);
  run(s, 'path.moveAnchors', { id: rc, anchors: [[0, 2]], dx: 1, dy: 1 });
  assert.equal(get(s, rc).shape, null);
  assert.deepEqual(subOf(s, rc).segs[1].p, [rc0.segs[1].p[0] + 1, rc0.segs[1].p[1] + 1]);
  // a move by nothing is not a step
  assert.equal(s.execute('path.moveAnchors', { id: rc, anchors: [[0, 1]], dx: 0, dy: 0 }).changed, false);
});

test('path.moveAnchors: refusals', () => {
  const s = fresh();
  const [id] = addAll(s, smoothPath());
  refuses(s, 'path.moveAnchors', { id, anchors: [], dx: 1, dy: 1 }, /anchors must be a list/);
  refuses(s, 'path.moveAnchors', { id, anchors: [[0, 9]], dx: 1, dy: 1 }, /Subpath 0 has no anchor 9 \(it has 4\)/);
  refuses(s, 'path.moveAnchors', { id, anchors: [[2, 0]], dx: 1, dy: 1 }, /has no subpath 2/);
  refuses(s, 'path.moveAnchors', { id, anchors: [[0, -1]], dx: 1, dy: 1 }, /has no anchor -1/);
  refuses(s, 'path.moveAnchors', { id, anchors: [0, 1], dx: 1, dy: 1 }, /pair \[subpath, anchor\]/);
  refuses(s, 'path.moveAnchors', { id, anchors: [[0, 1]], dx: 1 }, /dy must be a number/);
  refuses(s, 'path.moveAnchors', { id: 'g9', anchors: [[0, 1]], dx: 1, dy: 1 }, /There is no path/);
});

test('path.moveHandle: sets a cubic handle; a smooth anchor stays smooth when linked, keeps the other handle\'s length', () => {
  const s = fresh();
  const [id] = addAll(s, smoothPath());
  assert.equal(P.isSmoothAnchor(subOf(s, id), 1), true, 'the test path has a smooth anchor at (4, 0)');
  const keep = clone(subOf(s, id));
  // not linked: only the one handle
  steps(s, 'path.moveHandle', { id, s: 0, a: 1, which: 'out', to: [6, 3], linked: false });
  assert.deepEqual(subOf(s, id).segs[1].c1, [6, 3]);
  assert.deepEqual(subOf(s, id).segs[0].c2, keep.segs[0].c2);
  // linked: the in-handle turns to be opposite, with its old length
  s.undo();
  run(s, 'path.moveHandle', { id, s: 0, a: 1, which: 'out', to: [6, 3], linked: true });
  const inH = subOf(s, id).segs[0].c2;
  const oldLen = Math.hypot(keep.segs[0].c2[0] - 4, keep.segs[0].c2[1] - 0);
  near(Math.hypot(inH[0] - 4, inH[1]), oldLen, 1e-12);
  const outDir = [2 / Math.hypot(2, 3), 3 / Math.hypot(2, 3)];
  nearPt([(inH[0] - 4) / oldLen, inH[1] / oldLen], [-outDir[0], -outDir[1]], 1e-12);
  assert.equal(P.isSmoothAnchor(subOf(s, id), 1), true);
  // the in side too (symmetric)
  run(s, 'path.moveHandle', { id, s: 0, a: 1, which: 'in', to: [2, -2], linked: true });
  const outH = subOf(s, id).segs[1].c1;
  nearPt([outH[0] - 4, outH[1]], [2 / Math.hypot(2, 2) * Math.hypot(2, 3), 2 / Math.hypot(2, 2) * Math.hypot(2, 3)], 1e-12);
  // a corner anchor ignores `linked`
  run(s, 'path.moveHandle', { id, s: 0, a: 2, which: 'in', to: [7, 5], linked: true });
  assert.deepEqual(subOf(s, id).segs[1].c2, [7, 5]);
  assert.deepEqual(subOf(s, id).segs[2], { k: 'L', p: [8, 6] });
});

test('path.moveHandle: a line next to the handle becomes a cubic with the other handle retracted; end handles are head / tail; closed anchor 0', () => {
  const s = fresh();
  const [id] = addAll(s, smoothPath());
  // the L from (8,0) to (8,6): pull the out-handle of anchor 2
  run(s, 'path.moveHandle', { id, s: 0, a: 2, which: 'out', to: [9, 2] });
  assert.deepEqual(subOf(s, id).segs[2], { k: 'C', c1: [9, 2], c2: [8, 6], p: [8, 6] });
  // the in-handle of anchor 3 is now c2 of that cubic
  run(s, 'path.moveHandle', { id, s: 0, a: 3, which: 'in', to: [7, 5] });
  assert.deepEqual(subOf(s, id).segs[2].c2, [7, 5]);
  // end handles
  run(s, 'path.moveHandle', { id, s: 0, a: 3, which: 'out', to: [8, 9] });
  assert.deepEqual(subOf(s, id).tail, [8, 9]);
  run(s, 'path.moveHandle', { id, s: 0, a: 0, which: 'in', to: [-1, -1] });
  assert.deepEqual(subOf(s, id).head, [-1, -1]);
  run(s, 'path.moveHandle', { id, s: 0, a: 3, which: 'out', to: [8, 6] });
  assert.equal('tail' in subOf(s, id), false, 'a handle put on its anchor is retracted');
  // closed: anchor 0
  const [c] = addAll(s, makePath([{ closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] }], FILL));
  run(s, 'path.moveHandle', { id: c, s: 0, a: 0, which: 'in', to: [-1, 2] });
  assert.deepEqual(subOf(s, c).segs[2], { k: 'C', c1: [4, 4], c2: [-1, 2], p: [0, 0] }, 'the closing segment');
  run(s, 'path.moveHandle', { id: c, s: 0, a: 0, which: 'out', to: [2, -1] });
  assert.deepEqual(subOf(s, c).segs[0], { k: 'C', c1: [2, -1], c2: [4, 0], p: [4, 0] });
  assert.deepEqual(subOf(s, c).segs[2].p, subOf(s, c).start);
  // live shape forgotten, anchor selection of the path dropped (the numbers may mean something else now)
  const [r] = addAll(s, rect(30, 30, 4, 4));
  s.setSelection({ items: [r], anchors: { [r]: [[0, 1]] } });
  const out = run(s, 'path.moveHandle', { id: r, s: 0, a: 1, which: 'out', to: [35, 36] });
  assert.equal(get(s, r).shape, null);
  assert.deepEqual(out.selection.anchors, {});
});

test('path.moveHandle: an arc next to the handle becomes cubics (90 degrees at most) that follow the circle until the handle moves', () => {
  const s = fresh();
  const [id] = addAll(s, circle(0, 0, 10, STROKE()));
  const c = arcToCubicsOf(10);
  // pull the out-handle of anchor 0 to where the exact cubic has it: the circle is unchanged (to 3e-4 r)
  const r = run(s, 'path.moveHandle', { id, s: 0, a: 0, which: 'out', to: c[0].c1 });
  const sp = subOf(s, id);
  assert.deepEqual(sp.segs.map((g) => g.k), ['C', 'C', 'A'], 'the 180 degree arc became two 90 degree cubics, the other arc is untouched');
  assert.deepEqual(r.selection.anchors, {});
  for (const poly of samples(get(s, id), 60)) for (const q of poly) near(Math.hypot(q[0], q[1]), 10, 3e-3);
  // the same for the in side
  const id2 = addAll(s, circle(0, 0, 10, STROKE()))[0];
  run(s, 'path.moveHandle', { id: id2, s: 0, a: 0, which: 'in', to: [10, -c[0].c1[1]] });
  assert.deepEqual(subOf(s, id2).segs.map((g) => g.k), ['A', 'C', 'C']);
  for (const poly of samples(get(s, id2), 60)) for (const q of poly) near(Math.hypot(q[0], q[1]), 10, 3e-3);
});

/** The two 90 degree cubics of the upper half of a circle of radius r (independent formula, counter-clockwise from (r, 0)). */
function arcToCubicsOf(r) {
  const k = (4 / 3) * Math.tan(Math.PI / 8) * r;
  return [
    { c1: [r, k], c2: [k, r], p: [0, r] },
    { c1: [-k, r], c2: [-r, k], p: [-r, 0] },
  ];
}

test('path.moveSegment: a line moves both ends; an arc keeps its ends and passes through the point; a cubic passes through the point', () => {
  const s = fresh();
  // line
  const [l] = addAll(s, poly([[0, 0], [4, 0], [4, 4]], false, STROKE()));
  steps(s, 'path.moveSegment', { id: l, s: 0, i: 0, from: [2, 0], to: [2.5, 1] });
  assert.deepEqual(subOf(s, l).start, [0.5, 1]);
  assert.deepEqual(subOf(s, l).segs[0].p, [4.5, 1]);
  assert.deepEqual(subOf(s, l).segs[1].p, [4, 4], 'the next anchor is not touched');
  // arc: through `to`, ends kept
  const [a] = addAll(s, makePath([{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [10, 0], b: 0.3 }] }], STROKE()));
  assert.ok(subOf(s, a).segs[0].b > 0, 'a positive bulge (counter-clockwise) on a left-to-right chord bulges below it');
  steps(s, 'path.moveSegment', { id: a, s: 0, i: 0, from: [5, -1], to: [6, 3] });
  const seg = subOf(s, a).segs[0];
  assert.equal(seg.k, 'A');
  assert.deepEqual([subOf(s, a).start, seg.p], [[0, 0], [10, 0]]);
  const info = arcInfo([0, 0], seg.p, seg.b);
  near(Math.hypot(6 - info.c[0], 3 - info.c[1]), info.r, 1e-9);
  assert.ok(seg.b < 0, 'now bulging the other way (above the chord)');
  // arc moved onto the chord is a line
  run(s, 'path.moveSegment', { id: a, s: 0, i: 0, from: [5, 3], to: [5, 0] });
  assert.deepEqual(subOf(s, a).segs[0], { k: 'L', p: [10, 0] });
  // an arc cannot be forced through a point on the line beyond its ends
  const [b] = addAll(s, makePath([{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [10, 0], b: 0.3 }] }], STROKE()));
  refuses(s, 'path.moveSegment', { id: b, s: 0, i: 0, from: [5, 1], to: [20, 0] }, /arc cannot pass through that point/);
  // cubic: the curve passes through `to`
  const [c] = addAll(s, makePath([{ closed: false, start: [0, 0], segs: [{ k: 'C', c1: [3, 5], c2: [7, 5], p: [10, 0] }] }], STROKE()));
  const before = clone(subOf(s, c));
  const from = S.segPoint([0, 0], before.segs[0], 0.4);
  const to = [from[0] + 1, from[1] + 2];
  steps(s, 'path.moveSegment', { id: c, s: 0, i: 0, from, to });
  const after = subOf(s, c);
  assert.deepEqual([after.start, after.segs[0].p], [before.start, before.segs[0].p], 'the anchors stay');
  const nearest = S.segNearest(after.start, after.segs[0], to);
  assert.ok(nearest.d < 1e-9, `the curve passes through the point (${nearest.d})`);
  // a segment drag in the middle of the curve moves the handles by the same amount
  const mid = S.segPoint([0, 0], before.segs[0], 0.5);
  const c2 = addAll(s, makePath([{ closed: false, start: [0, 0], segs: [{ k: 'C', c1: [3, 5], c2: [7, 5], p: [10, 0] }] }], STROKE()))[0];
  run(s, 'path.moveSegment', { id: c2, s: 0, i: 0, from: mid, to: [mid[0], mid[1] + 1] });
  const moved = subOf(s, c2).segs[0];
  near(moved.c1[0], 3, 1e-9);
  near(moved.c2[0], 7, 1e-9);
  near(moved.c1[1] - 5, moved.c2[1] - 5, 1e-9);
  assert.ok(moved.c1[1] > 5);
  refuses(s, 'path.moveSegment', { id: c, s: 0, i: 0, to: [1, 1] }, /from must be a point/);
  refuses(s, 'path.moveSegment', { id: c, s: 0, i: 3, from: [1, 1], to: [1, 1] }, /i must be a whole number from 0 to 0/);
  refuses(s, 'path.moveSegment', { id: c, s: 0, i: 0, from: [1, 1] }, /to must be a point/);
  // a closed path's last segment moves its end anchor and the start
  const [cl] = addAll(s, poly([[0, 0], [4, 0], [4, 4]], true, FILL));
  run(s, 'path.moveSegment', { id: cl, s: 0, i: 2, from: [2, 2], to: [2, 3] });
  assert.deepEqual(subOf(s, cl).start, [0, 1]);
  assert.deepEqual(subOf(s, cl).segs[1].p, [4, 5]);
  assert.deepEqual(subOf(s, cl).segs[2].p, [0, 1], 'closed exactly');
  assert.deepEqual(subOf(s, cl).segs[0].p, [4, 0]);
});

test('path.insertAnchor: arcs split into two arcs on the same circle, cubics keep their shape, lines split; the new anchor is selected', () => {
  const s = fresh();
  const [circ, cub, ln, cl] = addAll(
    s,
    makePath([{ closed: false, start: [10, 0], segs: [{ k: 'A', p: [0, 10], b: Math.tan(Math.PI / 8) }] }], STROKE()),
    makePath([{ closed: false, start: [0, 0], segs: [{ k: 'C', c1: [3, 5], c2: [7, 5], p: [10, 0] }] }], STROKE()),
    poly([[0, 0], [10, 0]], false, STROKE()),
    poly([[0, 0], [4, 0], [4, 4]], true, FILL),
  );
  // arc
  const r = steps(s, 'path.insertAnchor', { id: circ, s: 0, i: 0, t: 0.25 });
  assert.deepEqual(r.selection, { items: [circ], anchors: { [circ]: [[0, 1]] } });
  const [s1, s2] = subOf(s, circ).segs;
  assert.deepEqual([s1.k, s2.k], ['A', 'A']);
  const i1 = arcInfo([10, 0], s1.p, s1.b);
  const i2 = arcInfo(s1.p, s2.p, s2.b);
  nearPt(i1.c, [0, 0], 1e-9);
  nearPt(i2.c, [0, 0], 1e-9);
  near(i1.r, 10, 1e-9);
  near(i1.sweep, Math.PI / 8, 1e-12);
  near(i2.sweep, (3 * Math.PI) / 8, 1e-12);
  nearPt(s1.p, [10 * Math.cos(Math.PI / 8), 10 * Math.sin(Math.PI / 8)], 1e-12);
  // cubic: the new anchor is on the old curve at t, and the two halves are the old curve
  const old = clone(subOf(s, cub));
  run(s, 'path.insertAnchor', { id: cub, s: 0, i: 0, t: 0.3 });
  const pieces = subOf(s, cub).segs;
  assert.equal(pieces.length, 2);
  nearPt(pieces[0].p, S.segPoint([0, 0], old.segs[0], 0.3), 1e-12);
  for (let j = 0; j <= 10; j++) {
    nearPt(S.segPoint([0, 0], pieces[0], j / 10), S.segPoint([0, 0], old.segs[0], 0.3 * (j / 10)), 1e-12);
    nearPt(S.segPoint(pieces[0].p, pieces[1], j / 10), S.segPoint([0, 0], old.segs[0], 0.3 + 0.7 * (j / 10)), 1e-12);
  }
  run(s, 'path.insertAnchor', { id: ln, s: 0, i: 0, t: 0.5 });
  assert.deepEqual(subOf(s, ln).segs, [{ k: 'L', p: [5, 0] }, { k: 'L', p: [10, 0] }]);
  // closed: splitting the last segment keeps the closing point exact
  run(s, 'path.insertAnchor', { id: cl, s: 0, i: 2, t: 0.5 });
  assert.deepEqual(subOf(s, cl).segs.map((g) => g.p), [[4, 0], [4, 4], [2, 2], [0, 0]]);
  assert.deepEqual(subOf(s, cl).segs[3].p, subOf(s, cl).start);
  for (const t of [0, 1, -0.5, 2, NaN]) refuses(s, 'path.insertAnchor', { id: ln, s: 0, i: 0, t }, /t must be between 0 and 1|t must be a number/);
  refuses(s, 'path.insertAnchor', { id: ln, s: 0, i: 5, t: 0.5 }, /i must be a whole number from 0 to 1/);
  // a live shape becomes a plain path
  const [rc] = addAll(s, rect(30, 30, 4, 4));
  run(s, 'path.insertAnchor', { id: rc, s: 0, i: 0, t: 0.5 });
  assert.equal(get(s, rc).shape, null);
  assert.equal(subOf(s, rc).segs.length, 5);
});

// ---------------------------------------------------------------------------------------------------------------
// path.deleteAnchors, path.convertAnchor

/** Maximum distance from the sampled points of `a` to the sampled polyline of `b` (both given as subpaths). */
function maxDeviation(a, b) {
  const poly = (sp, per) => {
    const pts = [sp.start];
    let p0 = sp.start;
    for (const g of sp.segs) {
      for (let j = 1; j <= per; j++) pts.push(S.segPoint(p0, g, j / per));
      p0 = g.p;
    }
    return pts;
  };
  const pb = poly(b, 120);
  return Math.max(...poly(a, 40).map((p) => distToPolyline(p, pb)));
}

/** y = sin x on [0, n h] as n cubic Hermite pieces (an open smooth path). */
function sinePath(n, h) {
  const f = (x) => [x, Math.sin(x)];
  const segs = [];
  for (let i = 0; i < n; i++) {
    const x = i * h;
    const p0 = f(x);
    const p3 = f(x + h);
    segs.push({ k: 'C', c1: [p0[0] + h / 3, p0[1] + (h / 3) * Math.cos(x)], c2: [p3[0] - h / 3, p3[1] - (h / 3) * Math.cos(x + h)], p: p3 });
  }
  return { closed: false, start: f(0), segs };
}

test('path.deleteAnchors: lines join up; arcs on one circle stay ONE true arc; curves are refitted as closely as one cubic can', () => {
  const s = fresh();
  // lines
  const [pl] = addAll(s, poly([[0, 0], [1, 0], [2, 1], [3, 1]], false, STROKE()));
  s.setSelection({ items: [pl], anchors: { [pl]: [[0, 1], [0, 2]] } });
  const r = steps(s, 'path.deleteAnchors', { id: pl, anchors: [[0, 1]] });
  assert.deepEqual(subOf(s, pl), { closed: false, start: [0, 0], segs: [{ k: 'L', p: [2, 1] }, { k: 'L', p: [3, 1] }] });
  assert.deepEqual(r.selection.anchors, {}, 'the anchor numbers moved: the selection of anchors is dropped');
  run(s, 'path.deleteAnchors', { id: pl, anchors: [[0, 0]] });
  assert.deepEqual(subOf(s, pl), { closed: false, start: [2, 1], segs: [{ k: 'L', p: [3, 1] }] }, 'deleting the first anchor');
  // quarter arcs of a circle: deleting one anchor gives a half circle, two neighbours a three-quarter arc, still arcs
  const q = Math.tan(Math.PI / 8);
  const quarters = { closed: true, start: [10, 0], segs: [{ k: 'A', p: [0, 10], b: q }, { k: 'A', p: [-10, 0], b: q }, { k: 'A', p: [0, -10], b: q }, { k: 'A', p: [10, 0], b: q }] };
  const [ci] = addAll(s, makePath([quarters], STROKE()));
  steps(s, 'path.deleteAnchors', { id: ci, anchors: [[0, 1]] });
  let sp = subOf(s, ci);
  assert.deepEqual(sp.segs.map((g) => g.k), ['A', 'A', 'A']);
  near(sp.segs[0].b, 1, 1e-12);
  assert.deepEqual(sp.segs[0].p, [-10, 0]);
  near(arcInfo([10, 0], sp.segs[0].p, sp.segs[0].b).sweep, Math.PI, 1e-12);
  assert.deepEqual(sp.segs[2].p, sp.start);
  const [c2] = addAll(s, makePath([quarters], STROKE()));
  run(s, 'path.deleteAnchors', { id: c2, anchors: [[0, 1], [0, 2]] });
  sp = subOf(s, c2);
  assert.deepEqual(sp.segs.map((g) => g.k), ['A', 'A']);
  near(arcInfo([10, 0], sp.segs[0].p, sp.segs[0].b).sweep, (3 * Math.PI) / 2, 1e-12);
  // a run that wraps around the start of a closed path: delete the start itself
  const [c3] = addAll(s, makePath([quarters], STROKE()));
  run(s, 'path.deleteAnchors', { id: c3, anchors: [[0, 0]] });
  sp = subOf(s, c3);
  assert.deepEqual(sp.start, [0, 10], 'the next anchor is the new start');
  assert.deepEqual(sp.segs.map((g) => g.k), ['A', 'A', 'A']);
  assert.deepEqual(sp.segs[2].p, sp.start);
  assert.deepEqual(sp.segs[1].p, [0, -10], 'the merged arc runs from the bottom of the circle round the old start to the top');
  near(arcInfo(sp.segs[1].p, sp.segs[2].p, sp.segs[2].b).sweep, Math.PI, 1e-12, 'the half circle across the old start is one arc');
  // curves: a refit through the old end tangents (compared with the old curve, independent of the code under test)
  const [sine] = addAll(s, makePath([sinePath(32, 0.25)], STROKE()));
  const before = clone(subOf(s, sine));
  steps(s, 'path.deleteAnchors', { id: sine, anchors: [[0, 12]] });
  assert.equal(subOf(s, sine).segs.length, 31);
  const dev1 = maxDeviation(before, subOf(s, sine));
  const dev2 = maxDeviation(subOf(s, sine), before);
  assert.ok(dev1 < 2e-4 && dev2 < 2e-4, `deviation ${dev1} / ${dev2}`);
  // the pieces far away are untouched
  assert.deepEqual(subOf(s, sine).segs.slice(0, 11), before.segs.slice(0, 11));
  assert.deepEqual(subOf(s, sine).segs.slice(12), before.segs.slice(13));
  // several neighbours at once are bridged by ONE segment
  const [sine2] = addAll(s, makePath([sinePath(32, 0.25)], STROKE()));
  run(s, 'path.deleteAnchors', { id: sine2, anchors: [[0, 12], [0, 13], [0, 14]] });
  assert.equal(subOf(s, sine2).segs.length, 29);
  const dev3 = maxDeviation(before, subOf(s, sine2));
  assert.ok(dev3 < 5e-3, `deviation ${dev3}`);
  // a half circle in one cubic is about as good as a cubic gets (1.4 %)
  const [el] = addAll(s, makeShapePath({ kind: 'ellipse', cx: 0, cy: 0, rx: 10, ry: 10.5, rot: 0 }, STROKE()));
  run(s, 'path.deleteAnchors', { id: el, anchors: [[0, 1]] });
  assert.equal(subOf(s, el).segs.length, 3);
  assert.equal(get(s, el).shape, null);
  const dev4 = maxDeviation(subOf(s, el), makeShapePath({ kind: 'ellipse', cx: 0, cy: 0, rx: 10, ry: 10.5, rot: 0 }, STROKE()).subpaths[0]);
  assert.ok(dev4 < 0.16, `deviation ${dev4}`);
});

test('path.deleteAnchors: dangling handles of the ends, mixed lines and curves, compound paths, and what is left of nothing', () => {
  const s = fresh();
  const [id] = addAll(s, smoothPath());
  run(s, 'path.moveHandle', { id, s: 0, a: 3, which: 'out', to: [8, 9] });
  run(s, 'path.moveHandle', { id, s: 0, a: 0, which: 'in', to: [-1, -1] });
  run(s, 'path.deleteAnchors', { id, anchors: [[0, 3]] });
  assert.equal('tail' in subOf(s, id), false, 'the tail belonged to the deleted last anchor');
  assert.deepEqual(subOf(s, id).head, [-1, -1], 'the head stays with the first anchor');
  run(s, 'path.deleteAnchors', { id, anchors: [[0, 0]] });
  assert.equal('head' in subOf(s, id), false);
  assert.deepEqual(subOf(s, id).start, [4, 0]);
  // line + curve is refitted as a curve ending where the old ones ended
  const [mixed] = addAll(s, makePath([{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'C', c1: [6, 0], c2: [8, 2], p: [8, 4] }, { k: 'L', p: [8, 8] }] }], STROKE()));
  run(s, 'path.deleteAnchors', { id: mixed, anchors: [[0, 1]] });
  const m = subOf(s, mixed);
  assert.equal(m.segs.length, 2);
  assert.equal(m.segs[0].k, 'C');
  assert.deepEqual(m.segs[0].p, [8, 4]);
  near(m.segs[0].c1[1], 0, 1e-9, 'the departing tangent is the line\'s direction');
  // compound: only the subpath that is addressed changes; one that drops below two anchors goes, the item stays
  const [cp1] = addAll(s, makePath([P.polylineSubpath([[0, 0], [4, 0], [4, 4], [0, 4]], true), P.polylineSubpath([[1, 1], [2, 1], [2, 2]], true)], FILL, { fillRule: 'evenodd' }));
  run(s, 'path.deleteAnchors', { id: cp1, anchors: [[1, 0], [1, 1]] });
  assert.equal(get(s, cp1).subpaths.length, 1);
  assert.equal(get(s, cp1).subpaths[0].segs.length, 4);
  // a closed subpath with two anchors left is fine (a lens / digon); one anchor left deletes the subpath, nothing left the path
  const [tri] = addAll(s, poly([[0, 0], [4, 0], [2, 3]]));
  s.setSelection({ items: [tri] });
  run(s, 'path.deleteAnchors', { id: tri, anchors: [[0, 2]] });
  assert.equal(subOf(s, tri).segs.length, 2);
  const r = steps(s, 'path.deleteAnchors', { id: tri, anchors: [[0, 1]] });
  assert.equal(findItem(s.doc, tri), null, 'the path is gone with its last subpath');
  assert.deepEqual(r.selection, { items: [], anchors: {} });
  const [ln] = addAll(s, poly([[0, 0], [4, 0]], false, STROKE()));
  run(s, 'path.deleteAnchors', { id: ln, anchors: [[0, 0]] });
  assert.equal(findItem(s.doc, ln), null, 'an open path with one anchor left is not kept either');
  // whole subpaths with no anchors left, inside a group: the group goes when it is empty
  const [x1, x2] = addAll(s, poly([[0, 0], [4, 0], [2, 3]]), poly([[10, 0], [14, 0], [12, 3]]));
  const g = run(s, 'object.group', { ids: [x1, x2] }).selection.items[0];
  run(s, 'path.deleteAnchors', { id: x1, anchors: [[0, 0], [0, 1]] });
  assert.deepEqual(get(s, g).items.map((k) => k.id), [x2]);
  run(s, 'path.deleteAnchors', { id: x2, anchors: [[0, 0], [0, 1], [0, 2]] });
  assert.equal(findItem(s.doc, g), null, 'no empty group is left');
  noEmptyGroups(s.doc);
  refuses(s, 'path.deleteAnchors', { id: cp1, anchors: [[0, 9]] }, /no anchor 9/);
  refuses(s, 'path.deleteAnchors', { id: cp1, anchors: [] }, /anchors must be a list/);
});

test('path.convertAnchor: corner retracts the handles, smooth makes them collinear; lines and arcs next to it become cubics', () => {
  const s = fresh();
  const [id] = addAll(s, smoothPath());
  // corner
  steps(s, 'path.convertAnchor', { id, s: 0, a: 1, to: 'corner' });
  assert.deepEqual(subOf(s, id).segs[0].c2, [4, 0]);
  assert.deepEqual(subOf(s, id).segs[1].c1, [4, 0]);
  assert.equal(P.isSmoothAnchor(subOf(s, id), 1), false);
  // smooth with an explicit out-handle: the in-handle is its mirror image
  const r = steps(s, 'path.convertAnchor', { id, s: 0, a: 1, to: 'smooth', outH: [5, 2] });
  assert.deepEqual(subOf(s, id).segs[1].c1, [5, 2]);
  assert.deepEqual(subOf(s, id).segs[0].c2, [3, -2]);
  assert.equal(P.isSmoothAnchor(subOf(s, id), 1), true);
  assert.deepEqual(r.selection, { items: [id], anchors: { [id]: [[0, 1]] } });
  // smooth without outH: along the tangent between the neighbours, a third of the way to each
  const [v] = addAll(s, poly([[-2, 1], [0, 0], [2, 1]], false, STROKE()));
  steps(s, 'path.convertAnchor', { id: v, s: 0, a: 1, to: 'smooth' });
  const sp = subOf(s, v);
  assert.deepEqual(sp.segs.map((g) => g.k), ['C', 'C'], 'the lines next to it became cubics');
  const len = Math.hypot(2, 1) / 3;
  nearPt(sp.segs[0].c2, [-len, 0], 1e-12);
  nearPt(sp.segs[1].c1, [len, 0], 1e-12);
  assert.deepEqual([sp.segs[0].c1, sp.segs[1].c2], [[-2, 1], [2, 1]], 'the far ends keep retracted handles');
  assert.equal(P.isSmoothAnchor(sp, 1), true);
  // end points need a drag
  refuses(s, 'path.convertAnchor', { id: v, s: 0, a: 0, to: 'smooth' }, /Drag out a handle \(give outH\)/);
  run(s, 'path.convertAnchor', { id: v, s: 0, a: 2, to: 'smooth', outH: [3, 3] });
  assert.deepEqual(subOf(s, v).tail, [3, 3]);
  assert.deepEqual(subOf(s, v).segs[1].c2, [1, -1], 'the in-handle of the end anchor is the mirror image, on the last segment');
  run(s, 'path.convertAnchor', { id: v, s: 0, a: 2, to: 'corner' });
  assert.equal('tail' in subOf(s, v), false);
  assert.deepEqual(subOf(s, v).segs[1].c2, [2, 1]);
  // an outH on the anchor is a corner
  run(s, 'path.convertAnchor', { id: v, s: 0, a: 1, to: 'smooth', outH: [0, 0] });
  assert.equal(P.isSmoothAnchor(subOf(s, v), 1), false);
  // a rounded corner: the arc next to the anchor becomes cubics (the other shape-keeping details are tested in pathedit.test.mjs)
  const [rr] = addAll(s, makeShapePath(rectShape(50, 50, 20, 10, 2, 0), FILL));
  const nBefore = subOf(s, rr).segs.length;
  run(s, 'path.convertAnchor', { id: rr, s: 0, a: 1, to: 'smooth' });
  assert.equal(get(s, rr).shape, null);
  assert.ok(subOf(s, rr).segs.length >= nBefore);
  refuses(s, 'path.convertAnchor', { id, s: 0, a: 9, to: 'corner' }, /a must be a whole number from 0 to 3/);
  refuses(s, 'path.convertAnchor', { id, s: 0, a: 1, to: 'round' }, /to must be one of corner, smooth/);
  refuses(s, 'path.convertAnchor', { id, s: 0, a: 1, to: 'smooth', outH: 4 }, /outH must be a point/);
});

// ---------------------------------------------------------------------------------------------------------------
// the anchors of several paths in ONE step

test('path.moveAnchors and path.deleteAnchors: { anchors: { [pathId]: [[s, a]] } } acts on several paths in one undo step, all or nothing', () => {
  const s = fresh();
  const [a, b, c] = addAll(s, poly([[0, 0], [4, 0], [4, 4], [0, 4]], true, STROKE()), poly([[10, 0], [14, 0], [14, 4], [10, 4]], true, STROKE()), rect(30, 30, 4, 4));
  steps(s, 'path.moveAnchors', { anchors: { [a]: [[0, 1], [0, 2]], [b]: [[0, 0]], [c]: [[0, 3]] }, dx: 1, dy: 0.5 });
  assert.deepEqual(subOf(s, a).segs.map((g) => g.p), [[5, 0.5], [5, 4.5], [0, 4], [0, 0]]);
  assert.deepEqual(subOf(s, b).start, [11, 0.5]);
  assert.deepEqual(subOf(s, b).segs.at(-1).p, [11, 0.5], 'closed paths stay exactly closed');
  assert.equal(get(s, c).shape, null, 'a live shape becomes a plain path');
  // all or nothing: a locked path, an unknown one, a bad anchor stop everything
  run(s, 'object.setProps', { id: b, locked: true });
  refuses(s, 'path.moveAnchors', { anchors: { [a]: [[0, 0]], [b]: [[0, 0]] }, dx: 1, dy: 1 }, /is locked/);
  refuses(s, 'path.moveAnchors', { anchors: { [a]: [[0, 0]], p99: [[0, 0]] }, dx: 1, dy: 1 }, /There is no path with the id "p99"/);
  refuses(s, 'path.moveAnchors', { anchors: { [a]: [[0, 0]], [c]: [[0, 9]] }, dx: 1, dy: 1 }, /has no anchor 9/);
  refuses(s, 'path.moveAnchors', { anchors: { [a]: [] }, dx: 1, dy: 1 }, /anchors must be a list/);
  refuses(s, 'path.moveAnchors', { anchors: {}, dx: 1, dy: 1 }, /anchors must be a list/);
  run(s, 'object.setProps', { id: b, locked: false });
  // delete: every named path loses its anchors; the selection forgets the anchors of all of them
  s.setSelection({ items: [a, b, c], anchors: { [a]: [[0, 0]], [b]: [[0, 1]], [c]: [[0, 2]] } });
  const r = steps(s, 'path.deleteAnchors', { anchors: { [a]: [[0, 0]], [b]: [[0, 1], [0, 2]], [c]: [[0, 1]] } });
  assert.equal(P.anchorCount(subOf(s, a)), 3);
  assert.equal(P.anchorCount(subOf(s, b)), 2);
  assert.equal(P.anchorCount(subOf(s, c)), 3);
  assert.deepEqual(r.selection, { items: [a, b, c], anchors: {} });
  // a path that loses everything goes, the others are still edited
  const r2 = steps(s, 'path.deleteAnchors', { anchors: { [a]: [[0, 0], [0, 1], [0, 2]], [c]: [[0, 0]] } });
  assert.equal(findItem(s.doc, a), null);
  assert.equal(P.anchorCount(subOf(s, c)), 2);
  assert.deepEqual(r2.selection.items, [b, c]);
  refuses(s, 'path.deleteAnchors', { anchors: { [b]: [[0, 0]], p99: [[0, 0]] } }, /There is no path with the id "p99"/);
});

// ---------------------------------------------------------------------------------------------------------------
// path.split, path.join

test('path.split: an open path becomes two paths (the first keeps id and place), a cut on an anchor adds none, the cut ends are selected', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [10, 0], [10, 10]], false, STROKE(0.25)));
  const r = steps(s, 'path.split', { id: a, s: 0, i: 0, t: 0.5 });
  const [id1, id2] = idsOf(s);
  assert.equal(idsOf(s).length, 2);
  assert.equal(id1, a, 'the first part keeps the id and its place');
  assert.deepEqual(get(s, id1).subpaths, [{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [5, 0] }] }]);
  assert.deepEqual(get(s, id2).subpaths, [{ closed: false, start: [5, 0], segs: [{ k: 'L', p: [10, 0] }, { k: 'L', p: [10, 10] }] }]);
  assert.deepEqual(get(s, id2).style, get(s, id1).style);
  assert.deepEqual(r.selection.items, [id1, id2]);
  assert.deepEqual(r.selection.anchors, { [id1]: [[0, 1]], [id2]: [[0, 0]] });
  // on an anchor the end of one segment and the start of the next are the same cut, and no anchor is added
  for (const [i, t] of [[0, 1], [1, 0]]) {
    const [b] = addAll(s, poly([[0, 20], [10, 20], [10, 30]], false, STROKE()));
    const n = idsOf(s).length;
    run(s, 'path.split', { id: b, s: 0, i, t });
    const ids = idsOf(s);
    assert.equal(ids.length, n + 1);
    assert.deepEqual(get(s, b).subpaths[0].segs, [{ k: 'L', p: [10, 20] }]);
    assert.deepEqual(get(s, ids[ids.length - 1]).subpaths[0], { closed: false, start: [10, 20], segs: [{ k: 'L', p: [10, 30] }] });
  }
  // the ends of an open path are not a cut
  const [c] = addAll(s, poly([[0, 40], [10, 40]], false, STROKE()));
  refuses(s, 'path.split', { id: c, s: 0, i: 0, t: 0 }, /Cut inside the path, not at one of its ends/);
  refuses(s, 'path.split', { id: c, s: 0, i: 0, t: 1 }, /Cut inside the path, not at one of its ends/);
});

test('path.split: a closed path becomes ONE open path that starts and ends at the cut; arcs stay arcs on the same circle', () => {
  const s = fresh();
  const [sq] = addAll(s, poly([[0, 0], [4, 0], [4, 4], [0, 4]], true, STROKE()));
  const r = steps(s, 'path.split', { id: sq, s: 0, i: 1, t: 0.5 });
  assert.equal(idsOf(s).length, 1, 'no second path');
  assert.deepEqual(subOf(s, sq), {
    closed: false,
    start: [4, 2],
    segs: [{ k: 'L', p: [4, 4] }, { k: 'L', p: [0, 4] }, { k: 'L', p: [0, 0] }, { k: 'L', p: [4, 0] }, { k: 'L', p: [4, 2] }],
  });
  assert.deepEqual(r.selection, { items: [sq], anchors: { [sq]: [[0, 0], [0, 5]] } });
  // a cut right on an anchor of a closed path adds nothing
  const [sq2] = addAll(s, poly([[0, 10], [4, 10], [4, 14], [0, 14]], true, STROKE()));
  run(s, 'path.split', { id: sq2, s: 0, i: 0, t: 1 });
  assert.deepEqual(subOf(s, sq2).start, [4, 10]);
  assert.equal(subOf(s, sq2).segs.length, 4);
  assert.deepEqual(subOf(s, sq2).segs[3].p, [4, 10]);
  // a circle: still five true arcs, all on the circle, adding up to a full turn
  const [ci] = addAll(s, circle(30, 30, 5, STROKE()));
  const nArcs = subOf(s, ci).segs.length;
  run(s, 'path.split', { id: ci, s: 0, i: 0, t: 0.3 });
  const sp = subOf(s, ci);
  assert.equal(get(s, ci).shape, null, 'a live shape becomes a plain path');
  assert.equal(sp.closed, false);
  assert.equal(sp.segs.length, nArcs + 1, 'one anchor more');
  assert.ok(sp.segs.every((g) => g.k === 'A'));
  let turn = 0;
  let p0 = sp.start;
  for (const g of sp.segs) {
    turn += arcInfo(p0, g.p, g.b).sweep;
    p0 = g.p;
  }
  near(turn, 2 * Math.PI, 1e-12);
  for (const pt of samples(get(s, ci), 50).flat()) near(Math.hypot(pt[0] - 30, pt[1] - 30), 5, 1e-9, 'every point stays on the circle');
  nearPt(sp.segs[sp.segs.length - 1].p, sp.start, 1e-12);
});

test('path.split: curves keep their exact shape, dangling handles go to the ends they belong to, compound paths and groups are respected', () => {
  const s = fresh();
  const old = { k: 'C', c1: [2, 4], c2: [6, 4], p: [8, 0] };
  const [cu] = addAll(s, makePath([{ closed: false, start: [0, 0], segs: [old] }], STROKE()));
  run(s, 'path.split', { id: cu, s: 0, i: 0, t: 0.3 });
  const [i1, i2] = idsOf(s);
  const a = subOf(s, i1);
  const b = subOf(s, i2);
  for (let j = 0; j <= 10; j++) {
    nearPt(S.segPoint(a.start, a.segs[0], j / 10), S.segPoint([0, 0], old, 0.3 * (j / 10)), 1e-12);
    nearPt(S.segPoint(b.start, b.segs[0], j / 10), S.segPoint([0, 0], old, 0.3 + 0.7 * (j / 10)), 1e-12);
  }
  // head stays with the first part, tail with the second
  const [ht] = addAll(s, makePath([{ closed: false, start: [0, 20], segs: [{ k: 'L', p: [4, 20] }, { k: 'L', p: [4, 24] }], head: [-1, 19], tail: [5, 25] }], STROKE()));
  run(s, 'path.split', { id: ht, s: 0, i: 0, t: 0.5 });
  const ids = idsOf(s);
  const first = get(s, ht).subpaths[0];
  const second = get(s, ids[ids.indexOf(ht) + 1]).subpaths[0];
  assert.deepEqual(first.head, [-1, 19]);
  assert.equal('tail' in first, false);
  assert.deepEqual(second.tail, [5, 25]);
  assert.equal('head' in second, false);
  // a compound path: the cut subpath is replaced by the first part, the second part is a new path above, the rest stays
  const [cp] = addAll(s, makePath([P.polylineSubpath([[0, 40], [4, 40], [4, 44], [0, 44]], true), P.polylineSubpath([[10, 40], [20, 40]], false)], FILL, { fillRule: 'evenodd' }));
  run(s, 'path.split', { id: cp, s: 1, i: 0, t: 0.25 });
  assert.equal(get(s, cp).subpaths.length, 2);
  assert.deepEqual(get(s, cp).subpaths[1], { closed: false, start: [10, 40], segs: [{ k: 'L', p: [12.5, 40] }] });
  const above = idsOf(s)[idsOf(s).indexOf(cp) + 1];
  assert.deepEqual(get(s, above).subpaths, [{ closed: false, start: [12.5, 40], segs: [{ k: 'L', p: [20, 40] }] }]);
  assert.equal(get(s, above).fillRule, 'evenodd', 'it looks like the path it came from');
  // inside a group the new path is in the same group, right after
  const [g1, g2] = addAll(s, poly([[0, 60], [4, 60], [4, 64]], false, STROKE()), poly([[10, 60], [14, 60]], false, STROKE()));
  const g = run(s, 'object.group', { ids: [g1, g2] }).selection.items[0];
  run(s, 'path.split', { id: g1, s: 0, i: 0, t: 0.5 });
  const kids = get(s, g).items.map((k) => k.id);
  assert.equal(kids.length, 3);
  assert.equal(kids[0], g1);
  assert.equal(kids[2], g2);
});

test('path.split: refusals in plain words, locked or hidden paths included', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [10, 0], [10, 10]], false, STROKE()));
  refuses(s, 'path.split', { id: 'nope', s: 0, i: 0, t: 0.5 }, /There is no path with the id "nope"/);
  refuses(s, 'path.split', { id: a, s: 3, i: 0, t: 0.5 }, /has no subpath 3/);
  refuses(s, 'path.split', { id: a, s: 0, i: 2, t: 0.5 }, /i must be a whole number from 0 to 1/);
  refuses(s, 'path.split', { id: a, s: 0, i: 0, t: 1.5 }, /t must be between 0 and 1/);
  refuses(s, 'path.split', { id: a, s: 0, i: 0, t: NaN }, /t must be a number/);
  refuses(s, 'path.split', { id: a, s: 0, i: 0 }, /t must be a number/);
  const [x, y] = addAll(s, poly([[0, 20], [4, 20]], false, STROKE()), poly([[0, 30], [4, 30]], false, STROKE()));
  const g = run(s, 'object.group', { ids: [x, y] }).selection.items[0];
  refuses(s, 'path.split', { id: g, s: 0, i: 0, t: 0.5 }, /is a group, not a path/);
  run(s, 'object.setProps', { id: x, locked: true });
  refuses(s, 'path.split', { id: x, s: 0, i: 0, t: 0.5 }, /is locked/);
  run(s, 'object.setProps', { id: y, hidden: true });
  refuses(s, 'path.split', { id: y, s: 0, i: 0, t: 0.5 }, /is hidden/);
});

test('path.join: the nearest two ends of two open paths become one path; the topmost keeps look and id', () => {
  const s = fresh();
  const A = (pts) => poly(pts, false, STROKE(0.2));
  const [a, b] = addAll(s, A([[0, 0], [4, 0]]), poly([[4, 0], [4, 4]], false, STROKE(0.5)));
  const r = steps(s, 'path.join', { ids: [a, b] });
  assert.deepEqual(idsOf(s), [b], 'the topmost path is kept, the other one is gone');
  assert.deepEqual(get(s, b).subpaths, [{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }] }]);
  assert.equal(get(s, b).style.stroke.width, 0.5);
  assert.deepEqual(r.selection, { items: [b], anchors: {} });
  // whichever ends are nearest: end-end, start-start, or the second path first
  const cases = [
    [[[0, 0], [4, 0]], [[4, 4], [4, 0]]],
    [[[4, 0], [0, 0]], [[4, 0], [4, 4]]],
    [[[4, 0], [4, 4]], [[0, 0], [4, 0]]],
    [[[4, 4], [4, 0]], [[4, 0], [0, 0]]],
  ];
  for (const [pa, pb] of cases) {
    const t = fresh();
    const [x, y] = addAll(t, A(pa), A(pb));
    run(t, 'path.join', { ids: [x, y] });
    assert.equal(idsOf(t).length, 1);
    const sp = subOf(t, idsOf(t)[0]);
    assert.equal(sp.closed, false);
    assert.equal(sp.segs.length, 2, JSON.stringify([pa, pb]));
    const pts = [sp.start, ...sp.segs.map((g) => g.p)];
    const sorted = pts.map((p) => p.join(',')).sort();
    assert.deepEqual(sorted, ['0,0', '4,0', '4,4'].sort(), 'the three points are in one path');
    assert.ok(pts[1][0] === 4 && pts[1][1] === 0, 'the shared end is in the middle');
  }
  // with no ids the selection is used
  const t = fresh();
  const [x, y] = addAll(t, A([[0, 0], [1, 0]]), A([[1, 0], [2, 0]]));
  t.setSelection({ items: [x, y] });
  run(t, 'path.join', {});
  assert.equal(idsOf(t).length, 1);
});

test('path.join: ends within 0.001 inch merge into one anchor, further ones get a line; handles make the link a curve', () => {
  const s = fresh();
  const A = (pts, extra = {}) => makePath([{ closed: false, start: pts[0], segs: pts.slice(1).map((p) => ({ k: 'L', p })), ...extra }], STROKE());
  const [x, y] = addAll(s, A([[0, 0], [4, 0]]), A([[4.0005, 0], [4, 4]]));
  run(s, 'path.join', { ids: [x, y] });
  assert.deepEqual(subOf(s, y).segs, [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }], 'merged: no extra segment');
  const [u, v] = addAll(s, A([[0, 10], [4, 10]]), A([[4.01, 10], [4, 14]]));
  run(s, 'path.join', { ids: [u, v] });
  assert.deepEqual(subOf(s, v).segs, [{ k: 'L', p: [4, 10] }, { k: 'L', p: [4.01, 10] }, { k: 'L', p: [4, 14] }], 'further apart than 0.001: a line');
  // a tail on the first and a head on the second make the joining segment a cubic; the handles are used up
  const [m, n] = addAll(s, A([[0, 20], [4, 20]], { tail: [6, 20] }), A([[8, 20], [8, 24]], { head: [7, 22] }));
  run(s, 'path.join', { ids: [m, n] });
  const sp = subOf(s, n);
  assert.deepEqual(sp.segs.map((g) => g.k), ['L', 'C', 'L']);
  assert.deepEqual(sp.segs[1], { k: 'C', c1: [6, 20], c2: [7, 22], p: [8, 20] });
  assert.equal('tail' in sp, false);
  assert.equal('head' in sp, false);
  // arcs stay arcs
  const [p, q] = addAll(s, makePath([{ closed: false, start: [0, 30], segs: [{ k: 'A', p: [4, 30], b: 0.5 }] }], STROKE()), makePath([{ closed: false, start: [4, 30], segs: [{ k: 'A', p: [8, 30], b: -0.25 }] }], STROKE()));
  run(s, 'path.join', { ids: [p, q] });
  assert.deepEqual(subOf(s, q).segs, [{ k: 'A', p: [4, 30], b: 0.5 }, { k: 'A', p: [8, 30], b: -0.25 }]);
});

test('path.join: one open path is closed (a tiny gap merges, a bigger one gets a line); only the two nearest of several are joined', () => {
  const s = fresh();
  const [a] = addAll(s, poly([[0, 0], [4, 0], [4, 4]], false, STROKE()));
  const r = steps(s, 'path.join', { ids: [a] });
  assert.deepEqual(subOf(s, a), { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] });
  assert.deepEqual(r.selection, { items: [a], anchors: {} });
  const [b] = addAll(s, poly([[0, 10], [4, 10], [4, 14], [0.0005, 10]], false, STROKE()));
  run(s, 'path.join', { ids: [b] });
  assert.deepEqual(subOf(s, b), { closed: true, start: [0, 10], segs: [{ k: 'L', p: [4, 10] }, { k: 'L', p: [4, 14] }, { k: 'L', p: [0, 10] }] }, 'the end merged onto the start');
  // three open paths: the pair with the nearest ends is joined, the third is left alone; closed paths in the selection are ignored
  const t = fresh();
  const [c1, c2, c3, sq] = addAll(t, poly([[0, 0], [1, 0]], false, STROKE()), poly([[1.5, 0], [2, 0]], false, STROKE()), poly([[10, 10], [11, 10]], false, STROKE()), poly([[20, 0], [24, 0], [24, 4]], true, STROKE()));
  const before = clone(get(t, c3));
  run(t, 'path.join', { ids: [c1, c2, c3, sq] });
  assert.deepEqual(idsOf(t), [c2, c3, sq]);
  assert.deepEqual(get(t, c3), before);
  assert.deepEqual(subOf(t, c2).segs, [{ k: 'L', p: [1, 0] }, { k: 'L', p: [1.5, 0] }, { k: 'L', p: [2, 0] }]);
});

test('path.join: subpaths of one compound path, paths in other groups and layers; refusals', () => {
  const s = fresh();
  const [cp] = addAll(s, makePath([P.polylineSubpath([[0, 0], [4, 0]], false), P.polylineSubpath([[10, 10], [4, 0]], false), P.polylineSubpath([[20, 20], [21, 21], [20, 22]], true)], STROKE()));
  run(s, 'path.join', { ids: [cp] });
  assert.equal(get(s, cp).subpaths.length, 2, 'two open subpaths became one, the closed one is untouched');
  assert.equal(get(s, cp).subpaths[0].segs.length, 2);
  assert.equal(get(s, cp).subpaths[1].closed, true);
  // another layer: the one that is higher in paint order keeps the result, the other layer loses its path
  run(s, 'layer.add', {});
  const top = s.activeLayer;
  const [lo] = addAll(s, poly([[0, 30], [4, 30]], false, STROKE()));
  s.setActiveLayer('L1');
  const [hi] = [run(s, 'object.add', { items: [poly([[4, 30], [8, 30]], false, STROKE())], layer: top }).selection.items[0]];
  run(s, 'path.join', { ids: [lo, hi] });
  assert.equal(findItem(s.doc, lo), null);
  assert.equal(subOf(s, hi).segs.length, 2);
  // refusals
  const t = fresh();
  const [sq] = addAll(t, poly([[0, 0], [4, 0], [4, 4]], true, STROKE()));
  const lone = run(t, 'path.create', { start: [9, 9] }).selection.items[0];
  refuses(t, 'path.join', { ids: [sq] }, /There is no open path to join/);
  refuses(t, 'path.join', { ids: [lone] }, /There is no open path to join/);
  refuses(t, 'path.join', { ids: [] }, /Nothing is selected/);
  refuses(t, 'path.join', { ids: ['nope'] }, /There is no object with the id "nope"/);
  run(t, 'object.setProps', { id: sq, locked: true });
  refuses(t, 'path.join', { ids: [sq] }, /is locked/);
});

// ---------------------------------------------------------------------------------------------------------------
// pass 1 (paths): path.deletePoints, path.deleteSegments, path.average, path.joinAverage (the details and the acceptance tests are in test/pass1-paths.test.mjs)

test('path.deletePoints, path.deleteSegments, path.average and path.joinAverage each run, in one undo step', () => {
  const s = fresh();
  const [sq] = addAll(s, poly([[0, 0], [4, 0], [4, 4], [0, 4]], true, STROKE()));
  steps(s, 'path.deletePoints', { anchors: { [sq]: [[0, 0]] } });
  assert.equal(subOf(s, sq).closed, false);
  steps(s, 'path.deleteSegments', { segments: { [sq]: [[0, 0]] } });
  assert.equal(s.undoLabel(), 'Delete segment');
  const [a, b] = addAll(s, poly([[10, 0], [12, 0]], false, STROKE()), poly([[13, 1], [16, 1]], false, STROKE()));
  steps(s, 'path.average', { anchors: { [a]: [[0, 1]], [b]: [[0, 0]] } });
  assert.deepEqual(subOf(s, a).segs[0].p, subOf(s, b).start, 'both ends at one point');
  steps(s, 'path.joinAverage', { anchors: { [a]: [[0, 1]], [b]: [[0, 0]] } });
  assert.equal(subOf(s, b).segs.length, 2);
  refuses(s, 'path.average', { anchors: { [b]: [[0, 0]] } }, /Select two or more points/);
  refuses(s, 'path.deletePoints', {}, /anchors must be a list/);
  refuses(s, 'path.deleteSegments', {}, /segments must be a list/);
});

// ---------------------------------------------------------------------------------------------------------------
// path.close, path.reverse

test('path.close: open subpaths get a closing line, handles are used up, closed ones and groups are handled; nothing to close is refused', () => {
  const s = fresh();
  const [a, b] = addAll(s, poly([[0, 0], [4, 0], [4, 4]], false, STROKE()), poly([[10, 0], [14, 0], [14, 4]], false, STROKE()));
  const r = steps(s, 'path.close', { ids: [a, b] });
  assert.deepEqual(subOf(s, a), { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] });
  assert.deepEqual(subOf(s, b), { closed: true, start: [10, 0], segs: [{ k: 'L', p: [14, 0] }, { k: 'L', p: [14, 4] }, { k: 'L', p: [10, 0] }] });
  assert.deepEqual(r.selection.items, [a, b], 'the selection is left as it was (addAll selected both)');
  // a dangling handle does not turn the closing segment into a curve; this command always closes with a line
  const [h] = addAll(s, makePath([{ closed: false, start: [0, 10], segs: [{ k: 'L', p: [4, 10] }, { k: 'L', p: [4, 14] }], head: [-1, 9], tail: [5, 15] }], STROKE()));
  run(s, 'path.close', { ids: [h] });
  assert.deepEqual(subOf(s, h), { closed: true, start: [0, 10], segs: [{ k: 'L', p: [4, 10] }, { k: 'L', p: [4, 14] }, { k: 'L', p: [0, 10] }] });
  // an end that already sits on the start is snapped onto it, no extra segment
  const [e] = addAll(s, poly([[0, 20], [4, 20], [4, 24], [0, 20]], false, STROKE()));
  run(s, 'path.close', { ids: [e] });
  assert.equal(subOf(s, e).closed, true);
  assert.equal(subOf(s, e).segs.length, 3);
  assert.deepEqual(subOf(s, e).segs[2].p, [0, 20]);
  // arcs and curves are kept; the closing piece is a line
  const [ar] = addAll(s, makePath([{ closed: false, start: [0, 30], segs: [{ k: 'A', p: [4, 30], b: 0.5 }, { k: 'C', c1: [6, 32], c2: [6, 34], p: [4, 36] }] }], STROKE()));
  run(s, 'path.close', { ids: [ar] });
  assert.deepEqual(subOf(s, ar).segs.map((g) => g.k), ['A', 'C', 'L']);
  assert.equal(subOf(s, ar).segs[0].b, 0.5);
  // in a compound path only the open subpaths close; groups are searched; with no ids the selection is used
  const [cp] = addAll(s, makePath([P.polylineSubpath([[0, 40], [4, 40], [4, 44]], false), P.polylineSubpath([[10, 40], [14, 40], [14, 44]], true)], STROKE()));
  const [g1, g2] = addAll(s, poly([[0, 50], [4, 50], [4, 54]], false, STROKE()), poly([[10, 50], [14, 50]], false, STROKE()));
  const g = run(s, 'object.group', { ids: [g1, g2] }).selection.items[0];
  s.setSelection({ items: [cp, g] });
  run(s, 'path.close', {});
  assert.equal(get(s, cp).subpaths[0].closed, true);
  assert.deepEqual(get(s, cp).subpaths[1], P.polylineSubpath([[10, 40], [14, 40], [14, 44]], true));
  assert.ok(get(s, g).items.every((k) => k.subpaths[0].closed));
  // nothing left to close
  refuses(s, 'path.close', { ids: [a] }, /There is no open path to close/);
  refuses(s, 'path.close', { ids: [] }, /Nothing is selected/);
  const lone = run(s, 'path.create', { start: [90, 90] }).selection.items[0];
  refuses(s, 'path.close', { ids: [lone] }, /There is no open path to close/);
  run(s, 'object.setProps', { id: a, locked: true });
  refuses(s, 'path.close', { ids: [a] }, /is locked/);
});

/** Segment k of a reversed open subpath is segment n-1-k of the old one, run the other way: the same points at 1 - t. */
function assertReversedOf(old, now, tol = 1e-12) {
  const n = old.segs.length;
  assert.equal(now.segs.length, n);
  const startOf = (sp, i) => (i === 0 ? sp.start : sp.segs[i - 1].p);
  for (let k = 0; k < n; k++) {
    const j = n - 1 - k;
    for (let q = 0; q <= 8; q++) {
      const t = q / 8;
      nearPt(S.segPoint(startOf(now, k), now.segs[k], t), S.segPoint(startOf(old, j), old.segs[j], 1 - t), tol);
    }
    assert.equal(now.segs[k].k, old.segs[j].k, 'a line stays a line, an arc an arc, a curve a curve');
  }
}

test('path.reverse: every point and curve is the same, run the other way (checked against the old segments); twice gives back the original', () => {
  const s = fresh();
  const mixed = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'A', p: [8, 0], b: -0.6 }, { k: 'C', c1: [9, 2], c2: [11, 2], p: [12, 0] }], head: [-1, -1], tail: [13, 1] };
  const [m] = addAll(s, makePath([mixed], STROKE()));
  const old = clone(subOf(s, m));
  steps(s, 'path.reverse', { ids: [m] });
  const now = subOf(s, m);
  assert.deepEqual(now.start, [12, 0], 'an open path starts at the old end');
  assertReversedOf(old, now);
  assert.equal(now.segs[1].b, 0.6, 'the arc bulges the same way, so its sign flips');
  assert.deepEqual(now.head, [13, 1], 'head and tail swap places');
  assert.deepEqual(now.tail, [-1, -1]);
  run(s, 'path.reverse', { ids: [m] });
  assert.deepEqual(subOf(s, m), old, 'reversing twice is the identity');
  // closed: the start stays, the rest runs backwards
  const [sq] = addAll(s, poly([[0, 20], [4, 20], [4, 24], [0, 24]], true, STROKE()));
  run(s, 'path.reverse', { ids: [sq] });
  assert.deepEqual(subOf(s, sq), { closed: true, start: [0, 20], segs: [{ k: 'L', p: [0, 24] }, { k: 'L', p: [4, 24] }, { k: 'L', p: [4, 20] }, { k: 'L', p: [0, 20] }] });
  // a live shape becomes a plain path; an ellipse keeps true arcs, now running clockwise
  const [ci] = addAll(s, circle(30, 30, 5, STROKE()));
  const arcsBefore = clone(subOf(s, ci));
  run(s, 'path.reverse', { ids: [ci] });
  assert.equal(get(s, ci).shape, null);
  assert.ok(subOf(s, ci).segs.every((g) => g.k === 'A' && g.b < 0), 'clockwise arcs have a negative bulge');
  assert.equal(subOf(s, ci).segs.length, arcsBefore.segs.length);
  for (const pt of samples(get(s, ci), 50).flat()) near(Math.hypot(pt[0] - 30, pt[1] - 30), 5, 1e-9);
});

test('path.reverse: compound paths, groups, the anchor selection follows its anchors; refusals', () => {
  const s = fresh();
  const [cp] = addAll(s, makePath([P.polylineSubpath([[0, 0], [4, 0], [4, 4]], false), P.polylineSubpath([[10, 0], [14, 0], [14, 4], [10, 4]], true)], STROKE()));
  const old = clone(get(s, cp).subpaths);
  s.setSelection({ items: [cp], anchors: { [cp]: [[0, 0], [1, 1], [1, 0]] } });
  const r = steps(s, 'path.reverse', {});
  assertReversedOf(old[0], get(s, cp).subpaths[0]);
  assert.deepEqual(get(s, cp).subpaths[1].start, [10, 0]);
  assert.deepEqual(get(s, cp).subpaths[1].segs.map((g) => g.p), [[10, 4], [14, 4], [14, 0], [10, 0]]);
  // open anchor 0 is the new last anchor (2); closed anchor 1 is the new anchor 3 (the start stays 0)
  assert.deepEqual(r.selection.anchors[cp], [[0, 2], [1, 3], [1, 0]]);
  assert.deepEqual(r.selection.items, [cp]);
  // a group reverses every path in it
  const [g1, g2] = addAll(s, poly([[0, 20], [4, 20]], false, STROKE()), poly([[10, 20], [14, 20]], false, STROKE()));
  const g = run(s, 'object.group', { ids: [g1, g2] }).selection.items[0];
  run(s, 'path.reverse', { ids: [g] });
  assert.deepEqual(get(s, g1).subpaths[0].start, [4, 20]);
  assert.deepEqual(get(s, g2).subpaths[0].start, [14, 20]);
  refuses(s, 'path.reverse', { ids: [] }, /Nothing is selected/);
  refuses(s, 'path.reverse', { ids: ['nope'] }, /There is no object with the id "nope"/);
  run(s, 'object.setProps', { id: g1, locked: true });
  refuses(s, 'path.reverse', { ids: [g1] }, /is locked/);
});

// ---------------------------------------------------------------------------------------------------------------
// path.makeCompound, path.releaseCompound

test('path.makeCompound: one evenodd path with every subpath in paint order; it looks like the backmost and sits where the topmost was', () => {
  const s = fresh();
  const GREEN = { fill: { color: '#00ff00' }, stroke: null };
  const [a, b, x, c] = addAll(s, rect(0, 0, 10, 10, FILL), rect(2, 2, 6, 6, GREEN), rect(50, 50, 1, 1, GREEN), poly([[20, 0], [24, 0], [22, 3]], true, GREEN));
  const subs = [get(s, a), get(s, b), get(s, c)].map((it) => clone(it.subpaths[0]));
  const backStyle = clone(get(s, a).style);
  // the ids can come in any order
  const r = steps(s, 'path.makeCompound', { ids: [c, a, b] });
  assert.equal(r.selection.items.length, 1);
  const [id] = r.selection.items;
  assert.deepEqual(idsOf(s), [x, id], 'the compound sits where the topmost one (c) was');
  const cp = get(s, id);
  assert.deepEqual(cp.subpaths, subs, 'subpaths in paint order, bottom to top');
  assert.equal(cp.fillRule, 'evenodd');
  assert.deepEqual(cp.style, backStyle, 'it looks like the backmost path');
  assert.equal(cp.shape, null);
  assert.deepEqual(r.selection.anchors, {});
  // the originals are gone
  assert.ok(findItem(s.doc, a) === null && findItem(s.doc, b) === null && findItem(s.doc, c) === null);
  // with no ids the selection is used
  const t = fresh();
  const [p, q] = addAll(t, rect(0, 0, 4, 4), rect(1, 1, 2, 2));
  t.setSelection({ items: [q, p] });
  run(t, 'path.makeCompound', {});
  assert.equal(idsOf(t).length, 1);
  assert.equal(get(t, idsOf(t)[0]).subpaths.length, 2);
});

test('path.makeCompound: paths from different groups and layers; groups left empty go; refusals', () => {
  const s = fresh();
  const [a, b, c] = addAll(s, rect(0, 0, 10, 10), rect(2, 2, 6, 6), rect(20, 0, 4, 4));
  const g = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  run(s, 'path.makeCompound', { ids: [b, c] });
  const kids = get(s, g).items.map((k) => k.id);
  assert.deepEqual(kids, [a], 'b left its group');
  const compound = idsOf(s).find((id) => id !== g);
  assert.equal(get(s, compound).subpaths.length, 2);
  // a group that loses all its paths is removed
  run(s, 'path.makeCompound', { ids: [a, compound] });
  assert.equal(findItem(s.doc, g), null, 'the empty group is gone');
  noEmptyGroups(s.doc);
  assert.equal(idsOf(s).length, 1);
  assert.equal(get(s, idsOf(s)[0]).subpaths.length, 3);
  // across layers: it ends up on the layer of the topmost path
  const u = fresh();
  const low = addAll(u, rect(0, 0, 4, 4))[0];
  run(u, 'layer.add', {});
  const high = addAll(u, rect(1, 1, 2, 2))[0];
  run(u, 'path.makeCompound', { ids: [low, high] });
  assert.equal(u.doc.layers[0].items.length, 0);
  assert.equal(u.doc.layers[1].items.length, 1);
  // refusals
  const v = fresh();
  const [m, n] = addAll(v, rect(0, 0, 4, 4), rect(1, 1, 2, 2));
  const grp = run(v, 'object.group', { ids: [m, n] }).selection.items[0];
  const [o] = addAll(v, rect(10, 10, 1, 1));
  refuses(v, 'path.makeCompound', { ids: [o] }, /Pick at least two paths/);
  refuses(v, 'path.makeCompound', { ids: [grp, o] }, /is a group: ungroup it first/);
  refuses(v, 'path.makeCompound', { ids: [] }, /Nothing is selected/);
  run(v, 'object.setProps', { id: o, locked: true });
  refuses(v, 'path.makeCompound', { ids: [m, o] }, /is locked/);
});

test('path.releaseCompound: one path per subpath, the first keeps the id, all look alike and are selected; plain paths and groups are handled', () => {
  const s = fresh();
  const [m, n, o] = addAll(s, rect(0, 0, 10, 10), rect(2, 2, 6, 6), circle(5, 5, 1));
  const parts = [m, n, o].map((id) => clone(subOf(s, id)));
  const compound = run(s, 'path.makeCompound', { ids: [m, n, o] }).selection.items[0];
  const style = clone(get(s, compound).style);
  const r = steps(s, 'path.releaseCompound', { ids: [compound] });
  const ids = idsOf(s);
  assert.equal(ids.length, 3);
  assert.equal(ids[0], compound, 'the first piece keeps the id');
  assert.deepEqual(r.selection.items, ids);
  ids.forEach((id, k) => {
    assert.deepEqual(get(s, id).subpaths, [parts[k]], `piece ${k} is subpath ${k}`);
    assert.deepEqual(get(s, id).style, style);
    assert.equal(get(s, id).fillRule, 'nonzero');
    assert.equal(get(s, id).shape, null);
  });
  assert.equal(new Set(ids).size, 3);
  // a path with one subpath stays in the selection untouched; a group around a compound path is searched
  const t = fresh();
  const [plain, c1, c2, c3] = addAll(t, rect(0, 0, 1, 1), rect(10, 10, 5, 5), rect(11, 11, 1, 1), rect(13, 13, 1, 1));
  const comp = run(t, 'path.makeCompound', { ids: [c1, c2, c3] }).selection.items[0];
  const grp = run(t, 'object.group', { ids: [comp] }).selection.items[0];
  const r2 = steps(t, 'path.releaseCompound', { ids: [plain, grp] });
  assert.equal(get(t, grp).items.length, 3, 'released inside the group');
  assert.deepEqual(r2.selection.items, [plain, grp], 'the group stays selected as one thing');
  // nothing to release
  refuses(t, 'path.releaseCompound', { ids: [plain] }, /There is no compound path to release/);
  refuses(t, 'path.releaseCompound', { ids: [] }, /Nothing is selected/);
  run(t, 'object.setProps', { id: plain, hidden: true });
  refuses(t, 'path.releaseCompound', { ids: [plain] }, /is hidden/);
});

// ---------------------------------------------------------------------------------------------------------------
// path.fromPoints

/** The largest distance from the given points to the sampled outline of the item. */
function worstMiss(points, item) {
  const lines = samples(item, 200);
  return Math.max(...points.map((p) => Math.min(...lines.map((l) => distToPolyline(p, l)))));
}

test('path.fromPoints: a straight run is one line, a wiggle becomes a few curves within the tolerance (checked against the input points)', () => {
  const s = fresh();
  const line = Array.from({ length: 20 }, (_, i) => [i * 0.5, i * 0.25 + 3]);
  const r = steps(s, 'path.fromPoints', { points: line, closed: false, tol: 0.01 });
  const [id] = r.selection.items;
  assert.deepEqual(idsOf(s), [id], 'on the active layer');
  assert.deepEqual(r.selection, { items: [id], anchors: {} });
  assert.deepEqual(subOf(s, id).segs.map((g) => g.k), ['L']);
  assert.deepEqual(subOf(s, id).start, line[0]);
  nearPt(subOf(s, id).segs[0].p, line[19], 1e-12);
  // a sine wave
  const wave = Array.from({ length: 60 }, (_, i) => [i * 0.2, 5 + 2 * Math.sin(i * 0.2)]);
  const r2 = run(s, 'path.fromPoints', { points: wave, closed: false, tol: 0.02, style: { stroke: { color: '#112233', width: 0.5 } } });
  const wid = r2.selection.items[0];
  const segs = subOf(s, wid).segs;
  assert.ok(segs.length >= 2 && segs.length <= 10, `${segs.length} pieces`);
  assert.ok(segs.every((g) => g.k === 'C' || g.k === 'L'));
  assert.ok(worstMiss(wave, get(s, wid)) <= 0.02 + 1e-6, `worst miss ${worstMiss(wave, get(s, wid))}`);
  assert.equal(get(s, wid).style.stroke.color, '#112233');
  assert.equal(get(s, wid).style.stroke.width, 0.5);
  // the ends are exactly the first and the last point
  assert.deepEqual(subOf(s, wid).start, wave[0]);
  nearPt(segs[segs.length - 1].p, wave[59], 1e-12);
});

test('path.fromPoints: closed outlines close exactly; a sharp turn stays a corner; layer param; refusals', () => {
  const s = fresh();
  const ring = Array.from({ length: 48 }, (_, i) => [10 + 4 * Math.cos((i / 48) * 2 * Math.PI), 10 + 4 * Math.sin((i / 48) * 2 * Math.PI)]);
  const r = steps(s, 'path.fromPoints', { points: ring, closed: true, tol: 0.02 });
  const [id] = r.selection.items;
  const sp = subOf(s, id);
  assert.equal(sp.closed, true);
  assert.deepEqual(sp.segs[sp.segs.length - 1].p, sp.start, 'closes exactly');
  assert.ok(worstMiss(ring, get(s, id)) <= 0.02 + 1e-6);
  // an L-shape of dense points: two straight lines meeting at the corner
  const ell = [];
  for (let i = 0; i <= 10; i++) ell.push([i * 0.4, 0]);
  for (let i = 1; i <= 10; i++) ell.push([4, i * 0.4]);
  const r2 = run(s, 'path.fromPoints', { points: ell, closed: false, tol: 0.01 });
  const e = subOf(s, r2.selection.items[0]);
  assert.deepEqual(e.segs.map((g) => g.k), ['L', 'L']);
  nearPt(e.segs[0].p, [4, 0], 1e-9);
  // another layer
  run(s, 'layer.add', {});
  const r3 = run(s, 'path.fromPoints', { points: [[0, 0], [1, 1]], tol: 0.1, layer: 'L1' });
  assert.ok(s.doc.layers[0].items.some((it) => it.id === r3.selection.items[0]));
  // refusals
  refuses(s, 'path.fromPoints', { points: [[0, 0]], tol: 0.1 }, /at least two points/);
  refuses(s, 'path.fromPoints', { tol: 0.1 }, /at least two points/);
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 'a']], tol: 0.1 }, /Point 2 must be a point/);
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 1]] }, /tol must be a number/);
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 1]], tol: 0 }, /tol .* must be above zero/);
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 1]], tol: 0.1, closed: 'yes' }, /closed must be true or false/);
  refuses(s, 'path.fromPoints', { points: [[2, 2], [2, 2], [2, 2]], tol: 0.1 }, /all in one place/);
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 1]], tol: 0.1, style: { fill: { color: 'nope' } } }, /is not a color/);
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 1]], tol: 0.1, layer: 'L99' }, /There is no layer/);
  run(s, 'layer.setProps', { id: 'L1', locked: true });
  refuses(s, 'path.fromPoints', { points: [[0, 0], [1, 1]], tol: 0.1, layer: 'L1' }, /Layer "Layer 1" is locked/);
});

// ---------------------------------------------------------------------------------------------------------------
// layer.add, layer.delete, layer.setProps, layer.move, doc.setArtboard

/** steps() plus: undo and redo also give the active layer back. */
function stepsLayer(s, id, params) {
  const act0 = s.activeLayer;
  const r = steps(s, id, params);
  const act1 = s.activeLayer;
  s.undo();
  assert.equal(s.activeLayer, act0, `${id}: undo gives the active layer back`);
  s.redo();
  assert.equal(s.activeLayer, act1, `${id}: redo too`);
  return r;
}
const layerIds = (s) => s.doc.layers.map((l) => l.id);

test('layer.add: a new layer right above the active one and made active; default name and colour; undo / redo take the active layer along', () => {
  const s = fresh();
  stepsLayer(s, 'layer.add', {});
  const [l1, l2] = layerIds(s);
  assert.equal(l1, 'L1');
  assert.deepEqual(s.doc.layers[1], { id: l2, name: 'Layer 2', color: LAYER_COLORS[1], visible: true, locked: false, items: [] });
  assert.equal(s.activeLayer, l2);
  // above the ACTIVE layer, not just on top
  s.setActiveLayer(l1);
  run(s, 'layer.add', { name: '  Cut lines  ' });
  assert.deepEqual(s.doc.layers.map((l) => l.name), ['Layer 1', 'Cut lines', 'Layer 2']);
  assert.equal(s.activeLayer, s.doc.layers[1].id);
  assert.equal(s.doc.layers[1].color, LAYER_COLORS[2], 'the first colour not used yet');
  // an empty name is a default name; a taken default name is skipped
  const activeName = () => s.doc.layers.find((l) => l.id === s.activeLayer).name;
  run(s, 'layer.setProps', { id: l1, name: 'Layer 5' });
  run(s, 'layer.add', { name: '   ' });
  assert.equal(activeName(), 'Layer 4', 'four layers now: number four');
  run(s, 'layer.add', {});
  assert.equal(activeName(), 'Layer 6', 'five layers would be "Layer 5", but that name is taken');
  // colours wrap round after all eight are in use
  while (s.doc.layers.length < LAYER_COLORS.length) run(s, 'layer.add', {});
  assert.equal(new Set(s.doc.layers.map((l) => l.color)).size, LAYER_COLORS.length, 'all eight colours handed out once');
  run(s, 'layer.add', {});
  assert.ok(LAYER_COLORS.includes(s.doc.layers.find((l) => l.id === s.activeLayer).color));
  refuses(s, 'layer.add', { name: 5 }, /name must be text/);
});

test('layer.delete: the layer and everything on it go, the selection and the active layer follow, undo brings it all back', () => {
  const s = fresh();
  const [a] = addAll(s, rect(0, 0, 1, 1));
  run(s, 'layer.add', {});
  const [b] = addAll(s, rect(2, 2, 1, 1));
  run(s, 'layer.add', {});
  const [c] = addAll(s, rect(4, 4, 1, 1));
  const [x, y, z] = layerIds(s);
  assert.equal(s.activeLayer, z);
  s.setSelection({ items: [a, b, c] });
  // the active (top) layer: the one below becomes active
  const r = stepsLayer(s, 'layer.delete', { id: z });
  assert.deepEqual(layerIds(s), [x, y]);
  assert.equal(findItem(s.doc, c), null);
  assert.deepEqual(r.selection.items, [a, b], 'only what is still there stays selected');
  assert.equal(s.activeLayer, y);
  // a layer that is not active: the active layer stays
  s.setActiveLayer(y);
  run(s, 'layer.delete', { id: x });
  assert.deepEqual(layerIds(s), [y]);
  assert.equal(s.activeLayer, y);
  assert.equal(findItem(s.doc, a), null);
  // the bottom layer when it is active: the new bottom layer
  const t = fresh();
  run(t, 'layer.add', {});
  t.setActiveLayer('L1');
  run(t, 'layer.delete', { id: 'L1' });
  assert.equal(t.activeLayer, layerIds(t)[0]);
  // refusals
  refuses(t, 'layer.delete', { id: layerIds(t)[0] }, /the last layer cannot be deleted/);
  refuses(t, 'layer.delete', { id: 'L99' }, /There is no layer with the id "L99"/);
  refuses(t, 'layer.delete', { id: 7 }, /There is no layer with the id "7"/);
  refuses(t, 'layer.delete', {}, /There is no layer with the id "undefined"/);
});

test('layer.setProps: name, visibility, lock and colour, each with its own undo label; hiding or locking takes the layer\'s objects out of the selection', () => {
  const s = fresh();
  const [a] = addAll(s, rect(0, 0, 1, 1));
  run(s, 'layer.add', {});
  const [b] = addAll(s, rect(2, 2, 1, 1));
  s.setSelection({ items: [a, b] });
  const labelAfter = (params) => {
    run(s, 'layer.setProps', params);
    return s.undoLabel();
  };
  assert.equal(labelAfter({ id: 'L1', name: 'Outline' }), 'Rename layer');
  assert.equal(s.doc.layers[0].name, 'Outline');
  assert.equal(labelAfter({ id: 'L1', color: '#F80' }), 'Change layer color');
  assert.equal(s.doc.layers[0].color, '#ff8800', 'normalised like every colour');
  assert.equal(labelAfter({ id: 'L1', name: 'Cut', locked: false }), 'Change layer', 'several fields: the general label');
  // locking drops the layer's objects from the selection, the other layer's stay
  const r = stepsLayer(s, 'layer.setProps', { id: 'L1', locked: true });
  assert.equal(s.undoLabel(), 'Lock layer');
  assert.equal(s.doc.layers[0].locked, true);
  assert.deepEqual(r.selection.items, [b]);
  assert.equal(labelAfter({ id: 'L1', locked: false }), 'Unlock layer');
  s.setSelection({ items: [a, b] });
  const r2 = steps(s, 'layer.setProps', { id: 'L1', visible: false });
  assert.equal(s.undoLabel(), 'Hide layer');
  assert.deepEqual(r2.selection.items, [b]);
  assert.equal(labelAfter({ id: 'L1', visible: true }), 'Show layer');
  // nothing changes -> no step
  const n = s.journal.length;
  const same = run(s, 'layer.setProps', { id: 'L1', visible: true });
  assert.equal(same.changed, false);
  assert.equal(s.journal.length, n);
  // refusals
  refuses(s, 'layer.setProps', { id: 'L99', name: 'x' }, /There is no layer with the id "L99"/);
  refuses(s, 'layer.setProps', { id: 'L1' }, /Say what to change/);
  refuses(s, 'layer.setProps', { id: 'L1', name: 5 }, /name must be text/);
  refuses(s, 'layer.setProps', { id: 'L1', visible: 'no' }, /visible must be true or false/);
  refuses(s, 'layer.setProps', { id: 'L1', locked: 1 }, /locked must be true or false/);
  refuses(s, 'layer.setProps', { id: 'L1', color: 'sort of blue' }, /is not a color/);
  refuses(s, 'layer.setProps', { id: 'L1', name: 'ok', color: 'no' }, /is not a color/);
});

test('layer.move: to a new place in paint order (clamped to the ends); the active layer and the objects stay with their layers', () => {
  const s = fresh();
  for (let i = 0; i < 3; i++) run(s, 'layer.add', {});
  const [a, b, c, d] = layerIds(s);
  const [item] = addAll(s, rect(0, 0, 1, 1));
  const act = s.activeLayer;
  assert.equal(act, d);
  stepsLayer(s, 'layer.move', { id: a, to: 2 });
  assert.deepEqual(layerIds(s), [b, c, a, d]);
  assert.equal(s.activeLayer, act);
  run(s, 'layer.move', { id: d, to: 0 });
  assert.deepEqual(layerIds(s), [d, b, c, a]);
  assert.ok(findItem(s.doc, item), 'the object moved with its layer');
  assert.equal(findItem(s.doc, item).layer.id, d);
  run(s, 'layer.move', { id: d, to: 99 });
  assert.deepEqual(layerIds(s), [b, c, a, d], 'a place beyond the top is the top');
  const n = s.journal.length;
  const same = run(s, 'layer.move', { id: d, to: 3 });
  assert.equal(same.changed, false, 'already there: nothing happens');
  assert.equal(s.journal.length, n);
  refuses(s, 'layer.move', { id: 'L99', to: 0 }, /There is no layer with the id "L99"/);
  refuses(s, 'layer.move', { id: a, to: -1 }, /to must be a whole number, 0 or more/);
  refuses(s, 'layer.move', { id: a, to: 1.5 }, /to must be a whole number/);
  refuses(s, 'layer.move', { id: a }, /to must be a whole number/);
});

test('doc.setArtboard: name, position and size; sizes must be above zero; nothing about the objects changes', () => {
  const s = fresh(48, 96);
  const [a] = addAll(s, rect(1, 1, 2, 2));
  const items = s.doc.layers;
  stepsLayer(s, 'doc.setArtboard', { id: 'ab1', w: 60, h: 120 });
  assert.deepEqual(s.doc.artboards[0], { id: 'ab1', name: 'Artboard 1', x: 0, y: 0, w: 60, h: 120 });
  run(s, 'doc.setArtboard', { id: 'ab1', name: '5x10 sheet', x: -2.5, y: 4 });
  assert.deepEqual(s.doc.artboards[0], { id: 'ab1', name: '5x10 sheet', x: -2.5, y: 4, w: 60, h: 120 });
  assert.equal(s.doc.layers, items, 'the layers are the very same objects');
  assert.ok(findItem(s.doc, a));
  assert.equal(s.undoLabel(), 'Change artboard');
  refuses(s, 'doc.setArtboard', { id: 'ab9', w: 5 }, /There is no artboard with the id "ab9"/);
  refuses(s, 'doc.setArtboard', { id: 'ab1' }, /Say what to change/);
  refuses(s, 'doc.setArtboard', { id: 'ab1', w: 0 }, /width must be above zero/);
  refuses(s, 'doc.setArtboard', { id: 'ab1', h: -3 }, /height must be above zero/);
  refuses(s, 'doc.setArtboard', { id: 'ab1', w: NaN }, /w must be a number/);
  refuses(s, 'doc.setArtboard', { id: 'ab1', x: '3' }, /x must be a number/);
  refuses(s, 'doc.setArtboard', { id: 'ab1', name: 7 }, /name must be text/);
  refuses(s, 'doc.setArtboard', { id: 'ab1', name: 'ok', h: 0 }, /height must be above zero/);
  const same = run(s, 'doc.setArtboard', { id: 'ab1', w: 60 });
  assert.equal(same.changed, false, 'the same size again is no step');
});

// ---------------------------------------------------------------------------------------------------------------
// a long random run

const SHAPE_TWEAKS = {
  rect: ['w', 'h', 'r', 'rot', 'cx', 'cy'],
  ellipse: ['rx', 'ry', 'rot', 'cx', 'cy'],
  polygon: ['r', 'n', 'rot', 'cx', 'cy'],
  star: ['r1', 'r2', 'n', 'rot', 'cx', 'cy'],
  line: ['x1', 'y1', 'x2', 'y2'],
};
const ALIGN_HOW = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'];

/**
 * One random step: { kind: 'cmd', id, params } or a session action ({ kind: 'undo' | 'redo' | 'select' }). Parameters mostly make
 * sense for the document as it is, and now and then do not (an unknown id, an anchor that is not there ...): both must be fine.
 */
function randomOp(rnd, s) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const num = (lo, hi) => lo + (hi - lo) * rnd();
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const chance = (p) => rnd() < p;
  const items = [];
  walkItems(s.doc, (it) => {
    items.push(it);
  });
  const paths = items.filter((it) => it.type === 'path');
  const groups = items.filter((it) => it.type === 'group');
  const layers = s.doc.layers;
  const anyId = () => (items.length && chance(0.96) ? pick(items).id : 'p9999');
  const withIds = (extra = {}) => (chance(0.3) ? extra : { ids: Array.from({ length: int(1, 3) }, anyId), ...extra });
  const pt = () => [num(0, 100), num(0, 100)];
  const color = () => `#${int(0, 0xffffff).toString(16).padStart(6, '0')}`;
  const style = () => ({ fill: chance(0.7) ? { color: color() } : null, stroke: chance(0.5) ? { color: color(), width: num(0.01, 0.4) } : null });
  const newShape = () => {
    const cx = num(10, 90);
    const cy = num(10, 90);
    const rot = chance(0.4) ? num(-3, 3) : 0;
    switch (int(0, 3)) {
      case 0: return makeShapePath({ kind: 'rect', cx, cy, w: num(1, 30), h: num(1, 30), r: chance(0.4) ? num(0, 0.9) : 0, rot }, style());
      case 1: { const r = num(1, 20); return makeShapePath({ kind: 'ellipse', cx, cy, rx: r, ry: chance(0.5) ? r : num(1, 20), rot }, style()); }
      case 2: return makeShapePath({ kind: 'polygon', cx, cy, r: num(1, 20), n: int(3, 8), rot }, style());
      default: { const r1 = num(5, 20); return makeShapePath({ kind: 'star', cx, cy, r1, r2: r1 * num(0.3, 0.8), n: int(3, 8), rot }, style()); }
    }
  };
  const newItem = () => {
    const k = int(0, 6);
    if (k <= 2) return newShape();
    if (k === 3) return poly(Array.from({ length: int(3, 6) }, pt), true, style());
    if (k === 4) return poly(Array.from({ length: int(2, 4) }, pt), false, style());
    if (k === 5) {
      const a = pt();
      const b = pt();
      const c = pt();
      return makePath([{ closed: false, start: a, segs: [{ k: 'A', p: b, b: (chance(0.5) ? 1 : -1) * num(0.1, 3) }, { k: 'C', c1: pt(), c2: pt(), p: c }] }], style());
    }
    return makeGroup([newShape(), newShape()]);
  };
  const somePath = () => (paths.length ? pick(paths) : null);
  const addr = () => {
    const it = somePath();
    if (!it) return { id: 'p9999', s: 0, sp: null };
    const s0 = int(0, it.subpaths.length - 1);
    return { id: it.id, s: chance(0.97) ? s0 : s0 + 1, sp: it.subpaths[s0] };
  };
  const anchorIn = (sp) => (sp ? int(0, P.anchorCount(sp) - (chance(0.05) ? 0 : 1)) : 0);
  const segIn = (sp) => (sp && sp.segs.length ? int(0, sp.segs.length - (chance(0.04) ? 0 : 1)) : 0);
  const severalPaths = () => Object.fromEntries(Array.from({ length: int(1, 3) }, () => { const it = pick(paths); return [it.id, [[0, anchorIn(it.subpaths[0])]]]; }));
  const cmd = (id, params) => ({ kind: 'cmd', id, params });
  const onPath = (id, extra) => {
    const { id: pid, s: si, sp } = addr();
    return cmd(id, { id: pid, s: si, ...extra(sp) });
  };

  const ops = [
    [items.length < 3 ? 40 : 8, () => cmd('object.add', { items: Array.from({ length: int(1, 3) }, newItem), ...(chance(0.08) ? { layer: pick(layers).id } : {}) })],
    [6, () => cmd('object.move', withIds({ dx: num(-15, 15), dy: num(-15, 15), copy: chance(0.2) }))],
    [5, () => {
      const sx = num(0.4, 2.5);
      const sy = chance(0.6) ? sx : num(0.4, 2.5);
      const a = num(-3.2, 3.2);
      const c = Math.cos(a);
      const sn = Math.sin(a);
      return cmd('object.transform', withIds({ m: [sx * c, sx * sn, -sy * sn, sy * c, num(-10, 10), num(-10, 10)], copy: chance(0.2) }));
    }],
    [4, () => cmd('object.setStyle', withIds({ style: pick([{ fill: { color: color() } }, { fill: null }, { stroke: { width: num(0.01, 0.4) } }, { stroke: null }, { opacity: num(0, 1) }]) }))],
    [3, () => {
      const withShape = paths.filter((it) => it.shape);
      const it = withShape.length && chance(0.9) ? pick(withShape) : somePath();
      const shape = {};
      if (it && it.shape) {
        for (const f of SHAPE_TWEAKS[it.shape.kind].filter(() => chance(0.4))) shape[f] = f === 'n' ? int(3, 9) : f === 'rot' ? num(-3, 3) : /^(cx|cy|x1|y1|x2|y2)$/.test(f) ? num(0, 100) : f === 'r' && it.shape.kind === 'rect' ? num(0, 4) : num(0.5, 30);
      }
      return cmd('object.setShape', { id: it ? it.id : 'p9999', shape });
    }],
    [2, () => cmd('object.expandShape', withIds())],
    [4, () => cmd('object.group', withIds())],
    [3, () => cmd('object.ungroup', withIds())],
    [3, () => cmd('object.delete', withIds())],
    [3, () => cmd('object.arrange', withIds({ to: pick(['front', 'forward', 'backward', 'back']) }))],
    [3, () => cmd('object.setProps', { id: anyId(), ...(chance(0.5) ? { name: pick(['a', 'Part', '']) } : {}), ...(chance(0.3) ? { hidden: chance(0.3) } : {}), ...(chance(0.3) ? { locked: chance(0.3) } : {}) })],
    [2, () => cmd(pick(['object.unlockAll', 'object.showAll']), {})],
    [3, () => cmd('object.align', withIds({ how: pick(ALIGN_HOW), to: pick(['selection', 'artboard', 'key']), key: anyId() }))],
    [3, () => cmd('object.distribute', withIds({ how: pick([...ALIGN_HOW, 'hspace', 'vspace']), to: pick(['selection', 'artboard', 'key']), key: anyId(), ...(chance(0.3) ? { gap: num(0, 5) } : {}) }))],
    [3, () => cmd('object.reorder', { id: anyId(), parent: chance(0.5) || !groups.length ? pick(layers).id : pick(groups).id, index: int(0, 4) })],
    [3, () => cmd('path.create', { start: pt(), ...(chance(0.5) ? { style: style() } : {}) })],
    [7, () => onPath('path.penAdd', () => ({ p: pt(), ...(chance(0.4) ? { outH: pt() } : {}), ...(chance(0.2) ? { inH: pt() } : {}) }))],
    [2, () => onPath('path.penClose', () => (chance(0.3) ? { inH: pt() } : {}))],
    [5, () => {
      if (paths.length && chance(0.25)) return cmd('path.moveAnchors', { anchors: severalPaths(), dx: num(-8, 8), dy: num(-8, 8) });
      const { id, sp } = addr();
      return cmd('path.moveAnchors', { id, anchors: Array.from({ length: int(1, 3) }, () => [0, anchorIn(sp)]), dx: num(-8, 8), dy: num(-8, 8) });
    }],
    [4, () => onPath('path.moveHandle', (sp) => ({ a: anchorIn(sp), which: pick(['in', 'out']), to: pt(), linked: chance(0.5) }))],
    [4, () => onPath('path.moveSegment', (sp) => ({ i: segIn(sp), from: pt(), to: pt() }))],
    [5, () => onPath('path.insertAnchor', (sp) => ({ i: segIn(sp), t: num(0.05, 0.95) }))],
    [4, () => {
      if (paths.length && chance(0.25)) return cmd('path.deleteAnchors', { anchors: severalPaths() });
      const { id, sp } = addr();
      return cmd('path.deleteAnchors', { id, anchors: Array.from({ length: int(1, 3) }, () => [0, anchorIn(sp)]) });
    }],
    [3, () => onPath('path.convertAnchor', (sp) => ({ a: anchorIn(sp), to: pick(['corner', 'smooth']), ...(chance(0.3) ? { outH: pt() } : {}) }))],
    [3, () => onPath('path.split', (sp) => ({ i: segIn(sp), t: chance(0.2) ? pick([0, 1]) : num(0.05, 0.95) }))],
    [3, () => cmd('path.join', withIds())],
    // pass 1 (paths): the Delete key breaks paths, Average and Join and Average work on chosen points
    [4, () => {
      if (paths.length && chance(0.25)) return cmd('path.deletePoints', { anchors: severalPaths() });
      const { id, sp } = addr();
      return cmd('path.deletePoints', { id, anchors: Array.from({ length: int(1, 3) }, () => [0, anchorIn(sp)]) });
    }],
    [3, () => {
      const { id, sp } = addr();
      return cmd('path.deleteSegments', { id, segments: Array.from({ length: int(1, 2) }, () => [0, segIn(sp)]) });
    }],
    [2, () => cmd('path.average', { anchors: paths.length ? severalPaths() : {}, ...(chance(0.7) ? { axis: pick(['horizontal', 'vertical', 'both']) } : {}) })],
    [2, () => cmd('path.joinAverage', chance(0.5) || !paths.length ? withIds() : { anchors: severalPaths() })],
    [2, () => cmd('path.close', withIds())],
    [2, () => cmd('path.reverse', withIds())],
    [2, () => cmd('path.makeCompound', withIds())],
    [2, () => cmd('path.releaseCompound', withIds())],
    [2, () => {
      let p = pt();
      const points = [p];
      for (let k = int(1, 24); k > 0; k--) points.push((p = [p[0] + num(-3, 3), p[1] + num(-3, 3)]));
      return cmd('path.fromPoints', { points, closed: chance(0.3), tol: num(0.05, 1) });
    }],
    [2, () => cmd('layer.add', chance(0.5) ? { name: `Layer ${int(1, 9)}` } : {})],
    [1, () => cmd('layer.delete', { id: pick(layers).id })],
    [2, () => cmd('layer.setProps', { id: pick(layers).id, ...(chance(0.4) ? { visible: chance(0.8) } : {}), ...(chance(0.4) ? { locked: chance(0.15) } : {}), ...(chance(0.2) ? { name: 'L' } : {}) })],
    [1, () => cmd('layer.move', { id: pick(layers).id, to: int(0, layers.length) })],
    [1, () => cmd('doc.setArtboard', { id: 'ab1', ...(chance(0.5) ? { w: num(10, 300) } : {}), ...(chance(0.5) ? { h: num(10, 300) } : {}), ...(chance(0.3) ? { x: num(-20, 20) } : {}), ...(chance(0.2) ? { name: 'Sheet' } : {}) })],
    // pass 2 (guides, agent P2A): guides come and go, Make Guides eats objects, the ruler origin moves
    [3, () => cmd('guide.add', { axis: pick(['h', 'v']), at: chance(0.05) ? 'x' : int(0, 40) / 2 })],
    [2, () => cmd('guide.move', { id: (s.doc.guides || []).length && chance(0.95) ? pick(s.doc.guides).id : 'gd9999', at: int(0, 40) / 2 })],
    [2, () => cmd('guide.delete', { id: (s.doc.guides || []).length && chance(0.95) ? pick(s.doc.guides).id : 'gd9999' })],
    [1, () => cmd('guide.clear', {})],
    [2, () => cmd('guide.fromObjects', withIds())],
    [2, () => cmd('doc.setOrigin', { origin: chance(0.25) ? null : pt() })],
    [4, () => ({ kind: 'undo' })],
    [2, () => ({ kind: 'redo' })],
    [4, () => {
      const chosen = Array.from({ length: int(0, 4) }, anyId);
      const anchors = {};
      const it = somePath();
      if (it && chance(0.5)) {
        chosen.push(it.id);
        anchors[it.id] = [[0, 0], [0, 1], [0, int(0, 4)]];
      }
      return { kind: 'select', sel: { items: chosen, anchors } };
    }],
  ];
  let x = rnd() * ops.reduce((sum, [w]) => sum + w, 0);
  for (const [w, make] of ops) {
    x -= w;
    if (x < 0) return make();
  }
  return ops[0][1]();
}

/** Throws unless the session is in a state a user could be in: valid document, no empty group, a selection and an active layer that exist. */
function assertHealthy(s, what) {
  const problems = validateDoc(s.doc);
  assert.deepEqual(problems, [], `${what}: the document is invalid`);
  noEmptyGroups(s.doc);
  for (const id of s.selection.items) assert.ok(findItem(s.doc, id), `${what}: the selected ${id} exists`);
  for (const [id, list] of Object.entries(s.selection.anchors)) {
    const f = findItem(s.doc, id);
    assert.ok(f && f.item.type === 'path', `${what}: anchors are only selected on paths that exist (${id})`);
    for (const [si, a] of list) assert.ok(f.item.subpaths[si] && a >= 0 && a < P.anchorCount(f.item.subpaths[si]), `${what}: selected anchor ${si}/${a} of ${id} exists`);
  }
  assert.ok(s.doc.layers.some((l) => l.id === s.activeLayer), `${what}: the active layer exists`);
}

test('a long random run: every command gives a valid document or a plain refusal that changes nothing; undo walks back to the start; replaying the journal gives the same document', () => {
  const tally = { ok: 0, noop: 0, refused: 0, undo: 0, redo: 0, select: 0 };
  const seen = new Set();
  for (let seed = 1; seed <= 30; seed++) {
    const rnd = prng(seed * 7919);
    const s = fresh(150, 150);
    const start = s.doc;
    for (let n = 0; n < 120; n++) {
      const op = randomOp(rnd, s);
      const what = `seed ${seed} step ${n} ${op.kind === 'cmd' ? `${op.id} ${JSON.stringify(op.params)}` : op.kind}`;
      const doc = s.doc;
      const sel = s.selection;
      const act = s.activeLayer;
      const count = s.journal.length;
      if (op.kind === 'undo' || op.kind === 'redo') {
        const could = op.kind === 'undo' ? s.canUndo() : s.canRedo();
        assert.equal(op.kind === 'undo' ? s.undo() : s.redo(), could, what);
        tally[op.kind]++;
      } else if (op.kind === 'select') {
        s.setSelection(op.sel);
        assert.equal(s.doc, doc, what);
        tally.select++;
      } else {
        const r = s.execute(op.id, op.params);
        assert.equal(r.internal, undefined, `${what}: ${r.error}`);
        if (!r.ok) {
          assert.equal(typeof r.error, 'string', what);
          assert.ok(r.error.length > 5 && !/undefined|\[object|NaN/.test(r.error.replace(/the id "undefined"/, '')), `${what}: the refusal is in plain words: ${r.error}`);
          assert.equal(s.doc, doc, `${what}: a refused command leaves the document alone`);
          assert.equal(s.selection, sel, `${what}: ... and the selection`);
          assert.equal(s.activeLayer, act, `${what}: ... and the active layer`);
          assert.equal(s.journal.length, count, `${what}: ... and the history`);
          tally.refused++;
        } else if (r.changed) {
          assert.notEqual(s.doc, doc, what);
          assert.equal(s.journal.length, count + 1, what);
          seen.add(op.id);
          tally.ok++;
        } else {
          assert.equal(s.doc, doc, `${what}: no change, no new document`);
          assert.equal(s.journal.length, count, what);
          tally.noop++;
        }
      }
      assertHealthy(s, what);
    }
    // everything redone, then the same document comes out of the journal, and undo / redo go the whole way
    while (s.redo());
    const end = s.doc;
    const replayed = replayJournal(start, s.journal);
    assert.deepEqual(replayed.doc, end, `seed ${seed}: replaying the journal gives the same document`);
    let back = 0;
    while (s.undo()) back++;
    assert.equal(s.doc, start, `seed ${seed}: undo all the way gives back the very first document`);
    assert.equal(s.canUndo(), false);
    assert.equal(s.dirty, false);
    let forth = 0;
    while (s.redo()) forth++;
    assert.equal(forth, back);
    assert.equal(s.doc, end, `seed ${seed}: redo all the way gives back the last document`);
    assertHealthy(s, `seed ${seed} at the end`);
  }
  const total = tally.ok + tally.noop + tally.refused;
  assert.ok(tally.ok > total * 0.35, `the random commands mostly do something (${JSON.stringify(tally)})`);
  assert.ok(tally.refused > 0 && tally.undo > 0 && tally.redo > 0 && tally.select > 0, JSON.stringify(tally));
  for (const c of listCommands()) {
    if (OTHER_PEOPLES_COMMANDS.test(c.id) || PEN_PASS1_COMMANDS.test(c.id) || PASS2_TRANSFORM_COMMANDS.test(c.id) || PASS2_INGROUP_COMMANDS.test(c.id) || PASS2_BUILDER_COMMANDS.test(c.id)) continue;
    assert.ok(seen.has(c.id), `${c.id} changed the document at least once in the random run (${[...seen].sort().join(' ')})`);
  }
});

test('object.transformEach: every object turns about its own reference point; one undo step; copy; random list; refusals', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 4, 2), rect(10, 0, 2, 2));
  const centre = (id) => { const bb = itemBounds(get(s, id)); return [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2]; };
  steps(s, 'object.transformEach', { ids: [a, b], rotate: Math.PI / 2 });
  nearPt(centre(a), [2, 1], 1e-9);
  nearPt(centre(b), [11, 1], 1e-9);
  const ba = itemBounds(get(s, a));
  near(ba[2] - ba[0], 2, 1e-9);
  near(ba[3] - ba[1], 4, 1e-9);
  // scale about each one's own bottom-left corner, then move
  const s2 = fresh();
  const [c, d] = addAll(s2, rect(0, 0, 4, 2), rect(10, 5, 2, 2));
  run(s2, 'object.transformEach', { ids: [c, d], scale: [2, 0.5], move: [1, 1], ref: 'bl' });
  assert.deepEqual(itemBounds(get(s2, c)).map((v) => Math.round(v * 1e9) / 1e9), [1, 1, 9, 2]);
  assert.deepEqual(itemBounds(get(s2, d)).map((v) => Math.round(v * 1e9) / 1e9), [11, 6, 15, 7]);
  // reflect X swaps left and right inside its own box (a box stays where it is)
  const s3 = fresh();
  const [e] = addAll(s3, poly([[0, 0], [4, 0], [0, 2]]));
  run(s3, 'object.transformEach', { ids: [e], reflectX: true });
  assert.deepEqual(itemBounds(get(s3, e)).map((v) => Math.round(v * 1e9) / 1e9), [0, 0, 4, 2]);
  nearPt(get(s3, e).subpaths[0].start, [4, 0], 1e-9);
  // copy: the copies are selected, the originals stay
  const r = steps(s3, 'object.transformEach', { ids: [e], move: [10, 0], copy: true });
  assert.equal(r.selection.items.length, 1);
  assert.notEqual(r.selection.items[0], e);
  assert.deepEqual(itemBounds(get(s3, e)).map((v) => Math.round(v * 1e9) / 1e9), [0, 0, 4, 2]);
  // a random list gives each object its own numbers
  const s4 = fresh();
  const [f, g] = addAll(s4, rect(0, 0, 2, 2), rect(10, 0, 2, 2));
  run(s4, 'object.transformEach', { ids: [f, g], random: [{ move: [1, 0] }, { move: [0, 3] }] });
  assert.deepEqual(itemBounds(get(s4, f)).map((v) => Math.round(v * 1e9) / 1e9), [1, 0, 3, 2]);
  assert.deepEqual(itemBounds(get(s4, g)).map((v) => Math.round(v * 1e9) / 1e9), [10, 3, 12, 5]);
  // nothing to do changes nothing; bad input is refused in words
  const before = s4.journal.length;
  assert.equal(s4.execute('object.transformEach', { ids: [f] }).changed, false);
  assert.equal(s4.journal.length, before);
  refuses(s4, 'object.transformEach', { ids: [f], scale: [0, 1] }, /above zero/);
  refuses(s4, 'object.transformEach', { ids: [f], ref: 'middle' }, /one of/);
  refuses(s4, 'object.transformEach', { ids: [f, g], random: [{}] }, /one entry for each/);
  refuses(s4, 'object.transformEach', { ids: [f], rotate: 'x' }, /must be a number/);
});

test('pass 2 (guides): guide.* and doc.setOrigin run, change the document and undo cleanly', () => {
  const s = fresh();
  const ids = run(s, 'object.add', { items: [rect(1, 1, 3, 2)] }).selection.items;
  run(s, 'guide.add', { axis: 'h', at: 4 });
  run(s, 'guide.add', { axis: 'v', at: 2 });
  const [g1, g2] = s.doc.guides;
  run(s, 'guide.move', { id: g1.id, at: 5 });
  run(s, 'guide.delete', { id: g2.id });
  run(s, 'guide.fromObjects', { ids });
  run(s, 'doc.setOrigin', { origin: [1, 2] });
  run(s, 'guide.clear', {});
  while (s.undo());
  assert.equal(s.doc.guides, undefined);
  assert.equal(s.doc.origin, undefined);
});

test('pass 2 (isolation): object.inGroup puts what the inner command adds into the group, in one undo step with the inner text; refusals', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 2, 2), rect(5, 0, 2, 2));
  const g = run(s, 'object.group', { ids: [a, b] }).selection.items[0];
  const steps0 = s.journal.length;
  const added = run(s, 'object.inGroup', { group: g, id: 'object.add', params: { items: [rect(10, 0, 1, 1)], label: 'Draw' } });
  assert.equal(s.journal.length, steps0 + 1, 'one history step');
  assert.equal(s.undoLabel(), 'Draw', 'the inner command\'s own undo text');
  const grp = get(s, g);
  assert.equal(grp.items.length, 3, 'the new path is a member of the group');
  assert.deepEqual(added.selection.items, [grp.items[2].id], 'and it is selected');
  assert.equal(s.doc.layers[0].items.length, 1, 'the layer holds only the group');
  run(s, 'object.inGroup', { group: g, id: 'path.create', params: { start: [20, 20] } });
  assert.equal(get(s, g).items.length, 4, 'path.create too');
  s.undo();
  s.undo();
  assert.equal(get(s, g).items.length, 2, 'undo takes both back');
  // a command that adds nothing at the top level changes nothing else: the move stays where it was
  run(s, 'object.inGroup', { group: g, id: 'object.move', params: { ids: [a], dx: 1, dy: 0 } });
  assert.equal(get(s, g).items.length, 2);
  refuses(s, 'object.inGroup', { group: 'nope', id: 'object.add', params: { items: [rect(0, 0, 1, 1)] } }, /no group/);
  refuses(s, 'object.inGroup', { group: a, id: 'object.add', params: { items: [rect(0, 0, 1, 1)] } }, /no group/);
  refuses(s, 'object.inGroup', { group: g, id: 'no.such', params: {} }, /no command/);
  refuses(s, 'object.inGroup', { group: g, id: 'object.inGroup', params: {} }, /twice/);
  run(s, 'object.setProps', { ids: [g], locked: true });
  refuses(s, 'object.inGroup', { group: g, id: 'object.add', params: { items: [rect(0, 0, 1, 1)] } }, /locked/);
  run(s, 'object.unlockAll', {});
  run(s, 'object.setProps', { ids: [g], hidden: true });
  refuses(s, 'object.inGroup', { group: g, id: 'object.add', params: { items: [rect(0, 0, 1, 1)] } }, /hidden/);
  assert.deepEqual(validateDoc(s.doc), []);
});

test('pass 2 (builder): the Shape Builder, Outline Stroke, Expand and the fill rule each run once and are one undo step', () => {
  const s = fresh();
  const [a, b] = addAll(s, rect(0, 0, 4, 4), rect(2, 2, 4, 4));
  run(s, 'path.shapeBuilder', { ids: [a, b], mode: 'merge', path: [[3, 3]] });
  assert.equal(s.undoLabel(), 'Shape builder');
  s.undo();
  const [c] = addAll(s, makePath([P.polylineSubpath([[10, 10], [14, 10]], false)], { fill: null, stroke: { color: '#000000', width: 1 } }));
  run(s, 'path.outlineStroke', { ids: [c] });
  assert.equal(s.undoLabel(), 'Outline stroke');
  s.undo();
  const [d] = run(s, 'object.expand', { ids: [c], object: false, stroke: true }).selection.items;
  assert.equal(s.undoLabel(), 'Expand');
  run(s, 'path.setFillRule', { ids: [d], fillRule: 'evenodd' });
  assert.equal(s.undoLabel(), 'Even-odd fill rule');
  assert.deepEqual(validateDoc(s.doc), []);
});

test('coverage: every command in the registry (but the two path operations built elsewhere) was run successfully by the tests above', () => {
  for (const c of listCommands()) {
    if (OTHER_PEOPLES_COMMANDS.test(c.id)) continue;
    assert.ok(EXECUTED.has(c.id), `${c.id} was run by a test`);
  }
  assert.ok(EXECUTED.size >= 37, `${EXECUTED.size} commands were run`);
});
