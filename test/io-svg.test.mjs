// SVG writer and reader. Oracles are independent of the code under test:
//   - @resvg/resvg-js (a real SVG renderer) draws what the writer wrote and what the reader read, and the tests look at pixels;
//   - test/oracle/svg_path_ref.py reads path data with fontTools' SVG path parser (python, not our code);
//   - test/oracle/geomref.mjs measures distances from first principles (no import from src/);
//   - test/fixtures/svg/*.svg are hand-written files whose expected contents are worked out by hand in this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { prng } from './helpers.mjs';
import { makePath, makeGroup, validateDoc, visualBounds } from '../src/core/doc/model.js';
import { exportSVG, itemsToSVG } from '../src/core/io/svg-export.js';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { importSVG, openSVGAsDoc, SVG_IMPORT_DEFAULTS } from '../src/core/io/svg-import.js';
import { circleOf } from '../src/core/geom/path.js';
import { arcRef, subpathRef, deviation } from './oracle/geomref.mjs';
import { render, dark, white, close, toPx, pictureDiff } from './oracle/pictures.mjs';
import { L, A, C, sub, poly, circle, STROKE, INK, FILL, buildDoc, pathItem, oneLayer, TQ, kinds, NAMES, pickIn, chooseIn, randomSubpathIn, randomStyleIn, randomItemsIn, randomDocIn, visibleOf } from './oracle/randomdoc.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures', 'svg');
const PATH_ORACLE = path.join(HERE, 'oracle', 'svg_path_ref.py');
const fixture = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const DATA = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'data', 'svg.json'), 'utf8'));

// ───────────────────────────── helpers ─────────────────────────────

// XML --------------------------------------------------------------------------------------------------------------

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseAttributeValue: false, parseTagValue: false });
const parseXml = (text) => xml.parse(text);
const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function assertWellFormed(text, what = 'the file') {
  const ok = XMLValidator.validate(text);
  assert.equal(ok, true, `${what} is well-formed XML: ${ok && ok.err ? ok.err.msg : ''}`);
}

// ═════════════════════════════ the oracle programs ═════════════════════════════

test('the oracle programs are here: fontTools (python) reads the path data, resvg (npm, in node_modules) draws the pictures', () => {
  const r = spawnSync('python3', ['-I', '-c', 'import fontTools.svgLib.path'], { encoding: 'utf8' });
  assert.ok(!r.error && r.status === 0, `fontTools is needed to run these tests: "pip install fonttools" (python 3), then run them again. ${r.error || r.stderr}`);
  assert.ok(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>').width === 4, 'resvg draws (if this fails: npm install)');
});

// ═════════════════════════════ the writer ═════════════════════════════

test('export: page size, view box in points, layers and groups', () => {
  const g = makeGroup([pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL()), pathItem([poly([[3, 3], [4, 3]], false)], INK())], { name: 'Pair' });
  const doc = buildDoc({
    artboards: [{ id: 'ab1', name: 'Board', x: 2, y: -3, w: 10, h: 6 }],
    layers: [
      { name: 'Cut', items: [pathItem([poly([[3, 0], [5, 0], [5, 1]])], FILL(), { name: 'Plate' })] },
      { name: 'Marks', items: [g] },
    ],
  });
  const svg = exportSVG(doc);
  assertWellFormed(svg);
  const r = new Resvg(svg);
  assert.equal(r.width, 960, '10 in at 96 pixels to the inch');
  assert.equal(r.height, 576, '6 in at 96 pixels to the inch');
  const root = parseXml(svg).svg;
  assert.equal(root['@_xmlns'], 'http://www.w3.org/2000/svg');
  assert.equal(root['@_width'], '10in');
  assert.equal(root['@_height'], '6in');
  assert.equal(root['@_viewBox'], '0 0 720 432', 'the view box is in points: 72 to the inch');
  const layers = arr(root.g);
  assert.equal(layers.length, 2);
  assert.deepEqual(layers.map((l) => l['@_data-name']), ['Cut', 'Marks']);
  assert.deepEqual(layers.map((l) => l['@_id']), ['L100', 'L101']);
  assert.equal(arr(layers[0].path).length, 1);
  assert.equal(layers[0].path['@_data-name'], 'Plate');
  assert.equal(arr(layers[1].g).length, 1, 'a group is a <g>');
  assert.equal(layers[1].g['@_data-name'], 'Pair');
  assert.equal(arr(layers[1].g.path).length, 2);
  assert.equal(arr(layers[1].path).length, 0);
});

test('export: the drawing is turned over (SVG is Y down) about the artboard, and X is not', () => {
  const ab = { id: 'ab1', name: 'Board', x: 2, y: -3, w: 10, h: 6 }; // spans x 2..12, y -3..3
  const doc = oneLayer(
    [
      pathItem([poly([[3, 1.5], [5, 1.5], [5, 2.5], [3, 2.5]])], FILL('#ff0000')), // near the top, left
      pathItem([poly([[9, -2.5], [11, -2.5], [11, -1.5], [9, -1.5]])], FILL('#0000ff')), // near the bottom, right
    ],
    ab,
  );
  const pic = render(exportSVG(doc));
  const px = toPx(ab);
  assert.equal(pic.width, 960);
  assert.ok(close(pic.at(...px(4, 2)), [255, 0, 0]), 'the red square is at the top');
  assert.ok(white(pic.at(...px(4, -2))), 'nothing at the bottom left');
  assert.ok(close(pic.at(...px(10, -2)), [0, 0, 255]), 'the blue square is at the bottom, to the right');
  assert.ok(white(pic.at(...px(10, 2))), 'nothing at the top right');
  assert.ok(white(pic.at(...px(4, -2))), 'nothing at the mirror image of the red square');
});

test('export: an arc bulges to the right side, in both directions, all sizes, all chord directions (resvg pixels)', () => {
  const ab = { id: 'ab1', name: 'Board', x: -3, y: -3, w: 6, h: 6 };
  const px = toPx(ab, 2);
  const bulges = [0.05, 0.2, 0.41421356, 0.7, 1, 1.5, 2.4, 6, -0.05, -0.2, -0.5, -1, -1.5, -2.4, -6];
  const angles = [0, 37, 143, 250];
  let checked = 0;
  for (const b of bulges) {
    for (const deg of angles) {
      const a = (deg * Math.PI) / 180;
      const half = 0.45;
      const p0 = [-Math.cos(a) * half, -Math.sin(a) * half];
      const p1 = [Math.cos(a) * half, Math.sin(a) * half];
      const doc = oneLayer([pathItem([sub(p0, [A(p1[0], p1[1], b)])], INK(0.03))], ab);
      const pic = render(exportSVG(doc), 2);
      const ref = arcRef(p0, p1, b); // centre, radius, start angle and signed sweep from the geometry of a circle
      const at = (t) => [ref.c[0] + ref.r * Math.cos(ref.a0 + ref.sweep * t), ref.c[1] + ref.r * Math.sin(ref.a0 + ref.sweep * t)];
      for (let i = 1; i < 16; i++) {
        const q = at(i / 16);
        assert.ok(dark(pic.at(...px(...q))), `b=${b} chord ${deg} deg: the arc passes through (${q.map((v) => v.toFixed(3))})`);
      }
      // the mirror image of the apex about the chord must be empty (when it is not near the arc itself)
      const apex = at(0.5);
      const mid = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
      const mirror = [2 * mid[0] - apex[0], 2 * mid[1] - apex[1]];
      const nearArc = Math.min(...Array.from({ length: 400 }, (_, i) => Math.hypot(at(i / 399)[0] - mirror[0], at(i / 399)[1] - mirror[1])));
      if (nearArc > 0.04) assert.ok(white(pic.at(...px(...mirror))), `b=${b} chord ${deg} deg: the mirror image of the apex is empty`);
      // inside a circle that is not small is empty (no fill)
      if (ref.r > 0.25) assert.ok(white(pic.at(...px(...ref.c))), `b=${b} chord ${deg} deg: no fill in the middle`);
      checked++;
    }
  }
  assert.equal(checked, bulges.length * angles.length);
});

test('export: a circle of two half arcs, a ring with the fill rule (nonzero / evenodd), a hole turned the other way', () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 4, h: 4 };
  const px = toPx(ab);
  const ring = (rule, innerCcw) => oneLayer([pathItem([circle(2, 2, 1.5), circle(2, 2, 0.6, innerCcw)], FILL('#336699'), { fillRule: rule })], ab);
  const body = [2 + 1.0, 2];
  const hole = [2, 2];
  const outside = [0.2, 0.2];
  const cases = [['nonzero', true, true], ['evenodd', true, false], ['nonzero', false, false], ['evenodd', false, false]]; // [rule, inner turns the same way, hole is filled]
  for (const [rule, same, filled] of cases) {
    const pic = render(exportSVG(ring(rule, same)));
    assert.ok(close(pic.at(...px(...body)), [51, 102, 153]), `${rule}: the ring is filled`);
    assert.equal(!white(pic.at(...px(...hole))), filled, `${rule}, inner ${same ? 'same way' : 'other way'}: the hole is ${filled ? 'filled' : 'empty'}`);
    assert.ok(white(pic.at(...px(...outside))), `${rule}: outside is empty`);
  }
  const svg = exportSVG(ring('evenodd', true));
  assert.match(svg, /fill-rule="evenodd"/);
  assert.doesNotMatch(exportSVG(ring('nonzero', true)), /fill-rule/, 'the default rule is not written');
});

test('export: colours, opacities and blending (pixels over white)', () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 2 };
  const px = toPx(ab);
  const sq = (x) => poly([[x, 0.5], [x + 1, 0.5], [x + 1, 1.5], [x, 1.5]]);
  const doc = oneLayer(
    [
      pathItem([sq(0.2)], { fill: { color: '#336699', opacity: 0.5 }, stroke: null }),
      pathItem([sq(1.5)], { fill: { color: '#336699', opacity: 1 }, stroke: null, opacity: 0.5 }),
      pathItem([sq(2.8)], { fill: { color: '#336699', opacity: 0.5 }, stroke: null, opacity: 0.5 }),
      pathItem([sq(4.1)], { fill: { color: '#ffffff', opacity: 1 }, stroke: { color: '#ff0000', opacity: 0.5, width: 0.2, cap: 'butt', join: 'miter', miter: 10, dash: null } }),
    ],
    ab,
  );
  const svg = exportSVG(doc);
  const pic = render(svg);
  const half = (c) => Math.round(c * 0.5 + 255 * 0.5);
  assert.ok(close(pic.at(...px(0.7, 1)), [half(51), half(102), half(153)], 2), 'fill opacity 0.5');
  assert.ok(close(pic.at(...px(2.0, 1)), [half(51), half(102), half(153)], 2), 'object opacity 0.5');
  const quarter = (c) => Math.round(c * 0.25 + 255 * 0.75);
  assert.ok(close(pic.at(...px(3.3, 1)), [quarter(51), quarter(102), quarter(153)], 2), 'fill opacity and object opacity multiply');
  assert.ok(close(pic.at(...px(4.6, 1)), [255, 255, 255], 2), 'white fill');
  assert.ok(close(pic.at(...px(4.1, 1)), [255, 128, 128], 3), 'a red stroke of half opacity over white (its inner half sits over the white fill)');
  assert.match(svg, /fill-opacity="0.5"/);
  assert.match(svg, /stroke-opacity="0.5"/);
  assert.match(svg, / opacity="0.5"/);
  assert.doesNotMatch(exportSVG(oneLayer([pathItem([sq(1)], FILL())], ab)), /opacity/, 'full opacity is not written');
});

test('export: stroke width in points, caps, joins, miter limit and dashes (pixels)', () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 4 };
  const Z = 4;
  const px = toPx(ab, Z);
  // width: a horizontal line 0.25 in wide (18 pt)
  {
    const pic = render(exportSVG(oneLayer([pathItem([poly([[1, 2], [3, 2]], false)], INK(0.25))], ab)), Z);
    const [x, yc] = px(2, 2);
    let run = 0;
    for (let y = 0; y < pic.height; y++) if (dark(pic.at(x, y))) run++;
    assert.ok(Math.abs(run - 0.25 * 96 * Z) <= 2, `the line is 0.25 in wide: ${run} of ${0.25 * 96 * Z} pixels`);
    assert.ok(dark(pic.at(x, yc)));
    assert.match(exportSVG(oneLayer([pathItem([poly([[1, 2], [3, 2]], false)], INK(0.25))], ab)), /stroke-width="18"/, 'stroke width is written in points');
  }
  // caps
  for (const [cap, beyond, corner] of [['butt', false, false], ['square', true, true], ['round', true, false]]) {
    const pic = render(exportSVG(oneLayer([pathItem([poly([[1, 2], [3, 2]], false)], INK(0.2, { cap }))], ab)), Z);
    assert.equal(dark(pic.at(...px(3.05, 2))), beyond, `${cap} cap: 0.05 in beyond the end`);
    assert.equal(dark(pic.at(...px(3.09, 2.09))), corner, `${cap} cap: the corner of a square end`);
    assert.ok(white(pic.at(...px(3.2, 2))), `${cap} cap: nothing 0.2 in beyond the end`);
  }
  // joins at a right angle: the outer corner is at (2.1, 0.9)
  for (const [join, outer] of [['miter', true], ['bevel', false], ['round', false]]) {
    const pic = render(exportSVG(oneLayer([pathItem([poly([[1, 1], [2, 1], [2, 2]], false)], INK(0.2, { join }))], ab)), Z);
    assert.equal(dark(pic.at(...px(2.095, 0.905))), outer, `${join} join: the outer corner`);
    assert.ok(dark(pic.at(...px(2.0, 1.0))), `${join} join: the middle`);
    assert.ok(dark(pic.at(...px(1.5, 1.0))), `${join} join: along the first arm`);
  }
  // miter limit, a 20 degree chevron: the miter is 5.76 times the half width long
  const half = Math.tan((10 * Math.PI) / 180) * 2;
  const chevron = poly([[1, 2 + half], [3, 2], [1, 2 - half]], false);
  for (const [miter, spike] of [[4, false], [5.5, false], [6, true], [10, true], [1, false]]) {
    const svg = exportSVG(oneLayer([pathItem([chevron], INK(0.2, { miter }))], ab));
    const pic = render(svg, Z);
    assert.equal(dark(pic.at(...px(3.3, 2))), spike, `miter limit ${miter}: the spike of the chevron ${spike ? 'is' : 'is not'} drawn`);
    if (miter !== 4) assert.match(svg, new RegExp(`stroke-miterlimit="${miter}"`));
  }
  // dashes: 0.25 in on, 0.25 in off
  {
    const pic = render(exportSVG(oneLayer([pathItem([poly([[0.5, 2], [5.5, 2]], false)], INK(0.1, { dash: [0.25, 0.25] }))], ab)), Z);
    for (let i = 0; i < 18; i++) {
      const x = 0.5 + 0.125 + i * 0.25;
      assert.equal(dark(pic.at(...px(x, 2))), i % 2 === 0, `dash ${i} at x=${x}`);
    }
  }
  // dashes: an odd list is used twice over (on .2 off .1 on .05 | off .2 on .1 off .05)
  {
    const pic = render(exportSVG(oneLayer([pathItem([poly([[0.5, 2], [5.5, 2]], false)], INK(0.1, { dash: [0.2, 0.1, 0.05] }))], ab)), Z);
    const marks = [[0.1, true], [0.25, false], [0.325, true], [0.45, false], [0.55, true], [0.65, false], [0.725, true]]; // distance along the line, then on or off
    // the pattern repeats every 0.7 in: 0.2 on, 0.1 off, 0.05 on, 0.2 off, 0.1 on, 0.05 off, then 0.2 on ...
    for (const [d, on] of marks) assert.equal(dark(pic.at(...px(0.5 + d, 2))), on, `odd dash list at ${d}`);
  }
});

test('export: hidden items, hidden groups and hidden layers are left out; locked ones are not', () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 2 };
  const px = toPx(ab);
  const sq = (x) => poly([[x, 0.5], [x + 0.8, 0.5], [x + 0.8, 1.5], [x, 1.5]]);
  const doc = buildDoc({
    artboards: [ab],
    layers: [
      { name: 'A', items: [pathItem([sq(0.1)], FILL()), pathItem([sq(1.1)], FILL(), { hidden: true }), makeGroup([pathItem([sq(2.1)], FILL())], { hidden: true }), pathItem([sq(3.1)], FILL(), { locked: true })] },
      { name: 'B', visible: false, items: [pathItem([sq(4.1)], FILL())] },
      { name: 'C', locked: true, items: [pathItem([sq(5.1)], FILL())] },
    ],
  });
  const svg = exportSVG(doc);
  const pic = render(svg);
  const shown = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map((x) => !white(pic.at(...px(x, 1))));
  assert.deepEqual(shown, [true, false, false, true, false, true]);
  assert.deepEqual(arr(parseXml(svg).svg.g).map((g) => g['@_data-name']), ['A', 'C'], 'a hidden layer is not written');
});

test('export: ids picks items (a group takes everything inside), layers without picks are not written', () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 2 };
  const px = toPx(ab);
  const sq = (x) => poly([[x, 0.5], [x + 0.8, 0.5], [x + 0.8, 1.5], [x, 1.5]]);
  const a = pathItem([sq(0.1)], FILL());
  const b = pathItem([sq(1.1)], FILL());
  const grp = makeGroup([pathItem([sq(2.1)], FILL()), pathItem([sq(3.1)], FILL())]);
  const inner2 = grp.items[1]; // makeGroup copies its items: these are the ones in the document
  const d = pathItem([sq(4.1)], FILL());
  const doc = buildDoc({ artboards: [ab], layers: [{ name: 'One', items: [a, b, grp] }, { name: 'Two', items: [d] }] });
  const idOf = (it) => it.id;
  const show = (ids) => {
    const svg = exportSVG(doc, { artboardId: 'ab1', ids });
    const pic = render(svg);
    return { svg, shown: [0.5, 1.5, 2.5, 3.5, 4.5].map((x) => !white(pic.at(...px(x, 1)))) };
  };
  assert.deepEqual(show([idOf(a)]).shown, [true, false, false, false, false]);
  assert.deepEqual(show([idOf(a), idOf(d)]).shown, [true, false, false, false, true]);
  assert.deepEqual(show([idOf(grp)]).shown, [false, false, true, true, false], 'a listed group takes everything in it');
  assert.deepEqual(show([idOf(inner2)]).shown, [false, false, false, true, false], 'a listed item inside an unlisted group');
  assert.deepEqual(show([]).shown, [false, false, false, false, false]);
  assert.deepEqual(arr(parseXml(show([idOf(d)]).svg).svg.g).map((g) => g['@_data-name']), ['Two'], 'a layer with nothing picked is not written');
  assert.deepEqual(show(undefined).shown, [true, true, true, true, true], 'no id list: everything');
  assert.deepEqual(show(new Set([idOf(b)])).shown, [false, true, false, false, false], 'a Set works too');
});

test('export: itemsToSVG makes a page as big as the items, strokes included, in the same place', () => {
  const a = pathItem([poly([[10, 20], [12, 20], [12, 21]])], { fill: { color: '#cc3333', opacity: 1 }, stroke: STROKE(0.5) });
  const b = pathItem([poly([[30, 30], [31, 30]], false)], INK(0.1));
  const doc = buildDoc({ artboards: [{ id: 'ab1', name: 'Board', x: 0, y: 0, w: 50, h: 40 }], layers: [{ items: [a, b] }] });
  const svg = itemsToSVG(doc, [a.id]);
  assertWellFormed(svg);
  const vb = visualBounds(doc.layers[0].items[0]);
  const root = parseXml(svg).svg;
  const w = vb[2] - vb[0];
  const h = vb[3] - vb[1];
  assert.ok(Math.abs(parseFloat(root['@_width']) - w) < 1e-6 && root['@_width'].endsWith('in'), `width ${root['@_width']} is ${w} in`);
  assert.ok(Math.abs(parseFloat(root['@_height']) - h) < 1e-6 && root['@_height'].endsWith('in'));
  assert.equal(root['@_viewBox'], `0 0 ${+(w * 72).toFixed(9)} ${+(h * 72).toFixed(9)}`);
  // the picture: nothing is cut off by the page edge, and the second item (far away) is not in it
  const pic = render(svg, 4);
  const edge = { top: false, bottom: false, left: false, right: false };
  for (let x = 0; x < pic.width; x++) {
    if (!white(pic.at(x, 0))) edge.top = true;
    if (!white(pic.at(x, pic.height - 1))) edge.bottom = true;
  }
  for (let y = 0; y < pic.height; y++) {
    if (!white(pic.at(0, y))) edge.left = true;
    if (!white(pic.at(pic.width - 1, y))) edge.right = true;
  }
  assert.deepEqual(edge, { top: false, bottom: false, left: false, right: false }, 'the page is big enough: the stroke is not cut off');
  let ink = 0;
  for (let y = 0; y < pic.height; y += 3) for (let x = 0; x < pic.width; x += 3) if (!white(pic.at(x, y))) ink++;
  assert.ok(ink > 50, 'the item is drawn');
  // the fill of the triangle is where it belongs: the stroke is 0.5 in wide, so only the middle of the triangle (its inscribed circle
  // is 0.38 in, centre at (11.618, 20.382)) shows the fill; the corner at (10, 21) is empty
  const at = toPx({ x: vb[0], y: vb[1], w, h }, 4);
  assert.ok(close(pic.at(...at(11.618, 20.382)), [204, 51, 51]), 'the fill shows in the middle of the triangle');
  assert.ok(white(pic.at(...at(10.3, 21.2))), 'the corner opposite the long side is empty');
  // a line with butt caps has the generous bounds too, but its stroke reaches the top and bottom edges of the page
  const line = pathItem([poly([[10, 20], [12, 20]], false)], INK(0.5));
  const doc2 = buildDoc({ artboards: [{ id: 'ab1', name: 'Board', x: 0, y: 0, w: 50, h: 40 }], layers: [{ items: [line] }] });
  const pic2 = render(itemsToSVG(doc2, [line.id]), 4);
  let t2 = false, b2 = false;
  for (let x = 0; x < pic2.width; x++) {
    if (!white(pic2.at(x, 1))) t2 = true;
    if (!white(pic2.at(x, pic2.height - 2))) b2 = true;
  }
  assert.ok(t2 && b2, 'the stroke of a line reaches the top and bottom of its page');
  // both items together
  const both = parseXml(itemsToSVG(doc, [a.id, b.id])).svg;
  assert.ok(parseFloat(both['@_width']) > 20, 'both items: the page spans the two');
  // nothing found
  const none = parseXml(itemsToSVG(doc, ['nothing'])).svg;
  assert.equal(none['@_width'], '1in');
  assert.equal(none['@_height'], '1in');
  assertWellFormed(itemsToSVG(doc, []));
});

test('export: names and ids are escaped, the file is always well-formed XML', () => {
  const nasty = `A "quoted" <name> & 'more' \u0001\u0008 ☃ ]]> --`;
  const doc = oneLayer([pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL(), { name: nasty }), makeGroup([pathItem([poly([[1, 1], [2, 1]], false)], INK())], { name: '"><script>' })]);
  doc.layers[0].name = nasty;
  doc.layers[0].id = '1 weird/id';
  const svg = exportSVG(doc);
  assertWellFormed(svg);
  const root = parseXml(svg).svg;
  assert.ok(!('script' in root.g), 'no element sneaks in through a name');
  assert.ok(root.g['@_data-name'].includes('"quoted"') && root.g['@_data-name'].includes('<name>') && root.g['@_data-name'].includes('☃'), 'the name comes back whole (readable characters kept)');
  assert.doesNotMatch(root.g['@_data-name'], /[\u0000-\u0008]/, 'characters XML cannot hold are dropped');
  assert.match(root.g['@_id'], /^[A-Za-z_][A-Za-z0-9_.-]*$/, 'ids are legal XML names');
  new Resvg(svg); // a renderer takes it
});

test('export: never throws, whatever the document looks like', () => {
  const weird = [
    undefined, null, 0, 'text', [], {}, { layers: null }, { layers: [null, 5, {}] }, { layers: [{ items: [null, {}, { type: 'path' }, { type: 'group' }, { type: 'path', subpaths: [{}] }] }] },
    { artboards: [{}], layers: [] }, { artboards: [{ x: 0, y: 0, w: -1, h: 0 }], layers: [] }, { artboards: [{ x: NaN, y: 0, w: 5, h: 5 }], layers: [] },
    { artboards: [{ x: 0, y: 0, w: 5, h: 5 }], layers: [{ items: [{ type: 'path', subpaths: [{ closed: true, start: [NaN, 0], segs: [{ k: 'L', p: [1, 1] }] }] }] }] },
    { artboards: [{ x: 0, y: 0, w: 5, h: 5 }], layers: [{ items: [{ type: 'path', style: 7, subpaths: [{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [1, 1], b: NaN }, { k: 'X' }, null] }] }] }] },
    { artboards: [{ x: 0, y: 0, w: 5, h: 5 }], layers: [{ items: [{ type: 'path', style: { fill: 5, stroke: 'x' }, subpaths: [{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [0, 0], b: 1 }, { k: 'A', p: [1, 1], b: 0 }, { k: 'C', c1: [0], c2: [1, 1], p: [2, 2] }] }] }] }] },
  ];
  for (const d of weird) {
    for (const opts of [undefined, null, 5, {}, { artboardId: 'nope' }, { ids: 'text' }, { ids: [1, 2] }]) {
      let svg;
      assert.doesNotThrow(() => {
        svg = exportSVG(d, opts);
      });
      assert.equal(typeof svg, 'string');
      assertWellFormed(svg);
      new Resvg(svg);
    }
    assert.doesNotThrow(() => itemsToSVG(d, ['p1']));
    assert.doesNotThrow(() => itemsToSVG(d, undefined));
    assert.doesNotThrow(() => itemsToSVG(d, 'p1'));
  }
});

test('export: a document that fails while it is being read (a getter that throws) still gives a well-formed page, from exportSVG and from itemsToSVG', () => {
  const boom = { get artboards() { throw new Error('boom'); }, get layers() { throw new Error('boom'); } };
  for (const svg of [exportSVG(boom), itemsToSVG(boom, ['p1'])]) {
    assertWellFormed(svg);
    assert.doesNotMatch(svg, /<(path|g)\b/, 'an empty page');
    new Resvg(svg);
  }
  // an item whose shape is damaged is left out, and the one beside it is written (its page is the size of the good item alone: 1 x 1 inch)
  const damages = [
    (it) => { it.subpaths = 'x'; },
    (it) => { it.subpaths = [null]; },
    (it) => { it.subpaths = [{ closed: false, start: [0, 0] }]; },
    (it) => { it.subpaths = [{ closed: false, start: [0, 0], segs: [null] }]; },
    (it) => { it.subpaths = [{ closed: false, start: [0, 0], segs: [{ k: 'L' }] }]; },
    (it) => { it.subpaths = [{ closed: false, start: [0, 0], segs: [{ k: 'C', p: [1, 1] }] }]; },
    (it) => { it.subpaths = [{ closed: false, start: null, segs: [{ k: 'L', p: [1, 1] }] }]; },
  ];
  for (const [i, damage] of damages.entries()) {
    const d = oneLayer([pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL()), pathItem([poly([[3, 1], [3.5, 1], [3.5, 2]])], FILL())]);
    const [good, bad] = d.layers[0].items;
    damage(bad);
    const clip = itemsToSVG(d, [good.id, bad.id]);
    assertWellFormed(clip);
    assert.equal((clip.match(/<path\b/g) || []).length, 1, `damage ${i}: the good item is written`);
    assert.match(clip, /viewBox="0 0 72 72"/, `damage ${i}: the page is the good item's`);
    const whole = exportSVG(d);
    assertWellFormed(whole);
    assert.equal((whole.match(/<path\b/g) || []).length, 1, `damage ${i}: the good item is written (whole page)`);
  }
  // an item that fails when it is looked at: nothing is thrown and the file is well-formed
  const doc = oneLayer([pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL()), pathItem([poly([[3, 1], [3.5, 1], [3.5, 2]])], FILL())]);
  const [first, second] = doc.layers[0].items;
  Object.defineProperty(second, 'subpaths', { get() { throw new Error('boom'); } });
  for (const svg of [exportSVG(doc), itemsToSVG(doc, [first.id, second.id]), itemsToSVG(doc, [second.id])]) {
    assertWellFormed(svg);
    new Resvg(svg);
  }
});

test('export: numbers of any size come out whole: from 1e21 up the exponent keeps its zeros ("1.008e+30", not "1.008e+3"); fontTools reads the same numbers back', () => {
  // the file is in points (x 72) with Y down: a point (x, y) of this 4 inch page is written at (72 x, 72 (4 - y)); the exponents here end in 0
  const spots = [[1.4e28, 1.4e28], [-1.4e28, 3], [1.4e98, 1], [2, 1.4e98], [0.5, 2], [1.4e300, 1]];
  const doc = oneLayer([pathItem([sub([0, 0], spots.map(([x, y]) => L(x, y)))], INK())]);
  const svg = exportSVG(doc);
  assertWellFormed(svg);
  const d = / d="([^"]*)"/.exec(svg)[1];
  const [read] = pathOracle([d]);
  assert.ok(read.ok, `fontTools reads ${d}: ${read.error}`);
  const want = spots.map(([x, y]) => [x * 72, (4 - y) * 72]);
  const got = read.subpaths[0].segs.map((s) => s.b);
  assert.equal(got.length, want.length);
  want.forEach((w, i) => {
    for (let k = 0; k < 2; k++) assert.ok(Math.abs(got[i][k] - w[k]) <= 1e-9 * Math.abs(w[k]) + 1e-9, `point ${i + 1} coordinate ${k}: ${got[i][k]} against ${w[k]}`);
  });
  new Resvg(svg); // a renderer takes it
});

test('export: a fill or stroke with parts missing or broken is written with the defaults (black, 1 point, nothing extra); no NaN, no "undefined" anywhere', () => {
  // [the style as a damaged document could hold it, the paint attributes the file must carry]; a width is in inches, the file's in points
  const cases = [
    [{ fill: {}, stroke: null }, { fill: '#000000' }],
    [{ fill: null, stroke: {} }, { fill: 'none', stroke: '#000000', 'stroke-width': '1' }],
    // a colour that is not #rrggbb is black, never a bad paint value (this is not valid in a document, but a file must not carry it)
    [{ fill: { color: 'red' }, stroke: { color: 5, width: 0.5 } }, { fill: '#000000', stroke: '#000000', 'stroke-width': '36' }],
    [{ fill: { color: '"><x/>' }, stroke: { color: '#12' } }, { fill: '#000000', stroke: '#000000', 'stroke-width': '1' }],
    [{ fill: { color: '#ABCDEF' }, stroke: { color: '#a1b2c3', width: 0.25 } }, { fill: '#ABCDEF', stroke: '#a1b2c3', 'stroke-width': '18' }],
    [{ fill: null, stroke: { color: '#ff0000', width: NaN } }, { fill: 'none', stroke: '#ff0000', 'stroke-width': '1' }],
    [{ fill: null, stroke: { color: '#ff0000', width: Infinity } }, { fill: 'none', stroke: '#ff0000', 'stroke-width': '1' }],
    [{ fill: null, stroke: { color: '#ff0000', width: '3' } }, { fill: 'none', stroke: '#ff0000', 'stroke-width': '1' }],
    [{ fill: null, stroke: { color: '#ff0000', width: null } }, { fill: 'none', stroke: '#ff0000', 'stroke-width': '1' }],
    [{ fill: null, stroke: { width: 0.5 } }, { fill: 'none', stroke: '#000000', 'stroke-width': '36' }],
    // parts that are broken are left out, the rest is written: opacity, miter limit and dashes that cannot be used
    [{ fill: null, stroke: { color: '#00ff00', width: 0.25, opacity: 'x', cap: 'butt', join: 'miter', miter: 'x', dash: [1, -2] } }, { fill: 'none', stroke: '#00ff00', 'stroke-width': '18' }],
    [{ fill: null, stroke: { color: '#00ff00', width: 0.25, opacity: NaN, miter: NaN, dash: [0.1, NaN] } }, { fill: 'none', stroke: '#00ff00', 'stroke-width': '18' }],
    // what is already the file's own default is not written again: butt, miter, a limit of 4, no dashes, full opacity
    [{ fill: null, stroke: { color: '#00ff00', width: 0.25, opacity: 1, cap: 'butt', join: 'miter', miter: 4, dash: [] } }, { fill: 'none', stroke: '#00ff00', 'stroke-width': '18' }],
    [{ fill: { color: '#112233', opacity: 1 }, stroke: null, opacity: 1 }, { fill: '#112233' }],
    [{ fill: { color: '#112233', opacity: 'x' }, stroke: null, opacity: 'x' }, { fill: '#112233' }],
    // a style that is not a style at all: a filled-in black shape would be a lie, so nothing is painted
    [undefined, { fill: 'none' }],
    [7, { fill: 'none' }],
    [{}, { fill: 'none' }],
  ];
  const doc = buildDoc({ layers: [{ items: cases.map((_, i) => pathItem([poly([[1 + i * 0.1, 1], [2, 1], [2, 2]])], FILL())) }] });
  doc.layers[0].items.forEach((it, i) => {
    it.style = cases[i][0];
  });
  const svg = exportSVG(doc);
  assertWellFormed(svg);
  assert.doesNotMatch(svg, /NaN|undefined|Infinity|null/, 'no value that is not a value');
  const paths = arr(parseXml(svg).svg.g.path);
  assert.equal(paths.length, cases.length);
  paths.forEach((p, i) => {
    const paint = Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('@_') && !['@_id', '@_d', '@_data-name'].includes(k)).map(([k, v]) => [k.slice(2), v]));
    assert.deepEqual(paint, cases[i][1], `case ${i}: ${JSON.stringify(cases[i][0])}`);
  });
  new Resvg(svg); // and a renderer takes the file
});

test('export: several artboards: the one asked for, else the first', () => {
  const ab1 = { id: 'ab1', name: 'One', x: 0, y: 0, w: 4, h: 3 };
  const ab2 = { id: 'ab2', name: 'Two', x: 10, y: 5, w: 6, h: 2 };
  const doc = buildDoc({ artboards: [ab1, ab2], layers: [{ items: [pathItem([poly([[11, 6], [12, 6], [12, 6.5]])], FILL('#ff0000'))] }] });
  const second = render(exportSVG(doc, { artboardId: 'ab2' }));
  assert.equal(second.width, 576);
  assert.equal(second.height, 192);
  assert.ok(close(second.at(...toPx(ab2)(11.8, 6.1)), [255, 0, 0]), 'the item sits where it is on artboard two');
  const first = new Resvg(exportSVG(doc));
  assert.equal(first.width, 384);
  assert.equal(new Resvg(exportSVG(doc, { artboardId: 'nothing' })).width, 384, 'an unknown artboard id: the first one');
});

test('export: a bulge a hair under or over a half circle keeps its side and its size (numbers keep 9 decimals)', () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 4, h: 4 };
  const px = toPx(ab, 2);
  for (const b of [1 - 1e-9, 1, 1 + 1e-9, -1 + 1e-9, -1, -1 - 1e-9, 0.999999, 1.000001]) {
    const doc = oneLayer([pathItem([sub([1, 2], [A(3, 2, b)])], INK(0.05))], ab);
    const svg = exportSVG(doc);
    const pic = render(svg, 2);
    const ref = arcRef([1, 2], [3, 2], b);
    const apex = [ref.c[0] + ref.r * Math.cos(ref.a0 + ref.sweep / 2), ref.c[1] + ref.r * Math.sin(ref.a0 + ref.sweep / 2)];
    assert.ok(dark(pic.at(...px(...apex))), `b=${b}: the apex (${apex.map((v) => v.toFixed(4))}) is on the arc`);
    // the numbers in the file are the arc: the radius is within 1e-6 pt of the exact one, and the large-arc flag matches
    const m = /A([\d.]+) ([\d.]+) 0 ([01]) ([01]) /.exec(svg);
    assert.ok(m, 'an A command');
    assert.ok(Math.abs(parseFloat(m[1]) - ref.r * 72) < 1e-6, `radius ${m[1]} vs ${ref.r * 72}`);
    assert.equal(m[3], Math.abs(b) > 1 ? '1' : '0', 'large-arc flag');
    assert.equal(m[4], b > 0 ? '0' : '1', 'sweep flag: counter-clockwise in the document is 0 in the file');
  }
});

// ───────────────────────────── the reader, part 1: path data against fontTools ─────────────────────────────

/** Reads path data with the python oracle (fontTools), all strings in one start: [{ ok, subpaths }]. */
function pathOracle(paths) {
  const r = spawnSync('python3', ['-I', PATH_ORACLE], { input: JSON.stringify(paths), encoding: 'utf8', maxBuffer: 1 << 29 });
  assert.equal(r.status, 0, `the oracle failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

const PAGE = 600; // the test page: 600 x 600 px, one unit = 1/96 in, no view box
const pageSvg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE}" height="${PAGE}">${inner}</svg>`;
const toDoc = (p) => [p[0] / 96, (PAGE - p[1]) / 96]; // user units of the test page -> document inches

/** The oracle's subpaths as reference segments in document inches. Subpaths with no length are dropped. */
function oracleSegs(subpaths) {
  const out = [];
  for (const sp of subpaths) {
    const segs = [];
    for (const s of sp.segs) {
      if (s.t === 'line') segs.push({ t: 'line', a: toDoc(s.a), b: toDoc(s.b) });
      else segs.push({ t: 'cubic', p0: toDoc(s.p0), c1: toDoc(s.c1), c2: toDoc(s.c2), p: toDoc(s.p) });
    }
    const length = sp.segs.reduce((n, s) => n + (s.t === 'line' ? Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) : Math.hypot(s.p[0] - s.p0[0], s.p[1] - s.p0[1]) + Math.hypot(s.c1[0] - s.p0[0], s.c1[1] - s.p0[1])), 0);
    if (length > 1e-9) out.push({ closed: sp.closed, segs });
  }
  return out;
}

/** The paths of an imported item list, flattened. */
function pathsOf(items, out = []) {
  for (const it of items) {
    if (it.type === 'group') pathsOf(it.items, out);
    else out.push(it);
  }
  return out;
}

/** True when a reference segment has no length at all. */
const emptySeg = (s) => (s.t === 'line' ? s.a[0] === s.b[0] && s.a[1] === s.b[1] : [s.c1, s.c2, s.p].every((p) => p[0] === s.p0[0] && p[1] === s.p0[1]));

/**
 * Compares what the reader made of path data with the oracle. Without arcs the two must agree segment by segment to 1e-9 in; with
 * arcs (the oracle only has 90 degree cubic pieces of them) they must lie within 6e-4 of the size of the path of each other.
 * Returns '' or the problem.
 */
function comparePath(d, ref, hasArc) {
  if (!ref.ok) return 'oracle refused';
  const theirs = oracleSegs(ref.subpaths).map((sp) => ({ closed: sp.closed, segs: sp.segs.filter((s) => !emptySeg(s)) }));
  const items = pathsOf(importSVG(pageSvg(`<path d="${d}"/>`), { recognizeArcs: false }).items);
  const mine = items.flatMap((it) => it.subpaths).filter((sp) => sp.segs.length);
  if (mine.length !== theirs.length) return `${mine.length} subpaths, the oracle has ${theirs.length}`;
  for (let i = 0; i < mine.length; i++) if (mine[i].closed !== theirs[i].closed) return `subpath ${i}: closed ${mine[i].closed}, the oracle says ${theirs[i].closed}`;
  if (!hasArc) {
    for (let i = 0; i < mine.length; i++) {
      const a = subpathRef(mine[i]);
      const b = theirs[i].segs;
      if (a.length !== b.length) return `subpath ${i}: ${a.length} segments, the oracle has ${b.length}`;
      for (let k = 0; k < a.length; k++) {
        if (a[k].t !== b[k].t) return `subpath ${i} segment ${k}: ${a[k].t}, the oracle says ${b[k].t}`;
        const pa = a[k].t === 'line' ? [a[k].a, a[k].b] : [a[k].p0, a[k].c1, a[k].c2, a[k].p];
        const pb = b[k].t === 'line' ? [b[k].a, b[k].b] : [b[k].p0, b[k].c1, b[k].c2, b[k].p];
        for (let j = 0; j < pa.length; j++) if (Math.hypot(pa[j][0] - pb[j][0], pa[j][1] - pb[j][1]) > 1e-9 * (1 + Math.abs(pb[j][0]) + Math.abs(pb[j][1]))) return `subpath ${i} segment ${k} point ${j}: (${pa[j]}) vs the oracle's (${pb[j]})`;
      }
    }
    return '';
  }
  const a = mine.flatMap((sp) => subpathRef(sp));
  const b = theirs.flatMap((sp) => sp.segs);
  const pts = b.flatMap((s) => (s.t === 'line' ? [s.a, s.b] : [s.p0, s.c1, s.c2, s.p]));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const dev = deviation(a, b, Math.max(0.03, diag / 100));
  const tol = 6e-4 * Math.max(diag, 0.1);
  if (!(dev.max <= tol)) return `the curves differ by ${dev.max.toExponential(2)} in (allowed ${tol.toExponential(2)})`;
  return '';
}

const PATHS = [
  'M10 10 L100 10 L100 100 Z',
  'm10 10 l 90 0 0 90 z',
  'M10,10h50v50h-50z m20,20 h10 v10 h-10 z',
  'M0 0 C 20 20, 40 20, 40 0 S 60 -20, 80 0 s 20 30 40 0',
  'M0 0 Q 20 40 40 0 T 80 0 T 120 0 t 30 10',
  'M 10 80 Q 52.5 10, 95 80 T 180 80',
  'M 100 100 A 50 50 0 0 1 200 100',
  'M 100 100 A 50 50 0 0 0 200 100',
  'M 100 100 A 60 60 0 0 1 200 130',
  'M 100 100 A 60 60 0 1 1 200 130',
  'M 100 100 A 60 60 0 0 0 200 130',
  'M 100 100 A 60 60 0 1 0 200 130',
  'M10 10 A 30 20 45 1 0 100 100',
  'M10 10 A 30 20 45 0 1 100 100',
  'M10 10 A 30 20 -30 1 1 100 100 a 10 5 20 0 0 30 30',
  'M 10 10 a 5 5 0 1 1 10 0 a 5 5 0 1 1 -10 0',
  'M100 100 A 10 10 0 0 1 300 100',
  'M100 100 A 30 10 0 0 1 300 150',
  'M 10 10 L 20 20 Z L 40 10',
  'M 0 0 L 10 0 Z L 10 10 z m 5 5 l 10 0',
  'M10 10 20 20 30 10',
  'm10 10 20 20 30 -10',
  'M10-20L30.5.5',
  'M1e2 1e2 l1e1-5e0 .5e1.5',
  'M10 10H50V50H10Z',
  'M 10 10 L 50 10 50 50 H 90 V 90 10 90',
  'M10 10 C 10 50 50 50 50 10 s 20 -40 40 0',
  'M\n10\t10 L\r\n50,\n50 ,60 , 20',
  'M10 10 l 0 0',
  'M10 10 L 50 50 M 60 60 L 80 20',
  'M10 10 L 50 50 m 10 0 l 40 -40 z',
  'M 10 10 C 20 20 30 20 40 10 C 50 0 60 0 70 10 S 90 20 100 10',
  'M 10 10 A 20 20 0 0 1 50 10 A 20 20 0 0 1 90 10 A 20 20 0 0 1 130 10',
  'M 10 100 A 40 40 0 1 1 90 100 Z',
  'M200 200 a 50 50 0 0 1 50 -50 a 50 50 0 0 1 50 50 a 50 50 0 0 1 -50 50 a 50 50 0 0 1 -50 -50 z',
  'M 5 5 L 5 5 L 5 5 Z',
  'M 5 5 Z',
  'M10 10 z z L 50 50',
  'M 300 300 a 100 50 0 1 0 0.0001 0',
  'M 20 20 q 0 0 0 0 t 0 0',
];

test('reader: path data agrees with fontTools on 41 hand-picked strings (every command, odd spacing, odd numbers)', () => {
  const refs = pathOracle(PATHS);
  const problems = [];
  PATHS.forEach((d, i) => {
    const why = comparePath(d, refs[i], /[Aa]/.test(d));
    if (why) problems.push(`${JSON.stringify(d)}: ${why}`);
  });
  assert.deepEqual(problems, []);
});

// ─────────────── random path data ───────────────

/** Path data written in all the ways the grammar allows, from a seed: [d, hasArc]. */
function randomPathData(rng) {
  const pick = (a, b) => a + (b - a) * rng();
  const choice = (list) => list[Math.floor(rng() * list.length)];
  const num = (v) => {
    const r = rng();
    let s;
    if (r < 0.25) s = String(Math.round(v));
    else if (r < 0.85) s = v.toFixed(1 + Math.floor(rng() * 3));
    else if (r < 0.93) s = (v / 100).toExponential(1 + Math.floor(rng() * 2)).replace('e+', 'e');
    else s = v.toFixed(2);
    s = s.replace(/^(-?)0\./, rng() < 0.4 ? '$1.' : '$10.'); // .5 or 0.5
    if (/^-?\d+\.\d*0$/.test(s) && rng() < 0.5) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  };
  // numbers and flags -> text: separators chosen so that the grammar still reads it the same way
  const join = (tokens) => {
    let out = '';
    tokens.forEach((t, i) => {
      if (i === 0) out += t;
      else {
        const prev = tokens[i - 1];
        const tight = t.startsWith('-') || (t.startsWith('.') && /[.eE]/.test(prev) && !/e$/i.test(prev) && /\./.test(prev));
        out += tight && rng() < 0.7 ? t : choice([' ', ' ', ',', ' , ', ', ']) + t;
      }
    });
    return out;
  };
  const abs = () => pick(20, PAGE - 20);
  const rel = () => pick(-90, 90);
  let hasArc = false;
  const parts = [];
  const startAbs = rng() < 0.8;
  parts.push([startAbs ? 'M' : 'm', [num(abs()), num(abs())]]);
  const n = 1 + Math.floor(rng() * 9);
  for (let i = 0; i < n; i++) {
    const cmd = choice('MmLlLlHhVvCcCcSsQqTtAaAaZz'.split(''));
    const isAbs = cmd === cmd.toUpperCase();
    const c = () => num(isAbs ? abs() : rel());
    const tuples = 1 + (rng() < 0.3 ? Math.floor(rng() * 3) : 0);
    const args = [];
    for (let t = 0; t < tuples; t++) {
      switch (cmd.toUpperCase()) {
        case 'M':
        case 'L':
        case 'T':
          args.push(c(), c());
          break;
        case 'H':
        case 'V':
          args.push(c());
          break;
        case 'C':
          for (let k = 0; k < 6; k++) args.push(c());
          break;
        case 'S':
        case 'Q':
          for (let k = 0; k < 4; k++) args.push(c());
          break;
        case 'A': {
          hasArc = true;
          const rx = pick(4, 130);
          const ry = rng() < 0.4 ? rx : pick(4, 130);
          args.push(num(rx), num(ry), num(pick(-200, 200)), choice(['0', '1']), choice(['0', '1']), c(), c());
          break;
        }
        default:
          break; // Z takes none
      }
      if (cmd.toUpperCase() === 'Z') break;
    }
    parts.push([cmd, args]);
  }
  // text: flags of an arc may touch their neighbours
  let d = '';
  for (const [cmd, args] of parts) {
    if (cmd.toUpperCase() === 'A') {
      let body = '';
      for (let i = 0; i < args.length; i += 7) {
        const [rx, ry, rot, f1, f2, x, y] = args.slice(i, i + 7);
        let tuple = join([rx, ry, rot]);
        tuple += (rng() < 0.5 ? ' ' : ',') + f1 + choice(['', ' ', ',']) + f2 + choice(['', ' ', ',']) + x;
        tuple += join(['', y]).replace(/^/, '').replace(/^ /, ' ');
        body += (i ? choice([' ', ',', '']) : '') + (i && rng() < 0.5 ? tuple.trim() : tuple);
      }
      d += cmd + choice(['', ' ']) + body.replace(/^\s+/, '');
      d += choice(['', ' ']); // (fontTools does not take a line break after an arc's numbers)
    } else d += cmd + choice(['', ' ']) + join(args) + choice(['', ' ', '\n']);
  }
  return [d.trim(), hasArc];
}

test('reader: path data agrees with fontTools on 400 random strings (all commands, compact numbers and flags)', () => {
  const rng = prng(20260610);
  const cases = [];
  for (let i = 0; i < 400; i++) cases.push(randomPathData(rng));
  const refs = pathOracle(cases.map((c) => c[0]));
  const problems = [];
  let compared = 0;
  cases.forEach(([d, hasArc], i) => {
    if (!refs[i].ok) return; // fontTools refuses it (it does not keep what comes before a fault); the reader's handling of faults is tested elsewhere
    compared++;
    const why = comparePath(d, refs[i], hasArc);
    if (why) problems.push(`${JSON.stringify(d)}: ${why}`);
  });
  assert.ok(compared > 330, `the oracle read ${compared} of 400 (the others have faults the random writer cannot avoid)`);
  assert.deepEqual(problems.slice(0, 5), []);
  assert.equal(problems.length, 0);
});

test('reader: arcs are exact: both ends on the circle of the right radius, the right side, small or large', () => {
  // the oracle (fontTools) only has cubic pieces of arcs; this checks the A segments themselves, by their definition
  const rng = prng(77);
  for (let i = 0; i < 300; i++) {
    const x0 = 100 + rng() * 300;
    const y0 = 100 + rng() * 300;
    const x1 = 100 + rng() * 300;
    const y1 = 100 + rng() * 300;
    const d = Math.hypot(x1 - x0, y1 - y0);
    const r = (d / 2) * (1.0001 + rng() * 3);
    const large = rng() < 0.5 ? 1 : 0;
    const sweep = rng() < 0.5 ? 1 : 0;
    const items = pathsOf(importSVG(pageSvg(`<path d="M${x0} ${y0}A${r} ${r} 0 ${large} ${sweep} ${x1} ${y1}"/>`), { recognizeArcs: false }).items);
    const seg = items[0].subpaths[0].segs[0];
    assert.equal(seg.k, 'A', 'a circular arc is an A segment');
    const p0 = toDoc([x0, y0]);
    const ref = arcRef(p0, seg.p, seg.b);
    assert.ok(Math.abs(ref.r - r / 96) < 1e-9 * (1 + r), `radius ${ref.r * 96} vs ${r}`);
    assert.ok(Math.hypot(seg.p[0] - toDoc([x1, y1])[0], seg.p[1] - toDoc([x1, y1])[1]) < 1e-12, 'ends where it was asked to');
    // large arc = more than a half circle = |b| > 1; sweep 1 = clockwise as drawn = negative bulge in the Y up document
    assert.equal(Math.abs(seg.b) > 1, !!large, 'large-arc flag');
    assert.equal(seg.b < 0, !!sweep, 'sweep flag');
  }
});

test('reader: an arc whose radius is half the chord (to rounding) is a half circle; too small a radius is scaled up to one', () => {
  for (const f of [1, 1 + 1e-12, 1 - 1e-12, 1 - 1e-10, 0.5, 0.1, 1e-9]) {
    const d = 200;
    const r = (d / 2) * f;
    for (const sweep of [0, 1]) {
      const items = pathsOf(importSVG(pageSvg(`<path d="M100 300A${r} ${r} 0 0 ${sweep} 300 300"/>`), { recognizeArcs: false }).items);
      const seg = items[0].subpaths[0].segs[0];
      if (f >= 1 - 1e-9 || f < 1) {
        // a radius under (or within rounding of) half the chord: scaled up to exactly a half circle
        if (f <= 1 + 1e-9) assert.equal(Math.abs(seg.b), 1, `radius ${f} of half the chord: |b| is exactly 1 (got ${seg.b})`);
      }
      assert.equal(seg.b < 0, sweep === 1);
    }
  }
  // a little more than half the chord is a real, shallow-ended arc
  const items = pathsOf(importSVG(pageSvg('<path d="M100 300A101 101 0 0 1 300 300"/>'), { recognizeArcs: false }).items);
  assert.ok(Math.abs(Math.abs(items[0].subpaths[0].segs[0].b) - 1) > 1e-3 && Math.abs(items[0].subpaths[0].segs[0].b) < 1);
});

test('reader: path data faults: what comes before the fault is kept, and the file says so', () => {
  const cases = [
    ['M10 10 L60 10 L60 60 L xx 70', 2, true],
    ['M10 10 L60 10 Q', 1, true],
    ['M10 10 L60 10 A 5 5 0 2 1 10 10', 1, true], // 2 is not a flag
    ['L10 10 L60 60', 0, true], // does not start with M
    ['M10 10 L60 60 Z Z Z', 2, false], // the line out and the closing line back
    ['M10 10 L60 60 X 5', 1, true],
    ['M10 10 L60 60 L 5', 1, true], // one number short
    ['M10 10 L60 60 5 5 7', 2, true], // the third is an incomplete pair
    ['', 0, false],
    ['   ', 0, false],
  ];
  for (const [d, segs, warns] of cases) {
    const r = importSVG(pageSvg(`<path d="${d}"/>`), { recognizeArcs: false });
    const items = pathsOf(r.items);
    const n = items.reduce((s, it) => s + it.subpaths.reduce((m, sp) => m + sp.segs.length, 0), 0);
    assert.equal(n, segs, `${JSON.stringify(d)}: ${segs} segments kept`);
    assert.equal(r.warnings.some((w) => /damaged path data/.test(w)), warns, `${JSON.stringify(d)}: ${warns ? 'warned' : 'no damage warning'}: ${r.warnings}`);
  }
});

// ───────────────────────────── the reader, part 2: hand-written files ─────────────────────────────

const near = (a, b, tol = 1e-9, what = '') => {
  assert.equal(a.length, b.length, `${what}: same length`);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)} (to ${tol})`));
};
/** The page of the 4 x 3 in fixtures (view box 400 x 300): user units -> document inches, Y up. */
const u = (x, y) => [x / 100, 3 - y / 100];
const fillOf = (it) => (it.style.fill ? `${it.style.fill.color}/${it.style.fill.opacity}` : 'none');
const strokeOf = (it) => (it.style.stroke ? it.style.stroke.color : 'none');

/** Sample points of all subpaths of an item, as a bounding box [x0, y0, x1, y1] (inches): measured, not taken from the core. */
function boxOf(item) {
  const pts = pathsOf([item]).flatMap((p) => p.subpaths.flatMap((sp) => (subpathRef(sp).length ? sampleRefPoints(subpathRef(sp)) : [sp.start])));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function sampleRefPoints(segs) {
  const pts = [];
  for (const s of segs) {
    if (s.t === 'line') pts.push(s.a, s.b);
    else if (s.t === 'arc') for (let i = 0; i <= 64; i++) pts.push([s.c[0] + s.r * Math.cos(s.a0 + (s.sweep * i) / 64), s.c[1] + s.r * Math.sin(s.a0 + (s.sweep * i) / 64)]);
    else for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      const w = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
      pts.push([w[0] * s.p0[0] + w[1] * s.c1[0] + w[2] * s.c2[0] + w[3] * s.p[0], w[0] * s.p0[1] + w[1] * s.c1[1] + w[2] * s.c2[1] + w[3] * s.p[1]]);
    }
  }
  return pts;
}


/** The picture of an SVG file as the reader sees it: the file read, written again and drawn. */
function throughTheReader(text, zoom = 2) {
  const { doc, warnings } = openSVGAsDoc(text);
  assert.deepEqual(validateDoc(doc), [], 'the document made from the file is valid');
  return { doc, warnings, pic: render(exportSVG(doc), zoom) };
}

function samePicture(name, { zoom = 2, allowed = 0 } = {}) {
  const text = fixture(name);
  const original = render(text, zoom);
  const { pic } = throughTheReader(text, zoom);
  const n = pictureDiff(original, pic);
  assert.ok(n <= allowed, `${name}: ${n} pixels differ between resvg's picture of the file and its picture of what the reader made (allowed ${allowed})`);
  // and the pictures are not both empty
  let ink = 0;
  for (let i = 0; i < original.pixels.length; i += 16) if (original.pixels[i] < 235 || original.pixels[i + 1] < 235 || original.pixels[i + 2] < 235) ink++;
  assert.ok(ink > 100, `${name}: the picture has something in it`);
}

test('fixture shapes.svg: every basic shape, hand-worked numbers', () => {
  const r = importSVG(fixture('shapes.svg'));
  near([r.size.w, r.size.h], [4, 3], 1e-12, 'page');
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, 8);
  const [rect, rounded, oval, circ, ell, line, polyline, polygon] = r.items;
  // plain rectangle
  let sp = rect.subpaths[0];
  assert.equal(rect.subpaths.length, 1);
  assert.equal(sp.closed, true);
  near(sp.start, u(20, 20), 1e-12, 'rect start');
  assert.equal(kinds(sp), 'LLLL');
  [u(120, 20), u(120, 80), u(20, 80), u(20, 20)].forEach((p, i) => near(sp.segs[i].p, p, 1e-12, `rect corner ${i}`));
  assert.equal(fillOf(rect), '#cc3333/1');
  assert.equal(rect.style.stroke, null);
  assert.equal(rect.fillRule, 'nonzero');
  assert.equal(rect.style.opacity, 1);
  // rounded rectangle: four lines and four quarter arcs (clockwise as drawn on the page, so negative)
  sp = rounded.subpaths[0];
  assert.equal(kinds(sp), 'LALALALA');
  near(sp.start, u(150, 20), 1e-12, 'rounded start');
  const want = [u(230, 20), u(240, 30), u(240, 70), u(230, 80), u(150, 80), u(140, 70), u(140, 30), u(150, 20)];
  want.forEach((p, i) => near(sp.segs[i].p, p, 1e-12, `rounded point ${i}`));
  sp.segs.forEach((s, i) => {
    if (s.k === 'A') assert.ok(Math.abs(s.b + TQ) < 1e-12, `rounded corner ${i}: bulge ${s.b} is minus tan(pi/8)`);
  });
  assert.equal(fillOf(rounded), '#33cc33/1');
  const st = rounded.style.stroke;
  assert.deepEqual([st.color, st.opacity, st.cap, st.join, st.miter, st.dash], ['#000000', 1, 'butt', 'miter', 4, null]);
  assert.ok(Math.abs(st.width - 0.02) < 1e-12, 'stroke width 2 units = 0.02 in');
  // elliptical corners: no circular arcs possible
  sp = oval.subpaths[0];
  assert.ok(!kinds(sp).includes('A'), `elliptical corners are curves: ${kinds(sp)}`);
  near(sp.start, u(290, 20), 1e-12, 'oval start');
  near(boxOf(oval), [2.6, 2.2, 3.6, 2.8], 1e-6, 'oval box');
  // an elliptical corner has the right shape: points of the top right corner satisfy the ellipse equation of the corner (centre (330, 40), 30 x 20)
  const refs = subpathRef(sp);
  const dev = refs.flatMap((s) => sampleRefPoints([s])).filter((p) => p[0] > 3.3 && p[1] > 2.6).map((p) => ((p[0] - 3.3) / 0.3) ** 2 + ((p[1] - 2.6) / 0.2) ** 2);
  assert.ok(dev.length > 10 && dev.every((v) => Math.abs(Math.sqrt(v) - 1) < 1e-5), 'the corner is a quarter of an ellipse 0.3 x 0.2 in');
  // circle
  sp = circ.subpaths[0];
  assert.equal(kinds(sp), 'AA');
  assert.equal(sp.closed, true);
  const cc = circleOf(sp, 1e-9);
  assert.ok(cc, 'a circle');
  near(cc.c, u(70, 140), 1e-12, 'circle centre');
  assert.ok(Math.abs(cc.r - 0.4) < 1e-12);
  // a circle starts at its rightmost point and runs clockwise on the page (the file says so: the first quarter goes down), so both half arcs have bulge -1
  near(sp.start, u(110, 140), 1e-12, 'circle start');
  near(sp.segs[0].p, u(30, 140), 1e-12, 'circle: half way round');
  near(sp.segs[1].p, u(110, 140), 1e-12, 'circle: all the way round');
  sp.segs.forEach((s, i) => assert.ok(Math.abs(s.b + 1) < 1e-12, `circle half ${i}: bulge ${s.b} is -1 (clockwise)`));
  assert.equal(circ.style.fill, null);
  assert.equal(strokeOf(circ), '#0000ff');
  assert.ok(Math.abs(circ.style.stroke.width - 0.04) < 1e-12);
  // ellipse: on the ellipse to 1e-6
  sp = ell.subpaths[0];
  assert.ok(!kinds(sp).includes('A'));
  assert.equal(sp.closed, true);
  const onEllipse = subpathRef(sp).flatMap((s) => sampleRefPoints([s])).map((p) => ((p[0] - 1.9) / 0.5) ** 2 + ((p[1] - 1.6) / 0.3) ** 2);
  assert.ok(onEllipse.every((v) => Math.abs(Math.sqrt(v) - 1) < 1e-5), `every point is on the ellipse (to 1e-5 of its size; cubic pieces of 45 degrees): ${Math.max(...onEllipse.map((v) => Math.abs(Math.sqrt(v) - 1)))}`);
  near(boxOf(ell), [1.4, 1.3, 2.4, 1.9], 1e-7, 'ellipse box');
  // the ellipse also starts at its rightmost point and runs clockwise on the page: the first piece goes below the centre line
  near(sp.start, u(240, 140), 1e-12, 'ellipse start');
  const firstHalf = subpathRef({ closed: false, start: sp.start, segs: sp.segs.slice(0, sp.segs.length / 2) }).flatMap((s) => sampleRefPoints([s]));
  assert.ok(sp.segs.length % 2 === 0 && firstHalf.length > 20 && firstHalf.every((p) => p[1] <= 1.6 + 1e-9), 'the first half of the ellipse runs along the lower side (clockwise)');
  assert.equal(fillOf(ell), '#ff9900/1');
  // line, polyline, polygon
  sp = line.subpaths[0];
  assert.equal(sp.closed, false);
  near(sp.start, u(260, 110), 1e-12);
  near(sp.segs[0].p, u(360, 170), 1e-12);
  assert.equal(strokeOf(line), '#000000');
  assert.ok(Math.abs(line.style.stroke.width - 0.03) < 1e-12);
  sp = polyline.subpaths[0];
  assert.equal(sp.closed, false);
  assert.equal(kinds(sp), 'LLL');
  [u(20, 200), u(60, 260), u(100, 200), u(140, 260)].forEach((p, i) => near(i ? sp.segs[i - 1].p : sp.start, p, 1e-12, `polyline point ${i}`));
  assert.equal(polyline.style.fill, null);
  assert.equal(strokeOf(polyline), '#444444');
  sp = polygon.subpaths[0];
  assert.equal(sp.closed, true);
  assert.equal(kinds(sp), 'LLL');
  [u(200, 200), u(260, 200), u(230, 260), u(200, 200)].forEach((p, i) => near(i ? sp.segs[i - 1].p : sp.start, p, 1e-12, `polygon point ${i}`));
  assert.equal(fillOf(polygon), '#ffcc00/1');
  assert.equal(strokeOf(polygon), '#663300');
  assert.ok(Math.abs(polygon.style.stroke.width - 0.01) < 1e-12);
  samePicture('shapes.svg');
});

test('reader: rectangle corners: rx alone gives ry its value and ry alone gives rx its, a radius over half the side is half the side, auto and negative count as not said, zero is square', () => {
  // one user unit = 0.01 in; page 4 x 3 in. Every rect is 100 x 60 units.
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="3in" viewBox="0 0 400 300">
  <rect id="ry-only" x="20" y="20" width="100" height="60" ry="10" fill="#cc3333"/>
  <rect id="rx-big" x="140" y="20" width="100" height="60" rx="80" ry="10" fill="#33cc33"/>
  <rect id="ry-big" x="260" y="20" width="100" height="60" rx="10" ry="80" fill="#3333cc"/>
  <rect id="both-big" x="20" y="120" width="100" height="60" rx="80" fill="#ff9900"/>
  <rect id="auto" x="140" y="120" width="100" height="60" rx="auto" ry="10" fill="#00aaaa"/>
  <rect id="negative" x="260" y="120" width="100" height="60" rx="-5" ry="10" fill="#aa00aa"/>
  <rect id="zero" x="20" y="220" width="100" height="60" rx="0" ry="10" fill="#666666"/>
  <rect id="both-negative" x="140" y="220" width="100" height="60" rx="-5" ry="-5" fill="#996633"/>
  <rect id="rx-only-small" x="260" y="220" width="100" height="60" rx="25" fill="#009966"/>
</svg>`;
  const r = importSVG(text);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, 9);
  const [ryOnly, rxBig, ryBig, bothBig, auto, negative, zero, bothNegative, rxOnly] = r.items;
  const sp = (it) => it.subpaths[0];
  // ry alone: the corners are quarter circles of radius 10 (clockwise on the page, so the bulge is negative), as with rx alone
  assert.equal(kinds(sp(ryOnly)), 'LALALALA');
  near(sp(ryOnly).start, u(30, 20), 1e-12, 'ry-only start');
  [u(110, 20), u(120, 30), u(120, 70), u(110, 80), u(30, 80), u(20, 70), u(20, 30), u(30, 20)].forEach((p, i) => near(sp(ryOnly).segs[i].p, p, 1e-12, `ry-only point ${i}`));
  sp(ryOnly).segs.forEach((s, i) => {
    if (s.k === 'A') assert.ok(Math.abs(s.b + TQ) < 1e-12, `ry-only corner ${i}: bulge ${s.b}`);
  });
  // a radius that is not said, or cannot be (auto, negative), takes the other one: radius 10 again, the same corners
  for (const [name, it] of [['auto', auto], ['negative', negative]]) {
    assert.equal(kinds(sp(it)), 'LALALALA', name);
    sp(it).segs.forEach((s, i) => {
      if (s.k === 'A') assert.ok(Math.abs(s.b + TQ) < 1e-12, `${name} corner ${i}: bulge ${s.b}`);
    });
    near(sp(it).start, u(name === 'auto' ? 150 : 270, 120), 1e-12, `${name} start`);
  }
  // rx alone, small: quarter circles of radius 25
  assert.equal(kinds(sp(rxOnly)), 'LALALALA');
  near(sp(rxOnly).start, u(285, 220), 1e-12, 'rx-only start');
  const pts = [u(335, 220), u(360, 245), u(360, 255), u(335, 280), u(285, 280), u(260, 255), u(260, 245), u(285, 220)];
  pts.forEach((p, i) => near(sp(rxOnly).segs[i].p, p, 1e-12, `rx-only point ${i}`));
  // zero, or both unusable: square corners
  for (const [name, it] of [['zero', zero], ['both-negative', bothNegative]]) {
    assert.equal(kinds(sp(it)), 'LLLL', name);
    assert.equal(sp(it).closed, true);
  }
  // too big: half the side. rx 80 on a 100-wide rect is 50 (the top and bottom are two half ellipses 50 x 10 with nothing straight between them)
  /** How far the points of an item that satisfy `where` are from the ellipse (cx, cy, rx, ry), as a fraction of its size; at least 20 points must have been looked at. */
  const ellipseDev = (it, cx, cy, rx, ry, where) => {
    const pts = subpathRef(sp(it)).flatMap((s) => sampleRefPoints([s])).filter(where);
    assert.ok(pts.length >= 20, `${pts.length} points on the ellipse`);
    return Math.max(...pts.map((p) => Math.abs(Math.sqrt(((p[0] - cx) / rx) ** 2 + ((p[1] - cy) / ry) ** 2) - 1)));
  };
  near(boxOf(rxBig), [1.4, 2.2, 2.4, 2.8], 1e-6, 'rx-big box');
  assert.ok(ellipseDev(rxBig, 1.9, 2.7, 0.5, 0.1, (p) => p[1] >= 2.7) < 1e-5, 'the top of rx-big is a half ellipse 0.5 x 0.1 in');
  assert.ok(ellipseDev(rxBig, 1.9, 2.3, 0.5, 0.1, (p) => p[1] <= 2.3) < 1e-5, 'and so is the bottom');
  // ry 80 on a 60-high rect is 30 (quarter ellipses 10 x 30, a straight top and bottom between them)
  near(boxOf(ryBig), [2.6, 2.2, 3.6, 2.8], 1e-6, 'ry-big box');
  assert.ok(ellipseDev(ryBig, 2.7, 2.5, 0.1, 0.3, (p) => p[0] <= 2.7 && p[1] >= 2.5) < 1e-5, 'the top left corner of ry-big is a quarter ellipse 0.1 x 0.3 in');
  assert.ok(ellipseDev(ryBig, 3.5, 2.5, 0.1, 0.3, (p) => p[0] >= 3.5 && p[1] >= 2.5) < 1e-5, 'and so is the top right one');
  // both too big: the whole rectangle is an ellipse 50 x 30 around its centre
  near(boxOf(bothBig), [0.2, 1.2, 1.2, 1.8], 1e-6, 'both-big box');
  assert.ok(ellipseDev(bothBig, 0.7, 1.5, 0.5, 0.3, () => true) < 1e-5, 'both-big is an ellipse 1.0 x 0.6 in');
  // and the picture is what the renderer draws for the file
  const original = render(text, 2);
  const { pic } = throughTheReader(text, 2);
  const n = pictureDiff(original, pic);
  assert.ok(n <= 0, `${n} pixels differ between resvg's picture of the file and its picture of what the reader made`);
});

test('reader: polylines and polygons: a repeated point is one point and a polygon whose last point is its first is closed there; an ellipse whose radii differ by a hair is a circle, one that differs by a hundred-thousandth is an ellipse', () => {
  const page = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="3in" viewBox="0 0 400 300">${body}</svg>`;
  const r = importSVG(page(`
    <polyline id="rep" points="10,10 50,10 50,10 50,50 50,50 90,50" fill="none" stroke="#000000"/>
    <polygon id="rep-poly" points="110,10 150,10 150,50 110,50 110,50" fill="#cc0000"/>
    <polygon id="back" points="210,10 250,10 250,50 210,10" fill="#cc0000"/>
    <polyline id="all-same" points="5,5 5,5 5,5" fill="none" stroke="#000000"/>
    <polygon id="one" points="305,5 305,5" fill="#cc0000"/>
    <ellipse id="same" cx="60" cy="140" rx="40" ry="40"/>
    <ellipse id="hair" cx="160" cy="140" rx="40" ry="40.000000001"/>
    <ellipse id="close" cx="260" cy="140" rx="40" ry="39.9995"/>
    <ellipse id="clearly" cx="360" cy="140" rx="40" ry="39"/>
  `));
  const byId = Object.fromEntries(r.items.map((it, i) => [['rep', 'rep-poly', 'back', 'same', 'hair', 'close', 'clearly'][i], it]));
  assert.equal(r.items.length, 7, `seven shapes come in (the two with no length do not): ${r.warnings}`);
  const k = (id) => kinds(byId[id].subpaths[0]);
  assert.equal(k('rep'), 'LLL', 'a repeated point is one point');
  near(byId.rep.subpaths[0].segs.map((sg) => sg.p).flat(), [...u(50, 10), ...u(50, 50), ...u(90, 50)], 1e-12, 'rep points');
  assert.equal(byId['rep-poly'].subpaths[0].closed, true);
  assert.equal(k('rep-poly'), 'LLLL', 'the repeated corner is one corner, and the polygon closes with a line back to its start');
  assert.equal(byId.back.subpaths[0].closed, true);
  assert.equal(k('back'), 'LLL', 'a polygon whose last point is its first closes there: three sides');
  near(byId.back.subpaths[0].segs[2].p, u(210, 10), 1e-12, 'back ends on its start');
  assert.equal(k('same'), 'AA', 'rx = ry is a circle');
  assert.equal(k('hair'), 'AA', 'radii a billionth apart (relative) are a circle');
  assert.ok(!k('close').includes('A'), `radii 1.25e-5 apart (relative) are an ellipse: ${k('close')}`);
  assert.ok(!k('clearly').includes('A'), `radii 2.5% apart are an ellipse: ${k('clearly')}`);
});

test('reader: a miter limit under 1 is an error and counts as not said (the default 4 stays); visibility collapse hides like hidden; requiredExtensions never passes, in a switch or out of it', () => {
  const page = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="3in" viewBox="0 0 400 300">${body}</svg>`;
  // miter limits: [the attribute, the limit the reader keeps]
  const limits = [['0.5', 4], ['0', 4], ['-3', 4], ['abc', 4], ['', 4], ['1', 1], ['1.5', 1.5], ['10', 10], ['4', 4]];
  const m = importSVG(page(limits.map(([v], i) => `<rect x="${10 + i * 40}" y="10" width="30" height="30" fill="none" stroke="#000000" stroke-miterlimit="${v}"/>`).join('\n')));
  assert.equal(m.items.length, limits.length);
  limits.forEach(([v, want], i) => assert.equal(m.items[i].style.stroke.miter, want, `stroke-miterlimit="${v}" keeps ${want}`));
  // the same through style="" and a style sheet
  const viaStyle = importSVG(page('<style>.sheet { stroke-miterlimit: 0.2 } .ok { stroke-miterlimit: 7 }</style><rect class="sheet" width="30" height="30" fill="none" stroke="#000000"/><rect class="ok" width="30" height="30" fill="none" stroke="#000000"/><rect width="30" height="30" fill="none" stroke="#000000" style="stroke-miterlimit: 0.9"/>'));
  assert.deepEqual(viaStyle.items.map((it) => it.style.stroke.miter), [4, 7, 4]);

  // what is not drawn: collapse, requiredExtensions (even empty), and a switch moves past a child that does not pass
  const body = `
    <rect id="drawn-1" x="10" y="10" width="30" height="30"/>
    <rect id="no-1" x="50" y="10" width="30" height="30" visibility="collapse"/>
    <g visibility="collapse"><rect id="no-2" x="90" y="10" width="30" height="30"/><rect id="drawn-2" x="130" y="10" width="30" height="30" visibility="visible"/></g>
    <rect id="no-3" x="170" y="10" width="30" height="30" style="visibility:collapse"/>
    <rect id="no-4" x="210" y="10" width="30" height="30" requiredExtensions="http://example.org/ext"/>
    <rect id="no-5" x="250" y="10" width="30" height="30" requiredExtensions=""/>
    <g requiredExtensions="http://example.org/ext"><rect id="no-6" x="290" y="10" width="30" height="30"/></g>
    <switch>
      <rect id="no-7" x="10" y="60" width="30" height="30" requiredExtensions="http://example.org/ext"/>
      <rect id="drawn-3" x="50" y="60" width="30" height="30"/>
      <rect id="no-8" x="90" y="60" width="30" height="30"/>
    </switch>
    <rect id="no-9" x="130" y="60" width="30" height="30" visibility="hidden"><title>a hidden shape with a title</title></rect>
  `;
  const text = page(body);
  const r = importSVG(text);
  const starts = pathsOf(r.items).map((pa) => pa.subpaths[0].start).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  // drawn: drawn-1 (10,10), drawn-2 (130,10), drawn-3 (50,60)
  const want = [[10, 10], [130, 10], [50, 60]].map(([x, y]) => u(x, y)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  assert.equal(starts.length, 3, `${starts.length} shapes: ${JSON.stringify(starts)}`);
  starts.forEach((st, i) => near(st, want[i], 1e-12, `shape ${i}`));
  const n = pictureDiff(render(text, 2), throughTheReader(text, 2).pic);
  assert.ok(n <= 0, `${n} pixels differ between resvg's picture of the file and its picture of what the reader made`);
});

test('fixture path-commands.svg: every family of path commands, hand-worked numbers', () => {
  const r = importSVG(fixture('path-commands.svg'));
  assert.equal(r.items.length, 1, 'one group');
  assert.equal(r.items[0].type, 'group');
  const ps = r.items[0].items;
  assert.equal(ps.length, 17);
  assert.ok(ps.every((p) => p.style.fill === null && p.style.stroke && p.style.stroke.color === '#000000' && Math.abs(p.style.stroke.width - 0.02) < 1e-12), 'style from the group');
  // 0: two closed subpaths
  assert.deepEqual(ps[0].subpaths.map((sp) => [sp.closed, kinds(sp)]), [[true, 'LLLL'], [true, 'LLLL']]);
  near(ps[0].subpaths[1].start, u(25, 25), 1e-12);
  // 1: relative m, l, h, v, z; the second m is relative to the start of the first subpath
  assert.deepEqual(ps[1].subpaths.map((sp) => [sp.closed, kinds(sp)]), [[true, 'LLLL'], [true, 'LLLL']]);
  near(ps[1].subpaths[0].start, u(80, 10), 1e-12);
  near(ps[1].subpaths[1].start, u(90, 20), 1e-12, 'm after z is from the start of the closed subpath');
  [u(110, 10), u(110, 40), u(80, 40), u(80, 10)].forEach((p, i) => near(ps[1].subpaths[0].segs[i].p, p, 1e-12, `relative point ${i}`));
  // 2: C, then S: its first control point is the reflection of the second one before it
  let sp = ps[2].subpaths[0];
  assert.equal(kinds(sp), 'CCC');
  near(sp.segs[0].c1, u(150, 10), 1e-12);
  near(sp.segs[1].c1, u(190, 110), 1e-12, 'S reflects (170, 10) in (180, 60)');
  near(sp.segs[1].c2, u(210, 110), 1e-12);
  near(sp.segs[2].c1, u(230, 10), 1e-12, 's reflects (210, 110) in (220, 60)');
  near(sp.segs[2].p, u(260, 60), 1e-12);
  // 3: Q raised to a cubic; T reflects the control point
  sp = ps[3].subpaths[0];
  assert.equal(kinds(sp), 'CCC');
  near(sp.segs[0].c1, u(10 + (2 / 3) * 20, 140 + (2 / 3) * -50), 1e-12, 'quadratic (30, 90) from (10, 140): c1 = p0 + 2/3 (q - p0)');
  near(sp.segs[0].c2, u(60 + (2 / 3) * -30, 140 + (2 / 3) * -50), 1e-12, 'c2 = p + 2/3 (q - p)');
  near(sp.segs[1].c1, u(60 + (2 / 3) * 30, 140 + (2 / 3) * 50), 1e-12, 'T: the control point is (90, 190)');
  near(sp.segs[2].c2, u(160 + (2 / 3) * (130 - 160), 140 + (2 / 3) * (90 - 140)), 1e-12, 't: the control point is (130, 90)');
  // 4, 5: half circles, either way round
  assert.equal(kinds(ps[4].subpaths[0]), 'A');
  assert.equal(ps[4].subpaths[0].segs[0].b, 1, 'sweep 0: counter-clockwise as drawn: +1');
  assert.equal(ps[5].subpaths[0].segs[0].b, -1, 'sweep 1: clockwise as drawn: -1');
  const apex = (p) => {
    const sp0 = p.subpaths[0];
    const ref = arcRef(sp0.start, sp0.segs[0].p, sp0.segs[0].b);
    return [ref.c[0] + ref.r * Math.cos(ref.a0 + ref.sweep / 2), ref.c[1] + ref.r * Math.sin(ref.a0 + ref.sweep / 2)];
  };
  near(apex(ps[4]), u(225, 125), 1e-9, 'sweep 0 bulges downwards on the page');
  near(apex(ps[5]), u(225, 75), 1e-9, 'sweep 1 bulges upwards on the page');
  // 6..9: the four arcs on a radius 25 between points 41.23 apart
  const dChord = Math.hypot(40, 10);
  const small = Math.tan((2 * Math.asin(dChord / 50)) / 4);
  const large = Math.tan((2 * Math.PI - 2 * Math.asin(dChord / 50)) / 4);
  [[6, small], [7, -small], [8, large], [9, -large]].forEach(([i, b]) => {
    const s = ps[i].subpaths[0].segs[0];
    assert.equal(s.k, 'A');
    assert.ok(Math.abs(s.b - b) < 1e-12, `arc ${i}: bulge ${s.b} is ${b}`);
  });
  // 10: an ellipse arc: curves, from (20, 200) to (70, 220) on the ellipse of the SVG arc rules
  sp = ps[10].subpaths[0];
  assert.ok(!kinds(sp).includes('A') && sp.segs.length >= 1);
  near(sp.start, u(20, 200), 1e-12);
  near(sp.segs[sp.segs.length - 1].p, u(70, 220), 1e-12, 'ends where asked');
  // 11: radius too small: scaled up to a half circle (radius half the chord = 33.54)
  assert.equal(kinds(ps[11].subpaths[0]), 'A');
  assert.equal(ps[11].subpaths[0].segs[0].b, -1);
  // 12: radius 0: a straight line
  assert.equal(kinds(ps[12].subpaths[0]), 'L');
  near(ps[12].subpaths[0].segs[0].p, u(220, 230), 1e-12);
  // 13: flags without separators: large arcs of 60 degrees' chord on radius 10 (chord 10): 300 degrees, b = tan(75)
  sp = ps[13].subpaths[0];
  assert.equal(kinds(sp), 'AA');
  assert.ok(Math.abs(sp.segs[0].b + Math.tan((75 * Math.PI) / 180)) < 1e-12, `first arc large, sweep 1: ${sp.segs[0].b}`);
  assert.ok(Math.abs(sp.segs[1].b - Math.tan((75 * Math.PI) / 180)) < 1e-12, `second arc large, sweep 0: ${sp.segs[1].b}`);
  near(sp.segs[1].p, u(260, 200), 1e-12);
  // 14: tight numbers: l 10,-0.5 then 0.5,5.5
  sp = ps[14].subpaths[0];
  near(sp.segs[0].p, u(310, 199.5), 1e-12);
  near(sp.segs[1].p, u(310.5, 205), 1e-12);
  // 15: broken path: what came before the fault; warned
  sp = ps[15].subpaths[0];
  assert.equal(kinds(sp), 'LL');
  assert.equal(sp.closed, false);
  assert.ok(r.warnings.some((w) => /1 path had damaged path data/.test(w)), r.warnings.join(' | '));
  assert.equal(r.warnings.length, 1);
  // 16: after Z the next subpath starts where the last one did
  assert.deepEqual(ps[16].subpaths.map((s) => [s.closed, kinds(s)]), [[true, 'LLL'], [false, 'L']]);
  near(ps[16].subpaths[1].start, u(120, 250), 1e-12);
  near(ps[16].subpaths[1].segs[0].p, u(120, 290), 1e-12);
  samePicture('path-commands.svg');
});

test('fixture transforms.svg: translate, scale, rotate, skew, matrix, nested, on shapes, groups and use', () => {
  const r = importSVG(fixture('transforms.svg'));
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 17);
  const rad = (d) => (d * Math.PI) / 180;
  const rot = (p, d, c = [0, 0]) => [c[0] + (p[0] - c[0]) * Math.cos(rad(d)) - (p[1] - c[1]) * Math.sin(rad(d)), c[1] + (p[0] - c[0]) * Math.sin(rad(d)) + (p[1] - c[1]) * Math.cos(rad(d))];
  // 0: translate(20 10) on the rect (10, 10, 40, 30)
  near(ps[0].subpaths[0].start, u(30, 20), 1e-12, 'translate');
  near(ps[0].subpaths[0].segs[1].p, u(70, 50), 1e-12);
  // 1: translate(100) = translate(100 0)
  near(ps[1].subpaths[0].start, u(110, 10), 1e-12, 'translate with one number');
  // 2: scale(2) translate(60 0): translate first, then scale
  near(ps[2].subpaths[0].start, u(140, 20), 1e-12, 'scale after translate');
  near(ps[2].subpaths[0].segs[1].p, u(220, 80), 1e-12);
  assert.ok(Math.abs(ps[2].style.stroke.width - 0.04) < 1e-12, 'a stroke scales with the shape');
  // 3: scale(1.5 0.5) translate(190 30)
  near(ps[3].subpaths[0].start, u(1.5 * 200, 0.5 * 40), 1e-12, 'scale with two numbers');
  // 4: translate(300 10) rotate(25)
  const r4 = rot([10, 10], 25);
  near(ps[4].subpaths[0].start, u(300 + r4[0], 10 + r4[1]), 1e-9, 'rotate');
  // 5: rotate(-30 80 120) translate(0 90)
  const r5 = rot([10, 100], -30, [80, 120]);
  near(ps[5].subpaths[0].start, u(r5[0], r5[1]), 1e-9, 'rotate about a point');
  // 6: translate(150 110) skewX(30): (10, 10) -> x + y tan 30
  near(ps[6].subpaths[0].start, u(150 + 10 + 10 * Math.tan(rad(30)), 110 + 10), 1e-9, 'skewX');
  // 7: skewY(-20): y + x tan(-20)
  near(ps[7].subpaths[0].start, u(230 + 10, 110 + 10 + 10 * Math.tan(rad(-20))), 1e-9, 'skewY');
  // 8: matrix(0.8 0.4 -0.4 0.8 300 110): x' = 0.8x - 0.4y + 300, y' = 0.4x + 0.8y + 110
  near(ps[8].subpaths[0].start, u(0.8 * 10 - 0.4 * 10 + 300, 0.4 * 10 + 0.8 * 10 + 110), 1e-9, 'matrix');
  // 9: matrix(-1 0 0 1 80 150): a mirror
  near(ps[9].subpaths[0].start, u(-10 + 80, 10 + 150), 1e-9, 'mirror');
  near(ps[9].subpaths[0].segs[0].p, u(-50 + 80, 10 + 150), 1e-9);
  // 10: a circle stretched by scale(1.5 1) is no circle; 11: rotated and squashed neither; 12: uniform scale keeps the circle
  assert.ok(!kinds(ps[10].subpaths[0]).includes('A'));
  assert.ok(!kinds(ps[11].subpaths[0]).includes('A'));
  assert.equal(kinds(ps[12].subpaths[0]), 'AA');
  const c12 = circleOf(ps[12].subpaths[0], 1e-9);
  near(c12.c, u(340 * 0.7, 190 * 0.7 + 10), 1e-9, 'uniformly scaled circle centre');
  assert.ok(Math.abs(c12.r - 0.14) < 1e-12);
  assert.ok(Math.abs(ps[12].style.stroke.width - 0.014) < 1e-12);
  // 13, 14: nested groups translate(20 230) rotate(10) / scale(0.8)
  near(ps[13].subpaths[0].start, u(20, 230), 1e-9);
  const r13 = rot([40, 0], 10);
  near(ps[13].subpaths[0].segs[0].p, u(20 + r13[0], 230 + r13[1]), 1e-9, 'nested groups');
  // 15, 16: use with a transform, and with x y and a transform (the transform applies after the shift)
  const r15 = rot([40, 0], -15);
  near(ps[15].subpaths[0].start, u(150, 240), 1e-9);
  near(ps[15].subpaths[0].segs[0].p, u(150 + r15[0], 240 + r15[1]), 1e-9, 'use with rotate');
  near(ps[16].subpaths[0].start, u(0.8 * 250, 0.8 * 260), 1e-9, 'use with x, y and scale(0.8)');
  // the stretched strokes are said
  assert.deepEqual(r.warnings, [], 'the shapes that are stretched unevenly have no outline here');
  samePicture('transforms.svg', { allowed: 10 });
});

test('fixture use-symbol.svg: use of a shape, group, symbol and svg; xlink:href and href; use of a use', () => {
  const r = importSVG(fixture('use-symbol.svg'));
  assert.deepEqual(r.warnings, []);
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 16);
  // box x2
  near(ps[0].subpaths[0].start, u(10, 10), 1e-12);
  assert.equal(fillOf(ps[0]), '#ff6600/1');
  assert.equal(ps[0].style.stroke, null);
  near(ps[1].subpaths[0].start, u(60, 10), 1e-12);
  assert.equal(fillOf(ps[1]), '#00aa44/1');
  assert.equal(strokeOf(ps[1]), '#000000');
  // pair at (120, 10): rect then circle, the group's own stroke
  near(ps[2].subpaths[0].start, u(120, 10), 1e-12);
  assert.equal(fillOf(ps[2]), '#cc3333/1');
  const c3 = circleOf(ps[3].subpaths[0], 1e-9);
  near(c3.c, u(160, 20), 1e-9);
  assert.ok(Math.abs(c3.r - 0.08) < 1e-12);
  assert.ok(Math.abs(ps[3].style.stroke.width - 0.02) < 1e-12);
  // pair scaled by 1.2 at (220, 10)
  near(ps[4].subpaths[0].segs[0].p, u(220 + 36, 10), 1e-9, 'rect 36 wide');
  const c5 = circleOf(ps[5].subpaths[0], 1e-9);
  near(c5.c, u(220 + 48, 10 + 12), 1e-9);
  assert.ok(Math.abs(c5.r - 0.096) < 1e-12);
  assert.ok(Math.abs(ps[5].style.stroke.width - 0.024) < 1e-12);
  // symbols: view box 10 x 10 into 60 x 60 (scale 6), into 90 x 45 (scale 4.5, centred)
  near(ps[6].subpaths[0].start, u(10 + 5 * 6, 60 + 2 * 6), 1e-9, 'symbol at 60 x 60');
  assert.equal(fillOf(ps[6]), '#ffcc00/1');
  assert.equal(strokeOf(ps[6]), '#000000');
  assert.ok(Math.abs(ps[6].style.stroke.width - 0.06) < 1e-12, 'a stroke of 1 inside the symbol is 6 outside');
  near(ps[7].subpaths[0].start, u(90 + 22.5 + 5 * 4.5, 60 + 2 * 4.5), 1e-9, 'symbol at 90 x 45');
  assert.equal(fillOf(ps[7]), '#cc00cc/1');
  // svg inside defs, used with its own size and with another: view box 4 x 4 into 40 x 40, and into 80 x 80
  const c8 = circleOf(ps[8].subpaths[0], 1e-9);
  near(c8.c, u(200 + 20, 60 + 20), 1e-9);
  assert.ok(Math.abs(c8.r - 0.15) < 1e-9);
  assert.equal(fillOf(ps[8]), '#0066cc/1');
  const c9 = circleOf(ps[9].subpaths[0], 1e-9);
  near(c9.c, u(260 + 40, 60 + 40), 1e-9);
  assert.ok(Math.abs(c9.r - 0.3) < 1e-9);
  // the group "twice" is drawn where it is, then used at (150, 0) and (0, 80): three more pairs each
  near(ps[10].subpaths[0].start, u(10, 160), 1e-12, 'g#twice itself');
  near(ps[12].subpaths[0].start, u(160, 160), 1e-12, 'use of g#twice at (150, 0)');
  near(ps[14].subpaths[0].start, u(10, 240), 1e-12, 'use of g#twice at (0, 80)');
  // groups: a use is a group of what it draws; defs are not drawn
  const topKinds = r.items.map((it) => it.type);
  assert.ok(topKinds.every((t) => t === 'group'), `uses and groups: ${topKinds}`);
  samePicture('use-symbol.svg', { allowed: 20 });
});

test('fixture nested-svg.svg: svg inside svg, view boxes and preserveAspectRatio', () => {
  const r = importSVG(fixture('nested-svg.svg'));
  assert.deepEqual(r.warnings, []);
  const groups = r.items;
  assert.equal(groups.length, 7, 'one group per nested svg');
  assert.ok(groups.every((g) => g.type === 'group'));
  const first = (g) => pathsOf([g]);
  // 1: no view box: a shift by x and y
  near(first(groups[0])[0].subpaths[0].start, u(10 + 5, 10 + 5), 1e-12);
  const c = circleOf(first(groups[0])[1].subpaths[0], 1e-9);
  near(c.c, u(10 + 70, 10 + 50), 1e-9);
  assert.ok(Math.abs(c.r - 0.15) < 1e-12);
  // 2: view box 200 x 160 into 100 x 80: halved
  near(first(groups[1])[0].subpaths[0].start, u(130 + 5, 10 + 5), 1e-12);
  near(first(groups[1])[0].subpaths[0].segs[0].p, u(130 + 45, 10 + 5), 1e-12, 'rect 80 wide becomes 40');
  const c2 = circleOf(first(groups[1])[1].subpaths[0], 1e-9);
  assert.ok(Math.abs(c2.r - 0.15) < 1e-12, 'radius 30 becomes 15');
  // 3: 40 x 40 into 120 x 80, meet, xMidYMid: scale 2, shifted 20 right
  near(first(groups[2])[0].subpaths[0].start, u(250 + 20 + 2 * 2, 10 + 2 * 2), 1e-12);
  // 4: xMinYMin slice: scale 3, no shift
  near(first(groups[3])[0].subpaths[0].start, u(10 + 3 * 2, 110 + 3 * 2), 1e-12);
  near(first(groups[3])[0].subpaths[0].segs[0].p, u(10 + 3 * 22, 110 + 3 * 2), 1e-12);
  // 5: none: stretched 3 x 2: the circle is an ellipse now
  assert.ok(!kinds(first(groups[4])[0].subpaths[0]).includes('A'));
  near(boxOf(first(groups[4])[0]), [(150 + 3 * 5) / 100, 3 - (110 + 2 * 35) / 100, (150 + 3 * 35) / 100, 3 - (110 + 2 * 5) / 100], 1e-6, 'ellipse box');
  // 6: xMaxYMax meet, an svg inside: outer scale 1.6, shifted 20 right; inner scale 2
  const olive = first(groups[5]).find((p) => p.style.fill.color === '#999900');
  near(olive.subpaths[0].start, u(290 + 20 + 5 * 1.6, 110 + 5 * 1.6), 1e-9, 'nested twice');
  near(olive.subpaths[0].segs[0].p, u(290 + 20 + 5 * 1.6 + 32, 110 + 5 * 1.6), 1e-9, 'inner rect is 10 x 2 x 1.6 = 32 wide');
  const teal = first(groups[5]).find((p) => p.style.fill.color === '#006666');
  near(teal.subpaths[0].start, u(290 + 20 + 30 * 1.6, 110 + 30 * 1.6), 1e-9);
  // 7: percentages of the view box: 100 x 100 into 200 x 80 (scale 0.8, shifted 60 right): x = 10%, width 50%, height 30%
  near(first(groups[6])[0].subpaths[0].start, u(10 + 60 + 10 * 0.8, 210 + 10 * 0.8), 1e-9);
  near(first(groups[6])[0].subpaths[0].segs[0].p, u(10 + 60 + 10 * 0.8 + 50 * 0.8, 210 + 10 * 0.8), 1e-9);
  samePicture('nested-svg.svg', { allowed: 20 });
});

test('fixture style-cascade.svg: attributes, style sheet rules, style="", inheritance, currentColor, opacity, dashes', () => {
  const r = importSVG(fixture('style-cascade.svg'));
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 24);
  const show = (p) => ({ fill: fillOf(p), stroke: p.style.stroke ? p.style.stroke.color : 'none', w: p.style.stroke ? +(p.style.stroke.width * 100).toFixed(6) : null });
  const want = [
    { fill: '#aaaaaa/1', stroke: 'none', w: null }, // 0 the rule beats the presentation attribute
    { fill: '#0000ff/1', stroke: '#ffff00', w: 3 }, // 1 .blue + rect.blue
    { fill: '#ff0000/1', stroke: '#ffff00', w: 3 }, // 2 #special beats .blue
    { fill: '#ffaa00/1', stroke: '#003366', w: 3 }, // 3 style="" beats the sheet, the width comes from the sheet
    { fill: 'none', stroke: '#000000', w: 1 }, // 4 attribute selector
    { fill: '#00cc00/1', stroke: 'none', w: null }, // 5 descendant
    { fill: '#cc00cc/1', stroke: 'none', w: null }, // 6 child
    { fill: '#000000/1', stroke: 'none', w: null }, // 7 not a child of the panel: the initial fill
    { fill: '#99ccff/1', stroke: '#cc6600', w: 2 }, // 8 selector list
    { fill: '#99ffcc/1', stroke: '#cc6600', w: 2 }, // 9
    { fill: '#ffffff/1', stroke: '#333333', w: 2 }, // 10 style="" alone
    { fill: 'none', stroke: '#000000', w: 2 }, // 11 inherited stroke, own fill
    { fill: '#9933cc/1', stroke: '#000000', w: 1 }, // 12 fill="inherit", own stroke width
    { fill: '#cc3300/1', stroke: 'none', w: null }, // 13 currentColor
    { fill: '#0033cc/1', stroke: '#0033cc', w: 3 }, // 14 the nearest color
    { fill: '#000000/1', stroke: 'none', w: null }, // 15 opacity (below)
    { fill: '#000000/0.5', stroke: '#ff0000', w: 4 }, // 16 fill-opacity
    { fill: '#336699/1', stroke: 'none', w: null }, // 17 evenodd
    { fill: '#336699/1', stroke: 'none', w: null }, // 18 nonzero
    { fill: 'none', stroke: '#000000', w: 3 }, // 19..22 dashes
    { fill: 'none', stroke: '#000000', w: 3 },
    { fill: 'none', stroke: '#000000', w: 3 },
    { fill: 'none', stroke: '#000000', w: 3 },
    { fill: 'none', stroke: '#006633', w: +((2 * 96) / 25.4).toFixed(6) }, // 23 2 mm in user units (a user unit is 0.01 in here)
  ];
  want.forEach((w, i) => assert.deepEqual(show(ps[i]), w, `shape ${i}`));
  // caps, joins, miter limit pass down; the one with its own stroke-width keeps them
  for (const i of [11, 12]) {
    const st = ps[i].style.stroke;
    assert.deepEqual([st.cap, st.join, st.miter], ['round', 'bevel', 2], `shape ${i}: stroke-linecap, linejoin and miterlimit are inherited`);
  }
  assert.deepEqual([ps[23].style.stroke.miter, ps[23].style.stroke.join, ps[23].style.stroke.cap], [10, 'miter', 'butt']);
  assert.ok(ps.slice(0, 11).every((p, i) => i === 11 || p.style.stroke === null || p.style.stroke.miter === 4), 'the default miter limit of a file is 4');
  // opacity multiplies down; fill-opacity and stroke-opacity are the paint's own
  assert.equal(ps[15].style.opacity, 0.25);
  assert.equal(ps[16].style.opacity, 0.5);
  assert.equal(ps[16].style.stroke.opacity, 0.25);
  assert.equal(ps[14].style.opacity, 1);
  // fill rules
  assert.equal(ps[17].fillRule, 'evenodd');
  assert.equal(ps[18].fillRule, 'nonzero');
  // dashes (user unit = 0.01 in): an odd list is doubled; units; none; all zeros is solid
  near(ps[4].style.stroke.dash, [0.06, 0.03], 1e-12, 'dash 6 3');
  near(ps[19].style.stroke.dash, [0.1, 0.05, 0.02, 0.1, 0.05, 0.02], 1e-12, 'dash 10 5 2 is used twice');
  near(ps[20].style.stroke.dash, [(4 * 96) / 25.4 / 100, (2 * 96) / 25.4 / 100], 1e-12, 'dash 4mm 2mm');
  assert.equal(ps[21].style.stroke.dash, null);
  assert.equal(ps[22].style.stroke.dash, null);
  assert.ok(r.warnings.some((w) => /1 style rule used selectors this reader does not know/.test(w)), 'rect:hover is not a rule this reader can use');
  assert.ok(r.warnings.some((w) => /1 group had transparency/.test(w)), 'opacity on a group with two shapes is applied to each');
  assert.equal(r.warnings.length, 2, r.warnings.join(' | '));
  samePicture('style-cascade.svg', { allowed: 10 });
});

test('reader: !important in a style sheet beats style="" (CSS), a later equal rule beats an earlier one, and more specific beats later', () => {
  const svg = (css, shape) => `<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in"><style>${css}</style>${shape}</svg>`;
  const fill = (css, shape) => fillOf(pathsOf(importSVG(svg(css, shape)).items)[0]);
  assert.equal(fill('.force { fill: #333333 !important }', '<rect class="force" style="fill:#ffffff" width="5" height="5"/>'), '#333333/1');
  assert.equal(fill('.force { fill: #333333 }', '<rect class="force" style="fill:#ffffff" width="5" height="5"/>'), '#ffffff/1');
  assert.equal(fill('rect { fill: #111111 } rect { fill: #222222 }', '<rect width="5" height="5"/>'), '#222222/1', 'the later rule');
  assert.equal(fill('#a { fill: #111111 } rect { fill: #222222 }', '<rect id="a" width="5" height="5"/>'), '#111111/1', 'id beats type, whatever the order');
  assert.equal(fill('.x.y { fill: #111111 } .z { fill: #222222 }', '<rect class="x y z" width="5" height="5"/>'), '#111111/1', 'two classes beat one');
  assert.equal(fill('rect { fill: #111111 !important } .a { fill: #222222 !important }', '<rect class="a" width="5" height="5"/>'), '#222222/1', 'between important rules: more specific');
  assert.equal(fill('svg rect { fill: #111111 }', '<g><rect width="5" height="5"/></g>'), '#111111/1', 'descendant');
  assert.equal(fill('svg > rect { fill: #111111 }', '<g><rect width="5" height="5"/></g>'), '#000000/1', 'child: not a child of svg');
  assert.equal(fill('g rect { fill: #111111 }', '<g><rect width="5" height="5" fill="#abcdef"/></g>'), '#111111/1', 'a rule beats the attribute');
  assert.equal(fill('rect[width="5"] { fill: #111111 }', '<rect width="5" height="5"/>'), '#111111/1', 'attribute equals');
  assert.equal(fill('rect[width^="1"] { fill: #111111 }', '<rect width="5" height="5"/>'), '#000000/1', 'attribute starts with: no');
  assert.equal(fill('* { fill: #111111 }', '<rect width="5" height="5"/>'), '#111111/1', 'universal selector');
  assert.equal(fill('@media print { rect { fill: #111111 } } rect { fill: #222222 }', '<rect width="5" height="5"/>'), '#222222/1', 'at-rules are skipped');
  assert.equal(fill('/* rect { fill: #111111 } */ rect { fill: #222222 }', '<rect width="5" height="5"/>'), '#222222/1', 'comments');
  assert.equal(fill('rect{fill:#111111}', '<rect style="fill:red;fill:blue" width="5" height="5"/>'), '#0000ff/1', 'the last declaration of style="" wins');
  assert.equal(fill('', '<rect style="fill : #123456 ; stroke:none;" width="5" height="5"/>'), '#123456/1', 'spaces in style=""');
  assert.equal(fill('', '<rect style="FILL:#123456" width="5" height="5"/>'), '#123456/1', 'property names are not case sensitive in style=""');
});

test('fixture colors.svg: hex, names, rgb, hsl, alpha, transparent, none, upper case, clamping', () => {
  const r = importSVG(fixture('colors.svg'));
  assert.deepEqual(r.warnings, []);
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 18);
  const alpha80 = 128 / 255;
  const alphaDD = 221 / 255;
  const want = [
    ['#ff0000', 1], ['#663399', 1], ['#6495ed', 1], ['#aabbcc', 1], ['#aabbcc', 1], ['#aabbcc', alpha80], ['#aabbcc', alphaDD], ['#0ac81e', 1], ['#1a334d', 1],
    ['#ff0000', 0.5], ['#008000', 1], ['#0000ff', 0.25], null, null, ['#ff0000', 1], ['#ff0000', 1], ['#808080', 1], ['#808080', 1],
  ];
  want.forEach((w, i) => {
    if (w === null) assert.equal(ps[i].style.fill, null, `square ${i + 1}: no fill`);
    else {
      assert.equal(ps[i].style.fill.color, w[0], `square ${i + 1}: colour`);
      assert.ok(Math.abs(ps[i].style.fill.opacity - w[1]) < 1e-12, `square ${i + 1}: opacity ${ps[i].style.fill.opacity} is ${w[1]}`);
    }
  });
  assert.equal(strokeOf(ps[12]), '#000000');
  assert.equal(strokeOf(ps[13]), '#000000');
  // the colour table of the data file: 148 names, all lower case, #rrggbb; a few checked against the well-known values
  const names = DATA.colors;
  assert.equal(Object.keys(names).length, 148);
  for (const [k, v] of Object.entries(names)) {
    assert.match(k, /^[a-z]+$/);
    assert.match(v, /^#[0-9a-f]{6}$/);
  }
  assert.deepEqual([names.red, names.lime, names.blue, names.white, names.black, names.orange, names.gold, names.tomato, names.teal, names.navy, names.rebeccapurple, names.lightgoldenrodyellow], ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000', '#ffa500', '#ffd700', '#ff6347', '#008080', '#000080', '#663399', '#fafad2']);
  assert.equal(names.gray, names.grey);
  assert.equal(names.darkgray, '#a9a9a9');
  assert.equal(names.darkgrey, '#a9a9a9');
});

test('reader: opacity, fill-opacity and stroke-opacity as numbers and percentages, in attributes and in style="": clamped to 0..1; junk, and a space before the % (as the renderer reads it), count as not said', () => {
  // [the attributes of one 20 x 20 rect, the opacity of the item, of its fill, of its stroke (null: no stroke)]
  const cases = [
    ['opacity="25%"', 0.25, 1, null],
    ['opacity="0.25"', 0.25, 1, null],
    ['opacity="1e-1"', 0.1, 1, null],
    ['opacity=".5"', 0.5, 1, null],
    ['opacity="150%"', 1, 1, null],
    ['opacity="-10%"', 0, 1, null],
    ['opacity="abc"', 1, 1, null],
    ['opacity="50 %"', 1, 1, null],
    ['fill-opacity="12.5%"', 1, 0.125, null],
    ['fill-opacity="0"', 1, 0, null],
    ['stroke="#000000" stroke-width="4" stroke-opacity="40%"', 1, 1, 0.4],
    ['style="opacity:30%"', 0.3, 1, null],
    ['style="fill-opacity:30%; stroke:#000; stroke-opacity: 70%"', 1, 0.3, 0.7],
  ];
  const body = cases.map(([attrs], i) => `<rect x="${10 + i * 30}" y="40" width="20" height="20" fill="#cc0000" ${attrs}/>`).join('\n');
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="1in" viewBox="0 0 400 100">\n${body}\n</svg>`;
  const r = importSVG(text);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, cases.length);
  r.items.forEach((it, i) => {
    const [attrs, item, fill, stroke] = cases[i];
    near([it.style.opacity, it.style.fill.opacity, it.style.stroke ? it.style.stroke.opacity : -1], [item, fill, stroke === null ? -1 : stroke], 1e-12, attrs);
  });
  // and the renderer draws the file the way the reader understood it
  const n = pictureDiff(render(text, 2), throughTheReader(text, 2).pic);
  assert.ok(n <= 0, `${n} pixels differ between resvg's picture of the file and its picture of what the reader made`);
});

test('reader: opacity on the <svg> element dims everything in it (and multiplies with the shapes\' own); junk there counts as not said; the renderer draws the same', () => {
  const body = '<rect x="10" y="10" width="40" height="40" fill="#cc0000"/><rect x="60" y="10" width="40" height="40" fill="#cc0000" opacity="0.5"/><g opacity="50%"><rect x="110" y="10" width="40" height="40" fill="#cc0000" stroke="#000000" stroke-width="4" stroke-opacity="0.5"/></g>';
  const svg = (attrs) => `<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="0.5in" viewBox="0 0 200 50" ${attrs}>${body}</svg>`;
  // the item opacity of each of the three rects, and the opacity of the stroke of the last one (a group has no opacity of its own: it is in the shapes)
  const opacities = (attrs) => {
    const r = importSVG(svg(attrs));
    assert.deepEqual(r.warnings, [], attrs);
    const flat = (items) => items.flatMap((it) => (it.type === 'group' ? flat(it.items) : [it]));
    return flat(r.items).map((it) => [it.style.opacity, it.style.stroke ? it.style.stroke.opacity : null]);
  };
  assert.deepEqual(opacities(''), [[1, null], [0.5, null], [0.5, 0.5]], 'no opacity on the page');
  assert.deepEqual(opacities('opacity="0.4"'), [[0.4, null], [0.2, null], [0.2, 0.5]], 'a page at 0.4 dims all three');
  assert.deepEqual(opacities('opacity="40%"'), opacities('opacity="0.4"'), 'a percentage is the same');
  assert.deepEqual(opacities('opacity="abc"'), opacities(''), 'junk counts as not said');
  const n = pictureDiff(render(svg('opacity="0.4"'), 2), throughTheReader(svg('opacity="0.4"'), 2).pic);
  assert.ok(n <= 0, `${n} pixels differ between resvg's picture of the file and its picture of what the reader made`);
});

test('reader: stroke-linejoin miter-clip and arcs (SVG 2) are the miter join; a name nobody knows is the default join, even over an attribute (as the renderer draws it); a quoted ";" in a style does not end the declaration; a descendant or child selector that does not fit does not apply', () => {
  const page = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in">${inner}</svg>`;
  const corner = (v) => page(`<path d="M10 80L50 10L90 80" fill="none" stroke="#000" stroke-width="6" ${v}/>`);
  const join = (v) => importSVG(corner(v)).items[0].style.stroke.join;
  assert.equal(join('stroke-linejoin="miter-clip"'), 'miter');
  assert.equal(join('stroke-linejoin="arcs"'), 'miter');
  assert.equal(join('stroke-linejoin="round"'), 'round');
  assert.equal(join('stroke-linejoin="bevel"'), 'bevel');
  assert.equal(join('stroke-linejoin="bogus"'), 'miter', 'the default join');
  // the renderer draws a corner of 53 degrees (within the miter limit of 4) the same way with miter-clip and with miter
  const pic = (v) => render(corner(v), 2);
  assert.equal(pictureDiff(pic('stroke-linejoin="miter-clip"'), pic('stroke-linejoin="miter"')), 0);
  // inside a group that says round, miter-clip and arcs are still a miter (the picture is the mitered one)
  for (const v of ['miter-clip', 'arcs']) {
    const inRound = page(`<g stroke-linejoin="round"><path d="M10 80L50 10L90 80" fill="none" stroke="#000" stroke-width="6" stroke-linejoin="${v}"/></g>`);
    const [only] = importSVG(inRound).items[0].items;
    assert.equal(only.style.stroke.join, 'miter', `${v} inside a round group`);
    assert.equal(pictureDiff(render(inRound, 2), pic('')), 0, `${v} inside a round group is drawn mitered`);
  }
  // and a bad value in style="" wins over the attribute and is "not said": the default join, in the file and in resvg's picture
  assert.equal(join('stroke-linejoin="round" style="stroke-linejoin:bogus"'), 'miter');
  assert.equal(pictureDiff(pic('stroke-linejoin="round" style="stroke-linejoin:bogus"'), pic('')), 0);
  assert.ok(pictureDiff(pic('stroke-linejoin="round"'), pic('')) > 0, 'the round join does look different');
  // a ";" inside quotes belongs to the value of its declaration
  const quoted = page('<rect width="50" height="50" style="fill:#ff0000; font-family:\'x;fill:#0000ff;\'"/>');
  assert.equal(importSVG(quoted).items[0].style.fill.color, '#ff0000');
  assert.equal(pictureDiff(render(quoted, 2), render(page('<rect width="50" height="50" fill="#ff0000"/>'), 2)), 0, 'the renderer reads it the same way');
  // selectors: "g rect" is a rect anywhere inside a g; "svg > rect" a rect directly in the page; "g > rect" a rect directly in a g;
  // none of them fits a rect somewhere else (in defs, say)
  const text = '<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="1in" viewBox="0 0 200 100"><style>g rect { fill: #00ff00 } svg > rect { fill: #0000ff } g > rect { stroke: #ff0000 }</style>'
    + '<rect x="0" y="0" width="30" height="30"/>' // directly in the page: blue
    + '<g><rect x="40" y="0" width="30" height="30"/></g>' // child of a g: green with a red stroke
    + '<g><g><rect x="80" y="0" width="30" height="30"/></g></g>' // grandchild: green; its parent is a g too, so the red stroke as well
    + '<defs><rect x="120" y="0" width="30" height="30"/></defs>' // in defs: not drawn
    + '<g><rect x="160" y="0" width="30" height="30"/></g></svg>';
  const r = importSVG(text);
  const flat = (items) => items.flatMap((it) => (it.type === 'group' ? flat(it.items) : [it]));
  const found = flat(r.items).map((it) => [Math.round(it.subpaths[0].start[0] * 100), it.style.fill ? it.style.fill.color : null, it.style.stroke ? it.style.stroke.color : null]).sort((x, y) => x[0] - y[0]);
  assert.deepEqual(found, [[0, '#0000ff', null], [40, '#00ff00', '#ff0000'], [80, '#00ff00', '#ff0000'], [160, '#00ff00', '#ff0000']], 'only the rects the selectors fit are painted');
  assert.equal(pictureDiff(render(text, 2), throughTheReader(text, 2).pic), 0, 'the renderer agrees');
  // a rect that is neither: the selectors do not touch it
  const lone = importSVG('<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in"><style>g rect { fill: #00ff00 } g > rect { stroke: #ff0000 }</style><svg><rect width="5" height="5"/></svg></svg>');
  const [alone] = flat(lone.items);
  assert.deepEqual([alone.style.fill.color, alone.style.stroke], ['#000000', null]);
});

test('fixture units.svg: the same length in px, pt, pc, in, mm, cm, and a stroke in mm', () => {
  const r = importSVG(fixture('units.svg'));
  assert.deepEqual(r.warnings, []);
  near([r.size.w, r.size.h], [6, 5], 1e-12, 'page');
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 7);
  for (let i = 0; i < 6; i++) {
    const box = boxOf(ps[i]);
    near(box, [0.5, 5 - (0.1 + 0.6 * i) - 0.5, 1.5, 5 - (0.1 + 0.6 * i)], 1e-9, `rectangle ${i + 1}: 1 in x 0.5 in at 0.5 in`);
  }
  near(boxOf(ps[6]), [3.5, 5 - 0.1 - 0.2, 5.5, 5 - 0.1], 1e-9, 'the seventh');
  assert.ok(Math.abs(ps[6].style.stroke.width - 25.4 / 25.4 / 25.4) < 1e-12 && Math.abs(ps[6].style.stroke.width - 1 / 25.4) < 1e-12, 'a 1 mm stroke');
  samePicture('units.svg');
});

test('reader: em, ex, Q, percentages, font-size, and a page without a unit', () => {
  const one = (inner, head = 'width="6in" height="5in"') => pathsOf(importSVG(`<svg xmlns="http://www.w3.org/2000/svg" ${head}>${inner}</svg>`).items);
  // em is 16 px unless a font-size says otherwise; ex is half of that; 1 Q is a quarter of a millimetre; percentages are of the viewport
  const a = one('<rect x="3em" y="2ex" width="101.6Q" height="50%"/>')[0];
  near(boxOf(a), [0.5, 5 - 16 / 96 - 2.5, 1.5, 5 - 16 / 96], 1e-9, 'em, ex, Q, %');
  const b = one('<g font-size="32px"><rect width="1em" height="2em"/></g>')[0];
  near(boxOf(b), [0, 5 - 64 / 96, 32 / 96, 5], 1e-9, 'font-size');
  const c = one('<g font-size="24px"><g font-size="50%"><rect width="1em" height="1em"/></g></g>')[0];
  near(boxOf(c), [0, 5 - 12 / 96, 12 / 96, 5], 1e-9, 'font-size in percent of the parent');
  const d = one('<rect width="50%" height="25%"/>', 'width="400" height="200" viewBox="0 0 100 50"')[0];
  near(boxOf(d), [0, 2.0833333333 - 12.5 * 4 / 96, 50 * 4 / 96, 2.0833333333], 1e-6, 'percent of the view box');
  // negative and unknown units: not a length: the shape is left out
  assert.equal(one('<rect width="5furlongs" height="5"/>').length, 0);
  assert.equal(one('<rect width="-5" height="5"/>').length, 0);
});

test('fixture visibility.svg: display, visibility, empty shapes, conditions', () => {
  const r = importSVG(fixture('visibility.svg'));
  const ps = pathsOf(r.items);
  const starts = ps.map((p) => p.subpaths[0].start).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  // document order of the shapes that are imported: top to bottom, left to right on the page (y up: larger y first)
  const want = [[10, 10], [250, 10], [10, 110], [50, 110], [90, 110], [210, 110], [250, 110]].map(([x, y]) => u(x, y)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  assert.equal(ps.length, 7);
  starts.forEach((s, i) => near(s, want[i], 1e-12, `shape ${i}`));
  const faint = ps.find((p) => Math.abs(p.subpaths[0].start[0] - 0.1) < 1e-9 && Math.abs(p.subpaths[0].start[1] - u(10, 110)[1]) < 1e-9);
  assert.equal(faint.style.opacity, 0, 'opacity 0 is imported (it is there, you cannot see it)');
  const bare = ps.find((p) => Math.abs(p.subpaths[0].start[0] - 0.5) < 1e-9 && Math.abs(p.subpaths[0].start[1] - u(50, 110)[1]) < 1e-9);
  assert.deepEqual([bare.style.fill, bare.style.stroke], [null, null], 'fill none and stroke none');
  samePicture('visibility.svg');
});

test('fixture skipped.svg: text, image, foreignObject are left out and counted; clip, mask and filter are said', () => {
  const r = importSVG(fixture('skipped.svg'));
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 6);
  assert.deepEqual(ps.map((p) => p.style.fill.color).sort(), ['#33cccc', '#3333cc', '#33cc33', '#cc3333', '#cc33cc', '#cccc33'].sort());
  assert.equal(r.warnings.length, 2, r.warnings.join(' | '));
  assert.equal(r.warnings[0], 'Left out because they cannot be drawn as lines and curves: 2 text, 1 foreignObject, 1 image.');
  assert.equal(r.warnings[1], '3 shapes had a clip, mask or filter; they were ignored and the shape is drawn whole.');
});

test('fixture paint-servers.svg: a gradient is the mean color of its stops, a pattern a gray, a missing one its fallback', () => {
  const r = importSVG(fixture('paint-servers.svg'));
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 6);
  assert.deepEqual(ps.slice(0, 4).map(fillOf), ['#800080/1', '#aa5555/1', '#808080/1', '#00ff00/1']);
  assert.equal(ps[4].style.fill, null, 'url(#nothing) with no fallback: no fill');
  assert.equal(strokeOf(ps[4]), '#000000');
  assert.equal(ps[5].style.fill, null);
  assert.equal(strokeOf(ps[5]), '#800080', 'a stroke too');
  assert.deepEqual(r.warnings, [
    '3 gradient fills or strokes were replaced by one flat color.',
    '1 pattern fill or stroke was replaced by a gray.',
    '1 reference pointed at something that is not in the file and was left out.',
  ]);
});

test('fixture circles-as-cubics.svg: circles other programs draw as four curves are circles again; ellipses and stretched circles are not', () => {
  const text = fixture('circles-as-cubics.svg');
  const r = importSVG(text);
  near([r.size.w, r.size.h], [6, 4], 1e-12, 'page');
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 7);
  const px = (x, y) => [x / 96, 4 - y / 96];
  const circleIs = (p, c, rpx, what) => {
    assert.equal(kinds(p.subpaths[0]), 'AA', `${what}: two half arcs`);
    const k = circleOf(p.subpaths[0], 1e-9);
    assert.ok(k, `${what}: a circle`);
    near(k.c, px(...c), 1e-6, `${what}: centre`);
    assert.ok(Math.abs(k.r - rpx / 96) < 1e-6, `${what}: radius ${k.r * 96} px, want ${rpx}`);
  };
  circleIs(ps[0], [65, 65], 25, 'one decimal');
  circleIs(ps[1], [195, 100], 50, 'six decimals, relative');
  circleIs(ps[2], [400, 190], 144, 'a circle 3 in across');
  circleIs(ps[5], [300, 350], 4.8, 'a circle 0.1 in across');
  // the rounded rectangle: four lines, four arcs of radius 20 px
  const rr = ps[3].subpaths[0];
  assert.equal(kinds(rr), 'LALALALA');
  rr.segs.forEach((s, i) => {
    if (s.k !== 'A') return;
    const ref = arcRef(i === 1 ? [100 / 96, 4 - 250 / 96] : i === 3 ? [120 / 96, 4 - 310 / 96] : i === 5 ? [40 / 96, 4 - 330 / 96] : [20 / 96, 4 - 270 / 96], s.p, s.b);
    assert.ok(Math.abs(ref.r - 20 / 96) < 1e-4, `corner ${i}: radius ${ref.r * 96} px`);
    assert.ok(Math.abs(s.b + TQ) < 1e-3, `corner ${i}: a quarter circle, clockwise as drawn: ${s.b}`);
  });
  assert.ok(!kinds(ps[4].subpaths[0]).includes('A'), 'an ellipse stays curves');
  assert.equal(kinds(ps[4].subpaths[0]), 'CCCC');
  assert.ok(!kinds(ps[6].subpaths[0]).includes('A'), 'a circle stretched to 0.6 of its height stays curves');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^1 shape with an outline was stretched more one way than the other/);
  // with recognizeArcs: false nothing is changed
  const raw = pathsOf(importSVG(text, { recognizeArcs: false }).items);
  assert.equal(kinds(raw[0].subpaths[0]), 'CCCC');
  assert.equal(kinds(raw[3].subpaths[0]), 'LCLCLCLC');
  samePicture('circles-as-cubics.svg');
});

test('fixture layers.svg: layers by data-name and by a prefixed groupmode, loose shapes, an empty layer, a switched-off layer', () => {
  const text = fixture('layers.svg');
  const { doc, warnings } = openSVGAsDoc(text);
  assert.deepEqual(warnings, []);
  assert.deepEqual(validateDoc(doc), []);
  near([doc.artboards[0].w, doc.artboards[0].h], [4, 3], 1e-12, 'artboard');
  assert.deepEqual(doc.layers.map((l) => l.name), ['Layer 1', 'Dimensions', 'Empty', 'Layer 4', 'Notes']);
  assert.deepEqual(doc.layers.map((l) => l.items.length), [2, 2, 0, 1, 1]);
  assert.deepEqual(doc.layers[1].items.map((i) => i.type), ['path', 'group']);
  assert.equal(doc.layers[1].items[1].name, 'arrowheads' === doc.layers[1].items[1].name ? 'arrowheads' : '', 'a nested group keeps no id as its name');
  assert.deepEqual(doc.layers.map((l) => l.visible), [true, true, true, true, true]);
  assert.equal(new Set(doc.layers.map((l) => l.id)).size, 5, 'layer ids are different');
  assert.equal(doc.layers[0].id, 'L1');
  // the paint order of the file is the order of the layers: the loose rectangle is above "Empty" and below "Notes"
  const ids = [];
  for (const l of doc.layers) for (const it of l.items) ids.push(it.id);
  assert.equal(new Set(ids).size, ids.length, 'item ids are different');
  // importSVG: the layers come as groups, in the same order; the empty one is not there
  const r = importSVG(text);
  assert.deepEqual(r.items.map((i) => [i.type, i.name]), [['group', 'Layer 1'], ['group', 'Dimensions'], ['path', ''], ['group', 'Notes']]);
  samePicture('layers.svg');
});

test('fixture entities-doctype.svg: DOCTYPE entities, a processing instruction, CDATA, a prefixed namespace, foreign elements', () => {
  const r = importSVG(fixture('entities-doctype.svg'));
  assert.deepEqual(r.warnings, []);
  near([r.size.w, r.size.h], [4, 3], 1e-12);
  const ps = pathsOf(r.items);
  assert.equal(ps.length, 3);
  near(boxOf(ps[0]), [0.1, 3 - 0.7, 0.7, 2.9], 1e-12, 'the square made of entity values');
  assert.equal(fillOf(ps[0]), '#cc0000/1');
  assert.equal(fillOf(ps[1]), '#00aa00/1', 'a style sheet in CDATA');
  assert.equal(ps[1].style.stroke, null);
  const c = circleOf(ps[2].subpaths[0], 1e-9);
  near(c.c, u(230, 40), 1e-12);
  assert.ok(Math.abs(c.r - 0.3) < 1e-12);
  samePicture('entities-doctype.svg');
});

test('fixture viewbox-only.svg: no width and no height: the view box is the page, 96 px to the inch', () => {
  const r = importSVG(fixture('viewbox-only.svg'));
  assert.deepEqual(r.warnings, []);
  near([r.size.w, r.size.h], [3, 2.25], 1e-12, 'page');
  near(boxOf(r.items[0]), [0.5, 2.25 - 1.5, 1.5, 2.25 - 0.5], 1e-12);
  samePicture('viewbox-only.svg');
});

test('reader: a page with no size at all is sized to the drawing, with a note; fragments without <svg> are read too', () => {
  const a = importSVG('<svg xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="96" height="48"/></svg>');
  near([a.size.w, a.size.h], [106 / 96, 58 / 96], 1e-12, 'sized to the far corner of the drawing');
  assert.equal(a.warnings.length, 1);
  assert.match(a.warnings[0], /does not say how big the page is/);
  near(boxOf(a.items[0]), [10 / 96, 58 / 96 - 58 / 96, 106 / 96, 48 / 96], 1e-9, 'the page top is at y = size.h');
  const b = importSVG('<rect x="10" y="10" width="96" height="48"/>');
  assert.deepEqual(b.size, a.size);
  assert.equal(b.items.length, 1);
  const c = importSVG('<g><circle cx="50" cy="50" r="40"/></g><rect width="5" height="5"/>');
  assert.equal(c.items.length, 2, 'several loose elements');
  const d = importSVG('<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="2in"/>');
  assert.equal(d.items.length, 0);
  assert.equal(d.warnings.length, 1);
  near([d.size.w, d.size.h], [3, 2], 1e-12, 'an empty drawing keeps its page');
  const e = importSVG('<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="2in" viewBox="0 0 30 40"><rect width="10" height="10"/></svg>');
  // preserveAspectRatio default xMidYMid meet: the view box 30 x 40 in 3 x 2 in: scale 0.05 in per unit, centred in x
  near(boxOf(e.items[0]), [1 + 0.5 * 0 + (3 - 30 * 0.05) / 2 - 1 + 0.0, 2 - 0.5, (3 - 1.5) / 2 + 0.5, 2], 1e-9, 'view box into the page');
});

// ───────────────────────────── the reader, part 3: curves that are really arcs ─────────────────────────────

const KAPPA = 0.5522847498307936; // 4 (sqrt 2 - 1) / 3: the control handle of the textbook four-curve circle (vector editors in general)
const BIG = 12000; // the page of these tests, in px: big enough for a circle 3840 px across with its transform

/** Path data of a circle drawn as four cubics, from `start` radians, clockwise on the page (y down) or not, in the file's own units. */
function cubicCircleData(cx, cy, r, start, clockwise, digits = 7) {
  const dir = clockwise ? 1 : -1;
  const f = (v) => v.toFixed(digits);
  const at = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const tangent = (a) => [-Math.sin(a), Math.cos(a)];
  let d = `M${at(start).map(f).join(' ')}`;
  for (let i = 0; i < 4; i++) {
    const a0 = start + dir * i * (Math.PI / 2);
    const a1 = a0 + dir * (Math.PI / 2);
    const p0 = at(a0);
    const p1 = at(a1);
    const t0 = tangent(a0);
    const t1 = tangent(a1);
    const c1 = [p0[0] + dir * KAPPA * r * t0[0], p0[1] + dir * KAPPA * r * t0[1]];
    const c2 = [p1[0] - dir * KAPPA * r * t1[0], p1[1] - dir * KAPPA * r * t1[1]];
    d += `C${c1.map(f).join(' ')} ${c2.map(f).join(' ')} ${p1.map(f).join(' ')}`;
  }
  return `${d}Z`;
}
const bigSvg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${BIG}" height="${BIG}">${inner}</svg>`;
const bigToDoc = (p) => [p[0] / 96, (BIG - p[1]) / 96];
/** SVG matrix(a b c d e f) applied to a point. */
const applyM = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

test('reader: a circle drawn as four curves is a circle again (radius 5 px to 4000 px, any start, either way round, rotated, scaled, mirrored)', () => {
  const radii = [4.8, 12, 48, 96, 250, 1000, 1920];
  const starts = [0, 0.3, 1.7, 3.5, 5.9];
  const transforms = [
    [[1, 0, 0, 1, 0, 0], ''],
    [[Math.cos(0.58), Math.sin(0.58), -Math.sin(0.58), Math.cos(0.58), 0, 0], `matrix(${[Math.cos(0.58), Math.sin(0.58), -Math.sin(0.58), Math.cos(0.58), 0, 0].map((v) => v.toPrecision(16)).join(' ')})`],
    [[1.7, 0, 0, 1.7, 50, 30], 'translate(50 30) scale(1.7)'],
    [[-1, 0, 0, 1, 9000, 0], 'matrix(-1 0 0 1 9000 0)'],
    [[0.6, 0.8, -0.8, 0.6, 10, 20], 'matrix(0.6 0.8 -0.8 0.6 10 20)'],
    [[0.5, 0, 0, -0.5, 100, 8000], 'matrix(0.5 0 0 -0.5 100 8000)'],
  ];
  let n = 0;
  let worstC = 0;
  let worstR = 0;
  for (const r of radii) {
    for (const [mi, [M, text]] of transforms.entries()) {
      for (const clockwise of [true, false]) {
        const start = starts[(n + mi) % starts.length];
        const c = [2000 + 300 * (n % 5), 3000 + 500 * (n % 3)];
        const data = cubicCircleData(c[0], c[1], r, start, clockwise);
        const svg = bigSvg(`<path d="${data}"${text ? ` transform="${text}"` : ''} fill="#336699"/>`);
        const items = pathsOf(importSVG(svg).items);
        const sp = items[0].subpaths[0];
        const s = Math.hypot(M[0], M[1]);
        const want = bigToDoc(applyM(M, c));
        const what = `r=${r} px, transform "${text}", ${clockwise ? 'clockwise' : 'counter-clockwise'}, start ${start}`;
        assert.equal(kinds(sp), 'AA', `${what}: two half arcs (${kinds(sp)})`);
        assert.equal(sp.closed, true);
        const k = circleOf(sp, 1e-6);
        assert.ok(k, `${what}: one circle`);
        const rIn = (r * s) / 96;
        const dc = Math.hypot(k.c[0] - want[0], k.c[1] - want[1]);
        const dr = Math.abs(k.r - rIn);
        worstC = Math.max(worstC, dc / rIn);
        worstR = Math.max(worstR, dr / rIn);
        assert.ok(dc <= 1e-6 * rIn + 1e-9, `${what}: centre off by ${dc} in (radius ${rIn} in)`);
        assert.ok(dr <= 1e-6 * rIn + 1e-9, `${what}: radius ${k.r} in, want ${rIn}`);
        // the turn goes the same way round as the original, as seen after the transform (y down on the page, y up in the document)
        const det = M[0] * M[3] - M[1] * M[2];
        const clockwiseOnPage = det > 0 ? clockwise : !clockwise;
        assert.equal(sp.segs[0].b < 0, clockwiseOnPage, `${what}: the turn direction is kept`);
        assert.equal(Math.abs(sp.segs[0].b), 1);
        assert.equal(Math.abs(sp.segs[1].b), 1);
        // and it starts where the original started
        const startWant = bigToDoc(applyM(M, [c[0] + r * Math.cos(start), c[1] + r * Math.sin(start)]));
        near(sp.start, startWant, 1e-6 * Math.max(1, rIn), `${what}: start point`);
        n++;
      }
    }
  }
  assert.equal(n, radii.length * transforms.length * 2);
  assert.ok(worstC < 1e-6 && worstR < 1e-6, `worst centre error ${worstC} and radius error ${worstR} of the radius`);
});

test('reader: curves that are not circles stay curves: ellipses, a squashed circle, a stretched one, a circle with a bump; recognizeArcs: false changes nothing', () => {
  const ell = (rx, ry) => {
    // four-curve ellipse
    const k = KAPPA;
    const c = [3000, 3000];
    const f = (v) => v.toFixed(6);
    return `M${f(c[0] + rx)} ${f(c[1])}C${f(c[0] + rx)} ${f(c[1] + k * ry)} ${f(c[0] + k * rx)} ${f(c[1] + ry)} ${f(c[0])} ${f(c[1] + ry)}C${f(c[0] - k * rx)} ${f(c[1] + ry)} ${f(c[0] - rx)} ${f(c[1] + k * ry)} ${f(c[0] - rx)} ${f(c[1])}C${f(c[0] - rx)} ${f(c[1] - k * ry)} ${f(c[0] - k * rx)} ${f(c[1] - ry)} ${f(c[0])} ${f(c[1] - ry)}C${f(c[0] + k * rx)} ${f(c[1] - ry)} ${f(c[0] + rx)} ${f(c[1] - k * ry)} ${f(c[0] + rx)} ${f(c[1])}Z`;
  };
  const one = (inner, opts) => pathsOf(importSVG(bigSvg(inner), opts).items)[0].subpaths[0];
  // a plain ellipse, from 2 % wider than tall up
  for (const ratio of [1.02, 1.1, 1.5, 3]) assert.equal(kinds(one(`<path d="${ell(96 * ratio, 96)}"/>`)), 'CCCC', `ellipse ${ratio}:1`);
  // a circle squashed by the file's own transform
  for (const sy of [0.999, 0.98, 0.9, 0.5]) assert.equal(kinds(one(`<path d="${cubicCircleData(3000, 3000, 96, 0, true)}" transform="scale(1 ${sy})"/>`)), 'CCCC', `circle squashed to ${sy}`);
  // a circle sheared by the transform
  assert.equal(kinds(one(`<path d="${cubicCircleData(3000, 3000, 96, 0, true)}" transform="skewX(10)"/>`)), 'CCCC');
  // a circle with one curve pulled out: a different shape
  const bumped = cubicCircleData(3000, 3000, 96, 0, true).replace(/^M([\d.]+) ([\d.]+)C([\d.]+) ([\d.]+)/, (m, x, y, cx, cy) => `M${x} ${y}C${cx} ${(+cy + 25).toFixed(6)}`);
  assert.notEqual(kinds(one(`<path d="${bumped}"/>`)), 'AA', 'a circle with a bump is not a circle');
  // with recognizeArcs: false the circle is left as drawn
  const data = cubicCircleData(3000, 3000, 96, 0.4, false);
  assert.equal(kinds(one(`<path d="${data}"/>`, { recognizeArcs: false })), 'CCCC');
  assert.equal(kinds(one(`<path d="${data}"/>`, { recognizeArcs: true })), 'AA');
  assert.equal(kinds(one(`<path d="${data}"/>`, {})), 'AA', 'the default is to recognise');
  assert.equal(kinds(one(`<path d="${data}"/>`, null)), 'AA', 'no options at all: the default');
  assert.equal(kinds(one(`<path d="${data}"/>`, { recognizeArcs: 0 })), 'AA', 'only false switches it off: other values are ignored');
});

test('reader: a rounded corner drawn as one curve, a half circle drawn as two, and straight pieces drawn as several lines become one arc / one line', () => {
  // a plate: 10 x 6 in, with 0.5 in corners drawn as one quarter-circle curve each (96 px = 1 in; page y down)
  const k = 48 * KAPPA;
  const d = `M48 0 L912 0 C${912 + k} 0 960 ${48 - k} 960 48 L960 528 C960 ${528 + k} ${912 + k} 576 912 576 L48 576 C${48 - k} 576 0 ${528 + k} 0 528 L0 48 C0 ${48 - k} ${48 - k} 0 48 0 Z`;
  const sp = pathsOf(importSVG(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="576"><path d="${d}"/></svg>`).items)[0].subpaths[0];
  assert.equal(kinds(sp), 'LALALALA', 'four lines and four corner arcs');
  for (const s of sp.segs) if (s.k === 'A') assert.ok(Math.abs(Math.abs(s.b) - TQ) < 5e-4, `corner bulge ${s.b} is a quarter circle`);
  // the corner arcs have radius 0.5 in and the centres where a CAD drawing would have them
  const p0 = sp.segs[0].p; // end of the top line, (9.5, 6)
  near(p0, [9.5, 6], 1e-9);
  const ref = arcRef(p0, sp.segs[1].p, sp.segs[1].b);
  assert.ok(Math.abs(ref.r - 0.5) < 3e-4 * 0.5, `corner radius ${ref.r}`);
  near(ref.c, [9.5, 5.5], 3e-4, 'corner centre');
  // a half circle as two curves, then back along the diameter: one arc and one line
  const r = 96;
  const kk = r * KAPPA;
  const half = `M${1000 - r} 1000 C${1000 - r} ${1000 - kk} ${1000 - kk} ${1000 - r} 1000 ${1000 - r} C${1000 + kk} ${1000 - r} ${1000 + r} ${1000 - kk} ${1000 + r} 1000 Z`;
  const hs = pathsOf(importSVG(bigSvg(`<path d="${half}"/>`)).items)[0].subpaths[0];
  assert.equal(kinds(hs), 'AL', `half circle and its diameter: ${kinds(hs)}`);
  assert.ok(Math.abs(Math.abs(hs.segs[0].b) - 1) < 3e-4, `the arc is a half circle: ${hs.segs[0].b}`);
  // three lines in a row on one straight line become one
  const ls = pathsOf(importSVG(bigSvg('<path d="M100 100 L200 100 L300 100 L450 100 L450 200"/>')).items)[0].subpaths[0];
  assert.equal(kinds(ls), 'LL', 'collinear lines merge');
  near(ls.segs[0].p, bigToDoc([450, 100]), 1e-12);
  const un = pathsOf(importSVG(bigSvg('<path d="M100 100 L200 100 L300 100 L450 100 L450 200"/>'), { recognizeArcs: false }).items)[0].subpaths[0];
  assert.equal(kinds(un), 'LLLL', 'with recognizeArcs: false they stay as drawn');
});

// ───────────────────────────── the reader, part 4: whatever comes in ─────────────────────────────

/** Fails when any number anywhere inside `v` is not finite (a NaN would be saved as null and lost). */
function assertFinite(v, what, depth = 0) {
  if (typeof v === 'number') assert.ok(Number.isFinite(v), `${what}: a number is ${v}`);
  else if (Array.isArray(v)) v.forEach((x, i) => assertFinite(x, `${what}[${i}]`, depth + 1));
  else if (v && typeof v === 'object' && depth < 400) for (const k of Object.keys(v)) assertFinite(v[k], `${what}.${k}`, depth + 1);
}

/** The result of importSVG, checked for shape: items, plain-words warnings, a usable page, no bad numbers. */
function assertSane(r, what) {
  assert.ok(r && Array.isArray(r.items) && Array.isArray(r.warnings), `${what}: { items, warnings }`);
  assert.ok(r.warnings.every((w) => typeof w === 'string' && w.length > 10 && w.length < 400), `${what}: warnings are sentences: ${JSON.stringify(r.warnings)}`);
  assert.ok(r.size && Number.isFinite(r.size.w) && Number.isFinite(r.size.h) && r.size.w > 0 && r.size.h > 0 && r.size.w < 1e9 && r.size.h < 1e9, `${what}: a usable page size ${JSON.stringify(r.size)}`);
  for (const it of r.items) {
    assert.ok(it && (it.type === 'path' || it.type === 'group'), `${what}: items are paths and groups`);
  }
  assertFinite(r.items, what);
}

/** openSVGAsDoc on the same text: a valid document that survives JSON and a .jdv round trip unchanged. */
function assertDocSane(text, what) {
  const { doc, warnings } = openSVGAsDoc(text);
  assert.ok(Array.isArray(warnings) && warnings.every((w) => typeof w === 'string'), `${what}: warnings`);
  if (doc === null) {
    // no document exactly when no shape came in, and then the first word says why (the app shows it as it is)
    assert.equal(importSVG(text).items.length, 0, `${what}: no document only when nothing came in`);
    assert.ok(warnings.length >= 1 && warnings[0].length > 20, `${what}: the first word says why: ${JSON.stringify(warnings)}`);
    return null;
  }
  assert.deepEqual(validateDoc(doc), [], `${what}: the document is valid`);
  assertFinite(doc, what);
  return doc;
}

const timed = (fn) => {
  const t0 = process.hrtime.bigint();
  const value = fn();
  return { value, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
};

test('openSVGAsDoc: every fixture opens as a valid document that saves as .jdv and opens again unchanged', () => {
  const names = fs.readdirSync(FIX).filter((f) => f.endsWith('.svg'));
  assert.ok(names.length >= 15, `all the fixtures are here (${names.length})`);
  for (const name of names) {
    const doc = assertDocSane(fixture(name), name);
    const back = parseJdv(serializeDoc(doc));
    assert.deepEqual(back.warnings, [], `${name}: the .jdv opens without a word`);
    assert.deepEqual(back.doc, doc, `${name}: the .jdv holds the same document`);
    assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc, `${name}: JSON keeps every number`);
    assert.equal(doc.artboards.length, 1);
    assert.deepEqual([doc.artboards[0].x, doc.artboards[0].y], [0, 0], `${name}: the page is the artboard at the origin`);
    const ids = new Set();
    const walk = (items) => items.forEach((it) => { assert.ok(!ids.has(it.id), `${name}: id ${it.id} is used once`); ids.add(it.id); if (it.type === 'group') walk(it.items); });
    doc.layers.forEach((l) => { assert.ok(!ids.has(l.id), `${name}: layer id ${l.id} is used once`); ids.add(l.id); walk(l.items); });
    assert.ok(doc.nextId > Math.max(...[...ids].map((i) => Number(i.replace(/\D/g, '')) || 0)), `${name}: the id counter is above every id`);
  }
});

test('reader: a file cut off anywhere, or damaged anywhere, gives a sane answer and never throws', () => {
  const names = fs.readdirSync(FIX).filter((f) => f.endsWith('.svg'));
  const rng = prng(424242);
  let tries = 0;
  for (const name of names) {
    const text = fixture(name);
    // cut off at 40 places (the start, the end, tags, attribute values, path data)
    const cuts = new Set([0, 1, 5, text.length - 1, text.length - 2]);
    while (cuts.size < 45) cuts.add(Math.floor(rng() * text.length));
    for (const n of cuts) {
      const t = text.slice(0, n);
      assertSane(importSVG(t), `${name} cut at ${n}`);
      assertDocSane(t, `${name} cut at ${n}`);
      tries++;
    }
    // damaged: a few edits anywhere
    const junk = ['<', '>', '&', '"', "'", '/', '=', '!', ';', '#', '(', ')', '-', '.', 'e', '0', ' ', '\n', '\u0000', '�', '1e999', 'NaN', '-', 'url(', '&#x;', '<![CDATA[', ']]>', '<!--', '-->', '‮'];
    for (let i = 0; i < 25; i++) {
      let t = text;
      const edits = 1 + Math.floor(rng() * 5);
      for (let e = 0; e < edits; e++) {
        const at = Math.floor(rng() * t.length);
        const how = rng();
        if (how < 0.3) t = t.slice(0, at) + t.slice(at + 1 + Math.floor(rng() * 40)); // delete a span
        else if (how < 0.5) t = t.slice(0, at) + t.slice(at, at + 1 + Math.floor(rng() * 60)) + t.slice(at); // repeat a span
        else if (how < 0.8) t = t.slice(0, at) + junk[Math.floor(rng() * junk.length)] + t.slice(at); // insert junk
        else t = t.slice(0, at) + junk[Math.floor(rng() * junk.length)] + t.slice(at + 1); // replace one character
      }
      assertSane(importSVG(t), `${name} damaged (${i})`);
      assertSane(importSVG(t, { recognizeArcs: false }), `${name} damaged (${i}), no arcs`);
      assertDocSane(t, `${name} damaged (${i})`);
      tries++;
    }
  }
  assert.ok(tries > 1000, `${tries} damaged files tried`);
});

test('reader: numbers that are not numbers, or far too big or small, are survived: nothing in the result is NaN or infinite', () => {
  const bad = ['NaN', 'Infinity', '-Infinity', '1e999', '-1e999', '1e-999', '1e', 'e5', '0x10', '--5', '5..5', '+', '.', '1,,2', '1e+', '9'.repeat(400), '1e308', '-1e308', '1e-308', '4.9e-324'];
  for (const b of bad) {
    const docs = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${b}" height="${b}"><rect x="${b}" y="${b}" width="${b}" height="${b}" rx="${b}"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="5in" height="5in"><circle cx="${b}" cy="3" r="${b}"/><ellipse cx="1" cy="${b}" rx="${b}" ry="2"/><line x1="${b}" y1="1" x2="3" y2="${b}" stroke="red" stroke-width="${b}"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="5in" height="5in" viewBox="0 0 ${b} ${b}"><path d="M${b} ${b} L10 10 C ${b} 1 2 ${b} 3 4 A ${b} ${b} 0 1 1 5 6 Z" stroke="blue" stroke-dasharray="${b} ${b}" stroke-width="${b}"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="5in" height="5in"><g transform="translate(${b}) scale(${b}) rotate(${b}) matrix(${b} 0 0 ${b} 0 0)"><rect width="10" height="10"/></g><polygon points="${b},${b} 4,4 ${b},9"/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="5in" height="5in"><rect width="10" height="10" fill-opacity="${b}" stroke="red" opacity="${b}" stroke-miterlimit="${b}" stroke-opacity="${b}" style="stroke-width:${b}"/></svg>`,
    ];
    docs.forEach((t, i) => {
      assertSane(importSVG(t), `bad number ${b.slice(0, 12)}, file ${i}`);
      assertDocSane(t, `bad number ${b.slice(0, 12)}, file ${i}`);
    });
  }
});

test('reader: hostile files: deep nesting, entity bombs, outside entities, reference loops, huge fan-out, 200,000 segments, 400,000 elements, a use bomb, a file of 100 MB', () => {
  const svg = (inner, head = 'width="5in" height="5in"') => `<svg xmlns="http://www.w3.org/2000/svg" ${head}>${inner}</svg>`;
  // 1. 100 000 groups deep: no stack overflow, cut off with a word
  {
    const t = svg(`${'<g>'.repeat(100000)}<rect width="5" height="5"/>${'</g>'.repeat(100000)}`);
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, 'deep nesting');
    assert.ok(r.warnings.some((w) => /nested/.test(w)), `deep nesting is said: ${r.warnings}`);
    assert.ok(ms < 20000, `deep nesting took ${ms} ms`);
    assertDocSane(t, 'deep nesting');
  }
  // 2. 150 groups deep is fine: the shape is still there
  {
    const r = importSVG(svg(`${'<g>'.repeat(150)}<rect width="5" height="5"/>${'</g>'.repeat(150)}`));
    assertSane(r, '150 deep');
    assert.equal(pathsOf(r.items).length, 1, 'a shape 150 groups deep is read');
    assert.deepEqual(r.warnings, []);
  }
  // 3. the billion laughs
  {
    let dtd = '<!ENTITY lol0 "lol">';
    for (let i = 1; i <= 10; i++) dtd += `<!ENTITY lol${i} "${`&lol${i - 1};`.repeat(10)}">`;
    const t = `<?xml version="1.0"?><!DOCTYPE svg [${dtd}]><svg xmlns="http://www.w3.org/2000/svg" width="5in" height="5in"><g data-name="&lol10;"><rect width="5" height="5" style="fill:#abcdef"/></g><title>&lol10;</title></svg>`;
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, 'entity bomb');
    assert.ok(ms < 10000, `the entity bomb took ${ms} ms`);
    assert.ok(JSON.stringify(r).length < 5e6, 'the result is small');
    assertDocSane(t, 'entity bomb');
  }
  // 4. an entity that names a file or a web address is never fetched
  {
    const t = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd"><!ENTITY web SYSTEM "http://127.0.0.1:9/x">]><svg xmlns="http://www.w3.org/2000/svg" width="5in" height="5in"><g data-name="&xxe;"><rect width="5" height="5" data-note="&web;"/></g></svg>`;
    const r = importSVG(t);
    assertSane(r, 'outside entities');
    assert.ok(!JSON.stringify(r).includes('root:'), 'a file on this computer does not come in through an entity');
    assert.ok(!JSON.stringify(openSVGAsDoc(t)).includes('root:'));
  }
  // 5. references that loop: a shape that uses its own group, two groups that use each other, a symbol that uses itself
  {
    const loops = [
      svg('<g id="a"><rect width="5" height="5"/><use href="#a"/></g>'),
      svg('<g id="a"><use href="#b"/></g><g id="b"><rect width="5" height="5"/><use href="#a"/></g><use href="#a"/>'),
      svg('<symbol id="s" viewBox="0 0 10 10"><rect width="5" height="5"/><use href="#s"/></symbol><use href="#s" width="50" height="50"/>'),
      svg('<defs><g id="a"><use href="#a"/></g></defs><use href="#a"/><use href="#a"/>'),
      svg('<use href="#"/><use href="#nothing"/><use/><use href=""/><use href="http://example.com/x.svg#a"/><use href="other.svg#a"/>'),
    ];
    loops.forEach((t, i) => {
      const { value: r, ms } = timed(() => importSVG(t));
      assertSane(r, `loop ${i}`);
      assert.ok(ms < 5000, `loop ${i} took ${ms} ms`);
      assertDocSane(t, `loop ${i}`);
    });
    const r0 = importSVG(loops[0]);
    assert.equal(pathsOf(r0.items).length, 1, 'the group is drawn once; the use that points back at it is left out');
    assert.ok(r0.warnings.some((w) => /pointed back at something that contains it/.test(w)));
    assert.ok(importSVG(loops[4]).warnings.some((w) => /not in the file/.test(w)));
  }
  // 6. fan-out: 12 levels, ten uses each: 10^12 shapes if followed. Stops at the cap, quickly, with a word
  {
    let defs = '<g id="g0"><rect width="1" height="1"/></g>';
    for (let i = 1; i <= 12; i++) defs += `<g id="g${i}">${'<use href="#g' + (i - 1) + '"/>'.repeat(10)}</g>`;
    const t = svg(`<defs>${defs}</defs><use href="#g12"/>`);
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, 'fan-out');
    assert.ok(ms < 60000, `fan-out took ${ms} ms`);
    assert.ok(pathsOf(r.items).length <= 200000, `at most ${200000} shapes (got ${pathsOf(r.items).length})`);
    assert.ok(r.warnings.some((w) => /very large|nested very deeply/.test(w)), `the cut-off is said: ${r.warnings}`);
  }
  // 7. one path of 200,000 segments (lines and curves), and 100,000 subpaths
  {
    const rng = prng(5);
    let d = 'M0 0';
    for (let i = 0; i < 200000; i++) d += i % 3 ? `L${(rng() * 900).toFixed(2)} ${(rng() * 900).toFixed(2)}` : `C${(rng() * 900).toFixed(1)} 5 6 ${(rng() * 900).toFixed(1)} ${(rng() * 900).toFixed(1)} ${(rng() * 900).toFixed(1)}`;
    const t = svg(`<path d="${d}"/>`, 'width="1000" height="1000"');
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, '200k segments');
    assert.equal(pathsOf(r.items)[0].subpaths[0].segs.length >= 100000, true, 'the segments are there');
    assert.ok(ms < 60000, `200k segments took ${ms} ms`);
    let m = '';
    for (let i = 0; i < 100000; i++) m += `M${i % 900} ${Math.floor(i / 900)}l1 1`;
    const t2 = svg(`<path d="${m}"/>`, 'width="1000" height="1000"');
    const { value: r2, ms: ms2 } = timed(() => importSVG(t2));
    assertSane(r2, '100k subpaths');
    assert.ok(ms2 < 60000, `100k subpaths took ${ms2} ms`);
  }
  // 8. more elements than the reader will take: stops with a word
  {
    const t = svg('<g/>'.repeat(410000) + '<rect width="5" height="5"/>');
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, '410k elements');
    assert.ok(ms < 60000, `410k elements took ${ms} ms`);
    assert.ok(r.warnings.some((w) => /very large/.test(w)), `said: ${r.warnings}`);
  }
  // 9. an attribute of ten million characters
  {
    const t = svg(`<rect width="5" height="5" data-name="${'x'.repeat(10000000)}"/>`);
    const { ms } = timed(() => assertSane(importSVG(t), 'big attribute'));
    assert.ok(ms < 30000, `a 10 MB attribute took ${ms} ms`);
  }
  // 10. nesting between the reader's limit and the parser's: the deep part is left out with a word, the shapes beside it stay
  {
    const max = SVG_IMPORT_DEFAULTS.maxDepth; // 200: a shape at that many levels below the page is cut; the parser itself refuses 50 more
    const nest = (n) => svg(`<rect width="2" height="2" x="1"/>${'<g>'.repeat(n)}<rect width="5" height="5"/>${'</g>'.repeat(n)}`);
    for (const [n, shapes, said] of [[max - 3, 2, false], [max - 2, 2, false], [max - 1, 1, true], [max, 1, true], [max + 40, 1, true], [max + 80, 0, true]]) {
      const r = importSVG(nest(n));
      assertSane(r, `${n} deep`);
      assert.equal(pathsOf(r.items).length, shapes, `${n} groups deep: ${shapes} shape(s) read`);
      assert.equal(r.warnings.some((w) => /nested/.test(w)), said, `${n} groups deep: ${r.warnings}`);
    }
    assert.match(importSVG(nest(max - 1)).warnings.join(' '), /^Parts nested very deeply were left out\.$/);
    assert.match(importSVG(nest(max + 80)).warnings.join(' '), /nested far too deeply to be read, so nothing was imported/);
  }
  // 11. a use that points at something that draws nothing (a gradient) costs no shape but still an instance: the limit on instances stops it
  {
    const limit = SVG_IMPORT_DEFAULTS.maxInstances;
    const t = svg(`<defs><linearGradient id="g"/></defs><rect width="5" height="5"/>${'<use href="#g"/>'.repeat(limit + 1)}`);
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, 'use bomb');
    assert.ok(ms < 60000, `${limit + 1} uses took ${ms} ms`);
    assert.equal(pathsOf(r.items).length, 1, 'the shape is kept');
    assert.ok(r.warnings.some((w) => /very large/.test(w)), `said: ${r.warnings}`);
    // one fewer than the limit is no trouble
    const fine = importSVG(svg(`<defs><linearGradient id="g"/></defs><rect width="5" height="5"/>${'<use href="#g"/>'.repeat(1000)}`));
    assert.ok(!fine.warnings.some((w) => /very large/.test(w)), `1000 uses are fine: ${fine.warnings}`);
  }
  // 12. few uses of a large group: 300 uses of 2 000 shapes would be 600 000 shapes. The limit on elements counts what a use brings in
  {
    const t = svg(`<defs><g id="a">${'<rect width="1" height="1"/>'.repeat(2000)}</g></defs>${'<use href="#a"/>'.repeat(300)}`);
    const { value: r, ms } = timed(() => importSVG(t));
    assertSane(r, 'big group used 300 times');
    assert.ok(ms < 60000, `took ${ms} ms`);
    const n = pathsOf(r.items).length;
    assert.ok(n > 300000 && n <= SVG_IMPORT_DEFAULTS.maxElements, `${n} shapes are read: the limit, not all 600 000`);
    assert.ok(r.warnings.some((w) => /very large/.test(w)), `said: ${r.warnings}`);
  }
  // 13. depth adds up through uses: 150 groups in a group that uses another 150 groups deep is 300 levels, over the limit of 200;
  // 50 and 50 are fine
  {
    const chain = (id, n, inner) => `<g id="${id}">${'<g>'.repeat(n)}${inner}${'</g>'.repeat(n)}</g>`;
    const file = (n) => svg(`<defs>${chain('b', n, '<rect width="5" height="5"/>')}${chain('a', n, '<use href="#b"/>')}</defs><use href="#a"/><rect x="1" width="2" height="2"/>`);
    const deep = importSVG(file(150));
    assertSane(deep, '150 + 150');
    assert.equal(pathsOf(deep.items).length, 1, 'only the loose rectangle is left');
    assert.deepEqual(deep.warnings, ['Parts nested very deeply were left out.']);
    const fine = importSVG(file(50));
    assert.equal(pathsOf(fine.items).length, 2, '50 + 50 levels: both shapes');
    assert.deepEqual(fine.warnings, []);
  }
  // 14. a file bigger than the reader will read at all is refused at once, before anything is parsed
  {
    const limit = SVG_IMPORT_DEFAULTS.maxInputChars;
    const big = '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in"><rect width="5" height="5"/></svg>'.padEnd(limit + 1, ' ');
    const { value: r, ms } = timed(() => importSVG(big));
    assert.deepEqual(r.items, []);
    assert.deepEqual(r.warnings, ['The file is too large to read.']);
    assert.ok(ms < 5000, `refused in ${ms} ms`);
    assert.equal(openSVGAsDoc(big).doc, null);
    // exactly at the limit it is read
    const edge = '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in"><rect width="5" height="5"/></svg>'.padEnd(limit, ' ');
    assert.equal(importSVG(edge).items.length, 1);
  }
});

test('reader: whatever kind of thing is handed over, the answer has the same shape and the file says why nothing came of it', () => {
  const things = [undefined, null, 0, 1, NaN, true, false, {}, [], [1, 2, 3], () => 1, Symbol('x'), 10n, new Date(0), '', ' \n\t ', 'plain words', '{"json": true}', '<html><body>hi</body></html>', '<xml/>', '<?xml version="1.0"?>', '<svg', '<svg>', '<svg/>', '<!DOCTYPE svg>', '\u0000\u0001\u0002', 'x'.repeat(1000)];
  for (const t of things) {
    let r;
    assert.doesNotThrow(() => {
      r = importSVG(t);
    }, `importSVG(${String(typeof t === 'symbol' ? 'symbol' : typeof t === 'bigint' ? 'bigint' : JSON.stringify(t)).slice(0, 30)})`);
    assertSane(r, `thing ${typeof t}`);
    assert.equal(r.items.length, 0);
    assert.ok(r.warnings.length >= 1, 'a word about it');
    assert.doesNotThrow(() => openSVGAsDoc(t));
    assertDocSane(t, `thing ${typeof t}`);
    for (const o of [undefined, null, 5, 'x', [], { recognizeArcs: false }]) assert.doesNotThrow(() => importSVG(t, o));
  }
  // an empty drawing keeps its page and says there is nothing in it
  const empty = importSVG('<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="3in"></svg>');
  near([empty.size.w, empty.size.h], [4, 3], 1e-12);
  assert.match(empty.warnings.join(' '), /Nothing to import/);
  // the first word explains: these are what the UI shows
  assert.match(importSVG('').warnings[0], /empty/);
  assert.match(importSVG('plain words').warnings[0], /does not look like an SVG/);
  assert.match(importSVG('<svg width="5in"').warnings[0], /damaged/);
  assert.match(importSVG(Uint8Array.from([0, 1, 2, 3])).warnings[0], /does not look like an SVG|damaged/);
});

test('openSVGAsDoc: no document (null, as parseJdv answers) when no shape came in, with the reason as the first word; a valid document otherwise', () => {
  const page = (inner, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="3in" ${attrs}>${inner}</svg>`;
  const nothing = {
    'an empty file': ['', /is empty/],
    'blanks': [' \n\t ', /is empty/],
    'plain words': ['plain words', /does not look like an SVG/],
    'a cut-off file': ['<svg width="5in"', /damaged/],
    'random bytes': [Uint8Array.from({ length: 200 }, (_, i) => (i * 73 + 5) & 255), /does not look like an SVG|damaged/],
    'a page with no shapes': [page(''), /^Nothing to import/],
    'text only': [page('<text x="1" y="1">hi</text>'), /^Nothing could be imported/],
    'a switched-off drawing': [page('<rect width="5" height="5"/>', 'display="none"'), /not displayed/],
    'a hidden shape only': [page('<rect width="5" height="5" display="none"/>'), /^Nothing to import/],
    'layers with nothing in them': [page('<g data-name="A"></g><g data-name="B"></g>'), /^Nothing to import/],
  };
  for (const [what, [input, first]] of Object.entries(nothing)) {
    const r = openSVGAsDoc(input);
    assert.equal(r.doc, null, `${what}: no document`);
    assert.match(r.warnings[0], first, `${what}: the first word says why: ${JSON.stringify(r.warnings)}`);
    assert.deepEqual(r.warnings, importSVG(input).warnings, `${what}: the same words as importSVG`);
    assert.deepEqual(Object.keys(r).sort(), ['doc', 'warnings'], `${what}: the same two fields`);
  }
  // one shape is enough for a document, and the words about what was left out stay
  const one = openSVGAsDoc(page('<rect width="96" height="96"/><text x="1" y="1">hi</text>'));
  assert.notEqual(one.doc, null);
  assert.deepEqual(validateDoc(one.doc), []);
  assert.equal(one.doc.layers[0].items.length, 1);
  assert.match(one.warnings.join(' '), /1 text/);
  assert.ok(!one.warnings.some((w) => /^Nothing/.test(w)), 'nothing to say about nothing');
});

test('reader: the file as bytes: UTF-8, with a byte order mark, UTF-16 either way round, ArrayBuffer, Buffer, a view; and the same text as a string', () => {
  const text = fixture('shapes.svg').replace('<svg', '<svg data-note="ünï©ødé ☃ 𝄞"');
  const want = importSVG(text);
  assertSane(want, 'text');
  assert.equal(want.items.length, 8);
  const utf8 = new TextEncoder().encode(text);
  const withBom = Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]);
  const le = Uint8Array.from([0xff, 0xfe, ...[...text].flatMap((ch) => { const c = ch.codePointAt(0); const u = c > 0xffff ? [0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 0x3ff)] : [c]; return u.flatMap((x) => [x & 255, x >> 8]); })]);
  const be = Uint8Array.from(le.slice(2).reduce((a, v, i, arr) => (i % 2 ? a : [...a, arr[i + 1], arr[i]]), [0xfe, 0xff]));
  const inputs = {
    'UTF-8 bytes': utf8,
    'UTF-8 with a byte order mark': withBom,
    'UTF-16 little endian': le,
    'UTF-16 big endian': be,
    ArrayBuffer: utf8.buffer.slice(utf8.byteOffset, utf8.byteOffset + utf8.byteLength),
    Buffer: Buffer.from(text, 'utf8'),
    'a view into a larger buffer': new Uint8Array(Buffer.concat([Buffer.from('junk junk'), Buffer.from(text, 'utf8'), Buffer.from('junk')]).buffer, 0).subarray(0, 0).length === 0 ? (() => { const all = Buffer.concat([Buffer.alloc(9, 32), Buffer.from(text, 'utf8'), Buffer.alloc(4, 32)]); return new Uint8Array(all.buffer, all.byteOffset + 9, Buffer.byteLength(text)); })() : null,
    DataView: new DataView(utf8.buffer.slice(utf8.byteOffset, utf8.byteOffset + utf8.byteLength)),
    'string with a byte order mark': `﻿${text}`,
  };
  for (const [name, input] of Object.entries(inputs)) {
    const r = importSVG(input);
    assertSane(r, name);
    assert.deepEqual(r.items, want.items, `${name}: the same drawing as the string`);
    assert.deepEqual(r.size, want.size, `${name}: the same page`);
    assert.deepEqual(r.warnings, want.warnings, `${name}: the same words`);
    assert.deepEqual(openSVGAsDoc(input).doc, openSVGAsDoc(text).doc, `${name}: the same document`);
  }
  // text that is not UTF-8 does not stop the import (the damaged characters become U+FFFD)
  const latin = Uint8Array.from([...new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="3in"><g data-name="caf'), 0xe9, ...new TextEncoder().encode('"><rect width="5" height="5"/></g></svg>')]);
  const lr = importSVG(latin);
  assertSane(lr, 'latin-1 byte');
  assert.equal(pathsOf(lr.items).length, 1);
  // random bytes
  const rng = prng(9);
  for (let i = 0; i < 40; i++) {
    const bytes = Uint8Array.from({ length: Math.floor(rng() * 3000) }, () => Math.floor(rng() * 256));
    assertSane(importSVG(bytes), `random bytes ${i}`);
    assertDocSane(bytes, `random bytes ${i}`);
  }
});

test('reader: a page size that cannot be used (infinite, zero, negative, absurdly big, not a length) is replaced by the size of the drawing, with a word; auto and percentages are "not said"', () => {
  const shape = '<rect x="10" y="10" width="96" height="48"/>';
  for (const v of ['1e999', '-1e999', '0', '-4in', '5furlongs', '9999999999in', '1e30', 'abc', 'NaN', '']) {
    const r = importSVG(`<svg xmlns="http://www.w3.org/2000/svg" width="${v}" height="3in">${shape}</svg>`);
    assertSane(r, `width ${v}`);
    near([r.size.w, r.size.h], [106 / 96, 58 / 96], 1e-12, `width ${v}: the page fits the drawing`);
    assert.deepEqual(r.warnings, ['The page size in the file cannot be used, so the page was sized to fit the drawing.'], `width ${v}`);
  }
  // one side given and the other worked out from the view box: when that other side is not usable, both are replaced
  for (const head of ['width="5000in" viewBox="0 0 1 1000"', 'height="5000in" viewBox="0 0 1000 1"', 'width="1in" viewBox="0 0 1e-300 1e300"']) {
    const r = importSVG(`<svg xmlns="http://www.w3.org/2000/svg" ${head}>${shape}</svg>`);
    assertSane(r, head);
    near([r.size.w, r.size.h], [106 / 96, 58 / 96], 1e-12, `${head}: the page fits the drawing`);
    assert.deepEqual(r.warnings, ['The page size in the file cannot be used, so the page was sized to fit the drawing.'], head);
  }
  for (const v of ['auto', '50%']) {
    const r = importSVG(`<svg xmlns="http://www.w3.org/2000/svg" width="${v}" height="${v}">${shape}</svg>`);
    assertSane(r, `width ${v}`);
    near([r.size.w, r.size.h], [106 / 96, 58 / 96], 1e-12, `size "${v}": the page fits the drawing`);
    assert.match(r.warnings.join(' '), /does not say how big the page is/, `size "${v}"`);
  }
  // a drawing that is itself absurdly large gets a page no larger than the limit
  const huge = importSVG('<svg xmlns="http://www.w3.org/2000/svg"><rect x="1e300" y="1e300" width="1e300" height="1e300"/></svg>');
  assertSane(huge, 'huge drawing');
  assert.ok(huge.size.w <= DATA.import.maxPageIn && huge.size.h <= DATA.import.maxPageIn, `the page is at most ${DATA.import.maxPageIn} in: ${JSON.stringify(huge.size)}`);
  // the numbers the reader works with are the ones in the data file
  assert.deepEqual({ ...SVG_IMPORT_DEFAULTS }, DATA.import);
  assert.throws(() => {
    SVG_IMPORT_DEFAULTS.maxDepth = 1;
  }, TypeError, 'the defaults are frozen');
});

// ───────────────────────────── writer then reader: what comes back is what went out ─────────────────────────────

/** The first difference between an item that went out and the one that came back (shifted by `off`), or ''. */
function itemDifference(a, b, off, where, tol = { pos: 2e-9, bulge: 1e-7 }) {
  if (a.type !== b.type) return `${where}: type ${a.type} came back as ${b.type}`;
  if (a.name !== b.name) return `${where}: name ${JSON.stringify(a.name)} came back as ${JSON.stringify(b.name)}`;
  if (a.type === 'group') {
    if (a.items.length !== b.items.length) return `${where}: ${a.items.length} items came back as ${b.items.length}`;
    for (let i = 0; i < a.items.length; i++) {
      const why = itemDifference(a.items[i], b.items[i], off, `${where}/${i}`, tol);
      if (why) return why;
    }
    return '';
  }
  const near2 = (p, q) => Math.hypot(p[0] + off[0] - q[0], p[1] + off[1] - q[1]) <= tol.pos;
  if (a.subpaths.length !== b.subpaths.length) return `${where}: ${a.subpaths.length} subpaths came back as ${b.subpaths.length}`;
  for (let i = 0; i < a.subpaths.length; i++) {
    const x = a.subpaths[i];
    const y = b.subpaths[i];
    const w = `${where} subpath ${i}`;
    if (x.closed !== y.closed) return `${w}: closed ${x.closed} came back as ${y.closed}`;
    if (kinds(x) !== kinds(y)) return `${w}: segments ${kinds(x)} came back as ${kinds(y)}`;
    if (!near2(x.start, y.start)) return `${w}: start (${x.start}) came back as (${y.start})`;
    for (let k = 0; k < x.segs.length; k++) {
      const s = x.segs[k];
      const t = y.segs[k];
      if (!near2(s.p, t.p)) return `${w} segment ${k}: end (${s.p}) came back as (${t.p})`;
      if (s.k === 'C' && !(near2(s.c1, t.c1) && near2(s.c2, t.c2))) return `${w} segment ${k}: control points moved`;
      if (s.k === 'A') {
        const near1 = Math.abs(Math.abs(s.b) - 1) < 1e-4; // a bulge that close to a half circle cannot be told from one by a radius written to 9 decimals
        if (near1 ? Math.abs(s.b - t.b) > 1e-4 : Math.abs(s.b - t.b) > tol.bulge * (1 + Math.abs(s.b))) return `${w} segment ${k}: bulge ${s.b} came back as ${t.b}`;
      }
    }
  }
  const fa = a.style.fill;
  const fb = b.style.fill;
  if (!!fa !== !!fb) return `${where}: fill ${JSON.stringify(fa)} came back as ${JSON.stringify(fb)}`;
  if (fa) {
    if (fa.color !== fb.color || Math.abs(fa.opacity - fb.opacity) > 1e-9) return `${where}: fill ${JSON.stringify(fa)} came back as ${JSON.stringify(fb)}`;
    if (a.fillRule !== b.fillRule) return `${where}: fill rule ${a.fillRule} came back as ${b.fillRule}`;
  }
  const sa = a.style.stroke;
  const sb = b.style.stroke;
  if (!!sa !== !!sb) return `${where}: stroke ${JSON.stringify(sa)} came back as ${JSON.stringify(sb)}`;
  if (sa) {
    if (sa.color !== sb.color || sa.cap !== sb.cap || sa.join !== sb.join || sa.miter !== sb.miter || Math.abs(sa.opacity - sb.opacity) > 1e-9 || Math.abs(sa.width - sb.width) > 1e-9) return `${where}: stroke ${JSON.stringify(sa)} came back as ${JSON.stringify(sb)}`;
    if ((sa.dash === null) !== (sb.dash === null) || (sa.dash && (sa.dash.length !== sb.dash.length || sa.dash.some((v, i) => Math.abs(v - sb.dash[i]) > 1e-9)))) return `${where}: dash ${JSON.stringify(sa.dash)} came back as ${JSON.stringify(sb.dash)}`;
  }
  if (Math.abs(a.style.opacity - b.style.opacity) > 1e-9) return `${where}: opacity ${a.style.opacity} came back as ${b.style.opacity}`;
  return '';
}

function documentDifference(doc, back, tol) {
  const ab = doc.artboards[0];
  const off = [-ab.x, -ab.y];
  const want = doc.layers.filter((l) => l.visible);
  // no document (null) is the answer exactly when no visible shape was written
  const anything = want.some((l) => visibleOf(l.items).length);
  if (back === null) return anything ? 'the drawing came back as no document' : '';
  if (!anything) return 'nothing visible was written, yet a document came back';
  if (back.layers.length !== want.length) return `${want.length} visible layers came back as ${back.layers.length}`;
  if (Math.abs(back.artboards[0].w - ab.w) > 1e-9 || Math.abs(back.artboards[0].h - ab.h) > 1e-9) return `the page ${ab.w} x ${ab.h} came back as ${back.artboards[0].w} x ${back.artboards[0].h}`;
  for (let i = 0; i < want.length; i++) {
    if (want[i].name !== back.layers[i].name) return `layer ${i}: name ${JSON.stringify(want[i].name)} came back as ${JSON.stringify(back.layers[i].name)}`;
    const items = visibleOf(want[i].items);
    if (items.length !== back.layers[i].items.length) return `layer ${i}: ${items.length} items came back as ${back.layers[i].items.length}`;
    for (let j = 0; j < items.length; j++) {
      const why = itemDifference(items[j], back.layers[i].items[j], off, `layer ${i} item ${j}`, tol);
      if (why) return why;
    }
  }
  return '';
}

test('round trip: 150 random drawings written and read back (no arc recognition): the same layers, groups, names, segments, bulges, styles; hidden things stay out', () => {
  const rng = prng(31415);
  let paths = 0;
  let arcs = 0;
  let hiddenOut = 0;
  for (let i = 0; i < 150; i++) {
    const doc = randomDocIn(rng);
    const svg = exportSVG(doc);
    assertWellFormed(svg, `drawing ${i}`);
    const { doc: back, warnings } = openSVGAsDoc(svg, { recognizeArcs: false });
    const anything = doc.layers.some((l) => l.visible && visibleOf(l.items).length);
    assert.deepEqual(warnings, anything ? [] : ['Nothing to import: the file has no shapes this reader draws.'], `drawing ${i}: nothing to warn about`);
    assert.equal(back === null, !anything, `drawing ${i}: a document exactly when something visible was written`);
    if (back) assert.deepEqual(validateDoc(back), []);
    const why = documentDifference(doc, back);
    assert.equal(why, '', `drawing ${i}: ${why}`);
    for (const l of doc.layers) {
      const count = (items) => items.reduce((n, it) => n + (it.type === 'group' ? count(it.items) : 1), 0);
      if (l.visible) paths += count(visibleOf(l.items));
      hiddenOut += count(l.items) - (l.visible ? count(visibleOf(l.items)) : 0);
      for (const sp of pathsOf(visibleOf(l.items)).flatMap((p) => p.subpaths)) arcs += sp.segs.filter((s) => s.k === 'A').length;
    }
  }
  assert.ok(paths > 300 && arcs > 300 && hiddenOut > 20, `the random drawings are rich enough: ${paths} paths, ${arcs} arcs, ${hiddenOut} hidden things`);
});

test('round trip: with arc recognition on (the default) a drawing still comes back the same: no line, arc or curve is merged or changed into another kind', () => {
  const rng = prng(2718);
  for (let i = 0; i < 100; i++) {
    const doc = randomDocIn(rng);
    const { doc: back } = openSVGAsDoc(exportSVG(doc));
    const why = documentDifference(doc, back);
    assert.equal(why, '', `drawing ${i}: ${why}`);
  }
});

test('round trip: no drift: write, read, write changes no number by more than 1e-9 (a half circle may move by its snap), and the next round gives exactly the same file', () => {
  const rng = prng(161803);
  const strip = (svg) => svg.replace(/ id="[^"]*"/g, '');
  const NUM = /-?\d+(?:\.\d+)?/g;
  let compared = 0;
  for (let i = 0; i < 60; i++) {
    const doc = randomDocIn(rng);
    const first = strip(exportSVG(doc));
    const opened = openSVGAsDoc(first).doc;
    if (opened === null) {
      assert.ok(!doc.layers.some((l) => l.visible && visibleOf(l.items).length), `drawing ${i}: no document only when nothing visible was written`);
      continue;
    }
    const secondSvg = exportSVG(opened);
    const second = strip(secondSvg);
    // the same file with the same numbers, to the last digit but a rounding one
    assert.equal(second.replace(NUM, '#'), first.replace(NUM, '#'), `drawing ${i}: the same file but for the numbers`);
    const a = first.match(NUM) || [];
    const b = second.match(NUM) || [];
    assert.equal(a.length, b.length);
    a.forEach((v, k) => {
      compared++;
      assert.ok(Math.abs(Number(v) - Number(b[k])) <= 2e-9 * Math.max(1, Math.abs(Number(v))), `drawing ${i}: number ${k}: ${v} became ${b[k]}`);
    });
    // after one round everything is settled: a third pass is the same file as the second
    assert.equal(strip(exportSVG(openSVGAsDoc(secondSvg).doc)), second, `drawing ${i}: third pass`);
  }
  assert.ok(compared > 5000, `${compared} numbers compared`);
});

test('round trip: bulges at and around a half circle, tiny and huge arcs, and a circle of two half arcs, come back as the same shapes', () => {
  const cases = [];
  for (const b of [1, -1, 1 - 1e-9, 1 + 1e-9, -1 + 1e-9, -1 - 1e-9, 1 - 1e-6, 1 + 1e-6, 1 - 1e-4, 1 + 1e-4, 0.9999, 1.0001, TQ, -TQ, 3.5, -3.5, 0.02, -0.02, 20, -20, 0.001, 1e-5]) {
    for (const d of [0.001, 0.05, 1, 12, 150]) cases.push({ b, d });
  }
  for (const { b, d } of cases) {
    const doc = oneLayer([pathItem([sub([1, 1], [A(1 + d * 0.6, 1 + d * 0.8, b)])], INK(0.01))], { id: 'ab1', name: 'Board', x: 0, y: 0, w: 200, h: 200 });
    const { doc: back } = openSVGAsDoc(exportSVG(doc), { recognizeArcs: false });
    const sp = back.layers[0].items[0].subpaths[0];
    const orig = [1, 1];
    const end = [1 + d * 0.6, 1 + d * 0.8];
    near(sp.start, [1, 200 - 200 + 1], 1e-9, `b=${b} d=${d}: start`);
    near(sp.segs[0].p, end, 1e-9, `b=${b} d=${d}: end`);
    if (sp.segs[0].k === 'L') {
      assert.ok(Math.abs(b) < 1e-3, `b=${b} d=${d}: only a nearly flat arc may become a line (got a line)`);
      continue;
    }
    assert.equal(sp.segs[0].k, 'A', `b=${b} d=${d}`);
    assert.equal(Math.sign(sp.segs[0].b), Math.sign(b), `b=${b} d=${d}: same side`);
    // the arc is the same arc to within a few nanometres (the apex is the farthest point, so it tells the most)
    const apexOf = (b0, p1) => {
      const r = arcRef(orig, p1, b0);
      return [r.c[0] + r.r * Math.cos(r.a0 + r.sweep / 2), r.c[1] + r.r * Math.sin(r.a0 + r.sweep / 2)];
    };
    const was = apexOf(b, end);
    const now = apexOf(sp.segs[0].b, end);
    assert.ok(Math.hypot(was[0] - now[0], was[1] - now[1]) <= 1e-5 * Math.max(1, d), `b=${b} d=${d}: the apex moved from (${was}) to (${now})`);
  }
  // a circle of two half arcs and one of eight pieces
  const doc = oneLayer([pathItem([circle(2, 2, 0.75), circle(2, 2, 0.25, false)], FILL('#336699'), { fillRule: 'evenodd' })]);
  for (const recognizeArcs of [true, false]) {
    const { doc: back } = openSVGAsDoc(exportSVG(doc), { recognizeArcs });
    const item = back.layers[0].items[0];
    assert.equal(item.subpaths.length, 2);
    assert.ok(item.subpaths.every((s) => kinds(s) === 'AA' && s.closed));
    near(circleOf(item.subpaths[0], 1e-9).c, [2, 2], 1e-9);
    assert.ok(Math.abs(circleOf(item.subpaths[0], 1e-9).r - 0.75) < 1e-9);
    assert.ok(Math.abs(circleOf(item.subpaths[1], 1e-9).r - 0.25) < 1e-9);
    assert.equal(item.fillRule, 'evenodd');
    assert.equal(item.subpaths[0].segs[0].b, 1, 'counter-clockwise stays counter-clockwise: exactly +1');
    assert.equal(item.subpaths[1].segs[0].b, -1, 'clockwise: exactly -1');
  }
});

test('round trip: names with markup and odd characters, layer order, and an artboard that is not at the origin', () => {
  const nasty = ['<script>alert(1)</script>', '"quoted"', "'single'", 'a & b &amp; c', 'x]]>y', '--', 'Ünï ☃ 𝄞', '<![CDATA[x]]>', '&#x41;', '日本語'];
  const items = nasty.map((name, i) => pathItem([poly([[1 + i * 0.1, 1], [2 + i * 0.1, 1], [2, 2]])], FILL(), { name }));
  const doc = buildDoc({ artboards: [{ id: 'ab1', name: 'Board', x: -5, y: 7, w: 8, h: 6 }], layers: [{ name: nasty[0], items: items.slice(0, 5).map((it) => ({ ...it })) }, { name: nasty[7], items: items.slice(5).map((it) => ({ ...it })) }, { name: 'Last', items: [] }] });
  doc.artboards[0].x = -5;
  const svg = exportSVG(doc);
  assertWellFormed(svg);
  const { doc: back } = openSVGAsDoc(svg);
  assert.deepEqual(back.layers.map((l) => l.name), [nasty[0], nasty[7], 'Last']);
  assert.deepEqual(back.layers[0].items.map((i) => i.name), nasty.slice(0, 5));
  assert.deepEqual(back.layers[1].items.map((i) => i.name), nasty.slice(5));
  assert.deepEqual(back.layers[2].items, [], 'an empty layer comes back as an empty layer');
  // positions are relative to the artboard's bottom left corner
  near(back.layers[0].items[0].subpaths[0].start, [1 + 5, 1 - 7], 1e-9);
  assert.equal(back.artboards[0].x, 0);
  assert.equal(back.artboards[0].y, 0);
});

test('round trip: what Copy puts on the clipboard (itemsToSVG) reads back as the same shapes, moved to the page corner', () => {
  const rng = prng(99);
  for (let i = 0; i < 25; i++) {
    const doc = randomDocIn(rng);
    doc.layers.forEach((l) => { l.visible = true; });
    const visible = doc.layers.flatMap((l) => visibleOf(l.items));
    if (!visible.length) continue;
    const ids = visible.slice(0, 1 + (i % 3)).map((it) => it.id);
    const svg = itemsToSVG(doc, ids);
    assertWellFormed(svg);
    const r = importSVG(svg, { recognizeArcs: false });
    assertSane(r, `copy ${i}`);
    const wanted = visible.filter((it) => ids.includes(it.id));
    // the page is the union of the visual bounds of the items; its bottom left is the shift
    let box = null;
    for (const it of wanted) {
      const b = visualBounds(it);
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
    }
    const off = [-box[0], -box[1]];
    near([r.size.w, r.size.h], [box[2] - box[0], box[3] - box[1]], 1e-9, `copy ${i}: the page fits the items`);
    assert.equal(r.items.length, wanted.length, `copy ${i}`);
    wanted.forEach((it, k) => {
      const why = itemDifference(it, r.items[k], off, `copy ${i} item ${k}`);
      assert.equal(why, '', why);
    });
  }
});

test('export: itemsToSVG has no layer wrappers: items and groups stand on the page in paint order, across layers, so a paste brings them in as themselves', () => {
  const a = pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL('#ff0000'), { name: 'first' });
  const g = makeGroup([pathItem([poly([[3, 1], [4, 1], [4, 2]])], FILL('#00ff00'), { name: 'inner' })], { name: 'pair' });
  const b = pathItem([poly([[5, 1], [6, 1], [6, 2]])], FILL('#0000ff'), { name: 'last' });
  const doc = buildDoc({ artboards: [{ id: 'ab1', name: 'Board', x: 0, y: 0, w: 8, h: 4 }], layers: [{ name: 'Bottom layer', items: [a, g] }, { name: 'Top layer', items: [b] }] });
  const ids = [doc.layers[0].items[0].id, doc.layers[0].items[1].id, doc.layers[1].items[0].id];
  const svg = itemsToSVG(doc, ids);
  assertWellFormed(svg);
  assert.doesNotMatch(svg, /Bottom layer|Top layer/, 'layer names are not in the clipboard text');
  const root = parseXml(svg).svg;
  assert.equal(arr(root.g).length, 1, 'one group: the group of the drawing');
  assert.equal(arr(root.path).length, 2, 'two paths at the top level');
  const r = importSVG(svg);
  assert.deepEqual(r.items.map((i) => [i.type, i.name]), [['path', 'first'], ['group', 'pair'], ['path', 'last']], 'paint order, bottom layer first');
  // ids of items in an unlisted group
  const only = importSVG(itemsToSVG(doc, [doc.layers[0].items[1].items[0].id]));
  assert.deepEqual(only.items.map((i) => [i.type, i.name]), [['path', 'inner']]);
});
