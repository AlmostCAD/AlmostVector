// The native file: serializeDoc / parseJdv (src/core/io/jdv.js). A reader never throws on bad input:
// empty, truncated at every position, garbage, wrong kind of file, newer version, a damaged drawing, random mutations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { createSession } from '../src/core/engine.js';
import { createDoc, makeShapePath, makeGroup, validateDoc } from '../src/core/doc/model.js';
import { prng } from './helpers.mjs';

/** A small drawing with a rounded rectangle, a circle, a star and a group. */
function sampleDoc() {
  const s = createSession({ doc: createDoc({ w: 24, h: 12, name: 'Bracket' }) });
  const add = (item) => assert.ok(s.execute('object.add', { items: [item] }).ok);
  add(makeShapePath({ kind: 'rect', cx: 4, cy: 4, w: 5, h: 3, r: 0.5, rot: 0 }));
  add(makeShapePath({ kind: 'ellipse', cx: 10, cy: 6, rx: 1.5, ry: 1.5, rot: 0 }, { fill: { color: '#ff8000', opacity: 1 }, stroke: null, opacity: 0.5 }));
  add(makeGroup([makeShapePath({ kind: 'star', cx: 16, cy: 6, r1: 2, r2: 1, n: 5, rot: 0 }), makeShapePath({ kind: 'line', x1: 0, y1: 0, x2: 3, y2: 1 })]));
  return s.doc;
}

test('serializeDoc writes the .jdv format: format, version, doc, one-space indent', () => {
  const doc = createDoc();
  const text = serializeDoc(doc);
  assert.equal(text, JSON.stringify({ format: 'jdvector', version: 1, doc }, null, 1));
  assert.ok(text.startsWith('{\n "format": "jdvector",\n "version": 1,\n "doc": {\n'));
  assert.deepEqual(JSON.parse(text).doc, JSON.parse(JSON.stringify(doc)));
});

test('a saved drawing reads back the same, without warnings', () => {
  const doc = sampleDoc();
  const r = parseJdv(serializeDoc(doc));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.doc, JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(validateDoc(r.doc), []);
  const again = parseJdv(serializeDoc(r.doc));
  assert.deepEqual(again.doc, r.doc, 'save, open, save again gives the same drawing');
  assert.equal(serializeDoc(again.doc), serializeDoc(doc));
});

test('the document a file gives opens in a session', () => {
  const r = parseJdv(serializeDoc(sampleDoc()));
  const s = createSession({ doc: r.doc });
  assert.equal(s.dirty, false);
  assert.equal(s.doc.layers[0].items.length, 3);
});

test('a byte order mark in front is ignored', () => {
  const r = parseJdv(`﻿${serializeDoc(createDoc())}`);
  assert.ok(r.doc);
  assert.deepEqual(r.warnings, []);
});

test('empty, blank and non-text input: no drawing, a plain reason, no exception', () => {
  for (const input of ['', '   \n\t ', undefined, null, 42, {}, [], true, Symbol.iterator, () => 1, new Uint8Array(3)]) {
    const r = parseJdv(input);
    assert.equal(r.doc, null, String(typeof input));
    assert.ok(Array.isArray(r.warnings) && r.warnings.length >= 1 && typeof r.warnings[0] === 'string' && r.warnings[0].length > 5);
  }
  assert.match(parseJdv('').warnings[0], /empty/);
});

test('garbage text and JSON of the wrong kind', () => {
  const cases = ['hello', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'null', '[]', '42', '"jdvector"', '{}', '{"format":"other","version":1,"doc":{}}',
    '{"format":"jdvector"}', '{"format":"jdvector","version":1}', '{"format":"jdvector","version":1,"doc":null}', '{"format":"jdvector","version":1,"doc":[]}',
    '{"format":"jdvector","version":1,"doc":"x"}', '\u0000\u0001\u0002', '{{{{', '}', '{"a":'];
  for (const c of cases) {
    const r = parseJdv(c);
    assert.equal(r.doc, null, c);
    assert.ok(r.warnings.length >= 1, c);
  }
  assert.match(parseJdv('hello').warnings[0], /not a AlmostVector drawing/);
  assert.match(parseJdv('{"format":"other","version":1,"doc":{}}').warnings[0], /not a AlmostVector drawing/);
  assert.match(parseJdv('{"format":"jdvector","version":1}').warnings[0], /no drawing/);
});

test('a file cut off at ANY position is refused with a reason, never an exception', () => {
  const text = serializeDoc(sampleDoc());
  for (let i = 0; i < text.length; i += i < 400 ? 1 : 7) {
    const r = parseJdv(text.slice(0, i));
    assert.equal(r.doc, null, `cut at ${i}`);
    assert.ok(r.warnings.length >= 1 && r.warnings.every((w) => typeof w === 'string'), `cut at ${i}`);
  }
  assert.match(parseJdv(text.slice(0, text.length - 20)).warnings[0], /cut off|damaged/);
  assert.ok(parseJdv(`${text}\n\n`).doc, 'trailing blank lines are fine');
});

test('a drawing from a newer version says so', () => {
  const r = parseJdv(JSON.stringify({ format: 'jdvector', version: 2, doc: createDoc() }));
  assert.equal(r.doc, null);
  assert.match(r.warnings[0], /newer AlmostVector.*version 2/);
});

test('a missing version is read as 1, with a warning', () => {
  const r = parseJdv(JSON.stringify({ format: 'jdvector', doc: createDoc() }));
  assert.ok(r.doc);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /version/);
});

test('an old id counter is repaired, with a warning', () => {
  const doc = JSON.parse(JSON.stringify(sampleDoc()));
  doc.nextId = 1;
  const r = parseJdv(JSON.stringify({ format: 'jdvector', version: 1, doc }));
  assert.ok(r.doc);
  assert.deepEqual(validateDoc(r.doc), []);
  assert.ok(r.doc.nextId > 6);
  assert.match(r.warnings.join(' '), /id counter/);
  delete doc.nextId;
  assert.ok(parseJdv(JSON.stringify({ format: 'jdvector', version: 1, doc })).doc, 'a missing counter too');
});

test('a damaged drawing is refused with the first problems in plain words', () => {
  const base = () => JSON.parse(JSON.stringify(sampleDoc()));
  const damaged = [
    (d) => { d.layers = []; },
    (d) => { d.artboards[0].w = -1; },
    (d) => { d.layers[0].color = 'red'; },
    (d) => { d.layers[0].items[0].subpaths = 'nope'; },
    (d) => { d.layers[0].items[1].id = d.layers[0].items[0].id; },
    (d) => { d.layers[0].items[0].subpaths[0].segs[0].p = [0, 'x']; },
  ];
  for (const f of damaged) {
    const d = base();
    f(d);
    const r = parseJdv(JSON.stringify({ format: 'jdvector', version: 1, doc: d }));
    assert.equal(r.doc, null);
    assert.match(r.warnings[0], /^The drawing is damaged: /);
    assert.ok(r.warnings[0].length < 400);
  }
});

test('random mutations of a real file: never an exception, and a drawing that comes back is always valid', () => {
  const text = serializeDoc(sampleDoc());
  const rng = prng(20261010);
  const pick = (n) => Math.floor(rng() * n);
  const junk = ['', '0', '"', '{', '}', '[', ']', ',', ':', 'null', '-1e999', '1e999', '"p1"', 'true', ' ', '\u0000'];
  let opened = 0;
  for (let n = 0; n < 1500; n++) {
    let s = text;
    const edits = 1 + pick(4);
    for (let e = 0; e < edits; e++) {
      const at = pick(s.length);
      const len = pick(6);
      s = s.slice(0, at) + junk[pick(junk.length)] + s.slice(at + len);
    }
    const r = parseJdv(s);
    assert.ok(Array.isArray(r.warnings));
    if (r.doc) {
      opened++;
      assert.deepEqual(validateDoc(r.doc), [], 'a drawing handed out is valid');
      createSession({ doc: r.doc }); // and a session accepts it
    } else assert.ok(r.warnings.length >= 1);
  }
  assert.ok(opened > 0, 'some mutations (a changed name, say) still open');
});

test('random text and random bytes as text', () => {
  const rng = prng(7);
  for (let n = 0; n < 300; n++) {
    let s = '';
    const len = Math.floor(rng() * 200);
    for (let i = 0; i < len; i++) s += String.fromCharCode(Math.floor(rng() * 0xd000));
    assert.equal(parseJdv(s).doc, null);
  }
});

test('absurd nesting is refused, not a stack overflow', () => {
  const deep = `{"format":"jdvector","version":1,"doc":${'['.repeat(400000)}`;
  assert.equal(parseJdv(deep).doc, null);
  const nested = `{"format":"jdvector","version":1,"doc":${'{"a":'.repeat(50000)}1${'}'.repeat(50000)}}`;
  assert.equal(parseJdv(nested).doc, null);
});
