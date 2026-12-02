// The catalog (src/app/catalog/*): every menu entry and keyboard shortcut of the program as data. The menu bar, the key handler and
// Help > Keyboard Shortcuts are all built from it, so these tests are the proof that a shortcut is never shown without working, never
// works without being shown, and never collides with another. Everything runs in Node: the catalog and the app object touch no DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildCatalog, SOURCES, menuItems, isEnabled, labelOf } from '../src/app/catalog/index.js';
import { itemCount } from '../src/app/catalog/helpers.js';
import { normShortcut, shortcutLabel } from '../src/app/keys.js';
import { shortcutGroups } from '../src/app/dialogs/shortcuts.js';
import { listTools } from '../src/app/tools/index.js';
import { listPanels, panelLabel } from '../src/app/panels/index.js';
import { ICONS } from '../src/app/icons.js';
import { App } from '../src/app/app.js';
import { createClipboard } from '../src/app/clipboard.js';
import { createDrawings } from '../src/app/drawings.js';
import { MAX_ZOOM, MIN_ZOOM } from '../src/app/view.js';
import { getCommand } from '../src/core/commands/registry.js';
import { createDoc, makeShapePath, makePath } from '../src/core/doc/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogDir = path.join(here, '..', 'src', 'app', 'catalog');
const cat = buildCatalog();

const noop = () => {};
/** A catalog entry that is valid and does nothing, for tests of how the catalog is put together. */
const E = (id, extra = {}) => ({ id, label: id, run: noop, ...extra });

// ───────────────────────────── the files and the menus ─────────────────────────────

test('every catalog file in src/app/catalog is in SOURCES (a file nobody lists would show nothing)', async () => {
  const files = readdirSync(catalogDir).filter((f) => f.endsWith('.js') && f !== 'index.js' && f !== 'helpers.js');
  assert.ok(files.length >= 7, `found ${files.join(', ')}`);
  const defaults = [];
  for (const f of files) {
    const mod = await import(path.join(catalogDir, f));
    assert.ok(mod.default && typeof mod.default.menu === 'string', `${f} must default-export { menu, entries }`);
    assert.ok(SOURCES.includes(mod.default), `${f} is not in SOURCES in catalog/index.js`);
    defaults.push(mod.default);
  }
  for (const src of SOURCES) assert.ok(defaults.includes(src), `a SOURCES entry (${src.menu}) is not the default export of any file here`);
});

test('the menus: File first, Edit second, Help last, the usual ones all there, in the order their numbers say', () => {
  const ids = cat.menus.map((m) => m.id);
  assert.equal(ids[0], 'file');
  assert.equal(ids[1], 'edit');
  assert.equal(ids.at(-1), 'help');
  for (const id of ['file', 'edit', 'object', 'select', 'view', 'window', 'help']) assert.ok(ids.includes(id), `the ${id} menu`);
  for (let i = 1; i < cat.menus.length; i++) assert.ok(cat.menus[i].order > cat.menus[i - 1].order, 'menus are in strictly rising order');
  assert.ok(ids.indexOf('window') > ids.indexOf('view') && ids.indexOf('window') < ids.indexOf('help'), 'Window sits just before Help');
});

test('menu titles are single Title Case words or phrases, the way the family writes them', () => {
  for (const m of cat.menus) assert.match(m.title, /^[A-Z][a-z]+( [A-Z][a-z]+)*$/, `menu "${m.title}"`);
});

// ───────────────────────────── words ─────────────────────────────

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
const isTitleCase = (text) => text.replace(/…$/, '').split(' ').every((w, i) => (i > 0 && SMALL.has(w)) || /^[A-Z0-9]/.test(w));

test('entry labels are Title Case, a "…" (not "...") marks the ones that ask something, nothing ends in a full stop', () => {
  for (const e of cat.entries.values()) {
    if (typeof e.label !== 'string') continue;
    assert.ok(isTitleCase(e.label), `"${e.label}" (${e.id}) is not Title Case`);
    assert.ok(!e.label.includes('...'), `"${e.label}" (${e.id}) uses three dots; use the ellipsis character`);
    assert.ok(!/[.:;,!]$/.test(e.label), `"${e.label}" (${e.id}) ends in punctuation`);
    assert.equal(e.label, e.label.trim(), `"${e.label}" has spaces around it`);
  }
});

test('the entries that open a dialog end in "…", the ones that act right away do not', () => {
  const asks = ['file.new', 'file.open', 'file.saveAs', 'file.setup', 'edit.preferences', 'help.shortcuts'];
  for (const id of asks) assert.ok(cat.entries.get(id).label.endsWith('…'), id);
  const acts = ['file.save', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.delete', 'object.group', 'select.all', 'view.outline', 'help.about'];
  for (const id of acts) assert.ok(!cat.entries.get(id).label.endsWith('…'), id);
});

test('submenu names and Window entries are Title Case too', () => {
  const subs = [];
  const visit = (nodes) => nodes.forEach((n) => { if (n.sub) { subs.push(n.sub); visit(n.nodes); } });
  for (const m of cat.menus) visit(m.nodes);
  assert.deepEqual([...new Set(subs)].sort(), ['Arrange', 'Compound Path', 'Export', 'Guides', 'Path', 'Pathfinder', 'Same', 'Transform']); // Export, Pathfinder and Transform are part B's
  for (const s of subs) assert.ok(isTitleCase(s), s);
  for (const def of listPanels()) assert.equal(cat.entries.get(`window.panel.${def.id}`).label, panelLabel(def));
});

test('every id reads as menu.name, camel case, and is unique', () => {
  const seen = new Set();
  for (const e of cat.entries.values()) {
    assert.match(e.id, /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9-]+)+$/, e.id);
    assert.ok(!seen.has(e.id), e.id);
    seen.add(e.id);
  }
});

// ───────────────────────────── shortcuts ─────────────────────────────

test('every shortcut is written the way a menu shows it: reading it and writing it back gives the same text', () => {
  let n = 0;
  for (const e of cat.entries.values()) {
    for (const text of [e.shortcut, ...(e.alsoKeys || [])]) {
      if (!text) continue;
      n++;
      const norm = normShortcut(text);
      assert.ok(norm, `${e.id}: "${text}" cannot be read`);
      assert.equal(shortcutLabel(norm), text, `${e.id}: "${text}" is not the canonical way to write ${norm}`);
      assert.equal(cat.keys.get(norm), e, `${e.id}: ${text} does not reach the entry`);
    }
  }
  assert.equal(n, cat.keys.size, 'the key map holds exactly the shortcuts of the entries');
});

test('no two entries share a shortcut, however it is spelled', () => {
  const seen = new Map();
  for (const e of cat.entries.values()) {
    for (const text of [e.shortcut, ...(e.alsoKeys || [])]) {
      if (!text) continue;
      const k = normShortcut(text);
      assert.ok(!seen.has(k), `${shortcutLabel(k)} is used by both ${seen.get(k)} and ${e.id}`);
      seen.set(k, e.id);
    }
  }
});

test('collisions are caught, in any spelling, with both entries named', () => {
  const two = (a, b) => () => buildCatalog([{ menu: 'a', title: 'A', entries: [E('a.x', a)] }, { menu: 'b', title: 'B', entries: [E('b.y', b)] }]);
  assert.throws(two({ shortcut: 'Ctrl+Shift+S' }, { shortcut: 'Shift+Ctrl+S' }), /Ctrl\+Shift\+S is used by both "a\.x" and "b\.y"/);
  assert.throws(two({ shortcut: 'Ctrl+Z' }, { shortcut: 'ctrl+z' }), /used by both/);
  assert.throws(two({ shortcut: 'Del' }, { alsoKeys: ['Delete'] }), /used by both/, 'an extra key counts as well');
  assert.throws(two({ alsoKeys: ['Backspace'] }, { alsoKeys: ['Backspace'] }), /used by both/);
  assert.throws(two({ shortcut: 'Ctrl++' }, { shortcut: 'Ctrl+Plus' }), /used by both/, 'plus has two spellings');
  assert.doesNotThrow(two({ shortcut: 'Ctrl+S' }, { shortcut: 'Ctrl+Shift+S' }), 'different modifiers are different shortcuts');
  assert.doesNotThrow(two({ shortcut: 'Ctrl+1' }, { shortcut: 'Ctrl+Alt+1' }));
  // inside one menu too
  assert.throws(() => buildCatalog([{ menu: 'a', title: 'A', entries: [E('a.x', { shortcut: 'F6' }), E('a.y', { alsoKeys: ['f6'] })] }]), /F6 is used by both/);
});

test('a shortcut that cannot be read is refused, in words', () => {
  assert.throws(() => buildCatalog([{ menu: 'a', title: 'A', entries: [E('a.x', { shortcut: 'Ctrl+' })] }]), /"Ctrl\+" cannot be read/);
});

test('the catalog never takes the keys the tools and the dialogs keep: bare letters, Space, Escape, Enter, Tab, arrows', () => {
  for (const k of cat.keys.keys()) {
    if (k === 'enter' && cat.keys.get(k).id === 'object.move') continue; // ST-24 / SEL-20: with something selected Enter opens the Move window (a tool that uses Enter keeps it: the Pen ends its path first)
    assert.ok(!/^(shift\+)?(space|escape|enter|tab|arrow(left|right|up|down))$/.test(k), `${shortcutLabel(k)} belongs to the tools and dialogs`);
    assert.ok(!/^[a-z0-9]$/.test(k), `${shortcutLabel(k)}: a bare letter or digit is a tool key or typing`);
  }
});

test('tool keys: one character each, never the same key twice, never a menu shortcut', () => {
  const seen = new Map();
  for (const t of listTools()) {
    if (!t.key) continue;
    const k = normShortcut(t.key);
    assert.ok(k, `${t.id}: key "${t.key}" cannot be read`);
    assert.ok(!seen.has(k), `${t.id} and ${seen.get(k)} both use ${t.key}`);
    seen.set(k, t.id);
    assert.ok(!cat.keys.has(k), `the tool ${t.id} (${t.key}) and the entry ${cat.keys.get(k)?.id} both use it`);
  }
  assert.deepEqual([...seen.keys()].sort(), ['-', '=', '\\', 'a', 'c', 'h', 'i', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 'shift+c', 'shift+m', 'v', 'z'],
    'Selection V, Direct Selection A, Lasso Q, Pen P, Delete Anchor Point -, Add Anchor Point + (stored as =), Anchor Point Shift+C, Pencil N, Line Segment \\, Rectangle M, Ellipse L, Scissors C, Eyedropper I, Hand H, Zoom Z, Rotate R, Reflect O, Scale S, Shape Builder Shift+M (Polygon, Star and Shear have no key)');
});

test('the usual shortcuts are where people expect them', () => {
  const usual = {
    'file.new': 'Ctrl+N', 'file.open': 'Ctrl+O', 'file.save': 'Ctrl+S', 'file.saveAs': 'Ctrl+Shift+S', 'file.setup': 'Ctrl+Alt+P',
    'edit.undo': 'Ctrl+Z', 'edit.redo': 'Ctrl+Shift+Z', 'edit.cut': 'Ctrl+X', 'edit.copy': 'Ctrl+C', 'edit.paste': 'Ctrl+V', 'edit.pasteInPlace': 'Ctrl+Shift+V',
    'edit.delete': 'Del', 'edit.preferences': 'Ctrl+,',
    'object.group': 'Ctrl+G', 'object.ungroup': 'Ctrl+Shift+G', 'object.front': 'Ctrl+Shift+]', 'object.forward': 'Ctrl+]', 'object.backward': 'Ctrl+[', 'object.back': 'Ctrl+Shift+[',
    'object.lock': 'Ctrl+2', 'object.unlockAll': 'Ctrl+Alt+2', 'object.hide': 'Ctrl+3', 'object.showAll': 'Ctrl+Alt+3',
    'path.join': 'Ctrl+J', 'path.makeCompound': 'Ctrl+8', 'path.releaseCompound': 'Ctrl+Alt+Shift+8',
    'select.all': 'Ctrl+A', 'select.none': 'Ctrl+Shift+A',
    'view.outline': 'Ctrl+Y', 'view.zoomIn': 'Ctrl++', 'view.zoomOut': 'Ctrl+-', 'view.fit': 'Ctrl+0', 'view.fitAll': 'Ctrl+Alt+0', 'view.zoomSelection': 'Ctrl+Alt+1', 'view.actual': 'Ctrl+1', 'view.rulers': 'Ctrl+R', 'view.grid': "Ctrl+'",
  };
  for (const [id, text] of Object.entries(usual)) {
    assert.equal(cat.entries.get(id)?.shortcut, text, id);
    assert.equal(cat.keys.get(normShortcut(text))?.id, id, `${text} reaches ${id}`);
  }
  assert.equal(cat.keys.get('backspace').id, 'edit.delete', 'Backspace deletes too');
  assert.equal(cat.keys.get('f6').id, 'view.fit', 'F6 fits the artboard (the family\'s key for it)');
});

// ───────────────────────────── what an entry runs ─────────────────────────────

test('every entry has something to run, and a command it names exists', () => {
  for (const e of cat.entries.values()) {
    assert.ok(typeof e.run === 'function' || typeof e.submenu === 'function', `${e.id} does nothing`);
    if (e.command) assert.ok(getCommand(e.command), `${e.id} runs "${e.command}", which is not a command`);
    if (e.enabled !== undefined) assert.equal(typeof e.enabled, 'function', `${e.id}: enabled must be a function`);
    if (e.checked !== undefined) assert.equal(typeof e.checked, 'function', `${e.id}: checked must be a function`);
  }
});

test('a catalog file with a hole in it is refused, in words (so a broken file shows at build time, not as a dead menu)', () => {
  const one = (entry) => () => buildCatalog([{ menu: 'a', title: 'A', entries: [entry] }]);
  assert.throws(one({ label: 'X', run: noop }), /entry 1 has no id/);
  assert.throws(one({ id: 'a.x', label: 'X' }), /"a\.x" has nothing to run/);
  assert.throws(one({ id: 'a.x', run: noop }), /"a\.x" has no label/);
  assert.throws(one(E('a.x', { command: 'no.such.command' })), /"a\.x" runs "no\.such\.command", which is not a command/);
  assert.throws(() => buildCatalog([{ menu: 'a', title: 'A', entries: [E('a.x'), E('a.x')] }]), /the id "a\.x" is used twice/);
  assert.throws(() => buildCatalog([{ menu: 'a', title: 'A', entries: [E('a.x')] }, { menu: 'b', title: 'B', entries: [E('a.x')] }]), /used twice/, 'across files too');
  assert.throws(() => buildCatalog([{ menu: 'a', entries: [E('a.x')] }]), /the menu "a" has no title/);
  assert.throws(() => buildCatalog([{ entries: [] }]), /must default-export/);
  assert.throws(() => buildCatalog([null]), /must default-export/);
  assert.doesNotThrow(one(E('a.x', { command: 'object.group' })));
  assert.doesNotThrow(one({ id: 'a.x', label: 'X', submenu: () => [] }), 'a submenu is something to run');
});

// ───────────────────────────── how a menu is laid out ─────────────────────────────

const shape = (nodes) => nodes.map((n) => (n.sep ? '-' : n.sub ? { [n.sub]: shape(n.nodes) } : n.entry.id));

test('a menu is laid out by order, with a separator where the group changes and a submenu at the place of its first entry', () => {
  const c = buildCatalog([{
    menu: 'm', title: 'M',
    entries: [
      E('m.c', { order: 30, group: 'two' }),
      E('m.a', { order: 10, group: 'one' }),
      E('m.b', { order: 20, group: 'one' }),
      E('m.s1', { order: 40, group: 'two', sub: 'Sub' }),
      E('m.d', { order: 50, group: 'three' }),
      E('m.s2', { order: 60, group: 'three', sub: 'Sub' }),
    ],
  }]);
  assert.deepEqual(shape(c.menus[0].nodes), ['m.a', 'm.b', '-', 'm.c', { Sub: ['m.s1', '-', 'm.s2'] }, '-', 'm.d']);
});

test('entries without an order keep the order they were written in; without a group they share one (no separators)', () => {
  const c = buildCatalog([{ menu: 'm', title: 'M', entries: [E('m.x'), E('m.y'), E('m.z')] }]);
  assert.deepEqual(shape(c.menus[0].nodes), ['m.x', 'm.y', 'm.z']);
});

test('a second file for the same menu adds to it (part B), taking the title of the first and its own entries by order', () => {
  const c = buildCatalog([
    { menu: 'm', title: 'Mine', menuOrder: 10, entries: [E('m.a', { order: 10 }), E('m.c', { order: 300 })] },
    { menu: 'm', entries: [E('m.b', { order: 200 })] },
    { menu: 'n', title: 'Next', menuOrder: 5, entries: [E('n.a')] },
  ]);
  assert.deepEqual(c.menus.map((m) => [m.id, m.title]), [['n', 'Next'], ['m', 'Mine']], 'menus by their order number');
  assert.deepEqual(shape(c.menus[1].nodes), ['m.a', 'm.b', 'm.c']);
  assert.equal(c.entries.get('m.b').menu, 'm');
});

test('entries may come from a function (the Window menu is made from the panel registry when the catalog is built)', () => {
  let calls = 0;
  const c = buildCatalog([{ menu: 'm', title: 'M', entries: () => { calls++; return [E('m.a')]; } }]);
  assert.equal(calls, 1);
  assert.deepEqual(shape(c.menus[0].nodes), ['m.a']);
});

test('the Window menu has Next / Previous Drawing, then one entry per registered panel, in the panels\' order', () => {
  const win = cat.menus.find((m) => m.id === 'window');
  assert.deepEqual(shape(win.nodes).filter((id) => id.startsWith('window.panel.')), listPanels().map((def) => `window.panel.${def.id}`));
  assert.deepEqual(shape(win.nodes).slice(0, 3), ['window.nextDrawing', 'window.prevDrawing', '-']); // the drawing tabs' keys come first (drawings.js)
  assert.deepEqual(shape(win.nodes).slice(3), ['window.panel.properties', 'window.panel.align', 'window.panel.info', 'window.panel.layers', 'window.panel.pathfinder']); // part B's panel is appended; INFO (pass 2, Q7) sits under Align
});

test('the real menus, in the order they show (a later file may add more, never fewer)', () => {
  const inOrder = (actual, wanted, what) => {
    let at = -1;
    for (const w of wanted) {
      const i = actual.indexOf(w, at + 1);
      assert.ok(i > at, `${what}: "${w}" ${actual.includes(w) ? 'is out of order' : 'is missing'} in ${JSON.stringify(actual)}`);
      at = i;
    }
  };
  const lay = (id) => shape(cat.menus.find((m) => m.id === id).nodes);
  inOrder(lay('file'), ['file.new', 'file.open', 'file.openRecent', '-', 'file.save', 'file.saveAs', '-', 'file.setup'], 'File');
  inOrder(lay('edit'), ['edit.undo', 'edit.redo', '-', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.pasteInPlace', 'edit.delete', '-', 'edit.preferences'], 'Edit');
  inOrder(lay('select'), ['select.all', 'select.none', 'select.inverse'], 'Select');
  inOrder(lay('view'), ['view.outline', '-', 'view.zoomIn', 'view.zoomOut', 'view.fit', 'view.fitAll', 'view.zoomSelection', 'view.actual', '-', 'view.rulers', 'view.grid'], 'View');
  inOrder(lay('help'), ['help.shortcuts', '-', 'help.about'], 'Help');
  const object = lay('object');
  inOrder(object, ['object.group', 'object.ungroup', '-'], 'Object');
  const sub = (name) => object.find((n) => n && typeof n === 'object' && name in n)[name];
  inOrder(sub('Arrange'), ['object.front', 'object.forward', 'object.backward', 'object.back'], 'Object > Arrange');
  inOrder(sub('Path'), ['path.join', 'path.close', 'path.reverse'], 'Object > Path');
  inOrder(sub('Compound Path'), ['path.makeCompound', 'path.releaseCompound'], 'Object > Compound Path');
  inOrder(object, ['object.lock', 'object.unlockAll', 'object.hide', 'object.showAll'], 'Object');
  assert.ok(object.indexOf('object.lock') > object.findIndex((n) => n && typeof n === 'object' && 'Arrange' in n), 'Lock comes after Arrange');
});

// ───────────────────────────── a real app object ─────────────────────────────

const style = { fill: { color: '#cc0000' }, stroke: null };
const rect = (x) => makeShapePath({ kind: 'rect', cx: x + 1, cy: 1, w: 2, h: 2, r: 0, rot: 0 }, style);
const line = (x0, y0, x1, y1) => makePath([{ closed: false, start: [x0, y0], segs: [{ k: 'L', p: [x1, y1] }] }], style);

/** An app object the way the workspace builds one, without the window: the catalog, the clipboard, toasts collected. */
function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.catalog = buildCatalog();
  app.clip = createClipboard(app);
  app.drawings = createDrawings(app);
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const menuOf = (app, id) => app.catalog.menus.find((m) => m.id === id);
const itemsOf = (app, id) => menuItems(menuOf(app, id).nodes, app, noop);
const byLabel = (items, label) => items.find((i) => i !== '-' && i.label === label);
const labelsOf = (items) => items.map((i) => (i === '-' ? '-' : i.label));

test('menuItems: no menu starts or ends with a separator or has two in a row, whatever is selected', () => {
  const app = makeApp();
  const check = (when) => {
    for (const m of app.catalog.menus) {
      const items = menuItems(m.nodes, app, noop);
      assert.ok(items.length > 0, `${m.title} is empty (${when})`);
      assert.notEqual(items[0], '-', `${m.title} starts with a separator (${when})`);
      assert.notEqual(items.at(-1), '-', `${m.title} ends with a separator (${when})`);
      items.forEach((it, i) => { if (it === '-') assert.notEqual(items[i - 1], '-', `${m.title}: two separators (${when})`); });
    }
  };
  check('empty drawing');
  const [a, b] = addAll(app, rect(0), rect(4));
  check('after adding');
  app.select([a, b]);
  check('with a selection');
});

test('File menu: Open Recent is greyed out while there is nothing to open again, then lists the files with Clear Recent Files', () => {
  const app = makeApp();
  const file = itemsOf(app, 'file');
  assert.deepEqual(labelsOf(file).slice(0, 12), ['New…', 'Open…', 'Open Recent', '-', 'Save', 'Save As…', 'Save All', '-', 'Close', 'Close All', '-', 'Document Setup…']);
  assert.equal(byLabel(file, 'Open Recent').disabled, true);
  assert.deepEqual(byLabel(file, 'New…').keys, 'Ctrl+N');
  assert.deepEqual(byLabel(file, 'Save As…').keys, 'Ctrl+Shift+S');
  assert.equal(byLabel(file, 'Document Setup…').keys, 'Ctrl+Alt+P');
  assert.ok(file.filter((i) => i !== '-').every((i) => !i.disabled || ['Open Recent', 'Save All', 'Close All'].includes(i.label)), 'everything else can be used on a new drawing (Save All and Close All have nothing to do yet)');
  assert.equal(byLabel(file, 'Close').keys, 'Ctrl+W');
  app.recent = [{ path: 'C:\\Jobs\\bracket.jdv' }, { path: 'C:\\Old\\bracket.jdv' }, { path: '/home/me/plate.jdv' }];
  const recent = byLabel(itemsOf(app, 'file'), 'Open Recent');
  assert.equal(recent.disabled, false);
  assert.deepEqual(labelsOf(recent.sub), ['bracket.jdv  -  C:\\Jobs', 'bracket.jdv  -  C:\\Old', 'plate.jdv', '-', 'Clear Recent Files'], 'two files with one name show their folder');
});

test('Edit menu: Undo and Redo carry the name of the step, and are greyed out when there is none', () => {
  const app = makeApp();
  let edit = itemsOf(app, 'edit');
  assert.deepEqual(labelsOf(edit).slice(0, 2), ['Undo', 'Redo']);
  assert.equal(edit[0].disabled, true);
  assert.equal(edit[1].disabled, true);
  addAll(app, rect(0));
  edit = itemsOf(app, 'edit');
  const step = app.session.undoLabel();
  assert.ok(step, 'a step has a name');
  assert.equal(edit[0].label, `Undo ${step}`);
  assert.equal(edit[0].disabled, false);
  assert.equal(edit[0].keys, 'Ctrl+Z');
  app.undo();
  edit = itemsOf(app, 'edit');
  assert.equal(edit[0].label, 'Undo');
  assert.equal(edit[0].disabled, true);
  assert.equal(edit[1].label, `Redo ${step}`);
  assert.equal(edit[1].disabled, false);
  assert.equal(edit[1].keys, 'Ctrl+Shift+Z');
});

test('Edit menu: Cut, Copy and Delete need a selection, Paste is always there (part B: it reads the system clipboard); Delete shows only Del', () => {
  const app = makeApp();
  const state = () => Object.fromEntries(['Cut', 'Copy', 'Paste', 'Paste in Place', 'Delete', 'Preferences…'].map((l) => [l, !byLabel(itemsOf(app, 'edit'), l).disabled]));
  // part B: Paste and Paste in Place are never greyed out. What they paste is on the SYSTEM clipboard (an SVG copied in another program,
  // a copy made in another window), which a menu cannot look at in time; with nothing to paste they say so (test/app-clipboard.test.mjs).
  assert.deepEqual(state(), { Cut: false, Copy: false, Paste: true, 'Paste in Place': true, Delete: false, 'Preferences…': true });
  const [a] = addAll(app, rect(0));
  app.deselect();
  assert.equal(state().Copy, false);
  app.select([a]);
  assert.deepEqual(state(), { Cut: true, Copy: true, Paste: true, 'Paste in Place': true, Delete: true, 'Preferences…': true });
  app.clip.copy();
  assert.deepEqual(state(), { Cut: true, Copy: true, Paste: true, 'Paste in Place': true, Delete: true, 'Preferences…': true });
  assert.equal(byLabel(itemsOf(app, 'edit'), 'Delete').keys, 'Del');
  assert.equal(byLabel(itemsOf(app, 'edit'), 'Preferences…').keys, 'Ctrl+,');
});

test('Object menu: each entry is greyed out unless the selection could take it', () => {
  const app = makeApp();
  const flat = () => {
    const out = {};
    const visit = (items) => items.forEach((i) => { if (i === '-') return; if (i.sub && !i.id) visit(i.sub); out[i.label] = !i.disabled; });
    visit(itemsOf(app, 'object'));
    return out;
  };
  const none = flat();
  for (const l of ['Group', 'Ungroup', 'Lock', 'Unlock All', 'Hide', 'Show All', 'Expand Shape', 'Join', 'Close', 'Reverse Path Direction', 'Release']) assert.equal(none[l], false, `${l} with nothing selected`);
  const [r1, r2] = addAll(app, rect(0), rect(4));
  const [l1, l2] = addAll(app, line(0, 0, 2, 0), line(2, 0, 4, 1));
  app.select([r1, r2, l1, l2]);
  const all = flat();
  for (const l of ['Group', 'Lock', 'Hide', 'Expand Shape', 'Join', 'Close', 'Reverse Path Direction', 'Make', 'Bring to Front', 'Send to Back']) assert.equal(all[l], true, `${l} with shapes and lines selected`);
  for (const l of ['Ungroup', 'Unlock All', 'Show All', 'Release']) assert.equal(all[l], false, `${l} has nothing to act on yet`);
  app.select([r1]);
  const one = flat();
  assert.equal(one.Join, false, 'a rectangle has no open end');
  assert.equal(one.Close, false);
  assert.equal(one['Expand Shape'], true);
});

test('Object menu: Unlock All and Show All wake up when something is locked or hidden', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rect(0), rect(4));
  const flat = () => ({ unlock: !byLabel(itemsOf(app, 'object'), 'Unlock All').disabled, show: !byLabel(itemsOf(app, 'object'), 'Show All').disabled });
  assert.deepEqual(flat(), { unlock: false, show: false });
  app.run('object.setProps', { ids: [a], locked: true });
  assert.deepEqual(flat(), { unlock: true, show: false });
  app.run('object.setProps', { ids: [b], hidden: true });
  assert.deepEqual(flat(), { unlock: true, show: true });
});

test('Object menu: a submenu is greyed out when everything in it is', () => {
  const app = makeApp();
  const sub = (name) => itemsOf(app, 'object').find((i) => i !== '-' && i.label === name);
  assert.equal(sub('Path').disabled, true);
  assert.equal(sub('Compound Path').disabled, true);
  assert.equal(sub('Arrange').disabled, true);
  const [a, b] = addAll(app, rect(0), rect(4));
  app.select([a, b]);
  assert.equal(sub('Arrange').disabled, false);
  assert.equal(sub('Path').disabled, false, 'Reverse Path Direction works on any path');
  assert.equal(sub('Compound Path').disabled, false, 'Make works on two paths');
  assert.deepEqual(labelsOf(sub('Arrange').sub), ['Bring to Front', 'Bring Forward', 'Send Backward', 'Send to Back']);
  assert.deepEqual(sub('Arrange').sub.map((i) => i.keys), ['Ctrl+Shift+]', 'Ctrl+]', 'Ctrl+[', 'Ctrl+Shift+[']);
});

test('Select menu: Select All and Inverse need something to pick, Deselect needs a selection; locked and hidden objects are not picked', () => {
  const app = makeApp();
  const on = () => Object.fromEntries(itemsOf(app, 'select').filter((i) => ['Select All', 'Deselect', 'Inverse'].includes(i.label)).map((i) => [i.label, !i.disabled])); // pass 2: Reselect, Same and Next Object have their own tests (test/pass2-select.test.mjs)
  assert.deepEqual(on(), { 'Select All': false, Deselect: false, Inverse: false });
  const [a, b, c] = addAll(app, rect(0), rect(4), rect(8));
  assert.deepEqual(on(), { 'Select All': true, Deselect: true, Inverse: true }, 'what was just drawn is selected');
  app.deselect();
  assert.deepEqual(on(), { 'Select All': true, Deselect: false, Inverse: true });
  app.run('object.setProps', { ids: [b], locked: true });
  app.run('object.setProps', { ids: [c], hidden: true });
  const entry = (id) => app.catalog.entries.get(id);
  entry('select.all').run(app);
  assert.deepEqual(app.selection.items, [a], 'only the one that can be picked');
  assert.deepEqual(on(), { 'Select All': true, Deselect: true, Inverse: true });
  entry('select.inverse').run(app);
  assert.deepEqual(app.selection.items, [], 'the inverse of everything that can be picked is nothing');
  entry('select.inverse').run(app);
  assert.deepEqual(app.selection.items, [a]);
  entry('select.none').run(app);
  assert.deepEqual(app.selection.items, []);
});

test('View menu: check marks follow the switches, Zoom In and Out grey out at the limits', () => {
  const app = makeApp();
  const view = () => Object.fromEntries(itemsOf(app, 'view').filter((i) => i !== '-').map((i) => [i.label, i]));
  assert.equal(view().Outline.checked, false);
  assert.equal(view().Rulers.checked, true);
  assert.equal(view().Grid.checked, false);
  assert.equal(view().Outline.keys, 'Ctrl+Y');
  assert.equal(view()['Zoom In'].keys, 'Ctrl++');
  assert.equal(view()['Fit Artboard in Window'].keys, 'Ctrl+0');
  assert.equal(view()['Fit All in Window'].keys, 'Ctrl+Alt+0');
  app.setOutline(true);
  app.setRulers(false);
  app.setPrefs({ showGrid: true });
  assert.deepEqual([view().Outline.checked, view().Rulers.checked, view().Grid.checked], [true, false, true]);
  assert.equal(view()['Zoom In'].disabled, false);
  assert.equal(view()['Zoom Out'].disabled, false);
  app.view.setZoom(MAX_ZOOM);
  assert.deepEqual([view()['Zoom In'].disabled, view()['Zoom Out'].disabled], [true, false]);
  app.view.setZoom(MIN_ZOOM);
  assert.deepEqual([view()['Zoom In'].disabled, view()['Zoom Out'].disabled], [false, true]);
});

test('Window menu: a checked entry for each panel that is shown', () => {
  const app = makeApp();
  const win = () => Object.fromEntries(itemsOf(app, 'window').filter((i) => i !== '-' && i.checked !== undefined).map((i) => [i.label, i.checked]));
  assert.deepEqual(win(), { Properties: true, Align: true, Info: true, Layers: true, Pathfinder: true });
  app.setPanel('align', { shown: false });
  assert.deepEqual(win(), { Properties: true, Align: false, Info: true, Layers: true, Pathfinder: true });
  cat.entries.get('window.panel.align').run(app);
  assert.deepEqual(win(), { Properties: true, Align: true, Info: true, Layers: true, Pathfinder: true });
});

test('menu icons: each one exists, an entry with a check mark shows that instead, no menu shows one icon twice, and the menu gets them', () => {
  const app = makeApp();
  for (const e of cat.entries.values()) {
    if (e.icon === undefined) continue;
    assert.ok(e.icon in ICONS && e.icon !== 'missing', `${e.id}: the icon "${e.icon}" does not exist`);
    assert.equal(e.checked, undefined, `${e.id} has a check mark; the icon would hide it`);
  }
  const names = (items) => items.filter((i) => i !== '-').flatMap((i) => [i.icon, ...(i.sub ? names(i.sub) : [])]).filter(Boolean);
  for (const m of app.catalog.menus) {
    const used = names(menuItems(m.nodes, app, noop));
    assert.deepEqual(used, [...new Set(used)], `${m.title}: two entries draw the same icon`);
  }
  assert.deepEqual(['New…', 'Open…', 'Save', 'Save As…', 'Document Setup…'].map((l) => byLabel(itemsOf(app, 'file'), l).icon), ['new', 'open', 'save', 'saveas', 'properties']);
  const view = itemsOf(app, 'view');
  for (const l of ['Outline', 'Rulers', 'Grid']) assert.deepEqual([byLabel(view, l).icon, typeof byLabel(view, l).checked], [undefined, 'boolean'], l);
  for (const l of ['Properties', 'Align', 'Layers']) assert.deepEqual([byLabel(itemsOf(app, 'window'), l).icon, typeof byLabel(itemsOf(app, 'window'), l).checked], [undefined, 'boolean'], l);
  assert.equal(byLabel(itemsOf(app, 'edit'), 'Undo').icon, 'undo');
  assert.equal(byLabel(itemsOf(app, 'object'), 'Arrange').sub[0].icon, 'bring-front');
});

test('Help menu: Keyboard Shortcuts and About are always there', () => {
  const app = makeApp();
  const help = itemsOf(app, 'help');
  assert.deepEqual(labelsOf(help), ['Keyboard Shortcuts…', '-', 'About AlmostVector']);
  assert.ok(help.filter((i) => i !== '-').every((i) => !i.disabled));
});

test('a menu item runs the entry it was made from', () => {
  const app = makeApp();
  const seen = [];
  const items = menuItems(menuOf(app, 'select').nodes, app, (e) => seen.push(e.id));
  items.find((i) => i.label === 'Select All').run();
  items.find((i) => i.label === 'Inverse').run();
  assert.deepEqual(seen, ['select.all', 'select.inverse']);
});

test('an entry whose enabled() throws is greyed out, not a crash', () => {
  const app = makeApp();
  const c = buildCatalog([{ menu: 'm', title: 'M', entries: [E('m.a', { enabled: () => { throw new Error('boom'); } }), E('m.b')] }]);
  const items = menuItems(c.menus[0].nodes, app, noop);
  assert.equal(items[0].disabled, true);
  assert.equal(items[1].disabled, false);
});

test('isEnabled: the entry\'s own enabled() first, else the core command\'s, else yes', () => {
  const app = makeApp();
  assert.equal(isEnabled({ enabled: () => true, command: 'object.group' }, app), true, 'its own answer wins over the command\'s');
  assert.equal(isEnabled({ enabled: () => false }, app), false);
  assert.equal(isEnabled({}, app), true);
  assert.equal(isEnabled({ command: 'object.delete', params: {} }, app), app.can('object.delete', {}));
  assert.equal(isEnabled({ command: 'no.such.command' }, app), false, 'an unknown command can do nothing');
  assert.equal(labelOf({ label: 'X' }, app), 'X');
  assert.equal(labelOf({ label: (a) => (a === app ? 'mine' : 'other') }, app), 'mine');
});

// ───────────────────────────── Help > Keyboard Shortcuts ─────────────────────────────

test('Help > Keyboard Shortcuts lists every catalog shortcut once, the tool keys, and the mouse', () => {
  const app = makeApp();
  const groups = shortcutGroups(app);
  const titles = groups.map((g) => g.title);
  assert.deepEqual(titles.slice(-3), ['Tools', 'Mouse, touchpad and navigation', 'While drawing with the Pen']);
  assert.ok(titles.indexOf('File') === 0 && titles.includes('Edit') && titles.includes('Object') && titles.includes('View'));
  assert.ok(titles.includes('Window') && !titles.includes('Help'), 'a menu without shortcuts has no group (Window has Next / Previous Drawing)');
  // every key of every entry is on some row, and every key on a menu row belongs to an entry
  const shown = new Set();
  for (const g of groups.slice(0, -3)) for (const [, keys] of g.rows) for (const k of keys.split('  or  ')) { assert.ok(!shown.has(k), `${k} listed twice`); shown.add(k); }
  const want = new Set([...cat.keys.keys()].map(shortcutLabel));
  assert.deepEqual([...shown].sort(), [...want].sort());
  const edit = groups.find((g) => g.title === 'Edit').rows;
  assert.deepEqual(edit.find(([name]) => name === 'Delete'), ['Delete', 'Del  or  Backspace']);
  assert.deepEqual(edit.find(([name]) => name === 'Undo'), ['Undo', 'Ctrl+Z'], 'the step\'s name does not go into the list: the entry\'s own name does');
  assert.deepEqual(groups.find((g) => g.title === 'Tools').rows, [
    ['Selection', 'V'], ['Direct Selection', 'A'], ['Lasso', 'Q'], ['Rotate', 'R'], ['Reflect', 'O'], ['Scale', 'S'], ['Pen', 'P'], ['Add Anchor Point', '+'], ['Delete Anchor Point', '-'], ['Anchor Point', 'Shift+C'], ['Pencil', 'N'], ['Line Segment', '\\'], ['Rectangle', 'M'], ['Ellipse', 'L'],
    ['Scissors', 'C'], ['Shape Builder', 'Shift+M'], ['Eyedropper', 'I'], ['Hand', 'H'], ['Zoom', 'Z'],
  ], 'the tool keys in strip order; a tool without a key (Polygon, Star) is not listed');
  const mouse = groups.at(-2).rows.map(([name]) => name);
  assert.ok(mouse.includes('Zoom in or out') && mouse.includes('Slide the drawing') && mouse.includes('Fit the artboard'));
});

// ───────────────────────────── does every entry do something? ─────────────────────────────

/** Entries that need a window, a file system or the stage; the browser flows press them (e2e/editor-*.mjs). */
const NEEDS_A_WINDOW = new Set([
  'file.new', 'file.open', 'file.openRecent', 'file.save', 'file.saveAs', 'file.setup', 'edit.preferences', 'help.shortcuts', 'help.about', 'view.fit', 'view.fitAll', 'view.zoomSelection',
  // part B: they open a dialog (e2e/editor-transform.mjs, editor-offset.mjs and editor-menus.mjs choose each of them from its menu)
  'object.move', 'object.rotate', 'object.reflect', 'object.scale', 'object.shear', 'object.transformEach', 'path.offset', 'path.average',
  // part B: Place and the Export entries ask the host for a file or open a dialog (e2e/editor-import.mjs and editor-export.mjs)
  'file.close', 'file.closeAll', 'file.saveAll', 'window.nextDrawing', 'window.prevDrawing', // the drawing tabs: test/app-drawings.test.mjs and e2e/editor-tabs.mjs
  'file.place', 'file.exportSvg', 'file.exportDxf', 'file.exportPdf', 'file.exportPng',
  // pass 2 (P2C): Object > Expand… asks what to expand in a window (e2e/editor-pass2-builder.mjs)
  'object.expand',
]);

const STATES = {
  'two shapes and two lines that meet, all selected, zoomed in': (app) => {
    const ids = addAll(app, rect(0), rect(4), line(0, 0, 2, 0), line(2, 0, 4, 1));
    app.select(ids);
    app.view.setZoom(2);
  },
  'the middle of three shapes': (app) => {
    const [, b] = addAll(app, rect(0), rect(4), rect(8));
    app.select([b]);
  },
  'a group': (app) => {
    const [a, b] = addAll(app, rect(0), rect(4));
    app.select([a, b]);
    assert.ok(app.run('object.group', {}).ok);
  },
  'a compound path': (app) => {
    const [a, b] = addAll(app, rect(0), rect(4));
    app.select([a, b]);
    assert.ok(app.run('path.makeCompound', {}).ok);
  },
  'one locked, one hidden, nothing selected': (app) => {
    const [a, b] = addAll(app, rect(0), rect(4));
    app.run('object.setProps', { ids: [a], locked: true });
    app.run('object.setProps', { ids: [b], hidden: true });
    app.deselect();
  },
  'something copied': (app) => {
    const [a] = addAll(app, rect(0));
    app.select([a]);
    assert.ok(app.clip.copy());
    app.deselect();
  },
  'a step undone': (app) => {
    addAll(app, rect(0), rect(4));
    app.undo();
  },
  // pass 2 (P2D, selection): Reselect needs a Select-menu choice to repeat; Exit Isolation needs a group that is isolated
  'Select All chosen, then Deselect': (app) => {
    addAll(app, rect(0), rect(4));
    app.catalog.entries.get('select.all').run(app);
    app.deselect();
  },
  'a group isolated': (app) => {
    const [a, b] = addAll(app, rect(0), rect(4));
    app.select([a, b]);
    assert.ok(app.run('object.group', {}).ok);
    app.catalog.entries.get('object.isolate').run(app);
  },
  // pass 2 (guides): Clear Guides needs a guide; Hide / Lock / Make Guides show in the guide switches and the guide list
  'two guides and a part selected': (app) => {
    const [a] = addAll(app, rect(0));
    app.select([a]);
    assert.ok(app.run('guide.add', { axis: 'h', at: 3 }).ok);
    assert.ok(app.run('guide.add', { axis: 'v', at: 5 }).ok);
  },
  // part B: Pathfinder needs shapes that overlap (Intersect refuses two that do not), Transform Again needs something to repeat
  'two overlapping shapes, both selected': (app) => {
    const ids = addAll(app, rect(0), rect(1));
    app.select(ids);
  },
  'a move just made, a second shape selected': (app) => {
    const [a, b] = addAll(app, rect(0), rect(6));
    app.select([a]);
    assert.ok(app.run('object.move', { dx: 1, dy: 0.5 }).ok);
    app.select([b]);
  },
  // pass 2 (P2C): Outline Stroke needs a stroke (the shapes above have none)
  'a thick stroked rectangle selected': (app) => {
    const [a] = addAll(app, makeShapePath({ kind: 'rect', cx: 1, cy: 1, w: 2, h: 2, r: 0, rot: 0 }, { fill: null, stroke: { color: '#000000', width: 0.25 } }));
    app.select([a]);
  },
};

/** Enabled with two shapes selected, but refused in words when the shapes do not overlap. */
const MAY_REFUSE = new Set(['pathfinder.intersect', 'pathfinder.crop', 'pathfinder.minusBack']); // Crop refuses when the top shape overlaps nothing, Minus Back when the top one covers no area (a line)

const snapshot = (app) => JSON.stringify([app.doc.layers, app.selection, app.outline, app.rulers, app.prefs, app.view.zoom, app.panelState, app.clipboard, app.doc.guides, app.doc.origin, app.guidesUi?.visible, app.guidesUi?.locked, app.memo]); // app.memo: View > Hide / Show Bounding Box is kept there

/** Chooses each entry in each situation where it is enabled; returns Map(entry id -> the situation where it changed something). */
async function entriesThatDoSomething(entries) {
  const proven = new Map();
  for (const [stateName, setup] of Object.entries(STATES)) {
    for (const e of entries) {
      const app = makeApp();
      setup(app);
      app.toasts.length = 0;
      if (!isEnabled(e, app)) continue;
      const before = snapshot(app);
      await e.run(app); // part B: Paste is async (it reads the system clipboard first)
      // an entry that can be refused for a reason the drawing decides (Intersect of shapes that do not overlap) says why, as an error message
      if (!MAY_REFUSE.has(e.id)) assert.deepEqual(app.toasts.filter((t) => t.kind === 'error'), [], `${e.id} showed an error in "${stateName}"`);
      if (snapshot(app) !== before) proven.set(e.id, stateName);
    }
  }
  return proven;
}

test('every entry that can run without a window does something when it is chosen (nothing in a menu is inert)', async () => {
  const entries = [...cat.entries.values()].filter((e) => !NEEDS_A_WINDOW.has(e.id));
  const proven = await entriesThatDoSomething(entries);
  const idle = entries.map((e) => e.id).filter((id) => !proven.has(id));
  assert.deepEqual(idle, [], `these entries ran but changed nothing in any of the ${Object.keys(STATES).length} situations tried: ${idle.join(', ')}`);
  assert.ok(proven.size >= 30, `proved ${proven.size} entries`);
});

test('...and that check does notice an entry that does nothing, or one that is greyed out in every situation', async () => {
  const proven = await entriesThatDoSomething([
    E('x.inert'),
    E('x.alwaysOff', { enabled: () => false, run: (app) => app.setOutline(true) }),
    E('x.live', { run: (app) => app.setOutline(!app.outline) }),
    E('x.onlyToasts', { run: (app) => app.toast('hello') }),
  ]);
  assert.deepEqual([...proven.keys()], ['x.live']);
});

test('what the entries do is what their names say', async () => {
  const run = (app, id) => cat.entries.get(id).run(app);
  const app = makeApp();
  const [a, b, c] = addAll(app, rect(0), rect(4), rect(8));
  const order = () => app.doc.layers[0].items.map((i) => i.id);
  assert.deepEqual(order(), [a, b, c]);
  app.select([a]);
  run(app, 'object.front');
  assert.deepEqual(order(), [b, c, a]);
  run(app, 'object.back');
  assert.deepEqual(order(), [a, b, c]);
  run(app, 'object.forward');
  assert.deepEqual(order(), [b, a, c]);
  run(app, 'object.backward');
  assert.deepEqual(order(), [a, b, c]);
  // group and ungroup
  app.select([a, b]);
  run(app, 'object.group');
  assert.equal(app.doc.layers[0].items.length, 2);
  assert.equal(app.doc.layers[0].items.find((i) => i.type === 'group').items.length, 2);
  run(app, 'object.ungroup');
  assert.equal(app.doc.layers[0].items.length, 3);
  assert.ok(app.doc.layers[0].items.every((i) => i.type !== 'group'));
  // lock, hide
  app.select([c]);
  run(app, 'object.lock');
  assert.equal(app.doc.layers[0].items.find((i) => i.id === c).locked, true);
  assert.deepEqual(app.selection.items, [], 'a locked object cannot stay selected');
  run(app, 'object.unlockAll');
  assert.equal(app.doc.layers[0].items.find((i) => i.id === c).locked, false);
  app.select([c]);
  run(app, 'object.hide');
  assert.equal(app.doc.layers[0].items.find((i) => i.id === c).hidden, true);
  run(app, 'object.showAll');
  assert.equal(app.doc.layers[0].items.find((i) => i.id === c).hidden, false);
  // cut, paste, delete
  app.select([a]);
  const before = itemCount(app.doc);
  run(app, 'edit.cut');
  assert.equal(itemCount(app.doc), before - 1);
  await run(app, 'edit.paste'); // part B: Paste is async
  assert.equal(itemCount(app.doc), before);
  await run(app, 'edit.pasteInPlace');
  assert.equal(itemCount(app.doc), before + 1);
  run(app, 'edit.delete');
  assert.equal(itemCount(app.doc), before);
  // undo and redo come back to the same drawing
  const now = app.doc;
  run(app, 'edit.undo');
  assert.notEqual(app.doc, now);
  run(app, 'edit.redo');
  assert.equal(app.doc, now);
});

test('Delete removes the selected anchor points when there are some, else the whole objects', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rect(0), rect(4));
  const del = cat.entries.get('edit.delete');
  app.session.setSelection({ items: [a], anchors: { [a]: [[0, 1]] } });
  del.run(app);
  assert.equal(itemCount(app.doc), 2, 'the path stays');
  const path1 = app.doc.layers[0].items.find((i) => i.id === a);
  // D153 (spec pen-paths ANC-5, selection-transform DIR-09): the corner AND the two sides that met in it go; the path is left open with the other two
  assert.equal(path1.subpaths[0].closed, false, 'the rectangle is open now');
  assert.equal(path1.subpaths[0].segs.length, 2, 'a corner of the rectangle is gone with its two sides: two sides are left');
  app.select([b]);
  del.run(app);
  assert.equal(itemCount(app.doc), 1, 'no anchors selected: the object goes');
});

test('running an entry that has nothing to act on (the key does it anyway) shows the reason, never throws', () => {
  const app = makeApp();
  // the workspace skips entries that are greyed out; the commands themselves refuse in words as well
  const r = app.run('object.group', {});
  assert.equal(r.ok, false);
  assert.ok(app.toasts.some((t) => t.kind === 'error' && t.text.length > 0));
});
