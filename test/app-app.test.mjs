// src/app/app.js: the app object every catalog entry, tool and panel is handed. It owns the session, the view, the active tool and the few
// switches, and tells the rest of the window what changed through events. Nothing here draws, so it runs in Node.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App, APP_NAME } from '../src/app/app.js';
import { registerTool, listTools } from '../src/app/tools/index.js';
import { createSession, DEFAULT_PREFS } from '../src/core/engine.js';
import { createDoc, makeShapePath, makePath } from '../src/core/doc/model.js';

const style = { fill: { color: '#cc0000' }, stroke: null };
const rect = (x) => makeShapePath({ kind: 'rect', cx: x + 1, cy: 1, w: 2, h: 2, r: 0, rot: 0 }, style);
const line = () => makePath([{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [2, 0] }] }], style);

function makeApp(options = {}) {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }), ...options });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const addAll = (app, ...items) => items.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
/** Counts the events of these types. */
function watch(app, ...types) {
  const seen = Object.fromEntries(types.map((t) => [t, 0]));
  for (const t of types) app.on(t, () => { seen[t]++; });
  return seen;
}

test('a new app: an untitled, unsaved-looking-clean drawing, Outline off, rulers on, no tool yet', () => {
  const app = makeApp();
  assert.equal(APP_NAME, 'AlmostVector');
  assert.deepEqual(app.file, { name: 'Untitled', path: null });
  assert.equal(app.title(), 'Untitled - AlmostVector');
  assert.equal(app.isDirty(), false);
  assert.equal(app.outline, false);
  assert.equal(app.rulers, true);
  assert.equal(app.tool, null);
  assert.deepEqual(app.recent, []);
  assert.equal(app.lastDir, '');
  assert.equal(app.activeArtboard(), app.doc.artboards[0]);
  assert.deepEqual(app.prefs, { ...DEFAULT_PREFS });
  assert.deepEqual(app.selection.items, []);
});

test('the preferences handed in are the ones in force (a stored unit shows from the first frame)', () => {
  const app = makeApp({ prefs: { units: 'mm', coords: 'down', nudge: 0.5 } });
  assert.equal(app.prefs.units, 'mm');
  assert.equal(app.prefs.coords, 'down');
  assert.equal(app.prefs.nudge, 0.5);
  assert.equal(app.prefs.gridSize, DEFAULT_PREFS.gridSize);
});

test('the window title: the file\'s name, a bullet while there are unsaved changes (JD PDF\'s way)', () => {
  const app = makeApp();
  addAll(app, rect(0));
  assert.equal(app.isDirty(), true);
  assert.equal(app.title(), '• Untitled - AlmostVector');
  app.session.markSaved();
  app.file = { name: 'bracket.jdv', path: 'C:\\Jobs\\bracket.jdv' };
  assert.equal(app.isDirty(), false);
  assert.equal(app.title(), 'bracket.jdv - AlmostVector');
  app.undo();
  assert.equal(app.title(), '• bracket.jdv - AlmostVector', 'undoing past the save is a change again');
  app.redo();
  assert.equal(app.isDirty(), false, 'and redoing back to the saved state is clean');
  app.extraDirty = true; // a recovered or imported drawing
  assert.equal(app.isDirty(), true);
  assert.equal(app.title(), '• bracket.jdv - AlmostVector');
});

test('events: a command tells the window the document changed, the selection moved and the title may be new', () => {
  const app = makeApp();
  const seen = watch(app, 'change', 'selection', 'title');
  addAll(app, rect(0));
  assert.deepEqual(seen, { change: 1, selection: 1, title: 1 });
  app.deselect();
  assert.deepEqual(seen, { change: 1, selection: 2, title: 1 }, 'selecting is not a document change');
  app.undo();
  assert.equal(seen.change, 2);
});

test('on() gives back the way to stop listening; one listener that breaks does not stop the others', () => {
  const app = makeApp();
  let a = 0;
  let b = 0;
  const off = app.on('hint', () => { a++; });
  app.on('hint', () => { throw new Error('broken listener'); });
  app.on('hint', () => { b++; });
  const logged = [];
  const error = console.error;
  console.error = (...args) => logged.push(args);
  try {
    app.setHint('one');
    off();
    app.setHint('two');
  } finally {
    console.error = error;
  }
  assert.deepEqual([a, b], [1, 2]);
  assert.equal(logged.length, 2, 'the broken one is reported each time');
  assert.equal(app.hint, 'two');
});

test('a new session (New, Open) replaces the old: the old one no longer reaches the window; hover, drag preview and key object are forgotten', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rect(0), rect(4));
  const old = app.session;
  app.setHover(a);
  app.setPreview({ replace: new Map() });
  app.setAlignTo('key');
  app.alignKey = b;
  const seen = watch(app, 'session', 'change', 'selection', 'title');
  const next = createSession({ doc: createDoc({ w: 5, h: 5 }), prefs: app.prefs });
  app.setSession(next);
  assert.equal(app.session, next);
  assert.deepEqual(seen, { session: 1, change: 1, selection: 1, title: 1 });
  assert.equal(app.hoverId, null);
  assert.equal(app.preview, null);
  assert.equal(app.alignKey, null);
  // the old session is cut off
  old.execute('object.add', { items: [rect(8)] });
  assert.deepEqual(seen, { session: 1, change: 1, selection: 1, title: 1 }, 'nothing from the old one');
  next.execute('object.add', { items: [rect(0)] });
  assert.equal(seen.change, 2);
});

test('run(): the command\'s answer comes back; a refusal is shown as an error message unless asked to be quiet', () => {
  const app = makeApp();
  const ok = app.run('object.add', { items: [rect(0)] });
  assert.equal(ok.ok, true);
  assert.deepEqual(app.toasts, []);
  app.deselect();
  const no = app.run('object.group', {});
  assert.equal(no.ok, false);
  assert.deepEqual(app.toasts, [{ text: no.error, kind: 'error' }]);
  assert.ok(no.error.length > 5);
  const quiet = app.run('object.group', {}, { quiet: true });
  assert.equal(quiet.ok, false);
  assert.equal(app.toasts.length, 1);
  const unknown = app.run('no.such.command', {});
  assert.equal(unknown.ok, false, 'an unknown command is a refusal, not a crash');
});

test('can(): the command\'s own answer for the document and selection now; an unknown command can do nothing', () => {
  const app = makeApp();
  assert.equal(app.can('no.such.command'), false);
  assert.equal(app.can('object.group'), false, 'nothing selected');
  const [a, b] = addAll(app, rect(0), rect(4));
  app.select([a, b]);
  assert.equal(app.can('object.group'), true);
  assert.equal(app.can('object.ungroup'), true, 'the command only asks for a selection (the menu entry asks for a group, and says so itself)');
  assert.equal(app.can('object.add'), true, 'a command with no condition can always run');
});

test('selection helpers: groups count as one, nothing inside a selected group, bounds of what is selected', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rect(0), rect(4), rect(8));
  app.deselect();
  assert.equal(app.selectionBounds(), null, 'nothing selected, no box');
  app.select([a, b]);
  assert.deepEqual(app.selectedIds(), [a, b]);
  assert.deepEqual(app.selectedItems().map((f) => f.item.id), [a, b]);
  assert.deepEqual(app.selectionBounds(), [0, 0, 6, 2]);
  assert.ok(app.run('object.group', {}).ok);
  const group = app.selection.items[0];
  assert.deepEqual(app.selectedIds(), [group]);
  app.session.setSelection({ items: [group, a], anchors: {} });
  assert.deepEqual(app.selectedIds(), [group], 'a path inside a selected group is not a second thing');
  app.select([c]);
  assert.deepEqual(app.selectionBounds(), [8, 0, 10, 2]);
  app.deselect();
  assert.deepEqual(app.selection.items, []);
  assert.equal(app.selectionBounds(), null);
  assert.deepEqual(app.selectedItems(), []);
});

test('a selected id that is no longer in the drawing is dropped, not remembered', () => {
  const app = makeApp();
  const [a] = addAll(app, rect(0));
  app.select([a, 'p999']);
  assert.deepEqual(app.selection.items, [a]);
});

test('setPrefs: the change is in force at once, announced, and written (persist); a bad value is ignored', () => {
  const app = makeApp();
  let written = 0;
  app.persist = () => { written++; };
  const seen = watch(app, 'prefs');
  const now = app.setPrefs({ units: 'mm', nudge: 0.25 });
  assert.equal(now.units, 'mm');
  assert.equal(app.prefs.nudge, 0.25);
  assert.deepEqual([seen.prefs, written], [1, 1]);
  app.setPrefs({ units: 'cubits', nudge: -1, bogus: true });
  assert.equal(app.prefs.units, 'mm', 'the bad unit is ignored');
  assert.equal(app.prefs.nudge, 0.25);
  assert.ok(!('bogus' in app.prefs));
});

test('setLastDir remembers the folder of the last Open or Save As and has it written, once per change', () => {
  const app = makeApp();
  let written = 0;
  app.persist = () => { written++; };
  app.setLastDir('C:\\Jobs');
  assert.deepEqual([app.lastDir, written], ['C:\\Jobs', 1]);
  app.setLastDir('C:\\Jobs');
  assert.equal(written, 1, 'the same folder is not a change');
  for (const bad of ['', null, undefined, 5, {}]) app.setLastDir(bad);
  assert.deepEqual([app.lastDir, written], ['C:\\Jobs', 1], 'nothing that is not a folder name');
  app.setLastDir('/home/me');
  assert.deepEqual([app.lastDir, written], ['/home/me', 2]);
});

test('panelInfo: a panel nobody has touched is open and shown; setPanel changes what is given, announces it and has it written', () => {
  const app = makeApp();
  let written = 0;
  app.persist = () => { written++; };
  const seen = watch(app, 'ui');
  assert.deepEqual(app.panelInfo('layers'), { open: true, shown: true });
  app.setPanel('layers', { open: false });
  assert.deepEqual(app.panelInfo('layers'), { open: false, shown: true });
  app.setPanel('layers', { shown: false });
  assert.deepEqual(app.panelInfo('layers'), { open: false, shown: false });
  assert.deepEqual(app.panelInfo('align'), { open: true, shown: true }, 'each panel on its own');
  assert.deepEqual([seen.ui, written], [2, 2]);
});

test('Outline and rulers are switches: announced, and the rulers (not Outline) are written with the preferences', () => {
  const app = makeApp();
  let written = 0;
  app.persist = () => { written++; };
  const seen = watch(app, 'ui');
  app.setOutline(true);
  assert.equal(app.outline, true);
  assert.deepEqual([seen.ui, written], [1, 0], 'Outline is per drawing session, not remembered');
  app.setOutline(0);
  assert.equal(app.outline, false);
  app.setRulers(false);
  assert.equal(app.rulers, false);
  assert.equal(written, 1);
  assert.equal(seen.ui, 3);
});

test('Align panel: "Key Object" remembers which one; choosing anything else forgets it', () => {
  const app = makeApp();
  const seen = watch(app, 'ui');
  assert.equal(app.alignTo, 'selection');
  app.setAlignTo('key');
  app.alignKey = 'p3';
  app.setAlignTo('key');
  assert.equal(app.alignKey, 'p3');
  app.setAlignTo('artboard');
  assert.equal(app.alignKey, null);
  assert.equal(app.alignTo, 'artboard');
  assert.equal(seen.ui, 3);
});

test('hover, drag preview, pointer and hint: each tells the window when it changes; the same hover is no news', () => {
  const app = makeApp();
  const seen = watch(app, 'hover', 'preview', 'pointer', 'hint');
  app.setHover('p1');
  app.setHover('p1');
  app.setHover(null);
  app.setPreview({ replace: new Map() });
  app.setPointer({ doc: [1, 2], screen: [3, 4] });
  app.setHint('Click to select.');
  assert.deepEqual(seen, { hover: 2, preview: 1, pointer: 1, hint: 1 });
  assert.deepEqual(app.pointer, { doc: [1, 2], screen: [3, 4] });
  app.setHint(undefined);
  assert.equal(app.hint, '');
});

// ───────────────────────────── tools ─────────────────────────────

function spyTool(id, extra = {}) {
  const calls = [];
  registerTool({
    id, title: 'Spy', icon: 'select', order: 700, hint: `The ${id} tool is active.`,
    activate() { calls.push([id, 'activate', this.app === undefined ? 'no app' : 'app']); },
    deactivate() { calls.push([id, 'deactivate']); },
    cancel() { calls.push([id, 'cancel']); },
    ...extra,
  });
  return calls;
}

test('setTool: the tool is activated for this app, the status bar words come from it, and everybody is told', () => {
  const calls = spyTool('zz-app-one');
  const app = makeApp();
  const seen = watch(app, 'tool', 'hint');
  assert.equal(app.setTool('zz-app-one'), true);
  assert.equal(app.tool.id, 'zz-app-one');
  assert.equal(app.tool.app, app);
  assert.deepEqual(calls, [['zz-app-one', 'activate', 'app']]);
  assert.equal(app.hint, 'The zz-app-one tool is active.');
  assert.deepEqual(seen, { tool: 1, hint: 1 });
  assert.equal(app.setTool('zz-app-one'), true, 'asking for the active tool is fine...');
  assert.deepEqual(seen, { tool: 1, hint: 1 }, '...and changes nothing');
  assert.equal(calls.length, 1);
});

test('setTool: an unknown tool is refused and the active one stays; switching cancels and deactivates the one that leaves', () => {
  const callsA = spyTool('zz-app-a');
  const callsB = spyTool('zz-app-b', { hint() { return 'Words from a function.'; } });
  const app = makeApp();
  app.setTool('zz-app-a');
  assert.equal(app.setTool('no-such-tool'), false);
  assert.equal(app.tool.id, 'zz-app-a');
  app.setTool('zz-app-b');
  assert.deepEqual(callsA, [['zz-app-a', 'activate', 'app'], ['zz-app-a', 'cancel'], ['zz-app-a', 'deactivate']]);
  assert.equal(app.previousToolId, 'zz-app-a');
  assert.equal(app.hint, 'Words from a function.');
  app.setTool('zz-app-a');
  assert.equal(app.previousToolId, 'zz-app-b');
  assert.equal(callsB.at(-1)[1], 'deactivate');
  assert.equal(callsA.filter((c) => c[1] === 'activate').length, 2, 'activated again when chosen again');
});

test('two apps never share a tool\'s state, and a tool keeps its state while another is active', () => {
  spyTool('zz-app-state', { remembered: 0 });
  const a = makeApp();
  const b = makeApp();
  a.setTool('zz-app-state');
  b.setTool('zz-app-state');
  assert.notEqual(a.tool, b.tool);
  a.tool.remembered = 7;
  assert.equal(b.tool.remembered, 0);
  a.setTool('zz-app-one');
  a.setTool('zz-app-state');
  assert.equal(a.tool.remembered, 7, 'the same instance comes back');
});

test('undo and redo first cancel what the tool is in the middle of, then step through the history', () => {
  const calls = spyTool('zz-app-cancel');
  const app = makeApp();
  addAll(app, rect(0));
  app.setTool('zz-app-cancel');
  calls.length = 0;
  assert.equal(app.undo(), true);
  assert.deepEqual(calls, [['zz-app-cancel', 'cancel']]);
  assert.equal(app.doc.layers[0].items.length, 0);
  assert.equal(app.redo(), true);
  assert.deepEqual(calls.map((c) => c[1]), ['cancel', 'cancel']);
  assert.equal(app.doc.layers[0].items.length, 1);
  assert.equal(app.undo() && app.undo(), false, 'nothing more to undo');
});

test('a new session winds the tool up in the drawing it belongs to (cancel, deactivate) before the swap, then starts it on the new one', () => {
  const calls = spyTool('zz-app-session');
  const app = makeApp();
  app.setTool('zz-app-session');
  calls.length = 0;
  const old = app.session;
  const seen = [];
  const next = createSession({ doc: createDoc(), prefs: app.prefs });
  const tool = app.tool;
  for (const m of ['cancel', 'deactivate']) { const f = tool[m]; tool[m] = function (...a) { seen.push([m, app.session === old]); return f?.apply(this, a); }; }
  app.setSession(next);
  assert.deepEqual(seen, [['cancel', true], ['deactivate', true]], 'both ran while the old drawing was still the session');
  assert.deepEqual(calls.map((c) => c[1]), ['cancel', 'deactivate', 'activate']);
  assert.equal(app.session, next);
});

test('toolList is the registry in strip order', () => {
  const app = makeApp();
  assert.deepEqual(app.toolList().map((t) => t.id), listTools().map((t) => t.id));
  assert.equal(app.toolList()[0].id, 'select');
});

test('destroy lets the active tool stop what it started: cancel, then deactivate, once', () => {
  const calls = spyTool('zz-app-destroy');
  const app = makeApp();
  app.setTool('zz-app-destroy');
  calls.length = 0;
  app.destroy();
  app.destroy();
  assert.deepEqual(calls, [['zz-app-destroy', 'cancel'], ['zz-app-destroy', 'deactivate']]);
});

test('destroy goes on when the tool fails while stopping', () => {
  spyTool('zz-app-destroy-bad', { deactivate() { throw new Error('the tool broke'); } });
  const app = makeApp();
  app.setTool('zz-app-destroy-bad');
  const seen = watch(app, 'change');
  const original = console.error;
  const reported = [];
  console.error = (...a) => reported.push(a);
  try {
    app.destroy();
  } finally {
    console.error = original;
  }
  assert.equal(reported.length, 1, 'the failure is reported, not thrown');
  app.session.execute('object.add', { items: [line()] });
  assert.equal(seen.change, 0, 'and the listeners were still taken off');
});

test('destroy stops everything reaching the listeners', () => {
  const app = makeApp();
  const seen = watch(app, 'change');
  const session = app.session;
  app.destroy();
  session.execute('object.add', { items: [line()] });
  app.setHint('late');
  assert.equal(seen.change, 0);
});
