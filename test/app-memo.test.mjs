// Part B, what the dialogs and tools remember between runs (app.memo: the corner radius of the last rectangle, the choices in the export
// dialogs, the units answer of a DXF ...): app.recall / app.remember, and how the preferences file carries it (src/app/prefs.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { loadSettings, createSettingsSaver, PREFS_KEY } from '../src/app/prefs.js';
import { createDoc } from '../src/core/doc/model.js';

function makeApp(host = null) {
  const app = new App({ host, doc: createDoc({ w: 20, h: 20 }) });
  app.toast = () => {};
  return app;
}

/** A host that keeps its preferences in memory (what src/app/prefs.js talks to). */
function memoryHost(initial) {
  const host = {
    store: initial,
    writes: [],
    async getPrefs() {
      return host.store === undefined ? undefined : JSON.parse(JSON.stringify(host.store));
    },
    async setPrefs(all) {
      host.writes.push(JSON.parse(JSON.stringify(all)));
      host.store = JSON.parse(JSON.stringify(all));
    },
  };
  return host;
}

// ───────────────────────────── recall and remember ─────────────────────────────

test('recall: nothing remembered gives a copy of the fallback, which nobody can change by writing to it', () => {
  const app = makeApp();
  const fallback = { w: 2, h: 1 };
  const got = app.recall('rect', fallback);
  assert.deepEqual(got, { w: 2, h: 1 });
  assert.notEqual(got, fallback);
  got.w = 99;
  assert.deepEqual(fallback, { w: 2, h: 1 });
  assert.deepEqual(app.recall('rect', fallback), { w: 2, h: 1 }, 'and the next recall starts again from the fallback');
  assert.deepEqual(app.recall('nothing'), {}, 'no fallback: an empty object');
});

test('recall: what was remembered is laid over the fallback, so a field added to a dialog later still has its default', () => {
  const app = makeApp();
  app.remember('export', { ppi: 300 });
  assert.deepEqual(app.recall('export', { ppi: 96, background: 'white' }), { ppi: 300, background: 'white' });
  assert.deepEqual(app.recall('export', { ppi: 96 }), { ppi: 300 }, 'a remembered field the fallback does not know is kept too');
});

test('remember: a copy, written with the preferences once per call; later changes to the object are not remembered', () => {
  const app = makeApp();
  let saves = 0;
  app.persist = () => { saves++; };
  const value = { profile: 'lwpolyline', nested: { a: 1 } };
  app.remember('dxf', value);
  assert.equal(saves, 1);
  value.profile = 'changed';
  value.nested.a = 2;
  assert.deepEqual(app.recall('dxf'), { profile: 'lwpolyline', nested: { a: 1 } });
  app.recall('dxf').nested.a = 3;
  assert.deepEqual(app.recall('dxf').nested, { a: 1 }, 'a recalled object is a copy all the way down: writing to it changes nothing that is remembered');
});

test('recall: anything that is not a plain object is not a remembered choice', () => {
  const app = makeApp();
  for (const junk of [null, 5, 'text', ['a'], true]) {
    app.memo.x = junk;
    assert.deepEqual(app.recall('x', { d: 1 }), { d: 1 }, JSON.stringify(junk));
  }
});

test('remember: values JSON cannot keep are dropped the way JSON drops them (functions, undefined), numbers and strings stay exact', () => {
  const app = makeApp();
  app.remember('mixed', { n: 0.0625, s: 'C:\\Jobs', f() {}, u: undefined, b: false });
  assert.deepEqual(app.recall('mixed'), { n: 0.0625, s: 'C:\\Jobs', b: false });
});

// ───────────────────────────── the preferences file ─────────────────────────────

test('loadSettings: the remembered choices come back; anything that is not an object, or is far too big for a few choices, is left out', async () => {
  const good = await loadSettings(memoryHost({ [PREFS_KEY]: { memo: { shapes: { rectR: 0.25 }, export: { ppi: 300 } } } }));
  assert.deepEqual(good.memo, { shapes: { rectR: 0.25 }, export: { ppi: 300 } });
  for (const junk of [null, 5, 'text', ['a'], true]) {
    assert.deepEqual((await loadSettings(memoryHost({ [PREFS_KEY]: { memo: junk } }))).memo, {}, `a memo of ${JSON.stringify(junk)}`);
  }
  const huge = { big: 'x'.repeat(25000) };
  assert.deepEqual((await loadSettings(memoryHost({ [PREFS_KEY]: { memo: huge } }))).memo, {}, 'a memo over about 20000 characters is not a few choices');
  assert.deepEqual((await loadSettings(memoryHost({}))).memo, {});
  assert.deepEqual((await loadSettings(null)).memo, {});
});

test('the saver writes the memo next to the preferences, only when there is something in it, and leaves the neighbours alone', async () => {
  const host = memoryHost({ hub: { theme: 'dark' }, [PREFS_KEY]: { keepMe: 1 } });
  const app = makeApp(host);
  const saver = createSettingsSaver(app);
  app.persist();
  await saver.flush();
  assert.equal('memo' in host.store[PREFS_KEY], false, 'an empty memo is not written');
  assert.equal(host.store[PREFS_KEY].keepMe, 1);
  app.remember('shapes', { rectR: 0.5 });
  await saver.flush();
  assert.deepEqual(host.store[PREFS_KEY].memo, { shapes: { rectR: 0.5 } });
  assert.deepEqual(host.store.hub, { theme: 'dark' }, 'the other programs\' settings are as they were');
  assert.equal(host.store[PREFS_KEY].keepMe, 1);
});

test('a choice remembered in one run is recalled in the next: remember, save, load, recall', async () => {
  const host = memoryHost({});
  const first = makeApp(host);
  const saver = createSettingsSaver(first);
  first.remember('shapes', { rectR: 0.375, polygonN: 8 });
  first.remember('dxfUnits', { units: 'mm' });
  await saver.flush();
  const settings = await loadSettings(host);
  const second = makeApp(host);
  second.memo = settings.memo;
  assert.deepEqual(second.recall('shapes', { rectR: 0, polygonN: 6, starN: 5 }), { rectR: 0.375, polygonN: 8, starN: 5 });
  assert.deepEqual(second.recall('dxfUnits'), { units: 'mm' });
});

test('a burst of remember calls costs one write and the newest choices win', async () => {
  const host = memoryHost({});
  const app = makeApp(host);
  const saver = createSettingsSaver(app);
  for (let i = 1; i <= 5; i++) app.remember('count', { i });
  await saver.flush();
  assert.equal(host.writes.length, 1);
  assert.deepEqual(host.store[PREFS_KEY].memo.count, { i: 5 });
});
