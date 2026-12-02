// Pass 2 integration (P2F): what the five pass-2 agents' work needs where it meets. The origin-shifted artboard (Place, paste in place,
// Document Setup and the export give the same geometry with a ruler origin set), the tool key labels, the plus key, and the tool groups
// of the strip (pure part). The keyboard of the menus, the strip and Enter on a button are e2e/editor-pass2-integration.mjs and
// e2e/editor-pass2-strip.mjs (they need a window).
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { createClipboard } from '../src/app/clipboard.js';
import { placeBytes } from '../src/app/place.js';
import { installOrigin } from '../src/app/guides.js';
import { createDoc } from '../src/core/doc/model.js';
import { exportDXF } from '../src/core/io/dxf-export.js';
import { keyName, normShortcut } from '../src/app/keys.js';
import { toolTitle, toolKeyLabel, toolTooltip, getToolDef, listTools } from '../src/app/tools/index.js';
import { TOOL_GROUPS } from '../src/app/strip.js';

const bytes = (text) => new TextEncoder().encode(text);
const round = (v) => Math.round(v * 1e6) / 1e6;
const box = (b) => b.map(round);

function windowOf({ origin = null, host = null } = {}) {
  const doc = createDoc({ w: 20, h: 12 });
  doc.artboards[0].x = 5;
  doc.artboards[0].y = 3;
  const app = new App({ host, doc });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.clip = createClipboard(app);
  installOrigin(app);
  if (origin) assert.equal(app.run('doc.setOrigin', { origin }).ok, true);
  return app;
}

const SQUARE_DXF = ['  0', 'SECTION', '  2', 'ENTITIES', ...[[0, 0, 3, 0], [3, 0, 3, 3], [3, 3, 0, 3], [0, 3, 0, 0]].flatMap(([a, b, c, d]) => ['  0', 'LINE', '  8', '0', ' 10', a, ' 20', b, ' 11', c, ' 21', d]), '  0', 'ENDSEC', '  0', 'EOF', ''].join('\n');
const BAR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 288 144"><rect x="0" y="0" width="288" height="144" fill="#00f"/></svg>';

// ───────────────────────────── item 6: the origin-shifted artboard ─────────────────────────────

test('item 6: activeArtboard follows the ruler origin, baseArtboard never does', () => {
  const plain = windowOf();
  const moved = windowOf({ origin: [9, 7] });
  assert.equal(plain.activeArtboard(), plain.baseArtboard(), 'no origin: one artboard');
  assert.equal(moved.baseArtboard(), moved.doc.artboards[0]);
  assert.deepEqual([moved.baseArtboard().x, moved.baseArtboard().y], [5, 3]);
  assert.deepEqual([moved.activeArtboard().x, moved.activeArtboard().y], [9, 7], 'what the rulers count from');
  assert.equal(new App({ host: null, doc: createDoc({}) }).baseArtboard().name, 'Artboard 1', 'a window that never installed the origin has baseArtboard too');
});

test('item 6: Place of a DXF lands on the artboard corner, the same with the ruler origin moved', async () => {
  const a = windowOf();
  const b = windowOf({ origin: [9, 7] });
  for (const app of [a, b]) {
    assert.equal(await placeBytes(app, bytes(SQUARE_DXF), { name: 'part.dxf', askUnits: async () => 'in' }), true);
  }
  assert.deepEqual(box(a.selectionBounds()), [5, 3, 8, 6], 'the DXF (0, 0) is the artboard corner');
  assert.deepEqual(box(b.selectionBounds()), box(a.selectionBounds()), 'the origin does not move it');
});

test('item 6: Place of an SVG goes to the middle of the window, the same with the ruler origin moved', async () => {
  const a = windowOf();
  const b = windowOf({ origin: [9, 7] });
  for (const app of [a, b]) assert.equal(await placeBytes(app, bytes(BAR_SVG), { name: 'bar.svg' }), true);
  assert.deepEqual(box(b.selectionBounds()), box(a.selectionBounds()));
});

test('item 6: paste in place of a foreign SVG puts its top-left corner on the artboard top-left, the same with the ruler origin moved', async () => {
  const results = [];
  for (const origin of [null, [9, 7]]) {
    const host = { clip: '', async clipboardWrite({ text }) { this.clip = text; return true; }, async clipboardRead() { return { text: this.clip, svg: null }; } };
    const app = windowOf({ origin, host });
    host.clip = BAR_SVG;
    assert.equal(await app.clip.paste({ inPlace: true }), true);
    results.push(box(app.selectionBounds()));
  }
  assert.deepEqual(results[1], results[0]);
  assert.deepEqual(results[0], [5, 13, 9, 15], 'a 4 x 2 inch drawing, its top edge on the artboard top (3 + 12 = 15)');
});

test('item 6: the DXF export is the same with the ruler origin moved (the origin is a ruler setting, never geometry)', () => {
  const a = windowOf();
  const b = windowOf({ origin: [9, 7] });
  for (const app of [a, b]) {
    app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 7, cy: 5, w: 4, h: 2, r: 0, rot: 0 } }] });
  }
  assert.equal(exportDXF(b.doc).text, exportDXF(a.doc).text);
});

// ───────────────────────────── item 7: the key labels ─────────────────────────────

test('item 7: toolTitle uses keyLabel, so Add Anchor Point reads (+) and Delete Anchor Point (-)', () => {
  assert.equal(toolTitle(getToolDef('add-anchor')), 'Add Anchor Point (+)');
  assert.equal(toolTitle(getToolDef('delete-anchor')), 'Delete Anchor Point (-)');
  assert.equal(toolTooltip(getToolDef('add-anchor')).split('\n')[0], 'Add Anchor Point (+)');
  assert.equal(toolTitle({ title: 'X', key: '=', keyLabel: '+' }), 'X (+)');
  assert.equal(toolTitle({ title: 'Anchor Point', key: 'shift+c' }), 'Anchor Point (Shift+C)');
  assert.equal(toolKeyLabel({ title: 'Eyedropper' }), '', 'no key, no label');
  assert.equal(toolTitle({ title: 'Eyedropper' }), 'Eyedropper');
  assert.equal(toolKeyLabel(getToolDef('select')), 'V');
});

test('item 7: the plus key is one name however it arrives: "+", or "=" with Shift (Playwright and some keyboards)', () => {
  const ev = (o) => ({ key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...o });
  assert.equal(keyName(ev({ key: '+', code: 'Equal', shiftKey: true })), '=', 'a real +');
  assert.equal(keyName(ev({ key: '=', code: 'Equal', shiftKey: true })), '=', 'Shift and the = key');
  assert.equal(keyName(ev({ key: '=', code: 'Equal' })), '=', 'the = key');
  assert.equal(keyName(ev({ key: '+', code: 'NumpadAdd' })), '=');
  assert.equal(keyName(ev({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true })), 'ctrl+=', 'Ctrl++ (zoom in) still reads the same');
  assert.equal(keyName(ev({ key: '=', code: 'Equal', ctrlKey: true, shiftKey: true })), 'ctrl+=');
  assert.equal(keyName(ev({ key: '-', code: 'Minus' })), '-');
  assert.equal(normShortcut('Ctrl++'), 'ctrl+=');
  assert.equal(keyName(ev({ key: 'c', code: 'KeyC', shiftKey: true })), 'shift+c', 'other Shift keys are untouched');
});

// ───────────────────────────── item 1: the groups ─────────────────────────────

test('item 1: TOOL_GROUPS names only registered tools, none twice, and covers every tool', () => {
  const ids = listTools().map((t) => t.id);
  const named = TOOL_GROUPS.flat();
  assert.equal(new Set(named).size, named.length, 'a tool is in one group only');
  for (const id of named) assert.ok(ids.includes(id), `${id} is registered`);
  for (const id of ids) assert.ok(named.includes(id), `${id} is in a group (a tool of its own has a one-tool group)`);
  assert.equal(TOOL_GROUPS.length, 13);
  assert.deepEqual(TOOL_GROUPS.filter((g) => g.length > 1).map((g) => g[0]), ['direct', 'pen', 'rect', 'rotate', 'scale', 'eyedropper']);
});
