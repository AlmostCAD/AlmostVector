import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLength,
  formatLength,
  formatPt,
  parsePt,
  parseAngle,
  formatAngle,
  toDisplay,
  fromDisplay,
  toDisplayDelta,
  fromDisplayDelta,
  PT_PER_IN,
  MM_PER_IN,
  MAX_LENGTH,
  withinMaxLength,
  LENGTH_UNITS,
  inToMm,
  mmToIn,
  inToPt,
  ptToIn,
} from '../src/core/units.js';
import { prng, rangeOf, near, nearPt } from './helpers.mjs';

const MM = 25.4;

test('units: constants and conversions', () => {
  assert.equal(PT_PER_IN, 72);
  assert.equal(MM_PER_IN, 25.4);
  assert.deepEqual(LENGTH_UNITS, ['frac', 'dec', 'mm', 'pt']);
  near(inToMm(2), 50.8, 1e-12);
  near(mmToIn(50.8), 2, 1e-12);
  near(inToPt(0.5), 36, 1e-12);
  near(ptToIn(36), 0.5, 1e-12);
});

test('parseLength: shop notation', () => {
  const table = [
    ['3-1/8', 3.125],
    ['3 1/8', 3.125],
    ["2'-6 1/2\"", 30.5],
    ["2'6\"", 30],
    ['25mm', 25 / MM],
    ['2.5cm', 25 / MM],
    ['36pt', 0.5],
    ['1.5in', 1.5],
    ['.75', 0.75],
    ['1/2', 0.5],
    ['1/2"', 0.5],
    ['3"', 3],
    ['3.5', 3.5],
    ['0', 0],
    ["5'", 60],
    ["2' 6\"", 30],
    ["2' 6 1/2\"", 30.5],
    ["2'-6\"", 30],
    ["2'6", 30],
    ['2ft 6in', 30],
    ['2ft6in', 30],
    ['2 ft', 24],
    ['1.2m', 1200 / MM],
    ['6 1/2"', 6.5],
    ['6 1/2 "', 6.5],
    ['6-1/2"', 6.5],
    ['12 mm', 12 / MM],
    ['1 in', 1],
    ['3 inches', 3],
    ['3 inch', 3],
    ['2 feet', 24],
    ['10 pt', 10 / 72],
    ['10pts', 10 / 72],
    ["1/2'", 6],
    ["2 1/2'", 30],
    ['  7  ', 7],
    ['7.', 7],
    ['-3 1/8"', -3.125],
    ['-1/2', -0.5],
    ['-.25', -0.25],
    ['+4', 4],
    ['3 1/8 IN', 3.125],
    ['25 MM', 25 / MM],
  ];
  for (const [text, want] of table) near(parseLength(text), want, 1e-12, JSON.stringify(text));
});

test('parseLength: typographic marks and spaces', () => {
  near(parseLength('3 1/8″'), 3.125, 1e-12);
  near(parseLength('2′-6 1/2″'), 30.5, 1e-12);
  near(parseLength('2″ × 3'), 6, 1e-12);
  near(parseLength('9 ÷ 2'), 4.5, 1e-12);
  near(parseLength('10 − 2'), 8, 1e-12);
  near(parseLength('10 - 2'), 8, 1e-12);
  near(parseLength('\t4 '), 4, 1e-12);
});

test('parseLength: arithmetic, precedence, brackets, and the hyphen rule (spaced minus subtracts, unspaced joins)', () => {
  const table = [
    ['3 - 1/8', 2.875],
    ['3 -1/8', 2.875],
    ['10-3', 7],
    ['10 - 2', 8],
    ['10 - 2 - 3', 5],
    ['3" + 1/2"', 3.5],
    ['3 1/2" + 1/4"', 3.75],
    ['1/2 + 1/4', 0.75],
    ['2 * 3.5"', 7],
    ['3.5" * 2', 7],
    ['10"/4', 2.5],
    ['10 / 4', 2.5],
    ['10 / 4 / 5', 0.5],
    ['1/2/2', 0.25],
    ['3/4 * 2', 1.5],
    ['2 * 3/4', 1.5],
    ['2 + 3 * 4', 14],
    ['(2 + 3) * 4', 20],
    ['-(2 + 3)', -5],
    ['2 * -3', -6],
    ['(3+4)*2', 14],
    ["2' - 6\"", 18],
    ["10' - 2'6\"", 90],
    ['25mm + 1"', 2 + (25 - 25.4) / MM],
    ['1" + 25.4mm', 2],
    ['100mm / 4', 25 / MM],
    ['1.5 * (2 + 1/2)', 3.75],
    ['3-1/8 + 3-1/8', 6.25],
    ['48 - 1/16', 47.9375],
    ['96-1/2', 96.5],
  ];
  for (const [text, want] of table) near(parseLength(text), want, 1e-12, JSON.stringify(text));
});

test('parseLength: bare numbers use the display unit', () => {
  near(parseLength('25'), 25, 1e-12);
  near(parseLength('25', { units: 'frac' }), 25, 1e-12);
  near(parseLength('25', { units: 'dec' }), 25, 1e-12);
  near(parseLength('25', { units: 'mm' }), 25 / MM, 1e-12);
  near(parseLength('36', { units: 'pt' }), 0.5, 1e-12);
  near(parseLength('1/2', { units: 'mm' }), 0.5 / MM, 1e-12);
  near(parseLength('25 + 1"', { units: 'mm' }), 25 / MM + 1, 1e-12);
  near(parseLength('1" + 25', { units: 'mm' }), 25 / MM + 1, 1e-12);
  near(parseLength('10 * 2', { units: 'mm' }), 20 / MM, 1e-12); // bare times bare stays bare: 20 mm
  near(parseLength('10 * 2mm', { units: 'mm' }), 20 / MM, 1e-12);
  near(parseLength('10mm * 2', { units: 'pt' }), 20 / MM, 1e-12, 'an explicit unit wins over the display unit');
  near(parseLength('(1 + 2) * 3', { units: 'pt' }), 9 / 72, 1e-12);
  near(parseLength('2" * 3', { units: 'mm' }), 6, 1e-12, 'a bare factor is a plain number');
  near(parseLength('7in', { units: 'mm' }), 7, 1e-12);
  near(parseLength('4', { units: 'bogus' }), 4, 1e-12, 'unknown display unit = inches');
  near(parseLength('4', {}), 4, 1e-12);
  near(parseLength('4', undefined), 4, 1e-12);
});

test('parseLength: things that are not lengths give NaN', () => {
  const bad = [
    '',
    '   ',
    'abc',
    '-',
    '+',
    '3 4',
    '3 x',
    '1/0',
    '1 / 0',
    '3" * 2"',
    '3" / 2"',
    '8 / 2"',
    '3 +',
    '(3',
    '3)',
    '1,5',
    '3..5',
    '3 ft in',
    "2' 6mm",
    '12 apples',
    '1e3',
    '$5',
    "2''",
    '3/',
    '/3',
    '3 1/',
    '3 1/0',
  ];
  for (const text of bad) assert.ok(Number.isNaN(parseLength(text)), `${JSON.stringify(text)} should be NaN, got ${parseLength(text)}`);
  assert.ok(Number.isNaN(parseLength(null)));
  assert.ok(Number.isNaN(parseLength(undefined)));
  assert.ok(Number.isNaN(parseLength({})));
  assert.equal(parseLength(5), 5, 'numbers pass through as a bare number');
});

test('parseLength: random expressions agree with a plain-JS evaluation (property test)', () => {
  const rng = prng(21);
  const rr = rangeOf(rng);
  /** random operand: [text, inches] in a random notation */
  const operand = () => {
    const kind = Math.floor(rng() * 8);
    const whole = Math.floor(rng() * 40);
    const num = 1 + Math.floor(rng() * 15);
    const den = [2, 4, 8, 16, 32, 64][Math.floor(rng() * 6)];
    const frac = num / den;
    switch (kind) {
      case 0: return [`${whole}`, whole];
      case 1: return [`${whole} ${num}/${den}"`, whole + frac];
      case 2: return [`${whole}-${num}/${den}`, whole + frac];
      case 3: {
        const v = Math.round(rr(0, 99) * 100) / 100;
        return [`${v}mm`, v / MM];
      }
      case 4: {
        const ft = Math.floor(rng() * 12);
        const inch = Math.floor(rng() * 12);
        return [`${ft}'${inch}"`, ft * 12 + inch];
      }
      case 5: {
        const v = Math.round(rr(0, 99) * 10) / 10;
        return [`${v}pt`, v / 72];
      }
      case 6: return [`${num}/${den}`, frac];
      default: {
        const v = Math.round(rr(0, 50) * 1000) / 1000;
        return [`${v}"`, v];
      }
    }
  };
  for (let n = 0; n < 400; n++) {
    const count = 1 + Math.floor(rng() * 4);
    const parts = [];
    let want = 0;
    for (let i = 0; i < count; i++) {
      const [text, value] = operand();
      if (i === 0) {
        parts.push(text);
        want = value;
      } else {
        const sub = rng() < 0.5;
        parts.push(sub ? ' - ' : ' + ', text);
        want += sub ? -value : value;
      }
    }
    const expr = parts.join('');
    near(parseLength(expr), want, 1e-9, expr);
    // scaled by a bare factor and divided by a bare divisor, in brackets
    const k = 1 + Math.floor(rng() * 9);
    near(parseLength(`(${expr}) * ${k}`), want * k, 1e-8, `(${expr}) * ${k}`);
    near(parseLength(`(${expr}) / ${k}`), want / k, 1e-8, `(${expr}) / ${k}`);
  }
});

test('formatLength: fractions to 1/64 (exact within 1e-7), whole numbers, pure fractions, zero, negatives', () => {
  const table = [
    [0, '0"'],
    [-0, '0"'],
    [3, '3"'],
    [96, '96"'],
    [3.125, '3 1/8"'],
    [0.5, '1/2"'],
    [0.25, '1/4"'],
    [0.75, '3/4"'],
    [1 / 64, '1/64"'],
    [63 / 64, '63/64"'],
    [12.5, '12 1/2"'],
    [-0.5, '-1/2"'],
    [-3.125, '-3 1/8"'],
    [-3, '-3"'],
    [3.0000000499, '3"'],
    [3.1249999501, '3 1/8"'],
    [47.9375, '47 15/16"'],
    [8 / 64, '1/8"'],
    [1 + 33 / 64, '1 33/64"'],
    [3.1234, '3.1234"'],
    [0.3333333333, '0.3333"'],
    [1 / 3, '0.3333"'],
    [3.12501, '3.125"'],
    [10.06, '10.06"'],
    [0.00001, '0"'],
    [-0.00001, '0"'],
    [-3.1234, '-3.1234"'],
    [2.00000004, '2"'],
    [0.99999999, '1"'],
  ];
  for (const [v, want] of table) assert.equal(formatLength(v), want, `formatLength(${v})`);
  assert.equal(formatLength(3.125, { units: 'frac' }), '3 1/8"');
});

test('formatLength: options denom and places, the other display units, bad input', () => {
  assert.equal(formatLength(0.25, { denom: 16 }), '1/4"');
  assert.equal(formatLength(1 / 64, { denom: 16 }), '0.0156"');
  assert.equal(formatLength(5 / 32, { denom: 16 }), '0.1563"');
  assert.equal(formatLength(5 / 32, { denom: 32 }), '5/32"');
  assert.equal(formatLength(1 / 3, { places: 2 }), '0.33"');
  assert.equal(formatLength(1 / 3, { places: 0 }), '0"');
  assert.equal(formatLength(2.6, { places: 0 }), '3"');
  assert.equal(formatLength(1 / 3, { places: 6 }), '0.333333"');
  assert.equal(formatLength(1 / 3, { places: 99 }), '0.33333333"', 'places is capped at 8');
  assert.equal(formatLength(3, { units: 'dec' }), '3"');
  assert.equal(formatLength(3.125, { units: 'dec' }), '3.125"');
  assert.equal(formatLength(10.06, { units: 'dec' }), '10.06"', 'no trailing zeros: not 10.0600"');
  assert.equal(formatLength(-0.5, { units: 'dec' }), '-0.5"');
  assert.equal(formatLength(-0.00001, { units: 'dec' }), '0"');
  assert.equal(formatLength(3.125, { units: 'dec', places: 2 }), '3.13"');
  assert.equal(formatLength(1, { units: 'mm' }), '25.4 mm');
  assert.equal(formatLength(3.125, { units: 'mm' }), '79.375 mm');
  assert.equal(formatLength(0, { units: 'mm' }), '0 mm');
  assert.equal(formatLength(-1, { units: 'mm' }), '-25.4 mm');
  assert.equal(formatLength(1 / 3, { units: 'mm' }), '8.4667 mm');
  assert.equal(formatLength(1 / 3, { units: 'mm', places: 1 }), '8.5 mm');
  assert.equal(formatLength(0.5, { units: 'pt' }), '36 pt');
  assert.equal(formatLength(1 / 72, { units: 'pt' }), '1 pt');
  assert.equal(formatLength(-0.00000001, { units: 'pt' }), '0 pt');
  for (const bad of [NaN, Infinity, -Infinity, undefined, null, 'x']) assert.equal(formatLength(bad), '', String(bad));
  assert.equal(formatLength(2, undefined), '2"');
  assert.equal(formatLength(2, {}), '2"');
  assert.equal(formatLength(0.5, { units: 'bogus' }), '1/2"', 'unknown units fall back to fractions');
  assert.equal(formatLength(0.5, { denom: 0 }), '1/2"', 'a bad denominator falls back to 64');
});

test('formatLength drops trailing zeros in decimals (fractions fallback and decimal inches) and never writes exponent notation', () => {
  assert.equal(formatLength(10.06), '10.06"');
  assert.equal(formatLength(10.06, { units: 'dec' }), '10.06"');
  assert.equal(formatLength(10.0600001, { units: 'dec' }), '10.06"');
  assert.equal(formatLength(0.1, { units: 'dec' }), '0.1"');
  assert.equal(formatLength(2.5, { units: 'dec', places: 6 }), '2.5"');
  assert.equal(formatLength(-10.06, { units: 'dec' }), '-10.06"');
  assert.equal(formatLength(100, { units: 'dec' }), '100"', 'a whole number loses its decimal point too, and its real zeros stay');
  assert.equal(formatLength(1.7, { denom: 16 }), '1.7"', 'not a sixteenth: decimals, trimmed');
  for (const v of [1e21, 1e22, 1.5e25, 123456789012345680000000, 1e100, 1e300, -1e21, -2.5e30, 1e9, 1e15]) {
    for (const units of ['frac', 'dec', 'mm', 'pt']) {
      const text = formatLength(v, { units });
      assert.ok(!/e/i.test(text), `${units}: ${v} -> "${text}" has no exponent`);
      assert.ok(/^-?\d+( mm| pt|")$/.test(text), `${units}: ${v} -> "${text}" is plain digits and a unit`);
    }
  }
  assert.equal(formatLength(1e21), '1000000000000000000000"');
  assert.equal(formatLength(-1e21, { units: 'dec' }), '-1000000000000000000000"');
  assert.equal(formatLength(1e21, { units: 'pt' }), '72000000000000000000000 pt');
  assert.equal(formatPt(1e21 / 72), '1000000000000000000000 pt');
  assert.ok(!/e/i.test(formatAngle(1e21)), 'angles too');
  // the digits written read back as the same number
  assert.equal(parseLength(formatLength(1e21, { units: 'dec' }), { units: 'dec' }), 1e21);
});

test('MAX_LENGTH is 10,000 inches either way, and withinMaxLength says whether a length is inside it', () => {
  assert.equal(MAX_LENGTH, 10000);
  for (const ok of [0, 1, -1, 9999.999, -9999.999, 10000, -10000]) assert.equal(withinMaxLength(ok), true, String(ok));
  for (const bad of [10000.001, -10000.001, 1e21, -1e21, Infinity, NaN, undefined, null, 'x']) assert.equal(withinMaxLength(bad), false, String(bad));
});

test('formatLength then parseLength gives the value back (property test, every display unit)', () => {
  const rng = prng(33);
  const rr = rangeOf(rng);
  for (let n = 0; n < 600; n++) {
    const kind = n % 4;
    const v = kind === 0 ? Math.floor(rr(-200, 200) * 64) / 64 : kind === 1 ? rr(-100, 100) : kind === 2 ? Math.floor(rr(0, 4000)) / 64 : rr(-2000, 2000);
    for (const units of ['frac', 'dec', 'mm', 'pt']) {
      const text = formatLength(v, { units });
      const back = parseLength(text, { units });
      assert.ok(Number.isFinite(back), `${text} parses`);
      // 4 decimals of inches, or 4 decimals of mm / pt
      const eps = units === 'mm' ? 6e-5 / MM : units === 'pt' ? 6e-5 / 72 : 6e-5;
      assert.ok(Math.abs(back - v) <= eps, `${units}: ${v} -> "${text}" -> ${back}`);
      if (units === 'frac' && Math.abs(v * 64 - Math.round(v * 64)) < 1e-9) assert.ok(Math.abs(back - v) <= 1e-12, 'exact fractions round-trip exactly');
    }
  }
});

test('formatPt / parsePt: stroke widths in points', () => {
  assert.equal(formatPt(1 / 72), '1 pt');
  assert.equal(formatPt(0.5 / 72), '0.5 pt');
  assert.equal(formatPt(0.25 / 72), '0.25 pt');
  assert.equal(formatPt(0), '0 pt');
  assert.equal(formatPt(10 / 72), '10 pt');
  assert.equal(formatPt(1 / 3 / 72), '0.333 pt');
  assert.equal(formatPt(1 / 3 / 72, 1), '0.3 pt');
  assert.equal(formatPt(NaN), '');
  near(parsePt('1'), 1 / 72, 1e-12);
  near(parsePt('0.5'), 0.5 / 72, 1e-12);
  near(parsePt('2 pt'), 2 / 72, 1e-12);
  near(parsePt('1/72"'), 1 / 72, 1e-12);
  near(parsePt('0.5mm'), 0.5 / MM, 1e-12);
  near(parsePt('1 + 1'), 2 / 72, 1e-12);
  near(parsePt('2 * 3'), 6 / 72, 1e-12);
  assert.ok(Number.isNaN(parsePt('wide')));
  for (const w of [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 12]) near(parsePt(formatPt(w / 72)), w / 72, 1e-12);
});

test('toDisplay / fromDisplay: CAD style (origin bottom-left, Y up) and down style (origin top-left, Y down)', () => {
  const ab = { x: 10, y: 20, w: 48, h: 96 };
  const cad = { coords: 'cad' };
  const down = { coords: 'down' };
  nearPt(toDisplay([13, 24], ab, cad), [3, 4], 1e-12);
  nearPt(toDisplay([10, 20], ab, cad), [0, 0], 1e-12);
  nearPt(toDisplay([58, 116], ab, cad), [48, 96], 1e-12);
  nearPt(toDisplay([13, 24], ab, down), [3, 92], 1e-12);
  nearPt(toDisplay([10, 116], ab, down), [0, 0], 1e-12);
  nearPt(toDisplay([58, 20], ab, down), [48, 96], 1e-12);
  nearPt(toDisplay([13, 24], ab, undefined), [3, 4], 1e-12);
  nearPt(toDisplay([13, 24], ab, {}), [3, 4], 1e-12);
  nearPt(toDisplay([13, 24], ab, { coords: 'weird' }), [3, 4], 1e-12);
  nearPt(fromDisplay([3, 4], ab, cad), [13, 24], 1e-12);
  nearPt(fromDisplay([3, 92], ab, down), [13, 24], 1e-12);
  nearPt(fromDisplay([0, 0], ab, down), [10, 116], 1e-12);
  // artboard at the origin: nothing moves in CAD style
  nearPt(toDisplay([5, 6], { x: 0, y: 0, w: 11, h: 8.5 }, cad), [5, 6], 0);
  nearPt(toDisplay([5, 6], { x: 0, y: 0, w: 11, h: 8.5 }, down), [5, 2.5], 1e-12);
  // fresh arrays
  const p = [1, 2];
  assert.notEqual(toDisplay(p, { x: 0, y: 0, w: 1, h: 1 }, cad), p);
  assert.deepEqual(p, [1, 2]);
});

test('toDisplay / fromDisplay: round trip for random artboards in both styles', () => {
  const rng = prng(44);
  const rr = rangeOf(rng);
  for (let n = 0; n < 300; n++) {
    const ab = { x: rr(-500, 500), y: rr(-500, 500), w: rr(1, 300), h: rr(1, 300) };
    const prefs = { coords: n % 2 ? 'down' : 'cad' };
    const p = [rr(-900, 900), rr(-900, 900)];
    nearPt(fromDisplay(toDisplay(p, ab, prefs), ab, prefs), p, 1e-9);
    nearPt(toDisplay(fromDisplay(p, ab, prefs), ab, prefs), p, 1e-9);
    const d = toDisplay(p, ab, prefs);
    // moving up on the page (document +y) is +y in CAD style and -y in down style
    const up = toDisplay([p[0], p[1] + 1], ab, prefs);
    near(up[1] - d[1], prefs.coords === 'down' ? -1 : 1, 1e-9);
    near(up[0] - d[0], 0, 1e-12);
    // the artboard corners
    if (prefs.coords === 'cad') nearPt(toDisplay([ab.x, ab.y], ab, prefs), [0, 0], 1e-12);
    else nearPt(toDisplay([ab.x, ab.y + ab.h], ab, prefs), [0, 0], 1e-12);
  }
});

test('toDisplayDelta / fromDisplayDelta: differences flip dy in the down style', () => {
  assert.deepEqual(toDisplayDelta([3, 4], { coords: 'cad' }), [3, 4]);
  assert.deepEqual(toDisplayDelta([3, 4], { coords: 'down' }), [3, -4]);
  assert.deepEqual(fromDisplayDelta([3, -4], { coords: 'down' }), [3, 4]);
  assert.deepEqual(toDisplayDelta([3, 4], undefined), [3, 4]);
  assert.ok(Object.is(toDisplayDelta([3, 0], { coords: 'down' })[1], -0) || toDisplayDelta([3, 0], { coords: 'down' })[1] === 0);
});

test('parseAngle / formatAngle: degrees at the UI, radians inside', () => {
  const table = [
    ['90', Math.PI / 2],
    ['90°', Math.PI / 2],
    ['90 deg', Math.PI / 2],
    ['90degrees', Math.PI / 2],
    ['45.5°', (45.5 * Math.PI) / 180],
    ['-30', -Math.PI / 6],
    ['0', 0],
    ['360', 2 * Math.PI],
    ['1.5708 rad', 1.5708],
    ['2 radians', 2],
    ['pi', Math.PI],
    ['π', Math.PI],
    ['2pi', 2 * Math.PI],
    ['pi/2', Math.PI / 2],
    ['45 + 45', Math.PI / 2],
    ['90 - 45', Math.PI / 4],
    ['360 / 8', Math.PI / 4],
    ['2 * 45', Math.PI / 2],
    ['45° * 2', Math.PI / 2],
    ['(30 + 60) / 2', Math.PI / 4],
    ['180°', Math.PI],
    ['.5', (0.5 * Math.PI) / 180],
  ];
  for (const [text, want] of table) near(parseAngle(text), want, 1e-12, JSON.stringify(text));
  for (const bad of ['', 'abc', '90 apples', '90°°', '1/0', '90 /', '(90']) assert.ok(Number.isNaN(parseAngle(bad)), JSON.stringify(bad));
  assert.ok(Number.isNaN(parseAngle(null)));
  assert.equal(formatAngle(Math.PI / 2), '90°');
  assert.equal(formatAngle(-Math.PI / 4), '-45°');
  assert.equal(formatAngle(0), '0°');
  assert.equal(formatAngle(-0), '0°');
  assert.equal(formatAngle(Math.PI), '180°');
  assert.equal(formatAngle(2 * Math.PI), '360°');
  assert.equal(formatAngle((45.5 * Math.PI) / 180), '45.5°');
  assert.equal(formatAngle(0.123456), '7.07°');
  assert.equal(formatAngle(0.123456, { places: 4 }), '7.0735°');
  assert.equal(formatAngle(0.123456, { places: 0 }), '7°');
  assert.equal(formatAngle(NaN), '');
  assert.equal(formatAngle(1e-12), '0°');
  const rng = prng(55);
  for (let n = 0; n < 200; n++) {
    const rad = (rng() * 2 - 1) * 4 * Math.PI;
    near(parseAngle(formatAngle(rad, { places: 6 })), rad, 1e-7);
  }
});
