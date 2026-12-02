// Speed, memory and agreement with the plain walk, for looking items up by id (doc/model.js "finding and walking") and for the work
// one edit does on a big drawing (the id index, and speed on big drawings).
//
//   1. speed     an edit of one item costs about the same on 20,000 paths as on a few: the bounds are loose on purpose, they catch a
//                return to "walk the whole drawing several times per edit", not a slow day on a busy box
//   2. counted   (not timed) a lookup in a finished document does not walk it; an edit that leaves every item in its place does not
//                make a new index; the maps of old documents are let go beyond a budget, so a long history stays small
//   3. agreement every fast answer equals the walk: on frozen documents, on documents that can still change, on drafts changed every
//                way a command can change them, and over long random runs of real commands with the index on and off

import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createSession } from '../src/core/engine.js';
import { defineCommand } from '../src/core/commands/registry.js';
import {
  createDoc, makePath, makeGroup, newId, cloneJson, walkItems, findItem, paintKey, comparePaintKeys, topLevelIds, effectiveFlags, itemLookup,
  setItemIndexing, itemIndexStats, shareIndex, INDEX_LIMITS,
} from '../src/core/doc/model.js';
import { anchorCount } from '../src/core/geom/path.js';
import { prng } from './helpers.mjs';

// ---------------------------------------------------------------------------------------------------------------
// documents

const rect = (x, y, w, h, extra = {}) =>
  makePath(
    [{ closed: true, start: [x, y], segs: [{ k: 'L', p: [x + w, y] }, { k: 'L', p: [x + w, y + h] }, { k: 'L', p: [x, y + h] }, { k: 'L', p: [x, y] }] }],
    { fill: { color: '#4488cc' }, stroke: { color: '#222222', width: 1 / 72 } },
    extra,
  );

/** A closed path of eight cubic pieces round (cx, cy): something with handles for the anchor commands to chew on. */
function blob(cx, cy, r, extra = {}) {
  const k = (4 / 3) * Math.tan(Math.PI / 16) * r;
  const at = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const dir = (a) => [-Math.sin(a), Math.cos(a)];
  const segs = [];
  for (let j = 1; j <= 8; j++) {
    const a0 = ((j - 1) / 8) * 2 * Math.PI;
    const a1 = (j / 8) * 2 * Math.PI;
    const p0 = at(a0);
    const p1 = j === 8 ? at(0) : at(a1);
    segs.push({ k: 'C', c1: [p0[0] + dir(a0)[0] * k, p0[1] + dir(a0)[1] * k], c2: [p1[0] - dir(a1)[0] * k, p1[1] - dir(a1)[1] * k], p: p1 });
  }
  return makePath([{ closed: true, start: at(0), segs }], { fill: { color: '#cc4444' }, stroke: null }, extra);
}

/**
 * A drawing of n paths over `layers` layers, every tenth one inside a group of three (two of them in a group in the group). The ids
 * count up from `firstId` (give two drawings different ones when their layers are to be mixed).
 */
function bigDoc(n, { layers = 4, groupEvery = 10, firstId = 1 } = {}) {
  const doc = createDoc({ w: 400, h: 400 });
  doc.layers = Array.from({ length: layers }, (_, l) => ({ id: `L${firstId + l}`, name: `Layer ${l + 1}`, color: '#4a90e2', visible: true, locked: false, items: [] }));
  let next = firstId + layers + 1;
  const side = Math.ceil(Math.sqrt(n));
  const make = (i) => {
    const x = (i % side) * 0.5;
    const y = Math.floor(i / side) * 0.5;
    const extra = { id: `p${next++}` };
    return i % 2 === 0 ? rect(x, y, 0.3, 0.3, extra) : blob(x + 0.15, y + 0.15, 0.15, extra);
  };
  for (let i = 0; i < n; i++) {
    const layer = doc.layers[i % layers];
    if (groupEvery && i % groupEvery === 0 && i + 3 < n) {
      const inner = makeGroup([make(i + 2), make(i + 3)], { id: `g${next++}` });
      layer.items.push(makeGroup([make(i), make(i + 1), inner], { id: `g${next++}` }));
      i += 3;
    } else layer.items.push(make(i));
  }
  doc.nextId = next + 1;
  return doc;
}

/** Seeded choices: { next() in [0, 1), int(lo, hi) inclusive, pick(list), chance(p) }. */
function rng(seed) {
  const next = prng(seed);
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
  };
}

/** A small valid document with a random tree of paths and groups (some hidden or locked) in 1 to 4 layers. */
function randomDoc(r, { layers = r.int(1, 4), maxDepth = 3 } = {}) {
  const doc = createDoc({ w: 100, h: 100 });
  let n = layers + 1;
  const flags = () => ({ hidden: r.chance(0.12), locked: r.chance(0.12) });
  const items = (depth, count) =>
    Array.from({ length: count }, () =>
      depth < maxDepth && r.chance(0.3)
        ? makeGroup(items(depth + 1, r.int(1, 4)), { id: `g${n++}`, ...flags() })
        : rect(r.int(0, 50), r.int(0, 50), 2, 2, { id: `p${n++}`, ...flags() }),
    );
  doc.layers = Array.from({ length: layers }, (_, l) => ({ id: `L${l + 1}`, name: `Layer ${l + 1}`, color: '#4a90e2', visible: r.chance(0.85), locked: r.chance(0.15), items: items(0, r.int(0, 9)) }));
  doc.nextId = n + 1;
  return doc;
}

function deepFreeze(o, skip) {
  if (o && typeof o === 'object' && !Object.isFrozen(o) && !(skip && skip.has(o))) {
    for (const v of Object.values(o)) deepFreeze(v, skip);
    Object.freeze(o);
  }
  return o;
}

function run(s, id, params) {
  const r = s.execute(id, params);
  assert.ok(r.ok, `${id}: ${r.error}`);
  return r;
}

/** How many walks have been made to build a map so far. */
const builds = () => itemIndexStats().builds;

function withIndexing(on, fn) {
  const was = setItemIndexing(on);
  try {
    return fn();
  } finally {
    setItemIndexing(was);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// the walk, written out again here: the definition every fast answer has to agree with

function refFind(doc, id) {
  const visit = (items, parent, layer, chain) => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.id === id) return { item, parent, layer, index: i, chain };
      if (item.type === 'group') {
        const hit = visit(item.items, item, layer, [...chain, item]);
        if (hit) return hit;
      }
    }
    return null;
  };
  for (const layer of doc.layers) {
    const hit = visit(layer.items, null, layer, []);
    if (hit) return hit;
  }
  return null;
}

/** The ids of all items in paint order. */
function refOrder(doc) {
  const out = [];
  const visit = (items) => {
    for (const it of items) {
      out.push(it.id);
      if (it.type === 'group') visit(it.items);
    }
  };
  for (const layer of doc.layers) visit(layer.items);
  return out;
}

/** What topLevelIds used to be: the ids without those whose group is listed too, without repeats and strangers, in the order given. */
function refTopLevel(doc, ids) {
  const parentOf = new Map();
  const visit = (items, parent) => {
    for (const it of items) {
      parentOf.set(it.id, parent);
      if (it.type === 'group') visit(it.items, it.id);
    }
  };
  for (const layer of doc.layers) visit(layer.items, null);
  const wanted = new Set(ids);
  const out = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id) || !parentOf.has(id)) continue;
    seen.add(id);
    let p = parentOf.get(id);
    let covered = false;
    while (p !== null && p !== undefined) {
      if (wanted.has(p)) {
        covered = true;
        break;
      }
      p = parentOf.get(p);
    }
    if (!covered) out.push(id);
  }
  return out;
}

function refFlags(doc, id) {
  const f = refFind(doc, id);
  if (!f) return null;
  const chain = [...f.chain, f.item];
  return {
    hidden: f.layer.visible === false || chain.some((x) => x.hidden === true),
    locked: f.layer.locked === true || chain.some((x) => x.locked === true),
  };
}

/** '' when `got` is the answer `want` (same objects, same place), else what differs. */
function foundProblem(got, want) {
  if (want === null) return got === null ? '' : 'should not be found';
  if (!got) return 'is not found';
  if (got.item !== want.item) return 'is another item';
  if (got.parent !== want.parent) return 'has another parent';
  if (got.layer !== want.layer) return 'is in another layer';
  if (got.index !== want.index) return `is at index ${got.index}, not ${want.index}`;
  if (got.chain.length !== want.chain.length || got.chain.some((g, k) => g !== want.chain[k])) return 'has another chain of groups';
  return '';
}

/**
 * Everything the index answers about `doc` (a frozen document), against the walk. Throws on the first difference. With
 * keys: false (indexing is off) a paint key is not given at all: the caller walks.
 */
function verifyDocument(doc, r, what, { keys = true } = {}) {
  const order = refOrder(doc);
  const strangers = ['p9999', '', 'L1'];
  for (const id of [...order, ...strangers]) {
    const bad = foundProblem(findItem(doc, id), refFind(doc, id));
    assert.equal(bad, '', `${what}: findItem(${JSON.stringify(id)}) ${bad}`);
  }
  const lookup = itemLookup(doc);
  for (const id of [...order, ...strangers]) {
    const want = refFind(doc, id);
    assert.equal(lookup(id), want ? want.item : undefined, `${what}: itemLookup(${JSON.stringify(id)})`);
  }
  for (const id of order) assert.deepEqual(effectiveFlags(doc, id), refFlags(doc, id), `${what}: effectiveFlags(${id})`);
  assert.equal(effectiveFlags(doc, 'p9999'), null, what);
  // paint order: sorting by key puts the ids in the order the walk visits them
  const keyed = order.map((id) => ({ id, key: paintKey(doc, id) }));
  if (keys) {
    for (const k of keyed) assert.ok(Array.isArray(k.key), `${what}: a frozen document has a paint key for ${k.id}`);
    const shuffled = keyed.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = r.int(0, i);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    shuffled.sort((x, y) => comparePaintKeys(x.key, y.key));
    assert.deepEqual(shuffled.map((k) => k.id), order, `${what}: paint keys sort into walking order`);
    assert.equal(paintKey(doc, 'p9999'), null, what);
  } else {
    for (const k of keyed) assert.equal(k.key, undefined, `${what}: with the index off there is no key (the caller walks)`);
  }
  for (let k = 0; k < 6 && order.length; k++) {
    const ids = Array.from({ length: r.int(0, 8) }, () => (r.chance(0.1) ? 'p9999' : r.pick(order)));
    assert.deepEqual(topLevelIds(doc, ids), refTopLevel(doc, ids), `${what}: topLevelIds(${ids.join(' ')})`);
  }
  assert.deepEqual(topLevelIds(doc, []), []);
}

/** `count` ids of a frozen document (every tenth a stranger) against the walk: the full check is quadratic, too slow for thousands of items. */
function sampleCheck(doc, r, count, what) {
  const order = refOrder(doc);
  for (let k = 0; k < count; k++) {
    const id = k % 10 === 9 ? 'p9999' : r.pick(order);
    const bad = foundProblem(findItem(doc, id), refFind(doc, id));
    assert.equal(bad, '', `${what}: findItem(${id}) ${bad}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 1. speed

/** The fastest of `reps` runs of fn(i), in milliseconds, after `warm` runs that are not counted. */
function fastest(fn, reps = 15, warm = 3) {
  for (let i = 0; i < warm; i++) fn(i);
  let best = Infinity;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    fn(warm + i);
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

// Milliseconds, fastest of 15 (a busy box slows the average, hardly the fastest). Before the index, on these drawings:
//    5,000 paths   move 22.6   restyle 15.9   move a point 7.3   add 1.0   undo 0.7
//   20,000 paths   move 114    restyle 89     move a point 39    add 3.9   undo 3.4
// and now everything is under 1. The bounds sit well above that and well below the old numbers.
const BOUNDS = {
  5000: { edit: 4, add: 2.5, step: 0.5 },
  20000: { edit: 10, add: 2.5, step: 1.5 },
};

for (const n of [5000, 20000]) {
  test(`speed: an edit of one item on ${n.toLocaleString('en-US')} paths takes about a millisecond - move, restyle, move a point, add, undo, redo`, (t) => {
    const s = createSession({ doc: bigDoc(n) });
    const paths = [];
    walkItems(s.doc, (it) => {
      if (it.type === 'path') paths.push(it);
    });
    assert.equal(paths.length, n);
    const mid = paths[paths.length >> 1];
    const curvy = paths.find((p, i) => i > paths.length / 2 && p.subpaths[0].segs[0].k === 'C');
    s.setSelection({ items: [mid.id], anchors: {} });
    const ms = {};
    ms.move = fastest(() => run(s, 'object.move', { ids: [mid.id], dx: 0.01, dy: 0 }));
    ms.restyle = fastest((i) => run(s, 'object.setStyle', { ids: [mid.id], style: { fill: { color: i % 2 ? '#112233' : '#445566' } } }));
    s.setSelection({ items: [curvy.id], anchors: { [curvy.id]: [[0, 2]] } });
    ms.point = fastest(() => run(s, 'path.moveAnchors', { anchors: { [curvy.id]: [[0, 2]] }, dx: 0.001, dy: 0.002 }));
    ms.add = fastest(() => run(s, 'object.add', { items: [rect(0, 0, 1, 1)] }));
    ms.undo = fastest(() => assert.ok(s.undo()));
    ms.redo = fastest(() => assert.ok(s.redo()));
    t.diagnostic(Object.entries(ms).map(([k, v]) => `${k} ${v.toFixed(2)} ms`).join(', '));
    const b = BOUNDS[n];
    const within = (name, bound) => assert.ok(ms[name] < bound, `${name} took ${ms[name].toFixed(2)} ms, the bound is ${bound} ms (${JSON.stringify(ms)})`);
    within('move', b.edit);
    within('restyle', b.edit);
    within('point', b.edit);
    within('add', b.add);
    within('undo', b.step);
    within('redo', b.step);
  });
}

test('speed: with every item in one layer (one array of 20,000) an edit still takes a few milliseconds', (t) => {
  const s = createSession({ doc: bigDoc(20000, { layers: 1 }) });
  let mid = null;
  walkItems(s.doc, (it) => {
    if (it.type === 'path' && !mid && it.id === 'p10002') mid = it;
  });
  assert.ok(mid, 'the path in the middle exists');
  s.setSelection({ items: [mid.id], anchors: {} });
  const move = fastest(() => run(s, 'object.move', { ids: [mid.id], dx: 0.01, dy: 0 }));
  const restyle = fastest((i) => run(s, 'object.setStyle', { ids: [mid.id], style: { fill: { color: i % 2 ? '#112233' : '#445566' } } }));
  t.diagnostic(`move ${move.toFixed(2)} ms, restyle ${restyle.toFixed(2)} ms`);
  assert.ok(move < 15, `move took ${move.toFixed(2)} ms`);
  assert.ok(restyle < 15, `restyle took ${restyle.toFixed(2)} ms`);
});

test('speed: a command on hundreds or thousands of selected items grows with the selection, not with its square', (t) => {
  const s = createSession({ doc: bigDoc(5000) });
  const ids = [];
  walkItems(s.doc, (it) => {
    if (it.type === 'path') ids.push(it.id);
  });
  const seen = [];
  for (const [k, bound] of [[500, 250], [2000, 1000]]) {
    const chosen = ids.filter((_, i) => i % Math.floor(ids.length / k) === 0).slice(0, k);
    assert.equal(chosen.length, k);
    s.setSelection({ items: chosen, anchors: {} });
    const ms = fastest((i) => run(s, 'object.setStyle', { ids: chosen, style: { fill: { color: i % 2 ? '#112233' : '#445566' } } }), 3, 1);
    seen.push(`${k} items ${ms.toFixed(0)} ms`);
    assert.ok(ms < bound, `restyling ${k} items took ${ms.toFixed(0)} ms, the bound is ${bound} ms`);
  }
  t.diagnostic(seen.join(', '));
});

test('speed: 2,000 lookups by id in a drawing of 20,000 paths take a few milliseconds (a walk each would take most of a second)', (t) => {
  const s = createSession({ doc: bigDoc(20000) });
  const ids = refOrder(s.doc);
  const r = rng(11);
  const probes = Array.from({ length: 2000 }, () => r.pick(ids));
  findItem(s.doc, ids[0]); // the first lookup makes the index
  const t0 = performance.now();
  let hits = 0;
  for (const id of probes) if (findItem(s.doc, id)) hits++;
  const ms = performance.now() - t0;
  t.diagnostic(`${ms.toFixed(1)} ms`);
  assert.equal(hits, probes.length);
  assert.ok(ms < 100, `2,000 lookups took ${ms.toFixed(1)} ms`);
});

// ---------------------------------------------------------------------------------------------------------------
// 2. counted

/** A frozen document whose items count every read of their `id`: { doc, reads: { n } }. Reading all ids once costs doc.total. */
function countingDoc(r, { layers = 3, perLayer = 30 } = {}) {
  const reads = { n: 0 };
  const total = { n: 0 };
  const counted = (item) => {
    const id = item.id;
    Object.defineProperty(item, 'id', { enumerable: true, get: () => (reads.n++, id) });
    total.n++;
    if (item.type === 'group') item.items.forEach(counted);
    return item;
  };
  const doc = createDoc({ w: 100, h: 100 });
  let n = layers + 1;
  const items = (depth, count) =>
    Array.from({ length: count }, () => (depth < 2 && r.chance(0.25) ? makeGroup(items(depth + 1, r.int(1, 4)), { id: `g${n++}` }) : rect(1, 1, 1, 1, { id: `p${n++}` })));
  doc.layers = Array.from({ length: layers }, (_, l) => ({ id: `L${l + 1}`, name: `Layer ${l + 1}`, color: '#4a90e2', visible: true, locked: false, items: items(0, perLayer).map(counted) }));
  doc.nextId = n + 1;
  deepFreeze(doc);
  reads.n = 0;
  return { doc, reads, total: total.n };
}

test('counted: after the first lookup, lookups in a frozen document read no ids at all; a walk reads them by the hundred', () => {
  const { doc, reads, total } = countingDoc(rng(5));
  const ids = refOrder(doc); // reads every id once
  assert.equal(ids.length, total);
  reads.n = 0;
  const last = ids[ids.length - 1];
  findItem(doc, ids[0]);
  assert.equal(reads.n, total, 'the first lookup reads every id once, to make the index');
  reads.n = 0;
  for (const id of ids) assert.equal(findItem(doc, id).item.id, id);
  assert.equal(reads.n, ids.length, 'one read for each answer checked here, none for finding them');
  reads.n = 0;
  const lookup = itemLookup(doc);
  for (const id of ids) lookup(id);
  for (const id of ids) paintKey(doc, id);
  for (const id of ids) effectiveFlags(doc, id);
  assert.equal(reads.n, 0, 'itemLookup, paintKey and effectiveFlags read no ids either');
  reads.n = 0;
  topLevelIds(doc, ids);
  assert.ok(reads.n <= ids.length * 3, `topLevelIds reads the ids of the groups around each item and no more (${reads.n} reads for ${ids.length} ids)`);
  // switched off, the same lookup walks, and the counter shows it
  withIndexing(false, () => {
    reads.n = 0;
    findItem(doc, last);
    assert.ok(reads.n >= total / 2, `a walk to the last item reads most ids (${reads.n} of ${total})`);
  });
});

test('counted: setItemIndexing(false) makes every lookup walk, true brings the index back, and it says what it was', () => {
  const { doc, reads } = countingDoc(rng(6));
  const ids = refOrder(doc);
  findItem(doc, ids[0]);
  assert.equal(setItemIndexing(false), true, 'it was on');
  assert.equal(setItemIndexing(false), false, 'and now it was off');
  reads.n = 0;
  findItem(doc, ids[ids.length - 1]);
  assert.ok(reads.n > 10, 'a walk');
  assert.equal(setItemIndexing(true), false);
  reads.n = 0;
  findItem(doc, ids[ids.length - 1]);
  assert.equal(reads.n, 0, 'the index of the document is still there');
  assert.equal(setItemIndexing(true), true);
});

test('counted: edits that leave every item in its place make no new index; adding at the end extends it; undo and redo find theirs', () => {
  const s = createSession({ doc: bigDoc(2000) });
  const paths = [];
  walkItems(s.doc, (it) => {
    if (it.type === 'path') paths.push(it);
  });
  const mid = paths[paths.length >> 1];
  const curvy = paths.find((p, i) => i > paths.length / 2 && p.subpaths[0].segs[0].k === 'C');
  s.setSelection({ items: [mid.id], anchors: {} }); // the index of the starting document is made here
  const base = builds();
  const builtSince = () => builds() - base;

  run(s, 'object.move', { ids: [mid.id], dx: 1, dy: 1 });
  run(s, 'object.setStyle', { ids: [mid.id], style: { fill: { color: '#abcdef' } } });
  run(s, 'object.setProps', { id: mid.id, name: 'renamed', locked: false });
  run(s, 'path.moveAnchors', { anchors: { [curvy.id]: [[0, 2]] }, dx: 0.1, dy: 0.1 });
  run(s, 'layer.setProps', { id: 'L2', name: 'second', visible: true });
  run(s, 'object.move', { ids: [mid.id, curvy.id], dx: -1, dy: 0, copy: false });
  run(s, 'doc.setArtboard', { id: 'ab1', w: 500 });
  assert.equal(builtSince(), 0, 'seven edits that move nothing in the tree: no index made');

  while (s.undo());
  while (s.redo());
  assert.equal(builtSince(), 0, 'undo and redo all the way: none either');

  for (let i = 0; i < 10; i++) run(s, 'object.add', { items: [rect(i, 0, 1, 1)] });
  assert.equal(builtSince(), 0, 'ten items added at the end of a layer: the index is extended, not made again');
  for (let i = 0; i < 40; i++) run(s, 'object.add', { items: [rect(i, 3, 1, 1)] });
  assert.ok(builtSince() >= 1 && builtSince() <= 4, `fifty adds in all: a flat index now and then (${builtSince()} made)`);

  const before = builds();
  run(s, 'object.delete', { ids: [curvy.id] });
  assert.ok(builds() - before <= 1, 'an edit that takes an item out makes at most one index');
  const after = builds();
  s.undo();
  s.redo();
  assert.equal(builds(), after, 'and undo / redo of it make none');
  verifyDocument(s.doc, rng(1), 'after the edits');
});

test('memory: a long history of rearrangements keeps the maps of the newest documents only, and an old document answers right when it is asked again', () => {
  const s = createSession({ doc: bigDoc(2000, { layers: 2 }) });
  const tops = [];
  walkItems(s.doc, (it, parent) => {
    if (!parent && it.type === 'path') tops.push(it.id);
  });
  const docs = [s.doc];
  for (let i = 0; i < 150; i++) {
    run(s, 'object.arrange', { ids: [tops[(i * 13) % tops.length]], to: 'front' }); // items change places: the new document needs a map of its own
    assert.notEqual(s.doc, docs.at(-1));
    docs.push(s.doc);
  }
  const stats = itemIndexStats();
  assert.ok(stats.items <= INDEX_LIMITS.items && stats.maps <= INDEX_LIMITS.maps, `the maps kept are within the budget: ${JSON.stringify(stats)} (${JSON.stringify(INDEX_LIMITS)})`);
  assert.ok(stats.maps >= 2 && stats.items > INDEX_LIMITS.items / 2, `... and it is used: ${JSON.stringify(stats)}`);
  const r = rng(3);
  const b0 = builds();
  sampleCheck(docs.at(-1), r, 20, 'newest');
  assert.equal(builds(), b0, 'the newest document still has its map');
  sampleCheck(docs[0], r, 20, 'oldest');
  assert.equal(builds(), b0 + 1, 'the oldest had lost its map: one walk makes it again');
  docs.forEach((d, k) => sampleCheck(d, r, 20, `document ${k}`));
  assert.ok(builds() > b0 + 40, `... and the others that had lost theirs made new ones (${builds() - b0} walks)`);
  while (s.undo()) sampleCheck(s.doc, r, 5, 'undone');
  assert.equal(s.doc, docs[0]);
  while (s.redo()) sampleCheck(s.doc, r, 5, 'redone');
  assert.equal(s.doc, docs.at(-1));
  assert.ok(itemIndexStats().items <= INDEX_LIMITS.items, 'still within the budget');
});

test('memory: the map in use is not the one let go - the least recently used goes first, and the number of maps is bounded', () => {
  const tiny = (firstId) => deepFreeze(bigDoc(6, { layers: 1, groupEvery: 0, firstId }));
  const firstOf = (doc) => doc.layers[0].items[0].id;
  const hot = tiny(1);
  const cold = tiny(100);
  findItem(hot, firstOf(hot));
  findItem(cold, firstOf(cold));
  for (let i = 0; i < INDEX_LIMITS.maps + 40; i++) {
    const before = builds();
    findItem(hot, firstOf(hot)); // used all along
    assert.equal(builds(), before, `the map that is used all along is never let go (round ${i})`);
    const d = tiny(1000 + 10 * i);
    findItem(d, firstOf(d));
    assert.ok(itemIndexStats().maps <= INDEX_LIMITS.maps);
  }
  const b0 = builds();
  assert.equal(findItem(hot, firstOf(hot)).index, 0);
  assert.equal(builds(), b0, 'the map that was used all along is still there');
  assert.equal(findItem(cold, firstOf(cold)).index, 0);
  assert.equal(builds(), b0 + 1, 'the one that was not used had been let go, and is made again');
  assert.equal(findItem(cold, firstOf(cold)).index, 0);
  assert.equal(builds(), b0 + 1, 'once');
});

// ---------------------------------------------------------------------------------------------------------------
// 3. agreement

test('agreement: on frozen documents (random trees) the index answers exactly what the walk answers - with the index on and off', () => {
  for (let n = 0; n < 60; n++) {
    const doc = deepFreeze(randomDoc(rng(n * 31 + 1)));
    verifyDocument(doc, rng(n), `document ${n}`);
    withIndexing(false, () => verifyDocument(deepFreeze(randomDoc(rng(n * 31 + 1))), rng(n), `document ${n}, walking`, { keys: false }));
  }
});

test('agreement: a frozen document with the same id twice is answered as the walk answers it - the first in paint order', () => {
  for (let n = 0; n < 30; n++) {
    const r = rng(n + 500);
    const doc = randomDoc(r);
    const ids = refOrder(doc);
    if (ids.length < 2) continue;
    // give some later items the id of an earlier one
    const all = [];
    walkItems(doc, (it) => {
      all.push(it);
    });
    for (let k = 0; k < 4; k++) {
      const i = r.int(1, all.length - 1);
      all[i].id = all[r.int(0, i - 1)].id;
    }
    deepFreeze(doc);
    for (const id of [...refOrder(doc), 'p9999']) {
      assert.equal(foundProblem(findItem(doc, id), refFind(doc, id)), '', `document ${n}: findItem(${id})`);
    }
  }
});

test('agreement: a document that can still change is never remembered - every change shows in the next lookup', () => {
  const doc = createDoc({ w: 100, h: 100 }); // not frozen
  const r = rng(3);
  const probe = (what) => {
    for (const id of [...refOrder(doc), 'p9999', 'p100', 'p101', 'g50']) assert.equal(foundProblem(findItem(doc, id), refFind(doc, id)), '', `${what}: findItem(${id})`);
    const lookup = itemLookup(doc);
    for (const id of [...refOrder(doc), 'p9999']) {
      const want = refFind(doc, id);
      assert.equal(lookup(id), want ? want.item : undefined, `${what}: itemLookup(${id})`);
    }
    for (let k = 0; k < 3; k++) {
      const order = refOrder(doc);
      const ids = Array.from({ length: r.int(0, 5) }, () => (order.length ? r.pick(order) : 'p9999'));
      assert.deepEqual(topLevelIds(doc, ids), refTopLevel(doc, ids), `${what}: topLevelIds`);
    }
  };
  probe('empty');
  doc.layers[0].items.push(rect(0, 0, 1, 1, { id: 'p100' }), rect(2, 0, 1, 1, { id: 'p101' }));
  probe('two paths');
  doc.layers[0].items.push(makeGroup([rect(0, 2, 1, 1, { id: 'p102' })], { id: 'g50' }));
  probe('a group');
  doc.layers[0].items[2].items.push(rect(4, 2, 1, 1, { id: 'p103' }));
  probe('a path in the group');
  doc.layers[0].items.splice(0, 1);
  probe('the first one removed');
  doc.layers[0].items[0].id = 'p104';
  probe('renamed in place');
  doc.layers.push({ id: 'L2', name: 'Two', color: '#e2574a', visible: true, locked: false, items: [rect(5, 5, 1, 1, { id: 'p105' })] });
  probe('a second layer');
  doc.layers.reverse();
  probe('layers reversed');
  doc.layers[1].items.reverse();
  probe('items reversed');
  doc.layers[0].items.push(doc.layers[1].items.pop());
  probe('moved across');
  Object.freeze(doc); // frozen at the top only: layers and items can still change
  probe('frozen at the top');
  doc.layers[0].items.push(rect(7, 7, 1, 1, { id: 'p106' }));
  probe('changed below a frozen top');
  Object.freeze(doc.layers);
  doc.layers[0].items.pop();
  probe('changed below frozen layers');
});

test('agreement: a document frozen everywhere but in one place is walked, and changes in that place show', () => {
  const r = rng(9);
  const doc = randomDoc(r, { layers: 3 });
  doc.layers[1].items.push(makeGroup([rect(1, 1, 1, 1, { id: 'p200' }), makeGroup([rect(2, 2, 1, 1, { id: 'p201' })], { id: 'g201' })], { id: 'g200' }));
  const open = doc.layers[1].items.at(-1).items[1].items; // the items of the inner group
  deepFreeze(doc, new Set([open]));
  assert.ok(Object.isFrozen(doc) && !Object.isFrozen(open));
  const probe = (what) => {
    for (const id of [...refOrder(doc), 'p9999', 'p300', 'p301']) assert.equal(foundProblem(findItem(doc, id), refFind(doc, id)), '', `${what}: findItem(${id})`);
    const order = refOrder(doc);
    for (let k = 0; k < 4; k++) {
      const ids = Array.from({ length: 4 }, () => r.pick(order));
      assert.deepEqual(topLevelIds(doc, ids), refTopLevel(doc, ids), `${what}: topLevelIds`);
    }
  };
  probe('as made');
  open.push(rect(3, 3, 1, 1, { id: 'p300' }));
  probe('an item added in the open place');
  assert.ok(findItem(doc, 'p300'));
  open.shift();
  probe('the first one taken out');
  assert.equal(findItem(doc, 'p201'), null);
  open.unshift(rect(4, 4, 1, 1, { id: 'p301' }));
  probe('one put in front');
  Object.freeze(open); // now frozen all the way down, but the answer for this document was "cannot say" and stays that way: it is walked, and right
  probe('frozen at last');
});

test('agreement: a document whose top object or list of layers can still change is never remembered, though everything below it is frozen', () => {
  const a = deepFreeze(bigDoc(60, { layers: 2 }));
  const b = deepFreeze(bigDoc(80, { layers: 3, firstId: 5000 }));
  const r = rng(13);
  const probe = (doc, what) => verifyDocument(doc, r, what, { keys: false });
  const open = { ...a }; // the top object is open; its layers are a's, frozen
  probe(open, 'open top, as made');
  open.layers = b.layers;
  probe(open, 'open top, other layers');
  const list = Object.freeze({ ...a, layers: [...a.layers] }); // the list of layers is open; the layers in it are frozen
  probe(list, 'open list, as made');
  list.layers.reverse();
  probe(list, 'open list, reversed');
  list.layers.push(...b.layers);
  probe(list, 'open list, more layers');
  list.layers.splice(1, 2);
  probe(list, 'open list, fewer layers');
});

test('agreement: shareIndex hands the index of the old document to the new one only when everything it would say about the new one stays true', () => {
  const from = deepFreeze(bigDoc(40, { layers: 2 }));
  const r = rng(14);
  const first = from.layers[0].items[0].id;
  assert.ok(findItem(from, first)); // from has an index
  const grown = (add) => Object.freeze({ ...from, layers: Object.freeze([Object.freeze({ ...from.layers[0], items: Object.freeze([...from.layers[0].items, ...add]) }), from.layers[1]]) });
  // items added at the end, frozen: shared, and the new items are found
  const to = grown([deepFreeze(rect(0, 0, 1, 1, { id: 'p900' }))]);
  const before = builds();
  shareIndex(from, to);
  verifyDocument(to, r, 'grown');
  assert.equal(builds(), before, 'no index made for the grown document');
  assert.equal(findItem(to, 'p900').index, from.layers[0].items.length);
  // a new item that can still change is not remembered: renaming it must show
  const open = rect(0, 0, 1, 1, { id: 'p901' });
  const to2 = grown([open]);
  shareIndex(from, to2);
  assert.ok(findItem(to2, 'p901'));
  open.id = 'p902';
  assert.equal(findItem(to2, 'p901'), null, 'the old name is gone');
  assert.equal(findItem(to2, 'p902').item, open, 'the new name is found');
  // anything but appending: not shared (and so, right)
  const swapped = Object.freeze({ ...from, layers: Object.freeze([from.layers[1], from.layers[0]]) });
  shareIndex(from, swapped);
  verifyDocument(swapped, r, 'layers swapped');
  const dropped = Object.freeze({ ...from, layers: Object.freeze([Object.freeze({ ...from.layers[0], items: Object.freeze(from.layers[0].items.slice(1)) }), from.layers[1]]) });
  shareIndex(from, dropped);
  verifyDocument(dropped, r, 'first item dropped');
  assert.equal(findItem(dropped, first), null);
  // the same object, or an unfrozen one, or a document that already has its index: left alone
  shareIndex(from, from);
  shareIndex(from, { ...from });
  verifyDocument(from, r, 'unchanged');
  setItemIndexing(false);
  try {
    shareIndex(from, grown([deepFreeze(rect(0, 0, 1, 1, { id: 'p903' }))]));
  } finally {
    setItemIndexing(true);
  }
});

// --- drafts: the command below changes the draft in every way a command could, and after every change asks the questions again

const problems = [];
let answers = { quick: 0, walked: 0 };

const containersOf = (doc) => {
  const out = [];
  const visit = (list, owner) => {
    out.push({ list, owner });
    for (const it of list) if (it.type === 'group') visit(it.items, it);
  };
  for (const layer of doc.layers) visit(layer.items, layer);
  return out;
};
const nonEmpty = (doc) => containersOf(doc).filter((c) => c.list.length > 0);
const groupsUnder = (group) => {
  const out = new Set([group]);
  const visit = (list) => {
    for (const it of list) {
      if (it.type === 'group') {
        out.add(it);
        visit(it.items);
      }
    }
  };
  visit(group.items);
  return out;
};

const SCRAMBLE = [
  ['remove', (d, r) => {
    const c = r.pick(nonEmpty(d));
    if (c) c.list.splice(r.int(0, c.list.length - 1), 1);
  }],
  ['move', (d, r) => {
    const from = r.pick(nonEmpty(d));
    if (!from) return;
    const at = r.int(0, from.list.length - 1);
    const it = from.list[at];
    const barred = it.type === 'group' ? groupsUnder(it) : new Set();
    const to = r.pick(containersOf(d).filter((c) => !barred.has(c.owner)));
    from.list.splice(at, 1);
    to.list.splice(r.int(0, to.list.length), 0, it);
  }],
  ['swap', (d, r) => {
    const c = r.pick(nonEmpty(d).filter((x) => x.list.length > 1));
    if (!c) return;
    const i = r.int(0, c.list.length - 1);
    const j = r.int(0, c.list.length - 1);
    const a = c.list[i];
    const b = c.list[j];
    c.list[i] = b;
    c.list[j] = a;
  }],
  ['reverse', (d, r) => {
    const c = r.pick(nonEmpty(d).filter((x) => x.list.length > 1));
    if (c) c.list.reverse();
  }],
  ['append', (d, r) => {
    r.pick(containersOf(d)).list.push(rect(r.int(0, 50), r.int(0, 50), 2, 2, { id: newId(d, 'p') }));
  }],
  ['append', (d, r) => {
    d.layers[r.int(0, d.layers.length - 1)].items.push(rect(r.int(0, 50), r.int(0, 50), 2, 2, { id: newId(d, 'p') }));
  }],
  ['append', (d, r) => {
    d.layers[r.int(0, d.layers.length - 1)].items.push(makeGroup([rect(1, 1, 2, 2, { id: newId(d, 'p') })], { id: newId(d, 'g') }));
  }],
  ['prepend', (d, r) => {
    r.pick(containersOf(d)).list.unshift(rect(r.int(0, 50), r.int(0, 50), 2, 2, { id: newId(d, 'p') }));
  }],
  ['clone in place', (d, r) => {
    const c = r.pick(nonEmpty(d));
    if (!c) return;
    const i = r.int(0, c.list.length - 1);
    c.list[i] = cloneJson(c.list[i]); // the same id, a new object
  }],
  ['rename', (d, r) => {
    const c = r.pick(nonEmpty(d));
    if (!c) return;
    const it = r.pick(c.list);
    it.id = newId(d, it.type === 'group' ? 'g' : 'p');
  }],
  ['touch', (d, r) => {
    const c = r.pick(nonEmpty(d));
    if (!c) return;
    const it = r.pick(c.list);
    it.name = `n${r.int(0, 9)}`;
    if (r.chance(0.3)) it.hidden = !it.hidden;
    if (r.chance(0.3)) it.locked = !it.locked;
  }],
  ['touch', (d, r) => {
    const c = r.pick(nonEmpty(d).filter((x) => x.list.some((it) => it.type === 'path')));
    if (!c) return;
    r.pick(c.list.filter((it) => it.type === 'path')).subpaths[0].start[0] += 1;
  }],
  ['wrap', (d, r) => {
    const c = r.pick(nonEmpty(d));
    if (!c) return;
    const at = r.int(0, c.list.length - 1);
    const kids = c.list.splice(at, r.int(1, Math.min(3, c.list.length - at)));
    c.list.splice(at, 0, { id: newId(d, 'g'), type: 'group', name: '', hidden: false, locked: false, items: kids });
  }],
  ['unwrap', (d, r) => {
    const c = r.pick(nonEmpty(d).filter((x) => x.list.some((it) => it.type === 'group')));
    if (!c) return;
    const at = r.pick(c.list.map((it, i) => (it.type === 'group' ? i : -1)).filter((i) => i >= 0));
    const kids = [...c.list[at].items];
    c.list.splice(at, 1, ...kids);
  }],
  ['layer added', (d, r) => {
    d.layers.splice(r.int(0, d.layers.length), 0, { id: newId(d, 'L'), name: 'new', color: '#e2574a', visible: true, locked: false, items: [] });
  }],
  ['layer removed', (d, r) => {
    if (d.layers.length > 1) d.layers.splice(r.int(0, d.layers.length - 1), 1);
  }],
  ['layers swapped', (d, r) => {
    if (d.layers.length < 2) return;
    const i = r.int(0, d.layers.length - 2);
    const a = d.layers[i];
    const b = d.layers[i + 1];
    d.layers[i] = b;
    d.layers[i + 1] = a;
  }],
  ['layer flags', (d, r) => {
    const l = r.pick(d.layers);
    l.visible = r.chance(0.7);
    l.locked = r.chance(0.3);
    l.name = `l${r.int(0, 9)}`;
  }],
];

/** Asks the draft every question and notes each answer that is not the walk's. */
function checkDraft(draft, r, what, startIds) {
  const order = refOrder(draft);
  const probes = [...new Set([...order, ...startIds, 'p9999'])];
  for (const id of probes) {
    const bad = foundProblem(findItem(draft, id), refFind(draft, id));
    if (bad) problems.push(`${what}: findItem(${id}) ${bad}`);
  }
  const keyed = order.map((id) => ({ id, key: paintKey(draft, id) })).filter((k) => {
    if (k.key === undefined) answers.walked++;
    else answers.quick++;
    return k.key !== undefined && k.key !== null;
  });
  keyed.sort((x, y) => comparePaintKeys(x.key, y.key));
  const wantOrder = order.filter((id) => keyed.some((k) => k.id === id));
  if (keyed.map((k) => k.id).join() !== wantOrder.join()) problems.push(`${what}: the paint keys that exist put the items in another order`);
  for (const id of ['p9999', ...startIds.filter((id) => !order.includes(id))]) {
    if (paintKey(draft, id) === undefined) continue; // cannot say: fine, the caller walks
    if (paintKey(draft, id) !== null) problems.push(`${what}: paintKey(${id}) of something that is not there`);
  }
  for (let k = 0; k < 4; k++) {
    const ids = Array.from({ length: r.int(0, 6) }, () => r.pick(probes));
    if (JSON.stringify(topLevelIds(draft, ids)) !== JSON.stringify(refTopLevel(draft, ids))) problems.push(`${what}: topLevelIds(${ids.join(' ')})`);
  }
  for (const id of probes.slice(0, 12)) {
    if (JSON.stringify(effectiveFlags(draft, id)) !== JSON.stringify(refFlags(draft, id))) problems.push(`${what}: effectiveFlags(${id})`);
  }
  const lookup = itemLookup(draft);
  for (const id of probes.slice(0, 12)) {
    const want = refFind(draft, id);
    if (lookup(id) !== (want ? want.item : undefined)) problems.push(`${what}: itemLookup(${id})`);
  }
}

defineCommand({
  id: 'test.scramble',
  label: 'Scramble',
  run(draft, params) {
    const r = rng(params.seed);
    const startIds = refOrder(draft);
    checkDraft(draft, r, `seed ${params.seed} at the start`, startIds);
    for (let k = 0; k < params.steps; k++) {
      const [name, op] = r.pick(SCRAMBLE);
      op(draft, r);
      checkDraft(draft, r, `seed ${params.seed} step ${k} (${name})`, startIds);
    }
  },
});

test('agreement: inside a command, on a draft changed in every way a command could change it, lookups equal the plain walk', () => {
  problems.length = 0;
  answers = { quick: 0, walked: 0 };
  let ran = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed * 977);
    const s = createSession({ doc: randomDoc(rng(seed), { layers: r.int(1, 3) }) });
    s.setSelection({ items: refOrder(s.doc).slice(0, 2), anchors: {} });
    for (let round = 0; round < 4; round++) {
      // the document a command starts from has the index its predecessors left it: made for it, shared, or extended
      for (let k = r.int(0, 3); k > 0; k--) s.execute('object.add', { items: [rect(r.int(0, 50), r.int(0, 50), 2, 2)] }); // (refused in a locked layer)
      if (r.chance(0.5)) s.execute('object.setStyle', { ids: refOrder(s.doc).slice(0, 1), style: { fill: { color: '#778899' } } });
      const res = s.execute('test.scramble', { seed: seed * 100 + round, steps: r.int(1, 10) });
      assert.ok(res.ok, `seed ${seed} round ${round}: ${res.error}`);
      ran++;
      verifyDocument(s.doc, r, `seed ${seed} after round ${round}`);
    }
    while (s.undo()) verifyDocument(s.doc, r, `seed ${seed} undone`);
    while (s.redo()) verifyDocument(s.doc, r, `seed ${seed} redone`);
  }
  assert.deepEqual(problems.slice(0, 10), []);
  assert.equal(ran, 160);
  assert.ok(answers.quick > 2000 && answers.walked > 2000, `the run had both kinds of answer: ${JSON.stringify(answers)}`);
});

// --- real commands, the index on in one session and off in the other

const ALIGN = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'];

/** One random step on session s: { kind: 'cmd', id, params } | { kind: 'undo' | 'redo' } | { kind: 'select', sel }. Now and then the ids are strangers. */
function randomStep(r, s) {
  const items = [];
  walkItems(s.doc, (it) => {
    items.push(it);
  });
  const paths = items.filter((it) => it.type === 'path');
  const groups = items.filter((it) => it.type === 'group');
  const layers = s.doc.layers;
  const num = (lo, hi) => lo + (hi - lo) * r.next();
  const anyId = () => (items.length && r.chance(0.95) ? r.pick(items).id : 'p9999');
  const withIds = (extra = {}) => (r.chance(0.25) ? extra : { ids: Array.from({ length: r.int(1, 4) }, anyId), ...extra });
  const cmd = (id, params) => ({ kind: 'cmd', id, params });
  const newItem = () => (r.chance(0.2) ? makeGroup([rect(num(0, 40), num(0, 40), 2, 2), rect(num(0, 40), num(0, 40), 2, 2)]) : rect(num(0, 40), num(0, 40), num(1, 6), num(1, 6)));
  const colour = () => `#${r.int(0, 0xffffff).toString(16).padStart(6, '0')}`;
  const ops = [
    [items.length < 4 ? 40 : 12, () => cmd('object.add', { items: Array.from({ length: r.int(1, 3) }, newItem), ...(r.chance(0.2) ? { layer: r.pick(layers).id } : {}) })],
    [6, () => cmd('object.move', withIds({ dx: num(-5, 5), dy: num(-5, 5), copy: r.chance(0.2) }))],
    [4, () => cmd('object.setStyle', withIds({ style: { fill: { color: colour() } } }))],
    [5, () => cmd('object.group', withIds())],
    [4, () => cmd('object.ungroup', withIds())],
    [4, () => cmd('object.delete', withIds())],
    [4, () => cmd('object.arrange', withIds({ to: r.pick(['front', 'forward', 'backward', 'back']) }))],
    [5, () => cmd('object.setProps', { id: anyId(), ...(r.chance(0.4) ? { name: r.pick(['a', 'b', '']) } : {}), ...(r.chance(0.3) ? { hidden: r.chance(0.4) } : {}), ...(r.chance(0.3) ? { locked: r.chance(0.4) } : {}) })],
    [3, () => cmd('object.reorder', { id: anyId(), parent: r.chance(0.5) || !groups.length ? r.pick(layers).id : r.pick(groups).id, index: r.int(0, 4) })],
    [3, () => cmd('object.align', withIds({ how: r.pick(ALIGN), to: r.pick(['selection', 'artboard', 'key']), key: anyId() }))],
    [3, () => cmd('object.distribute', withIds({ how: r.pick([...ALIGN, 'hspace', 'vspace']), to: r.pick(['selection', 'artboard', 'key']), key: anyId() }))],
    [4, () => {
      const it = paths.length ? r.pick(paths) : null;
      return cmd('path.moveAnchors', it ? { id: it.id, anchors: [[0, r.int(0, anchorCount(it.subpaths[0]) - 1)]], dx: num(-2, 2), dy: num(-2, 2) } : { id: 'p9999', anchors: [[0, 0]], dx: 1, dy: 1 });
    }],
    [2, () => cmd('path.makeCompound', withIds())],
    [2, () => cmd('path.releaseCompound', withIds())],
    [2, () => cmd('layer.add', r.chance(0.5) ? { name: 'Extra' } : {})],
    [1, () => cmd('layer.delete', { id: r.pick(layers).id })],
    [2, () => cmd('layer.setProps', { id: r.pick(layers).id, ...(r.chance(0.5) ? { visible: r.chance(0.8) } : {}), ...(r.chance(0.4) ? { locked: r.chance(0.3) } : {}) })],
    [1, () => cmd('layer.move', { id: r.pick(layers).id, to: r.int(0, layers.length) })],
    [1, () => cmd(r.pick(['object.unlockAll', 'object.showAll']), {})],
    [5, () => ({ kind: 'undo' })],
    [3, () => ({ kind: 'redo' })],
    [5, () => ({ kind: 'select', sel: { items: Array.from({ length: r.int(0, 4) }, anyId), anchors: {} } })],
  ];
  let x = r.next() * ops.reduce((sum, [w]) => sum + w, 0);
  for (const [w, make] of ops) {
    x -= w;
    if (x < 0) return make();
  }
  return ops[0][1]();
}

function apply(s, op) {
  if (op.kind === 'undo') return s.undo();
  if (op.kind === 'redo') return s.redo();
  if (op.kind === 'select') return s.setSelection(op.sel);
  return s.execute(op.id, op.params);
}

test('agreement: random runs of real commands give the same results, documents, selections and journals with the index on and with it off', () => {
  const tally = { ok: 0, refused: 0, changed: 0 };
  const names = new Set();
  for (let seed = 1; seed <= 24; seed++) {
    const r = rng(seed * 7919);
    const start = createDoc({ w: 100, h: 100 });
    const on = createSession({ doc: start });
    const off = createSession({ doc: start });
    const versions = new Set([on.doc]);
    for (let n = 0; n < 100; n++) {
      const op = randomStep(r, on);
      const what = `seed ${seed} step ${n}: ${op.kind === 'cmd' ? `${op.id} ${JSON.stringify(op.params)}` : op.kind}`;
      const a = withIndexing(true, () => apply(on, op));
      const b = withIndexing(false, () => apply(off, op));
      assert.deepEqual(a, b, `${what}: the result`);
      if (op.kind === 'cmd') {
        assert.equal(a.internal, undefined, `${what}: ${a.error}`);
        if (a.ok) {
          tally.ok++;
          if (a.changed) {
            tally.changed++;
            names.add(op.id);
          }
        } else tally.refused++;
      }
      assert.deepEqual(on.doc, off.doc, `${what}: the document`);
      assert.deepEqual(on.selection, off.selection, `${what}: the selection`);
      assert.equal(on.activeLayer, off.activeLayer, `${what}: the active layer`);
      assert.equal(on.undoLabel(), off.undoLabel(), what);
      versions.add(on.doc);
    }
    assert.deepEqual(on.journal, off.journal, `seed ${seed}: the journal`);
    for (const doc of versions) verifyDocument(doc, r, `seed ${seed}, a document of the run`);
  }
  assert.ok(tally.changed > 800 && tally.refused > 100, JSON.stringify(tally));
  for (const id of ['object.add', 'object.move', 'object.group', 'object.ungroup', 'object.delete', 'object.arrange', 'object.reorder', 'object.align', 'path.moveAnchors', 'layer.add', 'layer.setProps']) {
    assert.ok(names.has(id), `${id} changed the document at least once in the runs (${[...names].sort().join(' ')})`);
  }
});

test('agreement: fifty adds in a row (the index is extended, then made flat now and then) answer like the walk after every one', () => {
  const s = createSession({ doc: bigDoc(300, { layers: 3 }) });
  const r = rng(21);
  for (let i = 0; i < 50; i++) {
    run(s, 'object.add', { items: [rect(i, 0, 1, 1), makeGroup([rect(i, 2, 1, 1)])], ...(i % 7 === 0 ? { layer: 'L1' } : {}) });
    if (i % 5 === 0) run(s, 'object.move', { ids: [refOrder(s.doc)[i]], dx: 1, dy: 0 });
    verifyDocument(s.doc, r, `after add ${i}`);
  }
});
