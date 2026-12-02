import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, replayJournal, DEFAULT_PREFS, normalizePrefs, mergePrefs, cleanSelection, EMPTY_SELECTION } from '../src/core/engine.js';
import { createHistory } from '../src/core/history.js';
import { defineCommand, getCommand, listCommands, CommandError } from '../src/core/commands/registry.js';
import { createDoc, makePath, makeShapePath, validateDoc } from '../src/core/doc/model.js';
import * as P from '../src/core/geom/path.js';
import { prng, rangeOf, clone } from './helpers.mjs';

const STROKE = { fill: null, stroke: { color: '#000000', width: 0.1 } };
const rect = (x, y, w, h, style) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style);
const tri = (style) => makePath([P.polylineSubpath([[0, 0], [4, 0], [2, 3]], true)], style);

/** A session with n rectangles added (selected). */
function sessionWith(n = 3, opts = {}) {
  const s = createSession({ doc: createDoc({ w: 100, h: 100 }), ...opts });
  const items = [];
  for (let i = 0; i < n; i++) items.push(rect(i * 10, 0, 5, 5));
  if (n) assert.equal(s.execute('object.add', { items }).ok, true);
  return s;
}

/** Throws unless every layer of the document is deep-frozen. */
function assertDeepFrozen(v, path = 'doc') {
  if (v && typeof v === 'object') {
    assert.ok(Object.isFrozen(v), `${path} is frozen`);
    for (const k of Object.keys(v)) assertDeepFrozen(v[k], `${path}.${k}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// test-only commands (the registry is process-wide; each test file runs in its own process)

defineCommand({
  id: 'test.rename',
  label: 'Rename test',
  run(draft, params, ctx) {
    if (params.fail) throw new CommandError('Refused on purpose');
    draft.layers[0].name = params.name;
    if (params.after) draft.layers[0].name = `${params.after}!`;
    if (params.selectNothing) return { selection: { items: [], anchors: {} } };
    return undefined;
  },
});

defineCommand({
  id: 'test.explode',
  label: 'Explode test',
  run(draft) {
    draft.layers[0].name = 'half way';
    null.boom(); // a bug in a command
  },
});

defineCommand({
  id: 'test.touchOnly',
  label: 'Touch only',
  run(draft) {
    const items = draft.layers[0].items;
    if (items.length) items[0] = JSON.parse(JSON.stringify(items[0])); // a new object with the very same content
  },
});

// ---------------------------------------------------------------------------------------------------------------
// registry

test('registry: defineCommand checks its input, ids are unique, getCommand / listCommands see them', () => {
  assert.throws(() => defineCommand({ id: 'bad', label: 'x', run() {} }), /must look like/);
  assert.throws(() => defineCommand({ id: 'a.b', label: '', run() {} }), /needs a label/);
  assert.throws(() => defineCommand({ id: 'a.b', label: 'x' }), /needs a run function/);
  assert.throws(() => defineCommand({ id: 'a.b', label: 'x', run() {}, enabled: 3 }), /enabled must be a function/);
  assert.throws(() => defineCommand({ id: 'test.rename', label: 'again', run() {} }), /already defined/);
  const c = getCommand('test.rename');
  assert.equal(c.id, 'test.rename');
  assert.equal(c.label, 'Rename test');
  assert.ok(Object.isFrozen(c));
  assert.equal(getCommand('nope.nothing'), undefined);
  const ids = listCommands().map((x) => x.id);
  assert.ok(ids.includes('object.move') && ids.includes('test.rename'));
  assert.equal(new Set(ids).size, ids.length, 'no id twice');
  const err = new CommandError('Because');
  assert.ok(err instanceof Error && err.name === 'CommandError' && err.message === 'Because');
});

test('registry: every catalogue command (and object.delete, which the catalogue forgot) except path.offset / path.boolean is defined, with a sentence-case label', () => {
  const wanted = [
    'object.add', 'object.transform', 'object.move', 'object.setStyle', 'object.setShape', 'object.expandShape', 'object.group', 'object.ungroup', 'object.delete',
    'object.arrange', 'object.setProps', 'object.unlockAll', 'object.showAll', 'object.align', 'object.distribute', 'object.reorder',
    'path.create', 'path.penAdd', 'path.penClose', 'path.moveAnchors', 'path.moveHandle', 'path.moveSegment', 'path.insertAnchor', 'path.deleteAnchors',
    'path.convertAnchor', 'path.split', 'path.join', 'path.close', 'path.reverse', 'path.makeCompound', 'path.releaseCompound', 'path.fromPoints',
    'layer.add', 'layer.delete', 'layer.setProps', 'layer.move', 'doc.setArtboard',
  ];
  for (const id of wanted) {
    const c = getCommand(id);
    assert.ok(c, `${id} is defined`);
    assert.match(c.label, /^[A-Z][a-z]/, `${id} label starts with a capital then lower case: ${c.label}`);
    assert.doesNotMatch(c.label, /[A-Z].*\s[A-Z]/, `${id} label is sentence case: ${c.label}`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// history

test('history: push, undo, redo, labels travel with the steps, the redo tail is dropped by a new push', () => {
  const h = createHistory();
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), null);
  h.push({ n: 1 });
  h.push({ n: 2 });
  h.push({ n: 3 });
  assert.equal(h.position, 3);
  assert.equal(h.nextUndo().n, 3);
  assert.equal(h.undo().n, 3);
  assert.equal(h.undo().n, 2);
  assert.equal(h.nextRedo().n, 2);
  assert.deepEqual(h.applied().map((x) => x.n), [1]);
  assert.equal(h.redo().n, 2);
  h.undo();
  h.push({ n: 4 });
  assert.equal(h.canRedo(), false, 'the undone step 3 is gone');
  assert.deepEqual(h.applied().map((x) => x.n), [1, 4]);
  assert.equal(h.size, 2);
});

test('history: the limit drops the oldest steps; dirty follows the position; a lost saved state stays dirty', () => {
  assert.throws(() => createHistory({ limit: 0 }), RangeError);
  const h = createHistory({ limit: 3 });
  assert.equal(h.dirty, false, 'new history is clean');
  h.push({ n: 1 });
  assert.equal(h.dirty, true);
  h.markSaved();
  assert.equal(h.dirty, false);
  h.push({ n: 2 });
  assert.equal(h.dirty, true);
  h.undo();
  assert.equal(h.dirty, false, 'back at the saved position');
  h.redo();
  h.push({ n: 3 });
  h.push({ n: 4 });
  assert.equal(h.size, 3, 'limit 3');
  assert.deepEqual(h.applied().map((x) => x.n), [2, 3, 4]);
  h.undo();
  h.undo();
  h.undo();
  assert.equal(h.canUndo(), false);
  assert.equal(h.dirty, false, 'the saved state (after step 1) is where the kept steps begin: still reachable');
  // a saved state that fell off the far end is gone for good
  const f = createHistory({ limit: 3 });
  f.push({ n: 1 });
  f.markSaved();
  for (const n of [2, 3, 4, 5]) f.push({ n });
  while (f.canUndo()) f.undo();
  assert.equal(f.dirty, true, 'the saved state fell off the history: it is not reachable any more');
  // saved at the start of what is kept stays reachable
  const g = createHistory({ limit: 2 });
  g.push({ n: 1 });
  g.markSaved();
  g.push({ n: 2 });
  g.push({ n: 3 });
  g.undo();
  g.undo();
  assert.equal(g.dirty, false, 'the state before step 2 is the saved one and still reachable');
  // new step from below the saved position drops the saved state with the redo tail
  const k = createHistory();
  k.push({ n: 1 });
  k.push({ n: 2 });
  k.markSaved();
  k.undo();
  k.push({ n: 3 });
  assert.equal(k.dirty, true);
  k.undo();
  k.undo();
  assert.equal(k.dirty, true);
  k.markSaved();
  assert.equal(k.dirty, false);
  // clear
  const c = createHistory();
  c.push({ n: 1 });
  c.clear();
  assert.equal(c.canUndo(), false);
  assert.equal(c.dirty, true, 'it was not saved');
  c.markSaved();
  c.clear();
  assert.equal(c.dirty, false);
});

test('history: a mark is a place to go back to: since() counts the steps after it, rollback() drops them (the undone ones too)', () => {
  const h = createHistory();
  h.push({ n: 1 });
  h.push({ n: 2 });
  const m = h.mark();
  assert.equal(h.since(m), 0, 'nothing done since');
  assert.deepEqual(h.rollback(m), [], 'rolling back to where it already is does nothing');
  assert.equal(h.position, 2);
  h.push({ n: 3 });
  h.push({ n: 4 });
  assert.equal(h.since(m), 2);
  h.undo();
  assert.equal(h.since(m), 1, 'only the applied steps count');
  const dropped = h.rollback(m);
  assert.deepEqual(dropped.map((x) => x.n), [3], 'the steps that were applied after the mark, newest first');
  assert.equal(h.position, 2);
  assert.equal(h.size, 2, 'the undone step 4 is gone too');
  assert.equal(h.canRedo(), false);
  assert.deepEqual(h.applied().map((x) => x.n), [1, 2]);
  assert.equal(h.since(m), 0, 'the mark is still good afterwards');
  // a mark made at the very start
  const g = createHistory();
  const start = g.mark();
  g.push({ n: 1 });
  g.push({ n: 2 });
  assert.equal(g.since(start), 2);
  assert.deepEqual(g.rollback(start).map((x) => x.n), [2, 1]);
  assert.equal(g.position, 0);
  assert.equal(g.canUndo(), false);
  // undone past the mark: not reachable, nothing changes
  const u = createHistory();
  u.push({ n: 1 });
  const um = u.mark();
  u.push({ n: 2 });
  u.undo();
  u.undo();
  assert.equal(u.since(um), -1);
  assert.equal(u.rollback(um), null);
  assert.equal(u.position, 0);
  assert.equal(u.canRedo(), true, 'a refused rollback changes nothing');
  // a new step after undoing past the mark replaces the step the mark held: the mark is gone
  u.push({ n: 3 });
  assert.equal(u.since(um), -1);
  // foreign and bad marks
  for (const bad of [null, undefined, 0, 'x', {}, { step: {}, base: 0 }, { step: undefined, base: 0 }]) {
    assert.equal(h.since(bad), -1, JSON.stringify(bad));
    assert.equal(h.rollback(bad), null, JSON.stringify(bad));
  }
  const other = createHistory();
  other.push({ n: 1 });
  assert.equal(h.since(other.mark()), -1, 'a mark of another history');
  // the limit: a mark whose step fell off the far end is gone; so is a start mark once any step has
  const l = createHistory({ limit: 2 });
  const s0 = l.mark();
  l.push({ n: 1 });
  const s1 = l.mark();
  l.push({ n: 2 });
  assert.equal(l.since(s0), 2, 'nothing has fallen off yet');
  l.push({ n: 3 });
  assert.equal(l.since(s0), -1, 'step 1 fell off the end: the start is not reachable');
  assert.equal(l.since(s1), -1, 'the step the mark held fell off');
  const s2 = l.mark();
  l.push({ n: 4 });
  assert.equal(l.since(s2), 1);
  // clear forgets every mark
  const c = createHistory();
  const c0 = c.mark();
  c.push({ n: 1 });
  const c1 = c.mark();
  c.clear();
  assert.equal(c.since(c0), -1);
  assert.equal(c.since(c1), -1);
  // marks are frozen values that do not change when the history does
  assert.ok(Object.isFrozen(c.mark()));
});

test('history: rolling back keeps dirty exact (a saved state after the mark goes with the steps)', () => {
  const h = createHistory();
  h.push({ n: 1 });
  h.markSaved();
  const m = h.mark();
  h.push({ n: 2 });
  assert.equal(h.dirty, true);
  h.rollback(m);
  assert.equal(h.dirty, false, 'saved at the mark, clean again');
  // saved after the mark: that state is gone
  h.push({ n: 3 });
  h.markSaved();
  assert.equal(h.dirty, false);
  h.rollback(m);
  assert.equal(h.dirty, true, 'the saved state was one of the dropped steps');
  h.undo();
  h.undo();
  assert.equal(h.dirty, true, 'and it can never be reached again');
  // never saved: stays unsaved
  const n = createHistory();
  const m0 = n.mark();
  n.push({ n: 1 });
  n.rollback(m0);
  assert.equal(n.dirty, false, 'a new history is clean, and rolling back to its start is the same state');
  const p = createHistory();
  p.push({ n: 1 });
  const pm = p.mark();
  p.push({ n: 2 });
  p.rollback(pm);
  assert.equal(p.dirty, true, 'unsaved before, unsaved after');
  // saved before the mark: still dirty after, as it was
  const q = createHistory();
  q.push({ n: 1 });
  q.markSaved();
  q.push({ n: 2 });
  const qm = q.mark();
  q.push({ n: 3 });
  q.rollback(qm);
  assert.equal(q.dirty, true);
  q.undo();
  assert.equal(q.dirty, false, 'undo still reaches the saved state');
});

// ---------------------------------------------------------------------------------------------------------------
// preferences

test('prefs: DEFAULT_PREFS is exactly the specified set, frozen', () => {
  assert.deepEqual({ ...DEFAULT_PREFS }, {
    units: 'frac', coords: 'cad', nudge: 1 / 16, bigNudge: 10, scaleStrokes: false, scaleCorners: false, wheel: 'zoom', snapping: true, snapGrid: false, gridSize: 1, gridDivisions: 8, showGrid: false,
    smartGuides: true, snapPoints: true, snapTolPx: 6, pencilTol: 2, autosaveMinutes: 5, theme: 'system',
  });
  assert.ok(Object.isFrozen(DEFAULT_PREFS));
  assert.throws(() => {
    DEFAULT_PREFS.units = 'mm';
  });
});

test('prefs: normalizePrefs keeps good values, drops unknown keys, replaces bad ones', () => {
  for (const junk of [undefined, null, 'x', [1, 2], {}]) assert.deepEqual(normalizePrefs(junk), { ...DEFAULT_PREFS });
  const good = { units: 'mm', coords: 'down', nudge: 0.25, bigNudge: 5, scaleStrokes: true, scaleCorners: true, wheel: 'scroll', snapping: false, snapGrid: true, gridSize: 0.5, gridDivisions: 4, showGrid: true, smartGuides: false, snapPoints: false, snapTolPx: 10, pencilTol: 3.5, autosaveMinutes: 0, theme: 'dark' };
  assert.deepEqual(normalizePrefs(good), good);
  assert.deepEqual(normalizePrefs({ ...good, extra: 1 }), good);
  const bad = normalizePrefs({ units: 'furlongs', coords: 'up', nudge: -1, bigNudge: 0, scaleStrokes: 'yes', scaleCorners: 'yes', wheel: 'sideways', snapping: 1, snapGrid: 1, gridSize: NaN, gridDivisions: 2.5, showGrid: null, smartGuides: 'no', snapPoints: undefined, snapTolPx: Infinity, pencilTol: '2', autosaveMinutes: -5, theme: 'blue' });
  assert.deepEqual(bad, { ...DEFAULT_PREFS });
  assert.equal(normalizePrefs({ gridDivisions: 0 }).gridDivisions, 8);
  assert.equal(normalizePrefs({ gridDivisions: 101 }).gridDivisions, 8);
  assert.equal(normalizePrefs({ gridDivisions: 16 }).gridDivisions, 16);
  assert.equal(normalizePrefs({ autosaveMinutes: 0 }).autosaveMinutes, 0);
  assert.deepEqual(normalizePrefs({ units: 'pt', nudge: 'x' }), { ...DEFAULT_PREFS, units: 'pt' });
  const a = normalizePrefs({});
  a.units = 'dec';
  assert.equal(normalizePrefs({}).units, 'frac', 'a new, unfrozen object every time');
});

test('prefs: normalizePrefs is idempotent and always yields exactly the default keys (random junk)', () => {
  const rng = prng(2);
  const junk = [undefined, null, 0, -1, 1.5, 100, NaN, Infinity, '', 'frac', 'mm', 'down', 'dark', true, false, [], {}, [1]];
  const keys = [...Object.keys(DEFAULT_PREFS), 'zzz', 'toString', '__proto__'];
  for (let n = 0; n < 300; n++) {
    const o = {};
    for (const k of keys) if (rng() < 0.6) Object.defineProperty(o, k, { value: junk[Math.floor(rng() * junk.length)], enumerable: true, configurable: true, writable: true });
    const out = normalizePrefs(o);
    assert.deepEqual(Object.keys(out), Object.keys(DEFAULT_PREFS));
    assert.deepEqual(normalizePrefs(out), out);
  }
});

test('prefs: mergePrefs changes some preferences and ignores bad patch values', () => {
  const base = normalizePrefs({ units: 'mm' });
  assert.deepEqual(mergePrefs(base, { coords: 'down', nudge: 0.5 }), { ...base, coords: 'down', nudge: 0.5 });
  assert.deepEqual(mergePrefs(base, { coords: 'sideways', nudge: -3, nope: 1 }), base);
  assert.deepEqual(mergePrefs(undefined, { theme: 'light' }), { ...DEFAULT_PREFS, theme: 'light' });
  assert.deepEqual(mergePrefs(base, null), base);
  assert.deepEqual(mergePrefs({ units: 'bogus' }, {}), { ...DEFAULT_PREFS });
});

// ---------------------------------------------------------------------------------------------------------------
// the session

test('session: a fresh session - frozen copy of the document, empty selection, top layer active, nothing to undo, clean', () => {
  const start = createDoc({ w: 20, h: 10 });
  const s = createSession({ doc: start });
  assert.deepEqual(s.doc, start);
  assert.notEqual(s.doc, start, 'a copy: the session never touches the object it was given');
  assert.ok(!Object.isFrozen(start), 'the caller\'s object is not frozen');
  assertDeepFrozen(s.doc);
  assert.deepEqual(s.selection, { items: [], anchors: {} });
  assert.equal(s.selection, EMPTY_SELECTION);
  assert.equal(s.activeLayer, 'L1');
  assert.equal(s.canUndo(), false);
  assert.equal(s.canRedo(), false);
  assert.equal(s.undoLabel(), null);
  assert.equal(s.redoLabel(), null);
  assert.equal(s.dirty, false);
  assert.deepEqual(s.journal, []);
  assert.deepEqual({ ...s.prefs }, { ...DEFAULT_PREFS });
  assert.equal(s.undo(), false);
  assert.equal(s.redo(), false);
  assert.deepEqual(createSession().doc, createDoc(), 'no document: a new empty one');
  const two = createDoc();
  two.layers.push({ id: 'L2', name: 'Top', color: '#e2574a', visible: true, locked: false, items: [] });
  two.nextId = 3;
  assert.equal(createSession({ doc: two }).activeLayer, 'L2', 'the top layer starts active');
});

test('session: a document that is not valid is refused in plain words', () => {
  const bad = createDoc();
  bad.layers[0].name = 5;
  assert.throws(() => createSession({ doc: bad }), (e) => e instanceof RangeError && /not a valid AlmostVector document/.test(e.message));
  assert.throws(() => createSession({ doc: { nope: 1 } }), RangeError);
});

test('session: execute returns { ok, selection, changed }; failures say why and change nothing', () => {
  const s = sessionWith(2);
  const before = { doc: s.doc, sel: s.selection, layer: s.activeLayer, undoLabel: s.undoLabel(), journal: s.journal.length, dirty: s.dirty };
  const events = [];
  s.on('change', (e) => events.push(['change', e.kind]));
  s.on('selection', () => events.push(['selection']));
  for (const [id, params, expect] of [
    ['no.such', {}, /There is no command "no.such"/],
    ['object.move', 5, /parameters must be an object/],
    ['object.move', [1], /parameters must be an object/],
    ['object.move', { dx: 'a', dy: 1 }, /dx must be a number/],
    ['object.move', { dx: 1, dy: 1, ids: ['p99'] }, /There is no object with the id "p99"/],
    ['test.rename', { name: 'x', fail: true }, /^Refused on purpose$/],
  ]) {
    const r = s.execute(id, params);
    assert.equal(r.ok, false, id);
    assert.match(r.error, expect);
    assert.equal(r.internal, undefined, 'a refusal is not an internal error');
  }
  assert.equal(s.doc, before.doc, 'document untouched (same object)');
  assert.equal(s.selection, before.sel);
  assert.equal(s.activeLayer, before.layer);
  assert.equal(s.undoLabel(), before.undoLabel);
  assert.equal(s.journal.length, before.journal);
  assert.equal(s.dirty, before.dirty);
  assert.deepEqual(events, [], 'no events for failures');
});

test('session: a command that blows up part way is an internal error and leaves everything untouched', () => {
  const s = sessionWith(1);
  const doc = s.doc;
  const r = s.execute('test.explode', {});
  assert.equal(r.ok, false);
  assert.equal(r.internal, true);
  assert.match(r.error, /Explode test failed/);
  assert.equal(s.doc, doc, 'the half-done change (a layer name) never reached the document');
  assert.equal(s.doc.layers[0].name, 'Layer 1');
  assert.equal(s.canUndo(), true);
  assert.equal(s.undoLabel(), 'Add object');
});

test('session: a command that leaves the document as it was makes no history step (also when it rebuilds equal objects)', () => {
  const s = sessionWith(2);
  const steps = s.journal.length;
  const events = [];
  s.on('change', () => events.push('change'));
  const ids = s.selection.items;
  for (const [id, params] of [
    ['object.move', { dx: 0, dy: 0 }],
    ['object.arrange', { to: 'front', ids: [ids[1]] }], // already in front
    ['object.setStyle', { style: { opacity: 1 } }],
    ['object.transform', { m: [1, 0, 0, 1, 0, 0] }],
    ['object.unlockAll', {}],
    ['object.showAll', {}],
    ['test.touchOnly', {}],
    ['test.rename', { name: 'Layer 1' }],
  ]) {
    const r = s.execute(id, params);
    assert.equal(r.ok, true, `${id}: ${r.error}`);
    assert.equal(r.changed, false, id);
  }
  assert.equal(s.journal.length, steps);
  assert.equal(s.dirty, true, 'dirty from the add, as before');
  assert.deepEqual(events, []);
  s.markSaved();
  s.execute('object.move', { dx: 0, dy: 0 });
  assert.equal(s.dirty, false, 'a no-op does not dirty the document');
});

test('session: execute copies its params (the caller can reuse and change them) and params may not be changed by commands', () => {
  const s = sessionWith(1);
  const params = { dx: 1, dy: 2 };
  s.execute('object.move', params);
  params.dx = 500;
  assert.equal(s.journal[1].params.dx, 1);
  assert.ok(Object.isFrozen(s.journal[1].params));
  const items = [rect(0, 0, 1, 1)];
  s.execute('object.add', { items });
  items[0].subpaths[0].start = [99, 99];
  const added = s.doc.layers[0].items.at(-1);
  assert.deepEqual(added.subpaths[0].start, [0, 1], 'the item the session holds is not the caller\'s object');
});

test('session: undo and redo restore document, selection and labels; a new command drops the redo tail', () => {
  const s = sessionWith(3);
  const ids = [...s.selection.items];
  const snap = [{ doc: s.doc, sel: s.selection }];
  s.setSelection({ items: [ids[0]] });
  assert.equal(s.execute('object.move', { dx: 1, dy: 0 }).ok, true);
  snap.push({ doc: s.doc, sel: s.selection });
  s.setSelection({ items: [ids[1], ids[2]] });
  assert.equal(s.execute('object.setStyle', { style: { fill: { color: '#ff0000' } } }).ok, true);
  snap.push({ doc: s.doc, sel: s.selection });
  assert.equal(s.undoLabel(), 'Change fill');
  assert.equal(s.canRedo(), false);

  s.setSelection({ items: [ids[0], ids[2]] }); // the user clicks around: not an undo step
  assert.equal(s.undo(), true);
  assert.deepEqual(s.doc, snap[1].doc);
  assert.deepEqual(s.selection, { items: [ids[1], ids[2]], anchors: {} }, 'the selection the command saw is back');
  assert.equal(s.redoLabel(), 'Change fill');
  assert.equal(s.undoLabel(), 'Move');
  assert.equal(s.undo(), true);
  assert.deepEqual(s.doc, snap[0].doc);
  assert.deepEqual(s.selection, { items: [ids[0]], anchors: {} });
  assert.equal(s.undo(), true);
  assert.equal(s.undoLabel(), null);
  assert.deepEqual(s.doc, createDoc({ w: 100, h: 100 }));
  assert.equal(s.undo(), false);
  assert.equal(s.redo(), true);
  assert.equal(s.redo(), true);
  assert.equal(s.redo(), true);
  assert.equal(s.redo(), false);
  assert.deepEqual(s.doc, snap[2].doc);
  assert.deepEqual(s.selection, snap[2].sel);
  s.undo();
  s.undo();
  assert.equal(s.execute('object.move', { dx: 0, dy: 5, ids: [ids[1]] }).ok, true);
  assert.equal(s.canRedo(), false, 'a new step drops what was undone');
  assert.equal(s.redoLabel(), null);
});

test('session: undo / redo return deep-equal documents across a long random run of commands, at every step', () => {
  const rng = prng(31);
  const rr = rangeOf(rng);
  const s = createSession({ doc: createDoc({ w: 200, h: 200 }) });
  const states = [{ doc: s.doc, sel: s.selection, active: s.activeLayer }];
  const choose = (arr) => arr[Math.floor(rng() * arr.length)];
  let done = 0;
  while (done < 60) {
    const allIds = [];
    const walk = (list) => list.forEach((it) => (allIds.push(it.id), it.type === 'group' && walk(it.items)));
    s.doc.layers.forEach((l) => walk(l.items));
    const pick = () => choose(allIds);
    const k = rng();
    let r;
    if (allIds.length < 3 || k < 0.2) r = s.execute('object.add', { items: [rect(rr(0, 100), rr(0, 100), rr(1, 10), rr(1, 10)), makeShapePath({ kind: 'ellipse', cx: rr(0, 100), cy: rr(0, 100), rx: 3, ry: 2, rot: 0 })] });
    else if (k < 0.4) r = s.execute('object.move', { ids: [pick()], dx: rr(-3, 3), dy: rr(-3, 3) });
    else if (k < 0.5) r = s.execute('object.setStyle', { ids: [pick()], style: { fill: { color: choose(['#ff0000', '#00ff00', '#0000ff']) } } });
    else if (k < 0.6) r = s.execute('object.group', { ids: [pick(), pick()] });
    else if (k < 0.7) r = s.execute('object.ungroup', { ids: [pick()] });
    else if (k < 0.8) r = s.execute('layer.add', {});
    else if (k < 0.9) r = s.execute('object.arrange', { ids: [pick()], to: choose(['front', 'back', 'forward', 'backward']) });
    else r = s.execute('object.transform', { ids: [pick()], m: [Math.cos(0.3), Math.sin(0.3), -Math.sin(0.3), Math.cos(0.3), 1, 2], copy: rng() < 0.5 });
    if (!r.ok || !r.changed) continue;
    done++;
    assert.deepEqual(validateDoc(s.doc), []);
    states.push({ doc: s.doc, sel: s.selection, active: s.activeLayer });
    s.setSelection({ items: [] }); // clicking away in between must not matter for undo
  }
  // all the way back
  for (let i = states.length - 1; i >= 1; i--) {
    assert.equal(s.undo(), true);
    assert.deepEqual(s.doc, states[i - 1].doc, `undo to state ${i - 1}`);
    assert.equal(s.activeLayer, states[i - 1].active);
  }
  assert.equal(s.canUndo(), false);
  // and forward again
  for (let i = 1; i < states.length; i++) {
    assert.equal(s.redo(), true);
    assert.deepEqual(s.doc, states[i].doc, `redo to state ${i}`);
    assert.deepEqual(s.selection, states[i].sel);
    assert.equal(s.activeLayer, states[i].active);
  }
  assert.equal(s.canRedo(), false);
});

test('session: the journal replays to the same document, in every context (selection, active layer, preferences)', () => {
  const rng = prng(5);
  const rr = rangeOf(rng);
  const start = createDoc({ w: 100, h: 100 });
  const s = createSession({ doc: start });
  s.execute('object.add', { items: [rect(0, 0, 4, 4, STROKE), rect(10, 0, 4, 4), tri()] });
  s.execute('layer.add', { name: 'Second' });
  s.execute('object.add', { items: [rect(0, 20, 5, 5)] }); // goes on the new, active layer
  s.setActiveLayer('L1');
  s.setSelection({ items: s.doc.layers[0].items.map((i) => i.id) });
  s.execute('object.move', { dx: 1, dy: 1 }); // ids from the selection
  s.setPrefs({ scaleStrokes: false });
  s.execute('object.transform', { m: [2, 0, 0, 2, 0, 0] }); // selection + preference decide the stroke width
  s.setPrefs({ scaleStrokes: true });
  s.execute('object.transform', { m: [1.5, 0, 0, 1.5, 0, 0], copy: true });
  s.execute('object.group', {});
  s.execute('object.setStyle', { style: { stroke: { width: rr(0.01, 0.2) } } });
  assert.equal(s.execute('layer.setProps', { id: s.doc.layers[1].id, visible: false }).ok, true);
  assert.equal(s.journal.length, 9);
  const replayed = replayJournal(start, s.journal);
  assert.deepEqual(replayed.doc, s.doc);
  assert.deepEqual(replayed.selection, s.selection);
  assert.deepEqual(replayed.journal.map((e) => [e.id, e.params]), s.journal.map((e) => [e.id, e.params]));
  // the journal follows undo and redo
  const full = s.journal;
  s.undo();
  s.undo();
  assert.equal(s.journal.length, full.length - 2);
  assert.deepEqual(replayJournal(start, s.journal).doc, s.doc);
  s.redo();
  s.redo();
  assert.deepEqual(s.journal, full);
  // a failing entry is reported
  assert.throws(() => replayJournal(start, full.slice(3)), /Replaying object.move failed: Nothing is selected/);
});

test('session: everything handed out is immutable (document, selection, journal, prefs)', () => {
  const s = sessionWith(3);
  assertDeepFrozen(s.doc);
  assertDeepFrozen(s.selection, 'selection');
  assertDeepFrozen(s.journal, 'journal');
  assertDeepFrozen(s.prefs, 'prefs');
  const doc = s.doc;
  assert.throws(() => {
    doc.layers[0].name = 'hacked';
  }, TypeError);
  assert.throws(() => {
    doc.layers[0].items.push({});
  }, TypeError);
  assert.throws(() => {
    s.selection.items.push('p1');
  }, TypeError);
  assert.throws(() => {
    s.journal[0].params.items = [];
  }, TypeError);
  // commands produce new immutable documents and leave the old ones whole
  const before = clone(s.doc);
  s.execute('object.move', { dx: 3, dy: 3 });
  assert.deepEqual(doc, before, 'the earlier document is exactly as it was');
  assertDeepFrozen(s.doc);
  // structure is shared: the part a command did not touch is the same object
  const shared = s.doc;
  s.execute('object.move', { dx: 1, dy: 1, ids: [s.selection.items[0]] });
  assert.equal(s.doc.layers[0].items[2], shared.layers[0].items[2]);
  assert.notEqual(s.doc.layers[0].items[0], shared.layers[0].items[0]);
  assertDeepFrozen(s.doc);
  // undo hands back the very same earlier object
  const mid = s.doc;
  s.execute('object.move', { dx: 1, dy: 1 });
  s.undo();
  assert.equal(s.doc, mid);
});

test('session: change and selection events; unsubscribe; a throwing listener does not break the session', () => {
  const s = sessionWith(2);
  const got = [];
  const off1 = s.on('change', (e) => got.push(['change', e.kind, e.id, e.label]));
  const off2 = s.on('selection', (e) => got.push(['selection', e.selection.items.length]));
  s.on('change', () => {
    throw new Error('a bad listener');
  });
  s.on('change', (e) => got.push(['after-bad', e.kind]));
  s.execute('object.move', { dx: 1, dy: 0 });
  assert.deepEqual(got, [['change', 'execute', 'object.move', 'Move'], ['after-bad', 'execute']], 'selection did not change');
  got.length = 0;
  s.setSelection({ items: [s.selection.items[0]] });
  assert.deepEqual(got, [['selection', 1]]);
  got.length = 0;
  s.setSelection({ items: [s.selection.items[0]] });
  assert.deepEqual(got, [], 'same selection: no event');
  s.undo();
  assert.deepEqual(got.map((g) => g[0] + ':' + (g[1] ?? '')), ['change:undo', 'after-bad:undo', 'selection:2']);
  got.length = 0;
  s.redo();
  assert.deepEqual(got.map((g) => g[0] + ':' + (g[1] ?? '')), ['change:redo', 'after-bad:redo'], 'redo brings back the selection the command left: the same as now');
  off1();
  off2();
  got.length = 0;
  s.execute('object.move', { dx: 1, dy: 0 });
  assert.deepEqual(got, [['after-bad', 'execute']]);
  assert.throws(() => s.on('bogus', () => {}), /Unknown event/);
  assert.throws(() => s.on('change', 5), /must be a function/);
});

test('session: setSelection cleans what it is given and is not an undo step; setActiveLayer checks the layer', () => {
  const s = sessionWith(3);
  const [a, b, c] = s.selection.items;
  const steps = s.journal.length;
  const sel = s.setSelection({ items: [b, 'p99', a, b, 7, null], anchors: { [a]: [[0, 0], [0, 99], [3, 0], [0, 0], 'x', [0, -1]], p99: [[0, 0]], [c]: 'nope' } });
  assert.deepEqual(sel, { items: [b, a], anchors: { [a]: [[0, 0]] } });
  assert.equal(s.selection, sel);
  assert.equal(s.journal.length, steps);
  assert.equal(s.canUndo(), true);
  assert.deepEqual(s.setSelection(null), { items: [], anchors: {} });
  assert.deepEqual(s.setSelection({}), { items: [], anchors: {} });
  assert.equal(s.setActiveLayer('nope'), false);
  assert.equal(s.activeLayer, 'L1');
  s.execute('layer.add', { name: 'Two' });
  assert.equal(s.activeLayer, 'L5');
  assert.equal(s.setActiveLayer('L1'), true);
  assert.equal(s.activeLayer, 'L1');
  // cleanSelection works on any document
  assert.deepEqual(cleanSelection(s.doc, { items: [a], anchors: { [a]: [[0, 3]] } }), { items: [a], anchors: { [a]: [[0, 3]] } }, 'a rectangle has 4 anchors: 0..3');
  assert.deepEqual(cleanSelection(s.doc, { items: [a], anchors: { [a]: [[0, 4]] } }), { items: [a], anchors: {} });
});

test('session: the active layer follows layer.add / layer.delete and comes back with undo', () => {
  const s = createSession({ doc: createDoc() });
  assert.equal(s.activeLayer, 'L1');
  s.execute('layer.add', { name: 'B' });
  assert.equal(s.activeLayer, 'L2');
  s.execute('layer.add', { name: 'C' });
  assert.equal(s.activeLayer, 'L3');
  assert.deepEqual(s.doc.layers.map((l) => l.name), ['Layer 1', 'B', 'C']);
  s.undo();
  assert.equal(s.activeLayer, 'L2', 'back to the layer that was active before');
  s.redo();
  assert.equal(s.activeLayer, 'L3');
  s.execute('layer.delete', { id: 'L3' });
  assert.equal(s.activeLayer, 'L2', 'the layer below becomes active');
  s.setActiveLayer('L1');
  s.execute('layer.delete', { id: 'L2' });
  assert.equal(s.activeLayer, 'L1', 'deleting another layer does not change the active one');
  s.undo();
  assert.equal(s.activeLayer, 'L1');
  assert.deepEqual(s.doc.layers.map((l) => l.id), ['L1', 'L2']);
});

test('session: dirty / markSaved follow the history position', () => {
  const s = sessionWith(1);
  assert.equal(s.dirty, true);
  s.markSaved();
  assert.equal(s.dirty, false);
  s.execute('object.move', { dx: 1, dy: 0 });
  assert.equal(s.dirty, true);
  s.undo();
  assert.equal(s.dirty, false, 'undo back to the saved state');
  s.redo();
  assert.equal(s.dirty, true);
  s.markSaved();
  s.undo();
  assert.equal(s.dirty, true);
  s.execute('object.move', { dx: 5, dy: 5 });
  s.undo();
  s.redo();
  assert.equal(s.dirty, true);
  assert.equal(s.canUndo(), true);
  // selection changes and active layer changes are not changes of the document
  s.markSaved();
  s.setSelection({ items: [] });
  s.setActiveLayer('L1');
  assert.equal(s.dirty, false);
  // history limit
  const t = createSession({ doc: createDoc(), historyLimit: 3 });
  for (let i = 0; i < 6; i++) t.execute('layer.add', {});
  let undone = 0;
  while (t.undo()) undone++;
  assert.equal(undone, 3);
  assert.equal(t.doc.layers.length, 4);
});

test('session: historyMark / stepsSince / rollbackTo put everything back and leave no step, no redo and no unsaved mark', () => {
  const s = sessionWith(1);
  s.markSaved();
  const docBefore = s.doc;
  const selBefore = s.selection;
  const labelBefore = s.undoLabel();
  const journalBefore = s.journal.length;
  const m = s.historyMark();
  assert.equal(s.stepsSince(m), 0);
  assert.equal(s.rollbackTo(m), true, 'nothing to roll back is fine');
  assert.equal(s.doc, docBefore);
  s.execute('object.add', { items: [rect(40, 0, 5, 5)] });
  s.execute('object.move', { dx: 1, dy: 1 });
  assert.equal(s.stepsSince(m), 2);
  assert.equal(s.dirty, true);
  const changes = [];
  const selections = [];
  s.on('change', (e) => changes.push(e));
  s.on('selection', (e) => selections.push(e));
  assert.equal(s.rollbackTo(m), true);
  assert.equal(s.doc, docBefore, 'the very same document comes back');
  assert.deepEqual(s.selection, selBefore, 'and the selection');
  assert.equal(s.dirty, false, 'saved at the mark: clean again');
  assert.equal(s.undoLabel(), labelBefore);
  assert.equal(s.canRedo(), false, 'the dropped steps cannot be redone');
  assert.equal(s.journal.length, journalBefore);
  assert.equal(s.stepsSince(m), 0, 'the mark is still good');
  assert.equal(changes.length, 1, 'one change event for the whole rollback');
  assert.equal(changes[0].kind, 'rollback');
  assert.equal(changes[0].id, 'object.add', 'it names the oldest step that went');
  assert.equal(selections.length, 1, 'the selection moved once');
  assert.deepEqual(validateDoc(s.doc), []);
  // what is left still undoes and redoes as before
  assert.equal(s.undo(), true);
  assert.equal(s.doc.layers[0].items.length, 0);
  assert.equal(s.redo(), true);
  assert.equal(s.doc, docBefore);
});

test('session: rollbackTo restores the active layer and an unsaved drawing stays unsaved; a refused rollback changes nothing', () => {
  const s = sessionWith(1);
  const m = s.historyMark();
  const active = s.activeLayer;
  s.execute('layer.add', {});
  assert.notEqual(s.activeLayer, active);
  assert.equal(s.rollbackTo(m), true);
  assert.equal(s.activeLayer, active);
  assert.equal(s.doc.layers.length, 1);
  assert.equal(s.dirty, true, 'never saved: still not saved');
  // undone past the mark: the mark can not be reached
  const t = sessionWith(2);
  const tm = t.historyMark();
  t.execute('object.move', { dx: 1, dy: 0 });
  t.undo();
  t.undo();
  const docNow = t.doc;
  assert.equal(t.stepsSince(tm), -1);
  assert.equal(t.rollbackTo(tm), false);
  assert.equal(t.doc, docNow, 'nothing changed');
  assert.equal(t.canRedo(), true);
  // a marker from another session, and nonsense
  assert.equal(t.rollbackTo(s.historyMark()), false);
  for (const bad of [undefined, null, 5, 'm', {}, { step: {}, base: 0 }]) {
    assert.equal(t.stepsSince(bad), -1);
    assert.equal(t.rollbackTo(bad), false);
  }
  // steps that fell off the history take the marker with them
  const u = createSession({ doc: createDoc(), historyLimit: 2 });
  const um = u.historyMark();
  for (let i = 0; i < 3; i++) u.execute('layer.add', {});
  assert.equal(u.stepsSince(um), -1);
  assert.equal(u.rollbackTo(um), false);
  assert.equal(u.doc.layers.length, 4);
});

test('session: a drawing saved between the mark and the rollback is unsaved after it (that state is gone); replaying the journal gives the same drawing', () => {
  const s = sessionWith(1);
  const m = s.historyMark();
  s.execute('object.move', { dx: 2, dy: 0 });
  s.markSaved();
  assert.equal(s.dirty, false);
  s.rollbackTo(m);
  assert.equal(s.dirty, true);
  s.execute('object.move', { dx: 1, dy: 0 });
  const replayed = replayJournal(createDoc({ w: 100, h: 100 }), s.journal);
  assert.deepEqual(clone(replayed.doc), clone(s.doc), 'the dropped steps are not in the journal');
});

test('session: preferences are normalised, changeable, and used by the commands (Scale Strokes)', () => {
  const s = createSession({ doc: createDoc(), prefs: { scaleStrokes: false, units: 'mm', nudge: -1 } });
  assert.equal(s.prefs.scaleStrokes, false);
  assert.equal(s.prefs.units, 'mm');
  assert.equal(s.prefs.nudge, DEFAULT_PREFS.nudge);
  s.execute('object.add', { items: [rect(0, 0, 2, 2, { fill: null, stroke: { color: '#000000', width: 0.2 } })] });
  const id = s.selection.items[0];
  s.execute('object.transform', { m: [3, 0, 0, 3, 0, 0] });
  assert.equal(s.doc.layers[0].items[0].style.stroke.width, 0.2, 'preference off: stroke keeps its width');
  assert.equal(s.setPrefs({ scaleStrokes: true }).scaleStrokes, true);
  s.execute('object.transform', { m: [2, 0, 0, 2, 0, 0] });
  assert.ok(Math.abs(s.doc.layers[0].items[0].style.stroke.width - 0.4) < 1e-12, 'preference on: x2');
  s.execute('object.transform', { m: [2, 0, 0, 2, 0, 0], scaleStrokes: false });
  assert.ok(Math.abs(s.doc.layers[0].items[0].style.stroke.width - 0.4) < 1e-12, 'the command parameter wins');
  assert.equal(s.doc.layers[0].items[0].id, id);
  assert.equal(s.setPrefs({ scaleStrokes: 'maybe', gridSize: 2 }).scaleStrokes, true, 'bad values are ignored');
  assert.equal(s.prefs.gridSize, 2);
});

test('session: object.add labels the undo step with the label param; the specific labels of other commands', () => {
  const s = createSession({ doc: createDoc() });
  s.execute('object.add', { items: [rect(0, 0, 1, 1)], label: '  Draw rectangle ' });
  assert.equal(s.undoLabel(), 'Draw rectangle');
  s.execute('object.add', { items: [rect(0, 0, 1, 1)] });
  assert.equal(s.undoLabel(), 'Add object');
  s.execute('object.setStyle', { style: { stroke: { width: 0.3 } } });
  assert.equal(s.undoLabel(), 'Change stroke');
  s.execute('object.setStyle', { style: { stroke: { width: 0.4 }, opacity: 0.5 } });
  assert.equal(s.undoLabel(), 'Change appearance');
  s.execute('object.arrange', { to: 'back' });
  assert.equal(s.undoLabel(), 'Send to back');
  s.execute('object.setProps', { id: s.selection.items[0], hidden: true });
  assert.equal(s.undoLabel(), 'Hide');
});

test('session: object.transform and object.delete take a label param for the undo text (Move, Rotate, Cut ...); without one they keep their own', () => {
  const s = createSession({ doc: createDoc() });
  s.execute('object.add', { items: [rect(0, 0, 2, 2), rect(5, 0, 2, 2)] });
  s.execute('object.transform', { m: [1, 0, 0, 1, 3, 0], label: 'Move' });
  assert.equal(s.undoLabel(), 'Move');
  s.execute('object.transform', { m: [0, 1, -1, 0, 0, 0], label: ' Rotate ' });
  assert.equal(s.undoLabel(), 'Rotate', 'trimmed');
  s.execute('object.transform', { m: [2, 0, 0, 2, 0, 0], label: 'Scale' });
  assert.equal(s.undoLabel(), 'Scale');
  s.execute('object.transform', { m: [-1, 0, 0, 1, 0, 0], label: 'Reflect' });
  assert.equal(s.undoLabel(), 'Reflect');
  s.execute('object.transform', { m: [1, 0, 0, 1, 0, 1] });
  assert.equal(s.undoLabel(), 'Transform', 'no label: the command\'s own');
  s.execute('object.transform', { m: [1, 0, 0, 1, 0, 1], label: '   ' });
  assert.equal(s.undoLabel(), 'Transform', 'a blank label is no label');
  s.execute('object.transform', { m: [1, 0, 0, 1, 0, 1], label: 7 });
  assert.equal(s.undoLabel(), 'Transform', 'a label that is not text is ignored');
  s.execute('object.transform', { m: [1, 0, 0, 1, 1, 1], copy: true, label: 'Move' });
  assert.equal(s.undoLabel(), 'Move', 'a copy is labeled the same way');
  s.execute('object.delete', { label: 'Cut' });
  assert.equal(s.undoLabel(), 'Cut');
  s.undo();
  s.execute('object.delete', {});
  assert.equal(s.undoLabel(), 'Delete');
  // redo and the change events carry the label too
  const seen = [];
  s.on('change', (e) => seen.push(e.label));
  s.undo();
  s.redo();
  assert.deepEqual(seen, ['Delete', 'Delete']);
  // the label never reaches the document: a labeled and an unlabeled run give the same drawing
  const a = createSession({ doc: createDoc() });
  const b = createSession({ doc: createDoc() });
  for (const x of [a, b]) x.execute('object.add', { items: [rect(0, 0, 2, 2)] });
  a.execute('object.transform', { m: [1, 0, 0, 1, 2, 2], label: 'Move' });
  b.execute('object.transform', { m: [1, 0, 0, 1, 2, 2] });
  assert.deepEqual(clone(a.doc.layers[0].items), clone(b.doc.layers[0].items));
});
