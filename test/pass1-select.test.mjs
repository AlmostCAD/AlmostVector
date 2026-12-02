// Pass 1, Selection tool (the ST- acceptance tests): what a press lands on (handle
// squares, the object under the pointer, a small selection, the turning zone, empty canvas), the handles that hide on a small box,
// Shift and Alt pressed in the middle of a drag, the undo words of each gesture, a selection made another way, anchors left over from the
// Direct Selection tool, the hover and the cursor. The pointer events are in inches (Y up) through the real commands, like test/app-tools.test.mjs;
// e2e/editor-pass1-select.mjs does the same with the real mouse and keyboard in a browser. Check messages carry the ST- ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { handleVisible, handleAt, inRotateZone, inSmallBox, screenBox } from '../src/app/tools/select.js';
import { cursorFor } from '../src/app/cursors.js';
import { createDoc, makePath, makeShapePath, makeGroup } from '../src/core/doc/model.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const filled = { fill: { color: '#e2574a', opacity: 1 }, stroke: { color: '#222222', opacity: 1, width: 1 / 72 } };
const hollow = { fill: null, stroke: { color: '#222222', opacity: 1, width: 1 / 72 } };
const rectItem = (x, y, w, h, style = filled) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style);
const circleItem = (cx, cy, d, style = filled) => makeShapePath({ kind: 'ellipse', cx, cy, rx: d / 2, ry: d / 2, rot: 0 }, style);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.setTool('select');
  return app;
}
const addAll = (app, ...list) => list.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const item = (app, id) => {
  const find = (items) => {
    for (const it of items) {
      if (it.id === id) return it;
      const r = it.items && find(it.items);
      if (r) return r;
    }
    return null;
  };
  for (const l of app.doc.layers) {
    const r = find(l.items);
    if (r) return r;
  }
  return null;
};
const steps = (app) => app.session.journal.length;
const px = (app, n) => app.view.toDocLen(n); // n screen pixels, in inches
const box = (app, id) => app.selectionBounds([id]);
const boxNear = (a, b, eps = 1e-6) => a.every((v, i) => near(v, b[i], eps));
/** Press, move in steps, release (or stay down). Modifier keys go on every event. */
function drag(tool, from, to, { hold = false, ...mods } = {}) {
  tool.onPointerDown(ev(mods), from);
  for (let i = 1; i <= 6; i++) tool.onPointerMove(ev(mods), [from[0] + ((to[0] - from[0]) * i) / 6, from[1] + ((to[1] - from[1]) * i) / 6]);
  if (!hold) tool.onPointerUp(ev(mods), to);
}
const click = (tool, pt, mods) => { tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };

// ───────────────────────────── the zones, as pure functions of the box on screen ─────────────────────────────

test('ST-21 SEL-16: handles are drawn only where they stand apart; a box too small for them has none, a line keeps its end handles', () => {
  const ids = (w, h) => ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].filter((id) => {
    const hd = { nw: [-1, 1], n: [0, 1], ne: [1, 1], e: [1, 0], se: [1, -1], s: [0, -1], sw: [-1, -1], w: [-1, 0] }[id];
    return handleVisible({ fx: hd[0], fy: hd[1] }, w, h);
  }).join(' ');
  assert.equal(ids(200, 100), 'nw n ne e se s sw w', 'a big box has all eight');
  assert.equal(ids(8.6, 8.6), '', 'a 0.12 inch circle at 100% (about 9 px): none, it is all object');
  assert.equal(ids(13, 13), '', 'under 14 px no handle is drawn');
  assert.equal(ids(26, 26), 'nw ne se sw', 'a 26 px box: the corners, no side handles squeezed between them');
  assert.equal(ids(30, 30), 'nw n ne e se s sw w', 'a 30 px box has room for all eight');
  assert.equal(ids(200, 20), 'nw n ne se s sw', 'a flat bar: the sides at its ends would touch the corners, so they hide');
  assert.equal(ids(200, 0), 'e w', 'a horizontal line: a handle at each end');
  assert.equal(ids(0, 120), 'n s', 'a vertical line: a handle at each end');
  assert.equal(ids(0, 0), '', 'a point: none');
});

test('ST-21 SEL-16: a handle grabs only on its own square; the rest of the box is the object', () => {
  const sb = [100, 100, 300, 250]; // x0, y0 (top), x1, y1
  assert.equal(handleAt(sb, [300, 250]).id, 'se', 'on the corner');
  assert.equal(handleAt(sb, [304, 254]).id, 'se', 'a pixel past the drawn square still grabs');
  assert.equal(handleAt(sb, [306, 256]), null, 'five pixels away does not (the old zone was seven around each handle)');
  assert.equal(handleAt(sb, [200, 175]), null, 'the middle of the box is not a handle');
  assert.equal(handleAt(sb, [300, 175]).id, 'e', 'the right side handle');
  assert.equal(handleAt([100, 100, 108, 108], [104, 104]), null, 'a 8 px box has no handle to grab');
});

test('ST-06 ST-20 SEL-17: the turning zone is only just outside a corner handle, never along an edge, never inside, never on a tiny box', () => {
  const sb = [100, 100, 300, 250];
  assert.equal(inRotateZone(sb, [308, 92]), true, '8 px out on both axes (11 px away) of the top right corner'); // agent H: the band is 12 px wide now (was 16), so the 10 px diagonal moved in
  assert.equal(inRotateZone(sb, [312, 100]), true, '12 px out along the line of the top edge, beyond the corner');
  assert.equal(inRotateZone(sb, [315, 85]), false, '15 px out on both axes (21 px away) is empty canvas');
  assert.equal(inRotateZone(sb, [310, 150]), false, 'beside the right edge, 50 px below the corner: nothing');
  assert.equal(inRotateZone(sb, [304, 135]), false, 'just beside an edge: nothing');
  assert.equal(inRotateZone(sb, [296, 254]), false, 'on the handle square: the handle, not the zone');
  assert.equal(inRotateZone(sb, [290, 240]), false, 'inside the box: not a turn');
  assert.equal(inRotateZone([100, 100, 110, 110], [118, 92]), false, 'a box too small to draw corner handles has no turning zone');
});

test('SEL-16: a small box is picked up from anywhere inside it, a large one is not', () => {
  assert.equal(inSmallBox([100, 100, 120, 120], [110, 110]), true);
  assert.equal(inSmallBox([100, 100, 120, 120], [124, 110], 6), true, 'a few pixels around it count too');
  assert.equal(inSmallBox([100, 100, 120, 120], [140, 110], 6), false);
  assert.equal(inSmallBox([100, 100, 200, 200], [150, 150]), false, 'a big box: empty inside is empty canvas');
});

// ───────────────────────────── pressing on small parts ─────────────────────────────

test('ST-21 SEL-16: a selected 1/2 inch hole at 100% zoom moves from its centre, never scales', () => {
  const app = makeApp();
  const [c] = addAll(app, circleItem(5, 5, 0.5));
  const tool = app.tool;
  app.select([c]);
  const before = box(app, c);
  const n = steps(app);
  drag(tool, [5, 5], [5 + px(app, 50), 5]);
  const after = box(app, c);
  assert.ok(near(after[0] - before[0], px(app, 50), 1e-6), 'ST-21: the circle moved right by the mouse distance');
  assert.ok(near(after[2] - after[0], 0.5) && near(after[3] - after[1], 0.5), 'ST-21: and is still the same size');
  assert.equal(steps(app), n + 1, 'one undo step');
  assert.equal(app.session.undoLabel(), 'Move', 'CM-10: named Move');
});

test('ST-21 SEL-16: a 0.12 inch circle (no handles at all) moves from its centre and from its edge', () => {
  const app = makeApp();
  const [c] = addAll(app, circleItem(5, 5, 0.12));
  const tool = app.tool;
  app.select([c]);
  const b0 = box(app, c);
  drag(tool, [5, 5], [5 + 1, 5 - 0.5]);
  const b1 = box(app, c);
  assert.ok(near(b1[0] - b0[0], 1) && near(b1[1] - b0[1], -0.5) && near(b1[2] - b1[0], 0.12), 'ST-21: it moved by (1, -0.5), size unchanged');
  drag(tool, [6.06, 4.5], [6.06, 3.5]); // the right edge of the circle, where the old east handle zone was
  const b2 = box(app, c);
  assert.ok(near(b2[1] - b1[1], -1) && near(b2[2] - b2[0], 0.12), 'the edge of a selected small circle moves it too');
});

test('SEL-16: an unfilled hole is picked up from inside its small box too, a big unfilled shape is not', () => {
  const app = makeApp();
  const [hole, plate] = addAll(app, circleItem(5, 5, 0.3, hollow), rectItem(10, 2, 4, 3, hollow));
  const tool = app.tool;
  app.select([hole]);
  const b0 = box(app, hole);
  drag(tool, [5, 5], [6, 5]); // the empty middle of an unfilled circle
  assert.ok(near(box(app, hole)[0] - b0[0], 1), 'the empty inside of a selected small hole moves it');
  app.select([plate]);
  tool.onPointerDown(ev(), [12, 3.5]);
  assert.deepEqual([...app.selection.items], [], 'a press inside a big unfilled shape is empty canvas: it deselects');
  tool.onPointerUp(ev(), [12, 3.5]);
});

test('ST-21: a press on a handle square of a big selection still scales, and the step is named Scale', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  const tool = app.tool;
  app.select([r]);
  const n = steps(app);
  drag(tool, [4, 1], [5, 1]); // the east... bottom right corner: (4, 1)
  const b = box(app, r);
  assert.ok(b[2] - b[0] > 3.5, 'a corner handle scales');
  assert.equal(steps(app), n + 1);
  assert.equal(app.session.undoLabel(), 'Scale', 'ST-32: Undo Scale');
});

// ───────────────────────────── the turning zone ─────────────────────────────

test('ST-06 SEL-04 SEL-17: a click 15 px out diagonally from a selected corner is empty canvas and deselects', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  const tool = app.tool;
  app.select([r]);
  const n = steps(app);
  click(tool, [4 + px(app, 15), 3 + px(app, 15)]);
  assert.deepEqual([...app.selection.items], [], 'ST-06: nothing selected');
  assert.equal(steps(app), n, 'and no change to the drawing');
});

test('ST-05: a click 80 px from anything deselects', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  app.select([r]);
  click(app.tool, [4 + px(app, 80), 3 + px(app, 80)]);
  assert.deepEqual([...app.selection.items], []);
});

test('ST-06 SEL-17: a plain click 10 px outside a corner (inside the turning zone) is a click on empty canvas', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  app.select([r]);
  click(app.tool, [4 + px(app, 8), 3 + px(app, 8)]);
  assert.deepEqual([...app.selection.items], [], 'it deselects; only a drag from there turns');
});

test('ST-20 SEL-15: a drag from 10 px outside a corner turns the selection about the middle of its box, named Rotate; Shift in 45 degree steps', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  const tool = app.tool;
  app.select([r]);
  const c = [2.5, 2];
  const corner = [4, 3];
  const out = (a) => { // the point 10 px past the corner on the diagonal, turned by `a` about the centre
    const dx = corner[0] - c[0];
    const dy = corner[1] - c[1];
    const len = Math.hypot(dx, dy);
    const p = [corner[0] + (dx / len) * px(app, 10), corner[1] + (dy / len) * px(app, 10)];
    const [vx, vy] = [p[0] - c[0], p[1] - c[1]];
    return [c[0] + vx * Math.cos(a) - vy * Math.sin(a), c[1] + vx * Math.sin(a) + vy * Math.cos(a)];
  };
  const deg = (d) => (d * Math.PI) / 180;
  const start = out(0);
  const n = steps(app);
  tool.onPointerDown(ev(), start);
  for (let i = 1; i <= 6; i++) tool.onPointerMove(ev(), out(deg(30) * (i / 6)));
  tool.onPointerUp(ev(), out(deg(30)));
  assert.equal(steps(app), n + 1, 'one undo step');
  assert.equal(app.session.undoLabel(), 'Rotate', 'ST-32: Undo Rotate');
  const it = item(app, r);
  // a 3 x 2 rectangle turned 30 degrees: its first edge points 30 degrees up from the horizontal
  const sub = it.subpaths[0];
  const e0 = [sub.segs[0].p[0] - sub.start[0], sub.segs[0].p[1] - sub.start[1]];
  const ang = (Math.atan2(e0[1], e0[0]) * 180) / Math.PI;
  assert.ok(Math.abs(((ang % 90) + 90) % 90 - 30) < 0.5, `ST-20: turned by 30 degrees (first edge at ${ang.toFixed(2)})`);
  const bb = box(app, r);
  assert.ok(near((bb[0] + bb[2]) / 2, 2.5, 1e-6) && near((bb[1] + bb[3]) / 2, 2, 1e-6), 'about the centre of its box');
  app.undo();
  tool.onPointerDown(ev({ shiftKey: true }), start);
  for (let i = 1; i <= 6; i++) tool.onPointerMove(ev({ shiftKey: true }), out(deg(50) * (i / 6)));
  tool.onPointerUp(ev({ shiftKey: true }), out(deg(50)));
  const s2 = item(app, r).subpaths[0];
  const a2 = (Math.atan2(s2.segs[0].p[1] - s2.start[1], s2.segs[0].p[0] - s2.start[0]) * 180) / Math.PI;
  assert.ok(Math.abs(((a2 % 90) + 90) % 90 - 45) < 0.5, `ST-20: with Shift a 50 degree drag lands on 45 (${a2.toFixed(2)})`);
});

test('SEL-17: a press in the turning zone on another object selects that object; a press past the zone starts a box', () => {
  const app = makeApp();
  const [r, other] = addAll(app, rectItem(1, 1, 3, 2), rectItem(4.05, 3.05, 1, 1));
  const tool = app.tool;
  app.select([r]);
  tool.onPointerDown(ev(), [4.05 + px(app, 4), 3.05 + px(app, 4)]); // on the neighbour, within 16 px of r's corner
  tool.onPointerUp(ev(), [4.05 + px(app, 4), 3.05 + px(app, 4)]);
  assert.deepEqual([...app.selection.items], [other], 'the neighbour is picked, no turn starts');
  app.select([r]);
  drag(tool, [4 + px(app, 40), 3 - px(app, 40)], [8, 0.2]); // from beyond the zone, on empty canvas: a box, not a turn
  assert.equal(steps(app), 2, 'a box changes nothing in the drawing (the two adds)');
  assert.deepEqual([...app.selection.items], [], 'it touched nothing: the selection is empty (the press cleared it)');
});

// ───────────────────────────── Shift and Alt in the middle of a drag ─────────────────────────────

test('ST-12 CM-9: Alt pressed mid-drag with the mouse standing still shows the copy at once; the original stays', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 2, 1.5));
  const tool = app.tool;
  app.select([r]);
  drag(tool, [2, 1.5], [3.5, 2], { hold: true });
  assert.equal(app.preview.replace.size, 1, 'no Alt: the original itself is moving');
  assert.equal(app.preview.extra.length, 0);
  tool.onKeyDown({ key: 'Alt', altKey: true, shiftKey: false, ctrlKey: false });
  assert.equal(app.preview.replace.size, 0, 'ST-12: Alt down, no mouse move: the original is not in the preview any more (it stays put)');
  assert.equal(app.preview.extra.length, 1, 'ST-12: the copy is');
  assert.ok(boxNear(app.preview.extra[0].item && app.selectionBounds([r]), [1, 1, 3, 2.5]), 'the original is where it was');
  assert.equal(tool.cursor(), cursorFor('select', 'copy'), 'ST-13: the cursor is the copy cursor');
  tool.onKeyUp({ key: 'Alt', altKey: false, shiftKey: false, ctrlKey: false });
  assert.equal(app.preview.replace.size, 1, 'Alt up: back to moving the original');
  assert.equal(app.preview.extra.length, 0);
  assert.equal(tool.cursor(), cursorFor('select', 'move'), 'and the cursor is the move cursor again');
  tool.onPointerUp(ev(), [3.5, 2]);
  assert.equal(app.doc.layers[0].items.length, 1, 'released without Alt: a plain move');
  assert.equal(app.session.undoLabel(), 'Move');
});

test('ST-11 SEL-09: Alt pressed after the drag began and released after the mouse button: the original stays, the copy moved and is selected, one step', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 2, 1.5));
  const tool = app.tool;
  app.select([r]);
  const n = steps(app);
  drag(tool, [2, 1.5], [2, 0.5], { hold: true });
  tool.onKeyDown({ key: 'Alt', altKey: true, shiftKey: false, ctrlKey: false });
  tool.onPointerUp(ev({ altKey: true }), [2, 0.5]);
  tool.onKeyUp({ key: 'Alt', altKey: false, shiftKey: false, ctrlKey: false });
  const list = app.doc.layers[0].items;
  assert.equal(list.length, 2, 'ST-11: a copy was made');
  assert.ok(boxNear(box(app, r), [1, 1, 3, 2.5]), 'the original stays');
  const sel = app.selection.items;
  assert.ok(sel.length === 1 && sel[0] !== r && boxNear(box(app, sel[0]), [1, 0, 3, 1.5]), 'ST-11: the copy has moved and is the selection');
  assert.equal(steps(app), n + 1, 'ST-11: one undo step');
  assert.equal(app.session.undoLabel(), 'Move', 'CM-10: named Move');
  app.undo();
  assert.equal(app.doc.layers[0].items.length, 1, 'undo takes the copy away in one go');
});

test('ST-10 SEL-08 CM-9: Shift pressed mid-drag holds the move to 45 degrees at once, and letting go frees it, with no mouse move', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 2, 1.5));
  const tool = app.tool;
  app.select([r]);
  drag(tool, [2, 1.5], [3.2, 1.8], { hold: true }); // (+1.2, +0.3)
  const prev = () => [...app.preview.replace.values()][0];
  const left = () => app.selectionBounds([r]) && prev() && require_bounds(prev());
  const require_bounds = (it) => {
    const xs = it.subpaths[0].segs.map((s) => s.p[0]).concat(it.subpaths[0].start[0]);
    const ys = it.subpaths[0].segs.map((s) => s.p[1]).concat(it.subpaths[0].start[1]);
    return [Math.min(...xs), Math.min(...ys)];
  };
  let [x, y] = left();
  assert.ok(near(x, 1 + 1.2, 1e-6) && near(y, 1 + 0.3, 1e-6), 'free: (+1.2, +0.3)');
  tool.onKeyDown({ key: 'Shift', shiftKey: true, altKey: false, ctrlKey: false });
  [x, y] = left();
  assert.ok(near(x, 2.2, 1e-6) && near(y, 1, 1e-6), 'ST-10: Shift down: the preview is (+1.2, 0) already');
  tool.onKeyUp({ key: 'Shift', shiftKey: false, altKey: false, ctrlKey: false });
  [x, y] = left();
  assert.ok(near(y, 1.3, 1e-6), 'Shift up: free again');
  tool.onKeyDown({ key: 'Shift', shiftKey: true, altKey: false, ctrlKey: false });
  tool.onPointerUp(ev({ shiftKey: true }), [3.2, 1.8]);
  const b = box(app, r);
  assert.ok(near(b[0], 2.2, 1e-6) && near(b[1], 1, 1e-6), 'released with Shift held: the move is horizontal, (+1.2, 0)');
});

test('SEL-12 CM-9: Alt pressed mid-scale scales about the middle at once', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 4, 2));
  const tool = app.tool;
  app.select([r]);
  drag(tool, [5, 1], [6, 1], { hold: true }); // the bottom right corner, a pixel-exact grab
  const wide = (it) => Math.max(...it.subpaths[0].segs.map((s) => s.p[0]), it.subpaths[0].start[0]) - Math.min(...it.subpaths[0].segs.map((s) => s.p[0]), it.subpaths[0].start[0]);
  const prev = () => [...app.preview.replace.values()][0];
  assert.ok(near(wide(prev()), 5, 1e-6), 'from the opposite corner: 4 wide + 1');
  tool.onKeyDown({ key: 'Alt', altKey: true, shiftKey: false, ctrlKey: false });
  assert.ok(near(wide(prev()), 6, 1e-6), 'Alt down: about the middle, 4 wide + 1 on each side');
  tool.onPointerUp(ev({ altKey: true }), [6, 1]);
  assert.ok(boxNear(box(app, r), [0, 0.5 + 0, 6, 3], 1e-6) || near(box(app, r)[0], 0, 1e-6), 'released with Alt: scaled about the middle');
  assert.equal(app.session.undoLabel(), 'Scale');
});

test('ST-27 CM-6: Escape during a drag leaves the drawing and the undo steps as they were', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 2, 1.5));
  const tool = app.tool;
  app.select([r]);
  const n = steps(app);
  drag(tool, [2, 1.5], [4, 4], { hold: true });
  assert.ok(app.preview);
  assert.equal(tool.onKeyDown({ key: 'Escape' }), true);
  tool.onPointerUp(ev(), [4, 4]);
  assert.equal(steps(app), n, 'ST-27');
  assert.ok(boxNear(box(app, r), [1, 1, 3, 2.5]));
  assert.equal(app.preview, null);
});

// ───────────────────────────── undo words, Scale Strokes ─────────────────────────────

test('CM-10 ST-09 ST-32: every box gesture names itself: Move, Copy, Scale, Rotate, never Transform', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 3, 2));
  const tool = app.tool;
  app.select([r]);
  drag(tool, [2.5, 2], [3.5, 1.5]);
  assert.equal(app.session.undoLabel(), 'Move', 'ST-09');
  drag(tool, [3.5, 1.5], [3.5, 0.5], { altKey: true });
  assert.equal(app.session.undoLabel(), 'Move', 'ST-11: an Alt-drag copy is named Move');
  const sel = app.selectedIds()[0];
  const b = app.selectionBounds([sel]);
  drag(tool, [b[2], b[1]], [b[2] + 1, b[1] - 1]);
  assert.equal(app.session.undoLabel(), 'Scale', 'ST-32');
  const b2 = app.selectionBounds([sel]);
  const corner = [b2[2], b2[3]];
  const c = [(b2[0] + b2[2]) / 2, (b2[1] + b2[3]) / 2];
  const len = Math.hypot(corner[0] - c[0], corner[1] - c[1]);
  const s = [corner[0] + ((corner[0] - c[0]) / len) * px(app, 10), corner[1] + ((corner[1] - c[1]) / len) * px(app, 10)];
  drag(tool, s, [s[0] - 2, s[1] + 0.5]);
  assert.equal(app.session.undoLabel(), 'Rotate', 'ST-32');
  for (const j of app.session.journal) if (j.id === 'object.transform') assert.ok(['Move', 'Scale', 'Rotate'].includes(j.params.label), `no step runs without a label: ${j.params.label}`);
});

test('Scale Strokes: the drag follows the preference, on or off, nothing in the tool assumes it', () => {
  for (const on of [true, false]) {
    const app = makeApp();
    app.setPrefs({ scaleStrokes: on });
    const [r] = addAll(app, rectItem(1, 1, 3, 2, { fill: { color: '#ffffff', opacity: 1 }, stroke: { color: '#000000', opacity: 1, width: 0.1 } }));
    app.select([r]);
    drag(app.tool, [4, 1], [7, 1 - 2]); // the bottom right corner, to twice the size
    const w = item(app, r).style.stroke.width;
    assert.ok(on ? w > 0.19 : near(w, 0.1, 1e-9), `scaleStrokes ${on}: stroke ${w}`);
  }
});

// ───────────────────────────── a selection made another way ─────────────────────────────

test('ST-25 SEL-22: a member of a group selected through the Layers panel moves alone when pressed and dragged', () => {
  const app = makeApp();
  const g = app.run('object.add', { items: [makeGroup([rectItem(1, 1, 2, 1.5), rectItem(5, 1, 2, 1.5)])] }).selection.items[0];
  const [r1, r2] = item(app, g).items.map((i) => i.id);
  app.select([r1]); // what the Layers panel does
  const tool = app.tool;
  drag(tool, [2, 1.75], [2, 3.75]);
  assert.ok(boxNear(box(app, r1), [1, 3, 3, 4.5]), 'R1 moved up by 2');
  assert.ok(boxNear(box(app, r2), [5, 1, 7, 2.5]), 'R2 did not move');
  assert.deepEqual([...app.selection.items], [r1], 'and the selection is still R1, not the group');
});

test('ST-02 SEL-01: with nothing selected a press on a member of a group takes the whole group', () => {
  const app = makeApp();
  const g = app.run('object.add', { items: [makeGroup([rectItem(1, 1, 2, 1.5), rectItem(5, 1, 2, 1.5)])] }).selection.items[0];
  app.deselect();
  click(app.tool, [2, 1.75]);
  assert.deepEqual([...app.selection.items], [g]);
});

test('ST-08 SEL-06: a click on one of two selected items narrows the selection to it, a click on a selected group member keeps what was selected', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rectItem(1, 1, 2, 1.5), rectItem(5, 1, 2, 1.5));
  app.select([a, b]);
  click(app.tool, [2, 1.75]);
  assert.deepEqual([...app.selection.items], [a]);
});

test('ST-26 SEL-23: switching to the Selection tool drops the points left selected by Direct Selection, the objects stay', () => {
  const app = makeApp();
  const [r] = addAll(app, rectItem(1, 1, 2, 1.5));
  app.setTool('direct');
  app.session.setSelection({ items: [r], anchors: { [r]: [[0, 0], [0, 1]] } });
  assert.equal(Object.keys(app.selection.anchors).length, 1);
  app.setTool('select');
  assert.deepEqual(app.selection.anchors, {}, 'no anchors survive into the Selection tool');
  assert.deepEqual([...app.selection.items], [r], 'the object is still selected, so Delete deletes the object');
  assert.equal(steps(app), 1, 'and picking a tool is no step');
});

// ───────────────────────────── hover and the cursor ─────────────────────────────

test('ST-28 CM-4: an unselected object under the pointer is the hover; empty canvas and a selected object are not', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rectItem(1, 1, 2, 1.5), rectItem(5, 1, 2, 1.5));
  const tool = app.tool;
  app.deselect();
  tool.onPointerMove(ev(), [2, 1.75]);
  assert.equal(app.hoverId, a, 'over A: hover is A');
  assert.equal(tool.cursor(), cursorFor('select', 'pick'), 'the cursor says "you can pick this": arrow with a solid square');
  tool.onPointerMove(ev(), [4, 5]);
  assert.equal(app.hoverId, null, 'over empty canvas: nothing');
  assert.equal(tool.cursor(), cursorFor('select'), 'the plain arrow');
  app.select([b]);
  tool.onPointerMove(ev(), [6, 1.75]);
  assert.equal(app.hoverId, null, 'a selected object is not highlighted');
  assert.equal(tool.cursor(), cursorFor('select', 'move'), 'over the selection: the move cursor');
  tool.onPointerMove(ev({ altKey: true }), [6, 1.75]);
  assert.equal(tool.cursor(), cursorFor('select', 'copy'), 'SEL-09: with Alt held the cursor is the copy cursor before the press');
  tool.onKeyUp({ key: 'Alt', altKey: false, shiftKey: false, ctrlKey: false });
  assert.equal(tool.cursor(), cursorFor('select', 'move'), 'and goes back when Alt is let go');
});

test('SEL-15 FEED-03: the cursor is a resize arrow on a handle, the turning arrow only in the turning zone, the arrow elsewhere', () => {
  const app = makeApp();
  const [a] = addAll(app, rectItem(1, 1, 3, 2));
  const tool = app.tool;
  app.select([a]);
  tool.onPointerMove(ev(), [4, 1]);
  assert.equal(tool.cursor(), 'nwse-resize', 'the bottom right handle');
  tool.onPointerMove(ev(), [4, 2]);
  assert.equal(tool.cursor(), 'ew-resize', 'the right side handle');
  tool.onPointerMove(ev(), [4 + px(app, 8), 3 + px(app, 8)]); // agent H: 8 not 9, the band is 12 px wide now
  assert.match(tool.cursor(), /data:image\/svg\+xml/, 'in the zone: the curved arrow (a drawn cursor)');
  assert.notEqual(tool.cursor(), cursorFor('select'));
  tool.onPointerMove(ev(), [4 + px(app, 40), 3 + px(app, 40)]);
  assert.equal(tool.cursor(), cursorFor('select'), 'past the zone: the plain arrow, nothing turns from here');
  tool.onPointerMove(ev(), [4 + px(app, 12), 2]);
  assert.equal(tool.cursor(), cursorFor('select'), 'beside an edge: the plain arrow');
});

// ───────────────────────────── a box, with Shift ─────────────────────────────

test('ST-14 SEL-11: a box from empty canvas selects what it touches; Shift at the end of the drag adds to what was selected before', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(1, 5, 2, 1.5), rectItem(5, 5, 2, 1.5), rectItem(3, 1.5, 2, 1));
  const tool = app.tool;
  app.deselect();
  drag(tool, [0.5, 4.5], [8, 7.2]);
  assert.deepEqual([...app.selection.items].sort(), [a, b].sort(), 'ST-14: [R1, R2]');
  drag(tool, [4, 3], [6, 0.5], { shiftKey: true });
  assert.deepEqual([...app.selection.items].sort(), [a, b, c].sort(), 'ST-14: Shift adds the third');
  // Shift pressed only at the end: the press cleared the selection, the release puts it back
  tool.onPointerDown(ev(), [4, 3]);
  tool.onPointerMove(ev(), [5, 2]);
  tool.onPointerMove(ev(), [6, 0.5]);
  tool.onPointerUp(ev({ shiftKey: true }), [6, 0.5]);
  assert.equal(app.selection.items.length, 3, 'Shift at release keeps the earlier selection');
});

test('ST-33 CM-12: a click on a locked object picks what is behind it, nothing when nothing is', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rectItem(1, 1, 3, 2), rectItem(2, 1.5, 1, 1));
  assert.ok(app.run('object.setProps', { ids: [b], locked: true }).ok);
  app.deselect();
  click(app.tool, [2.5, 2]);
  assert.deepEqual([...app.selection.items], [a], 'the locked one is skipped, the one behind it is picked');
});
