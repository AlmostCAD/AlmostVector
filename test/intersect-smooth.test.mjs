// Written on purpose to FAIL, and reported rather than fixed, by the Offset Path / Pathfinder work (it did not block that work: the
// offset does not call selfIntersections): the contract of the intersection functions is that the shared vertex of two neighbouring segments is not a
// crossing and that intersection parameters within 1e-10 of an end snap to 0 or 1. Two segments that meet SMOOTHLY (tangent at the
// shared vertex) give a hit a hair away from the vertex, outside the snap, so the vertex is not recognised and a smooth outline
// reports a "self-intersection" at its vertices. Two forms: two cubics (every Catmull-Rom curve and every four-cubic circle: the hit
// is 2^-32 or 2^-31 from the vertex) and a line next to an arc whose tangent differs from the line's by a rounding error (every
// computed outline: the round-join offset of a finely drawn curve has such junctions). The snap is in parameter units; the solver's
// tolerance is a distance, which on a short arc is a far bigger parameter step.
// Delete this header and move the tests to test/intersect.test.mjs when src/core/geom/intersect.js is fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { selfIntersections } from '../src/core/geom/intersect.js';
import { subpathToCubics } from '../src/core/geom/path.js';
import { prng } from './helpers.mjs';
import { blob, circle, polygon } from './spike/shapes.mjs';

const K = 0.5522847498307936; // handle length of the classic four-cubic circle

test('control: a bow tie crosses itself once, a plain polygon and a smooth arc circle not at all', () => {
  const bowTie = polygon([[0, 0], [2, 2], [2, 0], [0, 2]]);
  assert.equal(selfIntersections(bowTie).length, 1);
  assert.deepEqual(selfIntersections(polygon([[0, 0], [2, 0], [2, 2], [0, 2]])), []);
  assert.deepEqual(selfIntersections(circle(0, 0, 1)), []);
});

test('the classic four-cubic circle has no self-intersections: the shared vertex of two smooth neighbours is not a crossing', () => {
  const four = {
    closed: true,
    start: [1, 0],
    segs: [
      { k: 'C', c1: [1, K], c2: [K, 1], p: [0, 1] },
      { k: 'C', c1: [-K, 1], c2: [-1, K], p: [-1, 0] },
      { k: 'C', c1: [-1, -K], c2: [-K, -1], p: [0, -1] },
      { k: 'C', c1: [K, -1], c2: [1, -K], p: [1, 0] },
    ],
  };
  assert.deepEqual(selfIntersections(four), []);
  assert.deepEqual(selfIntersections(subpathToCubics(circle(0, 0, 1))), [], 'a circle written as cubics by the core itself');
});

test('a smooth closed blob of cubics (Catmull-Rom through random points) has no self-intersections', () => {
  const rng = prng(11);
  const reported = [];
  for (let i = 0; i < 30; i++) {
    const hits = selfIntersections(blob(rng, 0, 0, 1.5));
    if (hits.length) reported.push(`blob ${i}: ${hits.length} hits, first i=${hits[0].i} j=${hits[0].j} ta=${hits[0].ta} tb=${hits[0].tb}`);
  }
  assert.equal(reported.length, 0, `${reported.length} of 30 smooth blobs report crossings, e.g. ${reported.slice(0, 2).join(' | ')}`);
});

test('a line, a tiny arc and a line that meet smoothly to a ten-billionth of a radian (what any computed outline is) do not cross', () => {
  // an arc of radius r turning by `sweep` between two straight pieces; the second line leaves the arc's end `err` radians off its tangent
  const chain = (r, sweep, len, err) => {
    const c = [len, r];
    const a1 = -Math.PI / 2 + sweep;
    const end = [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)];
    const h = sweep + err;
    return {
      closed: false,
      start: [0, 0],
      segs: [{ k: 'L', p: [len, 0] }, { k: 'A', p: end, b: Math.tan(sweep / 4) }, { k: 'L', p: [end[0] + len * Math.cos(h), end[1] + len * Math.sin(h)] }],
    };
  };
  assert.deepEqual(selfIntersections(chain(0.2, 0.004, 1, 0)), [], 'control: an exactly smooth junction is fine');
  const reported = [];
  let tried = 0;
  for (const r of [0.05, 0.2, 1, 5]) {
    for (const sweep of [0.001, 0.004, 0.01, 0.03, 0.1]) {
      for (const err of [1e-12, 1e-11, 1e-10, -1e-12, -1e-11, -1e-10]) {
        tried++;
        const hits = selfIntersections(chain(r, sweep, 1, err));
        if (hits.length) reported.push(`r=${r} sweep=${sweep} err=${err}: ta=${hits[0].ta}`);
      }
    }
  }
  assert.equal(reported.length, 0, `${reported.length} of ${tried} smooth line-arc-line chains report a crossing, e.g. ${reported.slice(0, 2).join(' | ')}`);
});
