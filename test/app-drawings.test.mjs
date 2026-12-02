// The open-drawings list (src/app/drawinglist.js, pure) and the controller behind the tabs (src/app/drawings.js) without a window.
// The clicks (tabs, Save / Don't Save questions, autosave restore) are e2e/editor-tabs.mjs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { samePath, findByPath, loneFresh, indexAfterClose, cycleIndex, dirtyNames, dirtyLabel, uniqueName } from '../src/app/drawinglist.js';
import { App } from '../src/app/app.js';
import { createFiles } from '../src/app/files.js';
import { createAutosave } from '../src/app/autosave.js';
import { createDoc } from '../src/core/doc/model.js';
import { serializeDoc } from '../src/core/io/jdv.js';

// ───────────── the pure list ─────────────

test('samePath: Windows paths ignore case and slash kind, other paths do not', () => {
  assert.equal(samePath('C:\\Jobs\\a.jdv', 'c:/jobs/A.JDV'), true);
  assert.equal(samePath('/home/a.jdv', '/home/A.jdv'), false);
  assert.equal(samePath(null, 'C:\\a.jdv'), false);
  assert.equal(samePath('', ''), false);
});

test('findByPath and loneFresh', () => {
  const rows = [{ id: 'a', name: 'a.jdv', path: 'C:\\a.jdv', dirty: false, fresh: false }, { id: 'b', name: 'Untitled', path: null, dirty: false, fresh: true }];
  assert.equal(findByPath(rows, 'c:\\A.jdv').id, 'a');
  assert.equal(findByPath(rows, 'C:\\b.jdv'), null);
  assert.equal(loneFresh(rows), null, 'two drawings: nothing is replaced');
  assert.equal(loneFresh([rows[1]]).id, 'b');
  assert.equal(loneFresh([{ ...rows[1], fresh: false }]), null, 'an edited Untitled stays');
  assert.equal(loneFresh([{ ...rows[1], dirty: true }]), null);
  assert.equal(loneFresh([{ ...rows[1], path: 'C:\\x.jdv' }]), null, 'a saved one stays');
});

test('indexAfterClose and cycleIndex', () => {
  assert.equal(indexAfterClose(1, 0), -1);
  assert.equal(indexAfterClose(3, 0), 0, 'the neighbour on the right takes its place');
  assert.equal(indexAfterClose(3, 1), 1);
  assert.equal(indexAfterClose(3, 2), 1, 'the last one: the neighbour on the left');
  assert.equal(cycleIndex(3, 2, 1), 0);
  assert.equal(cycleIndex(3, 0, -1), 2);
  assert.equal(cycleIndex(1, 0, 1), 0);
  assert.equal(cycleIndex(0, 0, 1), -1);
});

test('dirtyNames and dirtyLabel: the one name, or "N drawings"', () => {
  const r = (name, dirty) => ({ id: name, name, path: null, dirty, fresh: false });
  assert.deepEqual(dirtyNames([r('a', false), r('b', true), r('c', true)]), ['b', 'c']);
  assert.equal(dirtyLabel([r('a', false)]), '');
  assert.equal(dirtyLabel([r('a', false), r('b', true)]), 'b');
  assert.equal(dirtyLabel([r('a', true), r('b', true), r('c', true)]), '3 drawings');
});

test('uniqueName: a copy name no other drawing uses', () => {
  assert.equal(uniqueName('Untitled', []), 'Untitled');
  assert.equal(uniqueName('Untitled', ['untitled']), 'Untitled 2');
  assert.equal(uniqueName('Untitled', ['Untitled', 'Untitled 2']), 'Untitled 3');
});

// ───────────── the controller ─────────────

globalThis.window ||= { addEventListener() {}, removeEventListener() {} }; // autosave listens for pagehide

const apps = [];
after(() => apps.forEach((a) => a.autosave.destroy())); // the autosave timer would keep the process alive

function setup(files = {}) {
  const written = [];
  const host = {
    async readFile(p) {
      if (!(p in files)) throw new Error('not found');
      return { path: p, name: p.split(/[\\/]/).pop(), bytes: new TextEncoder().encode(files[p]) };
    },
    async writeFile({ path, data }) { written.push(path); return { path, size: data.length }; },
    async exportFile({ defaultName }) { written.push(`as:${defaultName}`); return `C:\\Jobs\\${defaultName}`; },
    async getRecent() { return []; },
    async addRecent() {},
    autosaved: new Map(),
    async autosaveWrite({ name, data }) { this.autosaved.set(name, data); return { name }; },
    async autosaveClear(name) { this.autosaved.delete(name); },
  };
  const app = new App({ host, doc: createDoc({ w: 11, h: 8.5 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.files = createFiles(app);
  app.autosave = createAutosave(app);
  apps.push(app);
  return { app, host, written };
}
const jdv = (w) => serializeDoc(createDoc({ w, h: 5 }));
const rect = (app) => app.run('layer.add'); // any command that changes the drawing

test('a new app has one Untitled drawing; opening a file replaces a lone untouched Untitled', async () => {
  const { app } = setup({ 'C:\\a.jdv': jdv(4) });
  assert.equal(app.drawings.count(), 1);
  assert.equal(await app.files.openPath('C:\\a.jdv'), true);
  assert.equal(app.drawings.count(), 1, 'the untouched Untitled made room');
  assert.deepEqual(app.drawings.rows().map((r) => r.name), ['a.jdv']);
});

test('a second file opens in a tab beside the first; an open file comes up instead of opening twice', async () => {
  const { app } = setup({ 'C:\\a.jdv': jdv(4), 'C:\\b.jdv': jdv(6) });
  await app.files.openPath('C:\\a.jdv');
  await app.files.openPath('C:\\b.jdv');
  assert.deepEqual(app.drawings.rows().map((r) => [r.name, r.active]), [['a.jdv', false], ['b.jdv', true]]);
  assert.equal(await app.files.openPath('c:\\A.JDV'), true);
  assert.equal(app.drawings.count(), 2, 'no third tab');
  assert.equal(app.file.name, 'a.jdv', 'its tab came up');
});

test('each drawing keeps its own document, undo history, view and dirty mark', async () => {
  const { app } = setup({ 'C:\\a.jdv': jdv(4), 'C:\\b.jdv': jdv(6) });
  await app.files.openPath('C:\\a.jdv');
  await app.files.openPath('C:\\b.jdv');
  const [a, b] = app.drawings.rows().map((r) => r.id);
  app.drawings.activate(a);
  rect(app);
  const layersA = app.doc.layers.length;
  app.view.zoom = 3;
  app.view.ox = 111;
  assert.equal(app.drawings.rows()[0].dirty, true);
  app.drawings.activate(b);
  assert.equal(app.session.canUndo(), false, 'b has its own history');
  assert.notEqual(app.doc.layers.length, layersA);
  assert.equal(app.drawings.rows()[1].dirty, false);
  app.drawings.activate(a);
  assert.equal(app.doc.layers.length, layersA);
  assert.equal(app.view.zoom, 3, 'the view came back');
  assert.equal(app.view.ox, 111);
  assert.equal(app.session.canUndo(), true);
  app.undo();
  assert.equal(app.drawings.rows()[0].dirty, false);
  assert.equal(app.drawings.isDirty(), false);
});

test('next and previous wrap round; with one drawing they do nothing', async () => {
  const { app } = setup({ 'C:\\a.jdv': jdv(4), 'C:\\b.jdv': jdv(6) });
  assert.equal(app.drawings.next(), false);
  await app.files.openPath('C:\\a.jdv');
  await app.files.openPath('C:\\b.jdv');
  assert.equal(app.file.name, 'b.jdv');
  app.drawings.next();
  assert.equal(app.file.name, 'a.jdv');
  app.drawings.prev();
  assert.equal(app.file.name, 'b.jdv');
});

test('closing a saved drawing brings up its neighbour; closing the last leaves one fresh Untitled', async () => {
  const { app } = setup({ 'C:\\a.jdv': jdv(4), 'C:\\b.jdv': jdv(6) });
  await app.files.openPath('C:\\a.jdv');
  await app.files.openPath('C:\\b.jdv');
  assert.equal(await app.drawings.close(app.drawings.current().id), true);
  assert.deepEqual(app.drawings.rows().map((r) => r.name), ['a.jdv']);
  assert.equal(app.file.name, 'a.jdv');
  assert.equal(await app.drawings.close(app.drawings.current().id), true);
  assert.deepEqual(app.drawings.rows().map((r) => [r.name, r.fresh]), [['Untitled', true]]);
});

test('dirty names, the hub answer and Save All (an untitled one asks where, one Cancel stops)', async () => {
  const { app, written } = setup({ 'C:\\a.jdv': jdv(4) });
  await app.files.openPath('C:\\a.jdv');
  rect(app); // a.jdv changed
  app.files.openDoc(createDoc({ w: 3, h: 3, name: 'Plate' }), { name: 'Plate' });
  rect(app);
  assert.deepEqual(app.drawings.dirtyNames(), ['a.jdv', 'Plate']);
  assert.equal(app.drawings.dirtyLabel(), '2 drawings');
  assert.equal(await app.drawings.saveAll(), true);
  assert.deepEqual(written, ['C:\\a.jdv', 'as:Plate.jdv']);
  assert.equal(app.drawings.isDirty(), false);
  assert.equal(app.file.name, 'Plate.jdv', 'the active drawing is still the one that was active');
});

test('autosave writes a copy for every unsaved drawing under its own name, and closing one forgets only its copy', async () => {
  const { app, host } = setup({ 'C:\\a.jdv': jdv(4) });
  rect(app); // Untitled, edited
  app.files.openDoc(createDoc({ w: 3, h: 3 }), { name: 'Untitled' });
  rect(app);
  await app.files.openPath('C:\\a.jdv'); // opens beside the edited ones
  app.drawings.activate(app.drawings.rows()[2].id);
  rect(app);
  assert.equal(await app.autosave.writeNow(), true);
  assert.deepEqual([...host.autosaved.keys()].sort(), ['Untitled', 'Untitled 2', 'a']);
  assert.equal(await app.autosave.writeNow(), false, 'nothing changed since');
  const untitled2 = app.drawings.rows()[1].id;
  app.drawings.activate(untitled2);
  app.undo();
  await app.autosave.forget(app.drawings.current());
  assert.deepEqual([...host.autosaved.keys()].sort(), ['Untitled', 'a']);
});
