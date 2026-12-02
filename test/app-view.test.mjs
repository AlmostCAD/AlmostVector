// src/app/view.js: where the drawing sits in the window. 100% = 72 px per inch, zoom 3%..6400%, Y up in the document and Y down on
// the screen (this is the only place that flips it), zoom toward a point, fit, the levels Ctrl++ and Ctrl+- step through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, PX_PER_IN, MIN_ZOOM, MAX_ZOOM, ZOOM_STEPS, zoomText } from '../src/app/view.js';
import { near, nearPt } from './helpers.mjs';

test('100% is 72 screen pixels to the inch, the limits are 3% and 6400%', () => {
  assert.equal(PX_PER_IN, 72);
  assert.equal(MIN_ZOOM, 0.03);
  assert.equal(MAX_ZOOM, 64);
  const v = new View({ width: 800, height: 600 });
  assert.equal(v.zoom, 1);
  assert.equal(v.s, 72);
});

test('a new view has the document origin in the middle of the window', () => {
  const v = new View({ width: 800, height: 600 });
  nearPt(v.toScreen([0, 0]), [400, 300]);
  nearPt(v.toScreen([1, 0]), [472, 300], 1e-9, 'one inch to the right is 72 px');
  nearPt(v.toScreen([0, 1]), [400, 228], 1e-9, 'one inch up is 72 px UP the screen (smaller y)');
});

test('toScreen and toDoc undo each other at any zoom and position', () => {
  const v = new View({ width: 1000, height: 700 });
  v.setZoom(2.37, [123, 456]);
  v.panBy(-310.5, 77.25);
  for (const p of [[0, 0], [3.125, 8.5], [-12, 40], [1e-3, -1e-3], [500, -500]]) {
    nearPt(v.toDoc(v.toScreen(p)), p, 1e-9);
  }
  for (const q of [[0, 0], [999, 699], [123.4, 567.8]]) nearPt(v.toScreen(v.toDoc(q)), q, 1e-9);
});

test('lengths: pixels and inches follow the zoom', () => {
  const v = new View({ width: 800, height: 600 });
  v.setZoom(0.5);
  near(v.toScreenLen(2), 72);
  near(v.toDocLen(72), 2);
});

test('matrix maps document inches to canvas pixels, with Y flipped (and the device pixel ratio)', () => {
  const v = new View({ width: 800, height: 600 });
  v.setZoom(2);
  const [a, b, c, d, e, f] = v.matrix(1);
  assert.deepEqual([a, b, c, d], [144, 0, 0, -144]);
  const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  nearPt(apply([a, b, c, d, e, f], [1.5, 2]), v.toScreen([1.5, 2]));
  const m2 = v.matrix(2);
  nearPt(apply(m2, [1.5, 2]), v.toScreen([1.5, 2]).map((n) => n * 2), 1e-9, 'a 2x display has twice the pixels');
});

test('visibleBounds is the part of the document in the window', () => {
  const v = new View({ width: 720, height: 360 });
  const [x0, y0, x1, y1] = v.visibleBounds();
  nearPt([x0, y0], [-5, -2.5]);
  nearPt([x1, y1], [5, 2.5]);
  v.setZoom(2, [0, 0]); // about the top-left corner of the window
  const b = v.visibleBounds();
  near(b[2] - b[0], 5);
  near(b[3] - b[1], 2.5);
});

test('setZoom keeps the point under the given screen point where it is', () => {
  const v = new View({ width: 1000, height: 800 });
  v.panBy(40, -25);
  const at = [210, 333];
  const before = v.toDoc(at);
  v.setZoom(3.3, at);
  nearPt(v.toDoc(at), before, 1e-9);
  assert.equal(v.zoom, 3.3);
  v.setZoom(0.4, at);
  nearPt(v.toDoc(at), before, 1e-9);
});

test('setZoom without a point zooms about the middle of the window', () => {
  const v = new View({ width: 1000, height: 800 });
  v.panBy(-120, 90);
  const mid = v.toDoc([500, 400]);
  v.setZoom(5);
  nearPt(v.toDoc([500, 400]), mid, 1e-9);
});

test('zoom is clamped to 3% .. 6400%, and asking for a level you are at changes nothing', () => {
  const v = new View({ width: 800, height: 600 });
  assert.equal(v.setZoom(1000), 64);
  assert.equal(v.zoom, 64);
  assert.equal(v.setZoom(0), 0.03);
  assert.equal(v.zoom, 0.03);
  let told = 0;
  const w = new View({ width: 800, height: 600, onChange: () => told++ });
  w.setZoom(1);
  assert.equal(told, 0, 'zooming to the level it is at is not a change');
  w.setZoom(2);
  assert.equal(told, 1);
  w.setZoom(500);
  w.setZoom(900);
  assert.equal(told, 2, 'two asks above the top: the first moves it to 6400%, the second is already there and says nothing');
});

test('zoomAt multiplies the zoom about a point (the wheel)', () => {
  const v = new View({ width: 800, height: 600 });
  const at = [100, 100];
  const before = v.toDoc(at);
  v.zoomAt(1.5, at);
  near(v.zoom, 1.5);
  nearPt(v.toDoc(at), before, 1e-9);
  v.zoomAt(1 / 1.5, at);
  near(v.zoom, 1, 1e-12);
  nearPt(v.toDoc(at), before, 1e-9);
});

test('step goes to the next level above or below, from any zoom', () => {
  const v = new View({ width: 800, height: 600 });
  assert.equal(v.step(1), 1.5);
  assert.equal(v.step(1), 2);
  assert.equal(v.step(-1), 1.5);
  assert.equal(v.step(-1), 1);
  assert.equal(v.step(-1), 0.75);
  v.setZoom(1.2);
  assert.equal(v.step(1), 1.5, 'between levels: up goes to the next one above');
  v.setZoom(1.2);
  assert.equal(v.step(-1), 1, 'and down to the next one below');
  v.setZoom(64);
  assert.equal(v.step(1), 64, 'at the top it stays');
  v.setZoom(0.03);
  assert.equal(v.step(-1), 0.03, 'at the bottom it stays');
});

test('the levels are in order, inside the limits, and include 100%', () => {
  assert.deepEqual(ZOOM_STEPS, [...ZOOM_STEPS].sort((a, b) => a - b));
  assert.equal(ZOOM_STEPS[0], MIN_ZOOM);
  assert.equal(ZOOM_STEPS.at(-1), MAX_ZOOM);
  assert.ok(ZOOM_STEPS.includes(1));
  assert.equal(new Set(ZOOM_STEPS).size, ZOOM_STEPS.length);
});

test('step keeps the point under the pointer when given one', () => {
  const v = new View({ width: 800, height: 600 });
  v.panBy(30, 40);
  const at = [650, 120];
  const p = v.toDoc(at);
  v.step(1, at);
  nearPt(v.toDoc(at), p, 1e-9);
});

test('fit: the rectangle fills the window with the margin, centred', () => {
  const v = new View({ width: 1000, height: 700 });
  v.fit([0, 0, 11, 8.5], 48);
  const z = Math.min((1000 - 96) / (11 * 72), (700 - 96) / (8.5 * 72));
  near(v.zoom, z, 1e-12);
  const a = v.toScreen([0, 0]);
  const b = v.toScreen([11, 8.5]);
  near((a[0] + b[0]) / 2, 500, 1e-9);
  near((a[1] + b[1]) / 2, 350, 1e-9);
  const marginX = a[0];
  const marginY = b[1];
  assert.ok(Math.abs(Math.min(marginX, marginY) - 48) < 1e-9, 'the tight side has exactly the margin');
});

test('fit: a tiny or empty rectangle cannot go past the limits, a window with no room still gets a zoom', () => {
  const v = new View({ width: 1000, height: 700 });
  v.fit([5, 5, 5, 5]);
  assert.equal(v.zoom, MAX_ZOOM);
  v.fit([0, 0, 1e6, 1e6]);
  assert.equal(v.zoom, MIN_ZOOM);
  const w = new View({ width: 50, height: 50 });
  w.fit([0, 0, 11, 8.5], 48);
  assert.ok(w.zoom >= MIN_ZOOM && w.zoom <= MAX_ZOOM && Number.isFinite(w.ox) && Number.isFinite(w.oy));
});

test('fitScreenRect: a box dragged on the screen is zoomed to fill the window (either corner order)', () => {
  const v = new View({ width: 900, height: 600 });
  const box = [[100, 100], [400, 300]]; // 300 x 200 px at 100% = 4.1667 x 2.7778 in
  const doc0 = v.toDoc([100, 300]);
  const doc1 = v.toDoc([400, 100]);
  v.fitScreenRect([box[0][0], box[0][1], box[1][0], box[1][1]]);
  const want = Math.min(900 / (300), 600 / (200)); // zoom factor relative to the 100% it was dragged at
  near(v.zoom, want, 1e-9);
  const a = v.toScreen(doc0);
  const b = v.toScreen(doc1);
  near(Math.abs(b[0] - a[0]), 900, 1e-6);
  near(Math.abs(b[1] - a[1]), 600, 1e-6);
  const w = new View({ width: 900, height: 600 });
  w.fitScreenRect([400, 300, 100, 100]);
  near(w.zoom, want, 1e-9);
});

test('centerOn puts a document point in the middle without changing the zoom', () => {
  const v = new View({ width: 800, height: 600 });
  v.setZoom(2.5);
  v.centerOn([7, 3]);
  nearPt(v.toScreen([7, 3]), [400, 300]);
  assert.equal(v.zoom, 2.5);
});

test('actualSize: 100% about the middle (or a point)', () => {
  const v = new View({ width: 800, height: 600 });
  v.setZoom(7, [10, 10]);
  const mid = v.toDoc([400, 300]);
  v.actualSize();
  assert.equal(v.zoom, 1);
  nearPt(v.toDoc([400, 300]), mid, 1e-9);
});

test('panBy slides the drawing by whole screen pixels, and says so', () => {
  let told = 0;
  const v = new View({ width: 800, height: 600, onChange: () => told++ });
  const p = v.toScreen([2, 3]);
  v.panBy(15, -9);
  nearPt(v.toScreen([2, 3]), [p[0] + 15, p[1] - 9]);
  assert.equal(told, 1);
  v.panBy(0, 0);
  assert.equal(told, 1, 'no movement is not a change');
});

test('resize keeps the same document point in the middle of the window', () => {
  const v = new View({ width: 1000, height: 800 });
  v.setZoom(2, [30, 40]);
  const mid = v.toDoc([500, 400]);
  v.resize(600, 500);
  nearPt(v.toDoc([300, 250]), mid, 1e-9);
  assert.deepEqual([v.w, v.h], [600, 500]);
  let told = 0;
  v.onChange = () => told++;
  v.resize(600, 500);
  assert.equal(told, 0, 'the same size is not a change');
});

test('zoomText: whole percent from 100% up, a decimal only when there is one below', () => {
  assert.equal(zoomText(1), '100%');
  assert.equal(zoomText(1.2581699346405228), '126%');
  assert.equal(zoomText(1.5), '150%');
  assert.equal(zoomText(64), '6400%');
  assert.equal(zoomText(0.75), '75%');
  assert.equal(zoomText(0.5), '50%');
  assert.equal(zoomText(0.125), '12.5%');
  assert.equal(zoomText(0.25), '25%');
  assert.equal(zoomText(0.06), '6%');
  assert.equal(zoomText(0.03), '3%');
  assert.equal(zoomText(0.3333), '33.3%');
  assert.equal(zoomText(0.9872), '98.7%');
});
