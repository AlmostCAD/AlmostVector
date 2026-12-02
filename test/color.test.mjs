import test from 'node:test';
import assert from 'node:assert/strict';
import { parseColor, toRgb, fromRgb, toHsb, fromHsb, COLOR_NAMES } from '../src/core/color.js';
import { prng, near } from './helpers.mjs';

const hexOf = (r, g, b) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

test('parseColor: hex forms, case, spaces, missing #', () => {
  const table = [
    ['#abc', '#aabbcc'],
    ['#ABC', '#aabbcc'],
    ['#aabbcc', '#aabbcc'],
    ['#AABBCC', '#aabbcc'],
    ['  #1a2b3c  ', '#1a2b3c'],
    ['abc', '#aabbcc'],
    ['ff0000', '#ff0000'],
    ['#000', '#000000'],
    ['#fff', '#ffffff'],
    ['#f008', '#ff0000'],
    ['#ff000080', '#ff0000'],
    ['#4a90e2', '#4a90e2'],
  ];
  for (const [text, want] of table) assert.equal(parseColor(text), want, text);
});

test('parseColor: rgb() and rgba(), commas or spaces, percentages, clamping, rounding', () => {
  const table = [
    ['rgb(255, 0, 0)', '#ff0000'],
    ['rgb(255,0,0)', '#ff0000'],
    ['RGB( 0 , 128 , 255 )', '#0080ff'],
    ['rgb(0 128 255)', '#0080ff'],
    ['rgb(100%, 50%, 0%)', '#ff8000'],
    ['rgb(10.4, 10.6, 300)', '#0a0bff'],
    ['rgb(-5, 0, 0)', '#000000'],
    ['rgba(1, 2, 3, 0.5)', '#010203'],
    ['rgb(1 2 3 / 50%)', '#010203'],
    ['rgb(0, 0, 0)', '#000000'],
  ];
  for (const [text, want] of table) assert.equal(parseColor(text), want, text);
});

test('parseColor: names (case insensitive) and everything that is not a colour', () => {
  assert.equal(parseColor('red'), '#ff0000');
  assert.equal(parseColor('Red'), '#ff0000');
  assert.equal(parseColor(' BLACK '), '#000000');
  assert.equal(parseColor('white'), '#ffffff');
  assert.equal(parseColor('gray'), '#808080');
  assert.equal(parseColor('grey'), '#808080');
  assert.equal(parseColor('orange'), '#ffa500');
  for (const [name, hex] of Object.entries(COLOR_NAMES)) {
    assert.match(hex, /^#[0-9a-f]{6}$/, name);
    assert.equal(parseColor(name), hex, name);
    assert.equal(parseColor(name.toUpperCase()), hex, name);
  }
  const bad = ['', '  ', '#', '#12', '#12345', '#1234567', '#ggg', 'ggg', 'rgb(1,2)', 'rgb(a,b,c)', 'rgb(1,2,3,4,5)', 'rgb(1,2,3', 'none', 'transparent', 'notacolor', 'red blue', '#abc#', 'hsl(0,0%,0%)', '__proto__', 'constructor', 'toString'];
  for (const b of bad) assert.equal(parseColor(b), null, JSON.stringify(b));
  for (const b of [null, undefined, 5, {}, [], true, NaN]) assert.equal(parseColor(b), null, String(b));
});

test('toRgb / fromRgb: every shorthand colour and a hundred thousand random ones round-trip exactly', () => {
  for (let i = 0; i < 4096; i++) {
    const hex = '#' + i.toString(16).padStart(3, '0');
    const rgb = toRgb(hex);
    assert.equal(rgb.r, ((i >> 8) & 15) * 17);
    assert.equal(rgb.g, ((i >> 4) & 15) * 17);
    assert.equal(rgb.b, (i & 15) * 17);
    assert.equal(fromRgb(rgb), parseColor(hex));
  }
  const rng = prng(3);
  for (let n = 0; n < 100000; n++) {
    const r = Math.floor(rng() * 256);
    const g = Math.floor(rng() * 256);
    const b = Math.floor(rng() * 256);
    const hex = hexOf(r, g, b);
    assert.deepEqual(toRgb(hex), { r, g, b });
    assert.equal(fromRgb(r, g, b), hex);
    assert.equal(fromRgb({ r, g, b }), hex);
    assert.equal(fromRgb([r, g, b]), hex);
  }
  assert.equal(toRgb('nope'), null);
  assert.deepEqual(toRgb('rgb(1, 2, 3)'), { r: 1, g: 2, b: 3 });
  assert.deepEqual(toRgb('red'), { r: 255, g: 0, b: 0 });
});

test('fromRgb: rounds and clamps; bad input gives null', () => {
  assert.equal(fromRgb(127.5, 0.4, 254.6), '#8000ff');
  assert.equal(fromRgb(-10, 300, 0), '#00ff00');
  assert.equal(fromRgb({ r: 1, g: 2, b: 3 }), '#010203');
  assert.equal(fromRgb(NaN, 0, 0), null);
  assert.equal(fromRgb(0, 0), null);
  assert.equal(fromRgb({ r: 1, g: 2 }), null);
  assert.equal(fromRgb(null), null);
  assert.equal(fromRgb(), null);
});

test('toHsb: known colours (hue degrees, saturation and brightness percent)', () => {
  const table = [
    ['#ff0000', 0, 100, 100],
    ['#ffff00', 60, 100, 100],
    ['#00ff00', 120, 100, 100],
    ['#00ffff', 180, 100, 100],
    ['#0000ff', 240, 100, 100],
    ['#ff00ff', 300, 100, 100],
    ['#ffffff', 0, 0, 100],
    ['#000000', 0, 0, 0],
    ['#808080', 0, 0, (128 / 255) * 100],
    ['#800000', 0, 100, (128 / 255) * 100],
    ['#ff8000', (128 / 255) * 60, 100, 100],
    ['#4a90e2', 212.37, 67.26, 88.63],
  ];
  for (const [hex, h, s, b] of table) {
    const got = toHsb(hex);
    near(got.h, h, 0.05, `${hex} hue`);
    near(got.s, s, 0.01, `${hex} saturation`);
    near(got.b, b, 0.01, `${hex} brightness`);
  }
  assert.equal(toHsb('nope'), null);
});

test('fromHsb: known values, hue wraps, saturation / brightness clamp, bad input gives null', () => {
  assert.equal(fromHsb({ h: 0, s: 100, b: 100 }), '#ff0000');
  assert.equal(fromHsb({ h: 120, s: 100, b: 100 }), '#00ff00');
  assert.equal(fromHsb({ h: 240, s: 100, b: 100 }), '#0000ff');
  assert.equal(fromHsb({ h: 60, s: 100, b: 100 }), '#ffff00');
  assert.equal(fromHsb({ h: 180, s: 100, b: 50 }), '#008080');
  assert.equal(fromHsb({ h: 0, s: 0, b: 100 }), '#ffffff');
  assert.equal(fromHsb({ h: 200, s: 0, b: 0 }), '#000000');
  assert.equal(fromHsb({ h: 123, s: 0, b: 50 }), '#808080');
  assert.equal(fromHsb({ h: 360, s: 100, b: 100 }), '#ff0000');
  assert.equal(fromHsb({ h: 720, s: 100, b: 100 }), '#ff0000');
  assert.equal(fromHsb({ h: -120, s: 100, b: 100 }), '#0000ff');
  assert.equal(fromHsb({ h: 0, s: 250, b: 100 }), '#ff0000');
  assert.equal(fromHsb({ h: 0, s: -5, b: 100 }), '#ffffff');
  assert.equal(fromHsb({ h: 0, s: 100, b: 500 }), '#ff0000');
  assert.equal(fromHsb(null), null);
  assert.equal(fromHsb({ h: NaN, s: 0, b: 0 }), null);
  assert.equal(fromHsb({ h: 0, s: 0 }), null);
});

test('toHsb then fromHsb gives every colour back exactly (all shorthand colours, 8,000 spread over the cube, random ones)', () => {
  for (let i = 0; i < 4096; i++) {
    const hex = '#' + i.toString(16).padStart(3, '0');
    const want = parseColor(hex);
    assert.equal(fromHsb(toHsb(hex)), want, hex);
  }
  for (let v = 0; v < 0x1000000; v += 2093) {
    const hex = '#' + v.toString(16).padStart(6, '0');
    assert.equal(fromHsb(toHsb(hex)), hex, hex);
  }
  const rng = prng(8);
  for (let n = 0; n < 50000; n++) {
    const hex = hexOf(Math.floor(rng() * 256), Math.floor(rng() * 256), Math.floor(rng() * 256));
    const hsb = toHsb(hex);
    assert.ok(hsb.h >= 0 && hsb.h < 360, `hue ${hsb.h}`);
    assert.ok(hsb.s >= 0 && hsb.s <= 100 && hsb.b >= 0 && hsb.b <= 100);
    assert.equal(fromHsb(hsb), hex, hex);
  }
});

test('HSB behaves like the sliders: brightness scales the channels, saturation 0 is grey, hue is cyclic', () => {
  const rng = prng(12);
  for (let n = 0; n < 200; n++) {
    const h = rng() * 360;
    const s = rng() * 100;
    const b = rng() * 100;
    const hex = fromHsb({ h, s, b });
    const rgb = toRgb(hex);
    // the largest channel is brightness * 255 (within rounding), the smallest is that times (1 - s)
    const max = Math.max(rgb.r, rgb.g, rgb.b);
    const min = Math.min(rgb.r, rgb.g, rgb.b);
    near(max, (b / 100) * 255, 0.51, 'max channel');
    near(min, (b / 100) * 255 * (1 - s / 100), 0.51, 'min channel');
    assert.equal(fromHsb({ h: h + 360, s, b }), hex);
    assert.equal(fromHsb({ h, s: 0, b }), fromRgb((b / 100) * 255, (b / 100) * 255, (b / 100) * 255));
  }
});
