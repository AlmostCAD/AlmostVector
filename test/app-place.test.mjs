// src/app/place.js: File > Place puts an SVG or DXF into the open drawing as ONE undo step. The pure plan (where the items go) and
// placeBytes over a window-less app; the real dialog, the real Save/Open dialogs and the pictures are e2e/editor-import.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { planPlacement, placeBytes, placeFile, placeFilters } from '../src/app/place.js';
import { boundsOfItems, centeredOn, moveItems } from '../src/app/placing.js';
import { createDoc, makePath } from '../src/core/doc/model.js';
import { importDXF } from '../src/core/io/dxf-import.js';
import { importSVG } from '../src/core/io/svg-import.js';

const bytes = (text) => new TextEncoder().encode(text);

function dxfText({ units = null, lines = [['0', 0, 0, 100, 0]] } = {}) {
  const t = [];
  const tag = (code, value) => t.push(String(code).padStart(3, ' '), String(value));
  if (units !== null) { tag(0, 'SECTION'); tag(2, 'HEADER'); tag(9, '$INSUNITS'); tag(70, units); tag(0, 'ENDSEC'); }
  tag(0, 'SECTION'); tag(2, 'ENTITIES');
  for (const [layer, x1, y1, x2, y2] of lines) {
    tag(0, 'LINE'); tag(8, layer); tag(10, x1); tag(20, y1); tag(11, x2); tag(21, y2);
  }
  tag(0, 'ENDSEC'); tag(0, 'EOF');
  return `${t.join('\n')}\n`;
}
const square = (layer, x, y, size) => [[layer, x, y, x + size, y], [layer, x + size, y, x + size, y + size], [layer, x + size, y + size, x, y + size], [layer, x, y + size, x, y]];

function windowOf(doc = createDoc({ w: 20, h: 12 })) {
  const app = new App({ host: null, doc });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const allItems = (app) => app.doc.layers.flatMap((l) => l.items);
const round = (v) => Math.round(v * 1e6) / 1e6;
const roundBox = (b) => b.map(round);

// ───────────────────────────── the pure parts ─────────────────────────────

test('placing: bounds of items, moving them, centring them', () => {
  const sq = (x, y) => makePath([{ closed: true, start: [x, y], segs: [{ k: 'L', p: [x + 2, y] }, { k: 'L', p: [x + 2, y + 1] }, { k: 'L', p: [x, y + 1] }, { k: 'L', p: [x, y] }] }], null);
  assert.deepEqual(boundsOfItems([sq(0, 0), sq(5, 5)]), [0, 0, 7, 6]);
  assert.equal(boundsOfItems([]), null);
  const moved = moveItems([sq(0, 0)], 3, -1);
  assert.deepEqual(boundsOfItems(moved), [3, -1, 5, 0]);
  const same = [sq(0, 0)];
  assert.equal(moveItems(same, 0, 1e-12), same, 'no move: the same list');
  const c = centeredOn([sq(0, 0), sq(5, 5)], [10, 10]);
  assert.deepEqual(roundBox(c.bounds), [6.5, 7, 13.5, 13]);
  assert.deepEqual(roundBox(boundsOfItems(c.items)), [6.5, 7, 13.5, 13]);
  assert.deepEqual(centeredOn([], [1, 1]), { items: [], bounds: null });
});

test('planPlacement for a DXF: its (0, 0) is the artboard\'s bottom-left corner, and the DXF layer name is not left on the items', () => {
  const imp = importDXF(dxfText({ units: 1, lines: square('CUT', 1, 1, 3) }));
  const plan = planPlacement('dxf', imp, { artboard: { x: 5, y: 2 } });
  assert.equal(plan.items.length, 1, 'the four lines chain into one closed outline');
  assert.deepEqual(roundBox(plan.bounds), [6, 3, 9, 6]);
  assert.ok(!('layer' in plan.items[0]));
  const flat = planPlacement('dxf', imp, { artboard: undefined });
  assert.deepEqual(roundBox(flat.bounds), [1, 1, 4, 4], 'no artboard: the coordinates as they are');
});

test('planPlacement for a DXF with several layers: one group per layer, named after it, in the file\'s order', () => {
  const imp = importDXF(dxfText({ units: 1, lines: [...square('CUT', 0, 0, 4), ['MARK', 0, 0, 4, 4], ['MARK', 4, 0, 0, 4], ['ETCH', 1, 1, 3, 1]] }));
  assert.equal(imp.layers.length, 3);
  const plan = planPlacement('dxf', imp, { artboard: { x: 0, y: 0 } });
  assert.deepEqual(plan.items.map((g) => [g.type, g.name, g.items.length]), [['group', 'CUT', 1], ['group', 'MARK', 2], ['group', 'ETCH', 1]]);
  assert.ok(plan.items.every((g) => g.items.every((p) => !('layer' in p))));
  assert.deepEqual(roundBox(plan.bounds), [0, 0, 4, 4]);
});

test('planPlacement for an SVG: the middle of what it holds goes to the point given (the middle of the window)', () => {
  const imp = importSVG('<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 288 144"><rect x="0" y="0" width="144" height="72" fill="#00f"/></svg>');
  const plan = planPlacement('svg', imp, { viewCenter: [10, 5] });
  assert.deepEqual(roundBox(plan.bounds), [9, 4.5, 11, 5.5]);
});

test('placeFilters: SVG and DXF together, then each on its own', () => {
  const f = placeFilters();
  assert.deepEqual(f.map((x) => x.extensions), [['svg', 'dxf'], ['svg'], ['dxf']]);
  assert.match(f[0].name, /^Drawings to place/);
});

// ───────────────────────────── placeBytes ─────────────────────────────

const BAR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 288 144"><rect x="0" y="0" width="288" height="144" fill="#00f"/></svg>';

test('placing an SVG: ONE undo step named Place, the new object selected and in the middle of the window, the artboard untouched', async () => {
  const app = windowOf();
  app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 1, cy: 1, w: 1, h: 1, r: 0, rot: 0 } }] });
  const steps = app.session.journal.length;
  const artboard = JSON.stringify(app.doc.artboards);
  assert.equal(await placeBytes(app, bytes(BAR_SVG), { name: 'bar.svg' }), true);
  assert.equal(app.session.journal.length, steps + 1);
  assert.equal(app.session.undoLabel(), 'Place');
  assert.equal(allItems(app).length, 2);
  assert.deepEqual(app.selection.items, [allItems(app)[1].id]);
  const b = app.selectionBounds();
  const centre = app.view.toDoc([app.view.w / 2, app.view.h / 2]);
  assert.ok(Math.abs((b[0] + b[2]) / 2 - centre[0]) < 1e-6 && Math.abs((b[1] + b[3]) / 2 - centre[1]) < 1e-6);
  assert.equal(JSON.stringify(app.doc.artboards), artboard);
  assert.deepEqual(app.toasts, []);
  app.undo();
  assert.equal(allItems(app).length, 1, 'one Undo takes it all out again');
});

test('placing a DXF that states its units: scaled to inches, its (0, 0) on the artboard\'s bottom-left corner, layers as groups', async () => {
  const doc = createDoc({ w: 20, h: 12 });
  doc.artboards[0].x = 100;
  doc.artboards[0].y = 50;
  const app = windowOf(doc);
  const text = dxfText({ units: 4, lines: [...square('CUT', 0, 0, 254), ['MARK', 0, 0, 254, 254]] }); // 254 mm = 10 in
  assert.equal(await placeBytes(app, bytes(text), { name: 'part.dxf' }), true);
  const items = allItems(app);
  assert.deepEqual(items.map((i) => [i.type, i.name]), [['group', 'CUT'], ['group', 'MARK']]);
  assert.deepEqual(roundBox(app.selectionBounds()), [100, 50, 110, 60]);
  assert.equal(app.session.undoLabel(), 'Place');
  assert.deepEqual(app.toasts, []);
  const b = app.view.visibleBounds();
  assert.ok(b[0] <= 100 && b[1] <= 50 && b[2] >= 110 && b[3] >= 60, 'the window moved to show what was placed');
});

test('placing a DXF that does not say its units asks, and places in the units the answer names', async () => {
  for (const [answer, inches] of [['in', 10], ['mm', 10 / 25.4], ['cm', 10 / 2.54], ['ft', 120]]) {
    const app = windowOf();
    const asked = [];
    const askUnits = async (a, info) => { asked.push(info); return answer; };
    const ok = await placeBytes(app, bytes(dxfText({ lines: square('0', 0, 0, 10) })), { name: 'bracket.dxf', askUnits });
    assert.equal(ok, true, answer);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].verb, 'Place');
    assert.equal(asked[0].name, 'bracket.dxf');
    assert.deepEqual(asked[0].bounds, [0, 0, 10, 10], 'the size the file\'s numbers make, for the question to show');
    assert.deepEqual(roundBox(app.selectionBounds()), [0, 0, round(inches), round(inches)].map(round), answer);
  }
});

test('placing a DXF and answering the units question with Cancel changes nothing and says nothing', async () => {
  const app = windowOf();
  const doc = app.doc;
  assert.equal(await placeBytes(app, bytes(dxfText({})), { name: 'a.dxf', askUnits: async () => null }), false);
  assert.equal(app.doc, doc);
  assert.deepEqual(app.toasts, []);
});

test('placing something that can not be placed says why as an error and changes nothing', async () => {
  const app = windowOf();
  const doc = app.doc;
  assert.equal(await placeBytes(app, bytes('x'), { name: 'notes.txt' }), false);
  assert.match(app.toasts[0].text, /^Could not place notes\.txt: AlmostVector places \.svg and \.dxf files\./);
  assert.equal(await placeBytes(app, bytes('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>'), { name: 'empty.svg' }), false);
  assert.match(app.toasts[1].text, /^Could not place empty\.svg: Nothing to import/);
  assert.equal(await placeBytes(app, bytes('not a dxf at all'), { name: 'junk.dxf' }), false);
  assert.match(app.toasts[2].text, /^Could not place junk\.dxf: /);
  assert.equal(await placeBytes(app, bytes(dxfText({ units: 1, lines: [] })), { name: 'bare.dxf' }), false);
  assert.match(app.toasts[3].text, /^Could not place bare\.dxf: /);
  assert.ok(app.toasts.every((t) => t.kind === 'error'));
  assert.equal(app.doc, doc);
  assert.equal(app.session.journal.length, 0);
});

test('placing into a layer that is locked is refused by the command, in its words, and nothing changes', async () => {
  const app = windowOf();
  app.run('layer.setProps', { id: app.doc.layers[0].id, locked: true });
  const steps = app.session.journal.length;
  assert.equal(await placeBytes(app, bytes(BAR_SVG), { name: 'bar.svg' }), false);
  assert.equal(app.session.journal.length, steps);
  assert.equal(app.toasts.length, 1);
  assert.equal(app.toasts[0].kind, 'error');
  assert.match(app.toasts[0].text, /locked/);
});

test('Place in a window that cannot open files says so in plain words, as an error, and changes nothing', async () => {
  const app = windowOf();
  const doc = app.doc;
  assert.equal(await placeFile(app), false);
  assert.deepEqual(app.toasts, [{ text: 'Files cannot be opened in this window', kind: 'error' }]);
  assert.equal(app.doc, doc);
  assert.equal(app.session.journal.length, 0);
});
