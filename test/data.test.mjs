// The shop numbers in src/data (artboards.json, swatches.json) are plain data that people edit by hand: these tests catch typos.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseColor } from '../src/core/color.js';
import { createDoc, validateDoc } from '../src/core/doc/model.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data');
const load = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));

test('artboards.json: the paper and sheet metal sizes, each a valid size for a new document', () => {
  const list = load('artboards.json');
  assert.ok(Array.isArray(list));
  for (const a of list) {
    assert.deepEqual(Object.keys(a).sort(), ['group', 'h', 'name', 'w'], `${a.name}: exactly name, w, h, group`);
    assert.equal(typeof a.name, 'string');
    assert.ok(a.name.trim() === a.name && a.name.length > 0, `${a.name}: a clean name`);
    assert.ok(Number.isFinite(a.w) && a.w > 0 && Number.isFinite(a.h) && a.h > 0, `${a.name}: size above zero`);
    assert.ok(['Paper', 'Sheet metal'].includes(a.group), `${a.name}: group ${a.group}`);
    assert.deepEqual(validateDoc(createDoc({ w: a.w, h: a.h, name: a.name })), [], `${a.name} makes a valid document`);
  }
  assert.equal(new Set(list.map((a) => a.name)).size, list.length, 'names are unique');
  const by = Object.fromEntries(list.map((a) => [a.name, a]));
  // paper, inches (width x height, portrait)
  for (const [name, w, h] of [['Letter', 8.5, 11], ['Legal', 8.5, 14], ['Tabloid', 11, 17], ['ARCH C', 18, 24], ['ARCH D', 24, 36]]) {
    assert.deepEqual([by[name].w, by[name].h, by[name].group], [w, h, 'Paper'], name);
  }
  // sheets are named in feet and stored in inches
  const sheets = list.filter((a) => a.group === 'Sheet metal');
  assert.deepEqual(sheets.map((a) => a.name), ["3' x 8' sheet", "4' x 8' sheet", "4' x 10' sheet", "5' x 10' sheet", "5' x 20' sheet"]);
  for (const a of sheets) {
    const m = /^(\d+)' x (\d+)' sheet$/.exec(a.name);
    assert.ok(m, a.name);
    assert.deepEqual([a.w, a.h], [12 * Number(m[1]), 12 * Number(m[2])], `${a.name} is ${12 * m[1]} x ${12 * m[2]} in`);
  }
});

test('swatches.json: named colours as #rrggbb in lower case, no repeats, with black and white', () => {
  const list = load('swatches.json');
  assert.ok(Array.isArray(list) && list.length >= 10 && list.length <= 40, 'a short list');
  for (const s of list) {
    assert.deepEqual(Object.keys(s).sort(), ['color', 'group', 'name'], `${s.name}: exactly name, color, group`);
    assert.ok(typeof s.name === 'string' && s.name.trim() === s.name && s.name.length > 0);
    assert.equal(parseColor(s.color), s.color, `${s.name}: ${s.color} is a lower case #rrggbb colour`);
    assert.ok(typeof s.group === 'string' && s.group.length > 0);
  }
  assert.equal(new Set(list.map((s) => s.name)).size, list.length, 'names are unique');
  assert.equal(new Set(list.map((s) => s.color)).size, list.length, 'colours are unique');
  const by = Object.fromEntries(list.map((s) => [s.name, s.color]));
  assert.equal(by.Black, '#000000');
  assert.equal(by.White, '#ffffff');
  assert.ok(list.some((s) => s.group === 'Shop'), 'some shop colours');
});
