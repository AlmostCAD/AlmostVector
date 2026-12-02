// The pure subpath editing functions behind the path.* commands (src/core/commands/pathedit.js), tested directly:
// they only read their input (frozen here), always return a valid subpath, and keep the geometry they promise to keep.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/core/commands/pathedit.js';
import * as P from '../src/core/geom/path.js';
import * as S from '../src/core/geom/seg.js';
import { arcInfo } from '../src/core/geom/arc.js';
import { subpathProblems } from '../src/core/doc/model.js';
import { prng, rangeOf, near, nearPt, clone, arcFromCircle, circlePoint } from './helpers.mjs';

const deepFreeze = (o) => {
  Object.freeze(o);
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  return o;
};
const frozen = (sp) => deepFreeze(clone(sp));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A random valid subpath of 2 to 7 anchors (or `anchors`) with a mix of lines, arcs and cubics; open ones sometimes carry head / tail. */
function randomSub(rnd, opts = {}) {
  const r = rangeOf(rnd);
  const closed = opts.closed ?? rnd() < 0.5;
  const n = opts.anchors ?? 2 + Math.floor(rnd() * 6);
  let pts;
  do pts = Array.from({ length: n }, () => [r(0, 50), r(0, 50)]);
  while (pts.some((p, i) => pts.some((q, j) => i < j && dist(p, q) < 1)));
  const kinds = opts.kinds || ['L', 'A', 'C'];
  const segs = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p = closed && i === n - 1 ? pts[0] : pts[i + 1];
    const kind = kinds[Math.floor(rnd() * kinds.length)];
    if (kind === 'L') segs.push({ k: 'L', p: [p[0], p[1]] });
    else if (kind === 'A') segs.push({ k: 'A', p: [p[0], p[1]], b: (rnd() < 0.5 ? -1 : 1) * r(0.05, 2.5) });
    else segs.push({ k: 'C', c1: [r(0, 50), r(0, 50)], c2: [r(0, 50), r(0, 50)], p: [p[0], p[1]] });
  }
  const sp = { closed, start: [pts[0][0], pts[0][1]], segs };
  if (!closed && rnd() < 0.3) sp.head = [r(0, 50), r(0, 50)];
  if (!closed && rnd() < 0.3) sp.tail = [r(0, 50), r(0, 50)];
  return sp;
}

test('every editing function only reads its input and returns a valid subpath', () => {
  const rnd = prng(11);
  const r = rangeOf(rnd);
  const int = (n) => Math.floor(rnd() * n);
  let produced = 0;
  for (let k = 0; k < 500; k++) {
    const sp = randomSub(rnd);
    const f = frozen(sp);
    const n = P.anchorCount(sp);
    const a = int(n);
    const i = int(sp.segs.length);
    const out = [];
    out.push(['moveAnchors', E.moveAnchors(f, [a, int(n)], r(-5, 5), r(-5, 5))]);
    out.push(['moveHandle', E.moveHandle(f, a, rnd() < 0.5 ? 'in' : 'out', [r(0, 50), r(0, 50)], rnd() < 0.5)]);
    const cv = E.convertAnchor(f, a, rnd() < 0.5 ? 'corner' : 'smooth', rnd() < 0.5 ? [r(0, 50), r(0, 50)] : undefined);
    if (cv) {
      out.push(['convertAnchor', cv.sp]);
      assert.ok(cv.a >= 0 && cv.a < P.anchorCount(cv.sp), 'the returned anchor number exists');
    }
    out.push(['insertAnchor', E.insertAnchor(f, i, r(0.05, 0.95))]);
    const cut = E.splitSubpath(f, i, r(0.05, 0.95));
    for (const part of cut.parts) out.push(['splitSubpath', part]);
    const del = E.deleteAnchors(f, [a]);
    if (del) out.push(['deleteAnchors', del]);
    const closed = E.closeOpen(f);
    if (closed) out.push(['closeOpen', closed]);
    const other = randomSub(rnd, { closed: false });
    if (!sp.closed) out.push(['joinOpen', E.joinOpen(f, frozen(other))]);
    for (const [name, sub] of out) {
      assert.deepEqual(subpathProblems(sub, name), [], `${name} on ${JSON.stringify(sp)}`);
      produced++;
    }
  }
  assert.ok(produced > 3000, `${produced} results checked`);
});

test('moveAnchors: the chosen anchors and the handles that belong to them move by exactly (dx, dy), nothing else does', () => {
  const rnd = prng(12);
  const r = rangeOf(rnd);
  for (let k = 0; k < 300; k++) {
    const sp = randomSub(rnd);
    const n = P.anchorCount(sp);
    const chosen = new Set(Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => Math.floor(rnd() * n)));
    const dx = r(-5, 5);
    const dy = r(-5, 5);
    const out = E.moveAnchors(frozen(sp), [...chosen], dx, dy);
    const sh = (p, yes) => (yes ? [p[0] + dx, p[1] + dy] : p);
    const m = sp.segs.length;
    assert.equal(out.closed, sp.closed);
    nearPt(out.start, sh(sp.start, chosen.has(0)), 1e-12);
    sp.segs.forEach((g, i) => {
      const endAnchor = sp.closed && i === m - 1 ? 0 : i + 1;
      const o = out.segs[i];
      assert.equal(o.k, g.k);
      if (o.k === 'A') assert.equal(o.b, g.b, 'a bulge stays as it is');
      if (g.k === 'C') {
        nearPt(o.c1, sh(g.c1, chosen.has(i)), 1e-12, `c1 of ${i}`);
        nearPt(o.c2, sh(g.c2, chosen.has(endAnchor)), 1e-12, `c2 of ${i}`);
      }
      nearPt(o.p, sh(g.p, chosen.has(endAnchor)), 1e-12, `end of ${i}`);
    });
    if (sp.closed) assert.deepEqual(out.segs[m - 1].p, out.start, 'a closed subpath stays closed exactly');
    else {
      if (sp.head) nearPt(out.head, sh(sp.head, chosen.has(0)), 1e-12);
      else assert.equal('head' in out, false);
      if (sp.tail) nearPt(out.tail, sh(sp.tail, chosen.has(m)), 1e-12);
      else assert.equal('tail' in out, false);
    }
  }
});

test('handleSlot: where the handle of an anchor lives (a cubic\'s control point, or the dangling head / tail), null when there is nothing', () => {
  const open = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'C', c1: [5, 1], c2: [7, 1], p: [8, 0] }] };
  assert.deepEqual(E.handleSlot(open, 0, 'in'), { dangling: 'head' });
  assert.deepEqual(E.handleSlot(open, 0, 'out'), { seg: 0, field: 'c1' });
  assert.deepEqual(E.handleSlot(open, 1, 'in'), { seg: 0, field: 'c2' });
  assert.deepEqual(E.handleSlot(open, 1, 'out'), { seg: 1, field: 'c1' });
  assert.deepEqual(E.handleSlot(open, 2, 'in'), { seg: 1, field: 'c2' });
  assert.deepEqual(E.handleSlot(open, 2, 'out'), { dangling: 'tail' });
  const closed = { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] };
  assert.deepEqual(E.handleSlot(closed, 0, 'in'), { seg: 2, field: 'c2' }, 'the in-side of the start is the last segment');
  assert.deepEqual(E.handleSlot(closed, 2, 'out'), { seg: 2, field: 'c1' });
  assert.deepEqual(E.handleSlot(closed, 1, 'in'), { seg: 0, field: 'c2' });
  assert.equal(E.handleSlot({ closed: true, start: [0, 0], segs: [] }, 0, 'in'), null);
});

test('moveHandle: a smooth anchor stays smooth when linked (the other handle keeps its length), a corner moves one handle only', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 2], c2: [3, 1], p: [4, 0] }, { k: 'C', c1: [5, -1], c2: [7, -2], p: [8, 0] }] };
  assert.equal(P.isSmoothAnchor(sp, 1), true);
  const lenOut = dist(sp.segs[1].c1, sp.segs[0].p);
  const linked = E.moveHandle(frozen(sp), 1, 'in', [2, 3], true);
  assert.deepEqual(linked.segs[0].c2, [2, 3]);
  const out = linked.segs[1].c1;
  near(dist(out, [4, 0]), lenOut, 1e-12, 'the other handle keeps its length');
  // collinear and opposite: out - anchor is a negative multiple of in - anchor
  const cross = (out[0] - 4) * (3 - 0) - (out[1] - 0) * (2 - 4);
  near(cross, 0, 1e-12);
  assert.ok((out[0] - 4) * (2 - 4) + (out[1] - 0) * (3 - 0) < 0, 'pointing the opposite way');
  assert.equal(P.isSmoothAnchor(linked, 1), true);
  // not linked: only the one handle moves, the anchor is no longer smooth
  const loose = E.moveHandle(frozen(sp), 1, 'in', [2, 3], false);
  assert.deepEqual(loose.segs[1].c1, sp.segs[1].c1);
  assert.equal(P.isSmoothAnchor(loose, 1), false);
  // linked, but the anchor is a corner: only one handle moves
  const corner = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 2], c2: [3, 2], p: [4, 0] }, { k: 'C', c1: [5, 3], c2: [7, -2], p: [8, 0] }] };
  assert.equal(P.isSmoothAnchor(corner, 1), false);
  const c2 = E.moveHandle(frozen(corner), 1, 'out', [6, 6], true);
  assert.deepEqual(c2.segs[0].c2, corner.segs[0].c2);
  assert.deepEqual(c2.segs[1].c1, [6, 6]);
  // the dangling handles of the ends
  const ended = E.moveHandle(frozen(sp), 2, 'out', [9, 3], false);
  assert.deepEqual(ended.tail, [9, 3]);
  const gone = E.moveHandle({ ...clone(sp), head: [-1, -1] }, 0, 'in', [0, 0], false);
  assert.equal('head' in gone, false, 'a handle put back on its anchor is no handle');
});

test('insertAnchor: an arc becomes two arcs on the very same circle (angles add up), a cubic two cubics that trace the old curve, a line two collinear lines', () => {
  const rnd = prng(13);
  for (let k = 0; k < 60; k++) {
    const c = [rnd() * 20 - 10, rnd() * 20 - 10];
    const rad = 1 + rnd() * 9;
    const a0 = rnd() * 6 - 3;
    const sweep = (rnd() < 0.5 ? -1 : 1) * (0.2 + rnd() * 5.5);
    const { p0, seg } = arcFromCircle(c, rad, a0, sweep);
    const t = 0.1 + rnd() * 0.8;
    const out = E.insertAnchor(frozen({ closed: false, start: p0, segs: [seg] }), 0, t);
    assert.deepEqual(out.segs.map((g) => g.k), ['A', 'A']);
    nearPt(out.segs[0].p, circlePoint(c, rad, a0, sweep, t), 1e-9, 'the new anchor is on the circle at the same fraction of the sweep');
    const first = arcInfo(p0, out.segs[0].p, out.segs[0].b);
    const second = arcInfo(out.segs[0].p, out.segs[1].p, out.segs[1].b);
    for (const half of [first, second]) {
      nearPt(half.c, c, 1e-7, 'same centre');
      near(half.r, rad, 1e-7, 'same radius');
    }
    near(first.sweep + second.sweep, sweep, 1e-9);
    near(first.sweep, sweep * t, 1e-9);
  }
  const cubic = { k: 'C', c1: [2, 4], c2: [6, -3], p: [9, 1] };
  const cut = E.insertAnchor(frozen({ closed: false, start: [0, 0], segs: [cubic] }), 0, 0.37);
  for (let j = 0; j <= 10; j++) {
    const u = j / 10;
    nearPt(S.segPoint([0, 0], cut.segs[0], u), S.segPoint([0, 0], cubic, 0.37 * u), 1e-12);
    nearPt(S.segPoint(cut.segs[0].p, cut.segs[1], u), S.segPoint([0, 0], cubic, 0.37 + 0.63 * u), 1e-12);
  }
  const line = E.insertAnchor(frozen({ closed: false, start: [0, 0], segs: [{ k: 'L', p: [10, 5] }] }), 0, 0.2);
  assert.deepEqual(line.segs, [{ k: 'L', p: [2, 1] }, { k: 'L', p: [10, 5] }]);
  // a closed subpath keeps its closing point when the last segment is split
  const sq = E.insertAnchor(frozen({ closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] }), 2, 0.5);
  assert.deepEqual(sq.segs.map((g) => g.p), [[4, 0], [4, 4], [2, 2], [0, 0]]);
});

test('splitSubpath: a closed subpath gives one open one starting and ending at the cut; an open one two; the ends of an open one are no cut', () => {
  const sq = { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 4] }, { k: 'L', p: [0, 0] }] };
  const c1 = E.splitSubpath(frozen(sq), 1, 0.5);
  assert.equal(c1.parts.length, 1);
  assert.deepEqual(c1.parts[0].start, [4, 2]);
  assert.deepEqual(c1.parts[0].segs.at(-1).p, [4, 2]);
  assert.equal(c1.parts[0].closed, false);
  assert.equal(c1.parts[0].segs.length, 5);
  assert.deepEqual(c1.ends, [[0, 0], [0, 5]]);
  // on an anchor: no new anchor
  const c2 = E.splitSubpath(frozen(sq), 1, 0);
  assert.equal(c2.parts[0].segs.length, 4);
  assert.deepEqual(c2.parts[0].start, [4, 0]);
  const c3 = E.splitSubpath(frozen(sq), 1, 1);
  assert.deepEqual(c3.parts[0].start, [4, 4], 't = 1 of a segment is the next anchor');
  const wrap = E.splitSubpath(frozen(sq), 3, 1);
  assert.deepEqual(wrap.parts[0].start, [0, 0], 'the end of the closing segment is the start anchor');
  // open
  const open = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [8, 4] }], head: [-1, 0], tail: [9, 5] };
  const o = E.splitSubpath(frozen(open), 1, 0.5);
  assert.equal(o.parts.length, 2);
  assert.deepEqual(o.parts[0], { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 2] }], head: [-1, 0] });
  assert.deepEqual(o.parts[1], { closed: false, start: [4, 2], segs: [{ k: 'L', p: [4, 4] }, { k: 'L', p: [8, 4] }], tail: [9, 5] });
  assert.deepEqual(o.ends, [[0, 2], [1, 0]]);
  assert.equal(E.splitSubpath(frozen(open), 0, 0), null);
  assert.equal(E.splitSubpath(frozen(open), 2, 1), null);
  assert.equal(E.splitSubpath(frozen(open), 0, 1).parts.length, 2, 'cutting on an inner anchor is fine');
});

test('deleteAnchors: the remaining anchors stay exactly where they were, the count drops by what was deleted, nothing is left under two anchors', () => {
  const rnd = prng(14);
  const int = (n) => Math.floor(rnd() * n);
  let checked = 0;
  for (let k = 0; k < 400; k++) {
    const sp = randomSub(rnd, { anchors: 3 + int(5) });
    const n = P.anchorCount(sp);
    const del = new Set();
    for (let j = 1 + int(n - 1); j > 0; j--) del.add(int(n));
    const keep = [...Array(n).keys()].filter((a) => !del.has(a));
    const out = E.deleteAnchors(frozen(sp), [...del]);
    if (keep.length < 2) {
      assert.equal(out, null, 'fewer than two anchors left: nothing');
      continue;
    }
    assert.equal(P.anchorCount(out), keep.length);
    assert.equal(out.closed, sp.closed);
    keep.forEach((a, j) => assert.deepEqual(P.anchorPoint(out, j), P.anchorPoint(sp, a), `anchor ${a} stays put`));
    if (sp.closed) assert.deepEqual(out.segs.at(-1).p, out.start);
    else {
      assert.equal('head' in out, keep[0] === 0 && !!sp.head, 'the head belongs to the first anchor');
      assert.equal('tail' in out, keep.at(-1) === P.anchorCount(sp) - 1 && !!sp.tail, 'the tail belongs to the last anchor');
    }
    assert.deepEqual(subpathProblems(out), []);
    // anchors that were not touched keep the segments between them as they were
    for (let j = 0; j + 1 < keep.length; j++) {
      if (keep[j + 1] === keep[j] + 1 && !(sp.closed && keep[j + 1] === 0)) assert.deepEqual(out.segs[j], sp.segs[keep[j]], 'an untouched segment is the same');
    }
    checked++;
  }
  assert.ok(checked > 250);
  const tri = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }] };
  assert.deepEqual(E.deleteAnchors(frozen(tri), []), tri, 'deleting nothing is a copy');
});

test('deleteAnchors: lines give a line, arcs on one circle ONE arc with the summed sweep, anything else one cubic that keeps the end tangents', () => {
  // a polygon: the polygon through the remaining corners
  const poly = { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [6, 3] }, { k: 'L', p: [4, 6] }, { k: 'L', p: [0, 6] }, { k: 'L', p: [0, 0] }] };
  const p2 = E.deleteAnchors(frozen(poly), [1, 3]);
  assert.deepEqual(p2, { closed: true, start: [0, 0], segs: [{ k: 'L', p: [6, 3] }, { k: 'L', p: [0, 6] }, { k: 'L', p: [0, 0] }] });
  // pieces of a circle: delete every other anchor of eight arcs -> four arcs, all on the circle, sweeps add up
  const c = [3, -2];
  const rad = 7;
  const segs = [];
  let prev = [c[0] + rad, c[1]];
  const start = prev;
  for (let i = 1; i <= 8; i++) {
    const a1 = (i * Math.PI) / 4;
    const p = i === 8 ? start : [c[0] + rad * Math.cos(a1), c[1] + rad * Math.sin(a1)];
    segs.push({ k: 'A', p, b: Math.tan(Math.PI / 16) });
    prev = p;
  }
  const circle8 = { closed: true, start, segs };
  const half = E.deleteAnchors(frozen(circle8), [1, 3, 5, 7]);
  assert.deepEqual(half.segs.map((g) => g.k), ['A', 'A', 'A', 'A']);
  let p0 = half.start;
  for (const g of half.segs) {
    const info = arcInfo(p0, g.p, g.b);
    nearPt(info.c, c, 1e-9);
    near(info.r, rad, 1e-9);
    near(info.sweep, Math.PI / 2, 1e-9);
    p0 = g.p;
  }
  const most = E.deleteAnchors(frozen(circle8), [1, 2, 3, 5, 6, 7]);
  assert.equal(most.segs.length, 2);
  assert.deepEqual(most.segs.map((g) => g.k), ['A', 'A']);
  near(arcInfo(most.start, most.segs[0].p, most.segs[0].b).sweep, Math.PI, 1e-9, 'a half circle from the run of four arcs');
  near(arcInfo(most.segs[0].p, most.segs[1].p, most.segs[1].b).sweep, Math.PI, 1e-9, 'and the other half');
  // opposite bulges on different circles: no circle through it all, so one cubic with the old tangent at each end
  const s2 = { closed: false, start: [0, 0], segs: [{ k: 'A', p: [4, 2], b: 0.4 }, { k: 'A', p: [8, 0], b: -0.4 }] };
  const merged = E.deleteAnchors(frozen(s2), [1]);
  assert.equal(merged.segs.length, 1);
  assert.equal(merged.segs[0].k, 'C');
  assert.deepEqual(merged.segs[0].p, [8, 0]);
  const t0 = S.segTangentDir([0, 0], s2.segs[0], 0);
  const h0 = [merged.segs[0].c1[0], merged.segs[0].c1[1]];
  near(h0[0] * t0[1] - h0[1] * t0[0], 0, 1e-9, 'leaves along the old tangent');
  assert.ok(h0[0] * t0[0] + h0[1] * t0[1] > 0, 'and forwards');
  const t1 = S.segTangentDir([4, 2], s2.segs[1], 1);
  const h1 = [merged.segs[0].p[0] - merged.segs[0].c2[0], merged.segs[0].p[1] - merged.segs[0].c2[1]];
  near(h1[0] * t1[1] - h1[1] * t1[0], 0, 1e-9, 'arrives along the old tangent');
  assert.ok(h1[0] * t1[0] + h1[1] * t1[1] > 0);
});

test('closeOpen: an end on the start merges onto it, otherwise a line or (with handles) a curve closes the gap; too short gives null', () => {
  const open = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }] };
  assert.deepEqual(E.closeOpen(frozen(open)), { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] });
  const near0 = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0.0004, 0] }] };
  const gapped = E.closeOpen(frozen(near0)); // with the default tolerance (1e-9) a gap of 0.0004 is a gap
  assert.equal(gapped.segs.length, 4);
  assert.deepEqual(gapped.segs[3], { k: 'L', p: [0, 0] });
  assert.deepEqual(E.closeOpen(frozen(near0), { tol: 0.001 }), { closed: true, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }, { k: 'L', p: [0, 0] }] }, 'merged within the tolerance');
  // handles: the tail and the head (or inH) make the closing segment a cubic
  const withHandles = { ...open, head: [-1, 1], tail: [5, 5] };
  assert.deepEqual(E.closeOpen(frozen(withHandles)).segs[2], { k: 'C', c1: [5, 5], c2: [-1, 1], p: [0, 0] });
  assert.deepEqual(E.closeOpen(frozen(withHandles), { inH: [1, 1] }).segs[2], { k: 'C', c1: [5, 5], c2: [1, 1], p: [0, 0] }, 'inH wins over the head');
  const tailOnly = E.closeOpen(frozen({ ...open, tail: [5, 5] })).segs[2];
  assert.deepEqual(tailOnly, { k: 'C', c1: [5, 5], c2: [0, 0], p: [0, 0] }, 'a missing in-handle is retracted onto the start');
  assert.equal('tail' in E.closeOpen(frozen(withHandles)) || 'head' in E.closeOpen(frozen(withHandles)), false, 'the handles are used up');
  // too short
  assert.equal(E.closeOpen({ closed: false, start: [0, 0], segs: [] }), null);
  assert.equal(E.closeOpen({ closed: true, start: [0, 0], segs: [{ k: 'L', p: [1, 0] }, { k: 'L', p: [0, 0] }] }), null, 'already closed');
  assert.equal(E.closeOpen({ closed: false, start: [0, 0], segs: [{ k: 'L', p: [0, 0] }] }), null, 'one segment that starts and ends on the same point');
  const loop = E.closeOpen({ closed: false, start: [0, 0], segs: [{ k: 'C', c1: [3, 3], c2: [-3, 3], p: [0, 0] }] });
  assert.equal(loop.closed, true, 'a single cubic loop closes');
  assert.deepEqual(loop.segs[0].p, [0, 0]);
});

test('joinOpen: A then B; a gap within the tolerance merges the two ends, a bigger one gets a line or a curve; handles are used up', () => {
  const A = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }], head: [-1, -1] };
  const B = { closed: false, start: [4.0005, 0], segs: [{ k: 'L', p: [4, 4] }], tail: [5, 5] };
  const merged = E.joinOpen(frozen(A), frozen(B), 0.001);
  assert.deepEqual(merged, { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4, 4] }], head: [-1, -1], tail: [5, 5] });
  const gap = E.joinOpen(frozen(A), frozen(B), 0.0001);
  assert.deepEqual(gap.segs, [{ k: 'L', p: [4, 0] }, { k: 'L', p: [4.0005, 0] }, { k: 'L', p: [4, 4] }]);
  const withTail = E.joinOpen(frozen({ ...A, tail: [6, 0] }), frozen({ closed: false, start: [8, 0], segs: [{ k: 'L', p: [8, 4] }], head: [7, 2] }));
  assert.deepEqual(withTail.segs[1], { k: 'C', c1: [6, 0], c2: [7, 2], p: [8, 0] });
  assert.equal('tail' in withTail, false);
  assert.equal('head' in withTail, true, 'A\'s head stays the head of the whole');
  const half = E.joinOpen(frozen({ ...A, tail: [6, 0] }), frozen({ closed: false, start: [8, 0], segs: [{ k: 'L', p: [8, 4] }] }));
  assert.deepEqual(half.segs[1], { k: 'C', c1: [6, 0], c2: [8, 0], p: [8, 0] }, 'a missing handle sits on its anchor');
});

test('convertAnchor: corner retracts the handles; smooth puts them opposite each other, along the bisector rule or on the dragged outH', () => {
  const sp = { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 2], c2: [3, 3], p: [4, 0] }, { k: 'C', c1: [5, -3], c2: [7, -2], p: [8, 0] }] };
  const corner = E.convertAnchor(frozen(sp), 1, 'corner');
  assert.equal(corner.a, 1);
  assert.deepEqual(corner.sp.segs[0].c2, [4, 0]);
  assert.deepEqual(corner.sp.segs[1].c1, [4, 0]);
  assert.deepEqual(corner.sp.segs[0].c1, [1, 2], 'handles of other anchors stay');
  const dragged = E.convertAnchor(frozen(corner.sp), 1, 'smooth', [6, 2]);
  assert.deepEqual(dragged.sp.segs[1].c1, [6, 2]);
  assert.deepEqual(dragged.sp.segs[0].c2, [2, -2], 'the in-handle is the mirror image');
  assert.equal(P.isSmoothAnchor(dragged.sp, 1), true);
  // no outH: along the line between the neighbours' directions, a third of the way to each
  const bend = { closed: false, start: [-4, 2], segs: [{ k: 'L', p: [0, 0] }, { k: 'L', p: [3, 1] }] };
  const sm = E.convertAnchor(frozen(bend), 1, 'smooth');
  const u1 = [-4 / Math.hypot(4, 2), 2 / Math.hypot(4, 2)];
  const u2 = [3 / Math.hypot(3, 1), 1 / Math.hypot(3, 1)];
  const tx = u2[0] - u1[0];
  const ty = u2[1] - u1[1];
  const tl = Math.hypot(tx, ty);
  const lo = Math.hypot(3, 1) / 3;
  const li = Math.hypot(4, 2) / 3;
  assert.deepEqual(sm.sp.segs.map((g) => g.k), ['C', 'C'], 'the lines became cubics');
  nearPt(sm.sp.segs[1].c1, [(tx / tl) * lo, (ty / tl) * lo], 1e-12);
  nearPt(sm.sp.segs[0].c2, [-(tx / tl) * li, -(ty / tl) * li], 1e-12);
  assert.equal(P.isSmoothAnchor(sm.sp, 1), true);
  // the ends of an open path need a drag
  assert.equal(E.convertAnchor(frozen(bend), 0, 'smooth'), null);
  assert.equal(E.convertAnchor(frozen(bend), 2, 'smooth'), null);
  const end = E.convertAnchor(frozen(bend), 2, 'smooth', [5, 3]);
  assert.deepEqual(end.sp.tail, [5, 3]);
  assert.deepEqual(end.sp.segs[1].c2, [1, -1]);
  // an arc on the side of a smooth anchor turns into cubics: the anchor number follows
  const withArc = { closed: false, start: [0, 0], segs: [{ k: 'A', p: [4, 0], b: 1 }, { k: 'L', p: [8, 2] }] };
  const arcs = E.convertAnchor(frozen(withArc), 1, 'smooth');
  assert.ok(arcs.sp.segs.length > 2, 'a half circle became at least two cubics');
  assert.equal(arcs.a, arcs.sp.segs.length - 1, 'the anchor between the cubics and the last segment');
  nearPt(P.anchorPoint(arcs.sp, arcs.a), [4, 0], 1e-12);
});
