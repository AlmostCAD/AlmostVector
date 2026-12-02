// src/app/render.js: drawing a document on a Canvas2D context. renderDoc is also what a PNG export will use, so it is tested here against a
// context that only remembers what it was asked to do: what is drawn, in which order, in which colours, and what is left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPath, pathOf, boxOf, renderDoc, strokeOutline, addOutline, anchorPoints } from '../src/app/render.js';
import { near } from './helpers.mjs';

/** A Path2D that writes down what it was told. */
class RecPath {
  constructor() { this.ops = []; }
  moveTo(...a) { this.ops.push(['moveTo', ...a]); }
  lineTo(...a) { this.ops.push(['lineTo', ...a]); }
  bezierCurveTo(...a) { this.ops.push(['bezierCurveTo', ...a]); }
  arc(...a) { this.ops.push(['arc', ...a]); }
  closePath() { this.ops.push(['closePath']); }
  addPath(p) { this.ops.push(['addPath', p]); }
}
globalThis.Path2D = RecPath; // renderDoc builds its paths with the Path2D of the page

/** A canvas context that remembers every call, with the state it had at that moment. */
function recorder() {
  const state = {};
  const calls = [];
  const ctx = new Proxy({}, {
    get(_, name) {
      if (name === 'calls') return calls;
      if (name === 'state') return state;
      if (typeof name === 'string' && name in state) return state[name];
      return (...args) => { calls.push({ op: String(name), args, at: { ...state } }); };
    },
    set(_, name, value) { state[name] = value; return true; },
  });
  return ctx;
}
const drawn = (ctx) => ctx.calls.filter((c) => c.op === 'fill' || c.op === 'stroke');

const FILL = (color, extra = {}) => ({ color, opacity: 1, ...extra });
const STROKE = (color, extra = {}) => ({ color, width: 0.1, opacity: 1, cap: 'butt', join: 'miter', miter: 4, dash: [], ...extra });
const style = (fill, stroke = null, opacity = 1) => ({ fill, stroke, opacity });
const square = (x) => [{ closed: true, start: [x, 0], segs: [{ k: 'L', p: [x + 1, 0] }, { k: 'L', p: [x + 1, 1] }, { k: 'L', p: [x, 1] }, { k: 'L', p: [x, 0] }] }];
const path = (id, subpaths, st, extra = {}) => ({ id, type: 'path', name: '', hidden: false, locked: false, subpaths, fillRule: 'nonzero', style: st, ...extra });
const group = (id, items, extra = {}) => ({ id, type: 'group', name: '', hidden: false, locked: false, items, ...extra });
const layer = (id, items, extra = {}) => ({ id, name: id, color: '#4a90e2', visible: true, locked: false, items, ...extra });
const docOf = (...layers) => ({ layers });
const T = [72, 0, 0, -72, 100, 500];

// ───────────────────────────── the path ─────────────────────────────

test('buildPath: a closed polygon is a moveTo, the lines, and closePath', () => {
  const p = buildPath(square(2), RecPath);
  assert.deepEqual(p.ops, [['moveTo', 2, 0], ['lineTo', 3, 0], ['lineTo', 3, 1], ['lineTo', 2, 1], ['lineTo', 2, 0], ['closePath']]);
});

test('buildPath: curves keep both handles, an open path is not closed, every subpath starts with its own moveTo', () => {
  const p = buildPath([
    { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 2], c2: [3, 2], p: [4, 0] }, { k: 'L', p: [5, 5] }] },
    { closed: true, start: [10, 10], segs: [{ k: 'L', p: [11, 10] }, { k: 'L', p: [10, 10] }] },
  ], RecPath);
  assert.deepEqual(p.ops, [['moveTo', 0, 0], ['bezierCurveTo', 1, 2, 3, 2, 4, 0], ['lineTo', 5, 5], ['moveTo', 10, 10], ['lineTo', 11, 10], ['lineTo', 10, 10], ['closePath']]);
  assert.deepEqual(buildPath([], RecPath).ops, []);
});

test('buildPath: an arc is drawn on its true centre and radius, counter-clockwise for a positive bulge (Y up)', () => {
  const q = Math.tan(Math.PI / 8); // a quarter turn
  const ccw = buildPath([{ closed: false, start: [1, 0], segs: [{ k: 'A', p: [0, 1], b: q }] }], RecPath).ops;
  assert.deepEqual(ccw[0], ['moveTo', 1, 0]);
  assert.equal(ccw[1][0], 'arc');
  near(ccw[1][1], 0); near(ccw[1][2], 0); near(ccw[1][3], 1);
  near(ccw[1][4], 0); near(ccw[1][5], Math.PI / 2);
  assert.equal(ccw[1][6], false, 'anticlockwise = false: the transform has already flipped Y');
  const cw = buildPath([{ closed: false, start: [0, 1], segs: [{ k: 'A', p: [1, 0], b: -q }] }], RecPath).ops;
  near(cw[1][4], Math.PI / 2); near(cw[1][5], 0);
  assert.equal(cw[1][6], true);
});

test('buildPath: an arc that has no circle (both ends on one point) is drawn as the line it is, never NaN', () => {
  const ops = buildPath([{ closed: false, start: [3, 3], segs: [{ k: 'A', p: [3, 3], b: 0.5 }] }], RecPath).ops;
  assert.deepEqual(ops, [['moveTo', 3, 3], ['lineTo', 3, 3]]);
});

test('pathOf: one Path2D per subpaths array (an unchanged item keeps it), a changed item gets its own', () => {
  const sp = square(0);
  assert.equal(pathOf(sp), pathOf(sp));
  assert.notEqual(pathOf(sp), pathOf(square(0)));
  assert.ok(pathOf(sp) instanceof RecPath);
});

// ───────────────────────────── the picture ─────────────────────────────

test('renderDoc: the transform is set first, and the context is left as it was found (state saved and restored, opacity back to 1)', () => {
  const ctx = recorder();
  renderDoc(ctx, docOf(layer('L1', [path('a', square(0), style(FILL('#111111'), null, 0.5))])), { transform: T });
  assert.deepEqual(ctx.calls[0], { op: 'setTransform', args: T, at: {} });
  const ops = ctx.calls.map((c) => c.op);
  assert.equal(ops.filter((o) => o === 'save').length, ops.filter((o) => o === 'restore').length);
  assert.ok(ops.indexOf('save') < ops.indexOf('fill') && ops.indexOf('fill') < ops.indexOf('restore'));
  assert.equal(ctx.state.globalAlpha, 1);
  const none = recorder();
  renderDoc(none, docOf(layer('L1', [])));
  assert.ok(!none.calls.some((c) => c.op === 'setTransform'), 'no transform given, none set');
});

test('renderDoc: fills with the colour, the opacity of the object times the opacity of the fill, and the fill rule', () => {
  const ctx = recorder();
  const doc = docOf(layer('L1', [
    path('a', square(0), style(FILL('#aa0000', { opacity: 0.5 }), null, 0.5)),
    path('b', square(2), style(FILL('#00bb00'), null), { fillRule: 'evenodd' }),
  ]));
  renderDoc(ctx, doc, { transform: T });
  const [a, b] = drawn(ctx);
  assert.equal(a.op, 'fill');
  assert.deepEqual([a.at.fillStyle, a.at.globalAlpha, a.args[1]], ['#aa0000', 0.25, 'nonzero']);
  assert.deepEqual([b.at.fillStyle, b.at.globalAlpha, b.args[1]], ['#00bb00', 1, 'evenodd']);
  assert.ok(a.args[0] instanceof RecPath);
});

test('renderDoc: strokes with colour, width, cap, join, miter limit and dashes; a stroke thinner than a pixel is still one pixel', () => {
  const ctx = recorder();
  const doc = docOf(layer('L1', [
    path('a', square(0), style(null, STROKE('#0000ff', { width: 0.25, cap: 'round', join: 'bevel', miter: 7, dash: [0.1, 0.05], opacity: 0.5 }), 0.5)),
    path('b', square(2), style(null, STROKE('#ff00ff', { width: 0.0001 }))),
  ]));
  renderDoc(ctx, doc, { transform: T, pxPerIn: 72 });
  const [a, b] = drawn(ctx);
  assert.equal(a.op, 'stroke');
  assert.deepEqual(
    [a.at.strokeStyle, a.at.lineWidth, a.at.lineCap, a.at.lineJoin, a.at.miterLimit, a.at.globalAlpha],
    ['#0000ff', 0.25, 'round', 'bevel', 7, 0.25],
  );
  const dashA = ctx.calls.filter((c) => c.op === 'setLineDash');
  assert.deepEqual(dashA[0].args, [[0.1, 0.05]]);
  assert.deepEqual(dashA[1].args, [[]], 'no dashes means a solid line, not the dashes of the stroke before');
  near(b.at.lineWidth, 1 / 72, 1e-12);
});

test('renderDoc: fill first, then the stroke over it', () => {
  const ctx = recorder();
  renderDoc(ctx, docOf(layer('L1', [path('a', square(0), style(FILL('#ff0000'), STROKE('#000000')))])), { transform: T });
  assert.deepEqual(drawn(ctx).map((c) => c.op), ['fill', 'stroke']);
});

test('renderDoc: layers from the bottom one up, the items of a layer in the order they were made', () => {
  const ctx = recorder();
  const doc = docOf(
    layer('L1', [path('a', square(0), style(FILL('#010101'))), path('b', square(1), style(FILL('#020202')))]),
    layer('L2', [path('c', square(2), style(FILL('#030303')))]),
  );
  renderDoc(ctx, doc, { transform: T });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#010101', '#020202', '#030303']);
});

test('renderDoc: a hidden layer, a hidden object and an id on the hide list are not drawn; a locked layer is', () => {
  const ctx = recorder();
  const doc = docOf(
    layer('L1', [path('a', square(0), style(FILL('#010101'))), path('b', square(1), style(FILL('#020202')), { hidden: true }), path('c', square(2), style(FILL('#030303')))]),
    layer('L2', [path('d', square(3), style(FILL('#040404')))], { visible: false }),
    layer('L3', [path('e', square(4), style(FILL('#050505')))], { locked: true }),
  );
  renderDoc(ctx, doc, { transform: T, hide: new Set(['c']) });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#010101', '#050505']);
});

test('renderDoc: a group draws what is in it, in order; a hidden object inside is left out, and so is a hidden group', () => {
  const ctx = recorder();
  const doc = docOf(layer('L1', [
    group('g1', [path('a', square(0), style(FILL('#010101'))), path('b', square(1), style(FILL('#020202')), { hidden: true }), group('g2', [path('c', square(2), style(FILL('#030303')))])]),
    group('g3', [path('d', square(3), style(FILL('#040404')))], { hidden: true }),
    path('e', square(4), style(FILL('#050505'))),
  ]));
  renderDoc(ctx, doc, { transform: T });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#010101', '#030303', '#050505']);
  const ctx2 = recorder();
  renderDoc(ctx2, doc, { transform: T, hide: new Set(['g2']) });
  assert.deepEqual(drawn(ctx2).map((c) => c.at.fillStyle), ['#010101', '#050505'], 'hiding a group id hides what is in it');
});

test('renderDoc: replace draws another item where the one with that id is (a drag in progress) and the drawing itself is not touched', () => {
  const ctx = recorder();
  const a = path('a', square(0), style(FILL('#010101')));
  const doc = docOf(layer('L1', [a, path('b', square(1), style(FILL('#020202'))), group('g', [path('c', square(2), style(FILL('#030303')))])]));
  const moved = path('a', square(7), style(FILL('#0a0a0a')));
  const movedC = path('c', square(8), style(FILL('#0c0c0c')));
  const frozen = JSON.stringify(doc);
  renderDoc(ctx, doc, { transform: T, replace: new Map([['a', moved], ['c', movedC]]) });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#0a0a0a', '#020202', '#0c0c0c'], 'in the place of the originals');
  assert.deepEqual(drawn(ctx)[0].args[0].ops[0], ['moveTo', 7, 0], 'at the new place');
  assert.equal(JSON.stringify(doc), frozen);
});

test('renderDoc: extra items (the copies of an Alt-drag) are drawn last, on top of everything', () => {
  const ctx = recorder();
  const l1 = layer('L1', [path('a', square(0), style(FILL('#010101')))]);
  const l2 = layer('L2', [path('b', square(1), style(FILL('#020202')))], { color: '#ff0000' });
  renderDoc(ctx, docOf(l1, l2), { transform: T, extra: [{ item: path('x', square(5), style(FILL('#0e0e0e'))), layer: l1 }, { item: path('y', square(6), style(FILL('#0f0f0f'))), layer: l2 }] });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#010101', '#020202', '#0e0e0e', '#0f0f0f']);
});

test('renderDoc, Outline view: every path as a one-pixel line in its layer\'s colour, no fills, solid, full strength', () => {
  const ctx = recorder();
  const doc = docOf(
    layer('L1', [path('a', square(0), style(FILL('#ff0000', { opacity: 0.3 }), STROKE('#00ff00', { width: 0.5, cap: 'round', join: 'round', dash: [0.2, 0.2], opacity: 0.2 }), 0.4))], { color: '#4a90e2' }),
    layer('L2', [group('g', [path('b', square(2), style(FILL('#0000ff'))), path('h', square(3), style(FILL('#0000ff')), { hidden: true })])], { color: '#e2904a' }),
  );
  renderDoc(ctx, doc, { transform: T, outline: true, pxPerIn: 36 });
  const calls = drawn(ctx);
  assert.deepEqual(calls.map((c) => c.op), ['stroke', 'stroke'], 'no fills, hidden objects still hidden');
  assert.deepEqual(calls.map((c) => c.at.strokeStyle), ['#4a90e2', '#e2904a']);
  for (const c of calls) {
    near(c.at.lineWidth, 1 / 36, 1e-12);
    assert.deepEqual([c.at.lineCap, c.at.lineJoin, c.at.globalAlpha], ['butt', 'miter', 1]);
  }
  assert.ok(ctx.calls.filter((c) => c.op === 'setLineDash').every((c) => c.args[0].length === 0));
});

test('renderDoc: a document with nothing in it, or no layers, draws nothing and does not fail', () => {
  const ctx = recorder();
  renderDoc(ctx, docOf(), { transform: T });
  renderDoc(ctx, docOf(layer('L1', [])), { transform: T });
  assert.deepEqual(drawn(ctx), []);
});

// ───────────────────────────── what is out of sight is not drawn ─────────────────────────────

const boxNear = (box, want, eps = 1e-9) => {
  assert.ok(box && box.length === 4, `a box, got ${box}`);
  box.forEach((v, i) => near(v, want[i], eps));
};

test('boxOf: holds the end points, the control points of curves and the whole circle of an arc; two subpaths make one box', () => {
  assert.deepEqual(boxOf(square(2)), [2, 0, 3, 1]);
  assert.deepEqual(boxOf([{ closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 5], c2: [3, -4], p: [4, 0] }] }]), [0, -4, 4, 5], 'a curve never leaves its control points');
  const q = Math.tan(Math.PI / 8); // a quarter turn about the origin, from (1, 0) to (0, 1)
  boxNear(boxOf([{ closed: false, start: [1, 0], segs: [{ k: 'A', p: [0, 1], b: q }] }]), [-1, -1, 1, 1]);
  assert.deepEqual(boxOf([...square(0), ...square(10)]), [0, 0, 11, 1]);
});

test('boxOf: an arc with no circle counts as its end points, a path with nothing in it has no box, and the box is kept per array', () => {
  assert.deepEqual(boxOf([{ closed: false, start: [3, 3], segs: [{ k: 'A', p: [3, 3], b: 0.5 }] }]), [3, 3, 3, 3]);
  assert.equal(boxOf([]), null);
  const sp = square(4);
  assert.equal(boxOf(sp), boxOf(sp), 'one box for one array');
  assert.notEqual(boxOf(sp), boxOf(square(4)));
});

test('renderDoc, clip: a path wholly outside the visible part is not drawn; one inside, one that crosses its edge and one that covers it all are', () => {
  const ctx = recorder();
  const doc = docOf(layer('L1', [
    path('in', square(0), style(FILL('#010101'))),
    path('far', square(5), style(FILL('#020202'))),
    path('edge', square(2), style(FILL('#030303'))), // 2..3 across the right edge at 2.5
    path('left', square(-3), style(FILL('#040404'))),
    path('big', [{ closed: true, start: [-9, -9], segs: [{ k: 'L', p: [9, -9] }, { k: 'L', p: [9, 9] }, { k: 'L', p: [-9, 9] }, { k: 'L', p: [-9, -9] }] }], style(FILL('#050505'))),
    path('above', [{ closed: true, start: [0, 4], segs: [{ k: 'L', p: [1, 4] }, { k: 'L', p: [1, 5] }, { k: 'L', p: [0, 5] }, { k: 'L', p: [0, 4] }] }], style(FILL('#060606'))),
  ]));
  renderDoc(ctx, doc, { transform: T, clip: [-1, -1, 2.5, 2] });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#010101', '#030303', '#050505']);
  const all = recorder();
  renderDoc(all, doc, { transform: T });
  assert.equal(drawn(all).length, 6, 'with no clip every path is drawn, as before');
});

test('renderDoc, clip: a stroke reaches past its path, so a thick line just outside the visible part still shows', () => {
  const doc = docOf(layer('L1', [
    path('thick', square(5), style(null, STROKE('#0a0a0a', { width: 0.5 }))), // left edge at 5, the visible part ends at 4.8: half the width is 0.25
    path('fill', square(5), style(FILL('#0b0b0b'))), // the same shape with no stroke has nothing that reaches
    path('thin', square(9), style(null, STROKE('#0c0c0c', { width: 0.01 }))), // far away: still left out
  ]));
  const ctx = recorder();
  renderDoc(ctx, doc, { transform: T, clip: [0, 0, 4.8, 1] });
  assert.deepEqual(drawn(ctx).map((c) => c.at.strokeStyle || c.at.fillStyle), ['#0a0a0a']);
});

test('renderDoc, clip: a group is judged object by object, and Outline view leaves out what is out of sight too', () => {
  const doc = docOf(layer('L1', [
    group('g', [path('a', square(0), style(FILL('#010101'))), path('b', square(8), style(FILL('#020202')))]),
    path('c', square(9), style(FILL('#030303'))),
  ], { color: '#4a90e2' }));
  const ctx = recorder();
  renderDoc(ctx, doc, { transform: T, clip: [-1, -1, 3, 3] });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#010101']);
  const out = recorder();
  renderDoc(out, doc, { transform: T, outline: true, pxPerIn: 72, clip: [-1, -1, 3, 3] });
  assert.equal(drawn(out).length, 1);
  const edge = recorder(); // a hairline reaches a little too: a path 0.01 beyond the edge is kept (the reach is ten hairlines)
  renderDoc(edge, docOf(layer('L1', [path('d', square(3.01), style(FILL('#040404')))], { color: '#e2904a' })), { transform: T, outline: true, pxPerIn: 72, clip: [-1, -1, 3, 3] });
  assert.equal(drawn(edge).length, 1);
});

test('renderDoc, clip: what a drag shows and the copies of an Alt-drag are judged where they are drawn, not where they came from', () => {
  const doc = docOf(layer('L1', [path('a', square(0), style(FILL('#010101'))), path('b', square(1), style(FILL('#020202')))]));
  const ctx = recorder();
  renderDoc(ctx, doc, { transform: T, clip: [-1, -1, 3, 3], replace: new Map([['a', path('a', square(50), style(FILL('#0a0a0a')))], ['b', path('b', square(2), style(FILL('#0b0b0b')))]]) });
  assert.deepEqual(drawn(ctx).map((c) => c.at.fillStyle), ['#0b0b0b'], 'a dragged far away is out of sight, a dragged nearer is in');
  const l1 = doc.layers[0];
  const ex = recorder();
  renderDoc(ex, docOf(layer('L2', [])), { transform: T, clip: [-1, -1, 3, 3], extra: [{ item: path('x', square(1), style(FILL('#0e0e0e'))), layer: l1 }, { item: path('y', square(40), style(FILL('#0f0f0f'))), layer: l1 }] });
  assert.deepEqual(drawn(ex).map((c) => c.at.fillStyle), ['#0e0e0e']);
});

test('renderDoc, clip: a path with nothing in it is not drawn, and a flat or single-point path in sight still is', () => {
  const ctx = recorder();
  renderDoc(ctx, docOf(layer('L1', [
    path('none', [], style(FILL('#010101'))),
    path('dot', [{ closed: false, start: [1, 1], segs: [{ k: 'L', p: [1, 1] }] }], style(null, STROKE('#020202', { cap: 'round' }))),
    path('flat', [{ closed: false, start: [0, 1], segs: [{ k: 'L', p: [2, 1] }] }], style(null, STROKE('#030303'))),
  ])), { transform: T, clip: [0, 0, 3, 3] });
  assert.deepEqual(drawn(ctx).map((c) => c.at.strokeStyle), ['#020202', '#030303']);
});

test('strokeOutline, addOutline and anchorPoints with a clip: a path wholly outside it, its reach included, is left out', () => {
  const clip = [-1, -1, 3, 3];
  const inside = path('i', square(0), style(FILL('#010101')));
  const outside = path('o', square(9), style(FILL('#020202')));
  const grazing = path('g', square(3.05), style(FILL('#030303'))); // 0.05 past the edge: a line a tenth of an inch wide would show
  const hidden = path('h', square(1), style(FILL('#040404')), { hidden: true });
  const set = group('set', [inside, outside, grazing, hidden]);

  const ctx = recorder();
  for (const it of [inside, outside, grazing]) strokeOutline(ctx, it, clip, 0.1);
  assert.deepEqual(ctx.calls.filter((c) => c.op === 'stroke').map((c) => c.args[0]), [pathOf(inside.subpaths), pathOf(grazing.subpaths)]);
  const all = recorder();
  strokeOutline(all, set, clip, 0.1);
  assert.deepEqual(all.calls.filter((c) => c.op === 'stroke').length, 2, 'a group is taken path by path, and a hidden one is left out');
  const every = recorder();
  strokeOutline(every, set);
  assert.equal(every.calls.filter((c) => c.op === 'stroke').length, 3, 'with no clip every path of a group that is not hidden');

  const target = new RecPath();
  addOutline(target, set, clip, 0.1);
  assert.deepEqual(target.ops, [['addPath', pathOf(inside.subpaths)], ['addPath', pathOf(grazing.subpaths)]], 'one path in, one path grazing it, none outside, none hidden');
  const whole = new RecPath();
  addOutline(whole, set);
  assert.equal(whole.ops.length, 3);

  assert.deepEqual(anchorPoints(set, clip, 0.1).length, 8, 'the corners of the two paths that count (a closed square lists four)');
  assert.equal(anchorPoints(set).length, 12);
  assert.deepEqual(anchorPoints(outside, clip, 0.1), []);
});

// ───────────────────────────── selection and hover ─────────────────────────────

test('strokeOutline strokes the outline of a path, or of every path in a group that is not hidden', () => {
  const ctx = recorder();
  strokeOutline(ctx, path('a', square(0), style(FILL('#010101'))));
  assert.equal(ctx.calls.filter((c) => c.op === 'stroke').length, 1);
  const ctx2 = recorder();
  strokeOutline(ctx2, group('g', [path('a', square(0), style(null)), path('b', square(1), style(null), { hidden: true }), group('h', [path('c', square(2), style(null))])]));
  const strokes = ctx2.calls.filter((c) => c.op === 'stroke');
  assert.equal(strokes.length, 2);
  assert.deepEqual(strokes.map((c) => c.args[0].ops[0]), [['moveTo', 0, 0], ['moveTo', 2, 0]]);
});

test('anchorPoints: the corners of a path (a closed shape\'s start is listed once), of a group, of a compound path', () => {
  assert.deepEqual(anchorPoints(path('a', square(0), style(null))), [[0, 0], [1, 0], [1, 1], [0, 1]]);
  const open = path('o', [{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [2, 0] }, { k: 'C', c1: [3, 1], c2: [4, 1], p: [5, 0] }] }], style(null));
  assert.deepEqual(anchorPoints(open), [[0, 0], [2, 0], [5, 0]]);
  assert.deepEqual(anchorPoints(path('c', [...square(0), ...square(5)], style(null))), [[0, 0], [1, 0], [1, 1], [0, 1], [5, 0], [6, 0], [6, 1], [5, 1]]);
  const g = group('g', [path('a', square(0), style(null)), path('b', square(9), style(null), { hidden: true }), path('o', open.subpaths, style(null))]);
  assert.deepEqual(anchorPoints(g), [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0], [2, 0], [5, 0]]);
  assert.deepEqual(anchorPoints(path('e', [], style(null))), []);
});
