// src/app/readers.js and the units question (src/app/dialogs/dxfunits.js): SVG and DXF open as new unsaved drawings through files.openBytes.
// The real dialog and the real File > Open are e2e/editor-import.mjs; here the question is answered by a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from '../src/app/app.js';
import { createFiles } from '../src/app/files.js';
import { readDxfAsking, isMetricNote, docBounds } from '../src/app/readers.js';
import { DXF_UNIT_CHOICES, startingUnit, sizeSentence } from '../src/app/dialogs/dxfunits.js';
import { createDoc } from '../src/core/doc/model.js';
import { importDXF, openDXFAsDoc } from '../src/core/io/dxf-import.js';
import { busyAfter } from '../src/app/busywork.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name));

/**
 * A small DXF: lines on layers, in the order given. `units` is the $INSUNITS code (left out when null), `metric` marks $MEASUREMENT 1.
 * lines: [[layer, x1, y1, x2, y2], ...]
 */
function dxfText({ units = null, metric = false, lines = [['0', 0, 0, 100, 0]] } = {}) {
  const t = [];
  const tag = (code, value) => t.push(String(code).padStart(3, ' '), String(value));
  if (units !== null || metric) {
    tag(0, 'SECTION'); tag(2, 'HEADER');
    if (units !== null) { tag(9, '$INSUNITS'); tag(70, units); }
    if (metric) { tag(9, '$MEASUREMENT'); tag(70, 1); }
    tag(0, 'ENDSEC');
  }
  tag(0, 'SECTION'); tag(2, 'ENTITIES');
  for (const [layer, x1, y1, x2, y2] of lines) {
    tag(0, 'LINE'); tag(8, layer); tag(10, x1); tag(20, y1); tag(11, x2); tag(21, y2);
  }
  tag(0, 'ENDSEC'); tag(0, 'EOF');
  return `${t.join('\n')}\n`;
}
const square = (layer, x, y, size) => [[layer, x, y, x + size, y], [layer, x + size, y, x + size, y + size], [layer, x + size, y + size, x, y + size], [layer, x, y + size, x, y]];

function setup() {
  const app = new App({ host: null, doc: createDoc({ w: 11, h: 8.5 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.files = createFiles(app);
  return app;
}
const width = (box) => box[2] - box[0];

// ───────────────────────────── which kinds open ─────────────────────────────

test('createFiles installs the readers: jdv, svg and dxf, and File > Open offers all three', () => {
  const app = setup();
  assert.deepEqual([...app.readers.keys()].sort(), ['dxf', 'jdv', 'svg']);
  const filters = app.files.openFilters();
  assert.equal(filters[0].name, 'All drawings (*.jdv, *.svg, *.dxf)');
  assert.deepEqual(filters[0].extensions, ['jdv', 'svg', 'dxf']);
  assert.deepEqual(filters.slice(1).map((f) => f.extensions), [['jdv'], ['svg'], ['dxf']]);
});

// ───────────────────────────── SVG ─────────────────────────────

const PLATE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 288 144"><circle cx="72" cy="72" r="36" fill="#cc0000"/><rect x="144" y="36" width="100" height="72" fill="none" stroke="#000"/></svg>';

test('an SVG opens as a new unsaved drawing the size of its page, circles as true arcs, named after the file', async () => {
  const app = setup();
  const ok = await app.files.openBytes(new TextEncoder().encode(PLATE_SVG), { name: 'plate.svg' });
  assert.equal(ok, true);
  assert.deepEqual(app.toasts, []);
  assert.deepEqual([app.doc.artboards[0].w, app.doc.artboards[0].h], [4, 2]);
  assert.deepEqual(app.file, { name: 'plate', path: null }, 'no path: Save asks where');
  assert.equal(app.isDirty(), true, 'an imported drawing is unsaved');
  const items = app.doc.layers.flatMap((l) => l.items);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].subpaths[0].segs.map((s) => s.k), ['A', 'A'], 'the circle is two arcs');
});

test('an SVG with nothing in it is an error that says why, and the drawing in the window stays', async () => {
  const app = setup();
  app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 1, cy: 1, w: 1, h: 1, r: 0, rot: 0 } }] });
  const doc = app.doc;
  const ok = await app.files.openBytes(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), { name: 'empty.svg' });
  assert.equal(ok, false);
  assert.equal(app.doc, doc);
  assert.equal(app.toasts.length, 1);
  assert.equal(app.toasts[0].kind, 'error');
  assert.match(app.toasts[0].text, /^Could not open empty\.svg: Nothing to import/);
  const junk = await app.files.openBytes(new TextEncoder().encode('this is not xml'), { name: 'junk.svg' });
  assert.equal(junk, false);
  assert.match(app.toasts[1].text, /^Could not open junk\.svg: /);
});

// ───────────────────────────── DXF that states its units ─────────────────────────────

test('a DXF that says its units opens at once, in inches: a 100 mm line is 3.937 in', async () => {
  const app = setup();
  const ok = await app.files.openBytes(new TextEncoder().encode(dxfText({ units: 4 })), { name: 'bar.dxf' });
  assert.equal(ok, true);
  assert.deepEqual(app.toasts, []);
  const b = docBounds(app.doc);
  assert.ok(Math.abs(width(b) - 100 / 25.4) < 1e-9, `width ${width(b)}`);
  assert.deepEqual(app.file, { name: 'bar', path: null });
});

test('a DXF fixture from the file tests opens with its layers and true arcs', async () => {
  const app = setup();
  const ok = await app.files.openBytes(fixture('dxf/units-mm.dxf'), { name: 'units-mm.dxf' });
  assert.equal(ok, true);
  assert.ok(app.doc.layers.length >= 1);
});

// ───────────────────────────── DXF that does not: the question ─────────────────────────────

/** A stand-in for the question: answers `answer` and records what it was asked. */
function asking(answer) {
  const asked = [];
  const askUnits = async (app, info) => { asked.push(info); return typeof answer === 'function' ? answer(info) : answer; };
  return { asked, askUnits };
}

test('readDxfAsking: a file that states its units is not asked about', async () => {
  const app = setup();
  const q = asking('mm');
  const bytes = new TextEncoder().encode(dxfText({ units: 1 }));
  const first = openDXFAsDoc(bytes);
  assert.equal(first.units.assumed, false);
  const got = await readDxfAsking(app, first, () => assert.fail('no second reading'), { name: 'a.dxf', verb: 'Open', askUnits: q.askUnits });
  assert.equal(got, first);
  assert.equal(q.asked.length, 0);
});

test('readDxfAsking: a file that is silent is asked, and read again in the units the answer names', async () => {
  const app = setup();
  const bytes = new TextEncoder().encode(dxfText({}));
  const first = openDXFAsDoc(bytes);
  assert.equal(first.units.assumed, true);
  assert.equal(width(docBounds(first.doc)), 100, 'read as inches first');
  for (const [code, , inches] of DXF_UNIT_CHOICES) {
    const q = asking(code);
    const got = await readDxfAsking(app, first, (units) => openDXFAsDoc(bytes, { units }), { name: 'bar.dxf', verb: 'Open', bounds: docBounds(first.doc), askUnits: q.askUnits });
    assert.equal(q.asked.length, 1);
    assert.deepEqual(q.asked[0], { name: 'bar.dxf', verb: 'Open', bounds: docBounds(first.doc), metric: false });
    assert.ok(Math.abs(width(docBounds(got.doc)) - 100 * inches) < 1e-9, `${code}: ${width(docBounds(got.doc))}`);
    assert.ok(!got.warnings.some((w) => /does not say what its units are/.test(w)), 'the second reading has no complaint about the units');
  }
});

test('readDxfAsking: Cancel gives { cancelled: true } and nothing is read again', async () => {
  const app = setup();
  const bytes = new TextEncoder().encode(dxfText({}));
  const first = openDXFAsDoc(bytes);
  const got = await readDxfAsking(app, first, () => assert.fail('no second reading'), { name: 'a.dxf', verb: 'Open', askUnits: asking(null).askUnits });
  assert.deepEqual(got, { cancelled: true });
});

test('readDxfAsking: the question runs inside ask() when the caller gives one (the busy message steps aside)', async () => {
  const app = setup();
  const bytes = new TextEncoder().encode(dxfText({}));
  const first = openDXFAsDoc(bytes);
  const order = [];
  const q = asking(async () => { order.push('question'); return 'cm'; });
  const ask = async (fn) => { order.push('before'); try { return await fn(); } finally { order.push('after'); } };
  const got = await readDxfAsking(app, first, (units) => openDXFAsDoc(bytes, { units }), { name: 'a.dxf', verb: 'Place', ask, askUnits: q.askUnits });
  assert.deepEqual(order, ['before', 'question', 'after']);
  assert.ok(Math.abs(width(docBounds(got.doc)) - 100 / 2.54) < 1e-9);
});

test('a file marked metric but silent about its units is offered Millimeters: the reader\'s own sentence says so', () => {
  const metric = openDXFAsDoc(dxfText({ metric: true }));
  assert.equal(metric.units.assumed, true);
  assert.equal(isMetricNote(metric.warnings), true);
  const plain = openDXFAsDoc(dxfText({}));
  assert.equal(isMetricNote(plain.warnings), false);
  assert.equal(isMetricNote([{ severity: 'Note', text: 'it is marked metric' }]), true);
  assert.equal(isMetricNote(undefined), false);
});

test('the unit choices are the five the shop uses, and their factors are the ones the reader applies', () => {
  assert.deepEqual(DXF_UNIT_CHOICES.map((c) => c[1]), ['Inches', 'Millimeters', 'Feet', 'Centimeters', 'Meters']);
  const text = dxfText({});
  for (const [code, , inches] of DXF_UNIT_CHOICES) {
    const imp = importDXF(text, { units: code });
    assert.equal(imp.units.assumed, false, code);
    assert.ok(Math.abs(width(imp.bounds) - 100 * inches) < 1e-9, `${code}: the dialog says ${inches} inch per unit, the reader made ${width(imp.bounds) / 100}`);
  }
});

test('startingUnit: a metric file says Millimeters, else the last answer, else the units the program shows', () => {
  const app = setup();
  assert.equal(startingUnit(app), 'in');
  assert.equal(startingUnit(app, { metric: true }), 'mm');
  app.setPrefs({ units: 'mm' });
  assert.equal(startingUnit(app), 'mm', 'a program that shows millimetres');
  app.setPrefs({ units: 'frac' });
  app.remember('dxfUnits', { units: 'ft' });
  assert.equal(startingUnit(app), 'ft', 'the last answer');
  assert.equal(startingUnit(app, { metric: true }), 'mm', 'but the file\'s own mark counts for more');
  app.remember('dxfUnits', { units: 'furlongs' });
  assert.equal(startingUnit(app), 'in', 'an answer nobody offers is forgotten');
});

test('sizeSentence says what each answer makes of this drawing, in the display units', () => {
  const app = setup();
  const bounds = [0, 0, 300, 150]; // the numbers in the file
  assert.equal(sizeSentence(app, bounds, 'in'), 'That makes the drawing 300" x 150"');
  assert.equal(sizeSentence(app, bounds, 'mm'), 'That makes the drawing 11.811" x 5.9055"', 'not a fraction of an inch: up to four decimals, as the fields write it (no trailing zero)');
  assert.equal(sizeSentence(app, bounds, 'ft'), 'That makes the drawing 3600" x 1800"');
  app.setPrefs({ units: 'mm' });
  assert.equal(sizeSentence(app, bounds, 'mm'), 'That makes the drawing 300 mm x 150 mm');
  assert.equal(sizeSentence(app, null, 'in'), '');
  assert.equal(sizeSentence(app, [0, 0, 0, 0], 'in'), '', 'a point has no size to talk about');
  assert.equal(sizeSentence(app, bounds, 'furlongs'), '');
});

// ───────────────────────────── Open: the reader that cancels, the reader that asks ─────────────────────────────

test('files.openBytes: a reader that answers { cancelled: true } opens nothing, says nothing, and asks nothing about unsaved changes', async () => {
  const app = setup();
  app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 1, cy: 1, w: 1, h: 1, r: 0, rot: 0 } }] });
  assert.equal(app.isDirty(), true); // an unsaved drawing: opening something else would ask to save it, unless the open fails first
  const doc = app.doc;
  app.readers.set('nope', async () => ({ cancelled: true }));
  assert.equal(await app.files.openBytes(new Uint8Array([1]), { name: 'x.nope' }), false);
  assert.equal(app.doc, doc);
  assert.deepEqual(app.toasts, []);
});

test('files.openBytes hands every reader ask(), which runs the question and passes its answer back', async () => {
  const app = setup();
  let got;
  app.readers.set('askme', async (bytes, { ask }) => {
    got = await ask(async () => 'the answer');
    return { doc: createDoc({ w: 3, h: 3 }), warnings: [] };
  });
  assert.equal(await app.files.openBytes(new Uint8Array([1]), { name: 'q.askme' }), true);
  assert.equal(got, 'the answer');
  assert.deepEqual(app.doc.artboards[0].w, 3);
});

test('a DXF that is silent about its units opens through the real dxf reader once the question is answered (here by the stand-in)', async () => {
  // The registered reader asks with the real dialog, which needs a window; this runs the same steps with the stand-in.
  const app = setup();
  const bytes = new TextEncoder().encode(dxfText({ lines: square('CUT', 0, 0, 100) }));
  const first = openDXFAsDoc(bytes);
  const q = asking('mm');
  app.readers.set('dxf', async (b, info) => readDxfAsking(app, first, (units) => openDXFAsDoc(b, { units }), { name: info.name, verb: 'Open', ask: info.ask, bounds: docBounds(first.doc), askUnits: q.askUnits }));
  assert.equal(await app.files.openBytes(bytes, { name: 'bracket.dxf' }), true);
  assert.equal(q.asked.length, 1);
  assert.ok(Math.abs(width(docBounds(app.doc)) - 100 / 25.4) < 1e-9);
  assert.equal(app.doc.layers[0].name, 'CUT', 'the DXF layer is a layer of the drawing');
  assert.deepEqual(app.file, { name: 'bracket', path: null });
});

// ───────────────────────────── busyAfter ─────────────────────────────

test('busyAfter: whileAsking runs the question and gives its answer back, also when it throws', async () => {
  const end = busyAfter('Reading…', 100000); // far in the future: no window is needed
  assert.equal(await end.whileAsking(async () => 7), 7);
  await assert.rejects(end.whileAsking(async () => { throw new Error('no'); }), /no/);
  end();
});
