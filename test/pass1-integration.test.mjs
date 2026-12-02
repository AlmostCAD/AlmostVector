// Pass 1, integration (agent F): Scale corners (spec shapes-construction.md LS6 / LS7, AT-58; selection-transform.md 6.3), the Direct Selection
// cursor, and the gestures the Keyboard Shortcuts dialog names. e2e/editor-pass1-shapes.mjs proves Scale corners with the real mouse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, DEFAULT_PREFS, normalizePrefs, mergePrefs } from '../src/core/engine.js';
import { createDoc, makeShapePath, transformItem, findItem, makeGroup } from '../src/core/doc/model.js';
import { transformShape } from '../src/core/doc/shapes.js';
import * as M from '../src/core/geom/mat.js';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js';
import { cursorFor } from '../src/app/cursors.js';
import { shortcutGroups } from '../src/app/dialogs/shortcuts.js';
import { repeatOf } from '../src/app/transform.js';
import { loadSettings } from '../src/app/prefs.js';
import { buildCatalog } from '../src/app/catalog/index.js';

const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);
const PT = 1 / 72;
const STYLE = { fill: { color: '#ffffff' }, stroke: { color: '#000000', width: PT } };
const plate = () => makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0 }, STYLE);
function sessionWith(item, prefs) {
  const s = createSession({ doc: createDoc({ w: 40, h: 40 }), ...(prefs ? { prefs } : {}) });
  const r = s.execute('object.add', { items: [item] });
  return { s, id: r.selection.items[0] };
}
const itemOf = (s, id) => findItem(s.doc, id).item;

// ───────────────────────────── Scale corners ─────────────────────────────

test('AT-58 / LS7: Scale corners is a preference, off by default, and a bad value is ignored', () => {
  assert.equal(DEFAULT_PREFS.scaleCorners, false);
  assert.equal(normalizePrefs({}).scaleCorners, false);
  assert.equal(normalizePrefs({ scaleCorners: true }).scaleCorners, true);
  assert.equal(normalizePrefs({ scaleCorners: 'yes' }).scaleCorners, false, 'not a boolean: the default');
  assert.equal(mergePrefs(normalizePrefs({}), { scaleCorners: true }).scaleCorners, true);
});

test('AT-58 / LS7: a uniform 200% keeps the radius 1/2 with the preference off, and makes it 1 with the preference on', () => {
  const m = M.scale(2, 2, [0, 0]);
  const off = sessionWith(plate());
  off.s.execute('object.transform', { ids: [off.id], m });
  assert.deepEqual(itemOf(off.s, off.id).shape, { kind: 'rect', cx: 10, cy: 6, w: 20, h: 12, r: 0.5, rot: 0 });
  const on = sessionWith(plate(), { scaleCorners: true });
  on.s.execute('object.transform', { ids: [on.id], m });
  assert.deepEqual(itemOf(on.s, on.id).shape, { kind: 'rect', cx: 10, cy: 6, w: 20, h: 12, r: 1, rot: 0 });
  assert.equal(itemOf(on.s, on.id).subpaths[0].segs.filter((g) => g.k === 'A').length, 4, 'four true arcs');
});

test('AT-58 / LS7: the command parameter wins over the preference, either way', () => {
  const m = M.scale(2, 2, [0, 0]);
  const a = sessionWith(plate(), { scaleCorners: true });
  a.s.execute('object.transform', { ids: [a.id], m, scaleCorners: false });
  assert.equal(itemOf(a.s, a.id).shape.r, 0.5, 'asked off while the preference is on');
  const b = sessionWith(plate());
  b.s.execute('object.transform', { ids: [b.id], m, scaleCorners: true });
  assert.equal(itemOf(b.s, b.id).shape.r, 1, 'asked on while the preference is off');
  const bad = sessionWith(plate());
  assert.equal(bad.s.execute('object.transform', { ids: [bad.id], m, scaleCorners: 'yes' }).ok, false, 'a word instead of true / false is refused');
});

test('AT-58 / LS7: an uneven scale with Scale corners uses the factor that changes the size more, then the radius is held to half the shorter side', () => {
  const on = { scaleCorners: true };
  const a = sessionWith(plate(), on);
  a.s.execute('object.transform', { ids: [a.id], m: M.scale(1.5, 2, [0, 0]) });
  const it = itemOf(a.s, a.id);
  near(it.shape.w, 15);
  near(it.shape.h, 12);
  near(it.shape.r, 1, 1e-12, '1/2 x the bigger change, 2');
  // 1.1 across and 1 up (an east handle): the radius grows by 1.1 as the spec's AT-58 says
  const b = sessionWith(plate(), on);
  b.s.execute('object.transform', { ids: [b.id], m: M.scale(1.1, 1, [0, 3]) });
  near(itemOf(b.s, b.id).shape.r, 0.55, 1e-12);
  // 4 across and a squash to 0.2 up: the squash is the bigger change, 0.2 (r 0.1) and the plate is 1.2 high, so half of that holds it anyway
  const c = sessionWith(plate(), on);
  c.s.execute('object.transform', { ids: [c.id], m: M.scale(4, 0.2, [0, 3]) });
  near(itemOf(c.s, c.id).shape.r, 0.1, 1e-12);
  // squashed hard with the preference off: the radius is held to half the new height (as normalizeShape does)
  const d = sessionWith(plate());
  d.s.execute('object.transform', { ids: [d.id], m: M.scale(1, 0.1, [0, 3]) });
  near(itemOf(d.s, d.id).shape.r, 0.3, 1e-12);
});

test('AT-58 / LS7: transformShape and transformItem take { scaleCorners } (groups pass it down); a move or a turn never changes the radius', () => {
  const sh = { kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0 };
  assert.equal(transformShape(sh, M.scale(2, 2)).r, 0.5, 'default: off');
  assert.equal(transformShape(sh, M.scale(2, 2), { scaleCorners: true }).r, 1);
  assert.equal(transformShape(sh, M.rotate(0.4), { scaleCorners: true }).r, 0.5, 'a turn is no scale');
  assert.equal(transformShape(sh, M.translate(3, 4), { scaleCorners: true }).r, 0.5, 'a move is no scale');
  const item = plate();
  assert.equal(transformItem(item, M.scale(2, 2)).shape.r, 0.5);
  assert.equal(transformItem(item, M.scale(2, 2), { scaleCorners: true }).shape.r, 1);
  const g = makeGroup([plate()]);
  assert.equal(transformItem(g, M.scale(3, 3), { scaleCorners: true }).items[0].shape.r, 1.5, 'a group passes it to its children');
  assert.equal(transformItem(g, M.scale(3, 3)).items[0].shape.r, 0.5);
  // a rectangle turned 30 degrees and scaled along its own sides: the same rule
  const turned = { ...sh, rot: Math.PI / 6 };
  const m = M.mul(M.rotate(Math.PI / 6, [5, 3]), M.mul(M.scale(2, 2, [5, 3]), M.rotate(-Math.PI / 6, [5, 3])));
  near(transformShape(turned, m, { scaleCorners: true }).r, 1, 1e-9);
  near(transformShape(turned, m).r, 0.5, 1e-9);
});

test('AT-58: Transform Again remembers the Scale corners choice with the matrix', () => {
  const r = repeatOf('object.transform', { m: [2, 0, 0, 2, 0, 0], scaleStrokes: false, scaleCorners: true });
  assert.equal(r.params.scaleCorners, true);
  assert.equal(r.params.scaleStrokes, false);
  assert.ok(!('scaleCorners' in repeatOf('object.transform', { m: [2, 0, 0, 2, 0, 0] }).params), 'not asked: not kept, the preference decides');
});

test('AT-58: the app passes the preference on - the handle preview and the dialog run the same rule', () => {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  const id = app.run('object.add', { items: [plate()] }).selection.items[0];
  app.setPrefs({ scaleCorners: true });
  app.run('object.transform', { ids: [id], m: M.scale(2, 2, [0, 0]), label: 'Scale' });
  assert.equal(findItem(app.doc, id).item.shape.r, 1);
  assert.equal(app.lastTransform.id, 'object.transform');
});

test('D154 / PREF: stored settings with an old version start Scale corners off too, and a stored choice of true stays', async () => {
  const mk = (stored) => ({ getPrefs: async () => ({ jdvector: stored }) });
  assert.equal((await loadSettings(mk({ prefsVersion: 2, prefs: { scaleCorners: true } }))).prefs.scaleCorners, true);
  assert.equal((await loadSettings(mk({ prefsVersion: 2, prefs: {} }))).prefs.scaleCorners, false);
  assert.equal((await loadSettings(mk({ prefs: { scaleStrokes: true } }))).prefs.scaleCorners, false);
});

// ───────────────────────────── the Direct Selection cursor ─────────────────────────────

test('P8: the Direct Selection cursor is a drawn hollow arrow; a hollow square over a point or handle, a solid one over a path', () => {
  const plain = cursorFor('direct');
  const anchor = cursorFor('direct', 'anchor');
  const path = cursorFor('direct', 'path');
  for (const c of [plain, anchor, path]) assert.ok(c.startsWith('url("data:image/svg+xml;utf8,'), 'a drawn picture, not a CSS fallback');
  assert.equal(new Set([plain, anchor, path]).size, 3, 'three different pictures');
  const svg = (c) => decodeURIComponent(c.match(/utf8,([^"]+)"/)[1]);
  assert.ok(svg(plain).includes('fill="#fff"'), 'the arrow is white inside (hollow)');
  assert.ok(!svg(plain).includes('fill="#111"'), 'and has no solid part without a badge');
  assert.ok((svg(path).match(/fill="#111"/g) || []).length > 0, 'the path badge is a solid square');
  assert.equal((svg(anchor).match(/fill="#111"/g) || []).length, 0, 'the point badge is hollow');
  assert.ok(plain.endsWith(', default'), 'the arrow\'s hot spot is its tip, and "default" stands in if the picture cannot load');
  assert.notEqual(svg(plain), svg(cursorFor('select')), 'not the Selection tool\'s solid arrow');
});

test('P8: the Direct Selection tool uses them: over a point the point badge, over a path the path badge, else the plain arrow', () => {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.setTool('direct');
  const t = app.tool;
  for (const [kind, want] of [['none', cursorFor('direct')], ['anchor', cursorFor('direct', 'anchor')], ['handle', cursorFor('direct', 'anchor')], ['path', cursorFor('direct', 'path')], ['move', cursorFor('direct')], ['marquee', cursorFor('direct')]]) {
    t.cursorKind = kind;
    assert.equal(t.cursor(), want, kind);
  }
});

// ───────────────────────────── Help > Keyboard Shortcuts ─────────────────────────────

test('Help > Keyboard Shortcuts names the wheel, touchpad, Space, double-click and Pen gestures in the dialog\'s own row format', () => {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.catalog = buildCatalog();
  const nav0 = shortcutGroups(app).find((g) => g.title === 'Mouse, touchpad and navigation');
  const penGroup = shortcutGroups(app).find((g) => g.title === 'While drawing with the Pen');
  assert.ok(nav0 && penGroup, 'both groups are there');
  assert.deepEqual(shortcutGroups(app).map((g) => g.title).slice(-2), ['Mouse, touchpad and navigation', 'While drawing with the Pen'], 'the Pen group comes after');
  assert.ok(!nav0.rows.some((r) => /^Pen/.test(r[0])), 'no Pen row left in the navigation group');
  const nav = { rows: [...nav0.rows, ...penGroup.rows] };
  for (const row of nav.rows) {
    assert.equal(row.length, 2, 'name and keys');
    assert.ok(row.every((t) => typeof t === 'string' && t && !/\.$/.test(t)), `no empty cell, no final stop: ${row}`);
    assert.ok(!/n't|'s |'re /.test(row.join(' ')), `no contraction: ${row}`);
  }
  const keys = nav.rows.map((r) => r[1]).join(' | ');
  for (const want of [/Mouse wheel/, /Shift\+wheel/, /Alt\+wheel/, /Ctrl\+wheel/, /swipe/i, /Pinch/i, /Space/, /Double-click the Hand/, /Double-click the Zoom/, /Hold Ctrl/, /Ctrl\+click on empty space/, /Hold Alt/]) {
    assert.ok(want.test(keys), `a row says ${want}`);
  }
  const names = nav.rows.map((r) => r[0]).join(' | ');
  assert.ok(/while drawing|being drawn/i.test(names) && penGroup.rows.length >= 3, 'Space while drawing and the Pen rows are named');
  // F3 is a catalog entry, so it is listed by its menu, not here
  assert.ok(shortcutGroups(app).find((g) => g.title === 'View').rows.some(([n, k]) => n === 'Snapping' && k === 'F3'));
  assert.ok(!keys.includes('F3'));
  assert.equal(new Set(nav.rows.map((r) => r[0])).size, nav.rows.length, 'no row twice');
});
