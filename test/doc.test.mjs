import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDoc,
  newId,
  makePath,
  makeShapePath,
  makeGroup,
  makeLayer,
  cloneJson,
  cloneItem,
  findItem,
  findLayer,
  findArtboard,
  walkItems,
  topLevelIds,
  effectiveFlags,
  itemBounds,
  visualBounds,
  transformItem,
  validateDoc,
  subpathProblems,
  LAYER_COLORS,
  DOC_FORMAT,
  DOC_VERSION,
} from '../src/core/doc/model.js';
import {
  DEFAULT_STYLE,
  DEFAULT_FILL,
  DEFAULT_STROKE,
  DEFAULT_STROKE_WIDTH,
  CAPS,
  JOINS,
  normalizeStyle,
  applyStylePatch,
  stylePatchProblem,
  styleProblem,
  scaleStyle,
} from '../src/core/doc/style.js';
import { shapeSubpaths } from '../src/core/doc/shapes.js';
import * as P from '../src/core/geom/path.js';
import * as S from '../src/core/geom/seg.js';
import * as M from '../src/core/geom/mat.js';
import { prng, rangeOf, near, nearPt, deepFreeze, clone, boxOf } from './helpers.mjs';

const rectPath = (x, y, w, h, style) => makePath([P.polylineSubpath([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true)], style);
const circlePath = (cx, cy, r, style) => makeShapePath({ kind: 'ellipse', cx, cy, rx: r, ry: r, rot: 0 }, style);

/** A small document with ids, layers, a group inside a group: used by several tests. */
function sampleDoc() {
  const doc = createDoc({ w: 20, h: 10 });
  const a = rectPath(0, 0, 4, 2);
  a.id = newId(doc, 'p');
  const b = circlePath(8, 5, 2);
  b.id = newId(doc, 'p');
  const inner = makeGroup([]);
  inner.id = newId(doc, 'g');
  const c = rectPath(12, 1, 3, 3);
  c.id = newId(doc, 'p');
  inner.items.push(c);
  const outer = makeGroup([]);
  outer.id = newId(doc, 'g');
  const d = rectPath(16, 6, 2, 2);
  d.id = newId(doc, 'p');
  outer.items.push(inner, d);
  doc.layers[0].items.push(a, b);
  const l2 = makeLayer('Layer 2', LAYER_COLORS[1]);
  l2.id = newId(doc, 'L');
  l2.items.push(outer);
  doc.layers.push(l2);
  return { doc, a, b, c, d, inner, outer, l2 };
}

test('model: createDoc makes one artboard at the origin and one empty layer', () => {
  const doc = createDoc();
  assert.deepEqual(doc, {
    format: 'jdvector',
    version: 1,
    nextId: 2,
    artboards: [{ id: 'ab1', name: 'Artboard 1', x: 0, y: 0, w: 11, h: 8.5 }],
    layers: [{ id: 'L1', name: 'Layer 1', color: '#4a90e2', visible: true, locked: false, items: [] }],
  });
  assert.equal(DOC_FORMAT, 'jdvector');
  assert.equal(DOC_VERSION, 1);
  const big = createDoc({ w: 48, h: 96, name: '4x8 sheet' });
  assert.deepEqual(big.artboards[0], { id: 'ab1', name: '4x8 sheet', x: 0, y: 0, w: 48, h: 96 });
  assert.deepEqual(validateDoc(doc), []);
  assert.deepEqual(validateDoc(big), []);
  for (const bad of [{ w: 0 }, { h: -1 }, { w: NaN }, { h: Infinity }]) assert.throws(() => createDoc(bad), RangeError);
  assert.notEqual(createDoc(), createDoc());
  assert.equal(LAYER_COLORS[0], '#4a90e2');
});

test('model: newId takes numbers from one counter, so ids never repeat', () => {
  const doc = createDoc();
  assert.equal(newId(doc, 'p'), 'p2');
  assert.equal(newId(doc, 'g'), 'g3');
  assert.equal(newId(doc, 'L'), 'L4');
  assert.equal(newId(doc, 'ab'), 'ab5');
  assert.equal(doc.nextId, 6);
  assert.throws(() => newId({ nextId: 0 }, 'p'), RangeError);
  assert.throws(() => newId({}, 'p'), RangeError);
  assert.throws(() => newId({ nextId: 1.5 }, 'p'), RangeError);
  const ids = new Set();
  for (let i = 0; i < 1000; i++) ids.add(newId(doc, 'p'));
  assert.equal(ids.size, 1000);
});

test('model: makePath / makeShapePath / makeGroup / makeLayer defaults, copies and extras', () => {
  const sp = P.polylineSubpath([[0, 0], [1, 0], [1, 1]], true);
  const p = makePath([sp]);
  assert.deepEqual(p, { id: '', type: 'path', name: '', hidden: false, locked: false, subpaths: [sp], fillRule: 'nonzero', style: DEFAULT_STYLE, shape: null });
  assert.notEqual(p.subpaths[0], sp, 'subpaths are copied');
  assert.notEqual(p.subpaths[0].start, sp.start);
  assert.notEqual(p.style, DEFAULT_STYLE);
  assert.ok(!Object.isFrozen(p.style));
  const e = makePath([sp], { fill: null, stroke: { color: '#f00', width: 0.5 } }, { name: 'tab', fillRule: 'evenodd', locked: true });
  assert.equal(e.name, 'tab');
  assert.equal(e.fillRule, 'evenodd');
  assert.equal(e.locked, true);
  assert.equal(e.style.fill, null);
  assert.equal(e.style.stroke.color, '#ff0000');
  assert.equal(e.style.stroke.width, 0.5);
  assert.deepEqual(makePath(undefined).subpaths, []);
  const sh = { kind: 'rect', cx: 1, cy: 1, w: 2, h: 2, r: 0, rot: 0 };
  const sp2 = makeShapePath(sh);
  assert.deepEqual(sp2.shape, sh);
  assert.notEqual(sp2.shape, sh);
  assert.deepEqual(sp2.subpaths, shapeSubpaths(sh));
  assert.throws(() => makeShapePath({ kind: 'rect', cx: 0, cy: 0, w: 0, h: 1 }), RangeError);
  const kids = [rectPath(0, 0, 1, 1)];
  const g = makeGroup(kids);
  assert.deepEqual(g, { id: '', type: 'group', name: '', hidden: false, locked: false, items: kids });
  assert.notEqual(g.items[0], kids[0]);
  assert.deepEqual(makeGroup().items, []);
  assert.deepEqual(makeLayer('Cuts', '#112233'), { id: '', name: 'Cuts', color: '#112233', visible: true, locked: false, items: [] });
  assert.deepEqual(makeLayer(), { id: '', name: 'Layer', color: '#4a90e2', visible: true, locked: false, items: [] });
});

test('model: findItem, findLayer, findArtboard', () => {
  const { doc, a, c, d, inner, outer, l2 } = sampleDoc();
  let f = findItem(doc, a.id);
  assert.equal(f.item, a);
  assert.equal(f.parent, null);
  assert.equal(f.layer, doc.layers[0]);
  assert.equal(f.index, 0);
  assert.deepEqual(f.chain, []);
  f = findItem(doc, c.id);
  assert.equal(f.item, c);
  assert.equal(f.parent, inner);
  assert.equal(f.layer, l2);
  assert.equal(f.index, 0);
  assert.deepEqual(f.chain, [outer, inner]);
  f = findItem(doc, d.id);
  assert.equal(f.parent, outer);
  assert.equal(f.index, 1);
  assert.deepEqual(f.chain, [outer]);
  f = findItem(doc, outer.id);
  assert.equal(f.parent, null);
  assert.equal(f.layer, l2);
  assert.equal(findItem(doc, 'nope'), null);
  assert.equal(findItem(doc, 'L1'), null, 'layers are not items');
  assert.equal(findLayer(doc, l2.id).layer, l2);
  assert.equal(findLayer(doc, l2.id).index, 1);
  assert.equal(findLayer(doc, 'zz'), null);
  assert.equal(findArtboard(doc, 'ab1').artboard, doc.artboards[0]);
  assert.equal(findArtboard(doc, 'ab1').index, 0);
  assert.equal(findArtboard(doc, 'ab9'), null);
});

test('model: walkItems visits in paint order, a group before its children, with parent and depth; false stops, skip prunes', () => {
  const { doc, a, b, c, d, inner, outer } = sampleDoc();
  const seen = [];
  walkItems(doc, (item, parent, depth, layer) => {
    seen.push([item.id, parent ? parent.id : null, depth, layer.id]);
  });
  assert.deepEqual(seen, [
    [a.id, null, 0, 'L1'],
    [b.id, null, 0, 'L1'],
    [outer.id, null, 0, doc.layers[1].id],
    [inner.id, outer.id, 1, doc.layers[1].id],
    [c.id, inner.id, 2, doc.layers[1].id],
    [d.id, outer.id, 1, doc.layers[1].id],
  ]);
  const stopAt = [];
  walkItems(doc, (item) => {
    stopAt.push(item.id);
    if (item.id === b.id) return false;
    return undefined;
  });
  assert.deepEqual(stopAt, [a.id, b.id]);
  const skipped = [];
  walkItems(doc, (item) => {
    skipped.push(item.id);
    return item.id === inner.id ? 'skip' : undefined;
  });
  assert.deepEqual(skipped, [a.id, b.id, outer.id, inner.id, d.id]);
  let count = 0;
  walkItems(createDoc(), () => count++);
  assert.equal(count, 0);
});

test('model: topLevelIds drops ids under a listed group, unknown ids and repeats, keeping the order', () => {
  const { doc, a, b, c, d, inner, outer } = sampleDoc();
  assert.deepEqual(topLevelIds(doc, [c.id, outer.id, a.id]), [outer.id, a.id]);
  assert.deepEqual(topLevelIds(doc, [d.id, c.id]), [d.id, c.id]);
  assert.deepEqual(topLevelIds(doc, [c.id, inner.id]), [inner.id]);
  assert.deepEqual(topLevelIds(doc, [a.id, a.id, 'nope', b.id]), [a.id, b.id]);
  assert.deepEqual(topLevelIds(doc, []), []);
  assert.deepEqual(topLevelIds(doc, [outer.id, inner.id, c.id, d.id]), [outer.id]);
});

test('model: effectiveFlags follows hidden / locked through groups and layers', () => {
  const { doc, a, c, inner, outer } = sampleDoc();
  assert.deepEqual(effectiveFlags(doc, a.id), { hidden: false, locked: false });
  assert.equal(effectiveFlags(doc, 'nope'), null);
  const d2 = clone(doc);
  d2.layers[1].items[0].items[0].hidden = true; // inner group
  assert.deepEqual(effectiveFlags(d2, c.id), { hidden: true, locked: false });
  d2.layers[1].items[0].locked = true; // outer group
  assert.deepEqual(effectiveFlags(d2, c.id), { hidden: true, locked: true });
  assert.deepEqual(effectiveFlags(d2, inner.id), { hidden: true, locked: true });
  const d3 = clone(doc);
  d3.layers[0].visible = false;
  assert.deepEqual(effectiveFlags(d3, a.id), { hidden: true, locked: false });
  d3.layers[0].locked = true;
  assert.deepEqual(effectiveFlags(d3, a.id), { hidden: true, locked: true });
  assert.deepEqual(effectiveFlags(d3, outer.id), { hidden: false, locked: false });
});

test('model: itemBounds - exact for paths (arcs and cubics), union for groups, hidden children left out, nothing is null', () => {
  const r = rectPath(1, 2, 3, 4);
  assert.deepEqual(itemBounds(r), [1, 2, 4, 6]);
  const c = circlePath(5, 5, 2);
  nearPt(itemBounds(c).slice(0, 2), [3, 3], 1e-12);
  nearPt(itemBounds(c).slice(2), [7, 7], 1e-12);
  const e = makeShapePath({ kind: 'ellipse', cx: 0, cy: 0, rx: 4, ry: 2, rot: 0.5 });
  const dense = [];
  for (const sp of e.subpaths) {
    let p0 = sp.start;
    for (const s of sp.segs) {
      for (let j = 0; j <= 4000; j++) dense.push(S.segPoint(p0, s, j / 4000));
      p0 = s.p;
    }
  }
  const box = boxOf(dense);
  itemBounds(e).forEach((v, i) => near(v, box[i], 1e-6));
  const g = makeGroup([r, c]);
  assert.deepEqual(itemBounds(g), [1, 2, 7, 7]);
  g.items[1].hidden = true;
  assert.deepEqual(itemBounds(g), [1, 2, 4, 6], 'a hidden child does not count');
  g.items[0].hidden = true;
  assert.equal(itemBounds(g), null);
  assert.equal(itemBounds(makeGroup([])), null);
  assert.equal(itemBounds(makePath([])), null);
  // a lone anchor (the Pen's first click)
  assert.deepEqual(itemBounds(makePath([{ closed: false, start: [3, 4], segs: [] }])), [3, 4, 3, 4]);
  // compound path: union of all subpaths
  const comp = makePath([P.polylineSubpath([[0, 0], [1, 0], [1, 1]], true), P.polylineSubpath([[5, 5], [6, 5], [6, 7]], true)]);
  assert.deepEqual(itemBounds(comp), [0, 0, 6, 7]);
  // nested groups
  assert.deepEqual(itemBounds(makeGroup([makeGroup([rectPath(0, 0, 1, 1)]), rectPath(3, 3, 1, 1)])), [0, 0, 4, 4]);
});

test('model: visualBounds adds half the stroke, the miter tip at sharp corners and square caps', () => {
  const w = 0.5;
  const sq = rectPath(0, 0, 4, 4, { fill: null, stroke: { color: '#000000', width: w, join: 'miter', cap: 'butt' } });
  const vb = visualBounds(sq);
  // a square's corners are 90 degrees: miter tip = hw * sqrt(2) along the diagonal, so the box grows by hw on each side
  // (the generous box may grow by up to hw * sqrt(2))
  assert.ok(vb[0] <= -w / 2 + 1e-12 && vb[0] >= -(w / 2) * Math.SQRT2 - 1e-12, `left ${vb[0]}`);
  assert.ok(vb[2] >= 4 + w / 2 - 1e-12 && vb[2] <= 4 + (w / 2) * Math.SQRT2 + 1e-12);
  // round and bevel joins, butt caps: exactly half the width
  for (const join of ['round', 'bevel']) {
    const b = visualBounds(rectPath(0, 0, 4, 4, { fill: null, stroke: { color: '#000000', width: w, join } }));
    assert.deepEqual(b.map((v) => Math.round(v * 1e9) / 1e9), [-w / 2, -w / 2, 4 + w / 2, 4 + w / 2]);
  }
  // no stroke / zero width: geometry
  assert.deepEqual(visualBounds(rectPath(0, 0, 4, 4, { fill: { color: '#ffffff' }, stroke: null })), [0, 0, 4, 4]);
  assert.deepEqual(visualBounds(rectPath(0, 0, 4, 4, { stroke: { width: 0 } })), [0, 0, 4, 4]);
  // square caps on an open path
  const open = makePath([P.polylineSubpath([[0, 0], [10, 0]], false)], { fill: null, stroke: { color: '#000000', width: 1, cap: 'square' } });
  const ob = visualBounds(open);
  assert.ok(ob[0] <= -0.5 && ob[0] >= -0.5 * Math.SQRT2 - 1e-12);
  // the box always contains the true miter polygon of a sharp triangle corner (independent geometry)
  for (const tipAngle of [20, 30, 60, 90, 120]) {
    const phi = (tipAngle * Math.PI) / 180;
    const L = 6;
    const tri = [[0, 0], [L, 0], [L * Math.cos(phi), L * Math.sin(phi)]];
    const path = makePath([P.polylineSubpath(tri, true)], { fill: null, stroke: { color: '#000000', width: 0.4, join: 'miter', miter: 10 } });
    // exact miter tip at the first vertex: along the bisector, away from the triangle, at distance hw / sin(phi / 2)
    const hw = 0.2;
    const tipLen = hw / Math.sin(phi / 2);
    const bis = [-(1 + Math.cos(phi)), -Math.sin(phi)];
    const bl = Math.hypot(bis[0], bis[1]);
    const tip = [(bis[0] / bl) * tipLen, (bis[1] / bl) * tipLen];
    const b = visualBounds(path);
    assert.ok(tip[0] >= b[0] - 1e-9 && tip[0] <= b[2] + 1e-9 && tip[1] >= b[1] - 1e-9 && tip[1] <= b[3] + 1e-9, `tip of a ${tipAngle} degree corner is inside the box`);
  }
  // groups: union of the visual bounds
  const g = makeGroup([sq, open]);
  const gb = visualBounds(g);
  assert.ok(gb[0] <= Math.min(vb[0], ob[0]) + 1e-12 && gb[2] >= Math.max(vb[2], ob[2]) - 1e-12);
  assert.equal(visualBounds(makeGroup([])), null);
  assert.equal(visualBounds(makePath([])), null);
});

test('model: cloneJson and cloneItem copy deeply; cloneItem gives every item a fresh id from the counter', () => {
  const { doc, outer } = sampleDoc();
  const frozen = deepFreeze(clone(outer));
  const before = doc.nextId;
  const copy = cloneItem(doc, frozen);
  assert.equal(doc.nextId, before + 4, 'outer, inner, c and d each took an id');
  assert.notEqual(copy.id, outer.id);
  assert.match(copy.id, /^g\d+$/);
  const ids = [];
  const walk = (it) => {
    ids.push(it.id);
    if (it.type === 'group') it.items.forEach(walk);
  };
  walk(copy);
  assert.equal(new Set(ids).size, 4);
  const orig = new Set();
  walkItems(doc, (it) => orig.add(it.id));
  for (const id of ids) assert.ok(!orig.has(id) || false, `${id} is fresh`);
  assert.match(copy.items[0].items[0].id, /^p\d+$/);
  // geometry and style are equal apart from ids
  const strip = (it) => {
    const o = clone(it);
    const w = (x) => {
      delete x.id;
      if (x.type === 'group') x.items.forEach(w);
    };
    w(o);
    return o;
  };
  assert.deepEqual(strip(copy), strip(outer));
  // plain, independent data
  assert.ok(!Object.isFrozen(copy));
  copy.items[0].items[0].subpaths[0].start[0] = 99;
  assert.notEqual(frozen.items[0].items[0].subpaths[0].start[0], 99);
  assert.equal(cloneJson(5), 5);
  assert.equal(cloneJson(null), null);
  assert.deepEqual(cloneJson({ a: [1, { b: 2 }] }), { a: [1, { b: 2 }] });
});

test('model: transformItem - paths keep arcs under similarities, shapes follow when they can, strokes scale, groups recurse', () => {
  const style = { fill: null, stroke: { color: '#000000', width: 0.1, dash: [0.2, 0.1] } };
  const rect = makeShapePath({ kind: 'rect', cx: 2, cy: 2, w: 4, h: 2, r: 0.5, rot: 0 }, style, { id: 'p1' });
  const moved = transformItem(rect, M.translate(3, -1));
  assert.equal(moved.id, 'p1');
  assert.deepEqual(moved.shape, { kind: 'rect', cx: 5, cy: 1, w: 4, h: 2, r: 0.5, rot: 0 });
  assert.deepEqual(moved.subpaths, shapeSubpaths(moved.shape), 'geometry regenerated from the shape');
  assert.deepEqual(moved.style, rect.style, 'a move does not scale the stroke');
  // similarity: shape follows, stroke width and dashes scale by the scale factor when Scale Strokes is asked for (default off, D154)
  const big = transformItem(rect, M.scale(2, 2), { scaleStrokes: true });
  near(big.shape.w, 8, 1e-12);
  near(big.style.stroke.width, 0.2, 1e-12);
  near(big.style.stroke.dash[0], 0.4, 1e-12);
  assert.equal(big.subpaths[0].segs.filter((s) => s.k === 'A').length, 4);
  const noScale = transformItem(rect, M.scale(2, 2));
  assert.equal(noScale.style.stroke.width, 0.1, 'Scale Strokes is off unless asked for');
  // uneven scale on a rounded rect (pass 1, shapes LS7): it stays a live rectangle, 12 wide, with the SAME corner radius (true arcs, not
  // stretched into ellipses); the stroke scales by sqrt(|det|) only when asked for
  const squash = transformItem(rect, M.scale(3, 1), { scaleStrokes: true });
  assert.deepEqual(squash.shape, { kind: 'rect', cx: 6, cy: 2, w: 12, h: 2, r: 0.5, rot: 0 });
  assert.equal(squash.subpaths[0].segs.filter((s) => s.k === 'A').length, 4);
  assert.ok(squash.subpaths[0].segs.every((s) => s.k !== 'C'));
  near(squash.style.stroke.width, 0.1 * Math.sqrt(3), 1e-12);
  near(P.subpathBounds(squash.subpaths[0])[2] - P.subpathBounds(squash.subpaths[0])[0], 12, 1e-9);
  assert.equal(transformItem(rect, M.scale(3, 1)).style.stroke.width, 0.1);
  // a plain path with an arc
  const arcPath = makePath([{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [2, 0], b: 1 }] }], DEFAULT_STYLE, { id: 'p9' });
  const rot = transformItem(arcPath, M.rotate(0.5));
  assert.equal(rot.subpaths[0].segs[0].k, 'A');
  assert.equal(rot.subpaths[0].segs[0].b, 1);
  const refl = transformItem(arcPath, M.scale(1, -1));
  assert.equal(refl.subpaths[0].segs[0].b, -1);
  const sheared = transformItem(arcPath, M.skew(0.3, 0));
  assert.ok(sheared.subpaths[0].segs.every((s) => s.k === 'C'));
  // groups recurse and keep ids / flags
  const g = makeGroup([rect, arcPath], { id: 'g5', name: 'grp', locked: true });
  const tg = transformItem(g, M.translate(1, 1));
  assert.equal(tg.id, 'g5');
  assert.equal(tg.name, 'grp');
  assert.equal(tg.locked, true);
  assert.equal(tg.items.length, 2);
  assert.equal(tg.items[0].id, 'p1');
  assert.deepEqual(tg.items[1].subpaths[0].start, [1, 1]);
  // identity returns equal data and never the same object; frozen inputs are fine
  const idp = transformItem(deepFreeze(clone(g)), M.identity());
  assert.deepEqual(idp, g);
  assert.notEqual(idp, g);
});

// ---------------------------------------------------------------------------------------------------------------
// validateDoc

test('model: validateDoc accepts a sample document and every kind of live shape', () => {
  const { doc } = sampleDoc();
  assert.deepEqual(validateDoc(doc), []);
  const d = createDoc();
  for (const [i, shape] of [
    { kind: 'rect', cx: 3, cy: 3, w: 4, h: 2, r: 0.5, rot: 0.2 },
    { kind: 'ellipse', cx: 3, cy: 3, rx: 2, ry: 1, rot: 0.2 },
    { kind: 'polygon', cx: 3, cy: 3, r: 2, n: 5, rot: 0.2 },
    { kind: 'star', cx: 3, cy: 3, r1: 2, r2: 1, n: 5, rot: 0.2 },
    { kind: 'line', x1: 0, y1: 0, x2: 3, y2: 3 },
  ].entries()) {
    const it = makeShapePath(shape);
    it.id = `p${10 + i}`;
    d.layers[0].items.push(it);
  }
  d.nextId = 20;
  assert.deepEqual(validateDoc(d), []);
  // a Pen path in progress: open, no segments, with handles on the others
  const pen = makePath([{ closed: false, start: [1, 1], segs: [], tail: [2, 2] }]);
  pen.id = 'p30';
  d.nextId = 31;
  d.layers[0].items.push(pen);
  assert.deepEqual(validateDoc(d), []);
});

test('model: validateDoc names what is wrong (one case per rule)', () => {
  const base = () => {
    const { doc } = sampleDoc();
    return clone(doc);
  };
  const cases = [
    ['format', (d) => { d.format = 'x'; }, /format/],
    ['version', (d) => { d.version = 2; }, /version/],
    ['nextId type', (d) => { d.nextId = 'x'; }, /nextId/],
    ['nextId too low', (d) => { d.nextId = 3; }, /nextId/],
    ['no artboards', (d) => { d.artboards = []; }, /artboard/],
    ['artboard size', (d) => { d.artboards[0].w = 0; }, /width and height/],
    ['artboard position', (d) => { d.artboards[0].x = NaN; }, /x and y/],
    ['artboard name', (d) => { d.artboards[0].name = 5; }, /name/],
    ['no layers', (d) => { d.layers = []; }, /layer/],
    ['layer colour', (d) => { d.layers[0].color = 'red'; }, /color/],
    ['layer visible', (d) => { d.layers[0].visible = 'yes'; }, /visible and locked/],
    ['layer items', (d) => { d.layers[0].items = null; }, /items/],
    ['duplicate id', (d) => { d.layers[0].items[1].id = d.layers[0].items[0].id; }, /used twice/],
    ['missing id', (d) => { d.layers[0].items[0].id = ''; }, /no id/],
    ['item type', (d) => { d.layers[0].items[0].type = 'blob'; }, /type/],
    ['item name', (d) => { d.layers[0].items[0].name = null; }, /name/],
    ['item hidden', (d) => { d.layers[0].items[0].hidden = 1; }, /hidden and locked/],
    ['fillRule', (d) => { d.layers[0].items[0].fillRule = 'both'; }, /fillRule/],
    ['style', (d) => { d.layers[0].items[0].style.opacity = 7; }, /opacity/],
    ['subpaths', (d) => { d.layers[0].items[0].subpaths = {}; }, /subpaths/],
    ['group items', (d) => { d.layers[1].items[0].items = 3; }, /list of items/],
    ['shape missing', (d) => { delete d.layers[0].items[0].shape; }, /shape/],
    ['shape invalid', (d) => { d.layers[0].items[1].shape.rx = -1; }, /radii/],
    ['shape mismatch', (d) => { d.layers[0].items[1].shape.cx += 1; }, /does not match/],
    ['open segment kind', (d) => { d.layers[0].items[0].subpaths[0].segs[0].k = 'Q'; }, /kind/],
    ['segment point', (d) => { d.layers[0].items[0].subpaths[0].segs[0].p = [1]; }, /end point/],
    ['segment NaN', (d) => { d.layers[0].items[0].subpaths[0].segs[0].p = [NaN, 0]; }, /end point/],
    ['closed not at start', (d) => { d.layers[0].items[0].subpaths[0].segs.at(-1).p = [0, 0.5]; }, /exactly at its start/],
    ['closed empty', (d) => { d.layers[0].items[0].subpaths[0].segs = []; }, /at least one segment/],
    ['closed with handle', (d) => { d.layers[0].items[0].subpaths[0].head = [1, 1]; }, /head \/ tail/],
    ['start', (d) => { d.layers[0].items[0].subpaths[0].start = 'x'; }, /start point/],
    ['closed flag', (d) => { d.layers[0].items[0].subpaths[0].closed = 1; }, /closed must be/],
  ];
  for (const [name, mutate, re] of cases) {
    const d = base();
    mutate(d);
    const problems = validateDoc(d);
    assert.ok(problems.length > 0, `${name}: expected a problem`);
    assert.ok(problems.some((p) => re.test(p)), `${name}: ${JSON.stringify(problems)} should mention ${re}`);
    assert.ok(problems.every((p) => typeof p === 'string' && p.length > 5));
  }
  assert.deepEqual(validateDoc(null), ['The document is missing']);
  assert.ok(validateDoc({}).length > 3);
  assert.ok(validateDoc('x').length > 0);
  // arcs and cubics
  const arcDoc = createDoc();
  const arcItem = makePath([{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [2, 0], b: 0 }] }]);
  arcItem.id = 'p2';
  arcDoc.layers[0].items.push(arcItem);
  arcDoc.nextId = 3;
  assert.ok(validateDoc(arcDoc).some((p) => /bulge/.test(p)));
  arcItem.subpaths[0].segs[0].b = 0.4;
  assert.deepEqual(validateDoc(arcDoc), []);
  arcItem.subpaths[0].segs[0] = { k: 'C', c1: [1, 1], c2: 'x', p: [2, 0] };
  assert.ok(validateDoc(arcDoc).some((p) => /c2/.test(p)));
  assert.ok(subpathProblems({ closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 1] }], tail: 'x' }).some((p) => /tail/.test(p)));
  assert.deepEqual(subpathProblems({ closed: false, start: [0, 0], segs: [] }), []);
  assert.deepEqual(subpathProblems(null), ['Subpath is missing']);
  assert.ok(subpathProblems({ closed: false, start: [0, 0], segs: 'x' }).length > 0);
});

test('model: validateDoc stays quiet for documents built from random valid pieces (property test)', () => {
  const rng = prng(31);
  const rr = rangeOf(rng);
  for (let n = 0; n < 40; n++) {
    const doc = createDoc({ w: rr(1, 100), h: rr(1, 100) });
    const layerCount = 1 + Math.floor(rng() * 3);
    for (let l = 1; l < layerCount; l++) {
      const layer = makeLayer(`Layer ${l + 1}`, LAYER_COLORS[l % LAYER_COLORS.length]);
      layer.id = newId(doc, 'L');
      doc.layers.push(layer);
    }
    for (const layer of doc.layers) {
      const count = Math.floor(rng() * 6);
      for (let i = 0; i < count; i++) {
        let item;
        const k = rng();
        if (k < 0.3) item = rectPath(rr(-5, 5), rr(-5, 5), rr(0.1, 5), rr(0.1, 5));
        else if (k < 0.5) item = circlePath(rr(-5, 5), rr(-5, 5), rr(0.1, 5));
        else if (k < 0.7) item = makeShapePath({ kind: 'star', cx: 0, cy: 0, r1: 3, r2: 1, n: 5, rot: rr(-3, 3) });
        else item = makePath([{ closed: false, start: [rr(-5, 5), rr(-5, 5)], segs: [{ k: 'C', c1: [rr(-5, 5), rr(-5, 5)], c2: [rr(-5, 5), rr(-5, 5)], p: [rr(-5, 5), rr(-5, 5)] }] }]);
        item.id = newId(doc, 'p');
        if (rng() < 0.3) {
          const g = makeGroup([item]);
          g.id = newId(doc, 'g');
          layer.items.push(g);
        } else layer.items.push(item);
      }
    }
    assert.deepEqual(validateDoc(doc), []);
    assert.deepEqual(validateDoc(deepFreeze(clone(doc))), []);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// style

test('style: defaults are a black 1 pt line, a white fill and full opacity', () => {
  assert.deepEqual(DEFAULT_STYLE, {
    fill: { color: '#ffffff', opacity: 1 },
    stroke: { color: '#000000', opacity: 1, width: 1 / 72, cap: 'butt', join: 'miter', miter: 10, dash: null },
    opacity: 1,
  });
  assert.equal(DEFAULT_STROKE_WIDTH, 1 / 72);
  assert.deepEqual(DEFAULT_FILL, { color: '#ffffff', opacity: 1 });
  assert.equal(DEFAULT_STROKE.width, 1 / 72);
  assert.ok(Object.isFrozen(DEFAULT_STYLE) && Object.isFrozen(DEFAULT_STYLE.fill) && Object.isFrozen(DEFAULT_STYLE.stroke));
  assert.deepEqual([...CAPS], ['butt', 'round', 'square']);
  assert.deepEqual([...JOINS], ['miter', 'round', 'bevel']);
  assert.equal(styleProblem(DEFAULT_STYLE), null);
});

test('style: normalizeStyle always gives a complete valid style, fresh objects, colours as #rrggbb', () => {
  assert.deepEqual(normalizeStyle(undefined), DEFAULT_STYLE);
  assert.deepEqual(normalizeStyle(null), DEFAULT_STYLE);
  assert.deepEqual(normalizeStyle(5), DEFAULT_STYLE);
  assert.deepEqual(normalizeStyle({}), DEFAULT_STYLE);
  assert.notEqual(normalizeStyle({}).fill, DEFAULT_STYLE.fill);
  assert.deepEqual(normalizeStyle({ fill: null, stroke: null, opacity: 0.5 }), { fill: null, stroke: null, opacity: 0.5 });
  const s = normalizeStyle({ fill: { color: '#F80' }, stroke: { color: 'red', width: 0.25, cap: 'round', join: 'bevel', miter: 4, dash: [0.5, 0.25], opacity: 0.4 }, opacity: 2 });
  assert.deepEqual(s, { fill: { color: '#ff8800', opacity: 1 }, stroke: { color: '#ff0000', opacity: 0.4, width: 0.25, cap: 'round', join: 'bevel', miter: 4, dash: [0.5, 0.25] }, opacity: 1 });
  const bad = normalizeStyle({ fill: { color: 'nope', opacity: -3 }, stroke: { color: 5, width: -1, cap: 'x', join: 'y', miter: 0.2, dash: 'abc', opacity: 'z' }, opacity: 'half' });
  assert.deepEqual(bad, { fill: { color: '#ffffff', opacity: 0 }, stroke: { ...DEFAULT_STROKE, dash: null }, opacity: 1 });
  assert.equal(styleProblem(bad), null);
  assert.deepEqual(normalizeStyle({ stroke: { dash: [] } }).stroke.dash, null);
  assert.deepEqual(normalizeStyle({ stroke: { dash: [0, 0] } }).stroke.dash, null);
  assert.deepEqual(normalizeStyle({ stroke: { dash: [1, -1, NaN] } }).stroke.dash, [1, 0, 0]);
  // idempotent and frozen-safe
  assert.deepEqual(normalizeStyle(normalizeStyle(s)), s);
  const frozen = deepFreeze(clone(s));
  assert.deepEqual(normalizeStyle(frozen), s);
  const out = normalizeStyle(frozen);
  out.stroke.dash.push(1);
  assert.equal(frozen.stroke.dash.length, 2);
});

test('style: applyStylePatch - fill null removes, fill / stroke objects merge, missing ones start from the defaults', () => {
  const base = normalizeStyle({ fill: { color: '#112233', opacity: 0.5 }, stroke: { color: '#445566', width: 0.1, dash: [1, 2] }, opacity: 0.8 });
  assert.deepEqual(applyStylePatch(base, {}), base);
  assert.notEqual(applyStylePatch(base, {}), base);
  assert.deepEqual(applyStylePatch(base, { fill: null }), { ...base, fill: null });
  assert.deepEqual(applyStylePatch(base, { stroke: null }), { ...base, stroke: null });
  assert.deepEqual(applyStylePatch(base, { fill: { color: '#F00' } }).fill, { color: '#ff0000', opacity: 0.5 });
  assert.deepEqual(applyStylePatch(base, { fill: { opacity: 0.1 } }).fill, { color: '#112233', opacity: 0.1 });
  assert.deepEqual(applyStylePatch(base, { stroke: { width: 0.5 } }).stroke, { ...base.stroke, width: 0.5 });
  assert.deepEqual(applyStylePatch(base, { stroke: { dash: null } }).stroke.dash, null);
  assert.deepEqual(applyStylePatch(base, { stroke: { dash: [3] } }).stroke.dash, [3]);
  assert.deepEqual(applyStylePatch(base, { stroke: { cap: 'round', join: 'round', miter: 2, color: 'blue', opacity: 0.3 } }).stroke, { color: '#0000ff', opacity: 0.3, width: 0.1, cap: 'round', join: 'round', miter: 2, dash: [1, 2] });
  assert.equal(applyStylePatch(base, { opacity: 0.25 }).opacity, 0.25);
  // from "none": a fill patch starts from the default fill, a stroke patch from the default stroke
  const none = { fill: null, stroke: null, opacity: 1 };
  assert.deepEqual(applyStylePatch(none, { fill: { color: '#00ff00' } }).fill, { color: '#00ff00', opacity: 1 });
  assert.deepEqual(applyStylePatch(none, { stroke: { width: 0.2 } }).stroke, { ...DEFAULT_STROKE, width: 0.2 });
  assert.deepEqual(applyStylePatch(none, { stroke: {} }).stroke, { ...DEFAULT_STROKE });
  // bad field values are ignored, the old value stays
  assert.deepEqual(applyStylePatch(base, { opacity: 5, fill: { color: 'zzz', opacity: -1 }, stroke: { width: -1, cap: 'x' } }), base);
  // undefined fields do nothing; the input is untouched
  const frozen = deepFreeze(clone(base));
  assert.deepEqual(applyStylePatch(frozen, { fill: undefined, stroke: { width: undefined }, opacity: undefined }), base);
  assert.deepEqual(applyStylePatch(undefined, { fill: null }), { ...DEFAULT_STYLE, fill: null });
  assert.deepEqual(applyStylePatch(base, null), base);
  assert.deepEqual(applyStylePatch(base, 'x'), base);
});

test('style: stylePatchProblem and styleProblem describe bad values in plain words', () => {
  const ok = [{}, { fill: null }, { stroke: null }, { opacity: 0 }, { opacity: 1 }, { fill: { color: '#abc' } }, { fill: { color: 'red', opacity: 0.5 } }, { stroke: { width: 0, cap: 'square', join: 'round', miter: 1, dash: null } }, { stroke: { dash: [0.1, 0.1] } }, { unknown: 5 }, { fill: undefined }];
  for (const p of ok) assert.equal(stylePatchProblem(p), null, JSON.stringify(p));
  const bad = [
    [null, /object/],
    ['x', /object/],
    [[], /object/],
    [{ opacity: 2 }, /opacity/],
    [{ opacity: 'x' }, /opacity/],
    [{ fill: 5 }, /fill/],
    [{ fill: { color: 'nope' } }, /color/],
    [{ fill: { opacity: 3 } }, /opacity/],
    [{ stroke: 'x' }, /stroke/],
    [{ stroke: { color: 4 } }, /color/],
    [{ stroke: { width: -1 } }, /width/],
    [{ stroke: { width: NaN } }, /width/],
    [{ stroke: { cap: 'flat' } }, /cap/],
    [{ stroke: { join: 'sharp' } }, /join/],
    [{ stroke: { miter: 0.5 } }, /Miter/],
    [{ stroke: { dash: 'x' } }, /Dashes/],
    [{ stroke: { dash: [1, -1] } }, /Dashes/],
  ];
  for (const [p, re] of bad) {
    const msg = stylePatchProblem(p);
    assert.equal(typeof msg, 'string', JSON.stringify(p));
    assert.match(msg, re, JSON.stringify(p));
  }
  assert.equal(styleProblem(null), 'Style is missing');
  assert.match(styleProblem({ fill: null, stroke: null, opacity: 2 }), /opacity/);
  assert.match(styleProblem({ fill: { color: 'red', opacity: 1 }, stroke: null, opacity: 1 }), /#rrggbb/);
  assert.match(styleProblem({ fill: null, stroke: { ...DEFAULT_STROKE, width: -1 }, opacity: 1 }), /width/);
  assert.match(styleProblem({ fill: null, stroke: { ...DEFAULT_STROKE, dash: [] }, opacity: 1 }), /Dashes/);
  assert.equal(styleProblem({ fill: null, stroke: null, opacity: 0.5 }), null);
  assert.match(styleProblem({ fill: 3, stroke: null, opacity: 1 }), /Fill/);
  assert.match(styleProblem({ fill: null, stroke: 3, opacity: 1 }), /Stroke/);
});

test('style: scaleStyle multiplies stroke width and dashes and leaves the rest', () => {
  const s = normalizeStyle({ stroke: { width: 0.1, dash: [0.5, 0.25] } });
  const t = scaleStyle(s, 3);
  near(t.stroke.width, 0.3, 1e-15);
  assert.deepEqual(t.stroke.dash.map((v) => Math.round(v * 1e12) / 1e12), [1.5, 0.75]);
  assert.equal(t.stroke.color, s.stroke.color);
  assert.equal(t.fill.color, s.fill.color);
  assert.deepEqual(s.stroke.dash, [0.5, 0.25], 'the input is untouched');
  assert.deepEqual(scaleStyle({ fill: null, stroke: null, opacity: 1 }, 2), { fill: null, stroke: null, opacity: 1 });
  assert.deepEqual(scaleStyle(s, 0), s, 'a zero or bad factor changes nothing');
  assert.deepEqual(scaleStyle(s, NaN), s);
  assert.deepEqual(scaleStyle(s, -2), s);
});
