// src/app/format.js: the words and numbers the program shows (status bar, panels, dialogs). Units display: the four length units
// and the two coordinate styles must give the same place in every unit, and the pointer readout must not show digits the screen
// cannot tell apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtLen, fmtCoord, fmtPointer, fmtWeight, fmtAngle, itemLabel, selectionSummary, baseName, stripJdv, listWords, noStop, errorText } from '../src/app/format.js';
import { createSession } from '../src/core/engine.js';
import { createDoc, makeShapePath, makePath, makeGroup } from '../src/core/doc/model.js';
import { near } from './helpers.mjs';

const AB = { id: 'ab1', name: 'Artboard 1', x: 0, y: 0, w: 11, h: 8.5 };
const prefs = (units, coords = 'cad') => ({ units, coords });

test('lengths in each unit: fractions, decimals, millimeters, points', () => {
  assert.equal(fmtLen(3.125, prefs('frac')), '3 1/8"');
  assert.equal(fmtLen(0.5, prefs('frac')), '1/2"');
  assert.equal(fmtLen(3, prefs('frac')), '3"');
  assert.equal(fmtLen(0, prefs('frac')), '0"');
  assert.equal(fmtLen(-1.25, prefs('frac')), '-1 1/4"');
  assert.equal(fmtLen(3.125, prefs('dec')), '3.125"');
  assert.equal(fmtLen(10.06, prefs('dec')), '10.06"', 'decimals drop their trailing zeros');
  assert.equal(fmtLen(3.125, prefs('mm')), '79.375 mm');
  assert.equal(fmtLen(3.125, prefs('pt')), '225 pt');
  assert.equal(fmtLen(1, prefs('mm')), '25.4 mm');
  assert.equal(fmtLen(1 / 72, prefs('pt')), '1 pt');
});

test('a length that is not a sixty-fourth falls back to decimals (so nothing is rounded without saying)', () => {
  assert.equal(fmtLen(0.3, prefs('frac')), '0.3"');
  assert.equal(fmtLen(10.06, prefs('frac')), '10.06"', 'not 10.0600"');
  assert.equal(fmtLen(1 / 3, prefs('frac')), '0.3333"');
  assert.equal(fmtLen(5 / 64, prefs('frac')), '5/64"');
});

test('without preferences the shop default is used: fractions of an inch', () => {
  assert.equal(fmtLen(2.5, undefined), '2 1/2"');
  assert.equal(fmtLen(2.5, {}), '2 1/2"');
});

test('coordinates: from the artboard\'s bottom-left corner with Y up (cad), or from its top-left corner with Y down', () => {
  const pt = [3.140625, 2.5];
  assert.deepEqual(fmtCoord(pt, AB, prefs('frac', 'cad')), ['3 9/64"', '2 1/2"']);
  assert.deepEqual(fmtCoord(pt, AB, prefs('frac', 'down')), ['3 9/64"', '6"'], '8 1/2" high artboard: 2 1/2" up from the bottom is 6" down from the top');
  assert.deepEqual(fmtCoord(pt, AB, prefs('dec', 'cad')), ['3.1406"', '2.5"']);
  assert.deepEqual(fmtCoord(pt, AB, prefs('mm', 'cad')), ['79.7719 mm', '63.5 mm']);
  assert.deepEqual(fmtCoord(pt, AB, prefs('mm', 'down')), ['79.7719 mm', '152.4 mm']);
  assert.deepEqual(fmtCoord(pt, AB, prefs('pt', 'cad')), ['226.125 pt', '180 pt']);
  assert.deepEqual(fmtCoord(pt, AB, prefs('pt', 'down')), ['226.125 pt', '432 pt']);
});

test('coordinates count from the artboard, wherever it sits on the pasteboard', () => {
  const ab = { ...AB, x: 20, y: -4 };
  assert.deepEqual(fmtCoord([23, -1], ab, prefs('frac', 'cad')), ['3"', '3"']);
  assert.deepEqual(fmtCoord([23, -1], ab, prefs('frac', 'down')), ['3"', '5 1/2"']);
});

test('every unit shows the same place: the readout in mm, pt and inches agree', () => {
  const pt = [4.75, 3.25];
  const [xin] = fmtCoord(pt, AB, prefs('dec'));
  const [xmm] = fmtCoord(pt, AB, prefs('mm'));
  const [xpt] = fmtCoord(pt, AB, prefs('pt'));
  near(parseFloat(xin) * 25.4, parseFloat(xmm), 1e-9);
  near(parseFloat(xin) * 72, parseFloat(xpt), 1e-9);
});

test('pointer readout in fractions: rounded to 1/64 in until a screen pixel is finer than 1/256 in, then decimals', () => {
  const p = [2.0123456, 3.987654];
  for (const zoom of [0.03, 0.25, 1, 2, 3.5]) assert.deepEqual(fmtPointer(p, AB, prefs('frac'), zoom), ['2 1/64"', '3 63/64"'], `at ${zoom * 100}%`);
  assert.deepEqual(fmtPointer(p, AB, prefs('frac'), 4), ['2.0123"', '3.9877"']);
  assert.deepEqual(fmtPointer(p, AB, prefs('frac'), 10), ['2.0123"', '3.9877"']);
  assert.deepEqual(fmtPointer(p, AB, prefs('frac'), 64), ['2.01235"', '3.98765"'], 'a digit more per tenfold zoom');
});

test('pointer readout in decimals, millimetres and points: as many digits as the zoom can tell apart', () => {
  const p = [2.0123456, 3.987654];
  assert.deepEqual(fmtPointer(p, AB, prefs('dec'), 1), ['2.0123"', '3.9877"']);
  assert.deepEqual(fmtPointer(p, AB, prefs('dec'), 64), ['2.01235"', '3.98765"']);
  assert.deepEqual(fmtPointer(p, AB, prefs('mm'), 0.25), ['51.1 mm', '101.3 mm']);
  assert.deepEqual(fmtPointer(p, AB, prefs('mm'), 1), ['51.11 mm', '101.29 mm']);
  assert.deepEqual(fmtPointer(p, AB, prefs('mm'), 10), ['51.114 mm', '101.286 mm']);
  assert.deepEqual(fmtPointer(p, AB, prefs('pt'), 1), ['144.9 pt', '287.1 pt']);
  assert.deepEqual(fmtPointer(p, AB, prefs('pt'), 2), ['144.89 pt', '287.11 pt']);
});

test('pointer readout follows the coordinate style, and never prints a long tail of digits', () => {
  const p = [1.3333333333, 2.6666666667];
  assert.deepEqual(fmtPointer(p, AB, prefs('frac', 'down'), 1), ['1 21/64"', '5 53/64"']);
  for (const units of ['frac', 'dec', 'mm', 'pt']) {
    for (const zoom of [0.03, 0.5, 1, 8, 64]) {
      for (const text of fmtPointer(p, AB, prefs(units), zoom)) assert.ok(text.length <= 14, `${units} at ${zoom}: "${text}"`);
    }
  }
});

test('stroke weight in points, angle in degrees', () => {
  assert.equal(fmtWeight(1 / 72), '1 pt');
  assert.equal(fmtWeight(0.25 / 72), '0.25 pt');
  assert.equal(fmtWeight(0), '0 pt');
  assert.equal(fmtAngle(Math.PI / 2), '90°');
  assert.equal(fmtAngle(-Math.PI / 4), '-45°');
  assert.equal(fmtAngle(0.123456), '7.07°');
});

test('baseName and stripJdv: the file name without its folder, and without .jdv', () => {
  assert.equal(baseName('C:\\Jobs\\bracket.jdv'), 'bracket.jdv');
  assert.equal(baseName('/home/me/bracket.jdv'), 'bracket.jdv');
  assert.equal(baseName('bracket.jdv'), 'bracket.jdv');
  assert.equal(baseName(null), '');
  assert.equal(stripJdv('bracket.jdv'), 'bracket');
  assert.equal(stripJdv('Bracket.JDV'), 'Bracket');
  assert.equal(stripJdv('drawing.svg'), 'drawing.svg', 'only a .jdv ending is taken off');
  assert.equal(stripJdv('a.jdv.jdv'), 'a.jdv');
  assert.equal(stripJdv(undefined), '');
});

test('listWords: up to three words, then "and N more"', () => {
  assert.equal(listWords(['.jdv']), '.jdv');
  assert.equal(listWords(['.jdv', '.svg']), '.jdv, .svg');
  assert.equal(listWords(['.jdv', '.svg', '.dxf']), '.jdv, .svg, .dxf');
  assert.equal(listWords(['a', 'b', 'c', 'd', 'e']), 'a, b, c and 2 more');
  assert.equal(listWords([]), '');
});

// ───────────── what an object is called, what a selection says ─────────────

const style = { fill: { color: '#cc0000' }, stroke: null };
const rect = (x, extra = {}) => ({ ...makeShapePath({ kind: 'rect', cx: x + 1, cy: 1, w: 2, h: 2, r: 0, rot: 0 }, style), ...extra });
const line = (extra = {}) => ({ ...makePath([{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [2, 0] }] }], style), ...extra });

test('itemLabel: its own name, else what it is', () => {
  assert.equal(itemLabel({ ...rect(0), name: 'Plate' }), 'Plate');
  assert.equal(itemLabel(rect(0)), 'Rectangle');
  assert.equal(itemLabel(makeShapePath({ kind: 'ellipse', cx: 1, cy: 1, rx: 1, ry: 1, rot: 0 }, style)), 'Ellipse');
  assert.equal(itemLabel(line()), 'Path');
  assert.equal(itemLabel(makePath([{ closed: true, start: [0, 0], segs: [{ k: 'L', p: [1, 0] }, { k: 'L', p: [1, 1] }] }, { closed: true, start: [3, 3], segs: [{ k: 'L', p: [4, 3] }, { k: 'L', p: [4, 4] }] }], style)), 'Compound path');
  assert.equal(itemLabel(makeGroup([])), 'Group');
  assert.equal(itemLabel({ ...makeGroup([]), name: 'Bolts' }), 'Bolts');
});

test('selectionSummary: "Nothing selected", paths, groups, objects, anchors', () => {
  const s = createSession({ doc: createDoc({ w: 20, h: 20 }) });
  const a = s.execute('object.add', { items: [rect(0)] }).selection.items[0];
  const b = s.execute('object.add', { items: [rect(4)] }).selection.items[0];
  const c = s.execute('object.add', { items: [rect(8)] }).selection.items[0];
  assert.equal(selectionSummary(s.doc, { items: [], anchors: {} }), 'Nothing selected');
  assert.equal(selectionSummary(s.doc, undefined), 'Nothing selected');
  assert.equal(selectionSummary(s.doc, { items: [a] }), '1 path');
  assert.equal(selectionSummary(s.doc, { items: [a, b] }), '2 paths');
  s.setSelection({ items: [b, c] });
  assert.equal(s.execute('object.group', {}).ok, true);
  const group = s.selection.items[0];
  assert.equal(selectionSummary(s.doc, { items: [group] }), '1 group');
  assert.equal(selectionSummary(s.doc, { items: [group, a] }), '2 objects', 'a group and a path: objects');
  assert.equal(selectionSummary(s.doc, { items: [group, b] }), '1 group', 'something inside a selected group counts with the group');
  assert.equal(selectionSummary(s.doc, { items: [a], anchors: { [a]: [[0, 0], [0, 1]] } }), '2 anchors');
  assert.equal(selectionSummary(s.doc, { items: [a], anchors: { [a]: [[0, 0]] } }), '1 anchor');
});

test('noStop: a message loses its final full stop (a toast or a status line has none), and nothing else', () => {
  assert.equal(noStop('Could not read the file.'), 'Could not read the file');
  assert.equal(noStop('Two sentences. The last has none.'), 'Two sentences. The last has none');
  assert.equal(noStop('No stop'), 'No stop');
  assert.equal(noStop('Opening…'), 'Opening…', 'an ellipsis stays');
  assert.equal(noStop('Wait...'), 'Wait...', 'three dots stay');
  assert.equal(noStop('Too big (10.5.)'), 'Too big (10.5.)', 'a stop before a bracket is not final');
  assert.equal(noStop('Ends with a question?'), 'Ends with a question?');
  assert.equal(noStop('Saved to C:\\Jobs\\a.jdv.'), 'Saved to C:\\Jobs\\a.jdv');
  assert.equal(noStop('Trailing blanks.  \n'), 'Trailing blanks');
  assert.equal(noStop(''), '');
  assert.equal(noStop(undefined), '');
  assert.equal(noStop(null), '');
});

test('errorText: what went wrong as a sentence, from a thrown error, a plain object with a message, or any other thing thrown', () => {
  assert.equal(errorText(new Error('The file is not a drawing.')), 'The file is not a drawing.');
  assert.equal(errorText(new TypeError('x is not a function')), 'x is not a function');
  assert.equal(errorText({ message: 'Access is denied' }), 'Access is denied', 'an object with a message, like the one a host sends back');
  assert.equal(errorText('The disk is full'), 'The disk is full', 'a thrown string is the sentence');
  assert.equal(errorText(42), '42');
  assert.equal(errorText(undefined), 'undefined');
  assert.equal(errorText(null), 'null');
  assert.equal(errorText(new Error('')), 'Error', 'an error with no message falls back to what String() says');
  assert.equal(noStop(errorText(new Error('Could not read it.'))), 'Could not read it', 'a toast takes the text through noStop');
});
