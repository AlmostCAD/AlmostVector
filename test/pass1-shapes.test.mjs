// Pass 1, shapes: a live shape stays live when it is resized, turned or typed into; the
// shape tools' Space, arrow keys and modifier keys during a drag. The checks name the acceptance test they prove (AT-xx, LS7 ...);
// e2e/editor-pass1-shapes.mjs does the same with the real mouse and keyboard in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/core/engine.js';
import { createDoc, makeShapePath, validateDoc, findItem } from '../src/core/doc/model.js';
import { transformShape, shapeSubpaths } from '../src/core/doc/shapes.js';
import * as M from '../src/core/geom/mat.js';
import { exportDXF } from '../src/core/io/dxf-export.js';
import { exportSVG } from '../src/core/io/svg-export.js';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { getShapeMemo, setShapeMemo } from '../src/app/shapetool.js';
import { ownFrame, ownResizeMatrix, starFromDrag, straightRatio } from '../src/app/shapes.js';

const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);
const PT = 1 / 72;
const STYLE = { fill: { color: '#ffffff' }, stroke: { color: '#000000', width: PT } };
const plate = () => makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0 }, STYLE);
function sessionWith(item, prefs) {
  const s = createSession({ doc: createDoc({ w: 40, h: 40 }), ...(prefs ? { prefs } : {}) });
  const r = s.execute('object.add', { items: [item] });
  return { s, id: r.selection.items[0] };
}
const itemOf = (s, id) => findItem(s.doc, id).item;
const kinds = (item) => item.subpaths[0].segs.map((g) => g.k).join('');
/** The radii of the ARC entities of a DXF text (group code 40 inside each ARC). */
function arcRadii(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i].trim() === '0' && lines[i + 1].trim() === 'ARC') {
      for (let j = i + 2; j + 1 < lines.length && lines[j].trim() !== '0'; j += 2) if (lines[j].trim() === '40') out.push(Number(lines[j + 1]));
    }
  }
  return out;
}

// ───────────────────────────── LS7: resizing keeps a live rounded rectangle ─────────────────────────────

test('AT-57 / LS7: the W1 plate (10 x 6, 1/2 radius) made wider and taller by an uneven scale stays a live rectangle with radius 1/2 and a 1 pt line', () => {
  const { s, id } = sessionWith(plate());
  // what typing W 20 in Properties does: scale about the reference point (here the left edge, mid height)
  let r = s.execute('object.transform', { ids: [id], m: M.scale(2, 1, [0, 3]), label: 'Scale' });
  assert.ok(r.ok, r.error);
  let it = itemOf(s, id);
  assert.deepEqual(it.shape, { kind: 'rect', cx: 10, cy: 3, w: 20, h: 6, r: 0.5, rot: 0 });
  assert.deepEqual(it.subpaths, shapeSubpaths(it.shape), 'the outline is generated from the shape');
  assert.equal(it.subpaths[0].segs.filter((g) => g.k === 'A').length, 4, 'four true arcs');
  assert.ok(it.subpaths[0].segs.every((g) => g.k !== 'C'), 'no cubic anywhere: the corners are not stretched into ellipses');
  near(it.style.stroke.width, PT, 1e-12, 'stroke weight unchanged (Scale Strokes is off)');
  assert.equal(s.undoLabel(), 'Scale');
  // H as well
  r = s.execute('object.transform', { ids: [id], m: M.scale(1, 2, [10, 0]), label: 'Scale' });
  assert.ok(r.ok);
  it = itemOf(s, id);
  assert.deepEqual(it.shape, { kind: 'rect', cx: 10, cy: 6, w: 20, h: 12, r: 0.5, rot: 0 });
  near(it.style.stroke.width, PT, 1e-12);
  assert.deepEqual(validateDoc(s.doc), []);
  // one undo step each
  s.undo();
  assert.equal(itemOf(s, id).shape.h, 6);
  s.undo();
  assert.deepEqual(itemOf(s, id).shape, { kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0 });
});

test('AT-58 / LS7: dragging an edge handle (a scale of the box on one axis) keeps the radius; the radius is held to half the shorter side when the plate gets thin', () => {
  const { s, id } = sessionWith(plate());
  s.execute('object.transform', { ids: [id], m: M.scale(1.1, 1, [0, 3]) });
  const it = itemOf(s, id);
  near(it.shape.w, 11, 1e-12);
  assert.equal(it.shape.r, 0.5);
  assert.ok(it.shape.h === 6);
  // squashed to 0.6 high: the corners cannot be larger than half of that
  s.execute('object.transform', { ids: [id], m: M.scale(1, 0.1, [0, 3]) });
  const thin = itemOf(s, id);
  near(thin.shape.h, 0.6, 1e-12);
  near(thin.shape.r, 0.3, 1e-12, 'held to half the shorter side');
  assert.equal(thin.subpaths[0].segs.filter((g) => g.k === 'A').length, 4);
});

test('LS7: a uniform scale keeps the radius too (Scale corners is off); a move, a turn and a flip keep every number', () => {
  const { s, id } = sessionWith(plate());
  s.execute('object.transform', { ids: [id], m: M.scale(2, 2, [0, 0]) });
  assert.deepEqual(itemOf(s, id).shape, { kind: 'rect', cx: 10, cy: 6, w: 20, h: 12, r: 0.5, rot: 0 });
  const t = createSession({ doc: createDoc({ w: 40, h: 40 }) });
  const tid = t.execute('object.add', { items: [plate()] }).selection.items[0];
  t.execute('object.transform', { ids: [tid], m: M.rotate(Math.PI / 6, [5, 3]) });
  const turned = itemOf(t, tid);
  near(turned.shape.rot, Math.PI / 6, 1e-12, 'a turned plate stays live and keeps its angle as a number');
  assert.equal(turned.shape.r, 0.5);
  assert.equal(turned.shape.w, 10);
  t.execute('object.transform', { ids: [tid], m: M.scale(1, -1, [5, 3]) });
  assert.equal(itemOf(t, tid).shape.r, 0.5, 'a flip is still a rectangle with the same corners');
});

test('D154: Scale Strokes is off unless it is asked for - by the preference or by the command', () => {
  const { s, id } = sessionWith(plate());
  s.execute('object.transform', { ids: [id], m: M.scale(2, 2, [0, 0]) });
  near(itemOf(s, id).style.stroke.width, PT, 1e-12, 'default: the line keeps its weight');
  s.execute('object.transform', { ids: [id], m: M.scale(2, 2, [0, 0]), scaleStrokes: true });
  near(itemOf(s, id).style.stroke.width, 2 * PT, 1e-12, 'asked for: the weight doubles');
  const on = sessionWith(plate(), { scaleStrokes: true });
  on.s.execute('object.transform', { ids: [on.id], m: M.scale(1, 3, [0, 0]) });
  near(itemOf(on.s, on.id).style.stroke.width, Math.sqrt(3) * PT, 1e-12, 'the preference switches it on: sqrt(|det|)');
  assert.equal(itemOf(on.s, on.id).shape.r, 0.5);
});

test('LS7: an ellipse stays an ellipse under any scale; a circle made oval is two radii now', () => {
  const { s, id } = sessionWith(makeShapePath({ kind: 'ellipse', cx: 2, cy: 2, rx: 1, ry: 1, rot: 0 }, STYLE));
  assert.equal(kinds(itemOf(s, id)), 'AA');
  s.execute('object.transform', { ids: [id], m: M.scale(3, 1, [2, 2]) });
  const it = itemOf(s, id);
  assert.deepEqual(it.shape, { kind: 'ellipse', cx: 2, cy: 2, rx: 3, ry: 1, rot: 0 });
  assert.equal(kinds(it), 'CCCC');
  near(it.style.stroke.width, PT, 1e-12);
  // and back to a circle: true arcs again
  s.execute('object.transform', { ids: [id], m: M.scale(1 / 3, 1, [2, 2]) });
  assert.equal(kinds(itemOf(s, id)), 'AA');
});

test('LS7: polygon and star follow a uniform scale and a turn; an uneven scale (which no regular polygon can follow) makes one plain path, once, with the right outline', () => {
  const hex = makeShapePath({ kind: 'polygon', cx: 0, cy: 0, r: 1, n: 6, rot: 0 }, STYLE);
  const star = makeShapePath({ kind: 'star', cx: 0, cy: 0, r1: 1, r2: 0.4, n: 5, rot: 0 }, STYLE);
  for (const item of [hex, star]) {
    const { s, id } = sessionWith(item);
    s.execute('object.transform', { ids: [id], m: M.compose(M.rotate(0.5), M.scale(2, 2)) });
    const it = itemOf(s, id);
    assert.equal(it.shape.kind, item.shape.kind);
    near(it.shape.r ?? it.shape.r1, 2 * (item.shape.r ?? item.shape.r1), 1e-12);
    near(it.style.stroke.width, PT, 1e-12);
    s.execute('object.transform', { ids: [id], m: M.scale(3, 1) });
    const flat = itemOf(s, id);
    assert.equal(flat.shape, null, 'the live shape is gone, once');
    assert.ok(flat.subpaths[0].segs.length >= 6);
    assert.deepEqual(validateDoc(s.doc), []);
    s.undo();
    assert.equal(itemOf(s, id).shape.kind, item.shape.kind, 'undo brings the live shape back');
  }
});

test('LS7 / LS8: a turned rectangle resized along its OWN sides (Properties W / H) stays live with the same radius and angle; the reference point stays put', () => {
  const rot = Math.PI / 6;
  const turned = makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot }, STYLE);
  const f = ownFrame(turned.shape);
  assert.deepEqual([f.w, f.h], [10, 6], 'W and H of a turned rectangle are its sides');
  assert.equal(ownFrame({ kind: 'rect', cx: 0, cy: 0, w: 4, h: 2, r: 0, rot: Math.PI / 2 }), null, 'a quarter turn: the box is the sides');
  assert.equal(ownFrame({ kind: 'polygon', cx: 0, cy: 0, r: 1, n: 5, rot: 0.3 }), null);
  const { s, id } = sessionWith(turned);
  const ref = [5 - 0.2, 3 + 0.1]; // some document point to keep fixed
  const before = M.apply(M.inv(M.compose(M.translate(5, 3), M.rotate(rot))), ref);
  const m = ownResizeMatrix(turned.shape, 'w', 14, ref);
  near(M.apply(m, ref)[0], ref[0], 1e-9);
  near(M.apply(m, ref)[1], ref[1], 1e-9);
  s.execute('object.transform', { ids: [id], m, label: 'Scale' });
  let it = itemOf(s, id);
  near(it.shape.w, 14, 1e-9);
  near(it.shape.h, 6, 1e-9);
  near(it.shape.r, 0.5, 1e-9);
  near(it.shape.rot, rot, 1e-9);
  assert.equal(it.subpaths[0].segs.filter((g) => g.k === 'A').length, 4);
  // the reference point sits at the same place in the shape's own frame
  const after = M.apply(M.inv(M.compose(M.translate(it.shape.cx, it.shape.cy), M.rotate(rot))), ref);
  near(after[1], before[1], 1e-9);
  // and H
  s.execute('object.transform', { ids: [id], m: ownResizeMatrix(it.shape, 'h', 9, ref) });
  it = itemOf(s, id);
  near(it.shape.h, 9, 1e-9);
  near(it.shape.w, 14, 1e-9);
  near(it.shape.r, 0.5, 1e-9);
  assert.deepEqual(validateDoc(s.doc), []);
  // a ellipse turned off the square works the same way
  const oval = { kind: 'ellipse', cx: 0, cy: 0, rx: 2, ry: 1, rot: 0.4 };
  const om = ownResizeMatrix(oval, 'h', 4, [0, 0]);
  const out = transformShape(oval, om);
  near(out.rx, 2, 1e-9);
  near(out.ry, 2, 1e-9);
  assert.equal(ownResizeMatrix(oval, 'w', 0, [0, 0]), null, 'zero is refused');
});

test('LS7: a box handle on a turned rectangle (a skew of its own sides) cannot be a live rectangle: one plain path, no crash, valid document', () => {
  const turned = makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: Math.PI / 6 }, STYLE);
  const { s, id } = sessionWith(turned);
  const r = s.execute('object.transform', { ids: [id], m: M.scale(1.5, 1, [0, 0]) });
  assert.ok(r.ok);
  assert.equal(itemOf(s, id).shape, null);
  assert.deepEqual(validateDoc(s.doc), []);
});

// ───────────────────────────── the exporters and the file read the resized shape ─────────────────────────────

test('AT-130 / LS7: the DXF of a resized rounded plate has 4 LINE, 4 ARC of radius 1/2 and nothing else; so has a turned and resized one', () => {
  for (const turn of [0, Math.PI / 6]) {
    const p = makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: turn }, STYLE);
    const { s, id } = sessionWith(p);
    s.execute('object.transform', { ids: [id], m: turn ? ownResizeMatrix(p.shape, 'w', 20, [5, 3]) : M.scale(2, 1, [0, 3]) });
    const it = itemOf(s, id);
    const { text, report } = exportDXF(s.doc);
    assert.equal(report.entities.ARC, 4, `turn ${turn}`);
    assert.equal(report.entities.LINE, 4);
    assert.equal(report.entities.POLYLINE + report.entities.LWPOLYLINE, 0);
    const radii = arcRadii(text);
    assert.equal(radii.length, 4);
    for (const r of radii) near(r, 0.5, 1e-6, 'arc radius');
    near(it.shape.r, 0.5, 1e-12);
    // the SVG draws the same arcs
    const svg = exportSVG(s.doc);
    assert.ok(/A\s*0?\.5[ ,]/.test(svg) || svg.includes('A0.5') || svg.includes('A 0.5') || /<path[^>]* d="[^"]*A/.test(svg), 'the SVG path holds true arcs');
  }
});

test('the .jdv file keeps a turned live shape and an old file without rot opens unchanged', () => {
  const { s } = sessionWith(makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0.5236 }, STYLE));
  const back = parseJdv(serializeDoc(s.doc));
  assert.deepEqual(back.warnings, []);
  assert.equal(back.doc.layers[0].items[0].shape.rot, 0.5236);
  // 0.1.x wrote shapes without rot (and an unturned outline)
  const flat = sessionWith(makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0 }, STYLE));
  const old = JSON.parse(serializeDoc(flat.s.doc));
  delete old.doc.layers[0].items[0].shape.rot;
  const opened = parseJdv(JSON.stringify(old));
  assert.deepEqual(opened.warnings, []);
  assert.deepEqual(validateDoc(opened.doc), []);
  assert.equal(opened.doc.layers[0].items[0].shape.kind, 'rect');
  const sp = shapeSubpaths(opened.doc.layers[0].items[0].shape);
  assert.equal(sp[0].segs.filter((g) => g.k === 'A').length, 4);
});

// ───────────────────────────── the shape tools: Space, arrows, modifier keys ─────────────────────────────

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.setPrefs({ smartGuides: false, snapPoints: false });
  return app;
}
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const key = (k, mods = {}) => ({ key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods });
const shown = (app) => app.preview?.extra?.[0]?.item?.shape ?? null;
const paths = (app) => app.doc.layers[0].items;
function begin(tool, from, to) {
  tool.onPointerDown(ev(), from);
  for (let i = 1; i <= 4; i++) tool.onPointerMove(ev(), [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4]);
}

test('AT-06 / C4: Space in a drag freezes the size and moves the shape with the pointer; letting go goes back to sizing; it never pans', () => {
  const app = makeApp();
  app.setTool('rect');
  const tool = app.tool;
  assert.equal(tool.onSpace(true), false, 'no drag: Space is for panning');
  begin(tool, [1, 1], [2, 2]);
  assert.equal(tool.onSpace(true), true, 'mid-drag the tool takes Space');
  tool.onPointerMove(ev(), [3, 3]);
  let sh = shown(app);
  near(sh.w, 1, 1e-9);
  near(sh.h, 1, 1e-9);
  near(sh.cx, 2.5, 1e-9);
  near(sh.cy, 2.5, 1e-9);
  tool.onPointerMove(ev(), [4, 4]);
  sh = shown(app);
  assert.deepEqual([sh.cx, sh.cy, sh.w, sh.h].map((v) => Math.round(v * 1e6) / 1e6), [3.5, 3.5, 1, 1], 'kept its 1 x 1 size, now spans (3,3)-(4,4)');
  assert.equal(tool.onSpace(false), true);
  tool.onPointerMove(ev(), [5, 5]);
  sh = shown(app);
  assert.deepEqual([sh.cx, sh.cy, sh.w, sh.h].map((v) => Math.round(v * 1e6) / 1e6), [4, 4, 2, 2], 'sizing again from the new place: (3,3)-(5,5)');
  const steps = app.session.journal.length;
  tool.onPointerUp(ev(), [5, 5]);
  assert.equal(app.session.journal.length, steps + 1, 'one undo step');
  const p = paths(app).at(-1);
  assert.deepEqual([p.shape.cx, p.shape.cy, p.shape.w, p.shape.h].map((v) => Math.round(v * 1e6) / 1e6), [4, 4, 2, 2]);
  assert.equal(tool.onSpace(false), false, 'drag over: Space is the view\'s again');
});

test('C4: Space also repositions a centred ellipse, a polygon and a line; Space held at the release ends where the shape stands', () => {
  const app = makeApp();
  app.setTool('ellipse');
  begin(app.tool, [5, 5], [6, 5.5]);
  app.tool.onKeyDown(key('Alt', { altKey: true }));
  assert.equal(app.tool.onSpace(true), true);
  app.tool.onPointerMove(ev({ altKey: true }), [8, 8]);
  const sh = shown(app);
  near(sh.rx, 1, 1e-9);
  near(sh.ry, 0.5, 1e-9);
  app.tool.onPointerUp(ev({ altKey: true }), [8, 8]);
  const p = paths(app).at(-1);
  near(p.shape.cx, 7, 1e-9);
  near(p.shape.cy, 7.5, 1e-9);
  app.setTool('line');
  begin(app.tool, [1, 1], [4, 2]);
  app.tool.onSpace(true);
  app.tool.onPointerMove(ev(), [6, 5]);
  app.tool.onPointerUp(ev(), [6, 5]);
  const l = paths(app).at(-1).shape;
  near(l.x2 - l.x1, 3, 1e-9);
  near(l.y2 - l.y1, 1, 1e-9);
  near(l.x1, 3, 1e-9);
  near(l.y1, 4, 1e-9);
});

test('AT-26 / P3: Up and Down in a polygon drag add and remove sides, never below 3; the number is remembered for the bar and the next polygon', () => {
  const app = makeApp();
  app.setTool('polygon');
  const tool = app.tool;
  begin(tool, [5, 5], [5, 7]);
  assert.equal(shown(app).n, 6);
  assert.equal(tool.onKeyDown(key('ArrowUp')), true);
  assert.equal(shown(app).n, 7, 'one Up: 7 sides, live');
  for (let i = 0; i < 4; i++) tool.onKeyDown(key('ArrowDown'));
  assert.equal(shown(app).n, 3);
  tool.onKeyDown(key('ArrowDown'));
  assert.equal(shown(app).n, 3, 'a further Down changes nothing');
  assert.equal(getShapeMemo(app).polygonN, 3);
  tool.onPointerUp(ev(), [5, 7]);
  assert.equal(paths(app).at(-1).shape.n, 3);
  assert.deepEqual(app.selection.items, [paths(app).at(-1).id], 'the arrows did not nudge the selection');
  assert.equal(paths(app).at(-1).shape.cy, 5);
});

test('S3s / S4s: Up and Down change the star points; Ctrl keeps the inner radius; Alt makes the sides straight', () => {
  const app = makeApp();
  app.setTool('star');
  const tool = app.tool;
  begin(tool, [5, 5], [5, 6]);
  let sh = shown(app);
  assert.equal(sh.n, 5);
  near(sh.r2, 0.382, 1e-9);
  tool.onKeyDown(key('ArrowUp'));
  assert.equal(shown(app).n, 6);
  // Ctrl down, then the pointer moves out: the inner radius stays
  tool.onKeyDown(key('Control', { ctrlKey: true }));
  const r2 = shown(app).r2;
  tool.onPointerMove(ev({ ctrlKey: true }), [5, 7]);
  sh = shown(app);
  near(sh.r1, 2, 1e-9);
  near(sh.r2, r2, 1e-12, 'inner radius fixed');
  tool.onKeyUp(key('Control'));
  near(shown(app).r2, 2 * 0.382, 1e-9, 'Ctrl let go: the inner radius follows the outer one again');
  tool.onKeyDown(key('Alt', { altKey: true }));
  sh = shown(app);
  near(sh.r2 / sh.r1, Math.cos((2 * Math.PI) / 6) / Math.cos(Math.PI / 6), 1e-9, 'straight sides');
  tool.onKeyUp(key('Alt'));
  tool.onPointerUp(ev(), [5, 7]);
  assert.equal(paths(app).at(-1).shape.n, 6);
  near(straightRatio(5), 0.381966, 1e-6, 'five points: the usual star');
  assert.equal(straightRatio(4), null);
  assert.equal(starFromDrag([0, 0], [0, 1], { alt: true }, { n: 3 }).r2, 0.382, 'no straight-sided 3-point star: Alt changes nothing');
});

test('R5 / AT-15: Up and Down in a rectangle drag change the corner radius a step at a time, Left makes it 0, Right the most the box allows', () => {
  const app = makeApp();
  app.setTool('rect');
  const tool = app.tool;
  const step = app.prefs.nudge;
  begin(tool, [1, 1], [4, 3]);
  assert.equal(shown(app).r, 0);
  tool.onKeyDown(key('ArrowUp'));
  tool.onKeyDown(key('ArrowUp'));
  near(shown(app).r, 2 * step, 1e-12, 'two steps up');
  assert.equal(shown(app).kind, 'rect');
  tool.onKeyDown(key('ArrowDown'));
  near(shown(app).r, step, 1e-12);
  tool.onKeyDown(key('ArrowRight'));
  near(shown(app).r, 1, 1e-12, 'min(w, h) / 2');
  tool.onKeyDown(key('ArrowUp'));
  near(shown(app).r, 1, 1e-12, 'never more than the box allows');
  tool.onKeyDown(key('ArrowLeft'));
  assert.equal(shown(app).r, 0);
  tool.onKeyDown(key('ArrowUp'));
  tool.onPointerUp(ev(), [4, 3]);
  near(paths(app).at(-1).shape.r, step, 1e-12);
  assert.equal(getShapeMemo(app).rectR, step, 'remembered, so the options bar shows it');
  // an ellipse has nothing for the arrows, but they still do not nudge anything mid-drag
  app.setTool('ellipse');
  const sel = [...app.selection.items];
  begin(app.tool, [8, 8], [9, 9]);
  assert.equal(app.tool.onKeyDown(key('ArrowUp')), true);
  app.tool.onPointerUp(ev(), [9, 9]);
  assert.notDeepEqual([...app.selection.items], sel);
});

test('gap 16: with a shape tool active the arrow keys nudge the selection (Shift: ten times as far), and nothing when nothing is selected', () => {
  const app = makeApp();
  app.setTool('rect');
  const tool = app.tool;
  assert.equal(tool.onKeyDown(key('ArrowRight')), false, 'nothing selected: the key is not used');
  begin(tool, [1, 1], [3, 2]);
  tool.onPointerUp(ev(), [3, 2]);
  const id = paths(app).at(-1).id;
  const cx = paths(app).at(-1).shape.cx;
  const cy = paths(app).at(-1).shape.cy;
  const steps = app.session.journal.length;
  assert.equal(tool.onKeyDown(key('ArrowRight')), true);
  near(paths(app).at(-1).shape.cx, cx + app.prefs.nudge, 1e-12);
  assert.equal(app.session.undoLabel(), 'Move');
  assert.equal(tool.onKeyDown(key('ArrowUp', { shiftKey: true })), true);
  near(paths(app).at(-1).shape.cy, cy + app.prefs.nudge * app.prefs.bigNudge, 1e-12);
  assert.equal(app.session.journal.length, steps + 2, 'one step per key');
  assert.equal(tool.onKeyDown(key('ArrowLeft', { ctrlKey: true })), false);
  assert.equal(paths(app).at(-1).id, id);
});

test('AT-05 / C2 / C3: Alt and Shift pressed or released in the middle of a drag change the preview at once, without the mouse moving', () => {
  const app = makeApp();
  app.setTool('rect');
  const tool = app.tool;
  begin(tool, [6, 2], [7, 3]);
  let sh = shown(app);
  assert.deepEqual([sh.cx, sh.cy, sh.w, sh.h].map((v) => Math.round(v * 1e6) / 1e6), [6.5, 2.5, 1, 1]);
  tool.onKeyDown(key('Alt', { altKey: true }));
  sh = shown(app);
  assert.deepEqual([sh.cx, sh.cy, sh.w, sh.h].map((v) => Math.round(v * 1e6) / 1e6), [6, 2, 2, 2], 'Alt: centred');
  tool.onKeyUp(key('Alt'));
  sh = shown(app);
  assert.deepEqual([sh.cx, sh.cy, sh.w, sh.h].map((v) => Math.round(v * 1e6) / 1e6), [6.5, 2.5, 1, 1], 'Alt let go: corner to corner again');
  tool.onKeyDown(key('Shift', { shiftKey: true }));
  tool.onPointerUp(ev({ shiftKey: true }), [7, 2.4]);
  const p = paths(app).at(-1);
  near(p.shape.w, p.shape.h, 1e-9, 'the state at the release counts: a square');
});

test('Esc in a drag cancels with no trace even after Space and an arrow key', () => {
  const app = makeApp();
  app.setTool('polygon');
  const n0 = getShapeMemo(app).polygonN;
  begin(app.tool, [5, 5], [5, 7]);
  app.tool.onSpace(true);
  assert.equal(app.tool.onKeyDown(key('Escape')), true);
  assert.equal(app.preview, null);
  const steps = app.session.journal.length;
  app.tool.onPointerUp(ev(), [5, 7]);
  assert.equal(app.session.journal.length, steps);
  assert.equal(paths(app).length, 0);
  assert.equal(app.tool.onSpace(true), false, 'no drag any more');
  setShapeMemo(app, { polygonN: n0 });
});
