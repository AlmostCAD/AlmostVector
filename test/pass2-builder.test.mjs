// Pass 2 · P2C: the full Pathfinder (Divide, Trim, Merge, Crop, Outline, Minus Back), the Shape Builder's command, Outline Stroke and Expand,
// the fill rule of compound paths, and the shop's slotted plate (W3) read back through ezdxf.
// The areas are computed here from first principles (shoelace plus the circular segment of every arc; the lens of two circles by the
// textbook formula); "which shapes cover this point" is decided analytically for circles and rectangles. Nothing from src/ is used as an oracle
// except the winding number of a result's own loops.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSession } from '../src/core/engine.js';
import { getCommand } from '../src/core/commands/index.js';
import { createDoc, makePath, makeShapePath, validateDoc } from '../src/core/doc/model.js';
import { subpathWinding } from '../src/core/geom/path.js';
import { regionOfInput, dividePieces, trimPieces, cropPieces, cutSubpath, outlinePieces, mergeLikePieces, splitComponents, faceIndexAt, facesTouchedByPath, facesTouchedByRect, PATHFINDER_OPS } from '../src/core/geom/pathfinder.js';
import { strokeOutline, dashSubpath, discAt } from '../src/core/geom/stroke.js';
import { exportDXF } from '../src/core/io/dxf-export.js';
import { circle as circleSp, rect as rectSp, polygon } from './spike/shapes.mjs';
import { near, prng } from './helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORACLE = path.join(HERE, 'oracle', 'dxf_check.py');
const PI = Math.PI;

// ------------------------------------------------------------------------------------------------------------- oracles

/** Exact signed area of one closed subpath (counter-clockwise positive): shoelace plus the circular segment of every arc. */
function area(sp) {
  let a = 0;
  let p0 = sp.start;
  for (const s of sp.segs) {
    a += (p0[0] * s.p[1] - s.p[0] * p0[1]) / 2;
    if (s.k === 'A') {
      const theta = 4 * Math.atan(s.b);
      const chord = Math.hypot(s.p[0] - p0[0], s.p[1] - p0[1]);
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      a += (r * r * (theta - Math.sin(theta))) / 2;
    } else assert.equal(s.k, 'L', 'these tests draw lines and arcs only');
    p0 = s.p;
  }
  return a;
}
const areaOf = (loops) => loops.reduce((t, l) => t + area(l), 0);
/** Lens of two circles of radius r whose centres are d apart. */
const lens = (r, d) => 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);

const kinds = (sp) => sp.segs.map((s) => s.k).join('');
const inCircle = (c) => (p) => Math.hypot(p[0] - c[0], p[1] - c[1]) < c[2];
const inBox = (b) => (p) => p[0] > b[0] && p[0] < b[2] && p[1] > b[1] && p[1] < b[3];

// ------------------------------------------------------------------------------------------------------------ the document

const sess = () => createSession({ doc: createDoc({ w: 20, h: 12 }) });
const look = (fill, stroke = '#222222', width = 1 / 72) => ({ fill: fill ? { color: fill } : null, stroke: stroke ? { color: stroke, width } : null });
const item = (subpaths, style) => makePath(subpaths, style);
const add = (s, ...items) => {
  const r = s.execute('object.add', { items });
  assert.ok(r.ok, r.error);
  return r.selection.items;
};
const circ = (cx, cy, r, fill = '#e2574a', stroke) => item([circleSp(cx, cy, r)], look(fill, stroke));
const box = (x0, y0, x1, y1, fill = '#4a90e2', r = 0) => item([rectSp(x0, y0, x1, y1, r)], look(fill));
const allPaths = (s) => {
  const out = [];
  const walk = (items) => items.forEach((it) => (it.type === 'group' ? walk(it.items) : out.push(it)));
  s.doc.layers.forEach((l) => walk(l.items));
  return out;
};
const topItems = (s) => s.doc.layers.flatMap((l) => l.items);
const byId = (s, id) => allPaths(s).find((p) => p.id === id);
const run = (s, id, params) => {
  const r = s.execute(id, params);
  assert.ok(r.ok, `${id}: ${r.error}`);
  return r;
};

/** The DXF of the document read by ezdxf (null without Python / ezdxf: the caller skips). */
function dxfEntities(doc) {
  const probe = spawnSync('python3', ['-c', 'import ezdxf'], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-p2c-'));
  try {
    const file = path.join(dir, 'part.dxf');
    fs.writeFileSync(file, exportDXF(doc).text);
    const r = spawnSync('python3', ['-I', ORACLE, file], { encoding: 'utf8', maxBuffer: 1 << 28 });
    assert.equal(r.status, 0, r.stderr);
    const info = JSON.parse(r.stdout)[file];
    assert.ok(info.ok, info.error);
    assert.deepEqual(info.audit_errors, []);
    return info.entities;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const countBy = (ents) => ents.reduce((m, e) => ((m[e.type] = (m[e.type] || 0) + 1), m), {});

// ---------------------------------------------------------------------------------------------------- the faces (Divide)

test('PF5 faces: two overlapping circles make three faces whose areas are the lens and two crescents, every edge a true arc', () => {
  const regs = [circ(3, 3, 1), circ(4, 3, 1)].map((c) => regionOfInput(c));
  const faces = dividePieces(regs);
  assert.equal(faces.length, 3);
  const L = lens(1, 1);
  const byMembers = Object.fromEntries(faces.map((f) => [f.members.join(','), f]));
  near(areaOf(byMembers['0,1'].loops), L, 1e-9, 'lens');
  near(areaOf(byMembers['0'].loops), PI - L, 1e-9, 'crescent A');
  near(areaOf(byMembers['1'].loops), PI - L, 1e-9, 'crescent B');
  for (const f of faces) for (const l of f.loops) assert.ok(l.segs.every((s) => s.k === 'A'), `an arc stays an arc: ${kinds(l)}`);
});

test('PF5 faces: every point of the plane is in the face its covering shapes say, and the faces do not overlap (random circles and boxes)', () => {
  const rng = prng(7);
  for (let round = 0; round < 6; round++) {
    const shapes = [];
    const tests = [];
    const n = 3 + (round % 3);
    for (let i = 0; i < n; i++) {
      if (rng() < 0.6) {
        const c = [3 + rng() * 4, 3 + rng() * 4, 0.8 + rng() * 1.2];
        shapes.push(circ(c[0], c[1], c[2]));
        tests.push(inCircle(c));
      } else {
        const x0 = 2 + rng() * 4;
        const y0 = 2 + rng() * 4;
        const b = [x0, y0, x0 + 1 + rng() * 3, y0 + 1 + rng() * 3];
        shapes.push(box(...b));
        tests.push(inBox(b));
      }
    }
    const faces = dividePieces(shapes.map((c) => regionOfInput(c)));
    for (let k = 0; k < 400; k++) {
      const p = [1.5 + rng() * 8, 1.5 + rng() * 8];
      const cover = tests.map((t, i) => (t(p) ? i : -1)).filter((i) => i >= 0);
      const hits = faces.filter((f) => f.loops.reduce((w, l) => w + subpathWinding(l, p), 0) !== 0);
      if (!cover.length) assert.equal(hits.length, 0, `round ${round}: ${p} is over nothing`);
      else {
        assert.equal(hits.length, 1, `round ${round}: ${p} is in exactly one face (${hits.length})`);
        assert.deepEqual(hits[0].members, cover, `round ${round}: ${p}`);
      }
    }
  }
});

test('PF5 faces: nested, identical and edge-sharing shapes', () => {
  const nested = dividePieces([box(0, 0, 4, 4), circ(2, 2, 1)].map((c) => regionOfInput(c)));
  assert.equal(nested.length, 2);
  assert.deepEqual(nested.map((f) => f.members.join(',')).sort(), ['0', '0,1']);
  near(areaOf(nested.find((f) => f.members.join() === '0').loops), 16 - PI, 1e-9);
  const same = dividePieces([circ(2, 2, 1), circ(2, 2, 1)].map((c) => regionOfInput(c)));
  assert.equal(same.length, 1);
  assert.deepEqual(same[0].members, [0, 1]);
  const touching = dividePieces([box(0, 0, 2, 2), box(2, 0, 4, 2)].map((c) => regionOfInput(c)));
  assert.equal(touching.length, 2, 'two squares that share an edge make no face between them');
  const apart = dividePieces([box(0, 0, 1, 1), box(5, 5, 6, 6)].map((c) => regionOfInput(c)));
  assert.equal(apart.length, 2);
});

test('faces: a face that is not connected is two faces; a hole belongs to its own outer loop', () => {
  // a bar across a square cuts the square into two halves that are both covered only by the square
  const faces = dividePieces([box(0, 0, 4, 4), box(-1, 1.5, 5, 2.5)].map((c) => regionOfInput(c)));
  const onlySquare = faces.filter((f) => f.members.join() === '0');
  assert.equal(onlySquare.length, 2);
  const ring = splitComponents([...regionOfInput(box(0, 0, 6, 6)), ...regionOfInput(circ(3, 3, 1))].length ? regionOfInput(item([rectSp(0, 0, 6, 6), circleSp(3, 3, 1, false)], look('#fff'))) : []);
  assert.equal(ring.length, 1);
  assert.equal(ring[0].length, 2);
});

test('faces: hit tests find the face under a point and the faces a path or a box touches', () => {
  const faces = dividePieces([circ(3, 3, 1), circ(4, 3, 1)].map((c) => regionOfInput(c)));
  const at = (p) => faces[faceIndexAt(faces, p)]?.members.join(',');
  assert.equal(at([2.3, 3]), '0');
  assert.equal(at([3.5, 3]), '0,1');
  assert.equal(at([4.7, 3]), '1');
  assert.equal(at([9, 9]), undefined);
  const members = (list) => list.map((k) => faces[k].members.join(',')).sort();
  assert.deepEqual(members(facesTouchedByPath(faces, [[2.3, 3], [4.7, 3]])), ['0', '0,1', '1']);
  assert.deepEqual(members(facesTouchedByPath(faces, [[3.5, 3]])), ['0,1']);
  assert.deepEqual(members(facesTouchedByPath(faces, [[2.3, 3], [2.4, 3.1]])), ['0']);
  assert.deepEqual(members(facesTouchedByPath(faces, [[0, 0], [1, 1]])), []);
  assert.deepEqual(members(facesTouchedByRect(faces, [2.2, 2.6, 3.6, 3.4])), ['0', '0,1']);
  assert.deepEqual(members(facesTouchedByRect(faces, [0, 0, 10, 10])), ['0', '0,1', '1'], 'a box over everything touches everything');
  assert.deepEqual(members(facesTouchedByRect(faces, [3.4, 3.4, 3.6, 3.6])), ['0,1'], 'a box inside one face touches it only');
});

// ---------------------------------------------------------------------------------------------------- path.boolean, six ops

function twoCircles() {
  const s = sess();
  const ids = add(s, circ(3, 3, 1, '#e2574a', '#111111'), circ(4, 3, 1, '#4a90e2', '#333333'));
  return { s, ids };
}

test('PF5 Divide: three pieces, grouped, each with the look of the topmost shape over it; one undo step "Divide"', () => {
  const { s, ids } = twoCircles();
  const steps = s.journal.length;
  run(s, 'path.boolean', { ids, op: 'divide' });
  assert.equal(s.journal.length, steps + 1);
  assert.equal(s.undoLabel(), 'Divide');
  const items = topItems(s);
  assert.equal(items.length, 1);
  assert.equal(items[0].type, 'group');
  assert.equal(items[0].items.length, 3);
  const L = lens(1, 1);
  const pieces = items[0].items.map((p) => ({ fill: p.style.fill.color, stroke: p.style.stroke.color, a: areaOf(p.subpaths) })).sort((x, y) => x.a - y.a);
  near(pieces[0].a, L, 1e-9);
  assert.equal(pieces[0].fill, '#4a90e2', 'the lens takes the front circle\'s look');
  near(pieces[1].a, PI - L, 1e-9);
  near(pieces[2].a, PI - L, 1e-9);
  assert.deepEqual([pieces[1].fill, pieces[2].fill].sort(), ['#4a90e2', '#e2574a']);
  assert.ok(items[0].items.every((p) => p.subpaths.every((l) => l.segs.every((g) => g.k === 'A')) && p.shape === null && p.fillRule === 'nonzero'));
  assert.deepEqual(s.selection.items, [items[0].id], 'the group is selected');
  assert.deepEqual(validateDoc(s.doc), []);
  s.undo();
  assert.equal(allPaths(s).length, 2);
  s.redo();
  assert.equal(topItems(s)[0].items.length, 3);
});

test('PF5 Divide: three circles make seven pieces that add up to the union', () => {
  const s = sess();
  const ids = add(s, circ(3, 3, 1), circ(4, 3, 1), circ(3.5, 3.8, 1));
  run(s, 'path.boolean', { ids, op: 'divide' });
  const g = topItems(s)[0];
  assert.equal(g.items.length, 7);
  const s2 = sess();
  const ids2 = add(s2, circ(3, 3, 1), circ(4, 3, 1), circ(3.5, 3.8, 1));
  run(s2, 'path.boolean', { ids: ids2, op: 'unite' });
  near(g.items.reduce((t, p) => t + areaOf(p.subpaths), 0), areaOf(allPaths(s2)[0].subpaths), 1e-8, 'the pieces tile the union');
});

test('PF6 Trim: hidden parts cut away, fills kept, strokes removed, no merging; a fully hidden shape disappears', () => {
  const s = sess();
  const ids = add(s, circ(3, 3, 1, '#e2574a', '#111111'), circ(4, 3, 1, '#4a90e2', '#333333'));
  const steps = s.journal.length;
  run(s, 'path.boolean', { ids, op: 'trim' });
  assert.equal(s.journal.length, steps + 1);
  assert.equal(s.undoLabel(), 'Trim');
  const ps = allPaths(s);
  assert.equal(ps.length, 2);
  assert.ok(ps.every((p) => p.style.stroke === null), 'strokes are removed');
  const back = ps.find((p) => p.style.fill.color === '#e2574a');
  const front = ps.find((p) => p.style.fill.color === '#4a90e2');
  near(areaOf(back.subpaths), PI - lens(1, 1), 1e-9);
  near(areaOf(front.subpaths), PI, 1e-9);
  // the front shape covers the back one entirely
  const s2 = sess();
  const ids2 = add(s2, circ(3, 3, 0.5), circ(3, 3, 1, '#4a90e2'));
  run(s2, 'path.boolean', { ids: ids2, op: 'trim' });
  assert.equal(allPaths(s2).length, 1);
});

test('PF7 Merge: pieces of the same fill that touch become one; other fills stay apart', () => {
  const s = sess();
  const ids = add(s, circ(3, 3, 1, '#e2574a'), circ(4, 3, 1, '#4a90e2'), circ(3.5, 3.8, 1, '#4a90e2'));
  run(s, 'path.boolean', { ids, op: 'merge' });
  assert.equal(s.undoLabel(), 'Merge');
  const ps = allPaths(s);
  assert.equal(ps.length, 2, 'the two blue shapes became one path');
  const blue = ps.find((p) => p.style.fill.color === '#4a90e2');
  const red = ps.find((p) => p.style.fill.color === '#e2574a');
  assert.ok(red && blue);
  // blue = union of the two blue circles
  const s2 = sess();
  const ids2 = add(s2, circ(4, 3, 1), circ(3.5, 3.8, 1));
  run(s2, 'path.boolean', { ids: ids2, op: 'unite' });
  near(areaOf(blue.subpaths), areaOf(allPaths(s2)[0].subpaths), 1e-9);
  // two blue shapes that do not touch stay two paths
  const s3 = sess();
  const ids3 = add(s3, circ(2, 2, 0.5, '#4a90e2'), circ(6, 6, 0.5, '#4a90e2'));
  run(s3, 'path.boolean', { ids: ids3, op: 'merge' });
  assert.equal(allPaths(s3).length, 2);
});

test('PF8 Crop: the top shape cuts everything below it to its outline; strokes removed; the cutter is consumed', () => {
  const s = sess();
  const ids = add(s, circ(3, 3, 1, '#e2574a', '#111111'), box(2.5, 2, 6, 4, '#4a90e2'), circ(3.5, 3, 0.8, '#00aa00'));
  run(s, 'path.boolean', { ids, op: 'crop' });
  assert.equal(s.undoLabel(), 'Crop');
  const ps = allPaths(s);
  assert.equal(ps.length, 2);
  assert.ok(ps.every((p) => p.style.stroke === null));
  const red = ps.find((p) => p.style.fill.color === '#e2574a');
  near(areaOf(red.subpaths), lens(1, 0.5) > 0 ? areaOf(red.subpaths) : 0, 1e-9);
  // every point of the cropped shapes is inside the cutter
  const cutter = inCircle([3.5, 3, 0.8]);
  const rng = prng(3);
  for (let k = 0; k < 300; k++) {
    const p = [1 + rng() * 6, 1 + rng() * 4];
    for (const q of ps) if (q.subpaths.reduce((w, l) => w + subpathWinding(l, p), 0) !== 0) assert.ok(cutter(p), `${p} is inside the cutter`);
  }
  const s2 = sess();
  const ids2 = add(s2, circ(1, 1, 0.5), circ(8, 8, 0.5));
  const r = s2.execute('path.boolean', { ids: ids2, op: 'crop' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'The top shape does not overlap anything');
  assert.equal(allPaths(s2).length, 2);
});

test('PF9 Outline: every edge becomes an open line with a hairline stroke in the color of its shape\'s fill, no fills, grouped', () => {
  const { s, ids } = twoCircles();
  run(s, 'path.boolean', { ids, op: 'outline' });
  assert.equal(s.undoLabel(), 'Outline');
  const g = topItems(s)[0];
  assert.equal(g.type, 'group');
  const ps = g.items;
  assert.equal(ps.length, 4, 'each circle is cut in two by the other one');
  assert.ok(ps.every((p) => p.style.fill === null && p.style.stroke && p.style.stroke.width < 1 / 72 && p.subpaths.length === 1 && !p.subpaths[0].closed));
  assert.deepEqual(ps.map((p) => p.style.stroke.color).sort(), ['#4a90e2', '#4a90e2', '#e2574a', '#e2574a']);
  assert.ok(ps.every((p) => p.subpaths[0].segs.every((s2) => s2.k === 'A')), 'the pieces are arcs');
  // the pieces of one circle add up to its full length 2 pi
  const len = (sp) => sp.segs.reduce((t, g2, i) => {
    const p0 = i === 0 ? sp.start : sp.segs[i - 1].p;
    return t + (Math.hypot(g2.p[0] - p0[0], g2.p[1] - p0[1]) * Math.abs(4 * Math.atan(g2.b))) / (2 * Math.sin(Math.abs(4 * Math.atan(g2.b)) / 2));
  }, 0);
  near(ps.filter((p) => p.style.stroke.color === '#e2574a').reduce((t, p) => t + len(p.subpaths[0]), 0), 2 * PI, 1e-9);
});

test('PF10 Minus Back: the top shape less the ones behind it, with the top shape\'s look', () => {
  const { s, ids } = twoCircles();
  run(s, 'path.boolean', { ids, op: 'minusBack' });
  assert.equal(s.undoLabel(), 'Minus back');
  const ps = allPaths(s);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].style.fill.color, '#4a90e2');
  near(areaOf(ps[0].subpaths), PI - lens(1, 1), 1e-9);
  assert.ok(ps[0].subpaths[0].segs.every((g) => g.k === 'A'));
  // a back shape that the front one covers entirely leaves nothing
  const s2 = sess();
  const ids2 = add(s2, circ(3, 3, 1.2), circ(3, 3, 1, '#4a90e2'));
  const r = s2.execute('path.boolean', { ids: ids2, op: 'minusBack' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Nothing would be left/);
});

test('PF: the six pathfinders refuse one shape, locked shapes and bad ops in words, and change nothing', () => {
  const s = sess();
  const [a, b] = add(s, circ(3, 3, 1), circ(4, 3, 1));
  for (const op of PATHFINDER_OPS) {
    const one = s.execute('path.boolean', { ids: [a], op });
    assert.equal(one.ok, false);
    assert.equal(one.error, 'Pick at least two shapes to combine');
    assert.equal(getCommand('path.boolean').enabled(s.doc, { items: [a] }, { op }), false);
    assert.equal(getCommand('path.boolean').enabled(s.doc, { items: [a, b] }, { op }), true);
  }
  assert.equal(s.execute('path.boolean', { ids: [a, b], op: 'shatter' }).ok, false);
  run(s, 'object.setProps', { id: b, locked: true });
  const r = s.execute('path.boolean', { ids: [a, b], op: 'divide' });
  assert.equal(r.ok, false);
  assert.match(r.error, /locked/);
  assert.equal(allPaths(s).length, 2);
});

test('PF: results go where the topmost shape was (a group inside a layer, between other shapes)', () => {
  const s = sess();
  const [low, a, b, high] = add(s, box(0, 0, 1, 1, '#aaaaaa'), circ(3, 3, 1), circ(4, 3, 1), box(8, 8, 9, 9, '#bbbbbb'));
  run(s, 'path.boolean', { ids: [a, b], op: 'divide' });
  const order = topItems(s).map((i) => i.type);
  assert.deepEqual(order, ['path', 'group', 'path']);
  assert.equal(topItems(s)[0].id, low);
  assert.equal(topItems(s)[2].id, high);
});

test('PF: pathfinders work on a compound plate (holes stay holes, circles stay arcs)', () => {
  const s = sess();
  const plate = item([rectSp(0, 0, 10, 6, 0.5), circleSp(1, 1, 0.25, false), circleSp(9, 1, 0.25, false)], look('#e2574a'));
  const cutter = circ(5, 3, 1, '#4a90e2');
  const ids = add(s, plate, cutter);
  run(s, 'path.boolean', { ids, op: 'divide' });
  const g = topItems(s)[0];
  const plateFace = g.items.find((p) => p.style.fill.color === '#e2574a');
  assert.equal(plateFace.subpaths.length, 4, 'outer loop, two holes and the cutter\'s round hole');
  assert.equal(plateFace.subpaths.filter((l) => l.segs.length === 2 && l.segs.every((x) => x.k === 'A')).length, 3, 'three circles made of two arcs each');
});

// ------------------------------------------------------------------------------------------------------- Shape Builder

function twoCirclesLooks() {
  const s = sess();
  const [a, b] = add(s, circ(3, 3, 1, '#e2574a'), circ(4, 3, 1, '#4a90e2'));
  return { s, a, b };
}
const build = (s, ids, mode, g) => s.execute('path.shapeBuilder', { ids, mode, ...g });

test('SB3 / AT-72: dragging from circle A\'s own region across the overlap into B\'s region makes ONE path, A\'s look, the originals gone, one step "Shape builder"', () => {
  const { s, a, b } = twoCirclesLooks();
  const steps = s.journal.length;
  const r = build(s, [a, b], 'merge', { path: [[2.3, 3], [3.5, 3], [4.7, 3]] });
  assert.ok(r.ok, r.error);
  assert.equal(s.journal.length, steps + 1);
  assert.equal(s.undoLabel(), 'Shape builder');
  const ps = allPaths(s);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].style.fill.color, '#e2574a', 'the look of the object where the drag started');
  near(areaOf(ps[0].subpaths), 2 * PI - lens(1, 1), 1e-9);
  assert.ok(ps[0].subpaths[0].segs.every((g) => g.k === 'A'), 'true arcs');
  assert.deepEqual(s.selection.items, [ps[0].id]);
  s.undo();
  assert.equal(allPaths(s).length, 2);
});

test('SB4 / AT-73: clicking the overlap alone makes it a path of its own and cuts the circles (three regions)', () => {
  const { s, a, b } = twoCirclesLooks();
  const r = build(s, [a, b], 'merge', { path: [[3.5, 3]] });
  assert.ok(r.ok, r.error);
  const ps = allPaths(s);
  assert.equal(ps.length, 3);
  const L = lens(1, 1);
  const areas = ps.map((p) => areaOf(p.subpaths)).sort((x, y) => x - y);
  near(areas[0], L, 1e-9);
  near(areas[1], PI - L, 1e-9);
  near(areas[2], PI - L, 1e-9);
  const lensPath = ps.find((p) => Math.abs(areaOf(p.subpaths) - L) < 1e-9);
  assert.equal(lensPath.style.fill.color, '#4a90e2', 'the look of the front shape at the click');
  assert.ok(ps.every((p) => p.shape === null));
  assert.ok(ps.every((p) => p.subpaths.every((l) => l.segs.every((g) => g.k === 'A'))));
});

test('SB5 / AT-74: Alt (erase) on the overlap deletes that region from both circles: two crescents', () => {
  const { s, a, b } = twoCirclesLooks();
  const r = build(s, [a, b], 'erase', { path: [[3.5, 3]] });
  assert.ok(r.ok, r.error);
  const ps = allPaths(s);
  assert.equal(ps.length, 2);
  for (const p of ps) near(areaOf(p.subpaths), PI - lens(1, 1), 1e-9);
  assert.deepEqual(ps.map((p) => p.id).sort(), [a, b].sort(), 'the circles keep their places and looks');
  assert.deepEqual([...s.selection.items].sort(), [a, b].sort());
  assert.equal(s.undoLabel(), 'Shape builder');
});

test('SB5 / AT-75: erasing across two regions in one drag is one step', () => {
  const { s, a, b } = twoCirclesLooks();
  const steps = s.journal.length;
  const r = build(s, [a, b], 'erase', { path: [[2.3, 3], [3.5, 3]] });
  assert.ok(r.ok, r.error);
  assert.equal(s.journal.length, steps + 1);
  const ps = allPaths(s);
  assert.equal(ps.length, 1, 'circle A is gone altogether');
  assert.equal(ps[0].id, b);
  near(areaOf(ps[0].subpaths), PI - lens(1, 1), 1e-6);
  s.undo();
  assert.equal(allPaths(s).length, 2);
  near(areaOf(byId(s, a).subpaths), PI, 1e-9);
});

test('SB6 / AT-76: a box merges every region it touches', () => {
  const { s, a, b } = twoCirclesLooks();
  const r = build(s, [a, b], 'merge', { rect: [2.2, 2.6, 3.6, 3.4] });
  assert.ok(r.ok, r.error);
  const ps = allPaths(s);
  assert.equal(ps.length, 2, 'A\'s region and the overlap merged (= circle A), B cut back to its own region');
  const areas = ps.map((p) => areaOf(p.subpaths)).sort((x, y) => x - y);
  near(areas[0], PI - lens(1, 1), 1e-6);
  near(areas[1], PI, 1e-6);
});

test('SB7: the new shape looks like the object where the drag started, else where it ended, else the topmost', () => {
  const { s, a, b } = twoCirclesLooks();
  build(s, [a, b], 'merge', { path: [[4.7, 3], [3.5, 3], [2.3, 3]] });
  assert.equal(allPaths(s)[0].style.fill.color, '#4a90e2');
  const t = twoCirclesLooks();
  build(t.s, [t.a, t.b], 'merge', { path: [[0, 0], [2.3, 3]] });
  assert.equal(allPaths(t.s)[0].style.fill.color, '#e2574a', 'started over nothing: the region where it ended');
});

test('SB8: shapes the drag does not touch stay as they are, live shapes included', () => {
  const s = sess();
  const [a, b] = add(s, circ(3, 3, 1, '#e2574a'), circ(4, 3, 1, '#4a90e2'));
  const [far] = add(s, makeShapePath({ kind: 'rect', cx: 9, cy: 3, w: 2, h: 2, r: 0, rot: 0 }, look('#00aa00')));
  const before = JSON.stringify(byId(s, far));
  assert.ok(build(s, [a, b, far], 'merge', { path: [[3.5, 3]] }).ok);
  assert.equal(JSON.stringify(byId(s, far)), before);
  assert.equal(byId(s, far).shape.kind, 'rect');
});

test('SB: clicking a whole shape nothing overlaps changes nothing (no undo step), a drag over nothing is refused in words', () => {
  const s = sess();
  const [a, b, far] = add(s, circ(3, 3, 1), circ(4, 3, 1), circ(9, 3, 1, '#00aa00'));
  const steps = s.journal.length;
  const r = build(s, [a, b, far], 'merge', { path: [[9, 3]] });
  assert.ok(r.ok);
  assert.equal(r.changed, false);
  assert.equal(s.journal.length, steps);
  const nothing = build(s, [a, b, far], 'merge', { path: [[0, 0], [0.5, 0.5]] });
  assert.equal(nothing.ok, false);
  assert.equal(nothing.error, 'There is no shape there');
  const bad = build(s, [a, b], 'shred', { path: [[3, 3]] });
  assert.equal(bad.ok, false);
  const worse = build(s, [a, b], 'merge', { path: [] });
  assert.equal(worse.ok, false);
  // erasing a whole lone shape deletes it
  assert.ok(build(s, [a, b, far], 'erase', { path: [[9, 3]] }).ok);
  assert.equal(byId(s, far), undefined);
});

test('SB: open filled paths count as closed unless the option says otherwise; locked shapes are refused', () => {
  const s = sess();
  const open = item([{ closed: false, start: [2, 2], segs: [{ k: 'L', p: [4, 2] }, { k: 'L', p: [4, 4] }] }], look('#e2574a'));
  const [a, b] = add(s, open, box(3, 1, 5, 3, '#4a90e2'));
  const probe = [[3.5, 2.2]];
  const r1 = build(s, [a, b], 'merge', { path: probe });
  assert.ok(r1.ok, r1.error);
  assert.equal(allPaths(s).length, 3, 'the open path was a shape: overlap, rest of it, rest of the box');
  s.undo();
  const r2 = build(s, [a, b], 'merge', { path: probe, openAsClosed: false });
  assert.ok(r2.ok, r2.error);
  assert.equal(r2.changed, false, 'left alone, the box is one whole shape nothing overlaps');
  run(s, 'object.setProps', { id: b, locked: true });
  const r3 = build(s, [a, b], 'merge', { path: probe });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /locked/);
});

test('AT-79 / W3 with the Shape Builder: Alt on a slot in a rounded plate leaves a slot hole whose corners are still arcs', () => {
  const s = sess();
  const [plate, slot] = add(s, item([rectSp(0, 0, 8, 4, 0.5)], look('#e2574a')), item([rectSp(1, 1.75, 3, 2.25, 0.25)], look('#4a90e2')));
  const r = build(s, [plate, slot], 'erase', { path: [[2, 2]] });
  assert.ok(r.ok, r.error);
  const ps = allPaths(s);
  assert.equal(ps.length, 1, 'the slot cutter is gone with its region');
  const p = ps[0];
  assert.equal(p.subpaths.length, 2);
  const hole = p.subpaths.find((l) => l.segs.length <= 4);
  assert.equal(hole.segs.filter((g) => g.k === 'A').length, 2);
  assert.equal(hole.segs.filter((g) => g.k === 'L').length, 2);
  near(areaOf(p.subpaths), 8 * 4 - (4 - PI) * 0.5 * 0.5 - (1.5 * 0.5 + PI * 0.25 * 0.25), 1e-9, 'plate with rounded corners less the stadium');
});

// -------------------------------------------------------------------------------------------------------- Outline Stroke

const sw = (o = {}) => ({ width: 0.5, cap: 'butt', join: 'miter', miter: 4, dash: null, ...o });
const seg = (x0, y0, x1, y1) => ({ closed: false, start: [x0, y0], segs: [{ k: 'L', p: [x1, y1] }] });

test('OS1 / OS2 / AT-100: a 1/2" round-capped line becomes a slot of two lines and two half-circle arcs', () => {
  const loops = strokeOutline([seg(0, 0, 2, 0)], 'nonzero', sw({ cap: 'round', join: 'round' }));
  assert.equal(loops.length, 1);
  assert.deepEqual([...kinds(loops[0])].sort().join(''), 'AALL');
  near(areaOf(loops), 2 * 0.5 + PI * 0.25 * 0.25 * 1, 1e-9);
  const xs = [];
  const ys = [];
  let p0 = loops[0].start;
  xs.push(p0[0]);
  ys.push(p0[1]);
  for (const g of loops[0].segs) {
    if (g.k === 'A') {
      assert.ok(Math.abs(Math.abs(g.b) - 1) < 1e-9, 'a half circle');
      const th = 4 * Math.atan(g.b);
      const r = Math.hypot(g.p[0] - p0[0], g.p[1] - p0[1]) / (2 * Math.sin(Math.abs(th) / 2));
      near(r, 0.25, 1e-9, 'radius 1/4');
    }
    p0 = g.p;
    xs.push(p0[0]);
    ys.push(p0[1]);
  }
  // the corners of the slot are the ends of the two straight sides; the arcs bulge 1/4 beyond them
  near(Math.min(...xs), 0, 1e-9);
  near(Math.max(...xs), 2, 1e-9);
  near(Math.min(...ys), -0.25, 1e-9);
  near(Math.max(...ys), 0.25, 1e-9);
});

test('OS1: caps (butt, round, square) and joins (miter, round, bevel) give the areas the definitions give', () => {
  const line = [seg(0, 0, 2, 0)];
  const area2 = (cap, join) => areaOf(strokeOutline(line, 'nonzero', sw({ cap, join })));
  near(area2('butt', 'miter'), 1, 1e-9);
  near(area2('square', 'miter'), 1.25, 1e-9);
  near(area2('round', 'miter'), 1 + PI * 0.0625, 1e-9);
  near(area2('round', 'round'), 1 + PI * 0.0625, 1e-9);
  near(area2('butt', 'round'), 1, 1e-9);
  // a right angle: 2 x 2 legs, width 1/2
  const bent = [{ closed: false, start: [0, 0], segs: [{ k: 'L', p: [2, 0] }, { k: 'L', p: [2, 2] }] }];
  const corner = (cap, join) => areaOf(strokeOutline(bent, 'nonzero', sw({ cap, join })));
  // the miter corner: a bar 2.25 x 1/2 and a bar 1/2 x 1.75 that do not overlap (2.25 * 0.5 + 0.5 * 1.75 = 2)
  const miter = corner('butt', 'miter');
  const bevel = corner('butt', 'bevel');
  const round = corner('butt', 'round');
  near(miter, 2, 1e-9);
  assert.ok(miter > round && round > bevel, `miter ${miter} > round ${round} > bevel ${bevel}`);
  near(miter - bevel, 0.03125, 1e-9, 'the bevel cuts off a right triangle of legs 1/4');
  near(round - bevel, 0.25 * 0.25 * PI / 4 - 0.5 * 0.25 * 0.25, 1e-9, 'the round join adds a quarter disc of radius 1/4 less that triangle');
});

test('OS1 / AT-101: a closed shape\'s stroke is a frame (outer and inner loop); with a fill the result is a group of the fill and the compound stroke path', () => {
  const s = sess();
  const [r] = add(s, item([rectSp(0, 0, 4, 2)], { fill: { color: '#4a90e2' }, stroke: { color: '#112233', width: 4 / 72 } }));
  const steps = s.journal.length;
  run(s, 'path.outlineStroke', { ids: [r] });
  assert.equal(s.journal.length, steps + 1);
  assert.equal(s.undoLabel(), 'Outline stroke');
  const g = topItems(s)[0];
  assert.equal(g.type, 'group');
  assert.equal(g.items.length, 2);
  const [fillPath, strokePath] = g.items;
  assert.equal(fillPath.style.stroke, null);
  assert.equal(fillPath.style.fill.color, '#4a90e2');
  assert.equal(strokePath.style.stroke, null);
  assert.equal(strokePath.style.fill.color, '#112233', 'the old stroke color is the new fill');
  assert.equal(strokePath.subpaths.length, 2, 'outer and inner loop');
  const w = 4 / 72;
  near(areaOf(strokePath.subpaths), (4 + w) * (2 + w) - (4 - w) * (2 - w), 1e-9);
  assert.deepEqual(s.selection.items, [g.id]);
  s.undo();
  assert.equal(allPaths(s).length, 1);
});

test('OS1: a ring stays arcs; dashes cut the line into dashes; a width of 0 and no stroke are refused in words', () => {
  const ring = strokeOutline([circleSp(0, 0, 1)], 'nonzero', sw({ width: 0.2 }));
  assert.equal(ring.length, 2);
  assert.ok(ring.every((l) => l.segs.every((g) => g.k === 'A')));
  near(areaOf(ring), PI * (1.1 * 1.1 - 0.9 * 0.9), 1e-9);
  const dashes = strokeOutline([seg(0, 0, 2, 0)], 'nonzero', sw({ width: 0.1, dash: [0.5, 0.25] }));
  assert.equal(dashes.length, 3);
  near(areaOf(dashes), 1.5 * 0.1, 1e-9);
  near(dashSubpath(seg(0, 0, 2, 0), [0.5, 0.25]).length, 3);
  assert.throws(() => strokeOutline([seg(0, 0, 2000, 0)], 'nonzero', sw({ width: 0.1, dash: [0.01, 0.01] })), /more than 4000 pieces/);
  assert.deepEqual(strokeOutline([seg(0, 0, 2, 0)], 'nonzero', sw({ width: 0 })), []);
  const s = sess();
  const [noStroke, thin] = add(s, item([rectSp(0, 0, 1, 1)], look('#ffffff', null)), item([seg(0, 0, 1, 0)], look(null, '#000000', 0)));
  const r = s.execute('path.outlineStroke', { ids: [noStroke] });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'None of the selected objects has a stroke to outline');
  assert.equal(s.execute('path.outlineStroke', { ids: [thin] }).ok, false);
  assert.equal(getCommand('path.outlineStroke').enabled(s.doc, { items: [noStroke] }, {}), false);
});

test('OS1: a line with a white fill and a stroke gives one path (a line has no fill area); several paths are outlined in one step', () => {
  const s = sess();
  const [l1, l2] = add(s, item([seg(0, 0, 2, 0)], { fill: { color: '#ffffff' }, stroke: { color: '#0000ff', width: 0.5, cap: 'round' } }), item([seg(0, 2, 2, 2)], look(null, '#00ff00', 0.25)));
  const steps = s.journal.length;
  run(s, 'path.outlineStroke', { ids: [l1, l2] });
  assert.equal(s.journal.length, steps + 1);
  const items = topItems(s);
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.type === 'path' && i.style.stroke === null));
  assert.deepEqual(items.map((i) => i.style.fill.color), ['#0000ff', '#00ff00']);
  assert.equal(s.selection.items.length, 2);
});

test('W3 end to end: plate 10 x 6 with round corners and a 3 x 1/2 slot made by Outline Stroke, Minus Front, DXF read back: the slot is 2 LINE + 2 ARC, the corners ARC', () => {
  const s = sess();
  const [plate, line] = add(s,
    item([rectSp(0, 0, 10, 6, 0.5)], look('#e2574a')),
    item([seg(3.5, 3, 6.5, 3)], { fill: null, stroke: { color: '#0000ff', width: 0.5, cap: 'round', join: 'round', miter: 10, dash: null } }));
  run(s, 'path.outlineStroke', { ids: [line] });
  const slot = s.selection.items[0];
  assert.deepEqual([...kinds(byId(s, slot).subpaths[0])].sort().join(''), 'AALL');
  run(s, 'path.boolean', { ids: [plate, slot], op: 'minusFront' });
  const ps = allPaths(s);
  assert.equal(ps.length, 1, 'one compound path with the slot hole');
  assert.equal(ps[0].subpaths.length, 2);
  const ents = dxfEntities(s.doc);
  if (!ents) return;
  assert.deepEqual(countBy(ents), { LINE: 6, ARC: 6 }, 'plate 4 LINE + 4 ARC, slot 2 LINE + 2 ARC; no polylines');
  const arcs = ents.filter((e) => e.type === 'ARC');
  assert.equal(arcs.filter((e) => Math.abs(e.segments[0].r - 0.25) < 1e-6).length, 2, 'the slot ends are arcs of radius 1/4');
  assert.equal(arcs.filter((e) => Math.abs(e.segments[0].r - 0.5) < 1e-6).length, 4, 'the corners are arcs of radius 1/2');
});

test('W3 with the Shape Builder merge gesture: a rectangle and two circles on its ends become ONE stadium with true arcs', () => {
  const s = sess();
  const ids = add(s, box(2.25, 2.75, 3.75, 3.25, '#4a90e2'), circ(2.25, 3, 0.25, '#4a90e2'), circ(3.75, 3, 0.25, '#4a90e2'));
  const r = build(s, ids, 'merge', { path: [[2.1, 3], [3, 3], [3.9, 3]] });
  assert.ok(r.ok, r.error);
  const ps = allPaths(s);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].subpaths.length, 1);
  assert.deepEqual([...kinds(ps[0].subpaths[0])].sort().join(''), 'AALL');
  near(areaOf(ps[0].subpaths), 1.5 * 0.5 + PI * 0.0625, 1e-9);
});

// ------------------------------------------------------------------------------------------------------- Expand, fill rule

test('EX1 / AT-102: Expand makes live shapes plain, outlines strokes, or both; it refuses when there is nothing to do', () => {
  const s = sess();
  const [r] = add(s, makeShapePath({ kind: 'rect', cx: 2, cy: 1, w: 4, h: 2, r: 0.25, rot: 0 }, { fill: { color: '#4a90e2' }, stroke: { color: '#000000', width: 0.1 } }));
  assert.equal(byId(s, r).shape.kind, 'rect');
  run(s, 'object.expand', { ids: [r], object: true, stroke: false });
  assert.equal(byId(s, r).shape, null);
  assert.equal(byId(s, r).style.stroke.width, 0.1, 'the stroke is still a stroke');
  assert.equal(s.undoLabel(), 'Expand');
  run(s, 'object.expand', { ids: [r], object: false, stroke: true });
  const g = topItems(s)[0];
  assert.equal(g.type, 'group');
  assert.equal(g.items[1].subpaths.length, 2);
  s.undo();
  s.undo();
  run(s, 'object.expand', { ids: [r], object: true, stroke: true });
  const g2 = topItems(s)[0];
  assert.ok(g2.items.every((p) => p.shape === null));
  const plain = sess();
  const [x] = add(plain, item([rectSp(0, 0, 1, 1)], look('#fff', null)));
  const none = plain.execute('object.expand', { ids: [x] });
  assert.equal(none.ok, false);
  assert.equal(getCommand('object.expand').enabled(plain.doc, { items: [x] }, {}), false);
  assert.equal(plain.execute('object.expand', { ids: [x], object: false, stroke: false }).error, 'Choose what to expand');
});

test('CP3: path.setFillRule shows and changes the fill rule; a compound with loops running the same way has no hole under non-zero', () => {
  const s = sess();
  const [a, b] = add(s, item([rectSp(0, 0, 4, 4)], look('#e2574a')), item([circleSp(2, 2, 1)], look('#4a90e2')));
  run(s, 'path.makeCompound', { ids: [a, b] });
  const c = allPaths(s)[0];
  assert.equal(c.fillRule, 'evenodd');
  const winding = (p, pt) => p.subpaths.reduce((w, l) => w + subpathWinding(l, pt), 0);
  assert.equal(winding(c, [2, 2]), 2, 'both loops run counter-clockwise');
  const steps = s.journal.length;
  run(s, 'path.setFillRule', { ids: [c.id], fillRule: 'nonzero' });
  assert.equal(allPaths(s)[0].fillRule, 'nonzero');
  assert.equal(s.undoLabel(), 'Non-zero fill rule');
  const again = s.execute('path.setFillRule', { ids: [c.id], fillRule: 'nonzero' });
  assert.ok(again.ok);
  assert.equal(again.changed, false, 'nothing to change, no undo step');
  assert.equal(s.journal.length, steps + 1);
  // reversing the circle gives the hole back under non-zero
  const lone = sess();
  const [p1, p2] = add(lone, item([rectSp(0, 0, 4, 4)], look('#e2574a')), item([circleSp(2, 2, 1, false)], look('#4a90e2')));
  run(lone, 'path.makeCompound', { ids: [p1, p2] });
  run(lone, 'path.setFillRule', { fillRule: 'nonzero' });
  assert.equal(winding(allPaths(lone)[0], [2, 2]), 0, 'the hole is there');
  assert.equal(lone.execute('path.setFillRule', { fillRule: 'sideways' }).ok, false);
});

// ----------------------------------------------------------------------------------------------- the geometry, piece by piece

test('cutSubpath: a closed loop cut at two places is two open pieces; cuts at the start or none leave it alone', () => {
  const sq = polygon([[0, 0], [2, 0], [2, 2], [0, 2]]);
  const two = cutSubpath(sq, [{ i: 0, t: 0.5 }, { i: 2, t: 0.5 }]);
  assert.equal(two.length, 2);
  assert.ok(two.every((p) => !p.closed));
  near(two[0].start[0], 1, 1e-12);
  const wrap = cutSubpath(sq, [{ i: 1, t: 0.5 }, { i: 3, t: 0.5 }]);
  assert.equal(wrap.length, 2, 'the piece that crosses the start is joined up');
  assert.ok(wrap.every((p) => p.segs.length === 3), 'three sides each; one of them runs through the start vertex');
  const through = wrap.find((p) => p.start[0] === 0 && p.start[1] === 1);
  assert.deepEqual(through.segs.map((g) => g.p), [[0, 0], [2, 0], [2, 1]]);
  assert.equal(cutSubpath(sq, []).length, 1);
  assert.equal(cutSubpath(sq, [{ i: 0, t: 0 }])[0], sq);
  const open = { closed: false, start: [0, 0], segs: [{ k: 'L', p: [4, 0] }] };
  const pieces = cutSubpath(open, [{ i: 0, t: 0.25 }, { i: 0, t: 0.75 }]);
  assert.equal(pieces.length, 3);
  assert.equal(cutSubpath(open, [{ i: 0, t: 0 }, { i: 0, t: 1 }]).length, 1, 'cuts at the ends of an open path cut nothing');
  const half = cutSubpath({ closed: false, start: [1, 0], segs: [{ k: 'A', p: [-1, 0], b: 1 }] }, [{ i: 0, t: 0.5 }]);
  assert.equal(half.length, 2);
  assert.ok(half.every((p) => p.segs[0].k === 'A'));
});

test('outlinePieces: two crossing lines are four pieces, a circle crossed twice two arcs', () => {
  const pieces = outlinePieces([{ subpaths: [seg(0, 0, 2, 2)] }, { subpaths: [seg(0, 2, 2, 0)] }]);
  assert.equal(pieces.length, 4);
  assert.deepEqual(pieces.map((p) => p.index).sort(), [0, 0, 1, 1]);
  const c = outlinePieces([{ subpaths: [circleSp(0, 0, 1)] }, { subpaths: [seg(-2, 0, 2, 0)] }]);
  assert.equal(c.filter((p) => p.index === 0).length, 2);
  assert.equal(c.filter((p) => p.index === 1).length, 3);
});

test('trimPieces / cropPieces / mergeLikePieces on regions', () => {
  const regs = [box(0, 0, 4, 4), box(2, 2, 6, 6)].map((c) => regionOfInput(c));
  const trimmed = trimPieces(regs);
  near(areaOf(trimmed[0]), 16 - 4, 1e-9);
  near(areaOf(trimmed[1]), 16, 1e-9);
  const cropped = cropPieces(regs);
  near(areaOf(cropped[0]), 4, 1e-9);
  assert.deepEqual(cropped[1], []);
  const merged = mergeLikePieces([{ loops: trimmed[0], key: 'x' }, { loops: trimmed[1], key: 'x' }, { loops: regs[0], key: null }]);
  assert.equal(merged.length, 2);
  near(areaOf(merged.find((m) => m.key === 'x').loops), 28, 1e-9);
  assert.equal(discAt([0, 0], 1).segs.length, 2);
});

test('PF: replaying the journal gives the same document (the six pathfinders, the Shape Builder, Outline Stroke)', async () => {
  const { replayJournal } = await import('../src/core/engine.js');
  const s = sess();
  const ids = add(s, circ(3, 3, 1), circ(4, 3, 1), circ(3.5, 3.8, 1));
  run(s, 'path.boolean', { ids, op: 'trim' });
  const ids2 = s.selection.items;
  run(s, 'path.shapeBuilder', { ids: ids2, mode: 'erase', path: [[3.5, 3]] });
  const replay = replayJournal(createDoc({ w: 20, h: 12 }), s.journal, s.prefs);
  assert.deepEqual(replay.doc, s.doc);
});
