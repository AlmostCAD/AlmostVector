// src/app/prefs.js: what the program remembers between runs. The host keeps ONE object for everybody (the hub, the other JD programs);
// host.setPrefs REPLACES it, so a careless save would wipe the neighbours' settings. These tests are the proof that it never does,
// that bad stored data cannot stop the program starting, and that a burst of changes costs one write and never writes out of order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings, createSettingsSaver, PREFS_KEY } from '../src/app/prefs.js';
import { DEFAULT_PREFS } from '../src/core/engine.js';

/** A host that keeps its preferences in memory and remembers every write. */
function memoryHost(initial, { slow = 0, failWith = null } = {}) {
  const host = {
    store: initial,
    writes: [],
    active: 0,
    overlapped: false,
    async getPrefs() {
      return host.store === undefined ? undefined : JSON.parse(JSON.stringify(host.store));
    },
    async setPrefs(all) {
      host.active++;
      if (host.active > 1) host.overlapped = true;
      if (slow) await new Promise((r) => setTimeout(r, slow));
      host.active--;
      if (failWith) throw new Error(failWith);
      host.writes.push(JSON.parse(JSON.stringify(all)));
      host.store = JSON.parse(JSON.stringify(all));
    },
  };
  return host;
}

/** The little the saver reads from the app object. */
function fakeApp(host, extra = {}) {
  return { host, prefs: { ...DEFAULT_PREFS }, rulers: true, panelState: {}, lastDir: '', persist: null, ...extra };
}

// ───────────────────────────── reading ─────────────────────────────

test('nothing stored (or no host at all): the defaults, rulers on, no panel remembered, no folder', async () => {
  for (const host of [null, undefined, {}, memoryHost(undefined), memoryHost({}), memoryHost({ hub: { theme: 'dark' } })]) {
    const s = await loadSettings(host);
    assert.deepEqual(s.prefs, { ...DEFAULT_PREFS });
    assert.deepEqual(s.ui, { rulers: true, panels: {} });
    assert.equal(s.lastDir, '');
  }
});

test('what was stored comes back: preferences, rulers, which panels are open and shown, the last folder', async () => {
  const host = memoryHost({
    hub: { theme: 'dark' },
    [PREFS_KEY]: {
      prefs: { units: 'mm', coords: 'down', nudge: 0.25, autosaveMinutes: 0, showGrid: true },
      ui: { rulers: false, panels: { layers: { open: false, shown: true }, align: { open: true, shown: false } } },
      lastDir: 'C:\\Jobs',
    },
  });
  const s = await loadSettings(host);
  assert.equal(s.prefs.units, 'mm');
  assert.equal(s.prefs.coords, 'down');
  assert.equal(s.prefs.nudge, 0.25);
  assert.equal(s.prefs.autosaveMinutes, 0);
  assert.equal(s.prefs.showGrid, true);
  assert.equal(s.prefs.gridSize, DEFAULT_PREFS.gridSize, 'what was not stored takes the default');
  assert.equal(s.ui.rulers, false);
  assert.deepEqual(s.ui.panels, { layers: { open: false, shown: true }, align: { open: true, shown: false } });
  assert.equal(s.lastDir, 'C:\\Jobs');
});

test('bad stored values cannot stop the program: each one takes its default, the good ones are kept', async () => {
  const host = memoryHost({
    [PREFS_KEY]: {
      prefs: { units: 'cubits', coords: 3, nudge: -1, bigNudge: 'ten', gridDivisions: 2.5, autosaveMinutes: -4, theme: 'blue', snapTolPx: 8, junk: 1 },
      ui: { rulers: 'yes', panels: { layers: 'open', align: null, props: { open: 0 }, ok: { open: false } } },
      lastDir: 42,
    },
  });
  const s = await loadSettings(host);
  assert.deepEqual(s.prefs, { ...DEFAULT_PREFS, snapTolPx: 8 });
  assert.ok(!('junk' in s.prefs), 'a key nobody knows is dropped');
  assert.equal(s.ui.rulers, true, 'only an explicit false turns the rulers off');
  assert.deepEqual(s.ui.panels, { props: { open: true, shown: true }, ok: { open: false, shown: true } }, 'a panel entry that is not an object is ignored; missing flags mean open and shown');
  assert.equal(s.lastDir, '');
});

test('stored data of the wrong shape altogether is ignored', async () => {
  for (const stored of ['text', 7, [], [1, 2], null, { [PREFS_KEY]: 'x' }, { [PREFS_KEY]: [] }, { [PREFS_KEY]: null }, { [PREFS_KEY]: { prefs: 'x', ui: [], lastDir: [] } }]) {
    const s = await loadSettings(memoryHost(stored));
    assert.deepEqual(s.prefs, { ...DEFAULT_PREFS }, JSON.stringify(stored));
    assert.deepEqual(s.ui, { rulers: true, panels: {} }, JSON.stringify(stored));
    assert.equal(s.lastDir, '');
  }
});

test('a host that cannot read its preferences (a locked file, a failed call) gives the defaults, not an error', async () => {
  const s = await loadSettings({ getPrefs: async () => { throw new Error('locked'); } });
  assert.deepEqual(s.prefs, { ...DEFAULT_PREFS });
  const t = await loadSettings({ getPrefs: () => { throw new Error('sync failure'); } });
  assert.deepEqual(t.prefs, { ...DEFAULT_PREFS });
});

test('loading hands out copies: changing what came back does not change the defaults', async () => {
  const a = await loadSettings(null);
  a.prefs.units = 'pt';
  a.ui.panels.x = { open: false, shown: false };
  const b = await loadSettings(null);
  assert.equal(b.prefs.units, DEFAULT_PREFS.units);
  assert.deepEqual(b.ui.panels, {});
  assert.equal(DEFAULT_PREFS.units, 'frac');
});

// ───────────────────────────── writing ─────────────────────────────

test('saving writes the program\'s own key and leaves every other key alone (the hub\'s, the other programs\', and its own extras)', async () => {
  const host = memoryHost({ hub: { theme: 'keep me' }, other: [1, 2, 3], [PREFS_KEY]: { custom: 'keep me too', prefs: { units: 'dec' } } });
  const app = fakeApp(host, { prefs: { ...DEFAULT_PREFS, units: 'mm' }, rulers: false, panelState: { layers: { open: false, shown: true } }, lastDir: '/home/me/jobs' });
  const saver = createSettingsSaver(app);
  app.persist();
  await saver.flush();
  assert.equal(host.writes.length, 1);
  const all = host.store;
  assert.deepEqual(all.hub, { theme: 'keep me' });
  assert.deepEqual(all.other, [1, 2, 3]);
  assert.equal(all[PREFS_KEY].custom, 'keep me too');
  assert.equal(all[PREFS_KEY].prefs.units, 'mm');
  assert.deepEqual(all[PREFS_KEY].ui, { rulers: false, panels: { layers: { open: false, shown: true } } });
  assert.equal(all[PREFS_KEY].lastDir, '/home/me/jobs');
});

test('what was saved is what loads: a round trip gives the same settings', async () => {
  const host = memoryHost({});
  const app = fakeApp(host, { prefs: { ...DEFAULT_PREFS, units: 'pt', coords: 'down', nudge: 0.5, autosaveMinutes: 2 }, rulers: false, panelState: { align: { open: false, shown: false } }, lastDir: 'D:\\x' });
  const saver = createSettingsSaver(app);
  app.persist();
  await saver.flush();
  const s = await loadSettings(host);
  assert.deepEqual(s.prefs, app.prefs);
  assert.deepEqual(s.ui, { rulers: false, panels: { align: { open: false, shown: false } } });
  assert.equal(s.lastDir, 'D:\\x');
});

test('with no folder remembered here none is invented: the host\'s own stays, and none appears where there was none', async () => {
  const had = memoryHost({ [PREFS_KEY]: { lastDir: 'C:\\old' } });
  const app1 = fakeApp(had);
  const saver1 = createSettingsSaver(app1);
  app1.persist();
  await saver1.flush();
  assert.equal(had.store[PREFS_KEY].lastDir, 'C:\\old');
  const none = memoryHost({});
  const app2 = fakeApp(none);
  const saver2 = createSettingsSaver(app2);
  app2.persist();
  await saver2.flush();
  assert.ok(!('lastDir' in none.store[PREFS_KEY]));
  app2.lastDir = 'C:\\new';
  app2.persist();
  await saver2.flush();
  assert.equal(none.store[PREFS_KEY].lastDir, 'C:\\new', 'once there is one, it is written');
});

test('a burst of changes costs one write, and it carries the newest state', async () => {
  const host = memoryHost({});
  const app = fakeApp(host);
  const saver = createSettingsSaver(app);
  for (let i = 0; i < 6; i++) {
    app.prefs = { ...app.prefs, nudge: 1 / 16 + i };
    app.persist();
  }
  await saver.flush();
  assert.equal(host.writes.length, 1);
  assert.equal(host.writes[0][PREFS_KEY].prefs.nudge, 1 / 16 + 5);
  app.rulers = false;
  app.persist();
  await saver.flush();
  assert.equal(host.writes.length, 2, 'a later change is a write of its own');
  assert.equal(host.writes[1][PREFS_KEY].ui.rulers, false);
});

test('writes never overlap and never go out of order, even when the host is slow', async () => {
  const host = memoryHost({}, { slow: 15 });
  const app = fakeApp(host);
  const saver = createSettingsSaver(app);
  app.persist();
  await new Promise((r) => setTimeout(r, 5)); // the first write is under way
  app.rulers = false; // changed while it is being written
  app.persist();
  app.persist();
  await saver.flush();
  assert.equal(host.overlapped, false, 'the second write waited for the first');
  assert.equal(host.writes.length, 2);
  assert.equal(host.writes[0][PREFS_KEY].ui.rulers, true);
  assert.equal(host.writes[1][PREFS_KEY].ui.rulers, false);
  assert.equal(host.store[PREFS_KEY].ui.rulers, false, 'the last word is the newest state');
});

test('a write that fails is reported to the console and does not stop the next one, or throw into the program', async () => {
  const host = memoryHost({}, { failWith: 'disk full' });
  const app = fakeApp(host);
  const saver = createSettingsSaver(app);
  const warned = [];
  const warn = console.warn;
  console.warn = (...args) => warned.push(args.join(' '));
  try {
    app.persist();
    await saver.flush();
    assert.equal(warned.length, 1);
    assert.match(warned[0], /preferences not saved/);
    host.setPrefs = async (all) => { host.store = JSON.parse(JSON.stringify(all)); };
    app.persist();
    await saver.flush();
    assert.equal(host.store[PREFS_KEY].ui.rulers, true, 'the next write goes through');
  } finally {
    console.warn = warn;
  }
});

test('a host that cannot save (no setPrefs) makes persist do nothing; one that cannot read starts from nothing', async () => {
  const app = fakeApp({});
  const saver = createSettingsSaver(app);
  assert.doesNotThrow(() => app.persist());
  await saver.flush();
  const written = [];
  const blind = fakeApp({ getPrefs: async () => 'not an object', setPrefs: async (all) => { written.push(all); } });
  const saver2 = createSettingsSaver(blind);
  blind.persist();
  await saver2.flush();
  assert.equal(written.length, 1);
  assert.deepEqual(Object.keys(written[0]), [PREFS_KEY]);
});

test('the panel state that is written is a copy: changing it afterwards does not change what was written', async () => {
  const host = memoryHost({});
  const app = fakeApp(host, { panelState: { layers: { open: true, shown: true } } });
  const saver = createSettingsSaver(app);
  app.persist();
  await saver.flush();
  app.panelState.layers.open = false;
  assert.equal(host.store[PREFS_KEY].ui.panels.layers.open, true);
});
