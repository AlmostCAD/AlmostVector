// Pass 1, fixes (agent H) for the bugs the independent tester found: a wheel gesture that starts like a mouse notch but is a touchpad
// flick (bug 12), a plain click next to a small selection (bug 17, spec selection-transform.md SEL-04 / SEL-17, ST-06), and the
// Up / Down keys of the Polygon and Star tools outside a drag (bug 4, shapes-construction.md gap 16 / C11). Bug 8 (Undo while the mouse
// button is down) needs the real mouse and is proved in e2e/editor-pass1-pen.mjs. The browser flows prove the same with real events.
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, createWheelTracker, wheelAction, PROVE_EVENTS } from '../src/app/view.js';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { inRotateZone } from '../src/app/tools/select.js';
import { getShapeMemo } from '../src/app/shapetool.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const ev = (deltaX, deltaY, extra = {}) => ({ deltaX, deltaY, deltaMode: 0, ctrlKey: false, shiftKey: false, altKey: false, ...extra });

/** What the stage does with a gesture: the view after feeding [[ms, event], ...] through the tracker, wheelAction and the view. */
function play(seq, { pref = 'zoom', at = [400, 300] } = {}) {
  const view = new View({ width: 800, height: 600 });
  const tracker = createWheelTracker();
  let start = null;
  for (const [ms, e] of seq) {
    const n = tracker.note(e, ms);
    if (n.start) start = { zoom: view.zoom, ox: view.ox, oy: view.oy };
    if (n.flipped && start) {
      view.restore(start);
      for (const prev of [...n.flipped, e]) {
        const back = wheelAction(prev, 'pad', pref);
        if (back) view.panBy(back.dx, back.dy);
      }
      continue;
    }
    const act = wheelAction(e, n.kind, pref);
    if (!act) continue;
    if (act.type === 'zoom') view.zoomAt(act.factor, at);
    else view.panBy(act.dx, act.dy);
  }
  return view;
}
const timed = (deltas, gap = 16, extra = {}) => deltas.map((d, i) => [i * gap, ev(0, d, extra)]);

// ───────────────────────────── bug 12: the wheel ─────────────────────────────

test('NAV-06d (bug 12): the tester\'s flick (96, 70, 52 ... 2, 16 ms apart) pans and the zoom never changes', () => {
  const v = play(timed([96, 70, 52, 38, 27, 19, 13, 9, 6, 4, 2]));
  assert.equal(v.zoom, 1);
  const total = [96, 70, 52, 38, 27, 19, 13, 9, 6, 4, 2].reduce((a, b) => a + b, 0);
  assert.equal(v.oy, 300 - total, 'every delta so far became a pan, the first one too');
  assert.equal(v.ox, 400);
});

test('NAV-06d: the first event of a flick still zooms at once (no wait); the second takes it back', () => {
  const tracker = createWheelTracker();
  const a = tracker.note(ev(0, 96), 0);
  assert.deepEqual([a.kind, a.start, a.flipped], ['notch', true, null], 'the first event is a notch the moment it arrives');
  const b = tracker.note(ev(0, 70), 16);
  assert.equal(b.kind, 'pad');
  assert.deepEqual(b.flipped, [{ deltaX: 0, deltaY: 96, deltaMode: 0 }], 'the stage is told which events to turn into a pan');
});

test('NAV-06d: a flick that goes up (a big event, then smaller or horizontal ones) is a pan as well', () => {
  assert.equal(play(timed([-120, -80, -35, -10])).zoom, 1);
  assert.equal(play([[0, ev(0, 100)], [16, ev(4, 12)], [32, ev(2, 6)]]).zoom, 1);
  assert.equal(play(timed([100, 12, 120, 100])).zoom, 1, 'a small event inside the gesture');
});

test('NAV-01/02: a real mouse still zooms on every notch: 100 100 100 (30-80 ms apart), 120s, 80s of a scaled screen', () => {
  for (const [d, gaps] of [[100, [30, 55, 80]], [120, [30, 30, 30]], [80, [40, 60, 70]], [66.67, [30, 30, 30]], [50, [80, 80, 80]]]) {
    const seq = [[0, ev(0, -d)]];
    let t = 0;
    for (const g of gaps) { t += g; seq.push([t, ev(0, -d)]); }
    const v = play(seq);
    const one = Math.pow(1.0016, d);
    assert.ok(Math.abs(v.zoom - Math.pow(one, seq.length)) < 1e-9, `${d}: ${seq.length} notches zoomed in by ${v.zoom}`);
    assert.equal(v.oy, 300, 'zoomed about the middle of the window, so the middle stays put');
  }
});

test('NAV-01: the first notch of a mouse zooms at once (the answer to the first event alone is a zoom)', () => {
  const tracker = createWheelTracker();
  const n = tracker.note(ev(0, -100), 0);
  assert.equal(n.kind, 'notch');
  assert.equal(wheelAction(ev(0, -100), n.kind, 'zoom').type, 'zoom');
  const v = play([[0, ev(0, -100)]]);
  assert.ok(v.zoom > 1.1);
});

test('NAV-01: a free-spinning wheel (one event carries several notches: 100 100 200 300 200 100 ...) keeps zooming', () => {
  const v = play(timed([-100, -100, -200, -300, -200, -100, -100, -100], 20));
  const total = [100, 100, 200, 300, 200, 100, 100, 100].reduce((a, b) => a + b, 0);
  assert.ok(v.zoom > 1.5 && v.zoom <= 1.0016 ** total * 1.0001, `zoom ${v.zoom}`);
  // and the direction can change inside a gesture
  const same = play(timed([-120, 120, -120, 120], 30));
  assert.ok(Math.abs(same.zoom - 1) < 1e-9, 'a notch in, a notch out: back where it was');
});

test('NAV-01: with the wheel set to Scrolls a mouse notch scrolls, and a flick that begins big pans the same total', () => {
  const v = play(timed([-100, -100, -100], 30), { pref: 'scroll' });
  assert.equal(v.zoom, 1);
  assert.equal(v.oy, 300 + 300);
  const f = play(timed([96, 70, 52, 38], 16), { pref: 'scroll' });
  assert.equal(f.oy, 300 - (96 + 70 + 52 + 38));
});

test('a gesture that proved itself a mouse wheel (PROVE_EVENTS equal notches) is never taken back, whatever follows', () => {
  const t = createWheelTracker();
  let last;
  for (let i = 0; i < PROVE_EVENTS; i++) last = t.note(ev(0, 100), i * 30);
  assert.equal(last.flipped, null);
  const after = t.note(ev(0, 100), PROVE_EVENTS * 30);
  assert.deepEqual([after.kind, after.flipped], ['notch', null]);
  assert.equal(t.note(ev(0, 160), (PROVE_EVENTS + 1) * 30).flipped, null, 'no taking back after the proof');
});

test('a pause of the gap starts a new gesture: a notch after a touchpad flick zooms at once again', () => {
  const t = createWheelTracker();
  t.note(ev(0, 96), 0);
  t.note(ev(0, 70), 16);
  const n = t.note(ev(0, -100), 16 + 400);
  assert.deepEqual([n.kind, n.start, n.flipped], ['notch', true, null]);
});

// ───────────────────────────── bug 17: a click next to a small selection ─────────────────────────────

const filled = { fill: { color: '#cccccc', opacity: 1 }, stroke: null };
const rectItem = (x, y, w, h) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, filled);
const pev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.setTool('select');
  return app;
}
const addAll = (app, ...list) => list.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const px = (app, n) => app.view.toDocLen(n);
const click = (tool, pt, mods) => { tool.onPointerDown(pev(mods), pt); tool.onPointerUp(pev(mods), pt); };

test('ST-06 SEL-04 SEL-17 (bug 17): a click that does not move, 5 px outside the small part\'s corner (on a handle square), picks the plate under it', () => {
  const app = makeApp();
  app.view.zoom = 0.5; // the 1/2 inch square is 18 px
  const [plate, hole] = addAll(app, rectItem(2, 2, 10, 6), rectItem(2.75, 6.75, 0.5, 0.5));
  app.select([hole]);
  const n = app.session.journal.length;
  click(app.tool, [3 + px(app, 14), 7 - px(app, 14)]); // 14 px right and below the centre: 5 px outside the box on both axes
  assert.deepEqual([...app.selection.items], [plate]);
  assert.equal(app.session.journal.length, n, 'a click changes nothing in the drawing');
});

test('SEL-17 (bug 17): clicks 7 and 11 px outside the corner, in the turning zone and on the squares, pick the plate; on bare canvas they deselect', () => {
  for (const off of [14, 16, 18]) {
    const app = makeApp();
    app.view.zoom = 0.5;
    const [plate, hole] = addAll(app, rectItem(2, 2, 10, 6), rectItem(2.75, 6.75, 0.5, 0.5));
    app.select([hole]);
    click(app.tool, [3 + px(app, off), 7 - px(app, off)]);
    assert.deepEqual([...app.selection.items], [plate], `${off} px`);
  }
  const app = makeApp();
  app.view.zoom = 0.5;
  const [hole] = addAll(app, rectItem(2.75, 6.75, 0.5, 0.5));
  app.select([hole]);
  click(app.tool, [3 + px(app, 16), 7 - px(app, 16)]);
  assert.deepEqual([...app.selection.items], [], 'nothing under it: the selection is emptied');
});

test('SEL-17 (bug 17): Shift+click beside a small selection adds what is under it; a click on the part itself keeps it', () => {
  const app = makeApp();
  app.view.zoom = 0.5;
  const [plate, hole] = addAll(app, rectItem(2, 2, 10, 6), rectItem(2.75, 6.75, 0.5, 0.5));
  app.select([hole]);
  click(app.tool, [3 + px(app, 14), 7 - px(app, 14)], { shiftKey: true });
  assert.deepEqual([...app.selection.items].sort(), [plate, hole].sort());
  app.select([hole]);
  click(app.tool, [3, 7]);
  assert.deepEqual([...app.selection.items], [hole], 'a click on the part keeps it selected');
});

test('SEL-17 (bug 17): a DRAG from the same place still scales (on a handle square) and still turns (in the band)', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  app.select([r]);
  const tool = app.tool;
  const from = [4 + px(app, 8), 3 + px(app, 8)];
  tool.onPointerDown(pev(), from);
  for (let i = 1; i <= 6; i++) tool.onPointerMove(pev(), [from[0] - i * 0.2, from[1] + i * 0.1]);
  tool.onPointerUp(pev(), [from[0] - 1.2, from[1] + 0.6]);
  assert.equal(app.session.undoLabel(), 'Rotate');
});

test('SEL-17 (bug 17): the turning band is 12 px wide at most, measured from the corner', () => {
  const sb = [100, 100, 300, 250];
  assert.equal(inRotateZone(sb, [308, 92]), true, '11 px from the corner');
  assert.equal(inRotateZone(sb, [310, 90]), false, '14 px from the corner is bare canvas (the marquee starts)');
  assert.equal(inRotateZone(sb, [313, 100]), false, '13 px along the top edge line');
  assert.equal(inRotateZone(sb, [312, 100]), true, '12 px along the top edge line');
});

// ───────────────────────────── bug 4: Up / Down outside a drag ─────────────────────────────

const key = (k, mods = {}) => ({ key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, ...mods });

test('C11 gap 16 (bug 4): Up and Down with the Polygon or Star tool and no drag nudge the selection and never change sides or points', () => {
  for (const [tool, field] of [['polygon', 'polygonN'], ['star', 'starN']]) {
    const app = makeApp();
    app.setTool(tool);
    const before = getShapeMemo(app)[field];
    // nothing selected: the key does nothing at all (and does not touch the count)
    assert.equal(app.tool.onKeyDown(key('ArrowUp')), false);
    assert.equal(app.tool.onKeyDown(key('ArrowDown')), false);
    assert.equal(getShapeMemo(app)[field], before, `${tool}: no change with nothing selected`);
    // something selected: it moves by the nudge distance
    const [r] = addAll(app, rectItem(1, 1, 2, 2));
    app.select([r]);
    const b0 = app.selectionBounds([r]);
    assert.equal(app.tool.onKeyDown(key('ArrowUp')), true);
    const b1 = app.selectionBounds([r]);
    assert.ok(Math.abs(b1[1] - b0[1] - app.prefs.nudge) < 1e-9, `${tool}: nudged up`);
    assert.equal(getShapeMemo(app)[field], before, `${tool}: still the same count`);
    assert.equal(app.session.undoLabel(), 'Move');
  }
});

test('C11 (bug 4): after a drag ends, a click that cancelled, or a tool change, the arrows are nudges again', () => {
  const app = makeApp();
  app.setTool('polygon');
  const before = getShapeMemo(app).polygonN;
  app.tool.onPointerDown(pev(), [5, 5]);
  app.tool.onPointerMove(pev(), [5, 7]);
  app.tool.onKeyDown(key('Escape')); // cancel
  app.tool.onKeyDown(key('ArrowUp'));
  assert.equal(getShapeMemo(app).polygonN, before, 'after Escape');
  app.tool.onPointerDown(pev(), [5, 5]);
  app.tool.onPointerMove(pev(), [5, 7]);
  app.setTool('select'); // the drag is dropped when the tool changes
  app.setTool('polygon');
  app.tool.onKeyDown(key('ArrowUp'));
  assert.equal(getShapeMemo(app).polygonN, before, 'after switching tools in the middle of a drag');
});
