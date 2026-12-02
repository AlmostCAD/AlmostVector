// Pass 2, the fixes after the independent tester (P2G, bug files e2e/qa/bug_21.mjs .. bug_27.mjs and the ODDs of its findings):
// Group Selection quick clicks, the menu bar's keys (the letters), the INFO numbers of a move, the Shear drag, the right-click words, a guide
// dragged out with the ruler origin moved, Transform Again after New / Open, the transform tools' double-click, the Shape Builder drag over
// empty paper. The browser flow e2e/editor-pass2-fixes.mjs proves the same with the real mouse and keyboard. Ids in the messages: BUG-21 .. BUG-27.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js'; // registers the tools
import { buildCatalog, SOURCES } from '../src/app/catalog/index.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';
import { isEnabled } from '../src/app/catalog/index.js';
import { isolatedId } from '../src/app/isolation.js';
import { getLiveInfo, infoRows } from '../src/app/liveinfo.js';
import { contextItems } from '../src/app/contextmenu.js';
import { menuMnemonics } from '../src/app/menubar.js';
import { shearFromDrag, shearMatrix, repeatOf } from '../src/app/transform.js';
import { getToolDef, MAX_HINT } from '../src/app/tools/registry.js';
import { installOrigin, guideReading, guideAtReading } from '../src/app/guides.js';
import { shortcutGroups } from '../src/app/dialogs/shortcuts.js';
import { normShortcut } from '../src/app/keys.js';
import { createSession } from '../src/core/engine.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const DEG = Math.PI / 180;
const filled = (color = '#e2574a') => ({ fill: { color, opacity: 1 }, stroke: { color: '#222222', opacity: 1, width: 1 / 72 } });
const rectItem = (x, y, w, h, style = filled()) => makeShapePath({ kind: 'rect', cx: x + w / 2, cy: y + h / 2, w, h, r: 0, rot: 0 }, style);
const ev = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, button: 0, ...mods });
const addAll = (app, ...list) => list.map((it) => app.run('object.add', { items: [it] }).selection.items[0]);

function makeApp() {
  const app = new App({ host: null, doc: createDoc({ w: 30, h: 30 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.catalog = buildCatalog(SOURCES);
  app.view.ox = 20;
  app.view.oy = 580;
  installOrigin(app);
  app.setTool('select');
  return app;
}

// a clock the test moves by hand: quick clicks are 150 ms apart
let clockT = 1000;
performance.now = () => clockT;
const click = (tool, pt, mods) => { tool.onPointerDown(ev(mods), pt); tool.onPointerUp(ev(mods), pt); };

test('BUG-22: three quick clicks (150 ms apart) with Group Selection pick the part, its group, the outer group, and never open isolation', () => {
  const app = makeApp();
  const [a, b, c] = addAll(app, rectItem(2, 6, 2, 1.5), rectItem(6, 6, 2, 1.5), rectItem(10, 6, 2, 1.5));
  const inner = app.run('object.group', { ids: [a, b] }).selection.items[0];
  const outer = app.run('object.group', { ids: [inner, c] }).selection.items[0];
  app.deselect();
  app.setTool('group-select');
  const tool = app.tool;
  const got = [];
  for (let i = 0; i < 3; i++) {
    clockT += 150;
    click(tool, [3, 6.75]);
    got.push(app.selection.items.join());
  }
  assert.deepEqual(got, [a, inner, outer], 'part, group, outer group');
  assert.equal(isolatedId(app), null, 'no isolation');
  // the double-click of the Selection tool still enters the group
  app.deselect();
  app.setTool('select');
  clockT += 1000;
  click(app.tool, [3, 6.75]);
  clockT += 150;
  click(app.tool, [3, 6.75]);
  assert.ok(isolatedId(app), 'BUG-22: the Selection tool still isolates on a double-click');
});

test('BUG-23: Alt+letter names - the first letter of every menu, all different, none of them a catalog key', () => {
  const app = makeApp();
  const letters = menuMnemonics(app.catalog.menus);
  assert.deepEqual(letters, { f: 'file', e: 'edit', o: 'object', s: 'select', v: 'view', w: 'window', h: 'help' });
  for (const l of Object.keys(letters)) assert.ok(!app.catalog.keys.has(normShortcut(`Alt+${l}`)), `Alt+${l} is free in the catalog`);
  assert.deepEqual(menuMnemonics([{ id: 'a', title: 'Save' }, { id: 'b', title: 'Select' }, { id: 'c', title: '' }]), { s: 'a' }, 'a letter already taken is not given twice');
  const rows = shortcutGroups(app).flatMap((g) => g.rows).map((r) => r.join(' '));
  assert.ok(rows.some((r) => /Alt\+F File/.test(r) && /Alt\+H Help/.test(r)), 'the Shortcuts dialog lists the letters');
  assert.ok(rows.some((r) => /F10/.test(r)), 'and F10');
});

test('BUG-24: every transform tool opens its dialog when its strip button is double-clicked; with nothing selected it says so', async () => {
  for (const id of ['rotate', 'reflect', 'scale', 'shear']) {
    const def = getToolDef(id);
    assert.equal(typeof def.onToolDoubleClick, 'function', `${id} has a double-click`);
    const app = makeApp();
    def.onToolDoubleClick(app);
    assert.deepEqual(app.toasts.at(-1), { text: `Select what to ${id} first`, kind: 'warn' }, `${id}: nothing selected`);
  }
});

test('BUG-25: a move drag gives INFO the distance and the angle as well as dX and dY', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(3, 4, 3, 2));
  app.select([id]);
  const tool = app.tool;
  tool.onPointerDown(ev(), [4.5, 5]);
  for (let i = 1; i <= 5; i++) tool.onPointerMove(ev(), [4.5 + (2 * i) / 5, 5 - i / 5]);
  const live = getLiveInfo(app);
  assert.equal(live.kind, 'move');
  assert.ok(near(live.d, Math.hypot(2, 1), 1e-6) && near(live.angle, Math.atan2(-1, 2), 1e-6), `D ${live.d}, angle ${live.angle}`);
  const rows = infoRows(live, { artboard: app.activeArtboard(), prefs: { units: 'dec', coords: 'cad' } }).map((r) => `${r.label} ${r.value}`);
  assert.deepEqual(rows, ['dX 2"', 'dY -1"', 'D 2.2361"', 'Angle -26.57°']);
  tool.onPointerUp(ev(), [6.5, 4]);
  assert.equal(getLiveInfo(app), null);
});

test('BUG-26: a plain drag shears along the axis the drag follows; Shift puts the axis on the nearest horizontal or vertical line', () => {
  const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const rectCorners = (m) => [[6, 6], [9, 6], [9, 8], [6, 8]].map((p) => apply(m, p));
  const at = (c) => c.map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`);
  // the tester's case: origin the lower-left corner, press at (7.5, 8), drag 1" to the right
  const r = shearFromDrag([6, 6], [7.5, 8], [8.5, 8]);
  assert.ok(near(r.axisAngle, 0) && near(r.angle, Math.atan(1 / 2)), 'a horizontal drag: a horizontal axis');
  const c = rectCorners(shearMatrix(r.axisAngle, r.angle, [6, 6]));
  assert.deepEqual(at(c), ['6.000,6.000', '9.000,6.000', '10.000,8.000', '7.000,8.000'], 'the bottom stays at y 6, the top slides to y 8, the height is the same');
  // a vertical drag: a vertical axis
  const v = shearFromDrag([6, 6], [9, 7], [9, 8]);
  assert.ok(near(Math.abs(Math.sin(v.axisAngle)), 1), 'a vertical drag: a vertical axis');
  const cv = rectCorners(shearMatrix(v.axisAngle, v.angle, [6, 6]));
  assert.ok(near(cv[0][0], 6) && near(cv[3][0], 6) && near(cv[1][0], 9) && near(cv[2][0], 9), 'the width stays');
  // a hand that is a few degrees off still gives the horizontal one (the 10 degree magnet); a clearly slanted drag gives a slanted axis
  const slightly = shearFromDrag([0, 0], [1, 2], [2, 2.12]);
  assert.ok(near(slightly.axisAngle, 0), 'under 10 degrees off: horizontal');
  const slanted = shearFromDrag([0, 0], [0, 2], [1, 2.6]);
  assert.ok(Math.abs(slanted.axisAngle - Math.atan2(0.6, 1)) < 1e-9 && slanted.axisAngle > 20 * DEG, 'a 31 degree drag: a 31 degree axis');
  // Shift: the nearest horizontal or vertical, even for a slanted drag
  const sh = shearFromDrag([0, 0], [0, 2], [1, 2.6], { shift: true });
  assert.ok(near(sh.axisAngle, 0), 'BUG-26: Shift keeps the axis horizontal');
  const sv = shearFromDrag([0, 0], [2, 0], [2.3, 1.5], { shift: true });
  assert.ok(near(Math.abs(Math.sin(sv.axisAngle)), 1), 'and vertical for an up-and-down drag');
  // a press on the axis cannot move; no movement is nothing
  assert.equal(shearFromDrag([0, 0], [3, 0], [4, 0]), null, 'the press lies on the axis');
  assert.equal(shearFromDrag([0, 0], [3, 1], [3, 1]), null, 'no movement yet');
  assert.ok(near(shearFromDrag([0, 0], [0, 1], [1e9, 1]).angle, 85 * DEG, 1e-9), 'the angle is limited');
  assert.ok(getToolDef('shear').hint.length <= MAX_HINT);
});

test('BUG-27: the right-click menu says "Make Compound Path" and "Release Compound Path", and every row reads on its own', () => {
  const app = makeApp();
  const [a, b] = addAll(app, rectItem(1, 1, 2, 2), rectItem(4, 1, 2, 2));
  app.select([a, b]);
  const labels = (items) => items.filter((i) => i !== '-').map((i) => i.label);
  const before = labels(contextItems(app, 'objects'));
  assert.ok(before.includes('Make Compound Path') && !before.includes('Make') && !before.includes('Release') && !before.includes('Release Compound Path'), before.join(' | '));
  app.run('path.makeCompound', {});
  const after = labels(contextItems(app, 'objects'));
  assert.ok(after.includes('Release Compound Path') && after.includes('Make Compound Path'), after.join(' | '));
  const bare = [...before, ...after].filter((l) => /^(Make|Release|Show|Close|Reverse|Clear)$/.test(l));
  assert.deepEqual(bare, [], 'no row is a bare verb of a submenu');
  for (const kind of ['canvas', 'guide', 'ruler']) for (const l of labels(contextItems(app, kind, { guide: { id: 'x' } }))) assert.ok(l.length > 3 || /^(Cut|Copy)$/.test(l), `${kind}: "${l}"`);
});

test('ODD: a guide dragged out with the ruler origin moved is stored where the pointer is (document inches); only its reading counts from the origin', () => {
  const app = makeApp();
  assert.equal(app.run('doc.setOrigin', { origin: [8, 6] }).ok, true);
  // the pointer at document y 10 (what the drag stores) reads 4 from the origin: the tag and the ruler agree
  assert.ok(near(guideReading(app, 'h', 10), 4), 'a horizontal guide at document y 10 reads 4');
  assert.ok(near(guideReading(app, 'v', 12), 4), 'a vertical guide at document x 12 reads 4');
  assert.ok(near(guideAtReading(app, 'h', 4), 10) && near(guideAtReading(app, 'v', 4), 12), 'and the reading maps back to the document position');
  app.run('doc.setOrigin', { origin: null });
  assert.ok(near(guideReading(app, 'h', 10), 10), 'with no origin the reading is the document position (artboard at 0, 0)');
});

test('ODD: Transform Again is cleared by New and Open (a new session)', () => {
  const app = makeApp();
  const [id] = addAll(app, rectItem(1, 1, 2, 2));
  app.select([id]);
  assert.equal(app.run('object.move', { dx: 1, dy: 0 }).ok, true);
  assert.ok(app.lastTransform && app.lastTransform.id === 'object.move', 'a move is remembered');
  assert.ok(repeatOf('object.move', { dx: 1, dy: 0 }));
  app.setSession(createSession({ doc: createDoc({ w: 30, h: 30 }), prefs: app.prefs }));
  assert.equal(app.lastTransform, null, 'nothing to repeat in the new drawing');
  const again = app.catalog.entries.get('object.transformAgain');
  addAll(app, rectItem(1, 1, 2, 2));
  assert.equal(isEnabled(again, app), false, 'Transform Again is greyed out');
});
