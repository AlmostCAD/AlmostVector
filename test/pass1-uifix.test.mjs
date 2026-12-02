// Pass 1, UI fixes (agent I): the Pen's cursor badges live in cursors.js, the Pen's hints write modifiers like the shape tools, the Pen
// tip is short, the five shape tips share one form, Zoom to Selection has an icon, the AVERAGE choices and refusal use one wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDoc, makePath } from '../src/core/doc/model.js';
import { createSession } from '../src/core/engine.js';
import { App } from '../src/app/app.js';
import '../src/app/tools/index.js';
import { buildCatalog } from '../src/app/catalog/index.js';
import { cursorFor } from '../src/app/cursors.js';
import { HINTS, penCursor } from '../src/app/tools/pen.js';
import { getToolDef as getTool } from '../src/app/tools/registry.js';
import { MAX_HINT } from '../src/app/tools/registry.js';
import { ICONS } from '../src/app/icons.js';
import { openAverage } from '../src/app/dialogs/average.js';

const decode = (css) => decodeURIComponent(css.match(/utf8,([^"]+)"/)[1]);

test('UI-1: the Pen badges new, convert and connect come out of cursorFor like add, del, close and cont', () => {
  const seen = new Set();
  for (const b of [null, 'add', 'del', 'close', 'cont', 'new', 'convert', 'connect']) {
    const css = cursorFor('pen', b);
    assert.match(css, /^url\("data:image\/svg\+xml;utf8,/, `${b}: a picture`);
    assert.ok(css.endsWith(' 4 28, crosshair'), `${b}: the nib is the hot spot`);
    assert.ok(!seen.has(css), `${b}: its own picture`);
    seen.add(css);
    assert.equal(penCursor(b), css, `${b}: the Pen's cursor is the one from cursors.js`);
  }
  for (const b of ['new', 'convert', 'connect']) {
    const svg = decode(cursorFor('pen', b));
    assert.ok(svg.includes('stroke="#fff"') && svg.includes('stroke="#111"'), `${b}: the halo under the dark line, the cursors.js colors`);
  }
});

test('UI-1: pen.js holds no color literal and no cursor art of its own', () => {
  const src = readFileSync(new URL('../src/app/tools/pen.js', import.meta.url), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(src), 'no color literal');
  assert.ok(!/BADGE_ART|data:image|<svg/.test(src), 'no cursor art');
});

test('UI-2: the Pen hints write modifiers as the Line tool does, "(Shift in 45° steps, Alt breaks ..., Ctrl grabs points)", at most 91 characters, no final stop', () => {
  for (const [name, text] of Object.entries(HINTS)) {
    assert.ok(text.length <= MAX_HINT, `${name} is ${text.length} characters`);
    assert.ok(!/[.!]$/.test(text), `${name} ends with a stop`);
    assert.ok(!/(Alt|Shift|Ctrl):/.test(text), `${name} writes a modifier with a colon: ${text}`);
    for (const m of text.matchAll(/\(([^)]*)\)/g)) {
      for (const part of m[1].split(', ')) assert.match(part, /^(Shift in 45° steps|Alt (breaks|converts)|Ctrl grabs points)/, `${name}: "${part}"`);
    }
  }
  for (const name of ['idle', 'drawing', 'placing', 'close', 'connect', 'cont', 'insert', 'del', 'last', 'lastCorner']) assert.match(HINTS[name], /\((Shift|Alt|Ctrl) [^)]*\)$/, `${name} ends in its modifiers`);
  assert.equal(HINTS.drawing, 'Click for a corner, drag for a curve (Shift in 45° steps, Alt breaks, Ctrl grabs points)');
});

test('UI-2: the Pen convert hint and the Anchor Point tool hint name the same gesture the same way', () => {
  assert.equal(HINTS.convert, getTool('anchor-point').hint);
  assert.ok(HINTS.convert.endsWith('drag from a point to make it smooth'));
});

test('UI-3: the Pen tip is about 200 characters or fewer, and the keys are in Help > Keyboard Shortcuts', () => {
  const tip = getTool('pen').tip;
  assert.ok(tip.length <= 205, `${tip.length} characters`);
  assert.ok(!/Keyboard Shortcuts/.test(tip), 'no other tip points to a menu');
});

test('UI-4: the five shape tools write their tip as "While dragging: ..." (colon)', () => {
  for (const id of ['rect', 'ellipse', 'polygon', 'star', 'line']) {
    const tip = getTool(id).tip;
    assert.ok(tip.includes('While dragging: '), `${id}: ${tip}`);
    assert.ok(!/While dragging,/.test(tip), `${id} has the comma form`);
    assert.ok(tip.length >= 30 && tip.length <= 205, `${id}: ${tip.length} characters`);
  }
});

test('UI-5: View > Zoom to Selection has the zoom-selection icon, drawn like fit-page and fit-all', () => {
  const entry = buildCatalog().entries.get('view.zoomSelection');
  assert.equal(entry.icon, 'zoom-selection');
  const mine = ICONS['zoom-selection'], page = ICONS['fit-page'], all = ICONS['fit-all'];
  assert.ok(mine && mine !== ICONS.missing);
  const open = (s) => s.match(/^<svg[^>]*>/)[0];
  assert.equal(open(mine), open(page), 'same viewBox and stroke rules');
  assert.equal(open(mine), open(all));
  const corners = 'M3,10V3H10M22,3H29V10M29,22V29H22M10,29H3V22';
  for (const s of [mine, page, all]) assert.ok(s.includes(`d="${corners}"`) && s.includes('stroke-width="2.4"'), 'the same four corner marks');
  for (const e of buildCatalog().entries.values()) if (e.id.startsWith('view.zoom') || e.id.startsWith('view.fit') || e.id === 'view.actual') assert.ok(e.icon, `${e.id} has an icon`);
});

test('UI-7: the AVERAGE refusal toast says what the command says', () => {
  const s = createSession({ doc: createDoc({ w: 10, h: 10 }) });
  const id = s.execute('object.add', { items: [makePath([{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [1, 1] }] }], { fill: null, stroke: { color: '#000000', width: 0.01 } })] }).selection.items[0];
  const refusal = s.execute('path.average', { anchors: { [id]: [[0, 0]] } }).error;
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  const toasts = [];
  app.toast = (text, kind) => toasts.push({ text, kind });
  return openAverage(app).then((opened) => {
    assert.equal(opened, false);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].text, refusal, 'one wording');
    assert.equal(refusal, 'Select two or more points to average');
  });
});

test('UI-7: the AVERAGE radios name the result like the Reflect axes do (source check; e2e/editor-pass1-paths.mjs reads the dialog)', () => {
  const src = readFileSync(new URL('../src/app/dialogs/average.js', import.meta.url), 'utf8');
  for (const w of ['Horizontal (the points line up at one height)', 'Vertical (the points line up one above the other)', 'Both (the points meet in one spot)']) assert.ok(src.includes(`'${w}'`), w);
  assert.ok(!/same height|same left-right|one point\)/.test(src.replace(/ \*.*\n/g, '')), 'the old words are gone');
});
