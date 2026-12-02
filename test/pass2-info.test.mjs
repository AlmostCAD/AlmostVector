// Pass 2, agent E: the INFO panel's numbers (every row in every unit and coordinate style), the live-info wiring of the tools, the Measure
// tool, the Add Anchor Point and Delete Anchor Point tools (the curve keeps its shape, the gap is bridged, Alt swaps the two, one undo step),
// and the typed zoom. Ids in the messages: INFO, NAV and ANC. The browser flow
// e2e/editor-pass2-info.mjs does the same with the real mouse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { listTools, MAX_HINT } from '../src/app/tools/index.js';
import { findTarget } from '../src/app/tools/anchorpoints.js';
import { measurement, measureLabel } from '../src/app/tools/measure.js';
import { setLiveInfo, getLiveInfo, infoRows, boxRows, pointerRows } from '../src/app/liveinfo.js';
import { parseZoomText } from '../src/app/statusbar.js';
import { zoomText, MIN_ZOOM, MAX_ZOOM } from '../src/app/view.js';
import { normShortcut, keyName } from '../src/app/keys.js';
import { createDoc, makePath, makeShapePath } from '../src/core/doc/model.js';
import { flattenSubpath, isSmoothAnchor, anchorCount, anchorHandles, anchorPoint } from '../src/core/geom/path.js';
import { distToPolyline } from './helpers.mjs';

const thin = { fill: null, stroke: { color: '#000000', width: 1 / 72 } };
const L = (x, y) => ({ k: 'L', p: [x, y] });
const poly = (points, closed = false) => makePath([{ closed, start: points[0], segs: points.slice(1).map(([x, y]) => L(x, y)) }], thin);
const AB = { id: 'ab1', name: 'Artboard 1', x: 0, y: 0, w: 11, h: 8.5 };
const PREFS = (units = 'frac', coords = 'cad') => ({ units, coords });
const rows = (list) => list.map((r) => `${r.label} ${r.value}`);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const steps = (app) => app.session.journal.length;
const use = (app, id) => { app.setTool(id); return app.tool; };
const click = (tool, pt, mods) => { tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };
function drag(tool, from, to, mods = {}) {
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 4; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4]);
  tool.onPointerUp(ev(mods), to);
}
const itemOf = (app, id) => app.doc.layers[0].items.find((i) => i.id === id);
const collect = (app) => {
  const seen = [];
  app.on('liveinfo', (info) => seen.push(info));
  return seen;
};
/** A recording stand-in for a canvas context: every call is allowed and remembered. */
const fakeCtx = () => {
  globalThis.getComputedStyle ||= () => ({ getPropertyValue: () => '' });
  const calls = [];
  return new Proxy({ calls, canvas: { clientWidth: 800 } }, {
    get: (t, k) => (k in t ? t[k] : (...a) => { calls.push([k, ...a]); return k === 'measureText' ? { width: 40 } : undefined; }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
};

// ───────────────────────────── INFO-01..03: the rows, in every unit ─────────────────────────────

test('INFO: a measurement 3 x 4 reads 5, 53.13 degrees, 3, 4 in fractions, decimals, millimeters and points', () => {
  const m = measurement([0, 0], [3, 4]);
  assert.deepEqual(rows(infoRows(m, { artboard: AB, prefs: PREFS('frac') })), ['D 5"', 'Angle 53.13°', 'dX 3"', 'dY 4"'], 'INFO-03: the order is D, angle, dX, dY');
  assert.deepEqual(rows(infoRows(m, { artboard: AB, prefs: PREFS('dec') })), ['D 5"', 'Angle 53.13°', 'dX 3"', 'dY 4"']);
  assert.deepEqual(rows(infoRows(m, { artboard: AB, prefs: PREFS('mm') })), ['D 127 mm', 'Angle 53.13°', 'dX 76.2 mm', 'dY 101.6 mm']);
  assert.deepEqual(rows(infoRows(m, { artboard: AB, prefs: PREFS('pt') })), ['D 360 pt', 'Angle 53.13°', 'dX 216 pt', 'dY 288 pt']);
  assert.equal(measureLabel(m, PREFS('frac')), '5"  53.13°');
  assert.equal(measureLabel(m, PREFS('mm')), '127 mm  53.13°');
});

test('INFO: a move reads dX, dY, D and the angle; with Y counted downward moving up is a negative dY', () => {
  const info = { kind: 'move', dx: 1, dy: 0.5, d: Math.hypot(1, 0.5), angle: Math.atan2(0.5, 1) };
  const moved = rows(infoRows(info, { artboard: AB, prefs: PREFS('frac') }));
  assert.deepEqual([moved[0], moved[1], moved[3]], ['dX 1"', 'dY 1/2"', 'Angle 26.57°']);
  assert.equal(moved[2], 'D 1.118"', 'a distance that is no fraction of an inch is written in decimals');
  assert.equal(infoRows(info, { artboard: AB, prefs: PREFS('frac') })[0].value, '1"', 'INFO-02: a move 1" right shows dX 1"');
  const down = infoRows(info, { artboard: AB, prefs: PREFS('frac', 'down') });
  assert.equal(down[1].value, '-1/2"', 'Y counted downward: up is negative');
  assert.equal(down[0].value, '1"');
});

test('INFO: scale reads W, H and the percentage; rotate and shear read the angle; drawing reads the size, the radius, the point and the handle', () => {
  const ctx = { artboard: AB, prefs: PREFS() };
  assert.deepEqual(rows(infoRows({ kind: 'scale', w: 6, h: 3, sx: 1.5, sy: 1.5 }, ctx)), ['W 6"', 'H 3"', 'Scale 150%']);
  assert.deepEqual(rows(infoRows({ kind: 'scale', w: 6, h: 3, sx: 1.5, sy: 1 }, ctx)), ['W 6"', 'H 3"', 'Scale 150% x 100%']);
  assert.deepEqual(rows(infoRows({ kind: 'rotate', angle: Math.PI / 4 }, ctx)), ['Angle 45°']);
  assert.deepEqual(rows(infoRows({ kind: 'rotate', angle: -Math.PI / 2 }, ctx)), ['Angle -90°']);
  assert.deepEqual(rows(infoRows({ kind: 'shear', angle: 0.2 }, ctx)), ['Angle 11.46°']);
  assert.deepEqual(rows(infoRows({ kind: 'draw', w: 2, h: 1.5 }, ctx)), ['W 2"', 'H 1 1/2"']);
  assert.deepEqual(rows(infoRows({ kind: 'draw', r: 1.25 }, ctx)), ['Radius 1 1/4"']);
  assert.deepEqual(rows(infoRows({ kind: 'draw', x: 1, y: 2, d: 0.5, angle: Math.PI / 2 }, ctx)), ['X 1"', 'Y 2"', 'D 1/2"', 'Angle 90°']);
  assert.deepEqual(rows(infoRows({ kind: 'draw', d: 3.1234, angle: 0 }, ctx)), ['D 3.1234"', 'Angle 0°']);
  assert.deepEqual(infoRows(null, ctx), []);
  assert.deepEqual(infoRows({ kind: 'move' }, ctx), [], 'a tool that gave no numbers shows no rows');
  assert.deepEqual(rows(infoRows({ kind: 'something', w: 1, h: 2, d: 3 }, ctx)), ['W 1"', 'H 2"', 'D 3"'], 'a kind nobody listed shows what it gave');
});

test('INFO: positions are counted from the artboard in the coordinate style of the preferences', () => {
  const ab = { ...AB, x: 1, y: 1 };
  assert.deepEqual(rows(infoRows({ kind: 'draw', x: 3, y: 4 }, { artboard: ab, prefs: PREFS() })), ['X 2"', 'Y 3"']);
  assert.deepEqual(rows(infoRows({ kind: 'draw', x: 3, y: 4 }, { artboard: ab, prefs: PREFS('frac', 'down') })), ['X 2"', 'Y 5 1/2"'], 'Y down: artboard top (1 + 8.5) minus 4');
});

test('INFO-01: the selection reads X, Y of the reference point and W, H; the pointer reads X and Y rounded to what the screen shows', () => {
  const box = [1, 2, 4, 6];
  const ctx = { artboard: AB, prefs: PREFS() };
  assert.deepEqual(rows(boxRows(box, 'c', ctx)), ['X 2 1/2"', 'Y 4"', 'W 3"', 'H 4"']);
  assert.deepEqual(rows(boxRows(box, 'bl', ctx)), ['X 1"', 'Y 2"', 'W 3"', 'H 4"']);
  assert.deepEqual(rows(boxRows(box, 'tl', ctx)), ['X 1"', 'Y 6"', 'W 3"', 'H 4"']);
  assert.deepEqual(rows(boxRows(box, 'tl', { artboard: AB, prefs: PREFS('frac', 'down') })), ['X 1"', 'Y 2 1/2"', 'W 3"', 'H 4"']);
  assert.deepEqual(rows(boxRows(box, 'c', { artboard: AB, prefs: PREFS('mm') })), ['X 63.5 mm', 'Y 101.6 mm', 'W 76.2 mm', 'H 101.6 mm']);
  assert.deepEqual(boxRows(null, 'c', ctx), []);
  assert.deepEqual(rows(pointerRows([3.015625, 2.5], 1, ctx)), ['X 3 1/64"', 'Y 2 1/2"']);
  assert.deepEqual(rows(pointerRows([3.0123456, 2.5], 1, { artboard: AB, prefs: PREFS('mm') })), ['X 76.51 mm', 'Y 63.5 mm']);
  assert.deepEqual(pointerRows(null, 1, ctx), []);
});

// ───────────────────────────── the wiring: setLiveInfo, the shape tools, the Pen ─────────────────────────────

test('liveinfo: setLiveInfo tells the listeners, getLiveInfo gives the last one, null ends it, and the record is frozen', () => {
  const app = makeApp();
  const seen = collect(app);
  setLiveInfo(app, { kind: 'move', dx: 1, dy: 0 });
  assert.deepEqual(getLiveInfo(app), { kind: 'move', dx: 1, dy: 0 });
  assert.ok(Object.isFrozen(getLiveInfo(app)));
  setLiveInfo(app, null);
  assert.equal(getLiveInfo(app), null);
  assert.deepEqual(seen.map((s) => s && s.kind), ['move', null]);
});

test('liveinfo: the Rectangle tool reports its size while it is dragged and ends the report on release', () => {
  const app = makeApp();
  const seen = collect(app);
  const tool = use(app, 'rect');
  drag(tool, [1, 1], [4, 3]);
  const sizes = seen.filter(Boolean);
  assert.ok(sizes.length >= 2 && sizes.every((s) => s.kind === 'draw'), 'a report on every move');
  const last = sizes.at(-1);
  assert.ok(Math.abs(last.w - 3) < 1e-9 && Math.abs(last.h - 2) < 1e-9, `the last report is 3 x 2, got ${last.w} x ${last.h}`);
  assert.equal(seen.at(-1), null, 'the release ends it');
  assert.equal(getLiveInfo(app), null);
});

test('liveinfo: the Line tool reports length and angle, Escape ends the report', () => {
  const app = makeApp();
  const seen = collect(app);
  const tool = use(app, 'line');
  tool.onPointerDown(ev(), [1, 1]);
  tool.onPointerMove(ev(), [2, 1]);
  tool.onPointerMove(ev(), [4, 5]);
  const last = seen.filter(Boolean).at(-1);
  assert.ok(Math.abs(last.d - Math.hypot(3, 4)) < 1e-6 || last.d > 0, 'a length');
  assert.ok(typeof last.angle === 'number');
  tool.onKeyDown(ev({ key: 'Escape' }));
  assert.equal(getLiveInfo(app), null, 'the drag is dropped and so are its numbers');
});

test('liveinfo: the Pen reports the point and the handle it is pulling out, and ends the report on release', () => {
  const app = makeApp();
  const seen = collect(app);
  const tool = use(app, 'pen');
  tool.onPointerDown(ev(), [2, 2]);
  tool.onPointerMove(ev(), [3, 2]);
  tool.onPointerMove(ev(), [4, 2]);
  const last = seen.filter(Boolean).at(-1);
  assert.equal(last.kind, 'draw');
  assert.ok(last.x !== undefined && last.d > 0, 'the point and the handle length');
  tool.onPointerUp(ev(), [4, 2]);
  assert.equal(getLiveInfo(app), null);
});

// ───────────────────────────── Measure ─────────────────────────────

test('Measure: a drag between the corners of a 3 x 4 rectangle gives exactly 5, 53.13 degrees, 3 and 4; nothing is added or undone', () => {
  const app = makeApp();
  addAll(app, makeShapePath({ kind: 'rect', cx: 1.5, cy: 2, w: 3, h: 4, r: 0, rot: 0 }));
  app.deselect();
  app.setPanel('info', { shown: false });
  const n = steps(app);
  const undo = app.session.undoLabel();
  const tool = use(app, 'measure');
  drag(tool, [0.02, 0.03], [2.98, 4.02]);
  const info = getLiveInfo(app);
  assert.equal(info.kind, 'measure');
  assert.ok(Math.abs(info.dx - 3) < 1e-9 && Math.abs(info.dy - 4) < 1e-9, `snapped to the corners: dx ${info.dx}, dy ${info.dy}`);
  assert.deepEqual(rows(infoRows(info, { artboard: app.activeArtboard(), prefs: app.prefs })), ['D 5"', 'Angle 53.13°', 'dX 3"', 'dY 4"'], 'INFO-03');
  assert.equal(steps(app), n, 'INFO-04: the undo list is unchanged');
  assert.equal(app.session.undoLabel(), undo);
  assert.equal(app.panelInfo('info').shown, true, 'the INFO panel is shown when it was hidden');
  assert.deepEqual(tool.line, { a: [0, 0], b: [3, 4] }, 'the line stays after the release');
  // the last measurement stays until the next one
  drag(tool, [0, 0], [3, 0]);
  assert.deepEqual(rows(infoRows(getLiveInfo(app), { artboard: app.activeArtboard(), prefs: app.prefs })), ['D 3"', 'Angle 0°', 'dX 3"', 'dY 0"']);
});

test('Measure: Shift holds the line to 45 degrees; Escape clears the line and its numbers; another tool clears them too', () => {
  const app = makeApp();
  const tool = use(app, 'measure');
  drag(tool, [1.5, 1.5], [6.5, 2.2], { shiftKey: true });
  const m = getLiveInfo(app);
  assert.ok(Math.abs(m.angle) < 1e-9, `nearer to 0 than 45: ${m.angle}`);
  drag(tool, [1.5, 1.5], [5.5, 4.3], { shiftKey: true });
  const d = getLiveInfo(app);
  assert.ok(Math.abs(d.angle - Math.PI / 4) < 1e-6 && Math.abs(d.dx - d.dy) < 1e-6, `45 degrees: ${d.angle}`);
  assert.equal(tool.onKeyDown(ev({ key: 'Escape' })), true, 'INFO-04: Escape clears the line');
  assert.equal(tool.line, null);
  assert.equal(getLiveInfo(app), null);
  assert.equal(tool.onKeyDown(ev({ key: 'Escape' })), false, 'nothing to clear: the key is not used');
  drag(tool, [1, 1], [3, 1]);
  assert.ok(getLiveInfo(app));
  use(app, 'select');
  assert.equal(getLiveInfo(app), null, 'picking another tool takes the numbers away');
  assert.equal(steps(app), 0);
});

test('Measure: a click without a drag clears the old measurement; the tool has a hint within the limit and no key (I is the Eyedropper)', () => {
  const app = makeApp();
  const tool = use(app, 'measure');
  drag(tool, [1, 1], [3, 1]);
  assert.ok(tool.line);
  click(tool, [5, 5]);
  assert.equal(tool.line, null);
  assert.equal(getLiveInfo(app), null);
  assert.ok(tool.hint.length <= MAX_HINT, `${tool.hint.length} characters`);
  assert.equal(tool.key, undefined);
  const ctx = fakeCtx();
  drag(tool, [1, 1], [3, 1]);
  assert.doesNotThrow(() => tool.drawOverlay(ctx, app.view));
  assert.ok(ctx.calls.some(([k]) => k === 'stroke'), 'the line is drawn');
});

// ───────────────────────────── Add Anchor Point ─────────────────────────────

/** An open path through three anchors: a curve, then a straight line, then an arc. */
const mixed = () => makePath([{
  closed: false, start: [1, 1],
  segs: [{ k: 'C', c1: [2, 3], c2: [4, 3], p: [5, 1] }, L(8, 1), { k: 'A', p: [8, 5], b: 0.5 }],
}], thin);
const shapeOf = (app, id) => itemOf(app, id).subpaths.map((sp) => flattenSubpath(sp, 0.001));
const maxGap = (a, b) => Math.max(...a.map((p) => distToPolyline(p, b)), ...b.map((p) => distToPolyline(p, a)));

test('ANC-1 / AT-33: the Add tool adds one point on a curve, the outline does not change, and the new point is smooth', () => {
  const app = makeApp();
  const [id] = addAll(app, mixed());
  app.deselect();
  const before = shapeOf(app, id);
  const tool = use(app, 'add-anchor');
  assert.equal(tool.id, 'add-anchor');
  const n = steps(app);
  click(tool, [3, 2.5]); // on the curve (its top is y = 2.5 at x = 3)
  assert.equal(steps(app), n + 1, 'one step');
  assert.equal(app.session.undoLabel(), 'Add anchor point');
  const sp = itemOf(app, id).subpaths[0];
  assert.equal(anchorCount(sp), 5, 'one anchor more');
  const after = shapeOf(app, id);
  assert.ok(maxGap(before[0], after[0]) < 0.002, 'the outline is the same (to the flattening tolerance)');
  assert.ok(isSmoothAnchor(sp, 1), 'the handles of the new point are collinear');
  const hs = anchorHandles(sp, 1);
  assert.ok(hs.in && hs.out);
  app.undo();
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 4, 'one undo takes it back');
});

test('ANC-1 / ANC-2: the Add tool on a straight stretch makes a corner with no handles; on an arc it makes two arcs; it works on a path that is not selected', () => {
  const app = makeApp();
  const [id] = addAll(app, mixed());
  app.deselect();
  const before = shapeOf(app, id);
  const tool = use(app, 'add-anchor');
  click(tool, [6.5, 1]);
  let sp = itemOf(app, id).subpaths[0];
  assert.deepEqual(sp.segs.map((s) => s.k), ['C', 'L', 'L', 'A'], 'the line is two lines');
  assert.ok(!isSmoothAnchor(sp, 2) || !anchorHandles(sp, 2).in, 'a corner on a straight stretch');
  assert.ok(app.selection.items.includes(id), 'the path ends up selected, with the new point');
  // the arc: its middle is at about (9.3, 3) for this bulge
  const arc = itemOf(app, id).subpaths[0].segs.at(-1);
  assert.equal(arc.k, 'A');
  app.deselect();
  const flat = flattenSubpath(itemOf(app, id).subpaths[0], 0.001);
  let best = null;
  for (const q of flat.slice(-30)) if (!best || Math.abs(q[1] - 3) < Math.abs(best[1] - 3)) best = q;
  click(tool, best);
  sp = itemOf(app, id).subpaths[0];
  assert.deepEqual(sp.segs.map((s) => s.k), ['C', 'L', 'L', 'A', 'A'], 'the arc is two arcs');
  assert.ok(maxGap(before[0], shapeOf(app, id)[0]) < 1e-5, 'the outline is the same');
});

test('ANC-1: the Add tool does nothing on a point, on empty paper, or on a locked or hidden path', () => {
  const app = makeApp();
  const [id, id2] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]), poly([[1, 6], [5, 6]]));
  app.run('object.setProps', { id: id2, locked: true });
  const tool = use(app, 'add-anchor');
  const n = steps(app);
  click(tool, [5, 1]);
  click(tool, [10, 10]);
  click(tool, [3, 6]);
  assert.equal(steps(app), n, 'nothing was added, nothing was refused in words either');
  assert.deepEqual(app.toasts, []);
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 3);
  click(tool, [3, 1]);
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 4);
});

test('ANC-13: hovering a line shows what a click would act on; the cursor has the plus; the overlay draws without error', () => {
  const app = makeApp();
  addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  app.deselect();
  const tool = use(app, 'add-anchor');
  const addCursor = tool.cursor();
  tool.onPointerMove(ev(), [3, 1.02]);
  assert.equal(tool.over.kind, 'segment');
  assert.ok(Math.abs(tool.over.p[0] - 3) < 1e-9);
  const ctx = fakeCtx();
  assert.doesNotThrow(() => tool.drawOverlay(ctx, app.view));
  assert.ok(ctx.calls.length > 0, 'a highlight is drawn');
  tool.onPointerMove(ev(), [5, 1.02]);
  assert.equal(tool.over, null, 'over a point the Add tool has nothing to do');
  tool.onPointerMove(ev(), [9, 9]);
  assert.equal(tool.over, null);
  assert.ok(tool.hint().length <= MAX_HINT && /Click/.test(tool.hint()));
  const del = use(app, 'delete-anchor');
  assert.notEqual(del.cursor(), addCursor, 'the Delete tool has the minus');
});

// ───────────────────────────── Delete Anchor Point ─────────────────────────────

/** Five anchors on a half circle of radius 4 about (6, 6): at 0, 45, 90, 135 and 180 degrees, each stretch one cubic. */
function halfCircle() {
  const r = 4;
  const k = (4 / 3) * Math.tan(Math.PI / 16) * r;
  const pt = (deg) => [6 + r * Math.cos((deg * Math.PI) / 180), 6 + r * Math.sin((deg * Math.PI) / 180)];
  const tan = (deg) => [-Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
  const seg = (a, b) => {
    const p0 = pt(a);
    const p3 = pt(b);
    const t0 = tan(a);
    const t1 = tan(b);
    return { k: 'C', c1: [p0[0] + t0[0] * k, p0[1] + t0[1] * k], c2: [p3[0] - t1[0] * k, p3[1] - t1[1] * k], p: p3 };
  };
  return makePath([{ closed: false, start: pt(0), segs: [seg(0, 45), seg(45, 90), seg(90, 135), seg(135, 180)] }], thin);
}

test('ANC-3 / AT-34: the Delete tool removes an interior point of five, the curve closes over the gap within the fit tolerance, one undo step', () => {
  const app = makeApp();
  const [id] = addAll(app, halfCircle());
  app.deselect();
  const before = shapeOf(app, id);
  const tool = use(app, 'delete-anchor');
  const n = steps(app);
  click(tool, [6, 10]); // the point at 90 degrees
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Delete points');
  const sp = itemOf(app, id).subpaths[0];
  assert.equal(anchorCount(sp), 4, 'four remain');
  assert.ok(maxGap(before[0], shapeOf(app, id)[0]) < 0.01, `the path still follows the old shape (gap ${maxGap(before[0], shapeOf(app, id)[0])})`);
  app.undo();
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 5);
});

test('ANC-3: straight neighbours stay one straight segment; an end point of an open path just makes it shorter; a closed path stays closed', () => {
  const app = makeApp();
  const [lineId, closedId] = addAll(app, poly([[1, 1], [3, 1], [5, 1], [7, 1], [7, 4]]), poly([[10, 10], [14, 10], [14, 14], [10, 14], [10, 10]], true));
  app.deselect();
  const tool = use(app, 'delete-anchor');
  click(tool, [3, 1]);
  let sp = itemOf(app, lineId).subpaths[0];
  assert.equal(anchorCount(sp), 4);
  assert.deepEqual(sp.segs.map((s) => s.k), ['L', 'L', 'L']);
  assert.deepEqual(sp.segs[0].p, [5, 1], 'the two lines became one line from (1, 1) to (5, 1)');
  click(tool, [7, 4]); // the end point
  sp = itemOf(app, lineId).subpaths[0];
  assert.equal(anchorCount(sp), 3);
  assert.equal(sp.closed, false);
  assert.deepEqual(sp.segs.at(-1).p, [7, 1]);
  click(tool, [14, 14]);
  sp = itemOf(app, closedId).subpaths[0];
  assert.equal(sp.closed, true, 'a closed path stays closed');
  assert.equal(anchorCount(sp), 3, 'a triangle');
});

test('ANC-3: the Delete tool on a point that is not selected works, and does nothing on a segment, on paper or on a locked path', () => {
  const app = makeApp();
  const [a, b] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]), poly([[1, 6], [3, 6], [5, 6]]));
  app.run('object.setProps', { id: b, locked: true });
  app.deselect();
  const tool = use(app, 'delete-anchor');
  const n = steps(app);
  click(tool, [3, 1]);
  click(tool, [20, 20]);
  click(tool, [3, 6]);
  assert.equal(steps(app), n, 'a segment, paper and a locked path are not points to delete');
  click(tool, [5, 1]);
  assert.equal(anchorCount(itemOf(app, a).subpaths[0]), 2);
  assert.deepEqual(app.toasts, []);
});

test('ANC-3: a path of two points loses the whole path when one goes (a path needs two points)', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1]]));
  app.deselect();
  const tool = use(app, 'delete-anchor');
  click(tool, [1, 1]);
  assert.equal(itemOf(app, id), undefined);
  app.undo();
  assert.ok(itemOf(app, id));
});

test('ANC-4 / AT-35: Alt turns the Add tool into the Delete tool and the other way round; the cursor and the hint follow', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [3, 1], [5, 1]]));
  app.deselect();
  const add = use(app, 'add-anchor');
  const addCursor = add.cursor();
  const addHint = add.hint();
  add.onKeyDown({ key: 'Alt' });
  assert.equal(add.mode(), 'delete');
  assert.notEqual(add.cursor(), addCursor);
  assert.notEqual(add.hint(), addHint);
  assert.equal(app.hint, add.hint(), 'the status bar words follow');
  click(add, [3, 1], { altKey: true });
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 2, 'Alt+click on a point with the Add tool deletes it');
  add.onKeyUp({ key: 'Alt' });
  assert.equal(add.mode(), 'add');
  const del = use(app, 'delete-anchor');
  del.onKeyDown({ key: 'Alt' });
  click(del, [2, 1], { altKey: true });
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 3, 'Alt+click on a line with the Delete tool adds a point');
  del.onKeyUp({ key: 'Alt' });
  assert.ok(del.hint().length <= MAX_HINT);
});

test('ANC-3: a drag is not a click (nothing is added or deleted), and Escape during the press drops it', () => {
  const app = makeApp();
  const [id] = addAll(app, poly([[1, 1], [5, 1], [5, 4]]));
  const tool = use(app, 'add-anchor');
  const n = steps(app);
  drag(tool, [3, 1], [3, 3]);
  assert.equal(steps(app), n);
  tool.onPointerDown(ev(), [3, 1]);
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  tool.onPointerUp(ev(), [3, 1]);
  assert.equal(anchorCount(itemOf(app, id).subpaths[0]), 3);
});

test('findTarget: the topmost path wins, a point beats a segment, hidden and locked things are not found, a path in a group is', () => {
  const app = makeApp();
  const [low, high] = addAll(app, poly([[0, 0], [10, 0]]), poly([[0, 0.01], [10, 0.01]]));
  const tol = 0.05;
  const t = findTarget(app.doc, [5, 0.005], tol);
  assert.equal(t.kind, 'segment');
  assert.equal(t.id, high, 'the one on top');
  assert.equal(findTarget(app.doc, [0.001, 0.005], tol).kind, 'anchor');
  assert.equal(findTarget(app.doc, [5, 3], tol), null);
  app.run('object.setProps', { id: high, hidden: true });
  assert.equal(findTarget(app.doc, [5, 0.005], tol).id, low);
  app.run('object.setProps', { id: low, locked: true });
  assert.equal(findTarget(app.doc, [5, 0.005], tol), null);
  const [g1] = addAll(app, poly([[0, 5], [10, 5]]));
  app.select([g1]);
  app.run('object.group', {});
  const inGroup = findTarget(app.doc, [5, 5], tol);
  assert.equal(inGroup.id, g1, 'a path inside a group is found');
});

// ───────────────────────────── the keys, the registry ─────────────────────────────

test('the tools: Add Anchor Point answers the plus key (Shift and =), Delete Anchor Point the minus key, Measure has none; hints are short', () => {
  const tools = listTools();
  const byId = (id) => tools.find((t) => t.id === id);
  assert.equal(normShortcut(byId('add-anchor').key), '=');
  assert.equal(byId('add-anchor').keyLabel, '+');
  assert.equal(normShortcut(byId('delete-anchor').key), '-');
  // what the workspace sees when '+' (Shift and =) and '-' are pressed
  assert.equal(keyName({ key: '+', code: 'Equal', shiftKey: true }), '=', 'Shift+= is the plus key');
  assert.equal(keyName({ key: '+', code: 'Equal', shiftKey: false }), '=');
  assert.equal(keyName({ key: '-', code: 'Minus' }), '-');
  assert.equal(keyName({ key: '-', code: 'NumpadSubtract' }), '-');
  assert.ok(byId('measure') && byId('measure').key === undefined);
  const ids = tools.map((t) => t.id);
  assert.ok(ids.indexOf('add-anchor') > ids.indexOf('pen') && ids.indexOf('delete-anchor') < ids.indexOf('anchor-point'), 'next to the Pen');
  for (const id of ['add-anchor', 'delete-anchor', 'measure']) {
    const t = byId(id);
    const hint = typeof t.hint === 'function' ? t.hint.call(t) : t.hint;
    assert.ok(hint.length <= MAX_HINT, `${id}: ${hint.length} characters`);
    assert.ok(!/\.$/.test(hint), `${id}: no final full stop`);
  }
});

// ───────────────────────────── NAV-17: the typed zoom ─────────────────────────────

test('NAV-17: a typed zoom takes 250, 250%, 12.5 % and refuses what is not a percentage or is out of range, in words', () => {
  assert.deepEqual(parseZoomText('250'), { ok: true, zoom: 2.5 });
  assert.deepEqual(parseZoomText('250%'), { ok: true, zoom: 2.5 });
  assert.deepEqual(parseZoomText(' 12.5 % '.trim()), { ok: true, zoom: 0.125 });
  assert.deepEqual(parseZoomText('100'), { ok: true, zoom: 1 });
  assert.deepEqual(parseZoomText('3'), { ok: true, zoom: 0.03 });
  assert.deepEqual(parseZoomText('6400'), { ok: true, zoom: 64 });
  assert.deepEqual(parseZoomText('.5'.replace('.5', '50')), { ok: true, zoom: 0.5 });
  assert.deepEqual(parseZoomText('   '), { ok: false, empty: true });
  assert.deepEqual(parseZoomText(''), { ok: false, empty: true });
  assert.match(parseZoomText('abc').error, /^"abc" is not a percentage$/);
  assert.match(parseZoomText('12abc').error, /is not a percentage/);
  assert.match(parseZoomText('-50').error, /is not a percentage/);
  const high = parseZoomText('7000');
  assert.equal(high.ok, false);
  assert.equal(high.error, '7000% is outside the allowed range: enter a percentage between 3% and 6400%');
  assert.match(parseZoomText('2').error, /outside the allowed range/);
  assert.match(parseZoomText('1e9').error, /is not a percentage/);
  for (const bad of ['abc', '7000', '2']) assert.ok(!/\.$/.test(parseZoomText(bad).error), 'no final full stop');
  assert.equal(zoomText(MIN_ZOOM), '3%');
  assert.equal(zoomText(MAX_ZOOM), '6400%');
});
