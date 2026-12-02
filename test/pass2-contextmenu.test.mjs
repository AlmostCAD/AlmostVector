// Pass 2, agent P2A: the right-click menu of the drawing area (D157, CTX-01..07, ST-96). What it holds for each place, built from the
// catalog by id (ids the catalog does not have are left out, entries that appear later show up), and what the right-click does to the
// selection first. The browser flow e2e/editor-pass2-contextmenu.mjs proves the same with a real mouse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { buildCatalog, SOURCES } from '../src/app/catalog/index.js';
import { contextItems, contextTarget, runCatalogEntry } from '../src/app/contextmenu.js';
import { installOrigin, setGuidesLocked, setGuidesVisible } from '../src/app/guides.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const fill = { fill: { color: '#cc0000' }, stroke: null };
const rect = (x, y, w, h) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, fill);

function makeApp(sources = SOURCES) {
  const app = new App({ host: null, doc: createDoc({ w: 11, h: 8.5 }) });
  app.toast = (t, k) => app.toasts.push([t, k]);
  app.toasts = [];
  app.view.ox = 20;
  app.view.oy = 580;
  installOrigin(app);
  app.catalog = buildCatalog(sources);
  return app;
}
/** The ids of a popupMenu item list, submenus as { Name: [ids] }, separators as '-'. */
const shape = (items) => items.map((it) => (it === '-' ? '-' : it.sub ? { [it.label]: shape(it.sub) } : it.id || it.label));
const flat = (items) => items.flatMap((it) => (it === '-' ? [] : it.sub ? [it.label, ...flat(it.sub)] : [it.id || it.label]));
const sp = (app, pt) => app.view.toScreen(pt);
const add = (app, ...items) => app.run('object.add', { items }).selection.items;

test('CTX-01: nothing selected, empty canvas: Undo, Redo, Paste, Paste in Place, Select All, the zoom entries, Rulers, Grid, Guides', () => {
  const app = makeApp();
  const items = contextItems(app, 'canvas');
  assert.deepEqual(shape(items), [
    'edit.undo', 'edit.redo', '-', 'edit.paste', 'edit.pasteInPlace', '-', 'select.all', '-',
    'view.zoomIn', 'view.zoomOut', 'view.fit', 'view.fitAll', 'view.actual', '-', 'view.rulers', 'view.grid', 'view.guidesShow',
  ]);
  const byId = Object.fromEntries(items.filter((i) => i !== '-').map((i) => [i.id, i]));
  assert.equal(byId['edit.undo'].disabled, true, 'nothing to undo: greyed like the menu bar');
  assert.equal(byId['edit.paste'].disabled, false);
  assert.equal(byId['select.all'].disabled, true, 'an empty drawing has nothing to select');
  assert.equal(byId['view.rulers'].checked, true, 'the check mark is the menu bar\'s');
  assert.equal(byId['view.zoomIn'].keys, 'Ctrl++', 'the shortcut text is the menu bar\'s');
  assert.equal(byId['view.guidesShow'].label, 'Hide Guides');
  setGuidesVisible(app, false);
  assert.equal(contextItems(app, 'canvas').find((i) => i.id === 'view.guidesShow').label, 'Show Guides');
});

test('CTX-02 / ST-96: objects selected: Cut, Copy, Paste, Delete, Group, Transform, Arrange, Select, Pathfinder, Lock, Hide, Make Guides', () => {
  const app = makeApp();
  add(app, rect(1, 1, 2, 2));
  const items = contextItems(app, 'objects');
  const s = shape(items);
  for (const id of ['edit.undo', 'edit.redo', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.delete', 'object.group', 'object.lock', 'object.hide', 'view.guidesMake', 'path.makeCompound']) {
    assert.ok(s.includes(id), `${id} is in the menu`);
  }
  for (const name of ['Transform', 'Arrange', 'Select', 'Pathfinder']) assert.ok(s.some((x) => typeof x === 'object' && name in x), `${name} is a submenu`);
  assert.ok(!s.includes('object.ungroup'), 'Ungroup only for a group');
  assert.ok(!s.includes('path.releaseCompound'), 'Release only for a compound path');
  assert.ok(!s.includes('path.join') && !s.includes('path.average'), 'Join and Average only when points are selected');
  const arrange = s.find((x) => typeof x === 'object' && x.Arrange).Arrange;
  assert.deepEqual(arrange, ['object.front', 'object.forward', 'object.backward', 'object.back']);
  const transform = s.find((x) => typeof x === 'object' && x.Transform).Transform;
  assert.ok(transform.includes('object.move') && transform.includes('object.rotate') && transform.includes('object.scale'));
  const select = s.find((x) => typeof x === 'object' && x.Select).Select;
  assert.ok(select.includes('select.inverse') && !select.includes('select.all') && !select.includes('select.none'), 'the Select submenu is the Select menu without All and Deselect');
  assert.ok(items.find((i) => i.id === 'edit.cut').disabled === false);
  assert.equal(typeof items.find((i) => i.id === 'object.group').disabled, 'boolean');
  assert.equal(flat(items).filter((x, i, a) => a.indexOf(x) !== i).length, 0, 'no row twice');
});

test('CTX-03: two paths selected: Group is available and Pathfinder is there', () => {
  const app = makeApp();
  add(app, rect(1, 1, 2, 2), rect(2, 2, 2, 2));
  const items = contextItems(app, 'objects');
  assert.equal(items.find((i) => i.id === 'object.group').disabled, false);
  const pf = items.find((i) => i.label === 'Pathfinder');
  assert.ok(pf && pf.disabled === false);
  assert.ok(flat(pf.sub).includes('pathfinder.unite'));
});

test('ST-96: a group offers Ungroup (and Isolate Selected Group when the catalog has it); points selected offer Join and Average', () => {
  const app = makeApp();
  const [a, b] = add(app, rect(1, 1, 2, 2), rect(4, 1, 2, 2));
  app.run('object.group', { ids: [a, b] });
  const items = contextItems(app, 'objects');
  assert.ok(flat(items).includes('object.ungroup'));
  // the Isolate entry (another part of the program's) is there by its label when the catalog has it, and gone when it does not
  assert.ok(flat(items).includes('object.isolate'));
  const without = makeApp(SOURCES.filter((src) => !(Array.isArray(src.entries) && src.entries.some((e) => e.id === 'object.isolate'))));
  add(without, rect(1, 1, 2, 2));
  assert.ok(!flat(contextItems(without, 'objects')).includes('object.isolate'), 'no such entry: no row');
  // an entry another part adds later to a submenu or a menu the context menu reads shows up at once
  const later = { menu: 'object', entries: [{ id: 'object.shearLater', label: 'Shear Later', sub: 'Transform', group: 'transform', order: 999, run: () => {} }] };
  const app2 = makeApp([...SOURCES, later]);
  add(app2, rect(1, 1, 2, 2));
  assert.ok(flat(contextItems(app2, 'objects')).includes('object.shearLater'));
  const app3 = makeApp();
  const [p] = add(app3, rect(1, 1, 2, 2));
  app3.session.setSelection({ items: [p], anchors: { [p]: [[0, 0], [0, 1]] } });
  const pts = flat(contextItems(app3, 'objects'));
  assert.ok(pts.includes('path.join') && pts.includes('path.average') && pts.includes('path.joinAverage'));
});

test('ids the catalog does not have are left out without a gap or a crash', () => {
  const only = SOURCES.filter((s) => s.menu === 'edit' || s.menu === 'select');
  const app = makeApp(only);
  const canvas = contextItems(app, 'canvas');
  assert.deepEqual(shape(canvas), ['edit.undo', 'edit.redo', '-', 'edit.paste', 'edit.pasteInPlace', '-', 'select.all']);
  add(app, rect(1, 1, 2, 2));
  const objects = shape(contextItems(app, 'objects'));
  assert.ok(objects.every((x) => x !== undefined && x !== null));
  assert.notEqual(objects.at(0), '-');
  assert.notEqual(objects.at(-1), '-');
  assert.ok(!objects.some((x, i) => x === '-' && objects[i - 1] === '-'), 'no doubled separator');
  assert.deepEqual(contextItems(makeApp([]), 'canvas'), []);
});

test('CTX-04: the Pen mid-path: Done and Undo Last Point and nothing else', () => {
  const app = makeApp();
  let finished = 0;
  let taken = 0;
  app.tool = { id: 'pen', live: () => ({}), finish: () => { finished++; }, takeLastPoint: () => { taken++; } };
  const t = contextTarget(app, sp(app, [5, 5]));
  assert.equal(t.kind, 'pen');
  const items = contextItems(app, t.kind);
  assert.deepEqual(items.map((i) => i.label), ['Done', 'Undo Last Point']);
  items[0].run();
  items[1].run();
  assert.deepEqual([finished, taken], [1, 1]);
  assert.equal(app.session.journal.length, 0, 'opening the menu changed nothing');
  app.tool = { id: 'pen', live: () => null };
  assert.equal(contextTarget(app, sp(app, [5, 5])).kind, 'canvas', 'a Pen with no path in progress is just a tool');
});

test('CTX-02: right-click on an unselected object selects it first; CTX-03: on a selected one the selection stays', () => {
  const app = makeApp();
  const [a, b, c] = add(app, rect(1, 1, 2, 2), rect(4, 1, 2, 2), rect(8, 1, 2, 2));
  app.deselect();
  let t = contextTarget(app, sp(app, [2, 2]));
  assert.equal(t.kind, 'objects');
  assert.deepEqual(app.selection.items, [a]);
  app.select([a, b]);
  t = contextTarget(app, sp(app, [5, 2]));
  assert.deepEqual([...app.selection.items].sort(), [a, b].sort(), 'both stay selected');
  t = contextTarget(app, sp(app, [9, 2]));
  assert.deepEqual(app.selection.items, [c], 'an object outside the selection replaces it');
  assert.equal(app.session.journal.filter((j) => j.id !== 'object.add').length, 0, 'selecting is no document change');
});

test('CTX-07: a locked or hidden object is not selected by right-click', () => {
  const app = makeApp();
  const [a, b] = add(app, rect(1, 1, 2, 2), rect(5, 1, 2, 2));
  app.run('object.setProps', { id: a, locked: true });
  app.run('object.setProps', { id: b, hidden: true });
  app.deselect();
  assert.equal(contextTarget(app, sp(app, [2, 2])).kind, 'canvas');
  assert.equal(contextTarget(app, sp(app, [6, 2])).kind, 'canvas');
  assert.deepEqual(app.selection.items, []);
});

test('CTX-01: empty canvas with a selection keeps the selection and shows the object menu; without one, the canvas menu', () => {
  const app = makeApp();
  const [a] = add(app, rect(1, 1, 2, 2));
  assert.equal(contextTarget(app, sp(app, [9, 7])).kind, 'objects');
  assert.deepEqual(app.selection.items, [a]);
  app.deselect();
  assert.equal(contextTarget(app, sp(app, [9, 7])).kind, 'canvas');
});

test('a guide under the pointer: Delete Guide, Lock Guides, Clear Guides, Hide Guides; the guide is selected (unless locked)', () => {
  const app = makeApp();
  app.run('guide.add', { axis: 'v', at: 5 });
  app.run('guide.add', { axis: 'h', at: 2 });
  const g = app.doc.guides[0];
  const t = contextTarget(app, sp(app, [5, 7]));
  assert.equal(t.kind, 'guide');
  assert.equal(t.guide.id, g.id);
  assert.equal(app.guidesUi.selected, g.id);
  const items = contextItems(app, 'guide', t);
  assert.deepEqual(shape(items), ['Delete Guide', '-', 'view.guidesLock', 'view.guidesClear', 'view.guidesShow']);
  assert.equal(items[0].disabled, false);
  items[0].run();
  assert.equal(app.doc.guides.length, 1, 'Delete Guide deleted that guide');
  assert.equal(app.session.undoLabel(), 'Delete guide');
  // locked: the menu still opens (to unlock), the guide is not selected, deleting is greyed
  app.guidesUi.selected = null;
  setGuidesLocked(app, true);
  const t2 = contextTarget(app, sp(app, [5, 2]));
  assert.equal(t2.kind, 'guide');
  assert.equal(app.guidesUi.selected, null);
  const items2 = contextItems(app, 'guide', t2);
  assert.equal(items2[0].disabled, true);
  assert.equal(items2.find((i) => i.id === 'view.guidesLock').checked, true);
  // an object on the guide wins over it
  setGuidesLocked(app, false);
  add(app, rect(4, 6, 2, 2));
  app.deselect();
  assert.equal(contextTarget(app, sp(app, [5, 7])).kind, 'objects');
});

test('CTX-06: a ruler offers the units, with the current one checked, and Rulers', () => {
  const app = makeApp();
  const items = contextItems(app, 'ruler');
  assert.deepEqual(items.map((i) => i.label ?? i), ['Fractions of an inch', 'Decimal inches', 'Millimeters', 'Points', '-', 'Rulers']);
  assert.deepEqual(items.slice(0, 4).map((i) => i.checked), [true, false, false, false]);
  items[2].run();
  assert.equal(app.prefs.units, 'mm');
  assert.deepEqual(contextItems(app, 'ruler').slice(0, 4).map((i) => i.checked), [false, false, true, false]);
});

test('CTX-05: choosing a row runs it as the menu bar does: greyed rows do nothing, a refusal is a message, no document change by opening', async () => {
  const app = makeApp();
  add(app, rect(1, 1, 2, 2));
  const steps = app.session.journal.length;
  await runCatalogEntry(app, app.catalog.entries.get('path.join')); // no open path: greyed, nothing happens
  assert.equal(app.session.journal.length, steps);
  const boom = { id: 'x.boom', label: 'Boom', run: () => { throw new Error('It broke.'); } };
  await runCatalogEntry(app, boom);
  assert.deepEqual(app.toasts.at(-1), ['It broke', 'error']);
  await runCatalogEntry(app, app.catalog.entries.get('object.hide'));
  assert.equal(app.doc.layers[0].items[0].hidden, true);
  assert.equal(app.session.undoLabel().length > 0, true);
  // Undo while a tool has the mouse button down waits
  app.stage = { gestureActive: true };
  const before = app.doc;
  await runCatalogEntry(app, app.catalog.entries.get('edit.undo'));
  assert.equal(app.doc, before);
});
