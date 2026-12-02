// The tool registry (src/app/tools/registry.js), the panel registry (src/app/panels/registry.js) and the icon set (src/app/icons.js):
// what part B plugs into. The strip, the key letters, the status bar hint, the right column and the Window menu are all made from
// these lists, so what they accept and refuse is tested here, in Node (no window needed).
//
// A registry is a module-level list, so the tests that register something do it at the end, under names no real tool uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { registerTool, listTools, getToolDef, instantiateTool, toolTitle, toolTooltip, MAX_HINT } from '../src/app/tools/index.js';
import { HINTS as PEN_HINTS } from '../src/app/tools/pen.js';
import { registerPanel, listPanels, getPanelDef, panelLabel } from '../src/app/panels/index.js';
import { dockHeight, DOCK_MIN, MAIN_MIN, DOCK_SHARE } from '../src/app/panels/panel.js';
import { ICONS, icon, registerIcons, draw } from '../src/app/icons.js';
import { buildCatalog } from '../src/app/catalog/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..', 'src', 'app');
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
const isTitleCase = (text) => text.split(' ').every((w, i) => (i > 0 && SMALL.has(w)) || /^[A-Z0-9]/.test(w));

// ───────────────────────────── tools ─────────────────────────────

test('the tools that ship: Selection first, Hand and Zoom last, under the separator', () => {
  const tools = listTools();
  const ids = tools.map((t) => t.id);
  assert.equal(ids[0], 'select');
  assert.deepEqual(tools.filter((t) => t.order >= 900).map((t) => t.id), ['hand', 'zoom'], 'orders from 900 up are the tools for moving around, drawn under a separator');
  assert.deepEqual(ids.slice(-2), ['hand', 'zoom']);
  const by = (id) => getToolDef(id);
  assert.deepEqual([by('select').order, by('select').key, by('select').title, by('select').icon], [10, 'v', 'Selection', 'select']);
  assert.deepEqual([by('hand').order, by('hand').key, by('hand').title, by('hand').icon], [900, 'h', 'Hand', 'pan']);
  assert.deepEqual([by('zoom').order, by('zoom').key, by('zoom').title, by('zoom').icon], [910, 'z', 'Zoom', 'zoom']);
  for (let i = 1; i < tools.length; i++) assert.ok(tools[i].order >= tools[i - 1].order, 'listTools is in strip order');
});

test('every tool has what the strip, the status bar and the key handler need', () => {
  for (const t of listTools()) {
    assert.ok(isTitleCase(t.title), `${t.id}: title "${t.title}" is Title Case`);
    assert.ok(t.icon in ICONS && t.icon !== 'missing', `${t.id}: the icon "${t.icon}" exists`);
    const hint = typeof t.hint === 'function' ? t.hint.call(t) : t.hint;
    assert.ok(typeof hint === 'string' && hint.length > 10, `${t.id} says what it does in the status bar`);
    assert.ok(/^[A-Z]/.test(hint) && !/[.]$/.test(hint), `${t.id}: the hint starts with a capital and has no full stop at the end`);
    assert.ok(!hint.includes('...'), `${t.id}: the hint uses three dots`);
    assert.ok(hint.length <= MAX_HINT, `${t.id}: the hint is ${hint.length} characters, at most ${MAX_HINT} (JD PDF's longest) so the status bar stays one line`);
    if (t.tip != null) assert.ok(typeof t.tip === 'string' && t.tip.length > 10 && /^[A-Z]/.test(t.tip) && !/[.]$/.test(t.tip), `${t.id}: the tip is words for the tooltip, a capital at the start and no full stop at the end`);
    if (t.key != null) assert.match(String(t.key), /^(shift\+)?.$/i, `${t.id}: one key, or Shift and one key`);
    for (const fn of ['activate', 'deactivate', 'cancel', 'onPointerDown', 'onPointerMove', 'onPointerUp', 'onKeyDown', 'onKeyUp', 'drawOverlay']) {
      if (t[fn] !== undefined) assert.equal(typeof t[fn], 'function', `${t.id}.${fn}`);
    }
  }
});

test('the tooltip of a tool names its key: "Selection (V)"', () => {
  assert.equal(toolTitle(getToolDef('select')), 'Selection (V)');
  assert.equal(toolTitle(getToolDef('hand')), 'Hand (H)');
  assert.equal(toolTitle(getToolDef('zoom')), 'Zoom (Z)');
  assert.equal(toolTitle({ title: 'Eyedropper' }), 'Eyedropper');
  assert.equal(toolTitle({ title: 'Anchor Point', key: 'shift+c' }), 'Anchor Point (Shift+C)');
  assert.equal(toolTitle({ title: 'Anchor Point', key: 'Shift+C' }), 'Anchor Point (Shift+C)');
});

test('the tooltip of a tool button: the name and key, and under them the tip for what the status bar hint has no room for', () => {
  assert.equal(toolTooltip({ title: 'Hand', key: 'h' }), 'Hand (H)', 'a tool without a tip has just its name and key');
  assert.equal(toolTooltip({ title: 'Pen', key: 'p', tip: 'Click the end of a path to carry on' }), 'Pen (P)\nClick the end of a path to carry on');
  assert.equal(toolTooltip({ title: 'Eyedropper', tip: 'The look is the fill and the line' }), 'Eyedropper\nThe look is the fill and the line');
  // the tools that carry more than the hint can hold keep it in the tip
  for (const id of ['select', 'direct', 'pen', 'anchor-point', 'line', 'rect', 'ellipse', 'polygon', 'star', 'eyedropper']) {
    const def = getToolDef(id);
    assert.ok(def.tip, `${id} has a tip`);
    assert.equal(toolTooltip(def), `${toolTitle(def)}\n${def.tip}`);
    assert.equal(toolTooltip(def).split('\n')[0], toolTitle(def), 'the first line of the tooltip is the name and key');
  }
  assert.match(getToolDef('select').tip, /scale/i, 'Selection keeps the scale and turn gestures in its tooltip');
  for (const id of ['pencil', 'scissors', 'hand', 'zoom']) assert.equal(toolTooltip(getToolDef(id)), toolTitle(getToolDef(id)), `${id} has no tip: its tooltip is its name and key`);
});

test('a tool hint is at most as long as JD PDF\'s longest: 91 characters, the pen\'s changing hints too', () => {
  assert.equal(MAX_HINT, 91);
  for (const [name, text] of Object.entries(PEN_HINTS)) {
    assert.ok(text.length <= MAX_HINT, `pen hint "${name}" is ${text.length} characters`);
    assert.ok(/^[A-Z]/.test(text) && !/[.]$/.test(text), `pen hint "${name}": a capital at the start and no full stop at the end`);
  }
  for (const t of listTools()) {
    const hint = typeof t.hint === 'function' ? t.hint.call(t) : t.hint;
    assert.ok(hint.length <= MAX_HINT, `${t.id}: ${hint.length} characters`);
  }
});

test('every workspace gets its own instance of a tool: what one tool remembers, another window\'s does not see', () => {
  const def = getToolDef('zoom');
  const appA = { name: 'A' };
  const appB = { name: 'B' };
  const a = instantiateTool(def, appA);
  const b = instantiateTool(def, appB);
  assert.equal(a.app, appA);
  assert.equal(b.app, appB);
  assert.equal(a.id, 'zoom');
  a.drag = { from: [1, 2] };
  a.out = true; // Alt or Shift is held: a click zooms out
  assert.equal(b.drag, null);
  assert.equal(b.out, false);
  assert.equal(def.drag, null, 'the definition is not changed by an instance');
  assert.equal(a.cursor(), 'zoom-out');
  assert.equal(b.cursor(), 'zoom-in');
  assert.equal(def.app, undefined);
});

test('registerTool refuses what the strip could not show, in words, and registers nothing', () => {
  const before = listTools().length;
  const bad = (def, pattern) => assert.throws(() => registerTool(def), pattern);
  bad(null, /needs an object/);
  bad('select', /needs an object/);
  bad({ title: 'X', icon: 'select' }, /must be lower case words/);
  bad({ id: 'Select', title: 'X', icon: 'select' }, /must be lower case words/);
  bad({ id: '1st', title: 'X', icon: 'select' }, /must be lower case words/);
  bad({ id: 'a b', title: 'X', icon: 'select' }, /must be lower case words/);
  bad({ id: 'zz-x', icon: 'select' }, /needs a title/);
  bad({ id: 'zz-x', title: '', icon: 'select' }, /needs a title/);
  bad({ id: 'zz-x', title: 'X' }, /needs an icon name/);
  bad({ id: 'zz-x', title: 'X', icon: 'select', key: 'ab' }, /key "ab" must be one character/);
  bad({ id: 'zz-x', title: 'X', icon: 'select', key: '' }, /must be one character/);
  bad({ id: 'zz-x', title: 'X', icon: 'select', key: 'shift+ab' }, /must be one character/);
  bad({ id: 'zz-x', title: 'X', icon: 'select', tip: '' }, /tip must be a sentence/);
  bad({ id: 'zz-x', title: 'X', icon: 'select', tip: 42 }, /tip must be a sentence/);
  bad({ id: 'select', title: 'X', icon: 'select' }, /Tool select is already registered/);
  assert.equal(listTools().length, before);
});

test('registerIcons adds icons by name, keeps the ones that exist, ignores what is not a drawing', () => {
  const before = Object.keys(ICONS).length;
  const mine = draw.svg(draw.ci(16, 16, 8, draw.colors.L, draw.colors.K));
  registerIcons({ 'zz-test-icon': mine, select: '<svg/>', 'zz-bad': 42, 'zz-null': null });
  assert.equal(icon('zz-test-icon'), mine);
  assert.notEqual(icon('select'), '<svg/>', 'a name that exists is kept');
  assert.equal(icon('zz-bad'), ICONS.missing);
  assert.equal(icon('zz-null'), ICONS.missing);
  assert.equal(Object.keys(ICONS).length, before + 1);
  registerIcons(null);
  registerIcons(undefined);
  assert.equal(icon('no-such-icon'), ICONS.missing, 'an unknown name gives the dashed square, never nothing');
});

test('registerTool takes a tool with just what it needs: the order defaults to the middle, the strip puts it between Selection and Hand', () => {
  const def = registerTool({ id: 'zz-test-tool', title: 'Test Tool', icon: 'zz-test-icon', key: 'q', hint: 'Does nothing here.' });
  assert.equal(def.order, 500);
  assert.equal(getToolDef('zz-test-tool'), def);
  const ids = listTools().map((t) => t.id);
  assert.ok(ids.indexOf('select') < ids.indexOf('zz-test-tool') && ids.indexOf('zz-test-tool') < ids.indexOf('hand'));
  assert.throws(() => registerTool({ id: 'zz-test-tool', title: 'Again', icon: 'select' }), /already registered/);
  for (const key of ['a', 'Z', '5', '[', ']', '\\', "'", '`', ',', '.', '/', ';', '=', '-', 'shift+m']) {
    assert.doesNotThrow(() => registerTool({ id: `zz-key-${registered++}`, title: 'K', icon: 'select', key }), `key ${key}`);
  }
});
let registered = 0;

// ───────────────────────────── icons ─────────────────────────────

test('every icon is a self-contained 32 by 32 drawing: no ids, no outside references, no scripts', () => {
  for (const [name, svg] of Object.entries(ICONS)) {
    if (name.startsWith('zz-')) continue;
    assert.equal(typeof svg, 'string', name);
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), `${name} is one svg element`);
    assert.ok(svg.includes('viewBox="0 0 32 32"'), `${name} is drawn on the 32 grid`);
    assert.ok(!/\sid=|href=|url\(|<script|<image|<style|on\w+=/i.test(svg), `${name} refers to something outside itself`);
  }
});

test('the glyphs (chevrons, plus, minus, close) take their colour from the text around them, the rest keep their palette', () => {
  for (const name of ['chevron-down', 'chevron-right', 'plus', 'minus', 'close']) assert.ok(ICONS[name].includes('currentColor'), name);
  for (const name of ['select', 'pan', 'zoom', 'group']) assert.ok(!ICONS[name].includes('currentColor'), name);
});

test('every icon name the code writes out in full exists (a typo would show the dashed square)', () => {
  const files = [];
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).forEach((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') && files.push(path.join(dir, d.name))));
  walk(appDir);
  const names = new Map();
  for (const f of files) {
    if (f.endsWith(`${path.sep}icons.js`)) continue;
    const text = readFileSync(f, 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\/)/.test(line)).join('\n'); // not the comments that explain the API
    for (const m of text.matchAll(/\b(?:ico|icon)\(\s*['"]([\w-]+)['"]/g)) names.set(m[1], path.basename(f));
    for (const m of text.matchAll(/\bicon:\s*['"]([\w-]+)['"]/g)) names.set(m[1], path.basename(f));
  }
  assert.ok(names.size >= 8, `found ${[...names.keys()].join(', ')}`);
  for (const [name, file] of names) assert.ok(name in ICONS, `${file} uses the icon "${name}", which does not exist`);
});

// ───────────────────────────── panels ─────────────────────────────

test('the panels that ship: Properties, Align, Layers; Layers is pinned to the bottom and takes the leftover height', () => {
  const ids = listPanels().map((p) => p.id);
  assert.deepEqual(ids.filter((i) => i !== 'info').slice(0, 3), ['properties', 'align', 'layers']); // INFO (pass 2, Q7) stands between Align and Layers
  const by = (id) => getPanelDef(id);
  assert.deepEqual([by('properties').order, by('properties').title, by('properties').dock, by('properties').grow], [10, 'PROPERTIES', 'top', false]);
  assert.deepEqual([by('align').order, by('align').title, by('align').dock, by('align').grow], [20, 'ALIGN', 'top', false]);
  assert.deepEqual([by('layers').order, by('layers').title, by('layers').dock, by('layers').grow], [30, 'LAYERS', 'bottom', true]);
  for (const p of listPanels()) assert.equal(typeof p.build, 'function', p.id);
});

test('panel titles are in capitals, the way the family writes them; the Window menu says them in Title Case', () => {
  for (const p of listPanels()) {
    assert.equal(p.title, p.title.toUpperCase(), p.id);
    assert.ok(isTitleCase(panelLabel(p).replace(/\b([a-z])/g, (m) => m.toUpperCase())), p.id);
  }
  assert.equal(panelLabel({ title: 'PROPERTIES' }), 'Properties');
  assert.equal(panelLabel({ title: 'ALIGN' }), 'Align');
});

test('the panels are in the order of their numbers, and a panel definition cannot be changed afterwards', () => {
  const panels = listPanels();
  for (let i = 1; i < panels.length; i++) assert.ok(panels[i].order >= panels[i - 1].order);
  assert.throws(() => { 'use strict'; getPanelDef('align').title = 'OTHER'; }, TypeError);
});

test('dockHeight: the height of the docked panel (Layers) stays inside what the column can hold, and the scrolling part above keeps its least', () => {
  assert.equal(DOCK_SHARE, 0.3, 'the usual height is 30 % of the column (the CSS says the same number)');
  assert.equal(dockHeight(300, 900), 300, 'a height inside the limits is kept');
  assert.equal(dockHeight(200.4, 900), 200, 'whole pixels');
  assert.equal(dockHeight(40, 900), DOCK_MIN, 'never under 120 px');
  assert.equal(dockHeight(-5, 900), DOCK_MIN);
  assert.equal(dockHeight(5000, 900), 900 - 4 - MAIN_MIN, 'and the scrolling part above keeps its 120 px (and the 4 px splitter)');
  assert.equal(dockHeight(300, 200), DOCK_MIN, 'a column too short for both: the docked panel keeps its least');
  assert.equal(dockHeight(0.3 * 940, 940), 282, '30 % of a 940 px column');
});

test('registerPanel refuses what the column could not show, in words, and registers nothing', () => {
  const before = listPanels().length;
  const build = () => ({ el: null, destroy() {} });
  const bad = (def, pattern) => assert.throws(() => registerPanel(def), pattern);
  bad(null, /needs an object/);
  bad({ title: 'X', build }, /must be lower case words/);
  bad({ id: 'Pathfinder', title: 'PATHFINDER', build }, /must be lower case words/);
  bad({ id: '2nd', title: 'X', build }, /must be lower case words/);
  bad({ id: 'zz-p', build }, /title must be in CAPITALS/);
  bad({ id: 'zz-p', title: '', build }, /title must be in CAPITALS/);
  bad({ id: 'zz-p', title: 'Pathfinder', build }, /title must be in CAPITALS \("Pathfinder"\)/);
  bad({ id: 'zz-p', title: 'PATHFINDER' }, /needs a build\(app\) function/);
  bad({ id: 'zz-p', title: 'PATHFINDER', build: 'x' }, /needs a build\(app\) function/);
  bad({ id: 'zz-p', title: 'PATHFINDER', build, dock: 'left' }, /dock must be 'top' or 'bottom'/);
  bad({ id: 'align', title: 'ALIGN', build }, /Panel align is already registered/);
  assert.equal(listPanels().length, before);
});

test('registerPanel takes a panel with just what it needs; the Window menu gets its entry by itself', () => {
  const build = () => ({ el: null, destroy() {} });
  const def = registerPanel({ id: 'zz-test-panel', title: 'TEST PANEL', build });
  assert.deepEqual([def.order, def.grow, def.dock], [500, false, 'top']);
  assert.ok(Object.isFrozen(def));
  const ids = listPanels().map((p) => p.id);
  assert.ok(ids.indexOf('layers') < ids.indexOf('zz-test-panel'), 'after the panels with a lower number');
  assert.equal(panelLabel(def), 'Test panel');
  const cat = buildCatalog();
  const entry = cat.entries.get('window.panel.zz-test-panel');
  assert.ok(entry, 'a Window entry appears with no change to any menu file');
  assert.equal(entry.label, 'Test panel');
  assert.equal(typeof entry.checked, 'function');
  assert.equal(registerPanel({ id: 'zz-top', title: 'TOP', build, dock: 'top', order: 5 }).order, 5);
  assert.equal(registerPanel({ id: 'zz-bottom', title: 'BOTTOM', build, dock: 'bottom' }).dock, 'bottom');
  assert.equal(listPanels()[0].id, 'zz-top', 'a lower number goes first');
});
