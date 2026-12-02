// Pass 2, agent P2A: guides (RUL-04..07, RUL-10, SG-09), the ruler origin (RUL-08) and what they touch. The browser flow
// e2e/editor-pass2-guides.mjs proves the same with a real mouse and keyboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSession, replayJournal } from '../src/core/engine.js';
import { createDoc, makeShapePath, makePath, validateDoc, findGuide, GUIDE_AXES } from '../src/core/doc/model.js';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { exportSVG } from '../src/core/io/svg-export.js';
import { exportDXF } from '../src/core/io/dxf-export.js';
import { exportPDF } from '../src/core/io/pdf-export.js';
import { snapKeys, snapAlong, guideLines, buildIndex, collectTargets, createSnapper, gridSpec } from '../src/app/snap.js';
import { App } from '../src/app/app.js';
import {
  guideState, setGuidesVisible, setGuidesLocked, guidesVisible, guidesLocked, originPoint, displayArtboard, installOrigin,
  guideReading, guideAtReading, nearestTick, pickGuide, GUIDE_PX,
} from '../src/app/guides.js';

const fresh = (w = 24, h = 12) => createSession({ doc: createDoc({ w, h }) });
const rect = (x, y, w, h) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, { fill: { color: '#cc0000' }, stroke: null });
const line = (a, b) => makePath([{ closed: false, start: a, segs: [{ k: 'L', p: b }] }], { fill: null, stroke: { color: '#000000', width: 0.01 } });
const run = (s, id, params) => {
  const r = s.execute(id, params);
  assert.equal(r.ok, true, `${id} ${JSON.stringify(params)}: ${r.error}`);
  assert.deepEqual(validateDoc(s.doc), [], `${id} left an invalid document`);
  return r;
};
const refuses = (s, id, params, re) => {
  const doc = s.doc;
  const n = s.journal.length;
  const r = s.execute(id, params);
  assert.equal(r.ok, false, `${id} ${JSON.stringify(params)} should be refused`);
  assert.match(r.error, re);
  assert.equal(s.doc, doc);
  assert.equal(s.journal.length, n);
};
const guides = (s) => s.doc.guides || [];

// ───────────────────────────── the commands ─────────────────────────────

test('RUL-04: guide.add makes a horizontal or a vertical guide at an exact place, one undo step "Add guide"', () => {
  const s = fresh();
  assert.equal(s.doc.guides, undefined, 'a new drawing has no guides list until the first guide');
  run(s, 'guide.add', { axis: 'h', at: 24 });
  run(s, 'guide.add', { axis: 'v', at: 3.0625 });
  assert.equal(guides(s).length, 2);
  assert.deepEqual(guides(s).map((g) => [g.axis, g.at]), [['h', 24], ['v', 3.0625]]);
  assert.ok(guides(s).every((g) => /^gd\d+$/.test(g.id)));
  assert.equal(new Set([...guides(s).map((g) => g.id), 'ab1', 'L1']).size, 4, 'ids are unique in the drawing');
  assert.equal(s.undoLabel(), 'Add guide');
  assert.ok(s.undo());
  assert.equal(guides(s).length, 1);
  assert.ok(s.undo());
  assert.equal(guides(s).length, 0);
  assert.ok(s.redo() && s.redo());
  assert.equal(guides(s).length, 2);
  assert.deepEqual(GUIDE_AXES, ['h', 'v']);
});

test('guide.add refuses a bad axis, a position that is no number, and a second guide at the same place', () => {
  const s = fresh();
  refuses(s, 'guide.add', { axis: 'x', at: 1 }, /axis must be one of h, v/);
  refuses(s, 'guide.add', { axis: 'h', at: '3' }, /at must be a number/);
  refuses(s, 'guide.add', { axis: 'h', at: NaN }, /at must be a number/);
  refuses(s, 'guide.add', {}, /axis must be/);
  run(s, 'guide.add', { axis: 'h', at: 5 });
  refuses(s, 'guide.add', { axis: 'h', at: 5 }, /guide there already/);
  run(s, 'guide.add', { axis: 'v', at: 5 }); // the other direction is another line
});

test('RUL-06: guide.move moves a guide along its axis ("Move guide"), refuses an unknown one and a place that has a guide', () => {
  const s = fresh();
  run(s, 'guide.add', { axis: 'h', at: 5 });
  run(s, 'guide.add', { axis: 'h', at: 8 });
  const [a, b] = guides(s);
  run(s, 'guide.move', { id: a.id, at: 6.5 });
  assert.equal(s.undoLabel(), 'Move guide');
  assert.equal(findGuide(s.doc, a.id).guide.at, 6.5);
  assert.equal(findGuide(s.doc, a.id).guide.axis, 'h');
  refuses(s, 'guide.move', { id: a.id, at: 8 }, /guide there already/);
  refuses(s, 'guide.move', { id: 'gd999', at: 1 }, /no guide with the id "gd999"/);
  refuses(s, 'guide.move', { id: b.id, at: 'x' }, /at must be a number/);
  s.undo();
  assert.equal(findGuide(s.doc, a.id).guide.at, 5);
});

test('RUL-06 / RUL-07: guide.delete removes one or several ("Delete guide"), guide.clear removes all ("Clear guides") and refuses when there are none', () => {
  const s = fresh();
  refuses(s, 'guide.clear', {}, /no guides to clear/);
  for (const at of [1, 2, 3, 4]) run(s, 'guide.add', { axis: 'v', at });
  const ids = guides(s).map((g) => g.id);
  run(s, 'guide.delete', { id: ids[0] });
  assert.equal(s.undoLabel(), 'Delete guide');
  assert.deepEqual(guides(s).map((g) => g.id), ids.slice(1));
  run(s, 'guide.delete', { ids: [ids[1], ids[2]] });
  assert.deepEqual(guides(s).map((g) => g.id), [ids[3]]);
  refuses(s, 'guide.delete', { id: 'gd999' }, /no guide with the id/);
  refuses(s, 'guide.delete', {}, /Name the guide/);
  run(s, 'guide.add', { axis: 'h', at: 9 });
  run(s, 'guide.clear', {});
  assert.equal(s.undoLabel(), 'Clear guides');
  assert.deepEqual(guides(s), []);
  s.undo();
  assert.equal(guides(s).length, 2, 'one undo step brings them all back');
});

test('guide.fromObjects (Make Guides): a rectangle gives the four lines of its box, a horizontal line one guide; the objects go; one undo step', () => {
  const s = fresh();
  const ids = run(s, 'object.add', { items: [rect(2, 3, 4, 2), line([1, 7], [9, 7]), line([10, 1], [10, 6])] }).selection.items;
  const r = run(s, 'guide.fromObjects', { ids });
  assert.equal(s.undoLabel(), 'Make guides');
  assert.deepEqual(r.selection.items, []);
  assert.equal(s.doc.layers[0].items.length, 0, 'the objects became guides');
  const got = guides(s).map((g) => `${g.axis}${g.at}`).sort();
  assert.deepEqual(got, ['h3', 'h5', 'h7', 'v10', 'v2', 'v6'].sort());
  s.undo();
  assert.equal(s.doc.layers[0].items.length, 3);
  assert.equal(guides(s).length, 0);
});

test('guide.fromObjects uses the selection, skips a place that has a guide already, and refuses locked objects and an empty selection', () => {
  const s = fresh();
  run(s, 'guide.add', { axis: 'v', at: 2 });
  const [id] = run(s, 'object.add', { items: [rect(2, 3, 4, 2)] }).selection.items;
  run(s, 'guide.fromObjects', {});
  assert.equal(guides(s).length, 4, 'v2 was there: three new guides');
  const t = fresh();
  refuses(t, 'guide.fromObjects', {}, /Nothing is selected/);
  const [lockedId] = run(t, 'object.add', { items: [rect(1, 1, 1, 1)] }).selection.items;
  run(t, 'object.setProps', { id: lockedId, locked: true });
  refuses(t, 'guide.fromObjects', { ids: [lockedId] }, /locked/i);
  assert.ok(id);
});

test('RUL-08: doc.setOrigin sets and resets the ruler origin ("Set ruler origin" / "Reset ruler origin") and refuses a change that is none', () => {
  const s = fresh();
  refuses(s, 'doc.setOrigin', { origin: null }, /already/);
  run(s, 'doc.setOrigin', { origin: [3, 2.5] });
  assert.deepEqual(s.doc.origin, [3, 2.5]);
  assert.equal(s.undoLabel(), 'Set ruler origin');
  refuses(s, 'doc.setOrigin', { origin: [3, 2.5] }, /there already/);
  refuses(s, 'doc.setOrigin', { origin: [1] }, /point/);
  refuses(s, 'doc.setOrigin', { origin: ['a', 1] }, /point/);
  run(s, 'doc.setOrigin', { origin: null });
  assert.equal(s.doc.origin, undefined);
  assert.equal(s.undoLabel(), 'Reset ruler origin');
  s.undo();
  assert.deepEqual(s.doc.origin, [3, 2.5]);
});

test('the journal replays guides and the origin to the same drawing', () => {
  const s = fresh();
  const start = s.doc;
  run(s, 'guide.add', { axis: 'h', at: 4 });
  run(s, 'doc.setOrigin', { origin: [1, 1] });
  const [g] = guides(s);
  run(s, 'guide.move', { id: g.id, at: 5 });
  run(s, 'guide.add', { axis: 'v', at: 2 });
  run(s, 'guide.delete', { id: g.id });
  assert.deepEqual(replayJournal(start, s.journal).doc, s.doc);
});

// ───────────────────────────── the document check ─────────────────────────────

test('validateDoc: guides must be a list of { id, axis h|v, at number } with unique ids below the counter; the origin a point or null', () => {
  const ok = () => {
    const d = createDoc();
    d.nextId = 9;
    return d;
  };
  assert.deepEqual(validateDoc(ok()), [], 'no guides at all is valid (a drawing from before guides)');
  const good = ok();
  good.guides = [{ id: 'gd3', axis: 'h', at: 1.5 }, { id: 'gd4', axis: 'v', at: -2 }];
  good.origin = [1, 2];
  assert.deepEqual(validateDoc(good), []);
  const bad = (mut, re) => {
    const d = ok();
    mut(d);
    assert.match(validateDoc(d).join('; '), re);
  };
  bad((d) => { d.guides = 'x'; }, /guides must be a list/);
  bad((d) => { d.guides = [{ id: 'gd3', axis: 'q', at: 1 }]; }, /Guide 1: axis must be h or v/);
  bad((d) => { d.guides = [{ id: 'gd3', axis: 'h', at: '1' }]; }, /Guide 1: position must be a number/);
  bad((d) => { d.guides = [{ id: 'gd3', axis: 'h', at: Infinity }]; }, /position must be a number/);
  bad((d) => { d.guides = [{ axis: 'h', at: 1 }]; }, /no id/);
  bad((d) => { d.guides = [{ id: 'gd3', axis: 'h', at: 1 }, { id: 'gd3', axis: 'v', at: 1 }]; }, /used twice/);
  bad((d) => { d.guides = [{ id: 'gd30', axis: 'h', at: 1 }]; }, /nextId/);
  bad((d) => { d.origin = [1]; }, /origin must be/);
  bad((d) => { d.origin = 'x'; }, /origin must be/);
});

// ───────────────────────────── the file ─────────────────────────────

test('RUL-10: guides and the origin are saved in the .jdv and come back exact', () => {
  const s = fresh();
  run(s, 'object.add', { items: [rect(1, 1, 2, 2)] });
  run(s, 'guide.add', { axis: 'h', at: 24 });
  run(s, 'guide.add', { axis: 'v', at: 1 / 3 });
  run(s, 'guide.add', { axis: 'v', at: 3.0625 });
  run(s, 'doc.setOrigin', { origin: [2.125, 7 / 3] });
  const text = serializeDoc(s.doc);
  const back = parseJdv(text);
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.doc, JSON.parse(JSON.stringify(s.doc)));
  assert.deepEqual(back.doc.guides.map((g) => g.at), [24, 1 / 3, 3.0625], 'positions exact');
  assert.deepEqual(back.doc.origin, [2.125, 7 / 3]);
  // a session started from the file keeps working: the next id does not collide
  const s2 = createSession({ doc: back.doc });
  run(s2, 'guide.add', { axis: 'h', at: 2 });
  assert.equal(new Set(guides(s2).map((g) => g.id)).size, 4);
});

test('a drawing from before guides opens unchanged and is written without a guides list', () => {
  const doc = createDoc({ w: 8, h: 6 });
  const text = serializeDoc(doc);
  assert.equal(text, JSON.stringify({ format: 'jdvector', version: 1, doc }, null, 1));
  assert.ok(!text.includes('guides') && !text.includes('origin'));
  const back = parseJdv(text);
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.doc, doc);
  assert.equal(back.doc.guides, undefined);
});

test('a damaged guides list or origin never makes the file unreadable: the bad parts are left out and the user is told', () => {
  const make = (mut) => {
    const d = createDoc();
    mut(d);
    return parseJdv(JSON.stringify({ format: 'jdvector', version: 1, doc: d }));
  };
  let r = make((d) => { d.guides = 'oops'; });
  assert.ok(r.doc);
  assert.deepEqual(r.doc.guides, []);
  assert.match(r.warnings.join(' '), /guides in this file could not be read/);
  r = make((d) => { d.nextId = 9; d.guides = [{ id: 'gd3', axis: 'h', at: 1 }, { id: 'gd3', axis: 'h', at: 2 }, { id: 'gd5', axis: 'z', at: 2 }, null, { id: 'gd6', axis: 'v', at: 'a' }]; });
  assert.deepEqual(r.doc.guides, [{ id: 'gd3', axis: 'h', at: 1 }]);
  assert.match(r.warnings.join(' '), /4 of the guides could not be read/);
  assert.deepEqual(validateDoc(r.doc), []);
  r = make((d) => { d.origin = [1, 'x']; });
  assert.ok(r.doc);
  assert.equal(r.doc.origin, undefined);
  assert.match(r.warnings.join(' '), /ruler origin/);
  r = make((d) => { d.nextId = 2; d.guides = [{ id: 'gd40', axis: 'h', at: 1 }]; });
  assert.ok(r.doc.nextId > 40, 'the counter is lifted above a guide id');
});

test('the .jdv reader still never throws: a file cut off at every position', () => {
  const s = fresh();
  run(s, 'guide.add', { axis: 'h', at: 24 });
  run(s, 'doc.setOrigin', { origin: [1, 1] });
  const text = serializeDoc(s.doc);
  for (let i = 0; i < text.length; i += 7) {
    const r = parseJdv(text.slice(0, i));
    assert.ok(r.doc === null || typeof r.doc === 'object');
    assert.ok(Array.isArray(r.warnings));
  }
});

test('guides are not exported: SVG, DXF and PDF come out the same with and without them', async () => {
  const s = fresh(10, 8);
  run(s, 'object.add', { items: [rect(1, 1, 3, 2), makeShapePath({ kind: 'ellipse', cx: 6, cy: 4, rx: 1, ry: 1, rot: 0 })] });
  const before = s.doc;
  run(s, 'guide.add', { axis: 'h', at: 2 });
  run(s, 'guide.add', { axis: 'v', at: 3 });
  run(s, 'doc.setOrigin', { origin: [2, 2] });
  assert.equal(exportSVG(s.doc), exportSVG(before));
  assert.equal(exportDXF(s.doc).text, exportDXF(before).text);
  const a = await exportPDF(s.doc, { date: new Date(0) });
  const b = await exportPDF(before, { date: new Date(0) });
  assert.deepEqual(Buffer.from(a), Buffer.from(b));
  // the picture (PNG) is drawn by renderDoc, which does not know guides
  assert.ok(!/guide/i.test(fs.readFileSync(new URL('../src/app/render.js', import.meta.url), 'utf8')));
});

// ───────────────────────────── snapping to guides ─────────────────────────────

test('SG-09: a point within the distance of a guide is pulled onto it, one axis at a time', () => {
  const doc = createDoc();
  doc.guides = [{ id: 'gd2', axis: 'v', at: 5 }, { id: 'gd3', axis: 'h', at: 3 }];
  const lines = guideLines(doc);
  assert.deepEqual(lines, [{ axis: 0, at: 5 }, { axis: 1, at: 3 }]);
  const idx = buildIndex([]);
  let r = snapKeys(idx, [[5.03, 1]], { tol: 0.05, lines });
  assert.deepEqual([r.x, r.y, r.tx, r.how[0]], [true, false, 5, 'guide']);
  assert.ok(Math.abs(r.dx + 0.03) < 1e-12 && r.dy === 0);
  r = snapKeys(idx, [[5.03, 2.98]], { tol: 0.05, lines });
  assert.deepEqual([r.x, r.y, r.tx, r.ty], [true, true, 5, 3], 'both guides at once: the crossing');
  r = snapKeys(idx, [[5.2, 3.2]], { tol: 0.05, lines });
  assert.deepEqual([r.x, r.y], [false, false], 'too far');
  r = snapKeys(idx, [[5.02, 1], [8, 8]], { tol: 0.05, lines, points: false, guides: false });
  assert.equal(r.x, true, 'guides pull even with Smart Guides off');
  assert.deepEqual(guideLines(doc, false), [], 'hidden guides do not pull');
  assert.deepEqual(guideLines(createDoc()), [], 'a drawing without guides');
});

test('SG-09: a caught point beats a guide; a guide beats the Smart Guide line on its axis; the grid fills the other axis', () => {
  const doc = createDoc();
  doc.guides = [{ id: 'gd2', axis: 'v', at: 5.02 }];
  const lines = guideLines(doc);
  const idx = buildIndex([{ p: [5, 5], kind: 'anchor', id: 'p1' }]);
  const hit = snapKeys(idx, [[5.01, 5.01]], { tol: 0.05, lines });
  assert.equal(hit.hit?.kind, 'anchor', 'the anchor wins');
  assert.equal(hit.tx, 5);
  const idx2 = buildIndex([{ p: [5, 9], kind: 'anchor', id: 'p1' }]);
  const r = snapKeys(idx2, [[5.015, 2]], { tol: 0.05, lines, grid: { x: 0, y: 0, step: 0.5 } });
  assert.deepEqual([r.how[0], r.tx], ['guide', 5.02], 'the guide, not the line through the anchor at 5');
  assert.deepEqual([r.how[1], r.ty], ['grid', 2]);
});

test('SG-09: a set of points that moves together is pulled by whichever of its points is nearest a guide (a dragged edge snaps to the guide)', () => {
  const doc = createDoc();
  doc.guides = [{ id: 'gd2', axis: 'v', at: 10 }];
  const keys = [[2, 1], [4, 1], [4, 3], [2, 3]]; // a part 2 wide, its right edge at x = 4
  const r = snapKeys(buildIndex([]), keys.map((k) => [k[0] + 5.98, k[1]]), { tol: 0.05, lines: guideLines(doc) });
  assert.ok(r.x && Math.abs(r.dx - 0.02) < 1e-9 && Math.abs(r.tx - 10) < 1e-12);
});

test('SG-09: a move held to a direction (Shift) is pulled onto a guide as well', () => {
  const doc = createDoc();
  doc.guides = [{ id: 'gd2', axis: 'v', at: 6 }];
  const r = snapAlong(buildIndex([]), [[1, 1]], [1, 0], 4.97, { tol: 0.05, lines: guideLines(doc) });
  assert.ok(r.x && Math.abs(r.s - 5) < 1e-12);
  assert.equal(r.how[0], 'guide');
});

function appWith(guidesList, prefs) {
  const app = new App({ host: null, doc: createDoc({ w: 11, h: 8.5 }), prefs });
  app.toast = () => {};
  app.view.ox = 20;
  app.view.oy = 580;
  installOrigin(app);
  for (const g of guidesList) app.run('guide.add', g);
  return app;
}

test('SG-09: createSnapper pulls a placed point and a moving part onto a guide with Snap to Point; not when Snap to Point is off, not when the master switch is off, not when guides are hidden', () => {
  const app = appWith([{ axis: 'v', at: 5 }, { axis: 'h', at: 3 }], { snapPoints: true, smartGuides: false, snapGrid: false });
  const snap = createSnapper(app, {});
  const px = (inches) => inches * app.view.s;
  const near = [5 + 2 / app.view.s, 3 - 2 / app.view.s]; // two pixels off both guides
  assert.deepEqual(snap.point(near, {}).map((v) => Math.round(v * 1e9) / 1e9), [5, 3]);
  assert.ok(snap.last && snap.last.how.includes('guide'));
  const far = [5 + px(0) + 40 / app.view.s, 1];
  assert.deepEqual(snap.point(far, {}), far);
  const d = snap.move([[1, 1], [3, 1], [3, 2], [1, 2]], [1.98 + 0, 0.5], {}); // right edge at 4.98: 0.02 from the guide at 5
  assert.ok(Math.abs(d[0] - 2) < 1e-9, `the edge lands on the guide: ${d}`);
  app.setPrefs({ snapPoints: false });
  assert.deepEqual(createSnapper(app, {}).point(near, {}), near, 'Snap to Point off: guides do not pull');
  app.setPrefs({ snapPoints: true, snapping: false });
  assert.deepEqual(createSnapper(app, {}).point(near, {}), near, 'the master switch (F3) off');
  app.setPrefs({ snapping: true });
  setGuidesVisible(app, false);
  assert.deepEqual(createSnapper(app, {}).point(near, {}), near, 'hidden guides do not pull');
  setGuidesVisible(app, true);
  assert.notDeepEqual(createSnapper(app, {}).point(near, {}), near);
});

// ───────────────────────────── the program's side ─────────────────────────────

test('hide and lock are view switches kept with the settings, not document changes', () => {
  const app = appWith([{ axis: 'h', at: 2 }]);
  const remembered = [];
  app.remember = (k, v) => remembered.push([k, JSON.parse(JSON.stringify(v))]);
  const steps = app.session.journal.length;
  assert.equal(guidesVisible(app), true);
  assert.equal(guidesLocked(app), false);
  setGuidesVisible(app, false);
  setGuidesLocked(app, true);
  assert.equal(app.session.journal.length, steps, 'no undo step');
  assert.deepEqual(remembered.at(-1), ['guides', { visible: false, locked: true }]);
  assert.equal(guideState(app).selected, null);
  // a new app reads them back from the memo
  const app2 = new App({ host: null, doc: createDoc() });
  app2.memo = { guides: { visible: false, locked: true } };
  assert.equal(guidesVisible(app2), false);
  assert.equal(guidesLocked(app2), true);
});

test('RUL-06 / RUL-07: a guide is picked within a few pixels; a locked or hidden guide cannot be picked (a locked one still can for its menu)', () => {
  const app = appWith([{ axis: 'h', at: 3 }, { axis: 'v', at: 5 }]);
  const [h, v] = app.doc.guides;
  const [sx, sy] = app.view.toScreen([5, 3]);
  assert.equal(pickGuide(app, [sx + 1, sy + 100])?.id, v.id);
  assert.equal(pickGuide(app, [sx + 100, sy - GUIDE_PX + 0.5])?.id, h.id);
  assert.equal(pickGuide(app, [sx + 100, sy - GUIDE_PX - 3]), null);
  setGuidesLocked(app, true);
  assert.equal(pickGuide(app, [sx + 1, sy + 100]), null);
  assert.equal(pickGuide(app, [sx + 1, sy + 100], { includeLocked: true })?.id, v.id);
  setGuidesLocked(app, false);
  setGuidesVisible(app, false);
  assert.equal(pickGuide(app, [sx + 1, sy + 100], { includeLocked: true }), null);
});

test('RUL-05: Shift snaps a guide to the ruler ticks: whole inches at low zoom, finer when zoomed in', () => {
  assert.equal(nearestTick(24.03, { units: 'frac', pxPerIn: 96 }), 24);
  assert.equal(nearestTick(24.47, { units: 'frac', pxPerIn: 96 }), 24.5);
  const fine = nearestTick(24.0471, { units: 'frac', pxPerIn: 2400 });
  assert.ok(Math.abs(fine - 24.046875) < 1e-9, `${fine}`); // 3/64 in
  const mm = nearestTick(10.4 / 25.4, { units: 'mm', pxPerIn: 96 }) * 25.4;
  assert.ok(Math.abs(mm - Math.round(mm)) < 1e-6, `a whole millimeter: ${mm}`);
});

test('RUL-08: the ruler origin moves what the rulers, the X / Y fields and the status bar count from; the artboard itself stays', () => {
  const app = appWith([]);
  const real = app.doc.artboards[0];
  assert.equal(app.activeArtboard(), real, 'no origin: the artboard itself');
  assert.equal(app.baseArtboard(), real);
  app.run('doc.setOrigin', { origin: [3, 2] });
  const ab = app.activeArtboard();
  assert.equal(ab.x, 3);
  assert.equal(ab.y, 2);
  assert.equal(ab.w, real.w);
  assert.equal(app.baseArtboard(), real, 'geometry still uses the sheet');
  assert.equal(app.activeArtboard(), ab, 'the same answer again (the status bar asks on every pointer move)');
  assert.deepEqual(originPoint(app.doc, real), [3, 2]);
  assert.equal(guideReading(app, 'v', 5), 2);
  assert.equal(guideReading(app, 'h', 2), 0);
  assert.equal(guideAtReading(app, 'h', 4), 6);
  // Y-down style counts down from the origin
  app.setPrefs({ coords: 'down' });
  const dn = app.activeArtboard();
  assert.equal(guideReading(app, 'h', 2), 0, 'the origin is 0 either way');
  assert.equal(guideReading(app, 'h', 1), 1, 'one inch below the origin reads +1');
  assert.equal(guideAtReading(app, 'h', 1), 1);
  assert.ok(dn !== ab);
  assert.equal(dn.ox, 3);
  assert.equal(dn.oy, 2);
  // undo: back at the corner
  app.setPrefs({ coords: 'cad' });
  app.undo();
  assert.equal(app.activeArtboard(), app.doc.artboards[0]);
  assert.deepEqual(originPoint(app.doc, app.doc.artboards[0]), [0, 0]);
});

test('RUL-08: the grid counts from the ruler origin', () => {
  const app = appWith([]);
  app.run('doc.setOrigin', { origin: [0.3, 0.1] });
  const spec = gridSpec({ snapGrid: true, gridSize: 1, gridDivisions: 1 }, app.view, app.activeArtboard());
  assert.deepEqual([spec.x, spec.y], [0.3, 0.1]);
  const plain = gridSpec({ snapGrid: true, gridSize: 1, gridDivisions: 1 }, app.view, { x: 2, y: 3, w: 1, h: 1 });
  assert.deepEqual([plain.x, plain.y], [2, 3]);
});

test('installOrigin is safe to call twice and displayArtboard is the artboard itself without an origin', () => {
  const app = appWith([]);
  const f = app.activeArtboard;
  installOrigin(app);
  assert.equal(app.activeArtboard, f);
  const ab = app.doc.artboards[0];
  assert.equal(displayArtboard(ab, {}, {}), ab);
});
