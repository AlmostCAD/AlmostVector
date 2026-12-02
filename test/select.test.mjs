import test from 'node:test';
import assert from 'node:assert/strict';
import { hitTest, marquee } from '../src/core/doc/select.js';
import { createDoc, newId, makePath, makeShapePath, makeGroup, makeLayer } from '../src/core/doc/model.js';
import * as P from '../src/core/geom/path.js';
import * as S from '../src/core/geom/seg.js';
import { prng, rangeOf, near, nearPt, distToPolyline, deepFreeze, clone } from './helpers.mjs';

const STROKE = (width = 0.1, extra = {}) => ({ fill: null, stroke: { color: '#000000', width, ...extra } });
const FILL = { fill: { color: '#ff0000' }, stroke: null };
const BOTH = (width = 0.1) => ({ fill: { color: '#ff0000' }, stroke: { color: '#000000', width } });

const rect = (x, y, w, h, style = FILL, extra = {}) => makePath([P.polylineSubpath([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true)], style, extra);

/** Gives every item (and group child) an id from the document and puts the items on the layer. */
function put(doc, layer, ...items) {
  const assign = (it) => {
    it.id = newId(doc, it.type === 'group' ? 'g' : 'p');
    if (it.type === 'group') it.items.forEach(assign);
  };
  items.forEach((it) => {
    assign(it);
    layer.items.push(it);
  });
  return items;
}

const docOf = (...items) => {
  const doc = createDoc({ w: 200, h: 200 });
  put(doc, doc.layers[0], ...items);
  return doc;
};

/** Reference polyline of a path item's subpaths, built with S.segPoint at a high density. */
function polylines(item, per = 400) {
  return item.subpaths.map((sp) => {
    const pts = [sp.start];
    let p0 = sp.start;
    for (const s of sp.segs) {
      for (let j = 1; j <= per; j++) pts.push(S.segPoint(p0, s, j / per));
      p0 = s.p;
    }
    return pts;
  });
}

/** Winding number of a closed polygon around q (reference implementation, crossing rule). */
function winding(poly, q) {
  let w = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a[1] <= q[1]) {
      if (b[1] > q[1] && (b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1]) > 0) w++;
    } else if (b[1] <= q[1] && (b[0] - a[0]) * (q[1] - a[1]) - (q[0] - a[0]) * (b[1] - a[1]) < 0) w--;
  }
  return w;
}

function fillContains(item, q) {
  const polys = polylines(item);
  if (item.fillRule === 'evenodd') return polys.reduce((n, poly) => n + (winding(poly, q) !== 0 ? 1 : 0), 0) % 2 === 1 || polys.reduce((n, poly) => n + Math.abs(winding(poly, q)), 0) % 2 === 1;
  return polys.reduce((n, poly) => n + winding(poly, q), 0) !== 0;
}

const outlineDistance = (item, q) => Math.min(...polylines(item).map((poly) => distToPolyline(q, poly)));

// ---------------------------------------------------------------------------------------------------------------

test('hitTest: object mode - fill inside, nothing outside, unfilled shapes only by their stroke', () => {
  const doc = docOf(rect(10, 10, 20, 10));
  const [item] = doc.layers[0].items;
  let hit = hitTest(doc, [20, 15], 0.1);
  assert.deepEqual(hit, { id: item.id, topId: item.id, leaf: item.id, kind: 'fill' });
  assert.equal(hitTest(doc, [5, 15], 0.1), null);
  assert.equal(hitTest(doc, [20, 25], 0.1), null);
  // a filled shape without a stroke is hit only on its painted area, not by the tolerance around it
  assert.equal(hitTest(doc, [9.95, 15], 0.1), null);
  assert.equal(hitTest(doc, [10.05, 15], 0.1).kind, 'fill');
  // an unfilled shape is not hit in its middle
  const hollow = docOf(rect(10, 10, 20, 10, STROKE(0.2)));
  assert.equal(hitTest(hollow, [20, 15], 0.1), null);
  hit = hitTest(hollow, [20, 10.05], 0.1);
  assert.equal(hit.kind, 'stroke');
  assert.equal(hit.s, 0);
  assert.equal(hit.i, 0);
  near(hit.t, 0.5, 1e-9);
  near(hit.d, 0.05, 1e-9);
  // nothing at all
  assert.equal(hitTest(createDoc(), [1, 1], 1), null);
});

test('hitTest: stroke hits reach half the stroke width plus the tolerance', () => {
  const doc = docOf(rect(10, 10, 20, 10, STROKE(1)));
  assert.equal(hitTest(doc, [20, 10 + 0.55], 0.1).kind, 'stroke');
  assert.equal(hitTest(doc, [20, 10 + 0.65], 0.1), null);
  assert.equal(hitTest(doc, [20, 10 - 0.55], 0.1).kind, 'stroke');
  assert.equal(hitTest(doc, [20, 10 - 0.65], 0.1), null);
  // tolerance 0 still hits on the stroke body
  assert.equal(hitTest(doc, [20, 10.4], 0).kind, 'stroke');
  assert.equal(hitTest(doc, [20, 10.6], 0), null);
  // a hairline (width 0) is hit by the tolerance alone
  const hair = docOf(rect(10, 10, 20, 10, STROKE(0)));
  assert.equal(hitTest(hair, [20, 10.05], 0.1).kind, 'stroke');
  assert.equal(hitTest(hair, [20, 10.2], 0.1), null);
  // negative tolerance behaves like zero
  assert.equal(hitTest(doc, [20, 10.4], -5).kind, 'stroke');
  // filled + stroked: the stroke wins on the edge, the fill inside
  const both = docOf(rect(10, 10, 20, 10, BOTH(0.4)));
  assert.equal(hitTest(both, [20, 10.1], 0).kind, 'stroke');
  assert.equal(hitTest(both, [20, 15], 0).kind, 'fill');
});

test('hitTest: the topmost item wins - later items, later layers', () => {
  const doc = createDoc({ w: 100, h: 100 });
  const [low, high] = put(doc, doc.layers[0], rect(0, 0, 20, 20), rect(10, 10, 20, 20));
  assert.equal(hitTest(doc, [15, 15], 0).id, high.id, 'overlap: the later item');
  assert.equal(hitTest(doc, [5, 5], 0).id, low.id);
  assert.equal(hitTest(doc, [25, 25], 0).id, high.id);
  const l2 = makeLayer('Top');
  l2.id = newId(doc, 'L');
  doc.layers.push(l2);
  const [top] = put(doc, l2, rect(12, 12, 4, 4));
  assert.equal(hitTest(doc, [14, 14], 0).id, top.id, 'a later layer is above');
  assert.equal(hitTest(doc, [11, 11], 0).id, high.id);
});

test('hitTest: hidden and locked items, groups and layers are never hit - the item below is', () => {
  const build = () => {
    const doc = createDoc({ w: 100, h: 100 });
    const [below, above] = put(doc, doc.layers[0], rect(0, 0, 20, 20), rect(5, 5, 10, 10));
    return { doc, below, above };
  };
  let { doc, below, above } = build();
  assert.equal(hitTest(doc, [10, 10], 0).id, above.id);
  doc = clone(doc);
  doc.layers[0].items[1].hidden = true;
  assert.equal(hitTest(doc, [10, 10], 0).id, below.id);
  doc.layers[0].items[1].hidden = false;
  doc.layers[0].items[1].locked = true;
  assert.equal(hitTest(doc, [10, 10], 0).id, below.id);
  doc.layers[0].items[0].hidden = true;
  assert.equal(hitTest(doc, [10, 10], 0), null);
  doc.layers[0].items[0].hidden = false;
  doc.layers[0].items[0].locked = true;
  assert.equal(hitTest(doc, [10, 10], 0), null);
  ({ doc, below, above } = build());
  doc.layers[0].visible = false;
  assert.equal(hitTest(doc, [10, 10], 0), null);
  doc.layers[0].visible = true;
  doc.layers[0].locked = true;
  assert.equal(hitTest(doc, [10, 10], 0), null);
  // hidden / locked group hides everything in it, in both modes
  const d2 = createDoc({ w: 100, h: 100 });
  put(d2, d2.layers[0], makeGroup([rect(0, 0, 20, 20)]));
  assert.ok(hitTest(d2, [5, 5], 0));
  for (const flag of ['hidden', 'locked']) {
    const d3 = clone(d2);
    d3.layers[0].items[0][flag] = true;
    assert.equal(hitTest(d3, [5, 5], 0), null, `${flag} group`);
    assert.equal(hitTest(d3, [5, 5], 0, { mode: 'direct' }), null);
  }
});

test('hitTest: a group is selected as a whole in object mode (id = topId), a path inside it in direct mode', () => {
  const doc = createDoc({ w: 100, h: 100 });
  const inner = makeGroup([rect(0, 0, 10, 10), rect(20, 0, 10, 10)]);
  const [outer] = put(doc, doc.layers[0], makeGroup([inner]));
  const leafA = outer.items[0].items[0];
  const leafB = outer.items[0].items[1];
  let hit = hitTest(doc, [25, 5], 0);
  assert.deepEqual(hit, { id: outer.id, topId: outer.id, leaf: leafB.id, kind: 'fill' });
  hit = hitTest(doc, [25, 5], 0, { mode: 'direct' });
  assert.deepEqual(hit, { id: leafB.id, topId: outer.id, leaf: leafB.id, kind: 'fill' });
  hit = hitTest(doc, [5, 5], 0, { mode: 'direct' });
  assert.equal(hit.id, leafA.id);
  assert.equal(hit.topId, outer.id);
  // a plain item: id = topId = leaf
  const d2 = docOf(rect(0, 0, 10, 10));
  const only = d2.layers[0].items[0];
  assert.deepEqual(hitTest(d2, [5, 5], 0), { id: only.id, topId: only.id, leaf: only.id, kind: 'fill' });
});

test('hitTest: fill rules and compound paths - holes are not hit with evenodd (or with opposite winding), are with nonzero same-direction', () => {
  const outerSq = P.polylineSubpath([[0, 0], [20, 0], [20, 20], [0, 20]], true);
  const innerSame = P.polylineSubpath([[5, 5], [15, 5], [15, 15], [5, 15]], true);
  const innerOpposite = P.reverseSubpath(innerSame);
  const probe = [10, 10];
  const mk = (inner, fillRule) => docOf(makePath([outerSq, inner], FILL, { fillRule }));
  assert.equal(hitTest(mk(innerSame, 'evenodd'), probe, 0), null, 'evenodd hole');
  assert.ok(hitTest(mk(innerSame, 'nonzero'), probe, 0), 'nonzero, same direction: filled');
  assert.equal(hitTest(mk(innerOpposite, 'nonzero'), probe, 0), null, 'nonzero, opposite direction: hole');
  assert.equal(hitTest(mk(innerOpposite, 'evenodd'), probe, 0), null);
  assert.ok(hitTest(mk(innerOpposite, 'nonzero'), [2, 2], 0), 'the ring itself');
  // a hole lets the item below show through
  const doc = createDoc({ w: 100, h: 100 });
  const [under] = put(doc, doc.layers[0], rect(4, 4, 12, 12), makePath([outerSq, innerSame], FILL, { fillRule: 'evenodd' }));
  assert.equal(hitTest(doc, probe, 0).id, under.id);
});

test('hitTest: arcs and cubics are hit exactly (circle, ellipse, rounded rectangle)', () => {
  const circle = makeShapePath({ kind: 'ellipse', cx: 50, cy: 50, rx: 10, ry: 10, rot: 0 }, FILL);
  const doc = docOf(circle);
  assert.ok(hitTest(doc, [50 + 9.999, 50], 0));
  assert.equal(hitTest(doc, [50 + 10.001, 50], 0), null);
  assert.ok(hitTest(doc, [50 + 7.0709, 50 + 7.0709], 0));
  assert.equal(hitTest(doc, [50 + 7.0722, 50 + 7.0722], 0), null);
  const ell = makeShapePath({ kind: 'ellipse', cx: 0, cy: 0, rx: 8, ry: 3, rot: 0 }, FILL);
  const d2 = docOf(ell);
  assert.ok(hitTest(d2, [7.9, 0], 0));
  assert.equal(hitTest(d2, [8.1, 0], 0), null);
  assert.ok(hitTest(d2, [0, 2.95], 0));
  assert.equal(hitTest(d2, [0, 3.05], 0), null);
  const rr = makeShapePath({ kind: 'rect', cx: 0, cy: 0, w: 10, h: 10, r: 4, rot: 0 }, FILL);
  const d3 = docOf(rr);
  assert.equal(hitTest(d3, [4.9, 4.9], 0), null, 'the rounded corner is cut away');
  assert.ok(hitTest(d3, [3.1, 3.1], 0));
  assert.ok(hitTest(d3, [4.9, 0], 0));
});

test('hitTest: an open path with a fill is filled as if closed', () => {
  const open = makePath([P.polylineSubpath([[0, 0], [10, 0], [5, 8]], false)], BOTH(0.1));
  const doc = docOf(open);
  assert.equal(hitTest(doc, [5, 3], 0).kind, 'fill');
  assert.equal(hitTest(doc, [5, 9], 0), null);
  // the closing line has no stroke: only the drawn segments are hit by the stroke
  assert.equal(hitTest(doc, [2.5, 4], 0).kind === 'fill' || hitTest(doc, [2.5, 4], 0).kind === 'stroke', true);
});

test('hitTest: direct mode - segments (s, i, t), then fills; unstroked and unfilled paths are hit on the outline', () => {
  const circle = makeShapePath({ kind: 'ellipse', cx: 0, cy: 0, rx: 5, ry: 5, rot: 0 }, { fill: null, stroke: null });
  const doc = docOf(circle);
  assert.equal(hitTest(doc, [5.05, 0], 0.1), null, 'object mode needs a stroke or fill');
  const hit = hitTest(doc, [0, 5.05], 0.1, { mode: 'direct' });
  assert.equal(hit.kind, 'segment');
  assert.equal(hit.s, 0);
  assert.equal(hit.i, 0, 'the first half arc');
  near(hit.t, 0.5, 1e-9);
  const bottom = hitTest(doc, [0, -5.05], 0.1, { mode: 'direct' });
  assert.equal(bottom.i, 1);
  near(bottom.t, 0.5, 1e-9);
  // t really is where the point is
  nearPt(S.segPoint(circle.subpaths[0].segs[0].p, circle.subpaths[0].segs[1], bottom.t), [0, -5], 1e-9);
  // the stroke width widens the segment hit; inside an unfilled shape is no hit
  const wide = docOf(rect(0, 0, 10, 10, STROKE(2)));
  assert.equal(hitTest(wide, [5, 0.9], 0, { mode: 'direct' }).kind, 'segment');
  assert.equal(hitTest(wide, [5, 5], 0, { mode: 'direct' }), null);
  // filled: segment first near the edge, fill inside
  const filled = docOf(rect(0, 0, 10, 10, FILL));
  assert.equal(hitTest(filled, [5, 0.05], 0.1, { mode: 'direct' }).kind, 'segment');
  assert.equal(hitTest(filled, [5, 5], 0.1, { mode: 'direct' }).kind, 'fill');
  // the compound path's second subpath is reported by index
  const comp = docOf(makePath([P.polylineSubpath([[0, 0], [4, 0], [4, 4]], true), P.polylineSubpath([[10, 10], [14, 10], [14, 14]], true)], STROKE(0.1)));
  const h2 = hitTest(comp, [12, 10.02], 0.1, { mode: 'direct' });
  assert.equal(h2.s, 1);
  assert.equal(h2.i, 0);
});

test('hitTest: direct mode - anchors and handles of the SELECTED paths come first', () => {
  const sp = {
    closed: false,
    start: [0, 0],
    segs: [{ k: 'C', c1: [2, 4], c2: [6, 4], p: [8, 0] }, { k: 'L', p: [8, -6] }],
  };
  const doc = docOf(makePath([sp], STROKE(0.1)));
  const item = doc.layers[0].items[0];
  const selection = { items: [item.id], anchors: { [item.id]: [[0, 0], [0, 1]] } };
  const opts = { mode: 'direct', selection };
  // anchors
  let hit = hitTest(doc, [0.05, -0.05], 0.2, opts);
  assert.deepEqual({ ...hit }, { id: item.id, topId: item.id, leaf: item.id, kind: 'anchor', s: 0, a: 0, d: hit.d });
  near(hit.d, Math.hypot(0.05, 0.05), 1e-12);
  assert.equal(hitTest(doc, [8, 0.1], 0.2, opts).a, 1);
  assert.equal(hitTest(doc, [8, -6], 0.2, opts).a, 2);
  // handles of the selected anchors: anchor 0 has an out-handle at (2, 4); anchor 1 an in-handle at (6, 4)
  hit = hitTest(doc, [2.05, 4], 0.2, opts);
  assert.equal(hit.kind, 'handle');
  assert.equal(hit.which, 'out');
  assert.equal(hit.a, 0);
  hit = hitTest(doc, [6, 4.05], 0.2, opts);
  assert.equal(hit.kind, 'handle');
  assert.equal(hit.which, 'in');
  assert.equal(hit.a, 1);
  // a handle of an anchor that is not selected is not hit (the segment is hit nearby only if the curve is there)
  const only0 = { items: [item.id], anchors: { [item.id]: [[0, 0]] } };
  assert.notEqual(hitTest(doc, [6, 4.05], 0.2, { mode: 'direct', selection: only0 })?.kind, 'handle');
  // without a selection: no anchors / handles
  assert.notEqual(hitTest(doc, [0, 0], 0.2, { mode: 'direct' })?.kind, 'anchor');
  assert.equal(hitTest(doc, [0, 0], 0.2, { mode: 'direct' })?.kind, 'segment');
  // an unselected path's anchors are not hit
  assert.notEqual(hitTest(doc, [0, 0], 0.2, { mode: 'direct', selection: { items: [], anchors: {} } })?.kind, 'anchor');
  // object mode never reports anchors
  assert.notEqual(hitTest(doc, [0, 0], 0.2, { mode: 'object', selection })?.kind, 'anchor');
  // an anchor beats the segment under it
  assert.equal(hitTest(doc, [8, -3], 0.2, opts).kind, 'segment');
  assert.equal(hitTest(doc, [8, -5.95], 0.2, opts).kind, 'anchor');
});

test('hitTest: direct mode - a path inside a selected group counts as selected; retracted handles are skipped; the nearest of anchor and handle wins', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [0, 0], c2: [3, 3], p: [6, 0] }] };
  const doc = createDoc({ w: 100, h: 100 });
  const [g] = put(doc, doc.layers[0], makeGroup([makePath([sp], STROKE(0.1))]));
  const leaf = g.items[0];
  const selection = { items: [g.id], anchors: { [leaf.id]: [[0, 0], [0, 1]] } };
  // the out-handle of anchor 0 is retracted onto the anchor: hitting there gives the anchor, never a zero-length handle
  const hit = hitTest(doc, [0.02, 0.02], 0.3, { mode: 'direct', selection });
  assert.equal(hit.kind, 'anchor');
  assert.equal(hit.id, leaf.id);
  assert.equal(hit.topId, g.id);
  // in-handle of anchor 1 at (3, 3)
  const h2 = hitTest(doc, [3.05, 3], 0.3, { mode: 'direct', selection });
  assert.equal(h2.kind, 'handle');
  assert.equal(h2.which, 'in');
  // a handle that sits next to its anchor: the nearer one wins, the anchor wins a tie
  const sp2 = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [0.1, 0], c2: [3, 3], p: [6, 0] }] };
  const d2 = docOf(makePath([sp2], STROKE(0.01)));
  const it2 = d2.layers[0].items[0];
  const sel2 = { items: [it2.id], anchors: { [it2.id]: [[0, 0]] } };
  assert.equal(hitTest(d2, [0.01, 0], 0.5, { mode: 'direct', selection: sel2 }).kind, 'anchor');
  assert.equal(hitTest(d2, [0.09, 0], 0.5, { mode: 'direct', selection: sel2 }).kind, 'handle');
  assert.equal(hitTest(d2, [0.05, 0], 0.5, { mode: 'direct', selection: sel2 }).kind, 'anchor', 'tie goes to the anchor');
});

test('hitTest: dangling head / tail handles of an open path can be grabbed', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [5, 0] }], head: [-2, 1], tail: [7, 2] };
  const doc = docOf(makePath([sp], STROKE(0.05)));
  const item = doc.layers[0].items[0];
  const selection = { items: [item.id], anchors: { [item.id]: [[0, 0], [0, 1]] } };
  const a = hitTest(doc, [-2, 1.05], 0.2, { mode: 'direct', selection });
  assert.equal(a.kind, 'handle');
  assert.equal(a.which, 'in');
  assert.equal(a.a, 0);
  const b = hitTest(doc, [7.05, 2], 0.2, { mode: 'direct', selection });
  assert.equal(b.kind, 'handle');
  assert.equal(b.which, 'out');
  assert.equal(b.a, 1);
});

test('hitTest: outline mode - only the outline within the tolerance counts (never fills, stroke width ignored)', () => {
  const doc = docOf(rect(10, 10, 20, 10, BOTH(2)));
  assert.equal(hitTest(doc, [20, 15], 0.1, { outline: true }), null, 'no fill hit in the middle');
  assert.equal(hitTest(doc, [20, 10.5], 0.1, { outline: true }), null, 'half the stroke width away: not on the outline');
  const hit = hitTest(doc, [20, 10.05], 0.1, { outline: true });
  assert.equal(hit.kind, 'stroke');
  // paths without any stroke or fill are still hit on their outline
  const bare = docOf(rect(0, 0, 10, 10, { fill: null, stroke: null }));
  assert.equal(hitTest(bare, [5, 0.05], 0.1, { outline: true }).kind, 'stroke');
  assert.equal(hitTest(bare, [5, 0.05], 0.1), null);
  // direct + outline: segments
  assert.equal(hitTest(bare, [5, 0.05], 0.1, { outline: true, mode: 'direct' }).kind, 'segment');
});

test('hitTest: agrees with a brute-force oracle on random pictures (object mode)', () => {
  const rng = prng(404);
  const rr = rangeOf(rng);
  let checked = 0;
  for (let n = 0; n < 60; n++) {
    const doc = createDoc({ w: 100, h: 100 });
    const count = 2 + Math.floor(rng() * 4);
    const items = [];
    for (let i = 0; i < count; i++) {
      const cx = rr(0, 30);
      const cy = rr(0, 30);
      const kind = rng();
      const style = [FILL, STROKE(rr(0.05, 1.5)), BOTH(rr(0.05, 1.5))][Math.floor(rng() * 3)];
      let it;
      if (kind < 0.25) it = rect(cx, cy, rr(2, 15), rr(2, 15), style);
      else if (kind < 0.5) it = makeShapePath({ kind: 'ellipse', cx, cy, rx: rr(1, 9), ry: rr(1, 9), rot: rr(-3, 3) }, style);
      else if (kind < 0.7) it = makeShapePath({ kind: 'star', cx, cy, r1: rr(3, 10), r2: rr(1, 3), n: 5, rot: rr(-3, 3) }, style);
      else if (kind < 0.85) it = makeShapePath({ kind: 'rect', cx, cy, w: rr(4, 14), h: rr(4, 14), r: rr(0.2, 2), rot: rr(-3, 3) }, style);
      else it = makePath([{ closed: false, start: [cx, cy], segs: [{ k: 'C', c1: [cx + 4, cy + 9], c2: [cx + 9, cy - 5], p: [cx + 14, cy + 3] }] }], style);
      if (rng() < 0.3) it.fillRule = 'evenodd';
      items.push(it);
    }
    put(doc, doc.layers[0], ...items);
    const tol = rr(0.02, 0.3);
    for (let k = 0; k < 40; k++) {
      const q = [rr(-3, 40), rr(-3, 40)];
      // oracle: topmost item with a stroke hit or fill hit
      let want = null;
      let ambiguous = false;
      for (let i = items.length - 1; i >= 0 && !want; i--) {
        const it = items[i];
        const hw = it.style.stroke ? it.style.stroke.width / 2 : 0;
        const d = outlineDistance(it, q);
        if (it.style.stroke) {
          if (Math.abs(d - (hw + tol)) < 2e-3) ambiguous = true;
          if (d <= hw + tol) {
            want = { id: it.id, kind: 'stroke' };
            break;
          }
        }
        if (it.style.fill) {
          if (d < 2e-3) ambiguous = true;
          if (fillContains(it, q)) want = { id: it.id, kind: 'fill' };
        }
      }
      if (ambiguous) continue;
      const got = hitTest(doc, q, tol);
      checked++;
      assert.deepEqual(got ? { id: got.id, kind: got.kind } : null, want, `picture ${n} point ${q}`);
    }
  }
  assert.ok(checked > 1000, `${checked} points checked`);
});

test('hitTest: does not mutate frozen documents and gives fresh result objects', () => {
  const doc = deepFreeze(docOf(rect(0, 0, 10, 10, BOTH(0.2)), makeGroup([rect(20, 0, 10, 10)])));
  const a = hitTest(doc, [5, 5], 0.1);
  const b = hitTest(doc, [5, 5], 0.1);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
  assert.ok(hitTest(doc, [25, 5], 0.1, { mode: 'direct', selection: deepFreeze({ items: [doc.layers[0].items[1].id], anchors: {} }) }));
});

// ---------------------------------------------------------------------------------------------------------------
// marquee

test('marquee: object mode selects items whose outline crosses, lies inside, or whose fill contains the rectangle', () => {
  const doc = createDoc({ w: 100, h: 100 });
  const [a, b, c, d, e] = put(
    doc,
    doc.layers[0],
    rect(0, 0, 10, 10), // a: filled
    rect(20, 0, 10, 10, STROKE(0.1)), // b: outline only
    rect(40, 0, 10, 10), // c: filled, far away
    makeShapePath({ kind: 'ellipse', cx: 70, cy: 5, rx: 4, ry: 4, rot: 0 }, FILL), // d: circle
    rect(0, 40, 30, 30, STROKE(0.1)), // e: big hollow frame
  );
  const ids = (sel) => sel.items;
  // crossing a's edge
  assert.deepEqual(ids(marquee(doc, [8, 4, 12, 6])), [a.id]);
  // wholly inside a's fill
  assert.deepEqual(ids(marquee(doc, [4, 4, 6, 6])), [a.id]);
  // wholly inside b's hollow middle: not touched
  assert.deepEqual(ids(marquee(doc, [24, 4, 26, 6])), []);
  // crossing b's outline
  assert.deepEqual(ids(marquee(doc, [24, -2, 26, 1])), [b.id]);
  // enclosing several
  assert.deepEqual(ids(marquee(doc, [-1, -1, 31, 11])), [a.id, b.id]);
  // enclosing everything in paint order
  assert.deepEqual(ids(marquee(doc, [-1, -1, 80, 80])), [a.id, b.id, c.id, d.id, e.id]);
  // a hollow frame is touched only through its outline
  assert.deepEqual(ids(marquee(doc, [10, 50, 20, 60])), []);
  assert.deepEqual(ids(marquee(doc, [10, 38, 20, 42])), [e.id]);
  // circle: a rectangle touching the arc
  assert.deepEqual(ids(marquee(doc, [73, 7, 77, 11])), [d.id]);
  assert.deepEqual(ids(marquee(doc, [74.5, 8.5, 77, 11])), [], 'the corner of the box next to the circle is not on it');
  // no anchors in object mode
  assert.deepEqual(marquee(doc, [-1, -1, 80, 80]).anchors, {});
});

test('marquee: corner order, {x, y, w, h}, stroke width, degenerate rectangles', () => {
  const doc = docOf(rect(10, 10, 10, 10, STROKE(2)));
  const id = doc.layers[0].items[0].id;
  assert.deepEqual(marquee(doc, [30, 30, 0, 0]).items, [id], 'corners in any order');
  assert.deepEqual(marquee(doc, { x: 0, y: 0, w: 30, h: 30 }).items, [id]);
  // half the stroke width counts: the outline is at x = 10, the stroke reaches x = 9
  assert.deepEqual(marquee(doc, [8, 14, 9.5, 15]).items, [id]);
  assert.deepEqual(marquee(doc, [8, 14, 8.9, 15]).items, []);
  // a point rectangle on the outline, and in the hollow middle
  assert.deepEqual(marquee(doc, [10, 15, 10, 15]).items, [id]);
  assert.deepEqual(marquee(doc, [15, 15, 15, 15]).items, []);
  // an empty document, an empty rectangle far away
  assert.deepEqual(marquee(createDoc(), [0, 0, 10, 10]), { items: [], anchors: {} });
  assert.deepEqual(marquee(doc, [100, 100, 101, 101]).items, []);
});

test('marquee: groups count as a whole in object mode; hidden / locked things are left out; layers keep paint order', () => {
  const doc = createDoc({ w: 100, h: 100 });
  const [g, loose] = put(doc, doc.layers[0], makeGroup([rect(0, 0, 4, 4), rect(30, 0, 4, 4)]), rect(10, 10, 4, 4));
  assert.deepEqual(marquee(doc, [29, -1, 35, 5]).items, [g.id], 'touching one child selects the group');
  assert.deepEqual(marquee(doc, [9, 9, 15, 15]).items, [loose.id]);
  const l2 = makeLayer('Two');
  l2.id = newId(doc, 'L');
  doc.layers.push(l2);
  const [top] = put(doc, l2, rect(1, 1, 2, 2));
  assert.deepEqual(marquee(doc, [-1, -1, 40, 40]).items, [g.id, loose.id, top.id]);
  const hidden = clone(doc);
  hidden.layers[0].items[0].items[1].hidden = true; // the child at x=30
  assert.deepEqual(marquee(hidden, [29, -1, 35, 5]).items, [], 'a hidden child cannot be touched');
  const lockedItem = clone(doc);
  lockedItem.layers[0].items[1].locked = true;
  assert.deepEqual(marquee(lockedItem, [-1, -1, 40, 40]).items, [g.id, top.id]);
  const lockedLayer = clone(doc);
  lockedLayer.layers[1].locked = true;
  assert.deepEqual(marquee(lockedLayer, [-1, -1, 40, 40]).items, [g.id, loose.id]);
  const hiddenLayer = clone(doc);
  hiddenLayer.layers[0].visible = false;
  assert.deepEqual(marquee(hiddenLayer, [-1, -1, 40, 40]).items, [top.id]);
});

test('marquee: direct mode lists the anchors inside the rectangle, per path, and the paths that have some', () => {
  const doc = createDoc({ w: 100, h: 100 });
  const tri = makePath([P.polylineSubpath([[0, 0], [10, 0], [5, 8]], true)], FILL);
  const open = makePath([{ closed: false, start: [20, 0], segs: [{ k: 'C', c1: [22, 5], c2: [26, 5], p: [28, 0] }, { k: 'L', p: [28, -5] }] }], STROKE(0.1));
  const grouped = makeGroup([rect(40, 0, 4, 4)]);
  const [t, o, g] = put(doc, doc.layers[0], tri, open, grouped);
  let sel = marquee(doc, [-1, -1, 11, 1], 'direct');
  assert.deepEqual(sel, { items: [t.id], anchors: { [t.id]: [[0, 0], [0, 1]] } });
  sel = marquee(doc, [-1, -1, 30, 9], 'direct');
  assert.deepEqual(sel.items, [t.id, o.id]);
  assert.deepEqual(sel.anchors[t.id], [[0, 0], [0, 1], [0, 2]]);
  assert.deepEqual(sel.anchors[o.id], [[0, 0], [0, 1]], 'the anchors at (20,0) and (28,0), not the one at (28,-5)');
  // control points are not anchors: the box around the handles selects nothing
  assert.deepEqual(marquee(doc, [21, 4, 27, 6], 'direct'), { items: [], anchors: {} });
  // groups are entered
  sel = marquee(doc, [39, -1, 45, 5], 'direct');
  assert.deepEqual(sel.items, [g.items[0].id]);
  assert.deepEqual(sel.anchors[g.items[0].id], [[0, 0], [0, 1], [0, 2], [0, 3]]);
  // reversed corners and the object form
  assert.deepEqual(marquee(doc, [11, 1, -1, -1], 'direct'), marquee(doc, [-1, -1, 11, 1], 'direct'));
  assert.deepEqual(marquee(doc, { x: -1, y: -1, w: 12, h: 2 }, 'direct'), marquee(doc, [-1, -1, 11, 1], 'direct'));
  // hidden or locked: left out
  const d2 = clone(doc);
  d2.layers[0].items[0].locked = true;
  assert.deepEqual(marquee(d2, [-1, -1, 11, 1], 'direct'), { items: [], anchors: {} });
  // a path with no segments (the Pen's first click) has one anchor
  const lone = createDoc({ w: 10, h: 10 });
  const [pen] = put(lone, lone.layers[0], makePath([{ closed: false, start: [2, 2], segs: [] }], STROKE(0.1)));
  assert.deepEqual(marquee(lone, [1, 1, 3, 3], 'direct'), { items: [pen.id], anchors: { [pen.id]: [[0, 0]] } });
});

test('marquee: object mode agrees with a brute-force oracle on random pictures', () => {
  const rng = prng(808);
  const rr = rangeOf(rng);
  let checked = 0;
  for (let n = 0; n < 50; n++) {
    const doc = createDoc({ w: 100, h: 100 });
    const items = [];
    for (let i = 0; i < 4; i++) {
      const cx = rr(0, 30);
      const cy = rr(0, 30);
      const style = [FILL, STROKE(rr(0.05, 1)), BOTH(rr(0.05, 1))][Math.floor(rng() * 3)];
      const k = rng();
      items.push(
        k < 0.4
          ? rect(cx, cy, rr(2, 12), rr(2, 12), style)
          : k < 0.7
            ? makeShapePath({ kind: 'ellipse', cx, cy, rx: rr(1, 8), ry: rr(1, 8), rot: rr(-3, 3) }, style)
            : makeShapePath({ kind: 'star', cx, cy, r1: rr(3, 9), r2: rr(1, 3), n: 6, rot: rr(-3, 3) }, style),
      );
    }
    put(doc, doc.layers[0], ...items);
    for (let k = 0; k < 25; k++) {
      const x0 = rr(-5, 40);
      const y0 = rr(-5, 40);
      const rc = [x0, y0, x0 + rr(0, 14), y0 + rr(0, 14)];
      const want = [];
      let ambiguous = false;
      for (const it of items) {
        const pad = it.style.stroke ? it.style.stroke.width / 2 : 0;
        // distance from the outline to the rectangle (0 when a sample is inside it)
        let minD = Infinity;
        for (const poly of polylines(it, 600)) {
          for (const q of poly) {
            const dx = Math.max(rc[0] - q[0], 0, q[0] - rc[2]);
            const dy = Math.max(rc[1] - q[1], 0, q[1] - rc[3]);
            minD = Math.min(minD, Math.hypot(dx, dy));
          }
        }
        if (Math.abs(minD - pad) < 3e-3) ambiguous = true;
        let touches = minD <= pad;
        if (!touches && it.style.fill) {
          const centre = [(rc[0] + rc[2]) / 2, (rc[1] + rc[3]) / 2];
          if (outlineDistance(it, centre) < 3e-3) ambiguous = true;
          touches = fillContains(it, centre);
        }
        if (touches) want.push(it.id);
      }
      if (ambiguous) continue;
      checked++;
      assert.deepEqual(marquee(doc, rc).items, want, `picture ${n} rectangle ${rc}`);
    }
  }
  assert.ok(checked > 500, `${checked} rectangles checked`);
});

test('marquee: does not mutate frozen documents', () => {
  const doc = deepFreeze(docOf(rect(0, 0, 10, 10), makeGroup([rect(20, 0, 5, 5)])));
  assert.equal(marquee(doc, [-1, -1, 30, 30]).items.length, 2);
  assert.equal(marquee(doc, [-1, -1, 30, 30], 'direct').items.length, 2);
});
