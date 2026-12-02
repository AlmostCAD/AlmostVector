// src/app/rulers.js: which ticks a ruler has and what it writes on them, in each display unit and at each zoom; and that drawRuler
// puts them where the view says (a recording context stands in for the canvas).
import test from 'node:test';
import assert from 'node:assert/strict';
import { rulerTicks, rulerLabel, drawRuler, RULER_SIZE } from '../src/app/rulers.js';
import { near } from './helpers.mjs';

const labels = (t) => t.filter((x) => x.level === 2).map((x) => x.label);
const count = (t, level) => t.filter((x) => x.level === level).length;

test('fractions at 100%: a number on every inch, ticks at every eighth, a longer one at the half', () => {
  const t = rulerTicks({ units: 'frac', pxPerIn: 72, lo: 0, hi: 10 });
  assert.deepEqual(labels(t), ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  assert.equal(t.length, 81);
  assert.equal(count(t, 1), 10, 'a middle tick at each half inch');
  assert.equal(t.find((x) => x.pos === 0.5).level, 1);
  assert.equal(t.find((x) => x.pos === 0.125).level, 0);
  assert.equal(t.find((x) => x.pos === 3).label, '3');
});

test('fractions zoomed in: the numbers become fractions, down to 1/64 and no finer', () => {
  const t = rulerTicks({ units: 'frac', pxPerIn: 720, lo: 0, hi: 2 });
  assert.deepEqual(labels(t).slice(0, 5), ['0', '1/8', '1/4', '3/8', '1/2']);
  assert.ok(labels(t).includes('1 1/8') && labels(t).includes('1 7/8'));
  const deep = rulerTicks({ units: 'frac', pxPerIn: 4608, lo: 0, hi: 0.25 });
  assert.equal(labels(deep)[1], '1/64', 'the finest the ruler writes');
  assert.equal(count(deep, 0) + count(deep, 1), 0, 'with nothing finer to tick, every tick has its number');
});

test('fractions zoomed out: numbers every 10 and every 50 inches, the minor tick follows', () => {
  const t = rulerTicks({ units: 'frac', pxPerIn: 7.2, lo: 0, hi: 100 });
  assert.deepEqual(labels(t), ['0', '10', '20', '30', '40', '50', '60', '70', '80', '90', '100']);
  assert.equal(t[1].pos - t[0].pos, 1);
  const far = rulerTicks({ units: 'frac', pxPerIn: 2.16, lo: 0, hi: 600 });
  assert.deepEqual(labels(far).slice(0, 4), ['0', '50', '100', '150']);
});

test('decimals: numbers every inch at 100%, tenths between, labels without trailing zeros', () => {
  const t = rulerTicks({ units: 'dec', pxPerIn: 72, lo: 0, hi: 10 });
  assert.deepEqual(labels(t), ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  near(t[1].pos - t[0].pos, 0.1, 1e-12);
  const z = rulerTicks({ units: 'dec', pxPerIn: 720, lo: 3, hi: 4 });
  assert.deepEqual(labels(z), ['3', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '4']);
});

test('millimetres: the ticks are on millimetre values, not on inch values', () => {
  const t = rulerTicks({ units: 'mm', pxPerIn: 72, lo: 0, hi: 10 });
  assert.deepEqual(labels(t), ['0', '50', '100', '150', '200', '250']);
  near(t.find((x) => x.label === '50').pos, 50 / 25.4, 1e-12);
  const z = rulerTicks({ units: 'mm', pxPerIn: 360, lo: 0, hi: 2 });
  assert.deepEqual(labels(z).slice(0, 4), ['0', '5', '10', '15']);
  near(z[1].pos - z[0].pos, 0.5 / 25.4, 1e-12);
});

test('points: the ticks are on point values', () => {
  const t = rulerTicks({ units: 'pt', pxPerIn: 72, lo: 0, hi: 10 });
  assert.deepEqual(labels(t), ['0', '100', '200', '300', '400', '500', '600', '700']);
  const z = rulerTicks({ units: 'pt', pxPerIn: 1440, lo: 0, hi: 1 });
  assert.deepEqual(labels(z).slice(0, 4), ['0', '5', '10', '15']);
});

test('a ruler that starts left of the origin counts down through zero', () => {
  const t = rulerTicks({ units: 'frac', pxPerIn: 72, lo: -3.5, hi: 3.5 });
  assert.deepEqual(labels(t), ['-3', '-2', '-1', '0', '1', '2', '3']);
  assert.equal(t[0].pos, -3.5);
  assert.equal(t[0].level, 1);
});

test('labelled ticks are never closer than 64 pixels, and ticks never closer than 6', () => {
  for (const units of ['frac', 'dec', 'mm', 'pt']) {
    for (const pxPerIn of [2, 7.2, 18, 72, 180, 720, 2000]) {
      const t = rulerTicks({ units, pxPerIn, lo: 0, hi: Math.max(2, 900 / pxPerIn) });
      const lab = t.filter((x) => x.level === 2);
      for (let i = 1; i < lab.length; i++) assert.ok((lab[i].pos - lab[i - 1].pos) * pxPerIn >= 64 - 1e-6, `${units} at ${pxPerIn} px/in: labels ${lab[i - 1].label} and ${lab[i].label}`);
      for (let i = 1; i < t.length; i++) assert.ok((t[i].pos - t[i - 1].pos) * pxPerIn >= 6 - 1e-6 || t[i].level === 2, `${units} at ${pxPerIn} px/in: ticks too close`);
    }
  }
});

test('a visible stretch that would need thousands of ticks gives none, instead of freezing', () => {
  assert.deepEqual(rulerTicks({ units: 'frac', pxPerIn: 72, lo: 0, hi: 1e7 }), []);
});

test('rulerLabel: the number in the display unit without its sign, zero as 0', () => {
  assert.equal(rulerLabel('frac', 3.125), '3 1/8');
  assert.equal(rulerLabel('frac', 0), '0');
  assert.equal(rulerLabel('frac', -0.5), '-1/2');
  assert.equal(rulerLabel('frac', 12), '12');
  assert.equal(rulerLabel('dec', 2.5), '2.5');
  assert.equal(rulerLabel('dec', 1), '1');
  assert.equal(rulerLabel('dec', 10), '10', 'trailing zeros come off decimals only');
  assert.equal(rulerLabel('dec', 0.125), '0.125');
  assert.equal(rulerLabel('mm', 1), '25.4');
  assert.equal(rulerLabel('pt', 1), '72');
});

/** A canvas context that only remembers what was drawn. */
function recorder() {
  const log = [];
  const ctx = new Proxy({}, {
    get(_, name) {
      if (name === 'log') return log;
      return (...args) => { log.push([String(name), ...args]); };
    },
    set(_, name, value) {
      log.push(['set', String(name), value]);
      return true;
    },
  });
  return ctx;
}
const colors = { bg: '#101010', tick: '#555555', text: '#aaaaaa', accent: '#2f8fd8', edge: '#222222' };

test('drawRuler: ticks at the screen positions the view gives, taller for the numbered ones, numbers beside them', () => {
  const ctx = recorder();
  // 100%: the origin at screen x = 100 on a ruler 400 px long
  drawRuler(ctx, { horizontal: true, length: 400, units: 'frac', pxPerIn: 72, valueAt: (sx) => (sx - 100) / 72, screenAt: (v) => 100 + v * 72, cursor: null, colors });
  const moves = ctx.log.filter((c) => c[0] === 'moveTo');
  const lines = ctx.log.filter((c) => c[0] === 'lineTo');
  assert.ok(moves.length > 20, 'a tick for every eighth in view');
  // the numbered tick at the origin: from the bottom (RULER_SIZE) to the top
  const origin = moves.findIndex((m) => m[1] === 100.5);
  assert.ok(origin >= 0, 'a tick at x = 100');
  assert.deepEqual([moves[origin][2], lines[origin][2]], [RULER_SIZE, 0], 'the numbered tick is the full height');
  const eighth = moves.findIndex((m) => m[1] === 109.5);
  assert.deepEqual([moves[eighth][2], lines[eighth][2]], [RULER_SIZE, RULER_SIZE - RULER_SIZE * 0.3], 'a minor tick is a short one');
  const words = ctx.log.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.deepEqual(words.slice(0, 4), ['-1', '0', '1', '2'], 'the numbers in order: -1 at x = 28, then 0 at the origin, 1, 2 ...');
  assert.ok(ctx.log.some((c) => c[0] === 'fillRect' && c[3] === 400 && c[4] === RULER_SIZE), 'the background covers the whole ruler');
});

test('drawRuler: the pointer has a mark in the accent colour, only when it is over the ruler', () => {
  const draw = (cursor) => {
    const ctx = recorder();
    drawRuler(ctx, { horizontal: true, length: 400, units: 'frac', pxPerIn: 72, valueAt: (sx) => sx / 72, screenAt: (v) => v * 72, cursor, colors });
    return ctx.log;
  };
  const withMark = draw(150);
  const i = withMark.findIndex((c) => c[0] === 'set' && c[1] === 'strokeStyle' && c[2] === colors.accent);
  assert.ok(i >= 0, 'the accent colour is used');
  assert.deepEqual(withMark.slice(i).filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo').slice(0, 2), [['moveTo', 150.5, 0], ['lineTo', 150.5, RULER_SIZE]]);
  assert.ok(!draw(null).some((c) => c[0] === 'set' && c[2] === colors.accent), 'no pointer, no mark');
  assert.ok(!draw(-5).some((c) => c[0] === 'set' && c[2] === colors.accent), 'left of the ruler, no mark');
  assert.ok(!draw(401).some((c) => c[0] === 'set' && c[2] === colors.accent), 'right of the ruler, no mark');
});

test('drawRuler: the vertical ruler runs the other way round (ticks from the right edge, numbers turned)', () => {
  const ctx = recorder();
  drawRuler(ctx, { horizontal: false, length: 300, units: 'frac', pxPerIn: 72, valueAt: (sy) => (200 - sy) / 72, screenAt: (v) => 200 - v * 72, cursor: null, colors });
  const moves = ctx.log.filter((c) => c[0] === 'moveTo');
  assert.ok(moves.some((m) => m[1] === RULER_SIZE && m[2] === 200.5), 'a numbered tick at y = 200, starting at the right edge');
  assert.ok(ctx.log.some((c) => c[0] === 'rotate' && Math.abs(c[1] + Math.PI / 2) < 1e-12), 'the numbers are turned a quarter turn');
  assert.ok(ctx.log.some((c) => c[0] === 'fillRect' && c[3] === RULER_SIZE && c[4] === 300), 'the background covers the whole ruler');
});
