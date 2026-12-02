// Pass 1, workspace (agent E): what a wheel event means (mouse notch, touchpad swipe, pinch, Shift / Alt / Ctrl), the Mouse wheel
// preference, Scale Strokes off by default with the one-time migration of stored 0.1.x settings (prefs version 2), and the master snapping
// switch's default. Test ids: NAV-01..07, PREF-05, PREF-06, D151, D154. The browser flow
// e2e/editor-pass1-workspace.mjs proves the same with real events.
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, createWheelTracker, wheelAction, NOTCH_MIN, PINCH_MAX, GESTURE_GAP_MS } from '../src/app/view.js';
import { loadSettings, createSettingsSaver, PREFS_KEY, PREFS_VERSION } from '../src/app/prefs.js';
import { DEFAULT_PREFS, normalizePrefs, mergePrefs } from '../src/core/engine.js';

const ev = (deltaX, deltaY, extra = {}) => ({ deltaX, deltaY, deltaMode: 0, ctrlKey: false, shiftKey: false, altKey: false, ...extra });

/** Runs a recorded-style sequence [[ms since the start, event], ...] through a fresh tracker: the kinds it answers. */
function kinds(seq) {
  const t = createWheelTracker();
  return seq.map(([ms, e]) => t.kind(e, ms));
}
const all = (list, kind) => list.every((k) => k === kind);

// ───────────────────────────── the classifier ─────────────────────────────

test('NAV-01/02: a mouse wheel is a stream of lone big vertical events, at any screen scale: every one is a notch', () => {
  for (const notch of [100, 120, 80, 66.67, 50, 150, 240, 400]) {
    const k = kinds([[0, ev(0, -notch)], [30, ev(0, -notch)], [60, ev(0, -notch)], [900, ev(0, notch)]]);
    assert.ok(all(k, 'notch'), `${notch}: ${k}`);
  }
  assert.ok(NOTCH_MIN <= 50, 'a notch at 200 % scaling (50 px) still counts');
});

test('NAV-01: a wheel of another browser (lines, pages) is a mouse wheel', () => {
  assert.ok(all(kinds([[0, ev(0, -3, { deltaMode: 1 })], [500, ev(0, 3, { deltaMode: 1 })], [900, ev(0, 1, { deltaMode: 2 })]]), 'notch'));
});

test('NAV-06: a Windows precision touchpad swipe (small integers, a horizontal part, a long tail) is all "pad"', () => {
  const swipe = [[0, ev(1, 2)], [16, ev(3, 7)], [33, ev(6, 14)], [50, ev(10, 25)], [66, ev(14, 38)], [83, ev(21, 61)], [100, ev(24, 77)], [116, ev(18, 52)], [133, ev(9, 31)], [150, ev(4, 12)], [166, ev(2, 5)], [183, ev(1, 1)]];
  assert.ok(all(kinds(swipe), 'pad'));
});

test('NAV-06: a purely vertical swipe is "pad" too, even when its peak is far above a notch (a swipe never starts zooming half way)', () => {
  const swipe = [[0, ev(0, 3)], [16, ev(0, 9)], [33, ev(0, 30)], [50, ev(0, 62)], [66, ev(0, 118)], [83, ev(0, 140)], [100, ev(0, 96)], [116, ev(0, 41)], [133, ev(0, 14)], [150, ev(0, 4)]];
  assert.ok(all(kinds(swipe), 'pad'));
});

test('NAV-06: fractional deltas (the dispatched sequence of the spec) are "pad"', () => {
  assert.ok(all(kinds([0, 16, 32, 48, 64].map((t) => [t, ev(12.5, 7.25)])), 'pad'));
});

test('a swipe whose very first event is big becomes "pad" at the second event (one blip at most), and then stays', () => {
  const k = kinds([[0, ev(0, 100)], [16, ev(0, 12)], [32, ev(0, 120)], [48, ev(0, 100)]]);
  assert.deepEqual(k, ['notch', 'pad', 'pad', 'pad']);
});

test('a fast mouse wheel (notch after notch within the gap) never turns into a pad; a pause starts a new gesture', () => {
  assert.ok(all(kinds([[0, ev(0, -120)], [20, ev(0, -120)], [40, ev(0, -240)], [60, ev(0, -120)]]), 'notch'));
  const k = kinds([[0, ev(0, 5)], [16, ev(0, 6)], [16 + GESTURE_GAP_MS + 1, ev(0, 100)]]);
  assert.deepEqual(k, ['pad', 'pad', 'notch'], 'after a pause a notch is a notch again');
});

test('a mouse with a tilt wheel (a lone horizontal notch) is not a touchpad', () => {
  assert.ok(all(kinds([[0, ev(100, 0)], [400, ev(-100, 0)]]), 'notch'));
});

test('NAV-07: ctrl + a small delta is a pinch; ctrl + a notch (or lines) is a mouse notch; a pinch has no gesture memory', () => {
  assert.ok(all(kinds([0, 16, 32, 48].map((t) => [t, ev(0, -4, { ctrlKey: true })])), 'pinch'));
  assert.ok(PINCH_MAX > 60 && PINCH_MAX <= 100);
  assert.deepEqual(kinds([[0, ev(0, -100, { ctrlKey: true })], [500, ev(0, -3, { deltaMode: 1, ctrlKey: true })]]), ['notch', 'notch']);
  // a pinch in the middle of nothing, then a swipe: each as itself
  assert.deepEqual(kinds([[0, ev(0, -2, { ctrlKey: true })], [20, ev(5, 9)]]), ['pinch', 'pad']);
});

// ───────────────────────────── what an event does ─────────────────────────────

const act = (e, kind, pref = 'zoom') => wheelAction(e, kind, pref);

test('NAV-01/02: a notch zooms (forward = in, backward = out) by the same amount either way; PREF-06: Scrolls pans up and down', () => {
  const inn = act(ev(0, -100), 'notch');
  const out = act(ev(0, 100), 'notch');
  assert.equal(inn.type, 'zoom');
  assert.ok(inn.factor > 1.1 && inn.factor < 1.25, `a notch is about 17 %: ${inn.factor}`);
  assert.ok(Math.abs(inn.factor * out.factor - 1) < 1e-12);
  assert.ok(act(ev(0, -100000), 'notch').factor <= 2, 'one event is never more than twice');
  assert.deepEqual(act(ev(0, -100), 'notch', 'scroll'), { type: 'pan', dx: 0, dy: 100 }, 'wheel forward shows what is above: the drawing slides down');
  assert.deepEqual(act(ev(0, 120), 'notch', 'scroll'), { type: 'pan', dx: 0, dy: -120 });
});

test('NAV-03/04: Shift+wheel pans sideways and Alt+wheel up and down, in both preferences, whichever axis the system put the delta on', () => {
  for (const pref of ['zoom', 'scroll']) {
    assert.deepEqual(act(ev(0, 100, { shiftKey: true }), 'notch', pref), { type: 'pan', dx: -100, dy: 0 }, pref);
    assert.deepEqual(act(ev(100, 0, { shiftKey: true }), 'notch', pref), { type: 'pan', dx: -100, dy: 0 }, pref);
    assert.deepEqual(act(ev(0, -120, { altKey: true }), 'notch', pref), { type: 'pan', dx: 0, dy: 120 }, pref);
    assert.deepEqual(act(ev(-120, 0, { altKey: true }), 'notch', pref), { type: 'pan', dx: 0, dy: 120 }, pref);
  }
});

test('NAV-05: Ctrl+wheel zooms in both preferences', () => {
  for (const pref of ['zoom', 'scroll']) {
    const a = act(ev(0, -100, { ctrlKey: true }), 'notch', pref);
    assert.equal(a.type, 'zoom');
    assert.ok(a.factor > 1.1 && a.factor < 1.25);
  }
});

test('NAV-06: a swipe pans by the sum of the deltas (the drawing follows the fingers) and never zooms, in both preferences', () => {
  for (const pref of ['zoom', 'scroll']) {
    let dx = 0;
    let dy = 0;
    for (let i = 0; i < 5; i++) {
      const a = act(ev(12.5, 7.25), 'pad', pref);
      assert.equal(a.type, 'pan');
      dx += a.dx;
      dy += a.dy;
    }
    assert.ok(Math.abs(dx + 62.5) < 1e-9 && Math.abs(dy + 36.25) < 1e-9, `${dx}, ${dy}`);
  }
  assert.equal(act(ev(0, 0), 'pad'), null);
});

test('NAV-07: a pinch of ten events of -4 grows the zoom by at least 25 percent and keeps the point under the pointer still', () => {
  const view = new View({ width: 1000, height: 700 });
  const at = [333, 222];
  const doc = view.toDoc(at);
  const z0 = view.zoom;
  for (let i = 0; i < 10; i++) {
    const a = act(ev(0, -4, { ctrlKey: true }), 'pinch');
    assert.equal(a.type, 'zoom');
    view.zoomAt(a.factor, at);
  }
  assert.ok(view.zoom >= z0 * 1.25, `zoom grew ${view.zoom / z0}`);
  const back = view.toScreen(doc);
  assert.ok(Math.hypot(back[0] - at[0], back[1] - at[1]) < 1e-6);
  // pinching in is the opposite of pinching out, and a normal pinch (70 units in all) about doubles the zoom
  const f = (d) => act(ev(0, d, { ctrlKey: true }), 'pinch').factor;
  assert.ok(Math.abs(f(-4) * f(4) - 1) < 1e-12);
  assert.ok(Math.pow(f(-7), 10) > 1.9 && Math.pow(f(-7), 10) < 2.2);
});

test('NAV-16: zooming past the ends stays at the end and the point under the pointer does not drift', () => {
  const view = new View({ width: 800, height: 600 });
  const at = [200, 150];
  for (let i = 0; i < 80; i++) view.zoomAt(act(ev(0, -100), 'notch').factor, at);
  assert.equal(view.zoom, 64);
  const doc = view.toDoc(at);
  for (let i = 0; i < 10; i++) view.zoomAt(act(ev(0, -100), 'notch').factor, at);
  assert.deepEqual(view.toDoc(at), doc);
  for (let i = 0; i < 200; i++) view.zoomAt(act(ev(0, 100), 'notch').factor, at);
  assert.equal(view.zoom, 0.03);
});

test('lines and pages of another browser are turned into pixels before they pan', () => {
  assert.deepEqual(act(ev(0, 3, { deltaMode: 1, shiftKey: true }), 'notch'), { type: 'pan', dx: -99, dy: 0 });
  assert.deepEqual(act(ev(0, 1, { deltaMode: 2, altKey: true }), 'notch'), { type: 'pan', dx: 0, dy: -400 });
});

// ───────────────────────────── preferences ─────────────────────────────

test('PREF-06 / D151: the Mouse wheel preference is Zooms or Scrolls, Zooms by default; anything else is the default', () => {
  assert.equal(DEFAULT_PREFS.wheel, 'zoom');
  assert.equal(normalizePrefs({ wheel: 'scroll' }).wheel, 'scroll');
  assert.equal(normalizePrefs({ wheel: 'zoom' }).wheel, 'zoom');
  for (const bad of ['Scroll', 'sideways', 1, null, undefined, true]) assert.equal(normalizePrefs({ wheel: bad }).wheel, 'zoom', String(bad));
  assert.equal(mergePrefs(DEFAULT_PREFS, { wheel: 'scroll' }).wheel, 'scroll');
  assert.equal(mergePrefs({ ...DEFAULT_PREFS, wheel: 'scroll' }, { wheel: 'nonsense' }).wheel, 'scroll', 'a bad change is ignored');
});

test('D154 / PREF-05: Scale Strokes starts OFF; the master snapping switch starts ON and is a boolean', () => {
  assert.equal(DEFAULT_PREFS.scaleStrokes, false);
  assert.equal(DEFAULT_PREFS.snapping, true);
  assert.equal(normalizePrefs({ snapping: false }).snapping, false);
  assert.equal(normalizePrefs({ snapping: 'off' }).snapping, true);
});

function memoryHost(initial) {
  const host = {
    store: initial,
    writes: [],
    async getPrefs() { return host.store === undefined ? undefined : JSON.parse(JSON.stringify(host.store)); },
    async setPrefs(all) { host.writes.push(JSON.parse(JSON.stringify(all))); host.store = JSON.parse(JSON.stringify(all)); },
  };
  return host;
}
const fakeApp = (host, s) => ({ host, prefs: { ...s.prefs }, rulers: true, panelState: {}, lastDir: '', persist: null });

test('D154: settings stored by 0.1.x (no version) with Scale Strokes ON get it OFF once, are marked as migrated, and are written again with version 2', async () => {
  const host = memoryHost({ hub: { keep: 1 }, [PREFS_KEY]: { prefs: { units: 'mm', scaleStrokes: true, nudge: 0.25 }, ui: { rulers: true }, lastDir: 'C:\\Jobs' } });
  const s = await loadSettings(host);
  assert.equal(s.migrated, true);
  assert.equal(s.prefs.scaleStrokes, false);
  assert.equal(s.prefs.units, 'mm', 'the rest of what was stored stays');
  assert.equal(s.prefs.nudge, 0.25);
  const app = fakeApp(host, s);
  const saver = createSettingsSaver(app);
  app.persist();
  await saver.flush();
  assert.equal(host.store[PREFS_KEY].prefsVersion, PREFS_VERSION);
  assert.equal(PREFS_VERSION, 2);
  assert.equal(host.store[PREFS_KEY].prefs.scaleStrokes, false);
  assert.deepEqual(host.store.hub, { keep: 1 }, 'the neighbours\' settings stay');
});

test('D154: after the migration the person\'s own choice stands: version 2 with Scale Strokes ON stays ON', async () => {
  const s = await loadSettings(memoryHost({ [PREFS_KEY]: { prefsVersion: 2, prefs: { scaleStrokes: true, wheel: 'scroll' } } }));
  assert.equal(s.migrated, false);
  assert.equal(s.prefs.scaleStrokes, true);
  assert.equal(s.prefs.wheel, 'scroll', 'the wheel preference is stored like the others');
});

test('D154: nothing stored = the defaults, nothing to migrate; a stored set of the wrong version number is migrated again', async () => {
  for (const host of [null, memoryHost(undefined), memoryHost({}), memoryHost({ hub: 1 })]) {
    const s = await loadSettings(host);
    assert.equal(s.migrated, false);
    assert.equal(s.prefs.scaleStrokes, false);
  }
  const s = await loadSettings(memoryHost({ [PREFS_KEY]: { prefsVersion: 1, prefs: { scaleStrokes: true } } }));
  assert.equal(s.migrated, true);
  assert.equal(s.prefs.scaleStrokes, false);
});

test('a round trip keeps the wheel preference and the version', async () => {
  const host = memoryHost({});
  const app = fakeApp(host, { prefs: { ...DEFAULT_PREFS, wheel: 'scroll', scaleStrokes: true } });
  const saver = createSettingsSaver(app);
  app.persist();
  await saver.flush();
  const s = await loadSettings(host);
  assert.equal(s.prefs.wheel, 'scroll');
  assert.equal(s.prefs.scaleStrokes, true, 'written with version 2, so it is not migrated again');
  assert.equal(s.migrated, false);
});
